/**
 * Demo mode: a stand-in for Accounted with sample data, so the app can be tried without an
 * account or an API key. It runs in memory and nothing leaves the computer.
 */
import { addDays, today } from './money.mjs'

export const DEMO_COMPANY = {
  name: 'Demo Konsult AB', orgNumber: '556000-0000', address: 'Exempelgatan 1', postalCode: '111 22', city: 'Stockholm',
  email: 'faktura@demo.example', vatNumber: 'SE556000000001', payment: 'Bankgiro: 123-4567',
}

export function createDemoClient() {
  const d = (n) => addDays(today(), n)
  const inv = (id, customer, dueIn, amount, over = {}) => ({
    id, invoice_number: `F-${id}`, invoice_date: d(dueIn - 30), due_date: d(dueIn), status: dueIn < 0 ? 'overdue' : 'sent',
    currency: 'SEK', total: amount, remaining_amount: amount, paid_amount: 0, customer_id: customer, ...over,
  })
  const invoices = [
    inv('1001', 'demo-1', -45, 12500), inv('1007', 'demo-1', -20, 3400.5), inv('1012', 'demo-1', -3, 980), inv('1019', 'demo-1', 14, 2100),
    inv('1003', 'demo-2', -30, 450), inv('1010', 'demo-2', -8, 275.5),
    inv('1015', 'demo-3', -12, 1800, { currency: 'EUR' }), inv('1016', 'demo-3', -2, 640, { currency: 'EUR' }),
  ]
  const customers = [
    { id: 'demo-1', name: 'Byggnads Nord AB', email: 'ekonomi@byggnord.example', customer_type: 'swedish_business', language: 'sv', address_line1: 'Storgatan 5', postal_code: '903 25', city: 'Umeå', org_number: '556111-2222' },
    { id: 'demo-2', name: 'Anna Andersson', email: 'anna@example.test', customer_type: 'individual', language: 'sv', address_line1: 'Björkvägen 12', postal_code: '752 63', city: 'Uppsala' },
    { id: 'demo-3', name: 'Nordic Trading OY', email: 'ap@nordic.example', customer_type: 'eu_business', language: 'en', address_line1: 'Mannerheimintie 4', postal_code: '00100', city: 'Helsinki' },
  ]
  let n = 0
  return {
    demo: true,
    async call(name, args = {}) {
      switch (name) {
        case 'accounted_list_invoices': return { invoices: args.offset ? [] : invoices.filter((i) => i.status === args.status) }
        case 'accounted_list_customers': return { customers: args.offset ? [] : customers }
        case 'accounted_list_companies': return { companies: [{ name: DEMO_COMPANY.name, org_number: DEMO_COMPANY.orgNumber }] }
        case 'accounted_create_voucher': return { operation_id: `demo-op-${++n}` }
        case 'accounted_approve_pending_operation': return { journal_entry_id: `demo-entry-${n}`, voucher_number: 1000 + n }
        case 'accounted_create_document_upload': return { upload_url: 'demo://upload', upload_id: 'demo-upload' }
        case 'accounted_complete_document_upload': return { document_id: 'demo-doc' }
        case 'accounted_link_document_to_voucher': return { operation_id: `demo-op-link-${++n}` }
        default: throw new Error(`Demo mode does not support ${name}`)
      }
    },
  }
}
