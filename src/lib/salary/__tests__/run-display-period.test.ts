import { describe, it, expect } from 'vitest'
import { runDisplayLabel, runCoversLabel, nextMonthOf } from '../run-display-period'

describe('run display period', () => {
  it('names a run earned in September and paid in October after October', () => {
    const run = { period_year: 2026, period_month: 9, payment_date: '2026-10-23' }
    expect(runDisplayLabel(run)).toBe('2026-10')
    expect(runCoversLabel(run)).toBe('2026-09')
  })

  it('keeps the period when paid inside its own month or without a date', () => {
    expect(runDisplayLabel({ period_year: 2026, period_month: 9, payment_date: '2026-09-25' })).toBe('2026-09')
    expect(runCoversLabel({ period_year: 2026, period_month: 9, payment_date: '2026-09-25' })).toBeNull()
    expect(runDisplayLabel({ period_year: 2026, period_month: 9 })).toBe('2026-09')
    expect(runDisplayLabel({ period_year: 2026, period_month: 9, payment_date: 'not a date' })).toBe('2026-09')
  })

  it('does not relabel a run paid in advance', () => {
    expect(runDisplayLabel({ period_year: 2026, period_month: 10, payment_date: '2026-09-28' })).toBe('2026-10')
  })

  it('crosses the year boundary and accepts string months', () => {
    expect(runDisplayLabel({ period_year: '2026', period_month: '12', payment_date: '2027-01-25' })).toBe('2027-01')
    expect(nextMonthOf({ year: 2026, month: 12 })).toEqual({ year: 2027, month: 1 })
    expect(nextMonthOf({ year: 2026, month: 9 })).toEqual({ year: 2026, month: 10 })
  })
})
