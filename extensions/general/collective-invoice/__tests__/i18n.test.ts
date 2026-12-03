import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..', '..', '..', '..')
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

const sv = JSON.parse(read('messages/sv.json')).collective_invoice as Record<string, string>
const en = JSON.parse(read('messages/en.json')).collective_invoice as Record<string, string>
const workspace = read('components/extensions/general/CollectiveInvoiceWorkspace.tsx')

function usedKeys(source: string): Set<string> {
  const keys = new Set<string>()
  for (const m of source.matchAll(/\bt\('([a-z_]+)'/g)) keys.add(m[1])
  // t(`status_${r.status}`) is dynamic: the three statuses are checked explicitly.
  for (const status of ['sending', 'sent', 'failed']) keys.add(`status_${status}`)
  return keys
}

describe('collective_invoice messages', () => {
  it('has the same keys in Swedish and English', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(sv).sort())
  })

  it('defines every key the workspace uses, in both languages', () => {
    for (const key of usedKeys(workspace)) {
      expect(sv[key], `sv.${key}`).toBeTruthy()
      expect(en[key], `en.${key}`).toBeTruthy()
    }
  })

  it('has no unused keys', () => {
    const used = usedKeys(workspace)
    for (const key of Object.keys(sv)) expect(used.has(key), `unused key ${key}`).toBe(true)
  })
})

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

describe('house style', () => {
  it('uses no em or en dashes in the extension, workspace, migration or messages block', () => {
    const files = [
      ...walk(join(ROOT, 'extensions/general/collective-invoice')).filter((f) => !f.endsWith('i18n.test.ts')),
      join(ROOT, 'components/extensions/general/CollectiveInvoiceWorkspace.tsx'),
      join(ROOT, 'supabase/migrations/20260827090000_collective_invoices.sql'),
    ]
    const dash = /[–—]/
    for (const f of files) {
      expect(dash.test(readFileSync(f, 'utf8')), `dash in ${f}`).toBe(false)
    }
    expect(dash.test(JSON.stringify(sv))).toBe(false)
    expect(dash.test(JSON.stringify(en))).toBe(false)
  })

  it('never uses toFixed for money', () => {
    const files = walk(join(ROOT, 'extensions/general/collective-invoice')).filter(
      (f) => !f.includes('__tests__') && /\.tsx?$/.test(f),
    )
    for (const f of files) expect(readFileSync(f, 'utf8').includes('.toFixed('), f).toBe(false)
  })
})
