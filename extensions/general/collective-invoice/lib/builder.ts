import { createHash } from 'node:crypto'
import { roundOre } from '@/lib/money'
import { calculateLatePaymentInterest } from '@/lib/invoices/late-payment-interest'
import { feeForCustomer } from './settings'
import type {
  CollectiveInvoiceSettings,
  DocumentKind,
  OpenInvoice,
  Statement,
  StatementLine,
} from '../types'

/** Whole days from `from` to `to` (YYYY-MM-DD), 0 when `to` is not after `from`. */
export function daysOverdue(dueDate: string, asOfDate: string): number {
  const ms = Date.parse(`${asOfDate}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)
  const days = Math.floor(ms / 86_400_000)
  return days > 0 ? days : 0
}

export interface BuildStatementInput {
  customerId: string
  customerType: string | null
  kind: DocumentKind
  /** ISO currency of every invoice in `invoices`; a statement never mixes currencies. */
  currency?: string
  invoices: OpenInvoice[]
  asOfDate: string
  payBy: string
  settings: CollectiveInvoiceSettings
  /** company_settings.reminder_interest_rate_override (decimal), null = statutory rate. */
  interestRateOverride?: number | null
}

/**
 * Pure: turn a customer's open invoices into the document figures.
 *
 * Reminders add dröjsmålsränta and the paminnelseavgift on overdue invoices
 * only. A plain samlingsfaktura (kind 'invoice') never carries interest or fee.
 * Invoices with nothing left to pay are dropped.
 */
export function buildStatement(input: BuildStatementInput): Statement {
  const { kind, settings } = input
  const isReminder = kind === 'reminder'
  const currency = input.currency ?? 'SEK'

  const lines: StatementLine[] = input.invoices
    .filter((inv) => inv.remaining > 0)
    .map((inv) => {
      const overdue = daysOverdue(inv.due_date, input.asOfDate)
      const interest =
        isReminder && settings.includeInterest && overdue > 0
          ? calculateLatePaymentInterest({
              overdueAmount: inv.remaining,
              dueDate: inv.due_date,
              asOfDate: input.asOfDate,
              overrideRate: input.interestRateOverride ?? null,
            }).amount
          : 0
      return {
        invoice_id: inv.id,
        invoice_number: inv.invoice_number,
        invoice_date: inv.invoice_date,
        due_date: inv.due_date,
        remaining: roundOre(inv.remaining),
        days_overdue: overdue,
        interest,
      }
    })
    .filter((line) => settings.includeNotDue || line.days_overdue > 0)
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.invoice_number.localeCompare(b.invoice_number))

  const overdueLines = lines.filter((l) => l.days_overdue > 0)
  const sum = (xs: StatementLine[], pick: (l: StatementLine) => number) =>
    roundOre(xs.reduce((acc, l) => acc + pick(l), 0))

  const invoicesTotal = sum(lines, (l) => l.remaining)
  const overdueTotal = sum(overdueLines, (l) => l.remaining)
  const notDueTotal = roundOre(invoicesTotal - overdueTotal)
  const interestTotal = sum(lines, (l) => l.interest)

  const feeUnit = isReminder && overdueLines.length > 0 ? feeForCustomer(settings, input.customerType) : 0
  const feeMode = feeUnit > 0 ? settings.feeMode : 'none'
  const feeTotal =
    feeMode === 'per_invoice'
      ? roundOre(feeUnit * overdueLines.length)
      : feeMode === 'per_document'
        ? feeUnit
        : 0

  const payAmount = isReminder
    ? roundOre(overdueTotal + interestTotal + (currency === 'SEK' ? feeTotal : 0))
    : invoicesTotal

  const interestRate =
    isReminder && overdueLines.length > 0
      ? calculateLatePaymentInterest({
          overdueAmount: 0,
          dueDate: overdueLines[0].due_date,
          asOfDate: input.asOfDate,
          overrideRate: input.interestRateOverride ?? null,
        }).rate
      : null

  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        input.customerId,
        kind,
        currency,
        input.payBy,
        feeMode,
        feeUnit,
        lines.map((l) => [l.invoice_id, l.remaining, l.due_date, l.interest]),
      ]),
    )
    .digest('hex')

  return {
    kind,
    currency,
    as_of_date: input.asOfDate,
    lines,
    totals: {
      invoices_total: invoicesTotal,
      overdue_total: overdueTotal,
      not_due_total: notDueTotal,
      interest_total: interestTotal,
      fee_total: feeTotal,
      overdue_count: overdueLines.length,
      pay_amount: payAmount,
    },
    fee_mode: feeMode,
    fee_unit: feeUnit,
    interest_rate: interestRate,
    fingerprint,
  }
}

/**
 * Next invoice_reminders level for an invoice that already has reminders at
 * `existingLevels`, or null when level 3 is used up. Mirrors core's escalation
 * so a collective reminder counts as the invoice's next reminder.
 */
export function nextReminderLevel(existingLevels: number[]): 1 | 2 | 3 | null {
  const highest = existingLevels.length > 0 ? Math.max(...existingLevels) : 0
  if (highest >= 3) return null
  return (highest + 1) as 1 | 2 | 3
}
