import { roundOre } from '@/lib/money'

/**
 * Vibo fork: a monthly voluntary extra tax per employee (employees.extra_tax_monthly).
 *
 * It is carried as an automatic tax override on the run row, so every later
 * step (booking, payment file, payslip, AGI) keeps reading
 * `tax_withheld_override ?? tax_withheld` and needs no change. The reason
 * prefix marks an override as managed here, so a recalculation keeps it in
 * step with the table tax and clears it when the employee's amount goes to 0.
 * A manual override (any other reason) always wins and is never touched.
 */
export const EXTRA_TAX_REASON_PREFIX = 'Extra skatt per månad'

export function isAutoExtraTaxReason(reason: string | null | undefined): boolean {
  return !!reason && reason.startsWith(EXTRA_TAX_REASON_PREFIX)
}

/**
 * The extra tax carried by an automatic override on a run row (kr, positive),
 * or 0 when the row has none. Display only: the booked tax is the override.
 */
export function autoExtraTaxAmount(sre: {
  tax_withheld?: number | null
  tax_withheld_override?: number | null
  override_reason?: string | null
}): number {
  if (sre.tax_withheld_override == null || !isAutoExtraTaxReason(sre.override_reason)) return 0
  const diff = roundOre(Number(sre.tax_withheld_override) - Number(sre.tax_withheld ?? 0))
  return diff > 0 ? diff : 0
}

export interface ExtraTaxInput {
  /** The engine's table (or jämkning) tax for this run. */
  engineTax: number
  extraTaxMonthly: number | null | undefined
  currentOverride: number | null | undefined
  currentReason: string | null | undefined
  /** avgifter overrides also need override_reason to stay set. */
  hasOtherOverrides: boolean
}

export interface ExtraTaxResult {
  override: number | null
  reason: string | null
}

export function resolveExtraTaxOverride(input: ExtraTaxInput): ExtraTaxResult {
  const current = input.currentOverride ?? null
  const reason = input.currentReason ?? null

  // A manual override (set by hand, reason not ours) wins.
  if (current !== null && !isAutoExtraTaxReason(reason)) return { override: current, reason }

  const extra = roundOre(Math.max(0, Number(input.extraTaxMonthly ?? 0)))
  if (extra > 0) {
    return {
      override: roundOre(input.engineTax + extra),
      reason: `${EXTRA_TAX_REASON_PREFIX}: ${extra} kr (tabellskatt ${roundOre(input.engineTax)} kr)`,
    }
  }

  // No extra tax any more: clear what we set, leave everything else alone.
  if (current !== null && isAutoExtraTaxReason(reason)) {
    return { override: null, reason: input.hasOtherOverrides ? 'manuell justering' : null }
  }
  return { override: current, reason }
}
