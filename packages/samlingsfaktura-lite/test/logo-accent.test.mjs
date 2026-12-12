import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { parseImage, decodeDataUrl } from '../lib/image.mjs'
import { demoLogoPng } from '../lib/demo.mjs'
import { renderPdf, rgbOf } from '../lib/pdf.mjs'
import { buildStatement, DEFAULT_SETTINGS } from '../lib/statement.mjs'
import { addDays, today } from '../lib/money.mjs'

const statement = () => buildStatement({
  customerId: 'c', isConsumer: false, kind: 'reminder', invoices: [{ number: 'F-1', invoiceDate: addDays(today(), -40), dueDate: addDays(today(), -10), remaining: 100, currency: 'SEK' }],
  asOf: today(), payBy: addDays(today(), 10), settings: DEFAULT_SETTINGS,
})
const customer = { name: 'K AB', language: 'sv' }

test('rgbOf accepts only #rrggbb', () => {
  assert.equal(rgbOf('#ff0000'), '1.000 0.000 0.000')
  assert.equal(rgbOf('red'), null)
  assert.equal(rgbOf(''), null)
})

test('PNG with alpha is parsed into color plus soft mask', () => {
  const img = parseImage(demoLogoPng())
  assert.equal(img.kind, 'png')
  assert.deepEqual([img.width, img.height], [240, 80])
  assert.ok(img.alpha)
})

test('JPEG header is read without decoding', () => {
  // SOI, SOF0 (8 bit, 30x20, 3 components), EOI: enough for the header parser
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x14, 0x00, 0x1e, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9])
  const img = parseImage(jpg)
  assert.deepEqual([img.kind, img.width, img.height], ['jpeg', 30, 20])
})

test('bad logos are refused', () => {
  assert.throws(() => parseImage(Buffer.from('GIF89a')), /PNG or JPEG/)
  assert.throws(() => parseImage(Buffer.alloc(400_001, 1)), /400 KB/)
  assert.throws(() => decodeDataUrl('data:text/html;base64,AAAA'), /PNG or JPEG/)
})

test('PDF with logo and accent embeds the image, its mask and the color', () => {
  const logo = parseImage(demoLogoPng())
  const pdf = renderPdf({ number: 'SF-0001', logo, statement: statement(), customer, company: { name: 'Demo AB', accent: '#1f6f5c' }, issueDate: today() }).toString('latin1')
  assert.match(pdf, /\/Subtype \/Image/)
  assert.match(pdf, /\/SMask \d+ 0 R/)
  assert.match(pdf, /\/Im1 \d+ 0 R/)
  assert.match(pdf, /0\.122 0\.435 0\.361 rg/)
  assert.ok(pdf.startsWith('%PDF-1.4'))
})

test('PDF without logo or accent is unchanged in structure', () => {
  const pdf = renderPdf({ number: 'SF-0001', statement: statement(), customer, company: { name: 'Demo AB' }, issueDate: today() }).toString('latin1')
  assert.doesNotMatch(pdf, /\/Subtype \/Image/)
  assert.doesNotMatch(pdf, / rg\n/)
})

test('PNG without alpha has no soft mask', () => {
  // 1x1 RGB PNG built by hand
  const raw = Buffer.from([0, 10, 20, 30])
  const chunk = (type, data) => { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); return Buffer.concat([l, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  assert.equal(parseImage(png).alpha, null)
})
