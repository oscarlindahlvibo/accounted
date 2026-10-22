'use client'

import { useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { formatCurrency } from '@/lib/utils'
import type { SalaryRunEmployee } from '@/types'

interface ForaExportPanelProps {
  salaryRunId: string
  periodLabel: string
  employees: SalaryRunEmployee[]
}

/**
 * Vibo fork: the monthly Fora report. The user picks which employees are
 * included; those without a FOK id and agreement start date cannot be chosen
 * (the API refuses them too). Preselects everyone who is set up for Fora.
 */
export function ForaExportPanel({ salaryRunId, periodLabel, employees }: ForaExportPanelProps) {
  const t = useTranslations('salary_run')
  const rows = useMemo(
    () =>
      employees
        .filter((e) => e.employee)
        .map((e) => ({
          id: e.employee_id,
          name: `${e.employee!.first_name} ${e.employee!.last_name}`,
          gross: e.gross_salary,
          ready: !!(e.employee!.fora_fok_id && e.employee!.fora_start_date),
        })),
    [employees],
  )
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(rows.filter((r) => r.ready).map((r) => r.id)),
  )

  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })

  const ids = rows.filter((r) => selected.has(r.id)).map((r) => r.id)
  const href = `/api/salary/runs/${salaryRunId}/fora?employee_ids=${encodeURIComponent(ids.join(','))}`

  return (
    <section className="space-y-3 border-t border-border pt-6" aria-label={t('fora_title')}>
      <div>
        <h2 className="text-sm font-medium">{t('fora_title')} · {periodLabel}</h2>
        <p className="mt-1 max-w-2xl text-xs text-muted-foreground">{t('fora_description')}</p>
      </div>
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.id} className="flex items-center gap-3 text-sm">
            <Checkbox
              id={`fora-${r.id}`}
              checked={selected.has(r.id)}
              disabled={!r.ready}
              onCheckedChange={(v) => toggle(r.id, v === true)}
            />
            <Label htmlFor={`fora-${r.id}`} className="flex flex-1 flex-wrap items-baseline gap-x-3">
              <span>{r.name}</span>
              <span className="tabular-nums text-muted-foreground">{formatCurrency(r.gross)}</span>
              {!r.ready && <span className="text-xs text-muted-foreground">{t('fora_missing')}</span>}
            </Label>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">{t('fora_pay_note')}</p>
      <Button asChild size="sm" disabled={ids.length === 0}>
        <a href={ids.length > 0 ? href : undefined} download aria-disabled={ids.length === 0}>
          <Download className="mr-2 h-4 w-4" />
          {t('fora_download')}
        </a>
      </Button>
    </section>
  )
}
