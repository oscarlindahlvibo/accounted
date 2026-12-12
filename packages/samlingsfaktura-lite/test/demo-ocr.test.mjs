import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { luhnDigit, luhnValid, ocrFor } from '../lib/ocr.mjs'
import { createApp } from '../server.mjs'
import { createServer } from 'node:http'

test('Luhn: known reference numbers', () => {
  assert.equal(luhnDigit('7992739871'), 3) // classic Luhn example
  assert.equal(luhnValid('79927398713'), true)
  assert.equal(luhnValid('79927398710'), false)
})

test('OCR reference is valid, unique per sequence and carries the length digit', () => {
  const seen = new Set()
  for (let seq = 1; seq <= 500; seq++) {
    const ocr = ocrFor(seq)
    assert.equal(luhnValid(ocr), true, ocr)
    assert.equal(ocr.length, 7)
    assert.equal(ocr[5], '7') // total length 7 incl. length and check digit
    seen.add(ocr)
  }
  assert.equal(seen.size, 500)
})

async function start() {
  const dir = mkdtempSync(join(tmpdir(), 'sf-test-'))
  const server = createServer(createApp({ dataDir: dir }))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  const api = async (path, body, method = body ? 'POST' : 'GET') => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'X-Samlingsfaktura': '1' }, body: body ? JSON.stringify(body) : undefined })
    return { res, json: res.headers.get('content-type')?.includes('json') ? await res.json() : null }
  }
  return { api, dir, close: () => server.close() }
}

test('demo mode: full flow without an API key, real data dir untouched', async () => {
  const { api, dir, close } = await start()
  try {
    assert.equal((await api('/api/overview')).res.status, 401)
    assert.equal((await api('/api/connect-demo', {})).json.data.demo, true)
    assert.equal((await api('/api/state')).json.data.demo, true)
    const ov = (await api('/api/overview')).json.data.rows
    assert.equal(ov.length, 3)
    const nord = ov.find((r) => r.name === 'Byggnads Nord AB')
    const p = (await api('/api/preview', { customerId: nord.customerId, currency: 'SEK', kind: 'reminder' })).json.data
    assert.equal(p.statement.lines.length, 4)
    const c = (await api('/api/create', { customerId: nord.customerId, currency: 'SEK', kind: 'reminder', fingerprint: p.statement.fingerprint })).json.data.document
    assert.equal(c.number, 'SF-0001')
    const b = (await api('/api/book-fee', { documentId: c.id })).json.data
    assert.equal(b.attached, true)
    assert.equal(b.warning, null)
    assert.equal(existsSync(join(dir, 'data.json')), false, 'demo must not write to the real store')
  } finally { close() }
})

import { attachCustomers } from '../lib/accounted.mjs'

test('invoices without customer_id are matched on a normalised name; ambiguous or unknown names are skipped', () => {
  const customers = new Map([
    ['a', { id: 'a', name: ' Nadja  Svarts' }],
    ['b', { id: 'b', name: 'Dubbel AB' }],
    ['c', { id: 'c', name: 'dubbel ab' }],
  ])
  const mk = (customerName) => ({ number: 'F', customerId: null, customerName, remaining: 1 })
  const r = attachCustomers([mk('Nadja Svarts'), mk('Dubbel AB'), mk('Okänd AB')], customers)
  assert.deepEqual(r.invoices.map((i) => i.customerId), ['a'])
  assert.deepEqual(r.skipped.map((x) => x.name).sort(), ['Dubbel AB', 'Okänd AB'])
})
