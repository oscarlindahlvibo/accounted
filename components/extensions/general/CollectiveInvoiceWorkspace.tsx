'use client'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { ExternalLink, Loader2 } from 'lucide-react'
import type { WorkspaceComponentProps } from '@/lib/extensions/workspace-registry'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Checkbox } from '@/components/ui/checkbox'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { AttnLine } from '@/components/ui/attn-line'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/ui/empty-state'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { TD_CLASS, TH_CLASS } from '@/components/ui/dry-table'
import { SettingsGroup, SettingsRow, SettingsSeg } from '@/components/settings/SettingsRows'
import { useToast } from '@/components/ui/use-toast'
import { cn, formatCurrency, formatDate } from '@/lib/utils'

const BASE = '/api/extensions/ext/collective-invoice'

/** Amounts on a payment document always carry two decimals (8 400,50, never 8 400,5). */
const money = (amount: number, currency?: string | null) =>
  formatCurrency(amount, currency, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

type Kind = 'invoice' | 'reminder'
type Tab = 'overview' | 'history' | 'settings'
type FeeMode = 'none' | 'per_document' | 'per_invoice'

interface Settings {
  numberPrefix: string
  feeMode: FeeMode
  feeConsumer: number
  feeBusiness: number
  payByDays: number
  includeNotDue: boolean
  includeInterest: boolean
  message: string
}

interface OverviewRow {
  customer_id: string
  currency: string
  name: string
  email: string | null
  open_count: number
  overdue_count: number
  invoices_total: number
  overdue_total: number
  max_days_overdue: number
  excluded_from_reminders: boolean
  fee_exempt: boolean
}

interface StatementLine {
  invoice_id: string
  invoice_number: string
  due_date: string
  remaining: number
  days_overdue: number
  interest: number
}

interface Preview {
  statement: {
    kind: Kind
    currency: string
    lines: StatementLine[]
    totals: {
      invoices_total: number
      overdue_total: number
      not_due_total: number
      interest_total: number
      fee_total: number
      overdue_count: number
      pay_amount: number
    }
    fee_mode: FeeMode
    fee_unit: number
    fingerprint: string
  }
  customer: { id: string; name: string; email: string | null }
  pay_by: string
  override: { excludeFromReminders: boolean; feeExempt: boolean }
  blocker: string | null
  blocker_message: string | null
}

interface HistoryRow {
  id: string
  number: string
  kind: Kind
  status: 'sending' | 'sent' | 'failed'
  customer_name: string | null
  pay_by: string
  total_due: number
  currency: string
  fee_amount: number
  fee_journal_entry_id: string | null
  sent_at: string | null
  created_at: string
}

class ApiError extends Error {
  constructor(message: string, public code?: string) {
    super(message)
  }
}

async function api<T>(path: string, locale: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, init)
  const body = await res.json().catch(() => null)
  if (!res.ok) {
    const e = body?.error
    const text = typeof e === 'string' ? e : locale === 'en' ? (e?.message_en ?? e?.message) : e?.message
    throw new ApiError(text ?? res.statusText, e?.code)
  }
  return body.data as T
}

export default function CollectiveInvoiceWorkspace(_props: WorkspaceComponentProps) {
  const t = useTranslations('collective_invoice')
  const [tab, setTab] = useState<Tab>('overview')

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h2 className="font-display text-xl tracking-tight">{t('title')}</h2>
        <SegmentedControl<Tab>
          aria-label={t('title')}
          value={tab}
          onChange={setTab}
          options={[
            { value: 'overview', label: t('tab_overview') },
            { value: 'history', label: t('tab_history') },
            { value: 'settings', label: t('tab_settings') },
          ]}
        />
      </div>
      {tab === 'overview' && <OverviewTab />}
      {tab === 'history' && <HistoryTab />}
      {tab === 'settings' && <SettingsTab />}
    </div>
  )
}

function OverviewTab() {
  const t = useTranslations('collective_invoice')
  const locale = useLocale()
  const { toast } = useToast()
  const [kind, setKind] = useState<Kind>('reminder')
  const [rows, setRows] = useState<OverviewRow[] | null>(null)
  const [selected, setSelected] = useState<OverviewRow | null>(null)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [bulkOpen, setBulkOpen] = useState(false)

  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    api<OverviewRow[]>('/overview', locale)
      .then((data) => !cancelled && setRows(data))
      .catch((err) => {
        if (cancelled) return
        setRows([])
        toast({ title: t('load_failed'), description: (err as Error).message, variant: 'destructive' })
      })
    return () => {
      cancelled = true
    }
  }, [locale, reloadKey, t, toast])

  const visible = useMemo(
    () => (rows ?? []).filter((r) => (kind === 'reminder' ? r.overdue_count > 0 : r.open_count > 0)),
    [rows, kind],
  )

  const rowKey = (r: OverviewRow) => `${r.customer_id}|${r.currency}`
  const checkedRows = visible.filter((r) => checked.has(rowKey(r)))
  const allChecked = visible.length > 0 && checkedRows.length === visible.length
  const toggle = (r: OverviewRow) =>
    setChecked((prev) => {
      const next = new Set(prev)
      if (next.has(rowKey(r))) next.delete(rowKey(r))
      else next.add(rowKey(r))
      return next
    })

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <SegmentedControl<Kind>
          aria-label={t('kind_label')}
          value={kind}
          onChange={(k) => {
            setKind(k)
            setChecked(new Set())
          }}
          options={[
            { value: 'reminder', label: t('kind_reminder') },
            { value: 'invoice', label: t('kind_invoice') },
          ]}
        />
        {checkedRows.length > 0 && (
          <Button size="sm" onClick={() => setBulkOpen(true)}>
            {t('bulk_send_selected', { count: checkedRows.length })}
          </Button>
        )}
      </div>
      {rows === null ? (
        <Skeleton className="h-40 w-full" />
      ) : visible.length === 0 ? (
        <EmptyState title={t('empty_title')} description={t('empty_description')} />
      ) : (
        <table className="w-full border-collapse text-[13px]">
          <thead>
            <tr>
              <th className={TH_CLASS}>
                <Checkbox
                  aria-label={t('bulk_select_all')}
                  checked={allChecked}
                  onCheckedChange={(v) => setChecked(v === true ? new Set(visible.map(rowKey)) : new Set())}
                />
              </th>
              <th className={TH_CLASS}>{t('col_customer')}</th>
              <th className={cn(TH_CLASS, 'text-right')}>{t('col_open')}</th>
              <th className={cn(TH_CLASS, 'text-right')}>{t('col_overdue')}</th>
              <th className={cn(TH_CLASS, 'text-right')}>{t('col_days')}</th>
              <th className={cn(TH_CLASS, 'text-right')}>{t('col_total')}</th>
              <th className={TH_CLASS} />
            </tr>
          </thead>
          <tbody className="stagger-enter">
            {visible.map((r) => (
              <tr key={rowKey(r)} className="hover:bg-secondary/35 [&>td]:align-middle">
                <td className={TD_CLASS}>
                  <Checkbox
                    aria-label={t('bulk_select_row', { name: r.name })}
                    checked={checked.has(rowKey(r))}
                    disabled={kind === 'reminder' && r.excluded_from_reminders}
                    onCheckedChange={() => toggle(r)}
                  />
                </td>
                <td className={TD_CLASS}>
                  {r.name}
                  {r.currency !== 'SEK' && <span className="ml-2 text-xs text-muted-foreground">{r.currency}</span>}
                  {kind === 'reminder' && r.excluded_from_reminders && (
                    <Badge variant="outline" className="ml-2">{t('excluded_chip')}</Badge>
                  )}
                  {!r.email && <span className="ml-2 text-xs text-muted-foreground">{t('no_email')}</span>}
                </td>
                <td className={cn(TD_CLASS, 'text-right tabular-nums')}>{r.open_count}</td>
                <td className={cn(TD_CLASS, 'text-right tabular-nums')}>
                  {r.overdue_count > 0 ? `${r.overdue_count} (${money(r.overdue_total, r.currency)})` : ''}
                </td>
                <td className={cn(TD_CLASS, 'text-right tabular-nums')}>
                  {r.max_days_overdue > 0 ? r.max_days_overdue : ''}
                </td>
                <td className={cn(TD_CLASS, 'text-right tabular-nums')}>{money(r.invoices_total, r.currency)}</td>
                <td className={cn(TD_CLASS, 'text-right')}>
                  <Button size="sm" variant="outline" onClick={() => setSelected(r)}>
                    {t('review')}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {bulkOpen && (
        <BulkDialog
          rows={checkedRows}
          kind={kind}
          onClose={() => setBulkOpen(false)}
          onDone={() => {
            setBulkOpen(false)
            setChecked(new Set())
            setReloadKey((k) => k + 1)
          }}
        />
      )}
      {selected && (
        <ReviewDialog
          row={selected}
          kind={kind}
          onClose={() => {
            setSelected(null)
            setReloadKey((k) => k + 1) // the review dialog may have changed this customer's exceptions
          }}
          onSent={() => {
            setSelected(null)
            setReloadKey((k) => k + 1)
          }}
        />
      )}
    </div>
  )
}

interface BulkPreviewItem {
  customer_id: string
  currency: string
  kind: Kind
  customer_name: string | null
  line_count: number
  pay_amount: number
  fee_total: number
  fingerprint: string
  pay_by: string
  blocker: string | null
  blocker_message: string | null
}

type BulkResult =
  | { customer_id: string; currency: string; ok: true; number: string; warnings: string[] }
  | { customer_id: string; currency: string; ok: false; code: string; message?: string }

function BulkDialog({
  rows,
  kind,
  onClose,
  onDone,
}: {
  rows: OverviewRow[]
  kind: Kind
  onClose: () => void
  onDone: () => void
}) {
  const t = useTranslations('collective_invoice')
  const locale = useLocale()
  const { toast } = useToast()
  const [items, setItems] = useState<BulkPreviewItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [sending, setSending] = useState(false)
  const [results, setResults] = useState<BulkResult[] | null>(null)
  const [payBy, setPayBy] = useState<string | undefined>(undefined)

  useEffect(() => {
    let cancelled = false
    api<BulkPreviewItem[]>('/bulk-preview', locale, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: rows.map((r) => ({ customer_id: r.customer_id, currency: r.currency, kind })),
        ...(payBy ? { pay_by: payBy } : {}),
      }),
    })
      .then((data) => !cancelled && setItems(data))
      .catch((err) => !cancelled && setError((err as Error).message))
    return () => {
      cancelled = true
    }
  }, [rows, kind, locale, payBy])

  const sendable = (items ?? []).filter((i) => !i.blocker)
  const nameOf = (id: string, currency: string) =>
    items?.find((i) => i.customer_id === id && i.currency === currency)?.customer_name ?? id

  async function send() {
    setSending(true)
    try {
      const data = await api<BulkResult[]>('/bulk-send', locale, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: sendable.map((i) => ({
            customer_id: i.customer_id,
            currency: i.currency,
            kind: i.kind,
            fingerprint: i.fingerprint,
            expected_pay_amount: i.pay_amount,
          })),
          ...(payBy ? { pay_by: payBy } : {}),
        }),
      })
      setResults(data)
    } catch (err) {
      toast({ title: t('send_failed'), description: (err as Error).message, variant: 'destructive' })
    } finally {
      setSending(false)
    }
  }

  const okCount = (results ?? []).filter((r) => r.ok).length

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && (results ? onDone() : onClose())}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{results ? t('bulk_done_title') : t('bulk_title', { count: rows.length })}</DialogTitle>
            <DialogDescription>{kind === 'reminder' ? t('kind_reminder') : t('kind_invoice')}</DialogDescription>
          </DialogHeader>

          {error && <AttnLine>{error}</AttnLine>}
          {!items && !error && <Skeleton className="h-40 w-full" />}

          {items && !results && (
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  <th className={TH_CLASS}>{t('col_customer')}</th>
                  <th className={cn(TH_CLASS, 'text-right')}>{t('bulk_col_amount')}</th>
                  <th className={TH_CLASS} />
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={`${i.customer_id}|${i.currency}`}>
                    <td className={TD_CLASS}>
                      {i.customer_name ?? i.customer_id}
                      {i.currency !== 'SEK' && <span className="ml-2 text-xs text-muted-foreground">{i.currency}</span>}
                    </td>
                    <td className={cn(TD_CLASS, 'text-right tabular-nums')}>
                      {i.blocker ? '' : money(i.pay_amount, i.currency)}
                    </td>
                    <td className={cn(TD_CLASS, 'text-xs text-muted-foreground')}>
                      {i.blocker ? (i.blocker_message ?? i.blocker) : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {items && !results && (
            <label className="flex items-center gap-3 text-[13px]">
              <span className="text-muted-foreground">{t('pay_by')}</span>
              <Input
                type="date"
                className="h-8 w-44"
                value={payBy ?? items.find((i) => i.pay_by)?.pay_by ?? ''}
                onChange={(e) => e.target.value && setPayBy(e.target.value)}
              />
            </label>
          )}

          {results && (
            <div className="space-y-2 text-[13px]">
              <p>{t('bulk_result_summary', { ok: okCount, total: results.length })}</p>
              <ul className="space-y-1">
                {results.map((r) => (
                  <li key={`${r.customer_id}|${r.currency}`} className="flex justify-between gap-4">
                    <span>{nameOf(r.customer_id, r.currency)}</span>
                    <span className="text-muted-foreground">
                      {r.ok ? (r.warnings.length > 0 ? `${r.number} (${t('sent_with_warnings')})` : r.number) : (r.message ?? r.code)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <DialogFooter>
            {results ? (
              <Button onClick={onDone}>{t('bulk_close')}</Button>
            ) : (
              <>
                <Button variant="outline" onClick={onClose}>
                  {t('cancel')}
                </Button>
                <Button disabled={sendable.length === 0 || sending} onClick={() => setConfirm(true)}>
                  {sending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {t('bulk_send', { count: sendable.length })}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t('bulk_confirm_title', { count: sendable.length })}
        description={t('bulk_confirm_description', { count: sendable.length })}
        confirmLabel={t('bulk_send', { count: sendable.length })}
        onConfirm={send}
      />
    </>
  )
}

function ReviewDialog({
  row,
  kind,
  onClose,
  onSent,
}: {
  row: OverviewRow
  kind: Kind
  onClose: () => void
  onSent: () => void
}) {
  const t = useTranslations('collective_invoice')
  const locale = useLocale()
  const { toast } = useToast()
  const [payBy, setPayBy] = useState<string | undefined>(undefined)
  const [result, setResult] = useState<{ key: string; preview?: Preview; error?: string } | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [version, setVersion] = useState(0)

  // One key per (customer, kind, pay-by): a result for another key counts as "loading".
  const key = `${row.customer_id}|${row.currency}|${kind}|${payBy ?? ''}|${version}`
  const current = result?.key === key ? result : null
  const preview = current?.preview ?? null
  const error = current?.error ?? null

  useEffect(() => {
    let cancelled = false
    const qs = new URLSearchParams({ customer_id: row.customer_id, kind, currency: row.currency })
    if (payBy) qs.set('pay_by', payBy)
    api<Preview>(`/preview?${qs.toString()}`, locale)
      .then((data) => {
        if (cancelled) return
        setResult({ key, preview: data })
        setPayBy((c) => c ?? data.pay_by)
      })
      .catch((err) => !cancelled && setResult({ key, error: (err as Error).message }))
    return () => {
      cancelled = true
    }
  }, [row.customer_id, row.currency, kind, payBy, locale, key])

  const pdfHref = `${BASE}/preview-pdf?${new URLSearchParams({
    customer_id: row.customer_id,
    currency: row.currency,
    kind,
    ...(payBy ? { pay_by: payBy } : {}),
  }).toString()}`

  async function saveOverride(patch: { excludeFromReminders?: boolean; feeExempt?: boolean }) {
    try {
      await api('/customer-override', locale, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer_id: row.customer_id, ...patch }),
      })
      setVersion((v) => v + 1)
    } catch (err) {
      toast({ title: t('save_failed'), description: (err as Error).message, variant: 'destructive' })
    }
  }

  async function send() {
    if (!preview) return
    try {
      const result = await api<{ number: string; warnings: string[] }>('/send', locale, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_id: row.customer_id,
          currency: row.currency,
          kind,
          pay_by: preview.pay_by,
          fingerprint: preview.statement.fingerprint,
          expected_pay_amount: preview.statement.totals.pay_amount,
        }),
      })
      toast({
        title: t('sent_title', { number: result.number }),
        description: result.warnings.length > 0 ? t('sent_with_warnings') : undefined,
      })
      onSent()
    } catch (err) {
      toast({ title: t('send_failed'), description: (err as Error).message, variant: 'destructive' })
      throw err
    }
  }

  const totals = preview?.statement.totals
  const feeText =
    preview && totals && totals.fee_total > 0
      ? t('confirm_fee', { amount: money(totals.fee_total, 'SEK') })
      : t('confirm_no_fee')

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>{row.name}</DialogTitle>
            <DialogDescription>{kind === 'reminder' ? t('kind_reminder') : t('kind_invoice')}</DialogDescription>
          </DialogHeader>

          {error && <AttnLine>{error}</AttnLine>}
          {!preview && !error && <Skeleton className="h-48 w-full" />}

          {preview && totals && (
            <div className="space-y-4">
              {preview.blocker_message && <AttnLine>{preview.blocker_message}</AttnLine>}
              {preview.statement.currency !== 'SEK' && totals.fee_total > 0 && (
                <AttnLine>{t('fee_in_sek', { amount: money(totals.fee_total, 'SEK') })}</AttnLine>
              )}
              <table className="w-full border-collapse text-[13px]">
                <thead>
                  <tr>
                    <th className={TH_CLASS}>{t('line_invoice')}</th>
                    <th className={TH_CLASS}>{t('line_due')}</th>
                    <th className={cn(TH_CLASS, 'text-right')}>{t('line_days')}</th>
                    <th className={cn(TH_CLASS, 'text-right')}>{t('line_interest')}</th>
                    <th className={cn(TH_CLASS, 'text-right')}>{t('line_remaining')}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.statement.lines.map((l) => (
                    <tr key={l.invoice_id}>
                      <td className={TD_CLASS}>{l.invoice_number}</td>
                      <td className={cn(TD_CLASS, 'tabular-nums')}>{formatDate(l.due_date)}</td>
                      <td className={cn(TD_CLASS, 'text-right tabular-nums')}>{l.days_overdue || ''}</td>
                      <td className={cn(TD_CLASS, 'text-right tabular-nums')}>
                        {l.interest > 0 ? money(l.interest, preview.statement.currency) : ''}
                      </td>
                      <td className={cn(TD_CLASS, 'text-right tabular-nums')}>{money(l.remaining, preview.statement.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <dl className="ml-auto w-72 space-y-1 text-[13px] tabular-nums">
                {kind === 'reminder' && (
                  <>
                    <Line label={t('sum_overdue')} value={totals.overdue_total} currency={preview.statement.currency} />
                    {totals.interest_total > 0 && <Line label={t('sum_interest')} value={totals.interest_total} currency={preview.statement.currency} />}
                    {totals.fee_total > 0 && <Line label={t('sum_fee')} value={totals.fee_total} currency="SEK" />}
                    {totals.not_due_total > 0 && <Line label={t('sum_not_due')} value={totals.not_due_total} currency={preview.statement.currency} muted />}
                  </>
                )}
                <Line label={kind === 'reminder' ? t('sum_pay_now') : t('sum_pay_all')} value={totals.pay_amount} currency={preview.statement.currency} strong />
              </dl>

              {kind === 'reminder' && (
                <div className="space-y-2 text-[13px]">
                  <label className="flex items-center justify-between gap-4">
                    <span>{t('override_exclude')}</span>
                    <Switch
                      checked={preview.override.excludeFromReminders}
                      onCheckedChange={(v) => void saveOverride({ excludeFromReminders: v })}
                    />
                  </label>
                  <label className="flex items-center justify-between gap-4">
                    <span>{t('override_fee_exempt')}</span>
                    <Switch
                      checked={preview.override.feeExempt}
                      onCheckedChange={(v) => void saveOverride({ feeExempt: v })}
                    />
                  </label>
                </div>
              )}

              <label className="flex items-center gap-3 text-[13px]">
                <span className="text-muted-foreground">{t('pay_by')}</span>
                <Input
                  type="date"
                  className="h-8 w-44"
                  value={payBy ?? preview.pay_by}
                  onChange={(e) => e.target.value && setPayBy(e.target.value)}
                />
              </label>
            </div>
          )}

          <DialogFooter className="gap-2">
            <Button variant="outline" asChild>
              <a href={pdfHref} target="_blank" rel="noreferrer">
                <ExternalLink className="mr-2 h-4 w-4" />
                {t('preview_pdf')}
              </a>
            </Button>
            <Button onClick={() => setConfirm(true)} disabled={!preview || !!preview.blocker}>
              {t('send')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {preview && totals && (
        <ConfirmDialog
          open={confirm}
          onOpenChange={setConfirm}
          title={t('confirm_title')}
          description={t('confirm_description', {
            email: preview.customer.email ?? '',
            amount: money(totals.pay_amount, preview.statement.currency),
            date: formatDate(preview.pay_by),
            fee: feeText,
          })}
          confirmLabel={t('send')}
          onConfirm={send}
        />
      )}
    </>
  )
}

function Line({ label, value, currency, muted, strong }: { label: string; value: number; currency: string; muted?: boolean; strong?: boolean }) {
  return (
    <div className={cn('flex justify-between gap-4', muted && 'text-muted-foreground', strong && 'border-t border-border pt-2 text-sm')}>
      <dt>{label}</dt>
      <dd>{money(value, currency)}</dd>
    </div>
  )
}

function HistoryTab() {
  const t = useTranslations('collective_invoice')
  const locale = useLocale()
  const { toast } = useToast()
  const [rows, setRows] = useState<HistoryRow[] | null>(null)

  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    api<HistoryRow[]>('/history', locale)
      .then((data) => !cancelled && setRows(data))
      .catch((err) => {
        if (cancelled) return
        setRows([])
        toast({ title: t('load_failed'), description: (err as Error).message, variant: 'destructive' })
      })
    return () => {
      cancelled = true
    }
  }, [locale, reloadKey, t, toast])

  async function bookFee(id: string) {
    try {
      await api(`/${id}/book-fee`, locale, { method: 'POST' })
      toast({ title: t('fee_booked') })
      setReloadKey((k) => k + 1)
    } catch (err) {
      toast({ title: t('fee_book_failed'), description: (err as Error).message, variant: 'destructive' })
    }
  }

  if (rows === null) return <Skeleton className="h-40 w-full" />
  if (rows.length === 0) return <EmptyState title={t('history_empty')} description={t('history_empty_description')} />

  return (
    <table className="w-full border-collapse text-[13px]">
      <thead>
        <tr>
          <th className={TH_CLASS}>{t('col_number')}</th>
          <th className={TH_CLASS}>{t('col_customer')}</th>
          <th className={TH_CLASS}>{t('col_kind')}</th>
          <th className={TH_CLASS}>{t('col_sent')}</th>
          <th className={cn(TH_CLASS, 'text-right')}>{t('col_amount')}</th>
          <th className={TH_CLASS} />
        </tr>
      </thead>
      <tbody className="stagger-enter">
        {rows.map((r) => (
          <tr key={r.id} className="hover:bg-secondary/35 [&>td]:align-middle">
            <td className={cn(TD_CLASS, 'tabular-nums')}>{r.number}</td>
            <td className={TD_CLASS}>{r.customer_name}</td>
            <td className={cn(TD_CLASS, 'text-muted-foreground')}>
              {r.kind === 'reminder' ? t('kind_reminder') : t('kind_invoice')}
            </td>
            <td className={cn(TD_CLASS, 'tabular-nums')}>
              {r.status === 'sent' && r.sent_at ? (
                formatDate(r.sent_at.slice(0, 10))
              ) : (
                <Badge variant={r.status === 'failed' ? 'destructive' : 'secondary'}>{t(`status_${r.status}`)}</Badge>
              )}
            </td>
            <td className={cn(TD_CLASS, 'text-right tabular-nums')}>{money(r.total_due, r.currency)}</td>
            <td className={cn(TD_CLASS, 'space-x-2 text-right')}>
              {r.status === 'sent' && r.fee_amount > 0 && !r.fee_journal_entry_id && (
                <Button size="sm" variant="outline" onClick={() => void bookFee(r.id)}>
                  {t('book_fee')}
                </Button>
              )}
              <Button size="sm" variant="ghost" asChild>
                <a href={`${BASE}/${r.id}/pdf`} target="_blank" rel="noreferrer">
                  PDF
                </a>
              </Button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function SettingsTab() {
  const t = useTranslations('collective_invoice')
  const locale = useLocale()
  const { toast } = useToast()
  const [saved, setSaved] = useState<Settings | null>(null)
  const [form, setForm] = useState<Settings | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    api<Settings>('/settings', locale)
      .then((s) => {
        setSaved(s)
        setForm(s)
      })
      .catch((err) => toast({ title: t('load_failed'), description: (err as Error).message, variant: 'destructive' }))
  }, [locale, t, toast])

  if (!form || !saved) return <Skeleton className="h-64 w-full" />

  const dirty = JSON.stringify(form) !== JSON.stringify(saved)
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setForm({ ...form, [key]: value })
  const num = (v: string) => (v === '' ? 0 : Number(v.replace(',', '.')))

  async function save() {
    if (!form) return
    setSaving(true)
    try {
      const next = await api<Settings>('/settings', locale, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      setSaved(next)
      setForm(next)
      toast({ title: t('settings_saved') })
    } catch (err) {
      toast({ title: t('settings_failed'), description: (err as Error).message, variant: 'destructive' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-8">
      <SettingsGroup label={t('group_number')}>
        <SettingsRow label={t('prefix')} help={t('prefix_help')} htmlFor="ci-prefix">
          <Input id="ci-prefix" className="h-8 w-32" maxLength={12} value={form.numberPrefix} onChange={(e) => set('numberPrefix', e.target.value)} />
        </SettingsRow>
        <SettingsRow label={t('pay_by_days')} htmlFor="ci-payby">
          <Input id="ci-payby" type="number" min={1} max={120} className="h-8 w-24" value={form.payByDays} onChange={(e) => set('payByDays', Number(e.target.value))} />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup label={t('group_fee')}>
        <SettingsRow label={t('fee_mode')} help={t('fee_mode_help')}>
          <SettingsSeg<FeeMode>
            aria-label={t('fee_mode')}
            value={form.feeMode}
            onChange={(v) => set('feeMode', v)}
            options={[
              { value: 'per_document', label: t('fee_mode_document') },
              { value: 'per_invoice', label: t('fee_mode_invoice') },
              { value: 'none', label: t('fee_mode_none') },
            ]}
          />
        </SettingsRow>
        {form.feeMode !== 'none' && (
          <>
            <SettingsRow label={t('fee_consumer')} help={t('fee_consumer_help')} htmlFor="ci-fee-c">
              <Input id="ci-fee-c" type="number" min={0} max={60} step="0.01" className="h-8 w-28" value={form.feeConsumer} onChange={(e) => set('feeConsumer', num(e.target.value))} />
            </SettingsRow>
            <SettingsRow label={t('fee_business')} help={t('fee_business_help')} htmlFor="ci-fee-b">
              <Input id="ci-fee-b" type="number" min={0} max={1000} step="0.01" className="h-8 w-28" value={form.feeBusiness} onChange={(e) => set('feeBusiness', num(e.target.value))} />
            </SettingsRow>
          </>
        )}
      </SettingsGroup>

      <SettingsGroup label={t('group_content')}>
        <SettingsRow label={t('include_not_due')} help={t('include_not_due_help')}>
          <Switch checked={form.includeNotDue} onCheckedChange={(v) => set('includeNotDue', v)} />
        </SettingsRow>
        <SettingsRow label={t('include_interest')} help={t('include_interest_help')}>
          <Switch checked={form.includeInterest} onCheckedChange={(v) => set('includeInterest', v)} />
        </SettingsRow>
        <SettingsRow label={t('message')} help={t('message_help')} htmlFor="ci-message" align="baseline">
          <textarea
            id="ci-message"
            className="min-h-20 w-full max-w-md rounded-lg border border-border bg-background px-3 py-2 text-[13px]"
            maxLength={1000}
            value={form.message}
            onChange={(e) => set('message', e.target.value)}
          />
        </SettingsRow>
      </SettingsGroup>

      {dirty && (
        <div className="sticky bottom-4 flex justify-end">
          <Button onClick={() => void save()} disabled={saving}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('save')}
          </Button>
        </div>
      )}
    </div>
  )
}
