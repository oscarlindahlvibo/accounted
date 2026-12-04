export type FeeMode = 'none' | 'per_document' | 'per_invoice'
export type DocumentKind = 'invoice' | 'reminder'

export interface CollectiveInvoiceSettings {
  /** Prefix of the document number series, e.g. "SF-" gives SF-0001. */
  numberPrefix: string
  /** How the paminnelseavgift is charged on a reminder. */
  feeMode: FeeMode
  /** Fee towards consumers (privatperson). Hard capped at 60 kr. */
  feeConsumer: number
  /** Fee towards businesses. Must be agreed with the customer; capped as a sanity limit only. */
  feeBusiness: number
  /** Default number of days from today until the "pay by" date. */
  payByDays: number
  /** Include invoices that are open but not yet due. */
  includeNotDue: boolean
  /** Show and charge dröjsmålsränta on overdue invoices (reminders only). */
  includeInterest: boolean
  /** Free text appended to the e-mail and the PDF. */
  message: string
}

/** Per-customer exceptions kept next to the settings; absent means no exception. */
export interface CustomerOverride {
  /** Never send a collective reminder to this customer (a samlingsfaktura is still fine). */
  excludeFromReminders: boolean
  /** Never charge the reminder fee to this customer. */
  feeExempt: boolean
}

/** One open customer invoice, already reduced to what the document needs. */
export interface OpenInvoice {
  id: string
  invoice_number: string
  invoice_date: string | null
  due_date: string
  /** What the customer still owes on this invoice (SEK, after partial payments and ROT/RUT-avdrag). */
  remaining: number
}

export interface StatementLine {
  invoice_id: string
  invoice_number: string
  invoice_date: string | null
  due_date: string
  remaining: number
  days_overdue: number
  interest: number
}

export interface StatementTotals {
  /** Sum of remaining over all included invoices. */
  invoices_total: number
  /** Remaining on invoices past their due date. */
  overdue_total: number
  /** Remaining on invoices not yet due. */
  not_due_total: number
  interest_total: number
  /** Paminnelseavgift in SEK, whatever the document currency. */
  fee_total: number
  overdue_count: number
  /**
   * What the customer is asked to pay by the pay-by date:
   *  - reminder: overdue + interest + fee (not-due invoices are listed, never demanded early)
   *  - invoice:  everything open (the customer may settle all in one payment)
   * In the document currency. The fee is added only when that currency is SEK;
   * on a foreign-currency document it is a separate SEK amount (fee_total).
   */
  pay_amount: number
}

export interface Statement {
  kind: DocumentKind
  as_of_date: string
  lines: StatementLine[]
  totals: StatementTotals
  /** ISO currency of every amount except fee_total (the statutory fee is always SEK). */
  currency: string
  fee_mode: FeeMode
  /** Fee per charged unit (document or overdue invoice); 0 when no fee. */
  fee_unit: number
  interest_rate: number | null
  fingerprint: string
}
