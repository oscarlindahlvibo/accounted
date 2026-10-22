import { NextResponse } from 'next/server'
import { withRouteContext } from '@/lib/api/with-route-context'
import { privateNoStore } from '@/lib/api/private-no-store'
import { decryptPersonnummer } from '@/lib/salary/personnummer'
import { buildForaReport, foraFileName, type ForaEmployeeInput } from '@/lib/salary/fora/build-fora-report'
import { agiReportingPeriod } from '@/lib/salary/agi/reporting-period'

/**
 * GET /api/salary/runs/{id}/fora?employee_ids=a,b
 *
 * Vibo fork: the monthly Fora report (kollektivavtalsförsäkringar) for a
 * salary run, as the JSON file Fora's upload accepts. The caller chooses the
 * employees (employee_ids = salary_run_employees.employee_id, comma
 * separated); omitted, every employee with a Fora FOK id is included. An
 * employee needs fora_fok_id and fora_start_date on the employee page.
 * Owner/admin only: the file carries full personnummer.
 */
export const GET = withRouteContext<{ params: Promise<{ id: string }> }>(
  'salary.run.fora',
  async (request, { supabase, companyId, log }, { params }) => {
    const { id } = await params

    const { data: run } = await supabase
      .from('salary_runs')
      .select('id, period_year, period_month, payment_date, status')
      .eq('id', id)
      .eq('company_id', companyId)
      .maybeSingle()
    if (!run) return privateNoStore(NextResponse.json({ error: 'Lönekörningen hittades inte' }, { status: 404 }))
    if (run.status === 'draft') {
      return privateNoStore(NextResponse.json({ error: 'Beräkna och godkänn lönekörningen först' }, { status: 409 }))
    }

    const { data: company } = await supabase
      .from('company_settings')
      .select('org_number')
      .eq('company_id', companyId)
      .maybeSingle()
    if (!company?.org_number) {
      return privateNoStore(NextResponse.json({ error: 'Organisationsnummer saknas i företagsinställningarna' }, { status: 422 }))
    }

    const requested = (new URL(request.url).searchParams.get('employee_ids') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)

    const { data: rows, error } = await supabase
      .from('salary_run_employees')
      .select('employee_id, gross_salary, employee:employees(first_name, last_name, personnummer, employment_end, fora_fok_id, fora_start_date)')
      .eq('salary_run_id', id)
      .eq('company_id', companyId)
    if (error) {
      log.error('fora: failed to load run employees', error)
      return privateNoStore(NextResponse.json({ error: 'Kunde inte läsa lönekörningen' }, { status: 500 }))
    }

    type Row = {
      employee_id: string
      gross_salary: number
      employee: {
        first_name: string
        last_name: string
        personnummer: string
        employment_end: string | null
        fora_fok_id: string | null
        fora_start_date: string | null
      } | null
    }
    const all = ((rows ?? []) as unknown as Row[]).filter((r) => r.employee)
    const chosen = requested.length > 0
      ? all.filter((r) => requested.includes(r.employee_id))
      : all.filter((r) => r.employee!.fora_fok_id)

    if (chosen.length === 0) {
      return privateNoStore(NextResponse.json({ error: 'Inga anställda valda för Fora' }, { status: 422 }))
    }
    const incomplete = chosen.filter((r) => !r.employee!.fora_fok_id || !r.employee!.fora_start_date)
    if (incomplete.length > 0) {
      const names = incomplete.map((r) => `${r.employee!.first_name} ${r.employee!.last_name}`).join(', ')
      return privateNoStore(NextResponse.json(
        { error: `FOK-id och avtalsstart saknas på den anställdas sida för: ${names}` },
        { status: 422 },
      ))
    }

    let employees: ForaEmployeeInput[]
    try {
      employees = chosen.map((r) => ({
        personnummer: decryptPersonnummer(r.employee!.personnummer),
        firstName: r.employee!.first_name,
        lastName: r.employee!.last_name,
        employmentEnd: r.employee!.employment_end,
        fokId: r.employee!.fora_fok_id!,
        foraStartDate: r.employee!.fora_start_date!,
        payAmount: Number(r.gross_salary),
      }))
    } catch (err) {
      log.error('fora: personnummer could not be read', err as Error)
      return privateNoStore(NextResponse.json({ error: 'Ett personnummer kunde inte läsas' }, { status: 422 }))
    }

    // Fora reports the month the pay was PAID OUT (like the AGI), not the month
    // it was earned: a September run paid on 23 October is reported for October.
    const period = agiReportingPeriod(run)
    const report = buildForaReport({
      organizationNumber: company.org_number,
      year: period.periodYear,
      month: period.periodMonth,
      employees,
    })
    log.info('fora report generated', { runId: id, employees: employees.length })

    return privateNoStore(
      new NextResponse(JSON.stringify(report), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${foraFileName(company.org_number, period.periodYear, period.periodMonth)}"`,
        },
      }),
    )
  },
  { requireAdmin: true },
)
