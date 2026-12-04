import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const requireWritePermission = vi.fn()
const sendDocument = vi.fn()
const prepare = vi.fn()
const retryFeeBooking = vi.fn()
const renderStoredPdf = vi.fn()
const getOverview = vi.fn()
const listHistory = vi.fn()
const loadSettings = vi.fn()
const renderPdf = vi.fn()
const sendBulk = vi.fn()
const previewBulk = vi.fn()
const setOverride = vi.fn()

vi.mock('@/lib/auth/require-write', () => ({
  requireWritePermission: (...args: unknown[]) => requireWritePermission(...args),
}))

vi.mock('../lib/service', async () => {
  const actual = await vi.importActual<typeof import('../lib/service')>('../lib/service')
  return {
    ...actual,
    sendDocument: (...a: unknown[]) => sendDocument(...a),
    prepare: (...a: unknown[]) => prepare(...a),
    retryFeeBooking: (...a: unknown[]) => retryFeeBooking(...a),
    renderStoredPdf: (...a: unknown[]) => renderStoredPdf(...a),
    getOverview: (...a: unknown[]) => getOverview(...a),
    listHistory: (...a: unknown[]) => listHistory(...a),
    loadSettings: (...a: unknown[]) => loadSettings(...a),
    renderPdf: (...a: unknown[]) => renderPdf(...a),
    sendBulk: (...a: unknown[]) => sendBulk(...a),
    previewBulk: (...a: unknown[]) => previewBulk(...a),
    setOverride: (...a: unknown[]) => setOverride(...a),
  }
})

import { collectiveInvoiceApiRoutes } from '../api-routes'
import { CollectiveError } from '../lib/service'
import { DEFAULT_SETTINGS } from '../lib/settings'

const UUID = '3f1c2a9e-8b7d-4c1e-9a55-0d6e7f8a9b10'

function ctx() {
  return {
    userId: 'user-1',
    companyId: 'co-1',
    extensionId: 'collective-invoice',
    supabase: {} as never,
    emit: vi.fn(),
    settings: { get: vi.fn(), set: vi.fn(), clear: vi.fn() },
    storage: {} as never,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    services: {} as never,
  }
}

function find(method: string, path: string) {
  const r = collectiveInvoiceApiRoutes.find((x) => x.method === method && x.path === path)
  if (!r) throw new Error(`no route ${method} ${path}`)
  return r
}

function req(method: string, url: string, body?: unknown) {
  return new Request(`http://localhost/api/extensions/ext/collective-invoice${url}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function json(res: Response) {
  return (await res.json()) as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
}

beforeEach(() => {
  vi.clearAllMocks()
  requireWritePermission.mockResolvedValue({ ok: true })
  loadSettings.mockResolvedValue(DEFAULT_SETTINGS)
})

describe('auth and permissions', () => {
  it('answers 401 for every route when the dispatcher passes no context', async () => {
    for (const r of collectiveInvoiceApiRoutes) {
      const res = await r.handler(req(r.method, '/x'), undefined)
      expect(res.status, `${r.method} ${r.path}`).toBe(401)
    }
  })

  it('blocks write routes for read-only members with 403 and does not run the handler', async () => {
    requireWritePermission.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ error: 'Du har endast läsbehörighet i detta företag.' }, { status: 403 }),
    })
    const bodies: Array<[string, string, unknown]> = [
      ['PUT', '/settings', { feeMode: 'none' }],
      ['POST', '/send', { customer_id: UUID }],
      ['POST', '/bulk-send', { items: [] }],
      ['PUT', '/customer-override', { customer_id: UUID }],
      ['POST', '/:id/book-fee', undefined],
    ]
    for (const [m, p, b] of bodies) {
      const res = await find(m, p).handler(req(m, `${p}?_id=${UUID}`, b), ctx())
      expect(res.status).toBe(403)
    }
    expect(sendDocument).not.toHaveBeenCalled()
    expect(sendBulk).not.toHaveBeenCalled()
    expect(setOverride).not.toHaveBeenCalled()
    expect(retryFeeBooking).not.toHaveBeenCalled()
  })

  it('lets read routes through without a write check', async () => {
    getOverview.mockResolvedValue([])
    const res = await find('GET', '/overview').handler(req('GET', '/overview'), ctx())
    expect(res.status).toBe(200)
    expect(requireWritePermission).not.toHaveBeenCalled()
  })
})

describe('settings', () => {
  it('GET returns the effective settings', async () => {
    const res = await find('GET', '/settings').handler(req('GET', '/settings'), ctx())
    expect((await json(res)).data).toEqual(DEFAULT_SETTINGS)
  })

  it('PUT validates: consumer fee above 60 kr is a 400 with the canonical envelope', async () => {
    const res = await find('PUT', '/settings').handler(req('PUT', '/settings', { feeConsumer: 61 }), ctx())
    expect(res.status).toBe(400)
    const body = await json(res)
    expect(body.error.code).toBe('VALIDATION_ERROR')
    expect(body.error.message).toBeTruthy()
    expect(body.error.message_en).toBeTruthy()
  })

  it('PUT rejects unknown keys and malformed JSON', async () => {
    expect((await find('PUT', '/settings').handler(req('PUT', '/settings', { nope: 1 }), ctx())).status).toBe(400)
    const bad = new Request('http://localhost/x', { method: 'PUT', body: '{not json' })
    expect((await find('PUT', '/settings').handler(bad, ctx())).status).toBe(400)
  })

  it('PUT merges the patch over stored settings and persists it', async () => {
    const c = ctx()
    const res = await find('PUT', '/settings').handler(req('PUT', '/settings', { feeBusiness: 180, feeMode: 'per_invoice' }), c)
    expect(res.status).toBe(200)
    expect(c.settings.set).toHaveBeenCalledWith('settings', { ...DEFAULT_SETTINGS, feeBusiness: 180, feeMode: 'per_invoice' })
  })
})

describe('preview', () => {
  it('400s on a missing or malformed customer id', async () => {
    const res = await find('GET', '/preview').handler(req('GET', '/preview?customer_id=nope'), ctx())
    expect(res.status).toBe(400)
    expect(prepare).not.toHaveBeenCalled()
  })

  it('404s with a Swedish message for an unknown customer', async () => {
    prepare.mockRejectedValue(new CollectiveError('CUSTOMER_NOT_FOUND', 'Customer not found', 404))
    const res = await find('GET', '/preview').handler(req('GET', `/preview?customer_id=${UUID}`), ctx())
    expect(res.status).toBe(404)
    const body = await json(res)
    expect(body.error.code).toBe('CUSTOMER_NOT_FOUND')
    expect(body.error.message).toBe('Kunden hittades inte.')
  })

  it('returns the statement plus the reason it cannot be sent yet', async () => {
    prepare.mockResolvedValue({
      statement: { kind: 'reminder', lines: [], totals: {}, fingerprint: 'f'.repeat(64) },
      customer: { id: UUID, name: 'Kund', email: null, customer_type: 'swedish_business', language: 'sv' },
      company: {},
      settings: DEFAULT_SETTINGS,
      payBy: '2026-12-13',
      currency: 'EUR',
    })
    const res = await find('GET', '/preview').handler(req('GET', `/preview?customer_id=${UUID}`), ctx())
    const { data } = await json(res)
    expect(data.blocker).toBe('NOTHING_TO_SEND')
    expect(data.blocker_message).toContain('inga öppna fakturor')
    expect(data.currency).toBe('EUR')
  })

  it('rejects a currency the platform does not support', async () => {
    const res = await find('GET', '/preview').handler(req('GET', `/preview?customer_id=${UUID}&currency=XXX`), ctx())
    expect(res.status).toBe(400)
  })

  it('preview-pdf streams a PDF, never cached', async () => {
    prepare.mockResolvedValue({ statement: { lines: [{}] }, customer: {}, company: {}, settings: DEFAULT_SETTINGS, payBy: '2026-12-13', currency: 'SEK' })
    renderPdf.mockResolvedValue(Buffer.from('%PDF-1.7 test'))
    const res = await find('GET', '/preview-pdf').handler(req('GET', `/preview-pdf?customer_id=${UUID}`), ctx())
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    expect(renderPdf.mock.calls[0][0]).toMatchObject({ number: 'FÖRHANDSVISNING', preview: true })
  })
})

describe('send', () => {
  const body = { customer_id: UUID, kind: 'reminder', fingerprint: 'f'.repeat(64), expected_pay_amount: 1570.27 }

  it('400s on invalid input without touching the service', async () => {
    for (const bad of [{}, { ...body, kind: 'dunning' }, { ...body, fingerprint: 'short' }, { ...body, expected_pay_amount: -1 }, { ...body, pay_by: '3 dec' }]) {
      const res = await find('POST', '/send').handler(req('POST', '/send', bad), ctx())
      expect(res.status).toBe(400)
    }
    expect(sendDocument).not.toHaveBeenCalled()
  })

  it('passes validated input to the service and returns its result', async () => {
    sendDocument.mockResolvedValue({ id: 'ci-1', number: 'SF-0001', status: 'sent', warnings: [] })
    const c = ctx()
    const res = await find('POST', '/send').handler(req('POST', '/send', body), c)
    expect(res.status).toBe(200)
    expect((await json(res)).data.number).toBe('SF-0001')
    expect(sendDocument).toHaveBeenCalledWith(c, {
      customerId: UUID,
      currency: 'SEK',
      kind: 'reminder',
      payBy: undefined,
      fingerprint: body.fingerprint,
      expectedPayAmount: 1570.27,
    })
  })

  it.each([
    ['STATEMENT_CHANGED', 409],
    ['ALREADY_SENT', 409],
    ['EMAIL_FAILED', 502],
    ['PAYMENT_ACCOUNT_MISSING', 400],
  ])('maps %s to HTTP %i with a Swedish message', async (code, status) => {
    sendDocument.mockRejectedValue(new CollectiveError(code, 'x', status))
    const res = await find('POST', '/send').handler(req('POST', '/send', body), ctx())
    expect(res.status).toBe(status)
    const out = await json(res)
    expect(out.error.code).toBe(code)
    expect(out.error.message).not.toBe('Något gick fel.')
  })

  it('hides unexpected error text behind a generic 500', async () => {
    sendDocument.mockRejectedValue(new Error('relation "secret_table" does not exist'))
    const res = await find('POST', '/send').handler(req('POST', '/send', body), ctx())
    expect(res.status).toBe(500)
    expect(JSON.stringify(await json(res))).not.toContain('secret_table')
  })
})

describe('per-document routes', () => {
  it('pdf 400s on a bad id, 404s when missing, streams when found', async () => {
    const pdfRoute = find('GET', '/:id/pdf')
    expect((await pdfRoute.handler(req('GET', '/x/pdf?_id=nope'), ctx())).status).toBe(400)

    renderStoredPdf.mockRejectedValueOnce(new CollectiveError('NOT_FOUND', 'x', 404))
    expect((await pdfRoute.handler(req('GET', `/${UUID}/pdf?_id=${UUID}`), ctx())).status).toBe(404)

    renderStoredPdf.mockResolvedValueOnce({ pdf: Buffer.from('%PDF-'), number: 'SF-0001' })
    const ok = await pdfRoute.handler(req('GET', `/${UUID}/pdf?_id=${UUID}`), ctx())
    expect(ok.headers.get('content-disposition')).toContain('SF-0001.pdf')
  })

  it('book-fee maps domain errors and returns the entry id', async () => {
    const route = find('POST', '/:id/book-fee')
    expect((await route.handler(req('POST', '/x/book-fee?_id=nope'), ctx())).status).toBe(400)

    retryFeeBooking.mockRejectedValueOnce(new CollectiveError('ALREADY_BOOKED', 'x', 409))
    expect((await route.handler(req('POST', `/x/book-fee?_id=${UUID}`), ctx())).status).toBe(409)

    retryFeeBooking.mockResolvedValueOnce({ fee_journal_entry_id: 'je-1' })
    const ok = await route.handler(req('POST', `/x/book-fee?_id=${UUID}`), ctx())
    expect((await json(ok)).data.fee_journal_entry_id).toBe('je-1')
  })

  it('history lists documents', async () => {
    listHistory.mockResolvedValue([{ id: 'ci-1' }])
    const res = await find('GET', '/history').handler(req('GET', '/history'), ctx())
    expect((await json(res)).data).toEqual([{ id: 'ci-1' }])
  })
})

describe('bulk routes', () => {
  const item = { customer_id: UUID, currency: 'SEK', kind: 'reminder' }

  it('bulk-preview adds a Swedish blocker message', async () => {
    previewBulk.mockResolvedValue([{ ...item, blocker: 'CUSTOMER_EMAIL_MISSING' }, { ...item, blocker: null }])
    const res = await find('POST', '/bulk-preview').handler(req('POST', '/bulk-preview', { items: [item, item] }), ctx())
    const { data } = await json(res)
    expect(data[0].blocker_message).toContain('e-postadress')
    expect(data[1].blocker_message).toBeNull()
  })

  it('bulk-send needs a fingerprint and amount per item', async () => {
    const bad = await find('POST', '/bulk-send').handler(req('POST', '/bulk-send', { items: [item] }), ctx())
    expect(bad.status).toBe(400)
  })

  it('bulk-send passes camelCased targets and adds messages to failures', async () => {
    sendBulk.mockResolvedValue([
      { customer_id: UUID, currency: 'SEK', ok: true, number: 'SF-0001', warnings: [] },
      { customer_id: UUID, currency: 'SEK', ok: false, code: 'STATEMENT_CHANGED' },
    ])
    const body = { items: [{ ...item, fingerprint: 'f'.repeat(64), expected_pay_amount: 100 }] }
    const res = await find('POST', '/bulk-send').handler(req('POST', '/bulk-send', body), ctx())
    const { data } = await json(res)
    expect(sendBulk.mock.calls[0][1][0]).toMatchObject({ customerId: UUID, expectedPayAmount: 100, currency: 'SEK' })
    expect(data[0].ok).toBe(true)
    expect(data[1].message).toContain('ändrats')
  })

  it('refuses more than 25 items', async () => {
    const items = Array.from({ length: 26 }, () => item)
    const res = await find('POST', '/bulk-preview').handler(req('POST', '/bulk-preview', { items }), ctx())
    expect(res.status).toBe(400)
  })
})

describe('customer-override route', () => {
  it('saves a patch for one customer and rejects unknown fields', async () => {
    setOverride.mockResolvedValue({ excludeFromReminders: true, feeExempt: false })
    const ok = await find('PUT', '/customer-override').handler(
      req('PUT', '/customer-override', { customer_id: UUID, excludeFromReminders: true }),
      ctx(),
    )
    expect(ok.status).toBe(200)
    expect(setOverride.mock.calls[0][1]).toBe(UUID)
    expect(setOverride.mock.calls[0][2]).toEqual({ excludeFromReminders: true })

    const bad = await find('PUT', '/customer-override').handler(
      req('PUT', '/customer-override', { customer_id: UUID, rogue: 1 }),
      ctx(),
    )
    expect(bad.status).toBe(400)
  })
})
