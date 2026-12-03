import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { insertAuthUser, seedCompany } from '@/tests/pg/fixtures'
import { getPool, withUserContext } from '@/tests/pg/setup'

// create_collective_invoice(): atomic, gap-free numbering + RLS for the
// collective-invoice extension tables.

async function insertCustomer(companyId: string, userId: string): Promise<string> {
  const id = randomUUID()
  await getPool().query(
    `INSERT INTO public.customers (id, company_id, user_id, name) VALUES ($1, $2, $3, 'Kund AB')`,
    [id, companyId, userId],
  )
  return id
}

async function insertInvoice(companyId: string, userId: string, customerId: string, number: string): Promise<string> {
  const id = randomUUID()
  await getPool().query(
    `INSERT INTO public.invoices
       (id, company_id, user_id, customer_id, invoice_number, invoice_date, due_date, status,
        currency, subtotal, vat_amount, total)
     VALUES ($1, $2, $3, $4, $5, '2026-01-10', '2026-02-10', 'sent', 'SEK', 800, 200, 1000)`,
    [id, companyId, userId, customerId, number],
  )
  return id
}

function callArgs(params: {
  companyId: string
  userId: string
  customerId: string
  prefix?: string
  invoiceId: string
  invoiceNumber: string
}) {
  return [
    params.companyId,
    params.userId,
    params.customerId,
    params.prefix ?? 'SF-',
    'reminder',
    'kund@example.test',
    'Samlingspåminnelse',
    '2026-12-20',
    'per_document',
    60,
    12.34,
    1000,
    1072.34,
    `fp-${randomUUID()}`,
    JSON.stringify({ test: true }),
    JSON.stringify([
      {
        invoice_id: params.invoiceId,
        invoice_number: params.invoiceNumber,
        due_date: '2026-02-10',
        remaining: 1000,
        days_overdue: 30,
        interest: 12.34,
      },
    ]),
  ]
}

const CALL_SQL = `SELECT * FROM public.create_collective_invoice(
  $1::uuid, $2::uuid, $3::uuid, $4::text, $5::text, $6::text, $7::text, $8::date, $9::text,
  $10::numeric, $11::numeric, $12::numeric, $13::numeric, $14::text, $15::jsonb, $16::jsonb)`

describe('create_collective_invoice.pg', () => {
  it('allocates sequential, zero-padded numbers per company and stores the lines', async () => {
    const { userId, companyId } = await seedCompany()
    const customerId = await insertCustomer(companyId, userId)
    const invoiceId = await insertInvoice(companyId, userId, customerId, 'F-1')

    const first = await getPool().query(
      CALL_SQL,
      callArgs({ companyId, userId, customerId, invoiceId, invoiceNumber: 'F-1' }),
    )
    const second = await getPool().query(
      CALL_SQL,
      callArgs({ companyId, userId, customerId, invoiceId, invoiceNumber: 'F-1' }),
    )

    expect(first.rows[0].number).toBe('SF-0001')
    expect(first.rows[0].series_seq).toBe(1)
    expect(second.rows[0].number).toBe('SF-0002')

    const lines = await getPool().query(
      `SELECT invoice_number, remaining::float AS remaining FROM public.collective_invoice_lines
        WHERE collective_invoice_id = $1`,
      [first.rows[0].collective_invoice_id],
    )
    expect(lines.rows).toEqual([{ invoice_number: 'F-1', remaining: 1000 }])
  })

  it('stores the document currency (default SEK) through the currency-aware signature', async () => {
    const { userId, companyId } = await seedCompany()
    const customerId = await insertCustomer(companyId, userId)
    const invoiceId = await insertInvoice(companyId, userId, customerId, 'F-1')
    const args = callArgs({ companyId, userId, customerId, invoiceId, invoiceNumber: 'F-1' })

    const sek = await getPool().query(CALL_SQL, args)
    const eur = await getPool().query(`${CALL_SQL.slice(0, -1)}, $17::text)`, [...args, 'EUR'])

    const rows = await getPool().query(
      `SELECT number, currency FROM public.collective_invoices WHERE company_id = $1 ORDER BY series_seq`,
      [companyId],
    )
    expect(sek.rows[0].number).toBe('SF-0001')
    expect(eur.rows[0].number).toBe('SF-0002')
    expect(rows.rows).toEqual([
      { number: 'SF-0001', currency: 'SEK' },
      { number: 'SF-0002', currency: 'EUR' },
    ])
  })

  it('keeps one independent series per company', async () => {
    const a = await seedCompany()
    const b = await seedCompany()
    const custA = await insertCustomer(a.companyId, a.userId)
    const custB = await insertCustomer(b.companyId, b.userId)
    const invA = await insertInvoice(a.companyId, a.userId, custA, 'A-1')
    const invB = await insertInvoice(b.companyId, b.userId, custB, 'B-1')

    const ra = await getPool().query(
      CALL_SQL,
      callArgs({ companyId: a.companyId, userId: a.userId, customerId: custA, invoiceId: invA, invoiceNumber: 'A-1' }),
    )
    const rb = await getPool().query(
      CALL_SQL,
      callArgs({ companyId: b.companyId, userId: b.userId, customerId: custB, invoiceId: invB, invoiceNumber: 'B-1' }),
    )
    expect(ra.rows[0].number).toBe('SF-0001')
    expect(rb.rows[0].number).toBe('SF-0001')
  })

  it('never produces duplicate numbers under concurrent calls', async () => {
    const { userId, companyId } = await seedCompany()
    const customerId = await insertCustomer(companyId, userId)
    const invoiceId = await insertInvoice(companyId, userId, customerId, 'F-9')

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        getPool().query(CALL_SQL, callArgs({ companyId, userId, customerId, invoiceId, invoiceNumber: 'F-9' })),
      ),
    )
    const numbers = results.map((r) => r.rows[0].number as string).sort()
    expect(new Set(numbers).size).toBe(8)
    expect(numbers[0]).toBe('SF-0001')
    expect(numbers[7]).toBe('SF-0008')
  })

  it('does not burn a number when the insert fails (gap-free series)', async () => {
    const { userId, companyId } = await seedCompany()
    const customerId = await insertCustomer(companyId, userId)
    const invoiceId = await insertInvoice(companyId, userId, customerId, 'F-2')

    // Unknown invoice id in the lines payload violates the FK -> whole call rolls back.
    const bad = callArgs({ companyId, userId, customerId, invoiceId: randomUUID(), invoiceNumber: 'NOPE' })
    await expect(getPool().query(CALL_SQL, bad)).rejects.toThrow()

    const ok = await getPool().query(
      CALL_SQL,
      callArgs({ companyId, userId, customerId, invoiceId, invoiceNumber: 'F-2' }),
    )
    expect(ok.rows[0].number).toBe('SF-0001')
  })

  it('rejects a customer from another company', async () => {
    const a = await seedCompany()
    const b = await seedCompany()
    const custB = await insertCustomer(b.companyId, b.userId)
    const invB = await insertInvoice(b.companyId, b.userId, custB, 'B-7')

    await expect(
      getPool().query(
        CALL_SQL,
        callArgs({ companyId: a.companyId, userId: a.userId, customerId: custB, invoiceId: invB, invoiceNumber: 'B-7' }),
      ),
    ).rejects.toThrow(/not found in company/)
  })

  it('refuses a caller who is not a member of the company (42501)', async () => {
    const owner = await seedCompany()
    const customerId = await insertCustomer(owner.companyId, owner.userId)
    const invoiceId = await insertInvoice(owner.companyId, owner.userId, customerId, 'F-3')
    const outsider = await insertAuthUser()

    await expect(
      withUserContext(outsider, (client) =>
        client.query(
          CALL_SQL,
          callArgs({
            companyId: owner.companyId,
            userId: outsider,
            customerId,
            invoiceId,
            invoiceNumber: 'F-3',
          }),
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' })
  })

  it('RLS: members read their company documents, outsiders see none, nobody can delete', async () => {
    const owner = await seedCompany()
    const customerId = await insertCustomer(owner.companyId, owner.userId)
    const invoiceId = await insertInvoice(owner.companyId, owner.userId, customerId, 'F-4')
    await getPool().query(
      CALL_SQL,
      callArgs({ companyId: owner.companyId, userId: owner.userId, customerId, invoiceId, invoiceNumber: 'F-4' }),
    )
    const outsider = await insertAuthUser()

    const own = await withUserContext(owner.userId, (c) =>
      c.query(`SELECT number FROM public.collective_invoices`),
    )
    expect(own.rows.map((r) => r.number)).toEqual(['SF-0001'])

    const none = await withUserContext(outsider, (c) =>
      c.query(`SELECT number FROM public.collective_invoices`),
    )
    expect(none.rows).toHaveLength(0)

    const deleted = await withUserContext(owner.userId, (c) =>
      c.query(`DELETE FROM public.collective_invoices`),
    )
    expect(deleted.rowCount).toBe(0)
  })

  it('enforces unique numbers per company at the table level', async () => {
    const { userId, companyId } = await seedCompany()
    const customerId = await insertCustomer(companyId, userId)
    const invoiceId = await insertInvoice(companyId, userId, customerId, 'F-5')
    await getPool().query(
      CALL_SQL,
      callArgs({ companyId, userId, customerId, invoiceId, invoiceNumber: 'F-5' }),
    )
    await expect(
      getPool().query(
        `INSERT INTO public.collective_invoices
           (company_id, user_id, customer_id, number, series_seq, kind, pay_by, fee_mode, fingerprint, snapshot)
         VALUES ($1, $2, $3, 'SF-0001', 99, 'invoice', '2026-12-20', 'none', 'x', '{}'::jsonb)`,
        [companyId, userId, customerId],
      ),
    ).rejects.toThrow(/collective_invoices_number_unique/)
  })
})
