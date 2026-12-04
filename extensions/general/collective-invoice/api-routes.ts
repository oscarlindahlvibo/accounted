import { NextResponse } from 'next/server'
import { z } from 'zod'
import type { ApiRouteDefinition, ExtensionContext } from '@/lib/extensions/types'
import { isoDateSchema } from '@/lib/invariants/zod'
import { requireWritePermission } from '@/lib/auth/require-write'
import { SettingsPatchSchema } from './lib/settings'
import {
  CollectiveError,
  getOverview,
  listHistory,
  loadSettings,
  prepare,
  renderPdf,
  renderStoredPdf,
  retryFeeBooking,
  setOverride,
  sendDocument,
  assertSendable,
  previewBulk,
  sendBulk,
  BULK_LIMIT,
} from './lib/service'

/** User-facing messages are Swedish; the English text rides along as message_en. */
const MESSAGES: Record<string, { sv: string; en: string }> = {
  COMPANY_SETTINGS_NOT_FOUND: { sv: 'Företagsuppgifterna saknas.', en: 'Company settings not found.' },
  CUSTOMER_NOT_FOUND: { sv: 'Kunden hittades inte.', en: 'Customer not found.' },
  NOT_FOUND: { sv: 'Dokumentet hittades inte.', en: 'Document not found.' },
  NOTHING_TO_SEND: { sv: 'Kunden har inga öppna fakturor att samla.', en: 'The customer has no open invoices to include.' },
  NO_OVERDUE: { sv: 'Kunden har inga förfallna fakturor att påminna om.', en: 'The customer has no overdue invoices to remind about.' },
  CUSTOMER_EMAIL_MISSING: { sv: 'Kunden saknar e-postadress.', en: 'The customer has no e-mail address.' },
  PAYMENT_ACCOUNT_MISSING: {
    sv: 'Inget betalkonto i SEK är angivet. Lägg till bankgiro, plusgiro eller bankkonto under Inställningar.',
    en: 'No SEK payment account is set. Add a bankgiro, plusgiro or bank account in Settings.',
  },
  STATEMENT_CHANGED: {
    sv: 'Fakturorna har ändrats sedan förhandsgranskningen. Granska de nya beloppen och skicka igen.',
    en: 'The invoices changed since the preview. Review the new amounts and send again.',
  },
  ALREADY_SENT: {
    sv: 'Ett identiskt dokument skickades till kunden de senaste 24 timmarna.',
    en: 'An identical document was sent to this customer in the last 24 hours.',
  },
  EMAIL_FAILED: {
    sv: 'E-postutskicket misslyckades. Dokumentet är sparat med status misslyckad.',
    en: 'Sending the e-mail failed. The document is saved with status failed.',
  },
  INVALID_PAY_BY: {
    sv: 'Betala senast måste vara ett datum från idag och högst 120 dagar framåt.',
    en: 'Pay-by must be a date from today up to 120 days ahead.',
  },
  NOT_SENT: { sv: 'Bara ett skickat dokument kan få avgiften bokförd.', en: 'Only a sent document can have its fee booked.' },
  NO_FEE: { sv: 'Dokumentet har ingen avgift.', en: 'The document carries no fee.' },
  ALREADY_BOOKED: { sv: 'Avgiften är redan bokförd.', en: 'The fee is already booked.' },
  NO_OPEN_PERIOD: { sv: 'Inget öppet räkenskapsår täcker dokumentets datum.', en: 'No open fiscal period covers the document date.' },
  CUSTOMER_EXCLUDED: { sv: 'Kunden är undantagen från påminnelser.', en: 'The customer is excluded from reminders.' },
  BULK_LIMIT: { sv: 'Högst 25 dokument åt gången.', en: 'At most 25 documents at a time.' },
  VALIDATION_ERROR: { sv: 'Ogiltiga uppgifter.', en: 'Invalid input.' },
}

function errorResponse(code: string, status: number, fallback = 'Internal error'): Response {
  const m = MESSAGES[code]
  return NextResponse.json(
    { error: { code, message: m?.sv ?? 'Något gick fel.', message_en: m?.en ?? fallback } },
    { status },
  )
}

function fromError(err: unknown): Response {
  if (err instanceof CollectiveError) return errorResponse(err.code, err.status, err.message)
  // Never echo unexpected error text (DB messages etc.) to the caller; it is logged server-side.
  return errorResponse('INTERNAL_ERROR', 500)
}

function validationError(error: z.ZodError): Response {
  const res = NextResponse.json(
    {
      error: {
        code: 'VALIDATION_ERROR',
        message: MESSAGES.VALIDATION_ERROR.sv,
        message_en: MESSAGES.VALIDATION_ERROR.en,
        details: z.treeifyError(error),
      },
    },
    { status: 400 },
  )
  return res
}

const KindSchema = z.enum(['invoice', 'reminder'])
const IsoDate = isoDateSchema
const CurrencySchema = z.enum(['SEK', 'EUR', 'USD', 'GBP', 'NOK', 'DKK']).default('SEK')

const PreviewQuery = z.object({
  customer_id: z.string().uuid(),
  kind: KindSchema.default('reminder'),
  currency: CurrencySchema,
  pay_by: IsoDate.optional(),
})

const BulkTargetSchema = z.object({
  customer_id: z.string().uuid(),
  currency: CurrencySchema,
  kind: KindSchema,
})

const BulkPreviewBody = z.object({
  items: z.array(BulkTargetSchema).min(1).max(BULK_LIMIT),
  pay_by: IsoDate.optional(),
})

const BulkSendBody = z.object({
  items: z
    .array(
      BulkTargetSchema.extend({
        fingerprint: z.string().min(16).max(128),
        expected_pay_amount: z.number().min(0),
      }),
    )
    .min(1)
    .max(BULK_LIMIT),
  pay_by: IsoDate.optional(),
})

const OverrideBody = z
  .object({
    customer_id: z.string().uuid(),
    excludeFromReminders: z.boolean().optional(),
    feeExempt: z.boolean().optional(),
  })
  .strict()

const SendBody = z.object({
  customer_id: z.string().uuid(),
  kind: KindSchema,
  currency: CurrencySchema,
  pay_by: IsoDate.optional(),
  fingerprint: z.string().min(16).max(128),
  expected_pay_amount: z.number().min(0),
})

const IdParam = z.string().uuid()

function queryOf(req: Request): Record<string, string> {
  return Object.fromEntries(new URL(req.url).searchParams.entries())
}

/** Wraps a handler: requires ctx, optionally write permission, and maps thrown errors. */
function route(
  method: ApiRouteDefinition['method'],
  path: string,
  options: { write?: boolean },
  handler: (req: Request, ctx: ExtensionContext) => Promise<Response>,
): ApiRouteDefinition {
  return {
    method,
    path,
    handler: async (req, ctx) => {
      if (!ctx) return errorResponse('UNAUTHORIZED', 401, 'Unauthorized')
      try {
        if (options.write) {
          const permission = await requireWritePermission(ctx.supabase, ctx.userId, { companyId: ctx.companyId })
          if (!permission.ok) return permission.response
        }
        return await handler(req, ctx)
      } catch (err) {
        ctx.log.error('collective-invoice route failed', err)
        return fromError(err)
      }
    },
  }
}

export const collectiveInvoiceApiRoutes: ApiRouteDefinition[] = [
  route('GET', '/settings', {}, async (_req, ctx) => {
    return NextResponse.json({ data: await loadSettings(ctx) })
  }),

  route('PUT', '/settings', { write: true }, async (req, ctx) => {
    const body = await req.json().catch(() => null)
    const parsed = SettingsPatchSchema.safeParse(body)
    if (!parsed.success) return validationError(parsed.error)
    const merged = { ...(await loadSettings(ctx)), ...parsed.data }
    await ctx.settings.set('settings', merged)
    return NextResponse.json({ data: merged })
  }),

  route('PUT', '/customer-override', { write: true }, async (req, ctx) => {
    const parsed = OverrideBody.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return validationError(parsed.error)
    const { customer_id, ...patch } = parsed.data
    return NextResponse.json({ data: await setOverride(ctx, customer_id, patch) })
  }),

  route('GET', '/overview', {}, async (_req, ctx) => {
    return NextResponse.json({ data: await getOverview(ctx) })
  }),

  route('GET', '/preview', {}, async (req, ctx) => {
    const parsed = PreviewQuery.safeParse(queryOf(req))
    if (!parsed.success) return validationError(parsed.error)
    const prepared = await prepare(ctx, {
      customerId: parsed.data.customer_id,
      kind: parsed.data.kind,
      currency: parsed.data.currency,
      payBy: parsed.data.pay_by,
    })
    let blocker: string | null = null
    try {
      assertSendable(prepared)
    } catch (err) {
      blocker = err instanceof CollectiveError ? err.code : 'INTERNAL_ERROR'
    }
    return NextResponse.json({
      data: {
        statement: prepared.statement,
        customer: {
          id: prepared.customer.id,
          name: prepared.customer.name,
          email: prepared.customer.email,
          customer_type: prepared.customer.customer_type,
          language: prepared.customer.language,
        },
        pay_by: prepared.payBy,
        currency: prepared.currency,
        override: prepared.override,
        blocker,
        blocker_message: blocker ? (MESSAGES[blocker]?.sv ?? null) : null,
      },
    })
  }),

  route('GET', '/preview-pdf', {}, async (req, ctx) => {
    const parsed = PreviewQuery.safeParse(queryOf(req))
    if (!parsed.success) return validationError(parsed.error)
    const prepared = await prepare(ctx, {
      customerId: parsed.data.customer_id,
      kind: parsed.data.kind,
      currency: parsed.data.currency,
      payBy: parsed.data.pay_by,
    })
    if (prepared.statement.lines.length === 0) return errorResponse('NOTHING_TO_SEND', 400)
    const pdf = await renderPdf({
      number: 'FÖRHANDSVISNING',
      prepared,
      issueDate: new Date().toISOString().slice(0, 10),
      preview: true,
    })
    return new Response(new Uint8Array(pdf), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': 'inline; filename="forhandsvisning.pdf"',
        'Cache-Control': 'private, no-store',
      },
    })
  }),

  route('POST', '/send', { write: true }, async (req, ctx) => {
    const body = await req.json().catch(() => null)
    const parsed = SendBody.safeParse(body)
    if (!parsed.success) return validationError(parsed.error)
    const result = await sendDocument(ctx, {
      customerId: parsed.data.customer_id,
      kind: parsed.data.kind,
      currency: parsed.data.currency,
      payBy: parsed.data.pay_by,
      fingerprint: parsed.data.fingerprint,
      expectedPayAmount: parsed.data.expected_pay_amount,
    })
    return NextResponse.json({ data: result })
  }),

  route('POST', '/bulk-preview', {}, async (req, ctx) => {
    const parsed = BulkPreviewBody.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return validationError(parsed.error)
    const data = await previewBulk(
      ctx,
      parsed.data.items.map((i) => ({ customerId: i.customer_id, currency: i.currency, kind: i.kind })),
      parsed.data.pay_by,
    )
    return NextResponse.json({
      data: data.map((r) => ({ ...r, blocker_message: r.blocker ? (MESSAGES[r.blocker]?.sv ?? null) : null })),
    })
  }),

  route('POST', '/bulk-send', { write: true }, async (req, ctx) => {
    const parsed = BulkSendBody.safeParse(await req.json().catch(() => null))
    if (!parsed.success) return validationError(parsed.error)
    const data = await sendBulk(
      ctx,
      parsed.data.items.map((i) => ({
        customerId: i.customer_id,
        currency: i.currency,
        kind: i.kind,
        fingerprint: i.fingerprint,
        expectedPayAmount: i.expected_pay_amount,
      })),
      parsed.data.pay_by,
    )
    return NextResponse.json({
      data: data.map((r) => (r.ok ? r : { ...r, message: MESSAGES[r.code]?.sv ?? MESSAGES.INTERNAL_ERROR?.sv ?? 'Något gick fel.' })),
    })
  }),

  route('GET', '/history', {}, async (_req, ctx) => {
    return NextResponse.json({ data: await listHistory(ctx) })
  }),

  route('GET', '/:id/pdf', {}, async (req, ctx) => {
    const id = IdParam.safeParse(new URL(req.url).searchParams.get('_id'))
    if (!id.success) return validationError(id.error)
    const { pdf, number } = await renderStoredPdf(ctx, id.data)
    return new Response(new Uint8Array(pdf), {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${number}.pdf"`,
        'Cache-Control': 'private, no-store',
      },
    })
  }),

  route('POST', '/:id/book-fee', { write: true }, async (req, ctx) => {
    const id = IdParam.safeParse(new URL(req.url).searchParams.get('_id'))
    if (!id.success) return validationError(id.error)
    return NextResponse.json({ data: await retryFeeBooking(ctx, id.data) })
  }),
]

