/** Round to whole ore. Kept in one place so every amount is rounded the same way. */
export function ore(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100
}

/** Two decimals, Swedish formatting: 8 400,50. */
export function fmt(value, currency = 'SEK') {
  const n = new Intl.NumberFormat('sv-SE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(ore(value))
  return `${n.replace(/ | /g, ' ')} ${currency === 'SEK' ? 'kr' : currency}`
}

export const today = () => new Date().toISOString().slice(0, 10)

export function addDays(date, days) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

export function daysBetween(from, to) {
  return Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}
