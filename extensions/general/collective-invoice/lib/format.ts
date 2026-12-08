import { formatCurrency } from '@/lib/utils'

/** Money on a payment document: always two decimals, so 8 400,50 never prints as 8 400,5. */
export function money(amount: number, currency?: string | null): string {
  return formatCurrency(amount, currency, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
