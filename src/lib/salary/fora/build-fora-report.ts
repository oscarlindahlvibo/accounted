/**
 * Fora (kollektivavtalsförsäkringar) monthly salary report, in the JSON shape
 * Fora's upload accepts (the same file Spiris produces):
 *
 *   { source, reports: [{ refId, organizationNumber, employments: [...], payrolls: [...] }] }
 *
 * Pure: no I/O. The caller picks the employees and supplies the numbers.
 */
export interface ForaEmployeeInput {
  /** Personnummer, any format; digits are extracted and a century added if missing. */
  personnummer: string
  firstName: string
  lastName: string
  /** ISO date or null */
  employmentEnd: string | null
  /** The agreement's FOK id, e.g. FOK301123. */
  fokId: string
  /** ISO date the agreement markup starts. */
  foraStartDate: string
  /** The salary amount Fora reports for the month (whole kronor). */
  payAmount: number
}

export interface ForaReport {
  source: string
  reports: Array<{
    refId: string
    organizationNumber: string
    employments: Array<{
      employeeId: string
      firstName: string
      lastName: string
      address: null
      employmentEndDate: string | null
      markups: Array<{ fokId: string; startDate: string; fokParameterChoices: never[] }>
    }>
    payrolls: Array<{
      employeeId: string
      firstName: string
      lastName: string
      payMonth: string
      payAmount: number
      attributablePays: never[]
    }>
  }>
}

/** 12-digit personnummer (YYYYMMDDNNNN). Throws on anything that is not 10 or 12 digits. */
export function foraEmployeeId(personnummer: string, today: Date = new Date()): string {
  const digits = personnummer.replace(/\D/g, '')
  if (digits.length === 12) return digits
  if (digits.length !== 10) throw new Error('Ogiltigt personnummer')
  const yy = Number(digits.slice(0, 2))
  const currentYy = today.getUTCFullYear() % 100
  const century = yy <= currentYy ? '20' : '19'
  return century + digits
}

const compactDate = (iso: string): string => iso.replace(/-/g, '')

export function foraRefId(organizationNumber: string, year: number, month: number): string {
  const org = organizationNumber.replace(/\D/g, '')
  return `FORA${year}${String(month).padStart(2, '0')}_${org.slice(0, 6)}-${org.slice(6)}`
}

export function foraFileName(organizationNumber: string, year: number, month: number): string {
  return `${foraRefId(organizationNumber, year, month)}.json`
}

export function buildForaReport(params: {
  organizationNumber: string
  year: number
  month: number
  employees: ForaEmployeeInput[]
  today?: Date
}): ForaReport {
  const org = params.organizationNumber.replace(/\D/g, '')
  if (org.length !== 10) throw new Error('Ogiltigt organisationsnummer')
  const payMonth = `${params.year}${String(params.month).padStart(2, '0')}`
  const rows = params.employees.map((e) => ({ e, id: foraEmployeeId(e.personnummer, params.today) }))
  return {
    source: 'Accounted',
    reports: [
      {
        refId: foraRefId(org, params.year, params.month),
        organizationNumber: org,
        employments: rows.map(({ e, id }) => ({
          employeeId: id,
          firstName: e.firstName,
          lastName: e.lastName,
          address: null,
          employmentEndDate: e.employmentEnd ? compactDate(e.employmentEnd) : null,
          markups: [{ fokId: e.fokId, startDate: compactDate(e.foraStartDate), fokParameterChoices: [] }],
        })),
        payrolls: rows.map(({ e, id }) => ({
          employeeId: id,
          firstName: e.firstName,
          lastName: e.lastName,
          payMonth,
          payAmount: Math.round(e.payAmount),
          attributablePays: [],
        })),
      },
    ],
  }
}
