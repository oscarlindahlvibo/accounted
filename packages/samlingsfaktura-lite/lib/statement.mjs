import { createHash } from 'node:crypto'
import { ore, daysBetween } from './money.mjs'

/** Lag (1981:739): a reminder fee towards a consumer is capped at 60 kr. */
export const CONSUMER_FEE_CAP = 60

export const DEFAULT_SETTINGS = {
  prefix: 'SF-',
  feeMode: 'per_document', // none | per_document | per_invoice
  feeConsumer: 60,
  feeBusiness: 60,
  payByDays: 10,
  includeNotDue: true,
  // Annual late-payment interest in percent. 0 = no interest. The statutory rate is the
  // reference rate plus 8 points and changes twice a year, so the user enters it.
  interestPercent: 0,
  message: '',
  showOcr: true, // print an OCR reference (mod 10) derived from the document number
}

export function feeFor(settings, isConsumer) {
  if (settings.feeMode === 'none') return 0
  return isConsumer ? Math.min(CONSUMER_FEE_CAP, settings.feeConsumer) : settings.feeBusiness
}

/**
 * Turn one customer's open invoices (one currency) into the document figures.
 * Same rules as the Accounted plugin: interest and fee only on overdue invoices of a
 * reminder; not-due invoices are listed but never demanded early; the SEK fee is kept out
 * of a foreign-currency amount to pay.
 */
export function buildStatement({ customerId, isConsumer, kind, currency = 'SEK', invoices, asOf, payBy, settings }) {
  const isReminder = kind === 'reminder'
  let lines = invoices
    .filter((i) => i.remaining > 0)
    .map((i) => {
      const daysOverdue = Math.max(0, daysBetween(i.dueDate, asOf))
      const interest =
        isReminder && settings.interestPercent > 0 && daysOverdue > 0
          ? ore((i.remaining * (settings.interestPercent / 100) * daysOverdue) / 365)
          : 0
      return { ...i, remaining: ore(i.remaining), daysOverdue, interest }
    })
  if (!settings.includeNotDue) lines = lines.filter((l) => l.daysOverdue > 0)
  lines.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.number.localeCompare(b.number))

  const overdue = lines.filter((l) => l.daysOverdue > 0)
  const sum = (xs, pick) => ore(xs.reduce((acc, l) => acc + pick(l), 0))
  const invoicesTotal = sum(lines, (l) => l.remaining)
  const overdueTotal = sum(overdue, (l) => l.remaining)
  const interestTotal = sum(lines, (l) => l.interest)

  const feeUnit = isReminder && overdue.length > 0 ? feeFor(settings, isConsumer) : 0
  const feeMode = feeUnit > 0 ? settings.feeMode : 'none'
  const feeTotal = feeMode === 'per_invoice' ? ore(feeUnit * overdue.length) : feeMode === 'per_document' ? feeUnit : 0

  const payAmount = isReminder
    ? ore(overdueTotal + interestTotal + (currency === 'SEK' ? feeTotal : 0))
    : invoicesTotal

  const fingerprint = createHash('sha256')
    .update(JSON.stringify([customerId, kind, currency, payBy, feeMode, feeUnit, lines.map((l) => [l.id, l.remaining, l.dueDate, l.interest])]))
    .digest('hex')

  return {
    kind,
    currency,
    asOf,
    payBy,
    lines,
    feeMode,
    feeUnit,
    totals: {
      invoices: invoicesTotal,
      overdue: overdueTotal,
      notDue: ore(invoicesTotal - overdueTotal),
      interest: interestTotal,
      fee: feeTotal,
      overdueCount: overdue.length,
      pay: payAmount,
    },
    fingerprint,
  }
}

/** SF-0007 from a prefix and a sequence number. */
export const formatNumber = (prefix, seq) => `${prefix}${String(seq).padStart(4, '0')}`
