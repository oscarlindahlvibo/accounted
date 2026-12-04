import { beforeEach, describe, expect, it, vi } from 'vitest'
import { roundOre } from '@/lib/money'
import { createQueuedMockSupabase } from '@/tests/helpers'

const sendEmail = vi.fn()
const createFeeEntry = vi.fn()

vi.mock('@/lib/email/service', () => ({ getEmailService: () => ({ sendEmail }) }))
vi.mock('@/lib/email/brand-sender', () => ({
  getSenderForCompany: vi.fn().mockResolvedValue({ fromAddress: null, fromName: null, replyTo: null, brand: null }),
}))
vi.mock('@/lib/email/invoice-sender', () => ({ resolveInvoiceSender: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/invoices/pdf-render-helpers', () => ({
  prepareInvoicePdfRender: vi.fn(async (company: unknown) => ({ company })),
}))
const uploadDocument = vi.fn()
const linkToJournalEntry = vi.fn()
vi.mock('@/lib/core/documents/document-service', () => ({
  uploadDocument: (...args: unknown[]) => uploadDocument(...args),
  linkToJournalEntry: (...args: unknown[]) => linkToJournalEntry(...args),
  downloadDocumentObject: vi.fn(),
}))
vi.mock('../lib/fee-entry', () => ({
  createCollectiveFeeEntry: (...args: unknown[]) => createFeeEntry(...args),
}))

import {
  CollectiveError,
  getOverview,
  prepare,
  retryFeeBooking,
  sendDocument,
  assertSendable,
  sendBulk,
  previewBulk,
  setOverride,
  BULK_LIMIT,
} from '../lib/service'

const TODAY = new Date().toISOString().slice(0, 10)
const daysFromToday = (n: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

const company = {
  company_id: 'co-1',
  company_name: 'Mitt Bolag AB',
  email: 'faktura@bolag.test',
  bankgiro: '123-4567',
  ore_rounding: false,
  reminder_interest_rate_override: null,
}
const customer = (over: Record<string, unknown> = {}) => ({
  id: 'cust-1',
  name: 'Kund AB',
  email: 'kund@example.test',
  customer_type: 'swedish_business',
  language: 'sv',
  ...over,
})
const invoice = (id: string, dueInDays: number, over: Record<string, unknown> = {}) => ({
  id,
  invoice_number: `F-${id}`,
  invoice_date: daysFromToday(-60),
  due_date: daysFromToday(dueInDays),
  status: dueInDays < 0 ? 'overdue' : 'sent',
  currency: 'SEK',
  total: 1000,
  remaining_amount: 1000,
  paid_amount: 0,
  deduction_total: 0,
  ore_rounding: false,
  customer_id: 'cust-1',
  credit_notes: [],
  ...over,
})

function makeCtx() {
  const mock = createQueuedMockSupabase()
  const ctx = {
    supabase: mock.supabase as never,
    companyId: 'co-1',
    userId: 'user-1',
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    settings: { get: vi.fn().mockResolvedValue(null), set: vi.fn(), clear: vi.fn() },
  }
  return { ctx, mock }
}

/** Queue for prepare(): company_settings, customers, invoices (in from() call order). */
function queuePrepare(mock: ReturnType<typeof createQueuedMockSupabase>, invoices: unknown[], cust = customer(), comp = company) {
  mock.enqueueMany([{ data: comp }, { data: cust }, { data: invoices }])
}

const defaultInvoices = () => [invoice('1', -30), invoice('2', 15)]

beforeEach(() => {
  vi.clearAllMocks()
  sendEmail.mockResolvedValue({ success: true, messageId: 'm-1' })
  createFeeEntry.mockResolvedValue('je-1')
  uploadDocument.mockResolvedValue({ id: 'doc-9' })
  linkToJournalEntry.mockResolvedValue({})
})

describe('prepare', () => {
  it('builds a reminder from live invoices: overdue demanded, not-due informational', async () => {
    const { ctx, mock } = makeCtx()
    queuePrepare(mock, defaultInvoices())
    const p = await prepare(ctx, { customerId: 'cust-1', kind: 'reminder' })
    expect(p.statement.totals.overdue_total).toBe(1000)
    expect(p.statement.totals.not_due_total).toBe(1000)
    expect(p.statement.totals.fee_total).toBe(60)
    expect(p.statement.totals.pay_amount).toBeGreaterThan(1060)
  })

  it('404s for an unknown customer', async () => {
    const { ctx, mock } = makeCtx()
    mock.enqueueMany([{ data: company }, { data: null, error: { message: 'none' } }, { data: [] }])
    await expect(prepare(ctx, { customerId: 'nope', kind: 'reminder' })).rejects.toMatchObject({
      code: 'CUSTOMER_NOT_FOUND',
      status: 404,
    })
  })

  it('rejects a pay-by date in the past or too far ahead', async () => {
    for (const payBy of [daysFromToday(-1), daysFromToday(121)]) {
      const { ctx, mock } = makeCtx()
      queuePrepare(mock, [])
      await expect(prepare(ctx, { customerId: 'cust-1', kind: 'reminder', payBy })).rejects.toMatchObject({
        code: 'INVALID_PAY_BY',
      })
    }
  })

  it('builds one document per currency and asks the database for that currency only', async () => {
    const { ctx, mock } = makeCtx()
    queuePrepare(mock, [invoice('2', -30, { currency: 'EUR' })])
    const p = await prepare(ctx, { customerId: 'cust-1', kind: 'reminder', currency: 'EUR' })
    expect(p.currency).toBe('EUR')
    expect(p.statement.currency).toBe('EUR')
    expect(p.statement.lines).toHaveLength(1)
    // The fee is SEK and is not added to a EUR amount to pay.
    expect(p.statement.totals.pay_amount).toBe(
      roundOre(p.statement.totals.overdue_total + p.statement.totals.interest_total),
    )
    expect(p.statement.totals.fee_total).toBeGreaterThan(0)
  })

  it('owes only "Att betala": ROT/RUT deduction and partial payments reduce the remainder', async () => {
    const { ctx, mock } = makeCtx()
    queuePrepare(mock, [
      invoice('1', -30, { deduction_total: 300, remaining_amount: 1000 }),
      invoice('2', -30, { paid_amount: 400, remaining_amount: 600 }),
    ])
    const p = await prepare(ctx, { customerId: 'cust-1', kind: 'invoice' })
    const byId = Object.fromEntries(p.statement.lines.map((l) => [l.invoice_id, l.remaining]))
    expect(byId['1']).toBe(700)
    expect(byId['2']).toBe(600)
  })

  it('skips invoices that have an active credit note', async () => {
    const { ctx, mock } = makeCtx()
    queuePrepare(mock, [
      invoice('1', -30, { credit_notes: [{ id: 'cn', status: 'sent', creation_complete: true }] }),
      invoice('2', -30),
    ])
    const p = await prepare(ctx, { customerId: 'cust-1', kind: 'reminder' })
    expect(p.statement.lines.map((l) => l.invoice_id)).toEqual(['2'])
  })
})

async function fingerprintFor(invoices: unknown[], cust = customer(), comp = company) {
  const { ctx, mock } = makeCtx()
  queuePrepare(mock, invoices, cust, comp)
  const p = await prepare(ctx, { customerId: 'cust-1', kind: 'reminder' })
  return { fingerprint: p.statement.fingerprint, pay: p.statement.totals.pay_amount }
}

/** Full from()/rpc() call order of a successful reminder send. */
function queueSend(
  mock: ReturnType<typeof createQueuedMockSupabase>,
  invoices: unknown[],
  opts: { cust?: unknown; comp?: unknown; recent?: unknown[] } = {},
) {
  queuePrepare(mock, invoices, (opts.cust ?? customer()) as never, (opts.comp ?? company) as never)
  mock.enqueue({ data: opts.recent ?? [] }) // collective_invoices duplicate check
  mock.enqueue({ data: [{ collective_invoice_id: 'ci-1', number: 'SF-0001', series_seq: 1 }] }) // rpc
  mock.enqueue({ data: null }) // update status sent
  mock.enqueue({ data: [] }) // invoice_reminders select
  mock.enqueue({ data: null }) // invoice_reminders insert
  mock.enqueue({ data: null }) // update fee_journal_entry_id
}

describe('sendDocument', () => {
  it('sends the PDF, records core reminders at the next level and books the fee once', async () => {
    const invoices = defaultInvoices()
    const { fingerprint, pay } = await fingerprintFor(invoices)
    const { ctx, mock } = makeCtx()
    queueSend(mock, invoices)

    const result = await sendDocument(ctx, {
      customerId: 'cust-1',
      kind: 'reminder',
      fingerprint,
      expectedPayAmount: pay,
    })

    expect(result).toMatchObject({ number: 'SF-0001', status: 'sent', fee_journal_entry_id: 'je-1', warnings: [] })

    const mail = sendEmail.mock.calls[0][0]
    expect(mail.to).toBe('kund@example.test')
    expect(mail.subject).toContain('SF-0001')
    expect(mail.attachments[0].filename).toBe('SF-0001.pdf')
    expect(mail.attachments[0].content.subarray(0, 5).toString()).toBe('%PDF-')

    expect(createFeeEntry).toHaveBeenCalledTimes(1)
    expect(createFeeEntry.mock.calls[0][1]).toMatchObject({
      collectiveInvoiceId: 'ci-1',
      number: 'SF-0001',
      feeAmount: 60,
      companyId: 'co-1',
    })

    const [rows] = mock.findCall('invoice_reminders', 'insert') as [Array<Record<string, unknown>>]
    expect(rows).toHaveLength(1) // only the overdue invoice
    expect(rows[0]).toMatchObject({ invoice_id: '1', reminder_level: 1, reminder_fee: 0, company_id: 'co-1' })

    const rpcArgs = mock.findCall('rpc:create_collective_invoice', 'select')
    void rpcArgs
    expect(mock.supabase.rpc).toHaveBeenCalledWith(
      'create_collective_invoice',
      expect.objectContaining({ p_prefix: 'SF-', p_kind: 'reminder', p_fee_mode: 'per_document', p_fee_amount: 60 }),
    )
  })

  it('archives the PDF the customer received and links it to the fee verifikat', async () => {
    const invoices = defaultInvoices()
    const { fingerprint, pay } = await fingerprintFor(invoices)
    const { ctx, mock } = makeCtx()
    queueSend(mock, invoices)

    await sendDocument(ctx, { customerId: 'cust-1', kind: 'reminder', fingerprint, expectedPayAmount: pay })

    expect(uploadDocument).toHaveBeenCalledTimes(1)
    const [, , companyId, file, meta] = uploadDocument.mock.calls[0]
    expect(companyId).toBe('co-1')
    expect(file).toMatchObject({ name: 'SF-0001.pdf', type: 'application/pdf' })
    expect(meta).toMatchObject({ upload_source: 'system' })
    expect(linkToJournalEntry).toHaveBeenCalledWith(expect.anything(), 'co-1', 'doc-9', 'je-1')
  })

  it('still reports success, with a warning, when archiving fails', async () => {
    uploadDocument.mockRejectedValue(new Error('storage down'))
    const invoices = defaultInvoices()
    const { fingerprint, pay } = await fingerprintFor(invoices)
    const { ctx, mock } = makeCtx()
    queueSend(mock, invoices)

    const result = await sendDocument(ctx, { customerId: 'cust-1', kind: 'reminder', fingerprint, expectedPayAmount: pay })

    expect(result.status).toBe('sent')
    expect(result.warnings).toContain('ARCHIVE_FAILED')
    expect(linkToJournalEntry).not.toHaveBeenCalled()
  })

  it('refuses when the invoices changed since the preview and sends nothing', async () => {
    const { fingerprint, pay } = await fingerprintFor(defaultInvoices())
    const { ctx, mock } = makeCtx()
    queuePrepare(mock, [invoice('1', -30, { remaining_amount: 900, total: 900 }), invoice('2', 15)])

    await expect(
      sendDocument(ctx, { customerId: 'cust-1', kind: 'reminder', fingerprint, expectedPayAmount: pay }),
    ).rejects.toMatchObject({ code: 'STATEMENT_CHANGED', status: 409 })
    expect(sendEmail).not.toHaveBeenCalled()
    expect(mock.supabase.rpc).not.toHaveBeenCalled()
  })

  it('refuses when the same total now consists of different invoices (fingerprint, not just amount)', async () => {
    const { fingerprint, pay } = await fingerprintFor([invoice('1', -30)])
    const { ctx, mock } = makeCtx()
    // Same overdue amount and fee, different invoice: the amount check alone would let this through.
    queuePrepare(mock, [invoice('9', -30)])

    await expect(
      sendDocument(ctx, { customerId: 'cust-1', kind: 'reminder', fingerprint, expectedPayAmount: pay }),
    ).rejects.toMatchObject({ code: 'STATEMENT_CHANGED' })
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('refuses an identical document sent in the last 24 hours', async () => {
    const invoices = defaultInvoices()
    const { fingerprint, pay } = await fingerprintFor(invoices)
    const { ctx, mock } = makeCtx()
    queueSend(mock, invoices, { recent: [{ id: 'old', status: 'sent', created_at: new Date().toISOString() }] })

    await expect(
      sendDocument(ctx, { customerId: 'cust-1', kind: 'reminder', fingerprint, expectedPayAmount: pay }),
    ).rejects.toMatchObject({ code: 'ALREADY_SENT' })
    expect(mock.supabase.rpc).not.toHaveBeenCalled()
  })

  it('refuses a customer without e-mail before consuming a number', async () => {
    const invoices = defaultInvoices()
    const { ctx, mock } = makeCtx()
    queueSend(mock, invoices, { cust: customer({ email: null }) })
    await expect(
      sendDocument(ctx, { customerId: 'cust-1', kind: 'reminder', fingerprint: 'x'.repeat(64), expectedPayAmount: 0 }),
    ).rejects.toMatchObject({ code: 'CUSTOMER_EMAIL_MISSING' })
    expect(mock.supabase.rpc).not.toHaveBeenCalled()
  })

  it('refuses when no SEK payment account exists', async () => {
    const { ctx, mock } = makeCtx()
    queueSend(mock, defaultInvoices(), { comp: { ...company, bankgiro: null } })
    await expect(
      sendDocument(ctx, { customerId: 'cust-1', kind: 'reminder', fingerprint: 'x'.repeat(64), expectedPayAmount: 0 }),
    ).rejects.toMatchObject({ code: 'PAYMENT_ACCOUNT_MISSING' })
  })

  it('refuses a reminder when nothing is overdue', async () => {
    const { ctx, mock } = makeCtx()
    queueSend(mock, [invoice('2', 15)])
    await expect(
      sendDocument(ctx, { customerId: 'cust-1', kind: 'reminder', fingerprint: 'x'.repeat(64), expectedPayAmount: 0 }),
    ).rejects.toMatchObject({ code: 'NO_OVERDUE' })
  })

  it('marks the document failed, keeps its number and books no fee when e-mail fails', async () => {
    const invoices = defaultInvoices()
    const { fingerprint, pay } = await fingerprintFor(invoices)
    const { ctx, mock } = makeCtx()
    queueSend(mock, invoices)
    sendEmail.mockResolvedValue({ success: false, error: 'provider down' })

    await expect(
      sendDocument(ctx, { customerId: 'cust-1', kind: 'reminder', fingerprint, expectedPayAmount: pay }),
    ).rejects.toMatchObject({ code: 'EMAIL_FAILED', status: 502 })

    const updates = mock.findCalls('collective_invoices', 'update').map((a) => a[0] as Record<string, unknown>)
    expect(updates.some((u) => u.status === 'failed' && String(u.error_message).includes('provider down'))).toBe(true)
    expect(createFeeEntry).not.toHaveBeenCalled()
    expect(mock.findCall('invoice_reminders', 'insert')).toBeUndefined()
  })

  it('still reports success with a warning when the fee cannot be booked after sending', async () => {
    const invoices = defaultInvoices()
    const { fingerprint, pay } = await fingerprintFor(invoices)
    const { ctx, mock } = makeCtx()
    queueSend(mock, invoices)
    createFeeEntry.mockRejectedValue(new Error('Perioden är låst'))

    const result = await sendDocument(ctx, { customerId: 'cust-1', kind: 'reminder', fingerprint, expectedPayAmount: pay })
    expect(result.status).toBe('sent')
    expect(result.fee_journal_entry_id).toBeNull()
    expect(result.warnings).toContain('FEE_NOT_BOOKED')
  })

  it('warns when no open fiscal period covers the date', async () => {
    const invoices = defaultInvoices()
    const { fingerprint, pay } = await fingerprintFor(invoices)
    const { ctx, mock } = makeCtx()
    queueSend(mock, invoices)
    createFeeEntry.mockResolvedValue(null)
    const result = await sendDocument(ctx, { customerId: 'cust-1', kind: 'reminder', fingerprint, expectedPayAmount: pay })
    expect(result.warnings).toContain('FEE_NOT_BOOKED_NO_PERIOD')
  })

  it('a plain samlingsfaktura books no fee and writes no core reminders', async () => {
    const invoices = defaultInvoices()
    const { ctx: c0, mock: m0 } = makeCtx()
    queuePrepare(m0, invoices)
    const p = await prepare(c0, { customerId: 'cust-1', kind: 'invoice' })

    const { ctx, mock } = makeCtx()
    queueSend(mock, invoices)
    const result = await sendDocument(ctx, {
      customerId: 'cust-1',
      kind: 'invoice',
      fingerprint: p.statement.fingerprint,
      expectedPayAmount: p.statement.totals.pay_amount,
    })
    expect(result.warnings).toEqual([])
    expect(createFeeEntry).not.toHaveBeenCalled()
    expect(mock.findCall('invoice_reminders', 'insert')).toBeUndefined()
  })

  it('does not add a core reminder to an invoice that already used level 3', async () => {
    const invoices = [invoice('1', -90)]
    const { fingerprint, pay } = await fingerprintFor(invoices)
    const { ctx, mock } = makeCtx()
    queuePrepare(mock, invoices)
    mock.enqueue({ data: [] })
    mock.enqueue({ data: [{ collective_invoice_id: 'ci-1', number: 'SF-0001', series_seq: 1 }] })
    mock.enqueue({ data: null })
    mock.enqueue({ data: [{ invoice_id: '1', reminder_level: 3 }] }) // existing reminders
    mock.enqueue({ data: null })
    await sendDocument(ctx, { customerId: 'cust-1', kind: 'reminder', fingerprint, expectedPayAmount: pay })
    expect(mock.findCall('invoice_reminders', 'insert')).toBeUndefined()
  })
})

describe('retryFeeBooking', () => {
  const sentDoc = (over: Record<string, unknown> = {}) => ({
    id: 'ci-1',
    number: 'SF-0001',
    status: 'sent',
    fee_amount: 60,
    fee_journal_entry_id: null,
    snapshot: { issue_date: '2026-12-01' },
    ...over,
  })

  it('404s for an unknown document', async () => {
    const { ctx, mock } = makeCtx()
    mock.enqueue({ data: null })
    await expect(retryFeeBooking(ctx, 'x')).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
  })

  it('books the fee on the original document date', async () => {
    const { ctx, mock } = makeCtx()
    mock.enqueueMany([{ data: sentDoc() }, { data: null }])
    const out = await retryFeeBooking(ctx, 'ci-1')
    expect(out.fee_journal_entry_id).toBe('je-1')
    expect(createFeeEntry.mock.calls[0][1]).toMatchObject({ asOfDate: '2026-12-01', feeAmount: 60 })
  })

  it('refuses unsent, fee-less and already booked documents', async () => {
    for (const [over, code] of [
      [{ status: 'failed' }, 'NOT_SENT'],
      [{ fee_amount: 0 }, 'NO_FEE'],
      [{ fee_journal_entry_id: 'je-9' }, 'ALREADY_BOOKED'],
    ] as const) {
      const { ctx, mock } = makeCtx()
      mock.enqueue({ data: sentDoc(over) })
      await expect(retryFeeBooking(ctx, 'ci-1')).rejects.toMatchObject({ code })
    }
    expect(createFeeEntry).not.toHaveBeenCalled()
  })

  it('409s when no open period covers the date', async () => {
    const { ctx, mock } = makeCtx()
    mock.enqueue({ data: sentDoc() })
    createFeeEntry.mockResolvedValue(null)
    await expect(retryFeeBooking(ctx, 'ci-1')).rejects.toMatchObject({ code: 'NO_OPEN_PERIOD', status: 409 })
  })
})

describe('getOverview', () => {
  it('groups per customer and currency and sorts the most overdue first', async () => {
    const { ctx, mock } = makeCtx()
    mock.enqueueMany([
      { data: company },
      {
        data: [
          invoice('1', -10, { customer_id: 'a' }),
          invoice('2', -60, { customer_id: 'b' }),
          invoice('3', 20, { customer_id: 'b' }),
          invoice('4', -5, { customer_id: 'c', currency: 'EUR' }),
        ],
      },
      {
        data: [
          { id: 'a', name: 'A AB', email: 'a@x', customer_type: 'swedish_business' },
          { id: 'b', name: 'B AB', email: null, customer_type: 'swedish_business' },
          { id: 'c', name: 'C AB', email: 'c@x', customer_type: 'swedish_business' },
        ],
      },
    ])
    const rows = await getOverview(ctx)
    expect(rows.map((r) => `${r.customer_id}|${r.currency}`)).toEqual(['b|SEK', 'a|SEK', 'c|EUR'])
    const b = rows[0]
    expect(b).toMatchObject({ open_count: 2, overdue_count: 1, max_days_overdue: 60, invoices_total: 2000 })
    expect(rows[2]).toMatchObject({ open_count: 1, currency: 'EUR' })
  })

  it('returns an empty list when nothing is open', async () => {
    const { ctx, mock } = makeCtx()
    mock.enqueueMany([{ data: company }, { data: [] }])
    expect(await getOverview(ctx)).toEqual([])
  })
})

describe('CollectiveError', () => {
  it('carries code and status', () => {
    const e = new CollectiveError('X', 'msg', 418)
    expect([e.code, e.status, e.message]).toEqual(['X', 418, 'msg'])
  })
})

describe('bulk', () => {
  it('previews each target and reports one that cannot be sent without failing the rest', async () => {
    const { ctx, mock } = makeCtx()
    queuePrepare(mock, defaultInvoices())
    queuePrepare(mock, defaultInvoices(), customer({ id: 'cust-2', email: null }))

    const items = await previewBulk(ctx, [
      { customerId: 'cust-1', kind: 'reminder' },
      { customerId: 'cust-2', kind: 'reminder' },
    ])

    expect(items[0]).toMatchObject({ blocker: null, currency: 'SEK', line_count: 2 })
    expect(items[0].fingerprint).toHaveLength(64)
    expect(items[1].blocker).toBe('CUSTOMER_EMAIL_MISSING')
  })

  it('sends one after another and lets a stale document fail alone', async () => {
    const { fingerprint, pay } = await fingerprintFor(defaultInvoices())
    const { ctx, mock } = makeCtx()
    queuePrepare(mock, defaultInvoices()) // first target: fingerprint will not match
    queueSend(mock, defaultInvoices()) // second target goes through

    const results = await sendBulk(ctx, [
      { customerId: 'cust-1', kind: 'reminder', fingerprint: 'e'.repeat(64), expectedPayAmount: pay },
      { customerId: 'cust-1', kind: 'reminder', fingerprint, expectedPayAmount: pay },
    ])

    expect(results[0]).toMatchObject({ ok: false, code: 'STATEMENT_CHANGED' })
    expect(results[1]).toMatchObject({ ok: true, number: 'SF-0001' })
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it('refuses a batch larger than the limit before doing any work', async () => {
    const { ctx } = makeCtx()
    const many = Array.from({ length: BULK_LIMIT + 1 }, () => ({ customerId: 'cust-1', kind: 'reminder' as const }))
    await expect(previewBulk(ctx, many)).rejects.toMatchObject({ code: 'BULK_LIMIT', status: 400 })
  })
})

describe('customer overrides', () => {
  function withOverrides(ctx: { settings: { get: ReturnType<typeof vi.fn> } }, value: unknown) {
    ctx.settings.get.mockImplementation(async (key: string) => (key === 'customer_overrides' ? value : null))
  }

  it('excludes a customer from reminders but not from a plain samlingsfaktura', async () => {
    const { ctx, mock } = makeCtx()
    withOverrides(ctx, { 'cust-1': { excludeFromReminders: true, feeExempt: false } })
    queuePrepare(mock, defaultInvoices())
    const reminder = await prepare(ctx, { customerId: 'cust-1', kind: 'reminder' })
    expect(() => assertSendable(reminder)).toThrowError(expect.objectContaining({ code: 'CUSTOMER_EXCLUDED' }))

    queuePrepare(mock, defaultInvoices())
    const invoiceDoc = await prepare(ctx, { customerId: 'cust-1', kind: 'invoice' })
    expect(() => assertSendable(invoiceDoc)).not.toThrow()
  })

  it('builds a fee-exempt customer without a fee and leaves the stored settings alone', async () => {
    const { ctx, mock } = makeCtx()
    withOverrides(ctx, { 'cust-1': { excludeFromReminders: false, feeExempt: true } })
    queuePrepare(mock, defaultInvoices())
    const p = await prepare(ctx, { customerId: 'cust-1', kind: 'reminder' })
    expect(p.statement.totals.fee_total).toBe(0)
    expect(p.statement.fee_mode).toBe('none')
    expect(ctx.settings.set).not.toHaveBeenCalled()
  })

  it('stores an exception, removes the entry when both flags are off, and 404s for a foreign customer', async () => {
    const { ctx, mock } = makeCtx()
    mock.enqueueMany([{ data: customer() }])
    withOverrides(ctx, {})
    await setOverride(ctx, 'cust-1', { feeExempt: true })
    expect(ctx.settings.set).toHaveBeenLastCalledWith('customer_overrides', {
      'cust-1': { excludeFromReminders: false, feeExempt: true },
    })

    mock.enqueueMany([{ data: customer() }])
    withOverrides(ctx, { 'cust-1': { excludeFromReminders: false, feeExempt: true } })
    await setOverride(ctx, 'cust-1', { feeExempt: false })
    expect(ctx.settings.set).toHaveBeenLastCalledWith('customer_overrides', {})

    mock.enqueueMany([{ data: null, error: { message: 'none' } }])
    await expect(setOverride(ctx, 'other', { feeExempt: true })).rejects.toMatchObject({ code: 'CUSTOMER_NOT_FOUND' })
  })
})
