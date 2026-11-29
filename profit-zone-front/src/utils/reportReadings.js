// Textos de las lecturas del cuadro de fortalezas y debilidades (las devuelve la API).
export const READING_LABELS = {
  strength: 'Fortaleza',
  alert: 'Alerta',
  weakness: 'Debilidad',
  neutral: 'Neutral',
  not_evaluated: 'No evaluado',
  // Criterio que todavía no se calcula: no es falta de datos de la zona
  upcoming: 'Próximamente',
}

// Lecturas que no describen la zona: no van en la leyenda del cuadro
export const LEGEND_EXCLUDED_READINGS = ['upcoming']

// Ícono de cada lectura: la lectura no se comunica solo con el color
export const READING_ICONS = {
  strength: 'check',
  alert: 'shield-alert',
  weakness: 'x',
  upcoming: 'clock',
}
