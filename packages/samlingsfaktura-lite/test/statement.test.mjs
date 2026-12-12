import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildStatement, DEFAULT_SETTINGS, feeFor, CONSUMER_FEE_CAP, formatNumber } from '../lib/statement.mjs'

const inv = (id, due, remaining) => ({ id, number: `F-${id}`, invoiceDate: '2026-09-01', dueDate: due, remaining })
const build = (invoices, over = {}, extra = {}) =>
  buildStatement({ customerId: 'c', isConsumer: false, kind: 'reminder', invoices, asOf: '2026-12-03', payBy: '2026-12-13', settings: { ...DEFAULT_SETTINGS, ...over }, ...extra })

test('a reminder demands only overdue invoices, plus the fee; not-due is informational', () => {
  const s = build([inv('1', '2026-11-03', 1000), inv('2', '2026-12-20', 400)])
  assert.equal(s.totals.overdue, 1000)
  assert.equal(s.totals.notDue, 400)
  assert.equal(s.totals.fee, 60)
  assert.equal(s.totals.pay, 1060)
})

test('fee per invoice multiplies by overdue invoices; consumer fee is capped at 60', () => {
  const s = build([inv('1', '2026-11-03', 100), inv('2', '2026-11-10', 100)], { feeMode: 'per_invoice', feeBusiness: 100 })
  assert.equal(s.totals.fee, 200)
  assert.equal(feeFor({ ...DEFAULT_SETTINGS, feeConsumer: 500 }, true), CONSUMER_FEE_CAP)
})

test('interest is off by default and uses the entered annual rate when on', () => {
  const off = build([inv('1', '2026-11-03', 1000)])
  assert.equal(off.totals.interest, 0)
  const on = build([inv('1', '2026-11-03', 1000)], { interestPercent: 10 })
  assert.equal(on.totals.interest, 8.22) // 1000 * 10% * 30 days / 365
})

test('a plain samlingsfaktura carries no fee or interest', () => {
  const s = build([inv('1', '2026-11-03', 1000)], { interestPercent: 10 }, { kind: 'invoice' })
  assert.equal(s.totals.fee, 0)
  assert.equal(s.totals.interest, 0)
  assert.equal(s.totals.pay, 1000)
})

test('foreign currency keeps the SEK fee out of the amount to pay and in the fingerprint', () => {
  const sek = build([inv('1', '2026-11-03', 1000)])
  const eur = build([inv('1', '2026-11-03', 1000)], {}, { currency: 'EUR' })
  assert.equal(eur.totals.fee, 60)
  assert.equal(eur.totals.pay, 1000)
  assert.notEqual(eur.fingerprint, sek.fingerprint)
})

test('the fingerprint moves when an amount moves', () => {
  assert.notEqual(build([inv('1', '2026-11-03', 1000)]).fingerprint, build([inv('1', '2026-11-03', 999)]).fingerprint)
})

test('number format', () => assert.equal(formatNumber('SF-', 7), 'SF-0007'))
