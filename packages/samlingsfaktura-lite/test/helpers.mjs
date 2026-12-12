import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApp } from '../server.mjs'
import { addDays, today } from '../lib/money.mjs'

/** A fake Accounted: speaks just enough MCP over HTTP for the app, and records every call. */
export function startFakeAccounted({ rejectKey = false } = {}) {
  const calls = []
  const uploads = []
  const inv = (id, dueIn, remaining, over = {}) => ({
    id, invoice_number: `F-${id}`, invoice_date: addDays(today(), -60), due_date: addDays(today(), dueIn),
    status: dueIn < 0 ? 'overdue' : 'sent', currency: 'SEK', total: remaining, remaining_amount: remaining,
    paid_amount: 0, customer_name: 'Kund AB', ...over,
  })
  const invoices = [inv('1', -30, 1000), inv('2', -10, 500.5), inv('3', 15, 200), inv('4', -5, 90, { customer_name: 'Nordic OY', currency: 'EUR' })]
  const customers = [
    { id: 'c1', name: 'Kund AB', email: 'kund@example.test', customer_type: 'swedish_business', language: 'sv' },
    { id: 'c2', name: 'Nordic OY', email: 'ap@nordic.test', customer_type: 'eu_business', language: 'en' },
  ]
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    if (req.method === 'PUT' && req.url.startsWith('/upload/')) {
      uploads.push(body.length)
      res.writeHead(200).end()
      return
    }
    if (rejectKey || req.headers.authorization !== 'Bearer gnubok_sk_test') return res.writeHead(401).end('no')
    const { id, params } = JSON.parse(body)
    const { name, arguments: args } = params
    calls.push({ name, args })
    const ok = (data, isError = false) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { isError, content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data } }))
    }
    const base = `http://127.0.0.1:${server.address().port}`
    switch (name) {
      case 'accounted_list_companies': return ok({ companies: [
        { company_id: 'co-1', name: 'Mitt Bolag AB', org_number: '556677-8899', is_default: true, access: 'write' },
        { company_id: 'co-2', name: 'Andra Bolaget AB', org_number: '559900-1122', is_default: false, access: 'write' },
      ] })
      case 'accounted_list_invoices': return ok({ invoices: args.company_id === 'co-2' ? [] : invoices.filter((i) => i.status === args.status).concat(args.status === 'sent' ? [] : []) })
      case 'accounted_list_customers':
        // like the self-hosted version: no paging parameters accepted, everything returned at once
        if ('limit' in args || 'offset' in args) return ok({ error: { message_en: 'Unrecognized keys: limit, offset' } }, true)
        return ok({ customers: args.company_id === 'co-2' ? [] : customers })
      case 'accounted_create_voucher': return ok({ staged: true, operation_id: 'op-voucher' })
      case 'accounted_approve_pending_operation': return ok(args.operation_id === 'op-voucher' ? { committed: true, journal_entry_id: 'je-1', voucher_number: 'A12' } : { committed: true })
      case 'accounted_create_document_upload': return ok({ upload_id: 'up-1', upload_url: `${base}/upload/up-1`, upload_headers: { 'Content-Type': 'application/pdf' } })
      case 'accounted_complete_document_upload': return ok({ document_id: 'doc-1' })
      case 'accounted_link_document_to_voucher': return ok({ staged: true, operation_id: 'op-link' })
      default: res.writeHead(200).end(JSON.stringify({ jsonrpc: '2.0', id, error: { message: `unknown tool ${name}` } }))
    }
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, calls, uploads, url: `http://127.0.0.1:${server.address().port}` })))
}

export async function startApp(fakeUrl) {
  const dataDir = mkdtempSync(join(tmpdir(), 'lite-'))
  const app = createApp({ dataDir })
  const server = createServer(app)
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  const H = { 'Content-Type': 'application/json', 'X-Samlingsfaktura': '1' }
  const api = async (path, body, method) => {
    const res = await fetch(base + path, { method: method ?? (body === undefined ? 'GET' : 'POST'), headers: H, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, json: await res.json().catch(() => null), res }
  }
  return { server, base, api, dataDir, fakeUrl }
}
