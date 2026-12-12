/**
 * Demo mode: a stand-in for Accounted with sample data, so the app can be tried without an
 * account or an API key. It runs in memory and nothing leaves the computer.
 */
import { deflateSync } from 'node:zlib'
import { addDays, today } from './money.mjs'

function crc32(buf) {
  let c, crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = (crc ^ buf[i]) & 255
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crc = (crc >>> 8) ^ c
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** A small RGBA PNG (a rounded green mark on a transparent background) so demo mode can show a logo. */
export function demoLogoPng() {
  const w = 240, h = 80
  const raw = Buffer.alloc((w * 4 + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0
    for (let x = 0; x < w; x++) {
      const o = y * (w * 4 + 1) + 1 + x * 4
      const cx = x - 40, cy = y - 40
      const inMark = cx * cx + cy * cy < 34 * 34
      const inBar = x > 92 && x < 220 && y > 30 && y < 50
      if (inMark || inBar) { raw[o] = 31; raw[o + 1] = 111; raw[o + 2] = 92; raw[o + 3] = inBar ? 255 : 255 }
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

export const DEMO_COMPANY = {
  name: 'Demo Konsult AB', orgNumber: '556000-0000', address: 'Exempelgatan 1', postalCode: '111 22', city: 'Stockholm',
  email: 'faktura@demo.example', vatNumber: 'SE556000000001', payment: 'Bankgiro: 123-4567',
  accent: '#1f6f5c', logo: `data:image/png;base64,${demoLogoPng().toString('base64')}`,
}

export function createDemoClient() {
  const d = (n) => addDays(today(), n)
  const inv = (id, customer, dueIn, amount, over = {}) => ({
    id, invoice_number: `F-${id}`, invoice_date: d(dueIn - 30), due_date: d(dueIn), status: dueIn < 0 ? 'overdue' : 'sent',
    currency: 'SEK', total: amount, remaining_amount: amount, paid_amount: 0, customer_name: customer, ...over,
  })
  const invoices = [
    inv('1001', 'Byggnads Nord AB', -45, 12500), inv('1007', 'Byggnads Nord AB', -20, 3400.5), inv('1012', 'Byggnads Nord AB', -3, 980), inv('1019', 'Byggnads Nord AB', 14, 2100),
    inv('1003', 'Anna Andersson', -30, 450), inv('1010', 'Anna Andersson', -8, 275.5),
    inv('1015', 'Nordic Trading OY', -12, 1800, { currency: 'EUR' }), inv('1016', 'Nordic Trading OY', -2, 640, { currency: 'EUR' }),
  ]
  const customers = [
    { id: 'demo-1', name: 'Byggnads Nord AB', email: 'ekonomi@byggnord.example', customer_type: 'swedish_business', language: 'sv', address_line1: 'Storgatan 5', postal_code: '903 25', city: 'Umeå', org_number: '556111-2222' },
    { id: 'demo-2', name: 'Anna Andersson', email: 'anna@example.test', customer_type: 'individual', language: 'sv', address_line1: 'Björkvägen 12', postal_code: '752 63', city: 'Uppsala' },
    { id: 'demo-3', name: 'Nordic Trading OY', email: 'ap@nordic.example', customer_type: 'eu_business', language: 'en', address_line1: 'Mannerheimintie 4', postal_code: '00100', city: 'Helsinki' },
  ]
  let n = 0
  let company = null
  return {
    demo: true,
    setCompany(id) { company = id },
    async call(name, args = {}) {
      const second = (args.company_id ?? company) === 'demo-company-2' // the second demo company has no open invoices
      switch (name) {
        case 'accounted_list_invoices': return { invoices: args.offset || second ? [] : invoices.filter((i) => i.status === args.status) }
        case 'accounted_list_customers': return { customers: second ? [] : customers }
        case 'accounted_list_companies': return { companies: [
          { company_id: 'demo-company-1', name: DEMO_COMPANY.name, org_number: DEMO_COMPANY.orgNumber, is_default: true, access: 'write' },
          { company_id: 'demo-company-2', name: 'Demo Fastigheter AB', org_number: '559000-1111', is_default: false, access: 'write' },
        ] }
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
