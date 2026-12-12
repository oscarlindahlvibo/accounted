/** The handful of Accounted operations this app needs, on top of the MCP client. */
import { listOf, findKey, McpError } from './mcp.mjs'
import { ore } from './money.mjs'

const OPEN = ['overdue', 'sent', 'partially_paid']

/** Every open, payable invoice, paged (the tool returns at most 100 per call). */
export async function loadOpenInvoices(client) {
  const seen = new Map()
  for (const status of OPEN) {
    for (let page = 0; page < 20; page++) {
      const data = await client.call('accounted_list_invoices', { status, document_type: 'invoice', limit: 100, offset: page * 100 })
      const rows = listOf(data, ['invoices'])
      for (const r of rows) seen.set(r.id, r)
      if (rows.length < 100) break
    }
  }
  return [...seen.values()]
    .filter((r) => r.invoice_number && r.due_date && !r.credited_invoice_id)
    .map((r) => {
      const remaining = r.remaining_amount ?? ore((r.total ?? 0) - (r.paid_amount ?? 0))
      return {
        id: r.id,
        number: String(r.invoice_number),
        invoiceDate: r.invoice_date ?? null,
        dueDate: r.due_date,
        remaining: ore(remaining),
        currency: r.currency || 'SEK',
        customerId: r.customer_id ?? null, // the list tool returns only customer_name; the app matches on name
        customerName: r.customer?.name ?? r.customer_name ?? null,
      }
    })
    .filter((r) => r.remaining > 0)
}

const normName = (n) => String(n ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/**
 * Give every invoice a customer id. Accounted's invoice list carries only customer_name, so
 * match on the normalised name. A name shared by several customers, or one that matches none,
 * is not guessed: those invoices come back in `skipped` so the user can handle them in Accounted.
 */
export function attachCustomers(invoices, customers) {
  const byName = new Map()
  for (const c of customers.values()) byName.set(normName(c.name), [...(byName.get(normName(c.name)) ?? []), c.id])
  const matched = []
  const skipped = new Map()
  for (const inv of invoices) {
    let id = inv.customerId
    if (!id) {
      const ids = byName.get(normName(inv.customerName)) ?? []
      if (ids.length === 1) id = ids[0]
      else skipped.set(inv.customerName ?? '(utan namn)', ids.length > 1 ? 'flera kunder med samma namn' : 'hittar ingen kund')
    }
    if (id) matched.push({ ...inv, customerId: id })
  }
  return { invoices: matched, skipped: [...skipped].map(([name, reason]) => ({ name, reason })) }
}

/**
 * All customers. The hosted service pages with limit/offset and says has_more; an older
 * self-hosted version takes neither parameter and returns everything at once, so the first call
 * carries no paging parameters and only a has_more answer triggers more calls.
 */
export async function loadCustomers(client) {
  const out = []
  let args = {}
  for (let page = 0; page < 50; page++) {
    const data = await client.call('accounted_list_customers', args)
    out.push(...listOf(data, ['customers']))
    if (!data?.has_more) break
    args = { limit: 200, offset: data.next_offset ?? out.length }
  }
  return new Map(
    out.map((c) => [
      c.id,
      {
        id: c.id,
        name: c.name,
        email: c.email ?? null,
        isConsumer: c.customer_type === 'individual',
        language: c.language === 'en' ? 'en' : 'sv',
        address: c.address_line1 ?? '',
        postalCode: c.postal_code ?? '',
        city: c.city ?? '',
        orgNumber: c.org_number ?? '',
      },
    ]),
  )
}

/** Some versions leave the address out of the customer list; ask for the full record then. Failures are not fatal. */
export async function enrichCustomer(client, customer) {
  if (customer.address || customer.postalCode) return customer
  try {
    const data = await client.call('accounted_get_customer', { customer_id: customer.id })
    return {
      ...customer,
      address: findKey(data, 'address_line1') ?? '',
      postalCode: findKey(data, 'postal_code') ?? '',
      city: findKey(data, 'city') ?? customer.city,
    }
  } catch {
    return customer
  }
}

/** Every company the key can reach, default first. */
export async function loadCompanies(client) {
  const data = await client.call('accounted_list_companies', {})
  return listOf(data, ['companies']).map((c) => ({
    id: c.company_id ?? c.id,
    name: c.name ?? c.company_name ?? '',
    orgNumber: c.org_number ?? c.orgNumber ?? '',
    entityType: c.entity_type ?? null,
    isDefault: Boolean(c.is_default),
    canWrite: c.access ? c.access === 'write' : true,
  })).filter((c) => c.id)
}

/**
 * Book the reminder fee (1510 debit, 3990 credit, same as Accounted core) and approve it.
 * The caller only gets here after the user pressed the confirm button in the app.
 * Returns the verifikat id when the answer carries one.
 */
export async function bookFee(client, { number, amount, date }) {
  const description = `Påminnelseavgift samlingsfaktura ${number}`
  const staged = await client.call('accounted_create_voucher', {
    entry_date: date,
    description,
    lines: [
      { account_number: '1510', debit_amount: amount, credit_amount: 0, line_description: description },
      { account_number: '3990', debit_amount: 0, credit_amount: amount, line_description: description },
    ],
    reason: `Collective reminder fee for ${number}, booked like Accounted's own reminder fee (1510/3990).`,
  })
  const operationId = findKey(staged, 'operation_id') ?? findKey(staged, 'pending_operation_id')
  if (!operationId) throw new McpError('Accounted did not return an operation id for the staged verifikat', staged)
  const done = await client.call('accounted_approve_pending_operation', { operation_id: operationId, confirmed: true })
  const entryId = findKey(done, 'journal_entry_id') ?? findKey(done, 'entry_id') ?? null
  return { operationId, entryId, voucher: findKey(done, 'voucher_number') ?? null }
}

/** Archive the PDF as underlag and link it to the booked verifikat. */
export async function attachPdf(client, { fileName, pdf, entryId, fetchImpl = fetch }) {
  const created = await client.call('accounted_create_document_upload', { file_name: fileName, mime_type: 'application/pdf' })
  const uploadUrl = findKey(created, 'upload_url')
  const uploadId = findKey(created, 'upload_id')
  if (!uploadUrl || !uploadId) throw new McpError('Accounted did not return an upload slot', created)
  const put = await fetchImpl(uploadUrl, { method: 'PUT', headers: findKey(created, 'upload_headers') ?? { 'Content-Type': 'application/pdf' }, body: pdf })
  if (!put.ok) throw new McpError(`Uploading the PDF failed (HTTP ${put.status})`)
  const completed = await client.call('accounted_complete_document_upload', { upload_id: uploadId, archive_only: true })
  const documentId = findKey(completed, 'document_id')
  if (!documentId) throw new McpError('Accounted did not return a document id', completed)
  const staged = await client.call('accounted_link_document_to_voucher', {
    document_id: documentId,
    journal_entry_id: entryId,
    reason: 'Underlag: the collective reminder the customer received.',
  })
  const operationId = findKey(staged, 'operation_id')
  if (operationId) await client.call('accounted_approve_pending_operation', { operation_id: operationId })
  return { documentId }
}
