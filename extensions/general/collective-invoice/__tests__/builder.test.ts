import { describe, expect, it } from 'vitest'
import { buildStatement, daysOverdue, nextReminderLevel } from '../lib/builder'
import { DEFAULT_SETTINGS } from '../lib/settings'
import type { CollectiveInvoiceSettings, OpenInvoice } from '../types'

const AS_OF = '2026-12-03'

function inv(id: string, due: string, remaining: number): OpenInvoice {
  return { id, invoice_number: `F-${id}`, invoice_date: '2026-10-01', due_date: due, remaining }
}

function build(
  invoices: OpenInvoice[],
  overrides: Partial<CollectiveInvoiceSettings> = {},
  extra: { kind?: 'invoice' | 'reminder'; customerType?: string; currency?: string } = {},
) {
  return buildStatement({
    customerId: 'cust-1',
    customerType: extra.customerType ?? 'swedish_business',
    kind: extra.kind ?? 'reminder',
    currency: extra.currency,
    invoices,
    asOfDate: AS_OF,
    payBy: '2026-12-13',
    settings: { ...DEFAULT_SETTINGS, ...overrides },
    interestRateOverride: 0.1,
  })
}

describe('daysOverdue', () => {
  it('counts whole days past due and never goes negative', () => {
    expect(daysOverdue('2026-11-03', AS_OF)).toBe(30)
    expect(daysOverdue(AS_OF, AS_OF)).toBe(0)
    expect(daysOverdue('2027-01-01', AS_OF)).toBe(0)
  })
})

describe('buildStatement: reminder', () => {
  const invoices = [inv('1', '2026-11-03', 1000), inv('2', '2026-11-18', 500), inv('3', '2026-12-20', 250)]

  it('splits overdue from not-due and demands only overdue + interest + fee', () => {
    const s = build(invoices)
    expect(s.totals.invoices_total).toBe(1750)
    expect(s.totals.overdue_total).toBe(1500)
    expect(s.totals.not_due_total).toBe(250)
    expect(s.totals.overdue_count).toBe(2)
    // 1000 * 10% * 30/365 = 8.22 ; 500 * 10% * 15/365 = 2.05
    expect(s.totals.interest_total).toBeCloseTo(10.27, 2)
    expect(s.totals.fee_total).toBe(60)
    expect(s.totals.pay_amount).toBeCloseTo(1570.27, 2)
    expect(s.interest_rate).toBe(0.1)
  })

  it('charges the fee once per document by default', () => {
    expect(build(invoices).totals.fee_total).toBe(60)
  })

  it('charges the fee per overdue invoice when configured', () => {
    const s = build(invoices, { feeMode: 'per_invoice' })
    expect(s.totals.fee_total).toBe(120)
    expect(s.fee_mode).toBe('per_invoice')
    expect(s.fee_unit).toBe(60)
  })

  it('uses the higher business fee for companies and caps consumers at 60', () => {
    const settings = { feeBusiness: 180, feeConsumer: 60 }
    expect(build(invoices, settings, { customerType: 'swedish_business' }).totals.fee_total).toBe(180)
    // Even a stale oversized consumer fee in storage is clamped by feeForCustomer.
    expect(
      build(invoices, { feeConsumer: 500 }, { customerType: 'individual' }).totals.fee_total,
    ).toBe(60)
  })

  it('charges no fee when mode is none', () => {
    const s = build(invoices, { feeMode: 'none' })
    expect(s.totals.fee_total).toBe(0)
    expect(s.fee_mode).toBe('none')
  })

  it('charges no fee and no interest when nothing is overdue', () => {
    const s = build([inv('3', '2026-12-20', 250)])
    expect(s.totals.fee_total).toBe(0)
    expect(s.totals.interest_total).toBe(0)
    expect(s.totals.overdue_count).toBe(0)
    expect(s.interest_rate).toBeNull()
  })

  it('omits not-due invoices when includeNotDue is false', () => {
    const s = build(invoices, { includeNotDue: false })
    expect(s.lines.map((l) => l.invoice_id)).toEqual(['1', '2'])
    expect(s.totals.not_due_total).toBe(0)
  })

  it('skips interest when disabled', () => {
    expect(build(invoices, { includeInterest: false }).totals.interest_total).toBe(0)
  })

  it('drops fully paid invoices', () => {
    expect(build([inv('1', '2026-11-03', 0), inv('2', '2026-11-18', 500)]).lines).toHaveLength(1)
  })

  it('keeps cents exact (no float drift)', () => {
    const s = build([inv('1', '2026-12-20', 0.1), inv('2', '2026-12-21', 0.2)])
    expect(s.totals.invoices_total).toBe(0.3)
  })
})

describe('buildStatement: plain samlingsfaktura', () => {
  it('never carries interest or fee and asks for everything open', () => {
    const s = build([inv('1', '2026-11-03', 1000), inv('3', '2026-12-20', 250)], {}, { kind: 'invoice' })
    expect(s.totals.interest_total).toBe(0)
    expect(s.totals.fee_total).toBe(0)
    expect(s.totals.pay_amount).toBe(1250)
  })
})

describe('buildStatement: fingerprint', () => {
  const base = [inv('1', '2026-11-03', 1000)]

  it('is stable for identical input', () => {
    expect(build(base).fingerprint).toBe(build(base).fingerprint)
  })

  it('changes when an amount, the fee or the kind changes', () => {
    const f = build(base).fingerprint
    expect(build([inv('1', '2026-11-03', 999)]).fingerprint).not.toBe(f)
    expect(build(base, { feeBusiness: 100 }).fingerprint).not.toBe(f)
    expect(build(base, {}, { kind: 'invoice' }).fingerprint).not.toBe(f)
  })
})

describe('buildStatement: foreign currency', () => {
  const base = [inv('1', '2026-11-03', 1000)]

  it('keeps the SEK fee out of the foreign amount to pay', () => {
    const sek = build(base)
    const eur = build(base, {}, { currency: 'EUR' })
    expect(eur.currency).toBe('EUR')
    expect(eur.totals.fee_total).toBe(sek.totals.fee_total)
    expect(eur.totals.pay_amount).toBe(sek.totals.pay_amount - sek.totals.fee_total)
  })

  it('never mixes a currency into another: the fingerprint carries it', () => {
    expect(build(base, {}, { currency: 'EUR' }).fingerprint).not.toBe(build(base).fingerprint)
  })

  it('a plain samlingsfaktura in EUR owes the full open amount', () => {
    const s = build(base, {}, { kind: 'invoice', currency: 'EUR' })
    expect(s.totals.pay_amount).toBe(1000)
    expect(s.totals.fee_total).toBe(0)
  })
})

describe('nextReminderLevel', () => {
  it('escalates and stops after level 3', () => {
    expect(nextReminderLevel([])).toBe(1)
    expect(nextReminderLevel([1])).toBe(2)
    expect(nextReminderLevel([1, 2])).toBe(3)
    expect(nextReminderLevel([3])).toBeNull()
  })
})
