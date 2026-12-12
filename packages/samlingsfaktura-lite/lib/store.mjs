import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, formatNumber } from './statement.mjs'

/** Local JSON store: settings, company details, the number counter and the document history. Never holds the API key. */
export function createStore(dir, companyId = null) {
  // One data file, number series and PDF folder per company: each company has its own series.
  if (companyId && !/^[A-Za-z0-9-]{1,64}$/.test(companyId)) throw new Error('Invalid company id')
  const pdfDir = companyId ? `pdfs-${companyId}` : 'pdfs'
  mkdirSync(join(dir, pdfDir), { recursive: true })
  const file = join(dir, companyId ? `data-${companyId}.json` : 'data.json')
  const read = () =>
    existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : { settings: {}, company: {}, nextSeq: 1, documents: [] }
  const write = (data) => writeFileSync(file, JSON.stringify(data, null, 2))

  return {
    state() {
      const d = read()
      return { settings: { ...DEFAULT_SETTINGS, ...d.settings }, company: d.company ?? {}, documents: d.documents }
    },
    saveSettings(settings) {
      const d = read()
      d.settings = { ...DEFAULT_SETTINGS, ...d.settings, ...settings }
      write(d)
      return d.settings
    },
    saveCompany(company) {
      const d = read()
      d.company = { ...d.company, ...company }
      write(d)
      return d.company
    },
    /** Allocate the next number, render and keep the PDF (render gets the number) and a history row. Node is single threaded, so this is sequential. */
    addDocument({ doc, render }) {
      const d = read()
      const seq = d.nextSeq
      const settings = { ...DEFAULT_SETTINGS, ...d.settings }
      const number = formatNumber(settings.prefix, seq)
      d.nextSeq = seq + 1
      const row = { ...doc, id: `d${seq}`, seq, number, createdAt: new Date().toISOString(), feeBooked: false }
      d.documents.unshift(row)
      writeFileSync(join(dir, pdfDir, `${number}.pdf`), render(number, seq))
      write(d)
      return row
    },
    getDocument(id) {
      return read().documents.find((x) => x.id === id) ?? null
    },
    updateDocument(id, patch) {
      const d = read()
      const row = d.documents.find((x) => x.id === id)
      if (!row) return null
      Object.assign(row, patch)
      write(d)
      return row
    },
    pdfPath: (number) => join(dir, pdfDir, `${number}.pdf`),
  }
}
