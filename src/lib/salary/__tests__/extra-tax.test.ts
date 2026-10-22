import { describe, it, expect } from 'vitest'
import { resolveExtraTaxOverride, isAutoExtraTaxReason, EXTRA_TAX_REASON_PREFIX } from '../extra-tax'

const base = { engineTax: 8260, extraTaxMonthly: 3857, currentOverride: null, currentReason: null, hasOtherOverrides: false }

describe('resolveExtraTaxOverride', () => {
  it('adds the extra tax on top of the engine tax', () => {
    const r = resolveExtraTaxOverride(base)
    expect(r.override).toBe(12117)
    expect(isAutoExtraTaxReason(r.reason)).toBe(true)
    expect(r.reason).toContain('3857')
  })

  it('follows a changed table tax on recalculation', () => {
    const first = resolveExtraTaxOverride(base)
    const again = resolveExtraTaxOverride({ ...base, engineTax: 8300, currentOverride: first.override, currentReason: first.reason })
    expect(again.override).toBe(12157)
  })

  it('never touches a manual override', () => {
    const r = resolveExtraTaxOverride({ ...base, currentOverride: 9000, currentReason: 'jämkning enligt beslut' })
    expect(r).toEqual({ override: 9000, reason: 'jämkning enligt beslut' })
  })

  it('clears its own override when the extra tax is removed', () => {
    const first = resolveExtraTaxOverride(base)
    const r = resolveExtraTaxOverride({ ...base, extraTaxMonthly: 0, currentOverride: first.override, currentReason: first.reason })
    expect(r).toEqual({ override: null, reason: null })
  })

  it('keeps a reason when avgifter overrides still need one', () => {
    const r = resolveExtraTaxOverride({ ...base, extraTaxMonthly: 0, currentOverride: 12117, currentReason: `${EXTRA_TAX_REASON_PREFIX}: 3857 kr`, hasOtherOverrides: true })
    expect(r.override).toBeNull()
    expect(r.reason).toBe('manuell justering')
  })

  it('does nothing without extra tax and without an override', () => {
    expect(resolveExtraTaxOverride({ ...base, extraTaxMonthly: 0 })).toEqual({ override: null, reason: null })
    expect(resolveExtraTaxOverride({ ...base, extraTaxMonthly: null })).toEqual({ override: null, reason: null })
  })
})
