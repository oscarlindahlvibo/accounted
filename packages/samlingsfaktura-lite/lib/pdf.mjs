/**
 * Minimal dependency-free PDF writer for the collective document.
 * Standard fonts only (Helvetica and Helvetica-Bold, WinAnsi), A4, text and lines.
 */
import { fmt } from './money.mjs'

const W = 595
const H = 842
const M = 40

// Text width in 1/1000 em, approximated per character class (good enough for right alignment).
const NARROW = new Set('iljtfr.,:;\'|! ()[]/-'.split(''))
function charWidth(ch) {
  if (/[0-9]/.test(ch)) return 556
  if (ch === ' ' || ch === ',' || ch === '.' || ch === ':') return 278
  if (ch === '-') return 333
  if ('mwMW'.includes(ch)) return 833
  if (/[A-ZÅÄÖ]/.test(ch)) return 667
  if (NARROW.has(ch)) return 260
  return 520
}
export const textWidth = (s, size, bold = false) =>
  ([...String(s)].reduce((a, c) => a + charWidth(c), 0) / 1000) * size * (bold ? 1.06 : 1)

const WIN1252 = { '\u20ac': 0x80, '\u2013': 0x96, '\u2014': 0x97, '\u2019': 0x92, '\u201c': 0x93, '\u201d': 0x94 }

/** Encode text to a PDF literal string in WinAnsi (cp1252). Unknown characters become "?". */
function literal(text) {
  let out = '('
  for (const ch of String(text)) {
    const code = ch.codePointAt(0)
    const byte = WIN1252[ch] ?? (code < 256 ? code : 0x3f)
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out += '\\' + String.fromCharCode(byte)
    else if (byte < 32 || byte > 126) out += '\\' + byte.toString(8).padStart(3, '0')
    else out += String.fromCharCode(byte)
  }
  return out + ')'
}

class Page {
  constructor() {
    this.ops = []
  }
  text(x, y, str, { size = 9, bold = false, align = 'left', gray = 0 } = {}) {
    const w = textWidth(str, size, bold)
    const px = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x
    this.ops.push(`BT ${gray} g /${bold ? 'F2' : 'F1'} ${size} Tf ${px.toFixed(2)} ${(H - y).toFixed(2)} Td ${literal(str)} Tj ET`)
  }
  line(x1, y1, x2, y2, width = 0.5, gray = 0.6) {
    this.ops.push(`${gray} G ${width} w ${x1} ${(H - y1).toFixed(2)} m ${x2} ${(H - y2).toFixed(2)} l S`)
  }
  rect(x, y, w, h, width = 0.5, gray = 0.6) {
    this.ops.push(`${gray} G ${width} w ${x} ${(H - y - h).toFixed(2)} ${w} ${h} re S`)
  }
  stream() {
    return this.ops.join('\n')
  }
}

const TEXT = {
  sv: {
    reminder: 'Samlingspåminnelse', invoice: 'Samlingsfaktura', number: 'Nummer', date: 'Datum', payBy: 'Betala senast',
    customer: 'Kund', invNo: 'Fakturanr', invDate: 'Fakturadatum', due: 'Förfallodatum', days: 'Dagar förfallen',
    interest: 'Ränta', remaining: 'Kvar att betala', overdue: 'Förfallet belopp', interestTotal: 'Dröjsmålsränta',
    fee: 'Påminnelseavgift', feePer: 'Påminnelseavgift (per förfallen faktura)', notDue: 'Ej förfallet (förfaller senare)',
    allOpen: 'Summa öppna fakturor', payNow: 'Att betala nu', payAll: 'Att betala', feeSek: 'Påminnelseavgift, betalas i SEK',
    payment: 'Betalning', ref: 'Ange som referens', orgNo: 'Org.nr', vat: 'Momsreg.nr',
    noteReminder: 'Fakturor som ännu inte förfallit ingår endast som information och ska betalas senast på respektive förfallodatum.',
    noteInvoice: 'Respektive fakturas förfallodatum gäller. Du kan betala hela summan samlat med referensen ovan.',
  },
  en: {
    reminder: 'Combined payment reminder', invoice: 'Statement of invoices', number: 'Number', date: 'Date', payBy: 'Pay by',
    customer: 'Customer', invNo: 'Invoice no.', invDate: 'Invoice date', due: 'Due date', days: 'Days overdue',
    interest: 'Interest', remaining: 'Amount due', overdue: 'Overdue amount', interestTotal: 'Late payment interest',
    fee: 'Reminder fee', feePer: 'Reminder fee (per overdue invoice)', notDue: 'Not yet due (falls due later)',
    allOpen: 'Total open invoices', payNow: 'Amount to pay now', payAll: 'Amount to pay', feeSek: 'Reminder fee, payable in SEK',
    payment: 'Payment', ref: 'Use as reference', orgNo: 'Org. no.', vat: 'VAT no.',
    noteReminder: 'Invoices that are not yet due are listed for information only and are payable by their own due dates.',
    noteInvoice: 'Each invoice keeps its own due date. You may pay the whole amount in one payment using the reference above.',
  },
}

/**
 * company: { name, orgNumber, address, postalCode, city, email, vatNumber, paymentLines: string[] }
 * customer: { name, address, postalCode, city, orgNumber, language }
 * statement: from buildStatement. Returns a Buffer with the PDF.
 */
export function renderPdf({ number, ocr = null, statement, customer, company, issueDate, message = '', preview = false }) {
  const t = TEXT[customer.language === 'en' ? 'en' : 'sv']
  const isReminder = statement.kind === 'reminder'
  const cur = statement.currency
  const pages = []
  let page = new Page()
  pages.push(page)

  const footer = (p) =>
    p.text(W / 2, H - 26, [company.name, company.orgNumber && `${t.orgNo} ${company.orgNumber}`, company.vatNumber && `${t.vat} ${company.vatNumber}`].filter(Boolean).join('  |  '), { size: 7.5, align: 'center', gray: 0.4 })

  // Header
  page.text(M, 52, company.name ?? '', { size: 13, bold: true })
  let y = 66
  for (const l of [company.address, [company.postalCode, company.city].filter(Boolean).join(' '), company.orgNumber && `${t.orgNo} ${company.orgNumber}`, company.email]) {
    if (l) { page.text(M, y, l, { size: 9, gray: 0.35 }); y += 11 }
  }
  page.text(W - M, 52, isReminder ? t.reminder : t.invoice, { size: 18, bold: true, align: 'right' })
  const meta = [[t.number, number], [t.date, issueDate], [t.payBy, statement.payBy]]
  meta.forEach(([k, v], i) => {
    page.text(W - M - 70, 72 + i * 12, k, { size: 9, align: 'right', gray: 0.4 })
    page.text(W - M, 72 + i * 12, v, { size: 9, bold: true, align: 'right' })
  })

  // Customer
  y = 128
  page.text(M, y, t.customer, { size: 8, gray: 0.4 })
  y += 12
  page.text(M, y, customer.name, { size: 9.5, bold: true }); y += 11
  for (const l of [customer.address, [customer.postalCode, customer.city].filter(Boolean).join(' '), customer.orgNumber && `${t.orgNo} ${customer.orgNumber}`]) {
    if (l) { page.text(M, y, l, { size: 9, gray: 0.35 }); y += 11 }
  }

  // Table
  const showInterest = statement.totals.interest > 0
  const col = showInterest
    ? { inv: M, date: M + 105, due: M + 190, days: M + 330, int: M + 405, amt: W - M }
    : { inv: M, date: M + 120, due: M + 220, days: M + 360, int: 0, amt: W - M }
  const head = (p, yy) => {
    p.text(col.inv, yy, t.invNo, { size: 8, bold: true })
    p.text(col.date, yy, t.invDate, { size: 8, bold: true })
    p.text(col.due, yy, t.due, { size: 8, bold: true })
    p.text(col.days, yy, t.days, { size: 8, bold: true, align: 'right' })
    if (showInterest) p.text(col.int, yy, t.interest, { size: 8, bold: true, align: 'right' })
    p.text(col.amt, yy, t.remaining, { size: 8, bold: true, align: 'right' })
    p.line(M, yy + 4, W - M, yy + 4, 1, 0.1)
  }
  y = Math.max(y + 24, 200)
  head(page, y)
  y += 18
  for (const l of statement.lines) {
    if (y > H - 190) {
      footer(page)
      page = new Page()
      pages.push(page)
      y = 60
      head(page, y)
      y += 18
    }
    page.text(col.inv, y, l.number, { size: 9 })
    page.text(col.date, y, l.invoiceDate ?? '', { size: 9 })
    page.text(col.due, y, l.dueDate, { size: 9 })
    if (l.daysOverdue > 0) page.text(col.days, y, String(l.daysOverdue), { size: 9, align: 'right' })
    if (showInterest && l.interest > 0) page.text(col.int, y, fmt(l.interest, cur), { size: 9, align: 'right' })
    page.text(col.amt, y, fmt(l.remaining, cur), { size: 9, align: 'right' })
    page.line(M, y + 5, W - M, y + 5, 0.4, 0.85)
    y += 16
  }

  // Totals (keep together; new page if there is no room)
  if (y > H - 200) {
    footer(page)
    page = new Page()
    pages.push(page)
    y = 60
  }
  y += 14
  const tx = W - M - 250
  const row = (label, value, opts = {}) => {
    page.text(tx, y, label, { size: 9, gray: opts.gray ?? 0 })
    page.text(W - M, y, value, { size: 9, align: 'right', gray: opts.gray ?? 0 })
    y += 13
  }
  const tt = statement.totals
  if (isReminder) {
    row(t.overdue, fmt(tt.overdue, cur))
    if (tt.interest > 0) row(t.interestTotal, fmt(tt.interest, cur))
    if (tt.fee > 0 && cur === 'SEK') row(statement.feeMode === 'per_invoice' ? t.feePer : t.fee, fmt(tt.fee, 'SEK'))
    if (tt.notDue > 0) row(t.notDue, fmt(tt.notDue, cur), { gray: 0.4 })
  } else {
    row(t.allOpen, fmt(tt.invoices, cur))
  }
  page.line(tx, y - 4, W - M, y - 4, 1, 0.1)
  y += 8
  page.text(tx, y, isReminder ? t.payNow : t.payAll, { size: 11, bold: true })
  page.text(W - M, y, fmt(tt.pay, cur), { size: 11, bold: true, align: 'right' })
  y += 15
  if (cur !== 'SEK' && tt.fee > 0) row(t.feeSek, fmt(tt.fee, 'SEK'))

  // Payment box
  y += 10
  const payLines = [ocr ? `${t.ref}: OCR ${ocr}` : `${t.ref}: ${number}`, ...(company.paymentLines ?? [])]
  const boxH = 24 + payLines.length * 11
  page.rect(M, y, W - 2 * M, boxH)
  page.text(M + 10, y + 14, t.payment, { size: 8, gray: 0.4 })
  payLines.forEach((l, i) => page.text(M + 10, y + 27 + i * 11, l, { size: 9, bold: i === 0 }))
  y += boxH + 16
  if (message.trim()) { page.text(M, y, message.trim().slice(0, 140), { size: 9 }); y += 14 }
  page.text(M, y, isReminder ? t.noteReminder : t.noteInvoice, { size: 7.5, gray: 0.4 })
  footer(page)

  if (preview) pages.forEach((p) => p.text(W / 2, 470, 'FÖRHANDSVISNING', { size: 44, align: 'center', gray: 0.9 }))
  return assemble(pages)
}

function assemble(pages) {
  const objs = []
  const add = (s) => objs.push(s) // 1-based index = objs.length
  add('<< /Type /Catalog /Pages 2 0 R >>')
  const kids = pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')
  add(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`)
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  pages.forEach((p, i) => {
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`)
    const body = p.stream()
    add(`<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`)
  })
  let out = '%PDF-1.4\n'
  const offsets = []
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'))
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = Buffer.byteLength(out, 'latin1')
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  offsets.forEach((o) => (out += `${String(o).padStart(10, '0')} 00000 n \n`))
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
