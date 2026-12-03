import { z } from 'zod'
import { roundOre } from '@/lib/money'
import type { CollectiveInvoiceSettings } from '../types'

/**
 * Lag (1981:739) om ersattning for inkassokostnader m.m.: the statutory
 * paminnelseavgift is capped at 60 kr. Core clamps the same way in
 * lib/invoices/reminder-processor.ts. A consumer (privatperson) can never be
 * charged more than this through this extension.
 */
export const CONSUMER_FEE_CAP = 60

/**
 * Sanity ceiling for the business fee. This is NOT a statutory figure: a fee
 * towards a business has to be agreed or reasonable, which the user is
 * responsible for. The ceiling only stops fat-finger values.
 */
export const BUSINESS_FEE_CEILING = 1000

export const DEFAULT_SETTINGS: CollectiveInvoiceSettings = {
  numberPrefix: 'SF-',
  feeMode: 'per_document',
  feeConsumer: CONSUMER_FEE_CAP,
  feeBusiness: CONSUMER_FEE_CAP,
  payByDays: 10,
  includeNotDue: true,
  includeInterest: true,
  message: '',
}

// Letters (incl. a-z with Swedish letters), digits and - _ . / only, max 12 chars.
const PREFIX_PATTERN = /^[A-Za-z0-9ÅÄÖåäö\-_./]{0,12}$/

export const SettingsSchema = z.object({
  numberPrefix: z.string().trim().regex(PREFIX_PATTERN),
  feeMode: z.enum(['none', 'per_document', 'per_invoice']),
  feeConsumer: z.number().min(0).max(CONSUMER_FEE_CAP),
  feeBusiness: z.number().min(0).max(BUSINESS_FEE_CEILING),
  payByDays: z.number().int().min(1).max(120),
  includeNotDue: z.boolean(),
  includeInterest: z.boolean(),
  message: z.string().max(1000),
})

export const SettingsPatchSchema = SettingsSchema.partial().strict()

/** Merge stored (possibly partial or stale) settings over the defaults, clamping bad values. */
export function normalizeSettings(stored: Partial<CollectiveInvoiceSettings> | null | undefined): CollectiveInvoiceSettings {
  const merged = { ...DEFAULT_SETTINGS, ...(stored ?? {}) }
  return {
    numberPrefix: PREFIX_PATTERN.test(String(merged.numberPrefix).trim())
      ? String(merged.numberPrefix).trim()
      : DEFAULT_SETTINGS.numberPrefix,
    feeMode: ['none', 'per_document', 'per_invoice'].includes(merged.feeMode)
      ? merged.feeMode
      : DEFAULT_SETTINGS.feeMode,
    feeConsumer: clamp(Number(merged.feeConsumer), 0, CONSUMER_FEE_CAP, DEFAULT_SETTINGS.feeConsumer),
    feeBusiness: clamp(Number(merged.feeBusiness), 0, BUSINESS_FEE_CEILING, DEFAULT_SETTINGS.feeBusiness),
    payByDays: Math.round(clamp(Number(merged.payByDays), 1, 120, DEFAULT_SETTINGS.payByDays)),
    includeNotDue: Boolean(merged.includeNotDue),
    includeInterest: Boolean(merged.includeInterest),
    message: String(merged.message ?? '').slice(0, 1000),
  }
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return roundOre(Math.min(max, Math.max(min, value)))
}

/** Customer types that count as a consumer for the fee cap. */
export function isConsumer(customerType: string | null | undefined): boolean {
  return customerType === 'individual'
}

/** The fee per charged unit for this customer, honouring the consumer cap. */
export function feeForCustomer(settings: CollectiveInvoiceSettings, customerType: string | null | undefined): number {
  if (settings.feeMode === 'none') return 0
  return isConsumer(customerType)
    ? Math.min(CONSUMER_FEE_CAP, settings.feeConsumer)
    : settings.feeBusiness
}
