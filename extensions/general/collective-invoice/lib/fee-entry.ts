/**
 * Journal entry for the paminnelseavgift charged on a collective reminder.
 *
 * Same convention as core's per-invoice reminder fee
 * (lib/bookkeeping/reminder-fee-entries.ts), so a company's books look the same
 * whichever way the reminder went out:
 *
 *   Debit  1510 Kundfordringar
 *   Credit 3990 Ovriga ersattningar, bidrag och intakter
 *
 * One verifikat per document, however many invoices it covers (in per-invoice
 * mode the amount is simply the sum). source_id is the collective document id,
 * and the document number is in the description, so the verifikat can be traced
 * back to the underlag the customer received.
 *
 * All writes go through the bookkeeping engine (voucher numbers, period locks
 * and balance checks are enforced there and by the DB triggers).
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import { roundOre } from '@/lib/money'
import { createJournalEntry, findFiscalPeriod } from '@/lib/bookkeeping/engine'
import type { CreateJournalEntryInput } from '@/types'

export interface CollectiveFeeEntryInput {
  collectiveInvoiceId: string
  /** The document number, e.g. SF-0007. */
  number: string
  companyId: string
  userId: string
  /** Total fee in SEK. */
  feeAmount: number
  /** entry_date, normally the send date. */
  asOfDate: string
}

/**
 * Returns the journal entry id, or null when there is nothing to book (zero
 * fee) or no open fiscal period covers the date. Throws on hard failures
 * (period locked, account missing); the caller decides how to surface them.
 */
export async function createCollectiveFeeEntry(
  supabase: SupabaseClient,
  input: CollectiveFeeEntryInput,
): Promise<string | null> {
  const amount = roundOre(input.feeAmount)
  if (!(amount > 0)) return null

  const fiscalPeriodId = await findFiscalPeriod(supabase, input.companyId, input.asOfDate)
  if (!fiscalPeriodId) return null

  const description = `Påminnelseavgift samlingsfaktura ${input.number}`
  const entry: CreateJournalEntryInput = {
    fiscal_period_id: fiscalPeriodId,
    entry_date: input.asOfDate,
    description,
    source_type: 'reminder_fee',
    source_id: input.collectiveInvoiceId,
    lines: [
      { account_number: '1510', debit_amount: amount, credit_amount: 0, line_description: description },
      { account_number: '3990', debit_amount: 0, credit_amount: amount, line_description: description },
    ],
  }

  const created = await createJournalEntry(supabase, input.companyId, input.userId, entry)
  return created.id
}
