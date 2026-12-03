import { beforeEach, describe, expect, it, vi } from 'vitest'

const createJournalEntry = vi.fn()
const findFiscalPeriod = vi.fn()

vi.mock('@/lib/bookkeeping/engine', () => ({
  createJournalEntry: (...args: unknown[]) => createJournalEntry(...args),
  findFiscalPeriod: (...args: unknown[]) => findFiscalPeriod(...args),
}))

import { createCollectiveFeeEntry } from '../lib/fee-entry'

const supabase = {} as never
const base = {
  collectiveInvoiceId: 'ci-1',
  number: 'SF-0007',
  companyId: 'co-1',
  userId: 'u-1',
  feeAmount: 60,
  asOfDate: '2026-12-03',
}

describe('createCollectiveFeeEntry', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findFiscalPeriod.mockResolvedValue('fp-1')
    createJournalEntry.mockResolvedValue({ id: 'je-1' })
  })

  it('books 1510 debit / 3990 credit through the engine and links the document', async () => {
    const id = await createCollectiveFeeEntry(supabase, base)
    expect(id).toBe('je-1')
    const [, companyId, userId, input] = createJournalEntry.mock.calls[0]
    expect(companyId).toBe('co-1')
    expect(userId).toBe('u-1')
    expect(input.source_type).toBe('reminder_fee')
    expect(input.source_id).toBe('ci-1')
    expect(input.fiscal_period_id).toBe('fp-1')
    expect(input.description).toContain('SF-0007')
    expect(input.lines).toEqual([
      expect.objectContaining({ account_number: '1510', debit_amount: 60, credit_amount: 0 }),
      expect.objectContaining({ account_number: '3990', debit_amount: 0, credit_amount: 60 }),
    ])
  })

  it('balances and rounds to ore', async () => {
    await createCollectiveFeeEntry(supabase, { ...base, feeAmount: 120.004 })
    const { lines } = createJournalEntry.mock.calls[0][3]
    expect(lines[0].debit_amount).toBe(120)
    expect(lines[0].debit_amount).toBe(lines[1].credit_amount)
  })

  it('uses account numbers as strings', async () => {
    await createCollectiveFeeEntry(supabase, base)
    const { lines } = createJournalEntry.mock.calls[0][3]
    for (const l of lines) expect(typeof l.account_number).toBe('string')
  })

  it('books nothing for a zero or negative fee', async () => {
    expect(await createCollectiveFeeEntry(supabase, { ...base, feeAmount: 0 })).toBeNull()
    expect(await createCollectiveFeeEntry(supabase, { ...base, feeAmount: -5 })).toBeNull()
    expect(createJournalEntry).not.toHaveBeenCalled()
  })

  it('returns null when no open fiscal period covers the date', async () => {
    findFiscalPeriod.mockResolvedValue(null)
    expect(await createCollectiveFeeEntry(supabase, base)).toBeNull()
    expect(createJournalEntry).not.toHaveBeenCalled()
  })

  it('lets engine failures (locked period, missing account) propagate', async () => {
    createJournalEntry.mockRejectedValue(new Error('Perioden är låst'))
    await expect(createCollectiveFeeEntry(supabase, base)).rejects.toThrow('låst')
  })
})
