import type { Extension } from '@/lib/extensions/types'
import { collectiveInvoiceApiRoutes } from './api-routes'
import { DEFAULT_SETTINGS } from './lib/settings'

/**
 * Collective Invoice (Samlingsfaktura)
 *
 * Bundles one customer's open invoices, overdue and not yet due, into a single
 * PDF with its own sequential number, e-mails it, and can book the
 * paminnelseavgift as a verifikat through the bookkeeping engine. The original
 * invoices are never changed.
 */
export const collectiveInvoiceExtension: Extension = {
  id: 'collective-invoice',
  name: 'Samlingsfaktura',
  version: '1.0.0',
  sector: 'general',
  apiRoutes: collectiveInvoiceApiRoutes,
  async onInstall(ctx) {
    const existing = await ctx.settings.get('settings')
    if (!existing) await ctx.settings.set('settings', DEFAULT_SETTINGS)
  },
}
