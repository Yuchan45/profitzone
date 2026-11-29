import { getAnalysis } from './analyses.service.js'
import { getSubcategorySurvey } from './questions.service.js'
import { getCompetitionAnalysis } from './competition.service.js'
import { getTrafficAnalysis } from './traffic.service.js'
import { getDensityInRadius } from './density.service.js'
import { getRentalsInRadius } from './rentals.service.js'
import { getAccessibilityAnalysis } from './accessibility.service.js'
import { getBenchmarks } from './benchmarks.service.js'
import { CRITERIA, buildSummary } from './reportCriteria.service.js'
import { httpError } from '../utils/httpErrors.js'
import { formatArgentinaDate } from '../utils/dates.js'
import { TIERS, entitlementsOf } from '../config/plans.js'

// Franja horaria que se le pide al servicio de afluencia según las respuestas.
// La franja pico de la subcategoría es más precisa que el horario general.
const TRAFFIC_WINDOWS = {
  peak_slot_cafe: {
    morning: { schedule: 'morning' },
    afternoon: { schedule: 'afternoon' },
    all_day: { schedule: 'day' },
  },
  peak_slot_fitness: {
    morning: { schedule: 'morning' },
    midday: { schedule: 'lunch' },
    evening: { startHour: 17, endHour: 22 },
  },
  schedule: {
    day: { schedule: 'day' },
    // "Nocturno (20 a 2 h)": el perfil horario llega hasta las 23 h (franja "noche, 20 a 23 h")
    night: { schedule: 'dinner' },
    both: { startHour: 8, endHour: 23 },
  },
}

const NOTICES = [
  'La afluencia es un perfil típico del rubro por franja horaria: es estimada y no está medida en este punto.',
  'La demografía viene de los radios censales que tocan el círculo, ponderada por superficie: no refleja diferencias cuadra por cuadra.',
  'Este reporte describe la zona. No indica si conviene o no abrir.',
]

/** Ejecuta la consulta de un indicador sin que su error tumbe el reporte entero. */
async function settleIndicator(name, query) {
  try {
    return { status: 'ok', data: await query() }
  } catch (error) {
    console.warn(`[ProfitZone] No se pudo calcular el indicador "${name}" del reporte: ${error.message}`)
    return { status: 'error', error: 'No pudimos cargar este dato.' }
  }
}

/** Franja para pedir la afluencia y la pregunta de la que salió (para mostrarla en el reporte). */
function resolveTrafficWindow(answerCode) {
  for (const [questionCode, windows] of Object.entries(TRAFFIC_WINDOWS)) {
    const window = windows[answerCode(questionCode)]
    if (window) return { window, questionCode }
  }
  return { window: { schedule: 'day' }, questionCode: null }
}

function resolveDirectMatch(survey, answers) {
  const allQuestions = [...(survey.business || []), ...(survey.details || [])]
  for (const question of allQuestions) {
    for (const code of answers[question.code] ?? []) {
      const option = question.options?.find((o) => o.code === code)
      if (option?.metadata?.osmCuisine?.length) {
        return `${question.code}:${option.code}`
      }
    }
  }
  return null
}

/**
 * La encuesta solo da los textos de las opciones. Si el rubro se desactivó
 * después de crear el análisis, el reporte se arma igual mostrando los codes.
 */
async function getSurveyOrEmpty(categoryCode, subcategoryCode) {
  try {
    return await getSubcategorySurvey(categoryCode, subcategoryCode)
  } catch (error) {
    if (error.status !== 404) throw error
    return { business: [], details: [] }
  }
}

/** Arma los helpers para leer las respuestas del análisis con los textos de la encuesta. */
function buildAnswerReaders(answers, survey) {
  const options = new Map()
  for (const question of [...survey.business, ...survey.details]) {
    for (const option of question.options) {
      options.set(`${question.code}:${option.code}`, option)
    }
  }

  const answerCode = (questionCode) => answers[questionCode]?.[0] ?? null
  const answerCodes = (questionCode) => answers[questionCode] ?? []

  return {
    answerCode,
    answerCodes,
    // Opción completa (con valueMin/valueMax) de una pregunta de respuesta única
    answerOption: (questionCode) => options.get(`${questionCode}:${answerCode(questionCode)}`) ?? null,
    answerLabel: (questionCode) => {
      const codes = answers[questionCode] ?? []
      if (codes.length === 0) return null
      // Si la opción se desactivó en el catálogo, se muestra el code
      return codes.map((code) => options.get(`${questionCode}:${code}`)?.label ?? code).join(' y ')
    },
  }
}

// Las fechas van en hora de Buenos Aires: el servidor puede estar en UTC
function buildSources({ competition, traffic, density, rent, accessibility }) {
  const sources = []
  if (competition.status === 'ok') {
    const date = formatArgentinaDate(competition.data.queryDate)
    sources.push(`Competencia: ${competition.data.source}${date ? `, consultado el ${date}` : ''}.`)
  }
  // El servicio de afluencia usa un perfil por rubro, no consulta el punto
  if (traffic.status === 'ok') sources.push('Afluencia: perfil horario típico del rubro (estimado).')
  if (density.status === 'ok') {
    sources.push(
      'Demografía: censo nacional (INDEC) por radio censal y estructura por edad y sexo del Geoportal INDEC (Censo 2022), ponderados por área.',
    )
  }
  if (rent.status === 'ok') {
    // Es la mediana de los avisos dentro del radio, no un promedio oficial del barrio
    const surveyed = rent.data.scrapedAt && formatArgentinaDate(rent.data.scrapedAt)
    const date = surveyed ? `, relevados el ${surveyed}` : ''
    sources.push(
      `Alquiler: mediana de los avisos de locales comerciales en alquiler publicados en ZonaProp dentro del radio${date}. No es un promedio del barrio.`,
    )
  }
  if (accessibility?.status === 'ok') {
    // Viene de nuestra copia de OSM: la fecha es la de su última actualización
    const date = formatArgentinaDate(accessibility.data.updatedAt)
    sources.push(`Accesibilidad: paradas y estaciones de ${accessibility.data.source}, con sus líneas${date ? `, datos al ${date}` : ''}.`)
  }
  sources.push('Lugares según tu público: todavía sin fuente de datos.')
  return sources
}

function summarizeRent({
  radiusInMeters,
  totalInRadius,
  pricedInRadius,
  medianRentArs,
  averageRentArs,
  medianPricePerM2Ars,
  averageSurfaceM2,
  scrapedAt,
}) {
  return {
    radiusInMeters,
    totalInRadius,
    pricedInRadius,
    medianRentArs,
    averageRentArs,
    medianPricePerM2Ars,
    averageSurfaceM2,
    scrapedAt,
  }
}

/**
 * Reporte de zona de un análisis: indicadores del punto y radio elegidos, el
 * cuadro de fortalezas y debilidades cruzado con las respuestas, y un resumen.
 * Si un indicador falla, sus criterios quedan "no evaluados" y el resto sigue.
 */
export async function buildAnalysisReport(id, userId, { tier = 'complete' } = {}) {
  const analysis = await getAnalysis(id, userId)
  const { googleRatings, rentalListings } = TIERS[tier]
  if (!analysis.location) {
    throw httpError(409, 'Elegí la ubicación en el mapa antes de generar el reporte.')
  }

  const survey = await getSurveyOrEmpty(analysis.category.code, analysis.subcategory.code)
  const { answerCode, answerCodes, answerOption, answerLabel } = buildAnswerReaders(analysis.answers, survey)
  const trafficWindow = resolveTrafficWindow(answerCode)
  const noPublic = answerCode('service_mode') === 'no_public'
  // Criterio de competencia directa (ej. "cuisine_type:asian"): lo usan la competencia, las
  // referencias de Palermo y el mapa del front (que lo recibe en `analysis.directMatch`)
  const directMatch = resolveDirectMatch(survey, analysis.answers)

  const { lat, lng, radius } = analysis.location
  const point = { lat, lng, radiusInMeters: radius }
  const subcategory = analysis.subcategory.code
  const notApplicable = { status: 'not_applicable' }

  // Sin atención al público no se muestran competencia ni afluencia (estados-y-variantes)
  const [competition, traffic, density, rent, accessibility] = await Promise.all([
    noPublic
      ? notApplicable
      : settleIndicator('competencia', () =>
          getCompetitionAnalysis({
            ...point,
            categoryCode: analysis.category.code,
            subcategory,
            match: directMatch,
            // El básico usa solo OpenStreetMap: la consulta a Google (con ratings) es del completo
            useGoogle: googleRatings,
          }),
        ),
    noPublic
      ? notApplicable
      : settleIndicator('afluencia', () =>
          getTrafficAnalysis({ ...point, subcategory, ...trafficWindow.window }),
        ),
    settleIndicator('densidad', () => getDensityInRadius(point)),
    settleIndicator('alquiler', () => getRentalsInRadius(point)),
    settleIndicator('accesibilidad', () => getAccessibilityAnalysis(point)),
  ])

  const criteria = CRITERIA.map((buildCriterion) =>
    buildCriterion({
      answerCode,
      answerCodes,
      answerOption,
      answerLabel,
      subcategoryName: analysis.subcategory.name,
      trafficQuestion: trafficWindow.questionCode,
      competition,
      traffic,
      density,
      rent,
      accessibility,
      noPublic,
    }),
  )

  // Referencias de Palermo para leer cada dato; si fallan, el reporte sale igual sin ellas
  const benchmarks = await getBenchmarks({
    ...point,
    categoryCode: analysis.category.code,
    subcategoryCode: subcategory,
    match: directMatch,
    density: density.status === 'ok' && density.data.inCoverage ? density.data.densidadHabKm2 : null,
  }).catch((error) => {
    console.warn(`[ProfitZone] No se pudieron calcular las referencias de Palermo: ${error.message}`)
    return null
  })

  return {
    analysis: {
      id: analysis.id,
      name: analysis.name,
      address: analysis.address,
      category: analysis.category,
      subcategory: analysis.subcategory,
      location: analysis.location,
      createdAt: analysis.createdAt,
      directMatch,
    },
    summary: buildSummary(criteria),
    criteria,
    indicators: {
      competition,
      traffic,
      density,
      accessibility,
      // El básico muestra solo el resumen del alquiler; el completo suma el listado de avisos
      rent:
        rent.status === 'ok'
          ? {
              status: 'ok',
              data: rentalListings
                ? { ...summarizeRent(rent.data), places: rent.data.places ?? [] }
                : summarizeRent(rent.data),
            }
          : rent,
    },
    tier,
    entitlements: entitlementsOf(tier),
    benchmarks,
    sources: buildSources({ competition, traffic, density, rent, accessibility }),
    notices: NOTICES,
    generatedAt: new Date().toISOString(),
  }
}
