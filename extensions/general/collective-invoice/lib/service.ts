import { renderToBuffer } from '@react-pdf/renderer'
import type { ExtensionContext } from '@/lib/extensions/types'
import { getEmailService } from '@/lib/email/service'
import { getSenderForCompany } from '@/lib/email/brand-sender'
import { resolveInvoiceSender } from '@/lib/email/invoice-sender'
import { prepareInvoicePdfRender } from '@/lib/invoices/pdf-render-helpers'
import {
  hasUsableInvoicePaymentAccount,
  resolveInvoicePaymentAccount,
} from '@/lib/invoices/payment-accounts'
import { roundOre } from '@/lib/money'
import { ISO_DATE_RE } from '@/lib/invariants'
import { reminderPrincipal } from '@/lib/email/reminder-templates'
import {
  downloadDocumentObject,
  linkToJournalEntry,
  uploadDocument,
} from '@/lib/core/documents/document-service'
import type { CompanySettings, Currency, Customer, Invoice } from '@/types'
import { buildStatement, nextReminderLevel } from './builder'
import { createCollectiveFeeEntry } from './fee-entry'
import { buildHtml, buildSubject, buildText } from './mail'
import { CollectiveInvoicePDF } from './pdf'
import { normalizeSettings } from './settings'
import type {
  CollectiveInvoiceSettings,
  CustomerOverride,
  DocumentKind,
  OpenInvoice,
  Statement,
} from '../types'

type Ctx = Pick<ExtensionContext, 'supabase' | 'companyId' | 'userId' | 'log' | 'settings'>

const today = () => new Date().toISOString().slice(0, 10)
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

const OPEN_STATUSES = ['sent', 'overdue', 'partially_paid']
/** Same customer + same figures within this window is treated as an accidental double send. */
const DUPLICATE_WINDOW_HOURS = 24
const SENDING_STALE_MINUTES = 5

/** A domain failure with a stable code the route turns into the response envelope. */
export class CollectiveError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message)
    this.name = 'CollectiveError'
  }
}

export async function loadSettings(ctx: Ctx): Promise<CollectiveInvoiceSettings> {
  const stored = await ctx.settings.get<Partial<CollectiveInvoiceSettings>>('settings')
  return normalizeSettings(stored)
}

async function loadCompany(ctx: Ctx): Promise<CompanySettings> {
  const { data, error } = await ctx.supabase
    .from('company_settings')
    .select('*')
    .eq('company_id', ctx.companyId)
    .single()
  if (error || !data) throw new CollectiveError('COMPANY_SETTINGS_NOT_FOUND', 'Company settings not found', 404)
  return data as CompanySettings
}

const OVERRIDES_KEY = 'customer_overrides'
const NO_OVERRIDE: CustomerOverride = { excludeFromReminders: false, feeExempt: false }

export async function loadOverrides(ctx: Ctx): Promise<Record<string, CustomerOverride>> {
  return (await ctx.settings.get<Record<string, CustomerOverride>>(OVERRIDES_KEY)) ?? {}
}

/** Set a customer's exceptions; an entry with both flags off is removed so the store stays small. */
export async function setOverride(
  ctx: Ctx,
  customerId: string,
  patch: Partial<CustomerOverride>,
): Promise<CustomerOverride> {
  await loadCustomer(ctx, customerId) // 404 for a customer of another company
  const all = await loadOverrides(ctx)
  const next: CustomerOverride = { ...NO_OVERRIDE, ...(all[customerId] ?? {}), ...patch }
  const { [customerId]: _old, ...rest } = all
  void _old
  await ctx.settings.set(OVERRIDES_KEY, next.excludeFromReminders || next.feeExempt ? { ...rest, [customerId]: next } : rest)
  return next
}

async function loadCustomer(ctx: Ctx, customerId: string): Promise<Customer> {
  const { data, error } = await ctx.supabase
    .from('customers')
    .select('*')
    .eq('id', customerId)
    .eq('company_id', ctx.companyId)
    .single()
  if (error || !data) throw new CollectiveError('CUSTOMER_NOT_FOUND', 'Customer not found', 404)
  return data as Customer
}

interface OpenInvoiceRow extends OpenInvoice {
  customer_id: string
  currency: string
}

/**
 * Open, payable invoices for the company (optionally one customer, optionally
 * one currency). Credit notes, proformas and invoices with an active credit
 * note are left out. Every row carries its currency: a document never mixes
 * currencies, so callers group by (customer, currency).
 */
async function loadOpenInvoices(
  ctx: Ctx,
  company: CompanySettings,
  customerId?: string,
  currency?: string,
): Promise<{ rows: OpenInvoiceRow[] }> {
  let query = ctx.supabase
    .from('invoices')
    .select('*, credit_notes:invoices!credited_invoice_id(id, status, creation_complete)')
    .eq('company_id', ctx.companyId)
    .in('status', OPEN_STATUSES)
    .eq('document_type', 'invoice')
    .is('credited_invoice_id', null)
    .order('due_date', { ascending: true })
    .limit(2000)
  if (customerId) query = query.eq('customer_id', customerId)
  if (currency) query = query.eq('currency', currency)

  const { data, error } = await query
  if (error) throw new CollectiveError('INVOICES_LOAD_FAILED', error.message, 500)

  const rows: OpenInvoiceRow[] = []

  for (const raw of (data ?? []) as Array<Invoice & { credit_notes?: Array<{ status: string; creation_complete?: boolean }> }>) {
    const activeCredit = (raw.credit_notes ?? []).some(
      (cn) => cn.status !== 'cancelled' && cn.creation_complete !== false,
    )
    if (activeCredit || !raw.invoice_number || !raw.due_date) continue
    // What the customer actually owes: "Att betala" (after ROT/RUT-avdrag and ore
    // rounding) minus what is already paid, never more than the recorded remainder.
    const toPay = reminderPrincipal(raw, company)
    const remaining = roundOre(
      Math.max(0, Math.min(raw.remaining_amount ?? toPay, toPay - (raw.paid_amount ?? 0))),
    )
    rows.push({
      id: raw.id,
      invoice_number: raw.invoice_number,
      invoice_date: raw.invoice_date ?? null,
      due_date: raw.due_date,
      remaining,
      customer_id: raw.customer_id,
      currency: raw.currency || 'SEK',
    })
  }
  return { rows }
}

export interface OverviewRow {
  customer_id: string
  currency: string
  name: string
  email: string | null
  customer_type: string
  open_count: number
  overdue_count: number
  invoices_total: number
  overdue_total: number
  max_days_overdue: number
  excluded_from_reminders: boolean
  fee_exempt: boolean
}

/** Every customer with open invoices, worst overdue first. */
export async function getOverview(ctx: Ctx): Promise<OverviewRow[]> {
  const company = await loadCompany(ctx)
  const { rows } = await loadOpenInvoices(ctx, company)
  const overrides = await loadOverrides(ctx)
  const asOf = today()

  // One overview row per (customer, currency): that is one document.
  const groups = new Map<string, OpenInvoiceRow[]>()
  for (const r of rows) {
    if (r.remaining <= 0) continue
    const key = `${r.customer_id}|${r.currency}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  }
  const ids = [...new Set(rows.map((r) => r.customer_id))]
  if (ids.length === 0) return []

  const { data: customers, error } = await ctx.supabase
    .from('customers')
    .select('id, name, email, customer_type')
    .eq('company_id', ctx.companyId)
    .in('id', ids)
  if (error) throw new CollectiveError('CUSTOMERS_LOAD_FAILED', error.message, 500)

  const out: OverviewRow[] = []
  for (const c of (customers ?? []) as Array<Pick<Customer, 'id' | 'name' | 'email' | 'customer_type'>>) {
    for (const [key, list] of groups) {
      const [customerId, currency] = key.split('|')
      if (customerId !== c.id) continue
      const overdue = list.filter((i) => i.due_date < asOf)
      out.push({
        customer_id: c.id,
        currency,
        name: c.name,
        email: c.email,
        customer_type: c.customer_type,
        open_count: list.length,
        overdue_count: overdue.length,
        invoices_total: roundOre(list.reduce((s, i) => s + i.remaining, 0)),
        overdue_total: roundOre(overdue.reduce((s, i) => s + i.remaining, 0)),
        max_days_overdue: overdue.reduce(
          (m, i) => Math.max(m, Math.floor((Date.parse(asOf) - Date.parse(i.due_date)) / 86_400_000)),
          0,
        ),
        excluded_from_reminders: overrides[c.id]?.excludeFromReminders ?? false,
        fee_exempt: overrides[c.id]?.feeExempt ?? false,
      })
    }
  }
  return out.sort(
    (a, b) => b.max_days_overdue - a.max_days_overdue || b.invoices_total - a.invoices_total,
  )
}

export interface PrepareInput {
  customerId: string
  /** ISO currency; one document covers one currency. Default SEK. */
  currency?: string
  kind: DocumentKind
  payBy?: string
}

export interface Prepared {
  statement: Statement
  customer: Customer
  company: CompanySettings
  settings: CollectiveInvoiceSettings
  payBy: string
  currency: string
  override: CustomerOverride
}

export function resolvePayBy(input: string | undefined, settings: CollectiveInvoiceSettings): string {
  const min = today()
  const max = addDays(min, 120)
  const payBy = input ?? addDays(min, settings.payByDays)
  if (!ISO_DATE_RE.test(payBy) || Number.isNaN(Date.parse(payBy)) || payBy < min || payBy > max) {
    throw new CollectiveError('INVALID_PAY_BY', 'Pay-by date must be between today and 120 days ahead', 400)
  }
  return payBy
}

/** Recompute the statement from live data. Used by both preview and send so they can never disagree. */
export async function prepare(ctx: Ctx, input: PrepareInput): Promise<Prepared> {
  const [baseSettings, company, customer, overrides] = await Promise.all([
    loadSettings(ctx),
    loadCompany(ctx),
    loadCustomer(ctx, input.customerId),
    loadOverrides(ctx),
  ])
  const override = { ...NO_OVERRIDE, ...(overrides[input.customerId] ?? {}) }
  // A fee-exempt customer is simply built without a fee; the stored settings stay untouched.
  const settings = override.feeExempt ? { ...baseSettings, feeMode: 'none' as const } : baseSettings
  const payBy = resolvePayBy(input.payBy, settings)
  const currency = (input.currency ?? 'SEK').toUpperCase()
  const { rows } = await loadOpenInvoices(ctx, company, customer.id, currency)

  const statement = buildStatement({
    customerId: customer.id,
    customerType: customer.customer_type,
    kind: input.kind,
    currency,
    invoices: rows,
    asOfDate: today(),
    payBy,
    settings,
    interestRateOverride: company.reminder_interest_rate_override ?? null,
  })
  return { statement, customer, company, settings, payBy, currency, override }
}

export async function renderPdf(args: {
  number: string
  prepared: Pick<Prepared, 'statement' | 'customer' | 'company' | 'settings' | 'payBy'>
  issueDate: string
  preview?: boolean
}): Promise<Buffer> {
  const { statement, customer, company, settings, payBy } = args.prepared
  // No currency argument: that skips the per-invoice payment-account assertion (we check it ourselves)
  // while still resolving the company logo into something react-pdf can draw.
  const { company: renderCompany } = await prepareInvoicePdfRender(company)
  const currency = (statement.currency ?? 'SEK') as Currency
  const account = resolveInvoicePaymentAccount(company, currency)
  const feeAccount = currency === 'SEK' ? null : resolveInvoicePaymentAccount(company, 'SEK')
  return renderToBuffer(
    CollectiveInvoicePDF({
      number: args.number,
      statement,
      customer,
      company: renderCompany,
      account,
      feeAccount,
      issueDate: args.issueDate,
      payBy,
      message: settings.message,
      preview: args.preview,
    }),
  )
}

export function assertSendable(p: Prepared): void {
  const { statement, customer, company } = p
  if (statement.lines.length === 0) {
    throw new CollectiveError('NOTHING_TO_SEND', 'No open invoices to include', 400)
  }
  if (statement.kind === 'reminder' && statement.totals.overdue_count === 0) {
    throw new CollectiveError('NO_OVERDUE', 'No overdue invoices: nothing to remind about', 400)
  }
  if (statement.kind === 'reminder' && p.override?.excludeFromReminders) {
    throw new CollectiveError('CUSTOMER_EXCLUDED', 'This customer is excluded from reminders', 400)
  }
  if (!customer.email) {
    throw new CollectiveError('CUSTOMER_EMAIL_MISSING', 'Customer has no e-mail address', 400)
  }
  const currency = (statement.currency ?? 'SEK') as Currency
  if (!hasUsableInvoicePaymentAccount(resolveInvoicePaymentAccount(company, currency), currency)) {
    throw new CollectiveError(
      'PAYMENT_ACCOUNT_MISSING',
      `No ${currency} payment account is configured, so the customer would have nothing to pay to`,
      400,
    )
  }
  // The statutory fee is always SEK: on a foreign-currency document it needs a SEK account of its own.
  if (
    currency !== 'SEK' &&
    statement.totals.fee_total > 0 &&
    !hasUsableInvoicePaymentAccount(resolveInvoicePaymentAccount(company, 'SEK'), 'SEK')
  ) {
    throw new CollectiveError(
      'PAYMENT_ACCOUNT_MISSING',
      'The reminder fee is charged in SEK but no SEK payment account is configured',
      400,
    )
  }
}

export interface SendInput extends PrepareInput {
  /** Fingerprint from the preview the user confirmed; the send is refused if the data moved since. */
  fingerprint: string
  /** Total the user saw; belt and braces next to the fingerprint. */
  expectedPayAmount: number
}

export interface SendResult {
  id: string
  number: string
  status: 'sent'
  pay_amount: number
  fee_journal_entry_id: string | null
  warnings: string[]
}

export async function sendDocument(ctx: Ctx, input: SendInput): Promise<SendResult> {
  const prepared = await prepare(ctx, input)
  assertSendable(prepared)
  const { statement, customer, company, settings, payBy } = prepared

  if (statement.fingerprint !== input.fingerprint || statement.totals.pay_amount !== input.expectedPayAmount) {
    throw new CollectiveError(
      'STATEMENT_CHANGED',
      'The open invoices changed since the preview. Review the new figures and send again.',
      409,
    )
  }

  await assertNotRecentlySent(ctx, customer.id, statement.fingerprint)

  const language: 'sv' | 'en' = customer.language === 'en' ? 'en' : 'sv'
  const issueDate = today()

  // Allocate the number and store the document atomically (gap-free series).
  const { data: created, error: createError } = await ctx.supabase.rpc('create_collective_invoice', {
    p_company_id: ctx.companyId,
    p_user_id: ctx.userId,
    p_customer_id: customer.id,
    p_prefix: settings.numberPrefix,
    p_kind: statement.kind,
    p_email_to: customer.email,
    p_subject: null,
    p_pay_by: payBy,
    p_fee_mode: statement.fee_mode,
    p_fee_amount: statement.totals.fee_total,
    p_interest_total: statement.totals.interest_total,
    p_invoices_total: statement.totals.invoices_total,
    p_total_due: statement.totals.pay_amount,
    p_fingerprint: statement.fingerprint,
    p_snapshot: {
      issue_date: issueDate,
      statement,
      customer: { name: customer.name, language, type: customer.customer_type },
      settings: { message: settings.message },
    },
    p_currency: statement.currency,
    p_lines: statement.lines.map((l) => ({
      invoice_id: l.invoice_id,
      invoice_number: l.invoice_number,
      due_date: l.due_date,
      remaining: l.remaining,
      days_overdue: l.days_overdue,
      interest: l.interest,
    })),
  })
  const row = Array.isArray(created) ? created[0] : created
  if (createError || !row) {
    throw new CollectiveError('CREATE_FAILED', createError?.message ?? 'Could not create the document', 500)
  }
  const documentId = row.collective_invoice_id as string
  const number = row.number as string

  // Render and send. The number is already consumed, so a failure here leaves a
  // 'failed' document with that number (the series stays gap-free).
  let pdf: Buffer
  try {
    pdf = await renderPdf({ number, prepared, issueDate })
    const mailInput = {
      number,
      customerName: customer.name,
      companyName: company.company_name ?? '',
      statement,
      payBy,
      message: settings.message,
      language,
    }
    const subject = buildSubject(mailInput)
    const brandSender = await getSenderForCompany(ctx.companyId)
    const sender = await resolveInvoiceSender(ctx.supabase, ctx.companyId, company.company_name)
    const result = await getEmailService().sendEmail({
      to: customer.email as string,
      subject,
      html: buildHtml(mailInput),
      text: buildText(mailInput),
      replyTo: company.email || undefined,
      fromName: company.company_name || undefined,
      ...(brandSender.fromAddress ? { fromAddress: brandSender.fromAddress } : {}),
      from: sender,
      attachments: [{ filename: `${number}.pdf`, content: pdf, contentType: 'application/pdf' }],
    })
    if (!result.success) throw new Error(result.error ?? 'E-mail provider refused the message')
    await ctx.supabase
      .from('collective_invoices')
      .update({ status: 'sent', sent_at: new Date().toISOString(), subject })
      .eq('id', documentId)
      .eq('company_id', ctx.companyId)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await ctx.supabase
      .from('collective_invoices')
      .update({ status: 'failed', error_message: message.slice(0, 500) })
      .eq('id', documentId)
      .eq('company_id', ctx.companyId)
    throw new CollectiveError('EMAIL_FAILED', message, 502)
  }

  // From here the customer has the document: nothing below may throw.
  const warnings: string[] = []

  if (statement.kind === 'reminder') {
    try {
      await recordCoreReminders(ctx, customer, statement)
    } catch (err) {
      ctx.log.warn('collective-invoice: could not record core reminders', err)
      warnings.push('REMINDER_ROWS_FAILED')
    }
  }

  // Archive exactly what the customer received (WORM, 7-year retention). Failure only warns:
  // the document can still be re-rendered from its snapshot.
  let archivedId: string | null = null
  try {
    archivedId = await archivePdf(ctx, documentId, number, pdf, issueDate)
  } catch (err) {
    ctx.log.warn('collective-invoice: could not archive the sent PDF', err)
    warnings.push('ARCHIVE_FAILED')
  }

  let feeEntryId: string | null = null
  if (statement.totals.fee_total > 0) {
    try {
      feeEntryId = await bookFee(ctx, documentId, number, statement.totals.fee_total, issueDate)
      if (!feeEntryId) warnings.push('FEE_NOT_BOOKED_NO_PERIOD')
      else if (archivedId) await linkArchiveToEntry(ctx, archivedId, feeEntryId)
    } catch (err) {
      ctx.log.error('collective-invoice: fee booking failed', err)
      warnings.push('FEE_NOT_BOOKED')
    }
  }

  return {
    id: documentId,
    number,
    status: 'sent',
    pay_amount: statement.totals.pay_amount,
    fee_journal_entry_id: feeEntryId,
    warnings,
  }
}

/** Store the PDF the customer received as an immutable document and remember its id on the snapshot. */
async function archivePdf(
  ctx: Ctx,
  documentId: string,
  number: string,
  pdf: Buffer,
  issueDate: string,
): Promise<string> {
  const buffer = new Uint8Array(pdf).buffer as ArrayBuffer
  const doc = await uploadDocument(
    ctx.supabase,
    ctx.userId,
    ctx.companyId,
    { name: `${number}.pdf`, buffer, type: 'application/pdf' },
    { upload_source: 'system', extractionOwner: 'none' },
  )
  const { data: row } = await ctx.supabase
    .from('collective_invoices')
    .select('snapshot')
    .eq('id', documentId)
    .eq('company_id', ctx.companyId)
    .maybeSingle()
  const snapshot = { ...((row?.snapshot as Record<string, unknown> | null) ?? {}), archived_document_id: doc.id, issue_date: issueDate }
  await ctx.supabase
    .from('collective_invoices')
    .update({ snapshot })
    .eq('id', documentId)
    .eq('company_id', ctx.companyId)
  return doc.id
}

async function linkArchiveToEntry(ctx: Ctx, archivedId: string, entryId: string): Promise<void> {
  try {
    await linkToJournalEntry(ctx.supabase, ctx.companyId, archivedId, entryId)
  } catch (err) {
    ctx.log.warn('collective-invoice: could not link the archived PDF to the fee entry', err)
  }
}

async function assertNotRecentlySent(ctx: Ctx, customerId: string, fingerprint: string): Promise<void> {
  const since = new Date(Date.now() - DUPLICATE_WINDOW_HOURS * 3_600_000).toISOString()
  const sendingSince = new Date(Date.now() - SENDING_STALE_MINUTES * 60_000).toISOString()
  const { data } = await ctx.supabase
    .from('collective_invoices')
    .select('id, status, created_at')
    .eq('company_id', ctx.companyId)
    .eq('customer_id', customerId)
    .eq('fingerprint', fingerprint)
    .in('status', ['sent', 'sending'])
    .gte('created_at', since)
  const blocking = (data ?? []).some(
    (r: { status: string; created_at: string }) => r.status === 'sent' || r.created_at >= sendingSince,
  )
  if (blocking) {
    throw new CollectiveError(
      'ALREADY_SENT',
      'An identical document was sent to this customer in the last 24 hours',
      409,
    )
  }
}

/**
 * A collective reminder counts as each overdue invoice's next reminder, so
 * core's automatic reminder cron does not also dun the same invoice at the same
 * level (and does not add a second fee: the fee lives on the collective document).
 */
async function recordCoreReminders(ctx: Ctx, customer: Customer, statement: Statement): Promise<void> {
  const overdue = statement.lines.filter((l) => l.days_overdue > 0)
  if (overdue.length === 0) return

  const { data: existing } = await ctx.supabase
    .from('invoice_reminders')
    .select('invoice_id, reminder_level')
    .in('invoice_id', overdue.map((l) => l.invoice_id))
  const levels = new Map<string, number[]>()
  for (const r of (existing ?? []) as Array<{ invoice_id: string; reminder_level: number }>) {
    levels.set(r.invoice_id, [...(levels.get(r.invoice_id) ?? []), r.reminder_level])
  }

  const rows = overdue.flatMap((l) => {
    const level = nextReminderLevel(levels.get(l.invoice_id) ?? [])
    if (!level) return []
    return [
      {
        invoice_id: l.invoice_id,
        user_id: ctx.userId,
        company_id: ctx.companyId,
        reminder_level: level,
        email_to: customer.email as string,
        interest_amount: l.interest,
        interest_rate: statement.interest_rate,
        interest_from_date: l.due_date,
        interest_days: l.days_overdue,
        reminder_fee: 0,
        fee_journal_entry_id: null,
      },
    ]
  })
  if (rows.length === 0) return
  const { error } = await ctx.supabase.from('invoice_reminders').insert(rows)
  if (error) throw new Error(error.message)
}

async function bookFee(
  ctx: Ctx,
  documentId: string,
  number: string,
  feeAmount: number,
  asOfDate: string,
): Promise<string | null> {
  const entryId = await createCollectiveFeeEntry(ctx.supabase, {
    collectiveInvoiceId: documentId,
    number,
    companyId: ctx.companyId,
    userId: ctx.userId,
    feeAmount,
    asOfDate,
  })
  if (entryId) {
    await ctx.supabase
      .from('collective_invoices')
      .update({ fee_journal_entry_id: entryId })
      .eq('id', documentId)
      .eq('company_id', ctx.companyId)
  }
  return entryId
}

/** Retry booking the fee for a sent document whose first attempt failed or found no open period. */
export async function retryFeeBooking(ctx: Ctx, documentId: string): Promise<{ fee_journal_entry_id: string }> {
  const { data: doc } = await ctx.supabase
    .from('collective_invoices')
    .select('id, number, status, fee_amount, fee_journal_entry_id, snapshot')
    .eq('id', documentId)
    .eq('company_id', ctx.companyId)
    .maybeSingle()
  if (!doc) throw new CollectiveError('NOT_FOUND', 'Document not found', 404)
  if (doc.status !== 'sent') throw new CollectiveError('NOT_SENT', 'Only a sent document can have its fee booked', 400)
  if (!(Number(doc.fee_amount) > 0)) throw new CollectiveError('NO_FEE', 'The document carries no fee', 400)
  if (doc.fee_journal_entry_id) throw new CollectiveError('ALREADY_BOOKED', 'The fee is already booked', 409)

  const issueDate = (doc.snapshot as { issue_date?: string } | null)?.issue_date ?? today()
  const entryId = await bookFee(ctx, doc.id, doc.number, Number(doc.fee_amount), issueDate)
  if (!entryId) throw new CollectiveError('NO_OPEN_PERIOD', 'No open fiscal period covers the document date', 409)
  const archived = (doc.snapshot as { archived_document_id?: string } | null)?.archived_document_id
  if (archived) await linkArchiveToEntry(ctx, archived, entryId)
  return { fee_journal_entry_id: entryId }
}

export interface HistoryRow {
  id: string
  number: string
  kind: DocumentKind
  status: string
  customer_id: string
  customer_name: string | null
  email_to: string | null
  pay_by: string
  invoices_total: number
  fee_amount: number
  interest_total: number
  total_due: number
  currency: string
  fee_journal_entry_id: string | null
  sent_at: string | null
  created_at: string
}

export async function listHistory(ctx: Ctx, limit = 100): Promise<HistoryRow[]> {
  const { data, error } = await ctx.supabase
    .from('collective_invoices')
    .select(
      'id, number, kind, status, customer_id, email_to, pay_by, invoices_total, fee_amount, interest_total, total_due, currency, fee_journal_entry_id, sent_at, created_at, customer:customers(name)',
    )
    .eq('company_id', ctx.companyId)
    .order('created_at', { ascending: false })
    .limit(Math.min(Math.max(limit, 1), 200))
  if (error) throw new CollectiveError('HISTORY_LOAD_FAILED', error.message, 500)
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => {
    const customer = r.customer as { name?: string } | Array<{ name?: string }> | null
    const name = Array.isArray(customer) ? customer[0]?.name : customer?.name
    const { customer: _omit, ...rest } = r
    void _omit
    return { ...(rest as unknown as HistoryRow), customer_name: name ?? null }
  })
}

/** Re-render a stored document from its snapshot (live company branding, stored figures). */
export async function renderStoredPdf(ctx: Ctx, documentId: string): Promise<{ pdf: Buffer; number: string }> {
  const { data: doc } = await ctx.supabase
    .from('collective_invoices')
    .select('id, number, customer_id, pay_by, snapshot')
    .eq('id', documentId)
    .eq('company_id', ctx.companyId)
    .maybeSingle()
  if (!doc) throw new CollectiveError('NOT_FOUND', 'Document not found', 404)

  const archivedId = (doc.snapshot as { archived_document_id?: string } | null)?.archived_document_id
  if (archivedId) {
    const original = await readArchivedPdf(ctx, archivedId)
    if (original) return { pdf: original, number: doc.number }
  }

  const [company, customer, settings] = await Promise.all([
    loadCompany(ctx),
    loadCustomer(ctx, doc.customer_id),
    loadSettings(ctx),
  ])
  const snap = doc.snapshot as { issue_date: string; statement: Statement; settings?: { message?: string } }
  const pdf = await renderPdf({
    number: doc.number,
    issueDate: snap.issue_date,
    prepared: {
      statement: snap.statement,
      customer,
      company,
      settings: { ...settings, message: snap.settings?.message ?? settings.message },
      payBy: doc.pay_by,
    },
  })
  return { pdf, number: doc.number }
}

/** The exact bytes the customer received, or null when the archive cannot be read (caller re-renders). */
async function readArchivedPdf(ctx: Ctx, archivedId: string): Promise<Buffer | null> {
  const { data: att } = await ctx.supabase
    .from('document_attachments')
    .select('storage_path')
    .eq('id', archivedId)
    .eq('company_id', ctx.companyId)
    .maybeSingle()
  if (!att?.storage_path) return null
  const { blob } = await downloadDocumentObject(ctx.supabase, att.storage_path, ctx.companyId)
  return blob ? Buffer.from(await blob.arrayBuffer()) : null
}

/** Most documents one bulk request may preview or send; keeps a request inside the serverless time limit. */
export const BULK_LIMIT = 25

export interface BulkTarget {
  customerId: string
  currency?: string
  kind: DocumentKind
}

export interface BulkPreviewItem {
  customer_id: string
  currency: string
  kind: DocumentKind
  customer_name: string | null
  line_count: number
  overdue_count: number
  pay_amount: number
  fee_total: number
  fingerprint: string
  pay_by: string
  /** Error code when this document cannot be sent (no e-mail, no payment account, ...), else null. */
  blocker: string | null
}

/** Preview several documents at once; one that cannot be built is reported, never fatal for the rest. */
export async function previewBulk(ctx: Ctx, targets: BulkTarget[], payBy?: string): Promise<BulkPreviewItem[]> {
  if (targets.length > BULK_LIMIT) {
    throw new CollectiveError('BULK_LIMIT', `At most ${BULK_LIMIT} documents per batch`, 400)
  }
  const out: BulkPreviewItem[] = []
  for (const t of targets) {
    const currency = (t.currency ?? 'SEK').toUpperCase()
    try {
      const p = await prepare(ctx, { customerId: t.customerId, currency, kind: t.kind, payBy })
      let blocker: string | null = null
      try {
        assertSendable(p)
      } catch (err) {
        blocker = err instanceof CollectiveError ? err.code : 'INTERNAL_ERROR'
      }
      out.push({
        customer_id: t.customerId,
        currency,
        kind: t.kind,
        customer_name: p.customer.name,
        line_count: p.statement.lines.length,
        overdue_count: p.statement.totals.overdue_count,
        pay_amount: p.statement.totals.pay_amount,
        fee_total: p.statement.totals.fee_total,
        fingerprint: p.statement.fingerprint,
        pay_by: p.payBy,
        blocker,
      })
    } catch (err) {
      if (!(err instanceof CollectiveError)) throw err
      out.push({
        customer_id: t.customerId,
        currency,
        kind: t.kind,
        customer_name: null,
        line_count: 0,
        overdue_count: 0,
        pay_amount: 0,
        fee_total: 0,
        fingerprint: '',
        pay_by: payBy ?? '',
        blocker: err.code,
      })
    }
  }
  return out
}

export interface BulkSendTarget extends BulkTarget {
  fingerprint: string
  expectedPayAmount: number
}

export type BulkSendResult =
  | { customer_id: string; currency: string; ok: true; number: string; warnings: string[] }
  | { customer_id: string; currency: string; ok: false; code: string }

/**
 * Send several documents one after another. Each goes through the same checks
 * as a single send (fingerprint, duplicate guard, numbering), so a changed or
 * unsendable customer fails alone and the rest still go out.
 */
export async function sendBulk(ctx: Ctx, targets: BulkSendTarget[], payBy?: string): Promise<BulkSendResult[]> {
  if (targets.length > BULK_LIMIT) {
    throw new CollectiveError('BULK_LIMIT', `At most ${BULK_LIMIT} documents per batch`, 400)
  }
  const results: BulkSendResult[] = []
  for (const t of targets) {
    const currency = (t.currency ?? 'SEK').toUpperCase()
    try {
      const r = await sendDocument(ctx, {
        customerId: t.customerId,
        currency,
        kind: t.kind,
        payBy,
        fingerprint: t.fingerprint,
        expectedPayAmount: t.expectedPayAmount,
      })
      results.push({ customer_id: t.customerId, currency, ok: true, number: r.number, warnings: r.warnings })
    } catch (err) {
      if (!(err instanceof CollectiveError)) {
        ctx.log.error('collective-invoice: unexpected bulk send failure', err)
        results.push({ customer_id: t.customerId, currency, ok: false, code: 'INTERNAL_ERROR' })
        continue
      }
      results.push({ customer_id: t.customerId, currency, ok: false, code: err.code })
    }
  }
  return results
}
