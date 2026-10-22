import type { SalaryRun } from '@/types'
import { runDisplayLabel } from '@/lib/salary/run-display-period'

/** Latest-attempt payslip delivery counts, from GET /api/salary/runs/[id]. */
export interface PayslipDeliveriesSummary {
  sent: number
  failed: number
  skipped: number
  last_sent_at: string | null
}

/** Effective per-employee totals of the latest booked run before this period. */
export interface PreviousRunDiff {
  id: string
  period_year: number
  period_month: number
  by_employee: Record<string, { gross: number; tax: number; net: number }>
}

/** The run payload as the detail GET returns it (additive fields). */
export type RunDetail = SalaryRun & {
  arbetsgivare?: string | null
  previous_run?: PreviousRunDiff | null
  corrected_by_run_id?: string | null
  payslip_deliveries_summary?: PayslipDeliveriesSummary
}

/** The run's name: the payout month for a run paid in arrears (see lib/salary/run-display-period.ts). */
export function periodLabelOf(run: Pick<SalaryRun, 'period_year' | 'period_month'> & { payment_date?: string | null }): string {
  return runDisplayLabel(run)
}
