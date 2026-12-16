import { countingCostCenterBatch, plant, PlantInput, PlantLine, rateAt } from './cost-plant'

describe('countingCostCenterBatch', () => {
  const c = (batch_id: number, posted: string | null, year = '2026', cost_center = '811') =>
    ({ batch_id, posted_at: posted ? new Date(posted) : null, cost_center, year })
  it('latest posted batch per (cost center, year) wins; tie → higher id', () => {
    const cands = [c(5, '2026-12-16'), c(6, '2026-12-10'), c(7, '2026-12-20', '2025'), c(8, '2026-12-30', '2026', '327')]
    expect(countingCostCenterBatch(cands, '811', '2026')).toBe(5)
    expect(countingCostCenterBatch(cands, '811', '2025')).toBe(7)
    expect(countingCostCenterBatch(cands, '327', '2026')).toBe(8)
    expect(countingCostCenterBatch(cands, '811', '2024')).toBeNull()
    expect(countingCostCenterBatch([c(3, '2026-12-16'), c(4, '2026-12-16')], '811', '2026')).toBe(4)
  })
})

describe('rateAt', () => {
  const rates = [
    { value: 10, effective_from: '2026-01-01', effective_to: '2026-05-31' },
    { value: 12, effective_from: '2026-06-01', effective_to: null },
  ]
  it('picks the version in force during the month', () => {
    expect(rateAt(rates, '2026-03')).toBe(10)
    expect(rateAt(rates, '2026-06')).toBe(12)
    expect(rateAt(rates, '2025-12')).toBeNull()
    expect(rateAt([{ value: 9, effective_from: '2026-04-15', effective_to: null }], '2026-04')).toBe(9)
  })
})

describe('plant (D9)', () => {
  const L = (period: string, source: string, account_code: string, amount: number, o: Partial<PlantLine> = {}): PlantLine =>
    ({ period, source, account_code, amount, element_id: null, activity_code: '00000', project_id: null, ...o })
  const lines: PlantLine[] = [
    L('2026-04', 'BUDGET', '67299', 24000, { element_id: 50 }),
    L('2026-04', 'BUDGET', '62311', 2400),
    L('2026-04', 'BUDGET', '56130', 1200, { element_id: 51, activity_code: '0X204', project_id: 2 }),
    L('2026-10', 'PO', '67299', 1500, { element_id: 50 }),
    L('2026-10', 'PR', '62311', 100),
    L('2026-11', 'PO', '67299', 2000, { element_id: 50, activity_code: '003M6' }),
    L('2026-11', 'GL', '62311', 300),
    L('2026-11', 'PO', '56130', 400, { element_id: 51, activity_code: '0X204', project_id: 2 }),
    L('2026-12', 'PO', '67299', 999, { element_id: 50 }), // after the selected month
    L('2025-12', 'PO', '67299', 777, { element_id: 50 }), // other year
  ]
  const base: PlantInput = {
    costCenter: '811', year: '2026', month: '2026-11',
    batch: { id: 9, file_name: 'cc811.xlsx', posted_at: new Date('2026-12-16') }, asOf: '2026-12-16 14:11',
    lines,
    elements: [
      { id: 50, code: '67299', name: 'Outside Service - Others', category: 'ENGINEERING', group_code: 'ENG-DES' },
      { id: 51, code: '56130', name: 'Consumable Usage', category: 'MATERIAL', group_code: 'MAT-CON' },
      { id: 60, code: 'LAB-OUT', name: 'outsource', category: 'LABOR', group_code: 'LAB-OUT' },
      { id: 61, code: 'MCH-DEP', name: 'dep', category: 'MACHINE', group_code: 'MCH-DEP' },
    ],
    accountNames: new Map([['62311', 'Energy Charge - Budget Price'], ['67299', 'ignored: element name wins']]),
    projects: [{ id: 1, project_code: '0X225', name: 'Celestica' }, { id: 2, project_code: '0X204', name: 'Two' }],
    output: [
      { project_id: 1, period: '2026-10', lot: 'L1', process: 'Fit up & Weld', pcs: 1, kg: 300 },
      { project_id: 1, period: '2026-11', lot: 'L1', process: 'Fit up & Weld', pcs: 1, kg: 100 },
      { project_id: 1, period: '2026-11', lot: 'L1', process: 'CNC', pcs: 1, kg: 500 },
      { project_id: 2, period: '2026-11', lot: 'A', process: 'Fit up & Weld', pcs: 1, kg: 100 },
    ],
    actual: [
      { project_id: 1, element_id: 60, period: '2026-11', amount: 800 },
      { project_id: 1, element_id: 61, period: '2026-11', amount: 200 },
      { project_id: 1, element_id: 51, period: '2026-11', amount: 5000 }, // material: not conversion
      { project_id: 2, element_id: 60, period: '2026-10', amount: 50 },
    ],
    rates: [],
  }

  it('months run from January to the latest data month; YTD up to the selected month', () => {
    const r = plant(base)
    expect(r.months[0]).toBe('2026-01')
    expect(r.months.at(-1)).toBe('2026-12')
    expect(r.month).toBe('2026-11')
    expect(plant({ ...base, month: undefined }).month).toBe('2026-12')
  })

  it('KPIs: budget of the year, used = PR + PO + GL YTD, output kg and THB/kg', () => {
    const r = plant(base)
    expect(r.kpis).toEqual({
      budget_year: 27600, used_ytd: 4300, used_pct: 15.58, pr_ytd: 100, po_ytd: 3900, gl_ytd: 300, remaining: 23300,
      output_kg_ytd: 500, thb_per_kg_ytd: 8.6, std_rate: null, absorbed_ytd: null, absorption_var_ytd: null,
    })
    expect(r.notes).toContain('ยังไม่มีอัตรามาตรฐานโรงงานที่อนุมัติ')
    expect(r).toMatchObject({ cost_center: '811', year: '2026', as_of: '2026-12-16 14:11', batch: { id: 9 } })
  })

  it('by_month: spend, budget average, basis kg, charged = conversion actual', () => {
    const r = plant(base)
    const m = (p: string) => r.by_month.find(x => x.period === p)!
    expect(m('2026-10')).toEqual({ period: '2026-10', pr: 100, po: 1500, gl: 0, used: 1600, budget_avg: 2300, output_kg: 300, absorbed: null, charged_to_projects: 50, variance: null })
    expect(m('2026-11')).toMatchObject({ used: 2700, output_kg: 200, charged_to_projects: 1000 })
    expect(m('2026-04')).toMatchObject({ used: 0, output_kg: 0 })
  })

  it('by_account: element name, else name from the file; budget whole year, spend YTD', () => {
    const r = plant(base)
    expect(r.by_account).toEqual([
      { account_code: '56130', name: 'Consumable Usage', group_code: 'MAT-CON', budget: 1200, pr: 0, po: 400, gl: 0, used: 400, used_pct: 33.33, remaining: 800 },
      { account_code: '62311', name: 'Energy Charge - Budget Price', group_code: null, budget: 2400, pr: 100, po: 0, gl: 300, used: 400, used_pct: 16.67, remaining: 2000 },
      { account_code: '67299', name: 'Outside Service - Others', group_code: 'ENG-DES', budget: 24000, pr: 0, po: 3500, gl: 0, used: 3500, used_pct: 14.58, remaining: 20500 },
    ])
    expect(r.notes.some(n => n.includes('1 บัญชี'))).toBe(true)
  })

  it('by_activity (project code when the activity is a project), by_process, by_project', () => {
    const r = plant(base)
    expect(r.by_activity).toEqual([
      { activity_code: '00000', project_code: null, budget: 26400, used: 1900 },
      { activity_code: '003M6', project_code: null, budget: 0, used: 2000 },
      { activity_code: '0X204', project_code: '0X204', budget: 1200, used: 400 },
    ].sort((a, b) => b.used - a.used))
    expect(r.by_process).toEqual([
      { process: 'CNC', kg: 500, share_pct: 50, thb_per_kg: null },
      { process: 'Fit up & Weld', kg: 500, share_pct: 50, thb_per_kg: null },
    ])
    expect(r.by_project).toEqual([
      { project_code: '0X225', name: 'Celestica', basis: 'fit up', basis_kg: 400, share_pct: 80, direct_used: 0, absorbed: null, charged: 1000 },
      { project_code: '0X204', name: 'Two', basis: 'fit up', basis_kg: 100, share_pct: 20, direct_used: 400, absorbed: null, charged: 50 },
    ])
  })

  it('with an approved rate: absorbed = basis kg × rate of the month, variance = absorbed − used', () => {
    const r = plant({ ...base, rates: [{ value: 10, effective_from: '2026-01-01', effective_to: '2026-10-31' }, { value: 12, effective_from: '2026-11-01', effective_to: null }] })
    expect(r.kpis).toMatchObject({ std_rate: 12, absorbed_ytd: 300 * 10 + 200 * 12, absorption_var_ytd: 5400 - 4300 })
    expect(r.by_month.find(x => x.period === '2026-11')).toMatchObject({ absorbed: 2400, variance: -300 })
    expect(r.by_project[0].absorbed).toBe(300 * 10 + 100 * 12)
    expect(r.notes).not.toContain('ยังไม่มีอัตรามาตรฐานโรงงานที่อนุมัติ')
  })

  it('a month with output but no rate → absorbed / variance YTD are null with a note (no partial sum)', () => {
    const r = plant({ ...base, rates: [{ value: 12, effective_from: '2026-11-01', effective_to: null }] })
    expect(r.kpis).toMatchObject({ std_rate: 12, absorbed_ytd: null, absorption_var_ytd: null })
    expect(r.by_project.every(p => p.absorbed === null)).toBe(true)
    expect(r.notes.some(n => n.includes('2026-10'))).toBe(true)
    expect(r.by_month.find(x => x.period === '2026-11')).toMatchObject({ absorbed: 2400 })
  })

  it('no posted batch → zeros and a note', () => {
    const r = plant({ ...base, batch: null, lines: [], asOf: null })
    expect(r.kpis.budget_year).toBe(0)
    expect(r.by_account).toEqual([])
    expect(r.notes[0]).toContain('ยังไม่มีข้อมูล Cost Center 811')
    const none = plant({ ...base, year: null, batch: null, lines: [], month: undefined })
    expect(none).toMatchObject({ months: [], month: null })
  })
})
