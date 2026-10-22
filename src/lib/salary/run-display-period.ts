/**
 * Vibo fork: how a salary run is NAMED in the app.
 *
 * period_year/period_month is the month earned (the calculation, the
 * deviation window, proration, vacation year and tax table all read it).
 * A company paying in arrears pays that salary the month after, and thinks of
 * the run by the payout month (the same month the AGI is filed for). So a run
 * earned in September and paid on 23 October is shown as 2026-10, with
 * "avser 2026-09" next to it. Data and calculation are unchanged.
 *
 * Only a payout AFTER the earned month relabels it; a run paid inside its own
 * month (or in advance) keeps its period as its name.
 *
 * Dependency-free: read by client components.
 */

export interface RunPeriodLike {
  period_year: number | string
  period_month: number | string
  payment_date?: string | null
}

export interface YearMonth {
  year: number
  month: number
}

const ISO_YEAR_MONTH_RE = /^(\d{4})-(\d{2})/

export function earnedPeriod(run: RunPeriodLike): YearMonth {
  return { year: Number(run.period_year), month: Number(run.period_month) }
}

/** The month the run is named after. */
export function runDisplayPeriod(run: RunPeriodLike): YearMonth {
  const earned = earnedPeriod(run)
  const match = typeof run.payment_date === 'string' ? ISO_YEAR_MONTH_RE.exec(run.payment_date) : null
  if (!match) return earned
  const payout: YearMonth = { year: Number(match[1]), month: Number(match[2]) }
  if (!Number.isInteger(payout.year) || payout.month < 1 || payout.month > 12) return earned
  const afterEarned = payout.year * 12 + payout.month > earned.year * 12 + earned.month
  return afterEarned ? payout : earned
}

export function formatYearMonth(p: YearMonth): string {
  return `${p.year}-${String(p.month).padStart(2, '0')}`
}

/** "2026-10" for the run earned in 2026-09 and paid in October. */
export function runDisplayLabel(run: RunPeriodLike): string {
  return formatYearMonth(runDisplayPeriod(run))
}

/** The earned month when it differs from the name ("avser 2026-09"), else null. */
export function runCoversLabel(run: RunPeriodLike): string | null {
  const display = formatYearMonth(runDisplayPeriod(run))
  const earned = formatYearMonth(earnedPeriod(run))
  return display === earned ? null : earned
}

/** The month after `p` (the payout month of a run earned in `p` that is paid in arrears). */
export function nextMonthOf(p: YearMonth): YearMonth {
  return p.month === 12 ? { year: p.year + 1, month: 1 } : { year: p.year, month: p.month + 1 }
}
