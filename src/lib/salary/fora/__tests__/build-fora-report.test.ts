import { describe, it, expect } from 'vitest'
import { buildForaReport, foraEmployeeId, foraRefId, foraFileName } from '../build-fora-report'

const kim = {
  personnummer: '19880824-0215',
  firstName: 'Kim',
  lastName: 'Karlsson',
  employmentEnd: null,
  fokId: 'FOK301123',
  foraStartDate: '2026-07-01',
  payAmount: 21967.6,
}

describe('Fora report', () => {
  it('matches the shape of the Spiris file', () => {
    const r = buildForaReport({ organizationNumber: '556914-6714', year: 2026, month: 9, employees: [kim] })
    expect(r.reports[0].refId).toBe('FORA202609_556914-6714')
    expect(r.reports[0].organizationNumber).toBe('5569146714')
    expect(r.reports[0].employments[0]).toEqual({
      employeeId: '198808240215',
      firstName: 'Kim',
      lastName: 'Karlsson',
      address: null,
      employmentEndDate: null,
      markups: [{ fokId: 'FOK301123', startDate: '20260701', fokParameterChoices: [] }],
    })
    expect(r.reports[0].payrolls[0]).toEqual({
      employeeId: '198808240215',
      firstName: 'Kim',
      lastName: 'Karlsson',
      payMonth: '202609',
      payAmount: 21968,
      attributablePays: [],
    })
  })

  it('formats an employment end date and leaves out nobody it is given', () => {
    const r = buildForaReport({
      organizationNumber: '5569146714', year: 2026, month: 10,
      employees: [kim, { ...kim, personnummer: '700306-2994', firstName: 'Niklas', employmentEnd: '2026-10-31' }],
    })
    expect(r.reports[0].employments.map((e) => e.employeeId)).toEqual(['198808240215', '197003062994'])
    expect(r.reports[0].employments[1].employmentEndDate).toBe('20261031')
    expect(r.reports[0].payrolls).toHaveLength(2)
  })

  it('adds a century to a 10-digit personnummer and rejects garbage', () => {
    const today = new Date('2026-10-22T00:00:00Z')
    expect(foraEmployeeId('880824-0215', today)).toBe('198808240215')
    expect(foraEmployeeId('050101-1234', today)).toBe('200501011234')
    expect(() => foraEmployeeId('123', today)).toThrow()
  })

  it('names the reference and file like Fora expects', () => {
    expect(foraRefId('5569146714', 2026, 9)).toBe('FORA202609_556914-6714')
    expect(foraFileName('556914-6714', 2026, 9)).toBe('FORA202609_556914-6714.json')
  })
})
