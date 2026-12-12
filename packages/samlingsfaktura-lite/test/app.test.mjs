import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { startFakeAccounted, startApp } from './helpers.mjs'

let fake, app
before(async () => {
  fake = await startFakeAccounted()
  app = await startApp(fake.url)
})
after(() => {
  fake.server.close()
  app.server.close()
})

test('refuses state-changing requests without the app header or from a foreign origin', async () => {
  const noHeader = await fetch(`${app.base}/api/connect`, { method: 'POST', body: '{}' })
  assert.equal(noHeader.status, 403)
  const foreign = await fetch(`${app.base}/api/connect`, { method: 'POST', headers: { 'X-Samlingsfaktura': '1', Origin: 'https://evil.example' }, body: '{}' })
  assert.equal(foreign.status, 403)
})

test('needs a connection first, and a wrong key is refused', async () => {
  assert.equal((await app.api('/api/overview')).status, 401)
  const bad = await app.api('/api/connect', { baseUrl: fake.url, apiKey: 'wrong' })
  assert.equal(bad.status, 401)
})

test('connect, overview groups per customer and currency', async () => {
  const c = await app.api('/api/connect', { baseUrl: fake.url, apiKey: 'gnubok_sk_test' })
  assert.equal(c.status, 200)
  assert.equal(c.json.data.company.name, 'Mitt Bolag AB')
  const o = await app.api('/api/overview')
  const keys = o.json.data.rows.map((r) => `${r.name}|${r.currency}|${r.open}|${r.overdue}`)
  assert.deepEqual(keys.sort(), ['Kund AB|SEK|3|2', 'Nordic OY|EUR|1|1'].sort())
})

test('preview, create, duplicate guard and stale fingerprint', async () => {
  const p = await app.api('/api/preview', { customerId: 'c1', currency: 'SEK', kind: 'reminder' })
  assert.equal(p.status, 200)
  const s = p.json.data.statement
  assert.equal(s.totals.overdue, 1500.5)
  assert.equal(s.totals.fee, 60)

  const stale = await app.api('/api/create', { customerId: 'c1', currency: 'SEK', kind: 'reminder', fingerprint: 'x'.repeat(64) })
  assert.equal(stale.status, 409)

  const made = await app.api('/api/create', { customerId: 'c1', currency: 'SEK', kind: 'reminder', fingerprint: s.fingerprint })
  assert.equal(made.status, 200)
  assert.equal(made.json.data.document.number, 'SF-0001')
  const pdf = readFileSync(join(app.dataDir, 'pdfs-co-1', 'SF-0001.pdf'))
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
  assert.ok(pdf.toString('latin1').includes('SF-0001'))

  const dup = await app.api('/api/create', { customerId: 'c1', currency: 'SEK', kind: 'reminder', fingerprint: s.fingerprint })
  assert.equal(dup.status, 409)
})

test('a second document gets the next number', async () => {
  const p = await app.api('/api/preview', { customerId: 'c2', currency: 'EUR', kind: 'reminder' })
  const made = await app.api('/api/create', { customerId: 'c2', currency: 'EUR', kind: 'reminder', fingerprint: p.json.data.statement.fingerprint })
  assert.equal(made.json.data.document.number, 'SF-0002')
  assert.equal(made.json.data.document.payAmount, 90) // the SEK fee is not added to a EUR amount
})

test('book-fee stages 1510/3990, approves it, archives the PDF and links it; a second try is refused', async () => {
  const before = fake.calls.length
  const r = await app.api('/api/book-fee', { documentId: 'd1' })
  assert.equal(r.status, 200)
  assert.equal(r.json.data.attached, true)
  const names = fake.calls.slice(before).map((c) => c.name)
  assert.deepEqual(names, [
    'accounted_create_voucher', 'accounted_approve_pending_operation',
    'accounted_create_document_upload', 'accounted_complete_document_upload',
    'accounted_link_document_to_voucher', 'accounted_approve_pending_operation',
  ])
  const voucher = fake.calls.find((c) => c.name === 'accounted_create_voucher').args
  assert.deepEqual(voucher.lines.map((l) => [l.account_number, l.debit_amount, l.credit_amount]), [['1510', 60, 0], ['3990', 0, 60]])
  assert.equal(fake.calls.find((c) => c.name === 'accounted_approve_pending_operation').args.confirmed, true)
  assert.equal(fake.calls.find((c) => c.name === 'accounted_complete_document_upload').args.archive_only, true)
  assert.equal(fake.calls.find((c) => c.name === 'accounted_link_document_to_voucher').args.journal_entry_id, 'je-1')
  assert.ok(fake.uploads.length === 1 && fake.uploads[0] > 100)

  const again = await app.api('/api/book-fee', { documentId: 'd1' })
  assert.equal(again.status, 409)
})

test('the API key never reaches disk', async () => {
  const data = readFileSync(join(app.dataDir, 'data-co-1.json'), 'utf8')
  assert.ok(!data.includes('gnubok_sk_test'))
})

test('companies are listed and the first one (the default) is selected', async () => {
  const st = (await app.api('/api/state')).json.data
  assert.deepEqual(st.companies.map((c) => c.id), ['co-1', 'co-2'])
  assert.equal(st.companyId, 'co-1')
})

test('switching company aims every call at it and gives it its own number series and details', async () => {
  const before = fake.calls.length
  assert.equal((await app.api('/api/company', { companyId: 'nope' })).status, 400)
  assert.equal((await app.api('/api/company', { companyId: 'co-2' })).status, 200)
  const st = (await app.api('/api/state')).json.data
  assert.equal(st.companyId, 'co-2')
  assert.equal(st.company.name, 'Andra Bolaget AB') // not the first company's details
  assert.deepEqual(st.documents, []) // not the first company's history
  const ov = (await app.api('/api/overview')).json.data
  assert.deepEqual(ov.rows, [])
  const calls = fake.calls.slice(before).filter((c) => c.name !== 'accounted_list_companies')
  assert.ok(calls.length > 0 && calls.every((c) => c.args.company_id === 'co-2'))
  // back to company 1: its history is intact
  await app.api('/api/company', { companyId: 'co-1' })
  assert.ok((await app.api('/api/state')).json.data.documents.length >= 2)
})
