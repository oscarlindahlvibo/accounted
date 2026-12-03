import { describe, expect, it } from 'vitest'
import { renderToBuffer } from '@react-pdf/renderer'
import { buildHtml, buildSubject, buildText } from '../lib/mail'
import { CollectiveInvoicePDF } from '../lib/pdf'
import { buildStatement } from '../lib/builder'
import { DEFAULT_SETTINGS } from '../lib/settings'
import type { CompanySettings } from '@/types'

const statement = buildStatement({
  customerId: 'c1',
  customerType: 'swedish_business',
  kind: 'reminder',
  invoices: [
    { id: 'a', invoice_number: 'F-1', invoice_date: '2026-10-01', due_date: '2026-11-03', remaining: 1000 },
    { id: 'b', invoice_number: 'F-2', invoice_date: '2026-11-20', due_date: '2026-12-20', remaining: 250 },
  ],
  asOfDate: '2026-12-03',
  payBy: '2026-12-13',
  settings: DEFAULT_SETTINGS,
  interestRateOverride: 0.1,
})

const mail = {
  number: 'SF-0007',
  customerName: 'Kund <script> AB',
  companyName: 'Mitt Bolag AB',
  statement,
  payBy: '2026-12-13',
  message: 'Hör av dig vid frågor.',
  language: 'sv' as const,
}

describe('collective mail', () => {
  it('puts the document number in the subject and as the payment reference', () => {
    expect(buildSubject(mail)).toBe('Samlingspåminnelse SF-0007 från Mitt Bolag AB')
    expect(buildText(mail)).toContain('Ange SF-0007 som referens')
  })

  it('states the amount to pay now and mentions not-due invoices separately', () => {
    const text = buildText(mail)
    expect(text).toContain('senast 2026-12-13')
    expect(text).toContain('ännu inte förfallit')
  })

  it('escapes customer-controlled text in html', () => {
    const html = buildHtml(mail)
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })

  it('renders English when the customer language is en', () => {
    const en = { ...mail, language: 'en' as const }
    expect(buildSubject(en)).toBe('Combined payment reminder SF-0007 from Mitt Bolag AB')
    expect(buildText(en)).toContain('Please use SF-0007')
  })

  it('uses the plain invoice copy for a samlingsfaktura', () => {
    const plain = { ...mail, statement: { ...statement, kind: 'invoice' as const } }
    expect(buildSubject(plain)).toContain('Samlingsfaktura SF-0007')
  })
})

describe('CollectiveInvoicePDF', () => {
  const company = {
    company_name: 'Mitt Bolag AB',
    org_number: '556000-0000',
    address_line1: 'Storgatan 1',
    postal_code: '111 22',
    city: 'Stockholm',
    email: 'faktura@example.test',
    vat_number: 'SE556000000001',
    f_skatt: true,
    logo_url: null,
  } as unknown as CompanySettings

  const customer = {
    name: 'Kund AB',
    address_line1: 'Kundvägen 2',
    postal_code: '222 33',
    city: 'Malmö',
    org_number: '556111-1111',
    customer_number: '42',
    language: 'sv' as const,
  }

  it('renders a valid PDF with the document number and payment info', async () => {
    const buffer = await renderToBuffer(
      CollectiveInvoicePDF({
        number: 'SF-0007',
        statement,
        customer,
        company,
        account: {
          bank_name: null,
          clearing_number: null,
          account_number: null,
          bankgiro: '123-4567',
          plusgiro: null,
          swish: null,
          iban: null,
          bic: null,
        },
        issueDate: '2026-12-03',
        payBy: '2026-12-13',
        message: 'Tack!',
      }),
    )
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-')
    expect(buffer.byteLength).toBeGreaterThan(1500)
  })

  it('renders a preview and an English document without throwing', async () => {
    const buffer = await renderToBuffer(
      CollectiveInvoicePDF({
        number: 'SF-0008',
        statement: { ...statement, kind: 'invoice' },
        customer: { ...customer, language: 'en' },
        company,
        account: null,
        issueDate: '2026-12-03',
        payBy: '2026-12-13',
        message: '',
        preview: true,
      }),
    )
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-')
  })
})
