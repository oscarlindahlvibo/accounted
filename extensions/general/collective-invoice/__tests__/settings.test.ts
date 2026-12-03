import { describe, expect, it } from 'vitest'
import {
  BUSINESS_FEE_CEILING,
  CONSUMER_FEE_CAP,
  DEFAULT_SETTINGS,
  SettingsPatchSchema,
  feeForCustomer,
  normalizeSettings,
} from '../lib/settings'

describe('normalizeSettings', () => {
  it('returns defaults for null and fills missing keys', () => {
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS)
    expect(normalizeSettings({ payByDays: 20 }).payByDays).toBe(20)
    expect(normalizeSettings({ payByDays: 20 }).numberPrefix).toBe('SF-')
  })

  it('clamps out-of-range and non-finite values instead of trusting storage', () => {
    const s = normalizeSettings({ feeConsumer: 999, feeBusiness: 99999, payByDays: 0 })
    expect(s.feeConsumer).toBe(CONSUMER_FEE_CAP)
    expect(s.feeBusiness).toBe(BUSINESS_FEE_CEILING)
    expect(s.payByDays).toBe(1)
    expect(normalizeSettings({ feeBusiness: Number.NaN }).feeBusiness).toBe(DEFAULT_SETTINGS.feeBusiness)
  })

  it('falls back on an invalid prefix and fee mode', () => {
    const s = normalizeSettings({ numberPrefix: 'bad prefix!!', feeMode: 'weird' as never })
    expect(s.numberPrefix).toBe('SF-')
    expect(s.feeMode).toBe('per_document')
  })
})

describe('SettingsPatchSchema', () => {
  it('accepts a partial patch', () => {
    expect(SettingsPatchSchema.safeParse({ feeMode: 'per_invoice', feeBusiness: 150 }).success).toBe(true)
  })

  it('rejects a consumer fee above the statutory cap', () => {
    expect(SettingsPatchSchema.safeParse({ feeConsumer: 61 }).success).toBe(false)
  })

  it('rejects a business fee above the ceiling, bad prefix, unknown keys', () => {
    expect(SettingsPatchSchema.safeParse({ feeBusiness: BUSINESS_FEE_CEILING + 1 }).success).toBe(false)
    expect(SettingsPatchSchema.safeParse({ numberPrefix: 'way-too-long-prefix' }).success).toBe(false)
    expect(SettingsPatchSchema.safeParse({ numberPrefix: 'a b' }).success).toBe(false)
    expect(SettingsPatchSchema.safeParse({ nope: 1 }).success).toBe(false)
  })
})

describe('feeForCustomer', () => {
  const settings = { ...DEFAULT_SETTINGS, feeConsumer: 40, feeBusiness: 250 }
  it('uses consumer fee for individuals and business fee otherwise', () => {
    expect(feeForCustomer(settings, 'individual')).toBe(40)
    expect(feeForCustomer(settings, 'swedish_business')).toBe(250)
    expect(feeForCustomer(settings, 'eu_business')).toBe(250)
  })
  it('is zero when the mode is none', () => {
    expect(feeForCustomer({ ...settings, feeMode: 'none' }, 'swedish_business')).toBe(0)
  })
})
