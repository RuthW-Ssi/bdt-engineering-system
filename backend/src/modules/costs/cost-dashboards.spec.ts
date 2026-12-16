import { emptyTotals, KindTotals, RollupKind } from './cost-rollup'
import { summarize } from './cost-summary'
import {
  ActualGroup, completeness, CompletenessInput, DashOutputLine, monthsRange, overBudgetElements, pickMonth,
  portfolio, PortfolioProject, production, ProductionInput, purchases, scorePct, sortProcesses,
} from './cost-dashboards'
import { PlateLine } from './plate-usage'

// Same element list as cost-summary.spec.ts (migration 20261215100000 + LAB-OUT).
const EL = [
  ['MAT-STL', 'MATERIAL'], ['MAT-PLT', 'MATERIAL'], ['MAT-SEC', 'MATERIAL'], ['MAT-PNT', 'MATERIAL'],
  ['LAB-DIR', 'LABOR'], ['LAB-OT', 'LABOR'], ['LAB-OUT', 'LABOR'], ['MCH-ENR', 'MACHINE'], ['MCH-DEP', 'MACHINE'],
  ['SUB-FAB', 'SUBCON'], ['SUB-PNT', 'SUBCON'], ['LOG-TRN', 'LOGISTICS'], ['ERC-LAB', 'ERECTION'], ['ENG-DES', 'ENGINEERING'],
  ['PRJ-INS', 'PROJECT'], ['REV-CTR', 'REVENUE'],
].map(([code, category], i) => ({ id: i + 1, code, category }))
const id = (code: string) => EL.find(e => e.code === code)!.id

type Line = [RollupKind, string, number]
function tree(lines: Line[]): Map<number, KindTotals> {
  const m = new Map<number, KindTotals>()
  for (const [kind, code, amount] of lines) {
    if (!m.has(id(code))) m.set(id(code), emptyTotals())
    m.get(id(code))![kind] += amount
  }
  return m
}

// Constants copied from cost-summary.spec.ts (0X225 cost sheet budget, Nov actual, Material Progress PO value).
const BUDGET_0X225: Line[] = ([
  ['MAT-PLT', 1550786.96], ['MAT-STL', 7670184.28], ['MAT-SEC', 547093.74], ['MAT-PNT', 1232692.83],
  ['MAT-STL', 4660202.07], ['PRJ-INS', 61256.25], ['LOG-TRN', 104500], ['LOG-TRN', 768040], ['SUB-FAB', 24966.1],
  ['SUB-FAB', 3264092.49], ['SUB-FAB', 396358.48], ['SUB-PNT', 584791.2], ['SUB-PNT', 307863.51], ['ERC-LAB', 2280629.33],
  ['ENG-DES', 63813.01], ['PRJ-INS', 9500], ['LOG-TRN', 44100], ['ENG-DES', 22224.2], ['LOG-TRN', 4000], ['REV-CTR', 25250000],
] as [string, number][]).map(([c, a]) => ['BUDGET', c, a] as Line)
const PURCHASE_0X225: Line[] = [['PURCHASE', 'MAT-STL', 10487348.1], ['PURCHASE', 'MAT-SEC', 374383.8], ['PURCHASE', 'MAT-PNT', 352325]]
// ACTUAL_NOV from cost-summary.spec.ts with the labour on LAB-OUT (plan §9 prerequisite 2: Nov labour is
// outsourced). With LAB-DIR the D8 labour_employee cell would be ok and 0X225 would score 91.67, not 75 (see test below).
const ACTUAL_NOV: Line[] = [['ACTUAL', 'LAB-OUT', 325099.06], ['ACTUAL', 'MCH-ENR', 76650.1], ['ACTUAL', 'MCH-DEP', 113594.58]]
const ACTUAL_0X224: Line[] = [['ACTUAL', 'LAB-OUT', 288900], ['ACTUAL', 'MCH-ENR', 169295.17]] // 458,195.17
const ACTUAL_0X230: Line[] = [['ACTUAL', 'LAB-OUT', 199926.62]]

const PROJECTS = [
  { id: 1, project_code: '0X225', name: 'Celestica' },
  { id: 2, project_code: '0X224', name: 'Two' },
  { id: 3, project_code: '0X230', name: 'Three' },
]
const LINES: Record<number, Line[]> = {
  1: [...BUDGET_0X225, ...ACTUAL_NOV, ...PURCHASE_0X225],
  2: [...ACTUAL_0X224, ['PURCHASE', 'MAT-SEC', 907500]],
  3: ACTUAL_0X230,
}
const TREE = new Map(Object.entries(LINES).map(([p, l]) => [Number(p), tree(l)]))
const ACTUAL: ActualGroup[] = Object.entries(LINES).flatMap(([p, l]) =>
  l.filter(x => x[0] === 'ACTUAL').map(([, code, amount]) => ({ project_id: Number(p), element_id: id(code), period: '2026-11', amount })))

const out = (project_id: number, period: string, process: string, kg: number): DashOutputLine => ({ project_id, period, lot: 'L1', process, pcs: 1, kg })
const OUTPUT: DashOutputLine[] = [
  out(1, '2026-10', 'CNC cut', 5000), out(1, '2026-11', 'CNC cut', 9952.5), out(1, '2026-11', 'Primer Painting', 4000),
  out(2, '2026-01', 'Fit up & Weld', 1000), out(2, '2026-11', 'Fit up & Weld', 79135.6),
  // 0X230: basis (Fit up) only in Oct; a Nov paint row counts as "output in month" for D8 but carries no basis kg.
  out(3, '2026-10', 'Fit up & Weld', 3000), out(3, '2026-11', 'Primer Painting', 500),
]
const plate = (p: Partial<PlateLine>): PlateLine => ({
  label: 'f', lot: 'Lot 1', period: '2026-11', quality: 'SS400', thickness_mm: 12,
  plate_kg: 0, gross_kg: 0, net_kg: 0, scrap_kg: 0, loss_kg: 0, ...p,
})
const PLATES = new Map<number, PlateLine[]>([
  [1, [plate({ gross_kg: 30000, net_kg: 24000, plate_kg: 30000 }), plate({ lot: 'Lot 2', gross_kg: 30415.59, net_kg: 23365.82, plate_kg: 31000 })]],
  [2, [plate({ gross_kg: 100, net_kg: 90, plate_kg: 100 })]],
])

const prodInput = (over: Partial<ProductionInput> = {}): ProductionInput => ({
  month: '2026-11', projects: PROJECTS, elements: EL, actual: ACTUAL, output: OUTPUT,
  plates: PLATES, platePrice: new Map([[1, 23.4576], [2, null]]), planLossPct: 8, ...over,
})

const RATES = Array.from({ length: 56 }, (_, i) => ({ rate_code: `R${String(i + 1).padStart(3, '0')}`, version: 1, status: 'DRAFT' }))
const complInput = (over: Partial<CompletenessInput> = {}): CompletenessInput => {
  const purchaseBatch = new Map([
    [1, { id: 10, kind: 'PURCHASE', file_name: 'mp-0x225.xlsx', errors: [{ row: 0, level: 'warn', message: 'w1' }, { row: 0, level: 'warn', message: 'w2' }] }],
    [2, { id: 11, kind: 'PURCHASE', file_name: 'mp-0x224.xlsx', errors: [{ row: 0, level: 'warn', message: 'w3' }] }],
  ])
  return {
    month: '2026-11', projects: PROJECTS, elements: EL, tree: TREE, v1Status: new Map([[1, 'FROZEN']]),
    actual: ACTUAL, output: OUTPUT, purchaseBatch,
    countingBatches: [
      ...purchaseBatch.values(),
      { id: 12, kind: 'ACTUAL', file_name: 'nov.xlsx', errors: [] },
      { id: 13, kind: 'OUTPUT', file_name: 'prod.xlsx', errors: [{ row: 0, level: 'info', message: 'not a warning' }, { row: 4, message: 'error-like' }] },
    ],
    plates: PLATES,
    bomPlate: new Map([[1, { parts: 120, net_kg: 50000 }], [2, { parts: 0, net_kg: 0 }]]),
    rates: RATES, ...over,
  }
}
const states = (r: ReturnType<typeof completeness>, code: string) =>
  Object.values(r.projects.find(p => p.project_code === code)!.cells).map(c => c.state)
const score = (r: ReturnType<typeof completeness>, code: string) => r.projects.find(p => p.project_code === code)!.score_pct

describe('months', () => {
  it('fills every month between the earliest and latest, across a year end', () => {
    expect(monthsRange(['2026-11', '2027-01', 'bad'])).toEqual(['2026-11', '2026-12', '2027-01'])
    expect(monthsRange([])).toEqual([])
  })
  it('pickMonth: requested if known, else latest, null without months', () => {
    expect(pickMonth(['2026-10', '2026-11'], '2026-10')).toBe('2026-10')
    expect(pickMonth(['2026-10', '2026-11'], '2025-01')).toBe('2026-11')
    expect(pickMonth([], '2026-01')).toBeNull()
  })
  it('processes follow the plant order, unknown last', () => {
    expect(sortProcesses(['Primer Painting', 'Zeta', 'Fit up & Weld', 'CNC cut', 'Blasting', 'Saw'])).toEqual(
      ['CNC cut', 'Saw', 'Fit up & Weld', 'Blasting', 'Primer Painting', 'Zeta'])
  })
})

describe('production (D5) — Nov 2026', () => {
  const r = production(prodInput())
  const p = (code: string) => r.projects.find(x => x.project_code === code)!

  it('months Jan–Nov, Nov picked, Oct previous', () => {
    expect(r.months).toHaveLength(11)
    expect(r.months[0]).toBe('2026-01')
    expect(r).toMatchObject({ month: '2026-11', prev_month: '2026-10' })
  })

  it('0X225: basis CNC cut, conversion labour/machine, 51.78 THB/kg (32.67 / 19.12)', () => {
    expect(p('0X225')).toMatchObject({
      basis: 'cnc cut', basis_kg: 9952.5, kg_by_process: { 'CNC cut': 9952.5, 'Primer Painting': 4000 },
      conversion: { labour: 325099.06, machine: 190244.68, overhead: 0, total: 515343.74 },
      thb_per_kg: 51.78, thb_per_kg_parts: { labour: 32.67, machine: 19.12, overhead: 0 },
    })
  })

  it('0X224: basis Fit up, 458,195.17 → 5.79 THB/kg (3.65 / 2.14)', () => {
    expect(p('0X224')).toMatchObject({
      basis: 'fit up', basis_kg: 79135.6, conversion: { total: 458195.17 }, thb_per_kg: 5.79,
      thb_per_kg_parts: { labour: 3.65, machine: 2.14, overhead: 0 },
    })
  })

  it('0X230: cost but no basis kg in Nov → THB/kg null, cost unallocated', () => {
    expect(p('0X230')).toMatchObject({ basis: 'fit up', basis_kg: 0, thb_per_kg: null, thb_per_kg_parts: null, conversion: { total: 199926.62 } })
  })

  it('plant: output 89,088.10 kg, 10.93 THB/kg, unallocated 199,926.62', () => {
    expect(r.plant).toMatchObject({ output_kg: 89088.1, thb_per_kg: 10.93, unallocated: 199926.62, output_kg_prev: 8000, thb_per_kg_prev: null })
    expect(r.plant.conversion.total).toBe(1173465.53)
  })

  it('trend: 11 rows, only Nov has THB/kg', () => {
    expect(r.trend).toHaveLength(11)
    expect(r.trend.filter(t => t.thb_per_kg != null).map(t => t.period)).toEqual(['2026-11'])
    expect(r.trend[0]).toMatchObject({ period: '2026-01', output_kg: 1000, conversion_total: 0 })
  })

  it('trend: thb_per_kg_parts only on Nov, parts sum to thb_per_kg', () => {
    expect(r.trend.filter(t => t.thb_per_kg_parts != null).map(t => t.period)).toEqual(['2026-11'])
    for (const t of r.trend) if (t.thb_per_kg == null) expect(t.thb_per_kg_parts).toBeNull()
    const nov = r.trend.find(t => t.period === '2026-11')!
    const { labour, machine, overhead } = nov.thb_per_kg_parts!
    expect(Math.abs(labour + machine + overhead - nov.thb_per_kg!)).toBeLessThanOrEqual(0.01)
    expect(overhead).toBe(0)
  })

  it('yield 0X225: 78.40 vs plan 92, gap 13.60, ≈ 8,931 kg / ≈ 209,500 THB', () => {
    const y = p('0X225').yield!
    expect(y).toMatchObject({ plates: 2, yield_pct: 78.4, plan_yield_pct: 92, gap_pts: 13.6 })
    expect(Math.abs(y.variance_kg - 8931)).toBeLessThanOrEqual(1)
    expect(Math.abs(y.variance_thb! - 209500)).toBeLessThanOrEqual(1)
    expect(p('0X224').yield!.variance_thb).toBeNull() // no budget plate price
    expect(p('0X230').yield).toBeNull()
  })

  it('PURCHASE and material ACTUAL never enter conversion', () => {
    const extra: ActualGroup[] = [...ACTUAL, { project_id: 1, element_id: id('MAT-STL'), period: '2026-11', amount: 1e6 }, { project_id: 1, element_id: id('SUB-FAB'), period: '2026-11', amount: 5e5 }]
    expect(production(prodInput({ actual: extra })).projects[0].thb_per_kg).toBe(51.78)
  })
})

describe('completeness (D8) — Nov 2026', () => {
  const r = completeness(complInput())

  it('cells and scores per project', () => {
    expect(states(r, '0X225')).toEqual(['ok', 'ok', 'warn', 'ok', 'ok', 'bad'])
    expect(score(r, '0X225')).toBe(75)
    expect(states(r, '0X224')).toEqual(['bad', 'ok', 'warn', 'ok', 'ok', 'bad'])
    expect(score(r, '0X224')).toBe(58.33)
    expect(states(r, '0X230')).toEqual(['bad', 'ok', 'bad', 'ok', 'na', 'bad'])
    expect(score(r, '0X230')).toBe(40)
  })

  it('kpis: rates 0/56, actual months 1/11, 3 import warnings (level warn only)', () => {
    expect(r.kpis).toEqual({ rates_approved: 0, rates_total: 56, actual_months: 1, expected_months: 11, import_warnings: 3 })
    expect(r.issues.map(i => i.message)).toEqual(['w1', 'w2', 'w3'])
  })

  it('texts: purchase warning count, usage nesting coverage, na reads ไม่ใช้', () => {
    const c = r.projects[0].cells
    expect(c.purchase.text).toBe('มีคำเตือน 2 รายการ')
    expect(c.usage.text).toContain('94.73') // 47,365.82 ÷ 50,000
    expect(r.projects[2].cells.usage).toEqual({ state: 'na', text: 'ไม่ใช้' })
  })

  it('coverage carried from summarize', () => {
    expect(r.projects[0].coverage).toMatchObject({ budget_elements: 10, budget_actual_elements: 0, budget_purchase_only_elements: 3 })
  })

  it('by_month: Nov actual and output totals', () => {
    expect(r.by_month.find(m => m.period === '2026-11')).toEqual({ period: '2026-11', actual: 1173465.53, output: 93588.1 })
  })

  it('variant: V1 OPEN → budget warn', () => {
    const v = completeness(complInput({ v1Status: new Map([[1, 'OPEN']]) }))
    expect(v.projects[0].cells.budget).toEqual({ state: 'warn', text: 'ยังไม่ตรึง V1' })
    expect(score(v, '0X225')).toBe(66.67)
  })

  it('variant: no PURCHASE → 0X225 66.67', () => {
    expect(score(completeness(complInput({ purchaseBatch: new Map() })), '0X225')).toBe(66.67)
  })

  it('variant: one rate whose latest version is APPROVED → 1/56; an older approved version does not count', () => {
    const rates = [...RATES, { rate_code: 'R001', version: 2, status: 'APPROVED' }, { rate_code: 'R002', version: 0, status: 'APPROVED' }]
    expect(completeness(complInput({ rates })).kpis).toMatchObject({ rates_approved: 1, rates_total: 56 })
  })

  it('variant: labour on LAB-DIR (ACTUAL_NOV as in cost-summary.spec) → labour ok, 0X225 91.67', () => {
    const t = new Map(TREE)
    const actual = ACTUAL.map(a => (a.element_id === id('LAB-OUT') && a.project_id === 1 ? { ...a, element_id: id('LAB-DIR') } : a))
    expect(score(completeness(complInput({ tree: t, actual })), '0X225')).toBe(91.67)
  })

  it('usage bad when BOM has plate parts but nothing nested', () => {
    const v = completeness(complInput({ plates: new Map() }))
    expect(v.projects[0].cells.usage.state).toBe('bad')
    expect(v.projects[1].cells.usage.state).toBe('na')
  })

  it('score excludes na cells; all na → null', () => {
    expect(scorePct([{ state: 'ok', text: '' }, { state: 'na', text: '' }])).toBe(100)
    expect(scorePct([{ state: 'na', text: '' }])).toBeNull()
  })
})

describe('portfolio (D1)', () => {
  const prod = production(prodInput())
  const compl = completeness(complInput())
  const make = (work: Record<string, number | null>, weights: Record<number, number> = { 1: 100000, 2: 80000 }): PortfolioProject[] =>
    PROJECTS.map(p => ({
      project_code: p.project_code, name: p.name,
      summary: summarize(TREE.get(p.id), EL, weights[p.id] ?? 0),
      over_budget: overBudgetElements(TREE.get(p.id), EL),
      work_pct: work[p.project_code] ?? null,
      yield: prod.projects.find(x => x.project_code === p.project_code)!.yield,
      data_score_pct: compl.projects.find(x => x.project_code === p.project_code)!.score_pct,
    }))
  const run = (work: Record<string, number | null>) => portfolio({ month: prod.month, months: prod.months, projects: make(work), plant: prod.plant })
  const row = (r: ReturnType<typeof portfolio>, code: string) => r.projects.find(p => p.project_code === code)!

  it('0X225 with work 35: margin 1,652,905.55 (6.55 %), used 49.71, gap 14.71 → cost bad, GAP alert, data warn', () => {
    const r = run({ '0X225': 35 })
    expect(row(r, '0X225')).toMatchObject({
      contract_value: 25250000, budget_cost: 23597094.45, budget_margin: 1652905.55, budget_margin_pct: 6.55,
      known_cost: 11729400.64, used_pct: 49.71, work_pct: 35, gap_pts: 14.71, coverage_complete: false,
      lights: { cost: { state: 'bad' }, schedule: { state: 'na', text: 'รอแผน baseline' }, data: { state: 'warn' } },
    })
    expect(r.alerts.some(a => a.code === 'GAP' && a.project_code === '0X225' && a.level === 'bad')).toBe(true)
    expect(r.kpis).toMatchObject({
      projects_with_budget: 1, contract_value: 25250000, budget_margin: 1652905.55, budget_margin_pct: 6.55,
      used_pct: 49.71, work_pct: 35, gap_pts: 14.71, forecast_margin: null, schedule: null,
      output_kg: 89088.1, thb_per_kg: 10.93, data_score_pct: 57.78,
    })
    expect(r.kpis.yields).toEqual([{ project_code: '0X225', yield_pct: 78.4 }, { project_code: '0X224', yield_pct: 90 }])
  })

  it('work null → cost na, no GAP, KPI work null', () => {
    const r = run({})
    expect(row(r, '0X225').lights.cost).toEqual({ state: 'na', text: 'ยังไม่ได้กรอกความคืบหน้า' })
    expect(row(r, '0X225').gap_pts).toBeNull()
    expect(r.alerts.some(a => a.code === 'GAP')).toBe(false)
    expect(r.kpis).toMatchObject({ work_pct: null, gap_pts: null })
  })

  it('0X224: no budget → margin / used null, known 1,365,695.17, cost na, data bad, NO_BUDGET', () => {
    const r = run({ '0X225': 35 })
    expect(row(r, '0X224')).toMatchObject({
      budget_cost: null, budget_margin: null, budget_margin_pct: null, used_pct: null, known_cost: 1365695.17,
      lights: { cost: { state: 'na', text: 'ไม่มีงบ' }, data: { state: 'bad' } },
    })
    expect(r.alerts.some(a => a.code === 'NO_BUDGET' && a.project_code === '0X224')).toBe(true)
  })

  it('alerts: YIELD_BELOW_PLAN 0X225, ACTUAL_INCOMPLETE "0 จาก 10", bad before warn', () => {
    const r = run({ '0X225': 35 })
    expect(r.alerts.find(a => a.code === 'YIELD_BELOW_PLAN')).toMatchObject({ level: 'bad', project_code: '0X225' })
    expect(r.alerts.find(a => a.code === 'ACTUAL_INCOMPLETE')!.message).toContain('0 จาก 10')
    expect(r.alerts.find(a => a.code === 'DATA_LOW')).toMatchObject({ level: 'warn', project_code: '0X225' })
    const levels = r.alerts.map(a => a.level)
    expect(levels.indexOf('warn')).toBeGreaterThan(levels.lastIndexOf('bad'))
    expect(r.alerts.some(a => a.code === 'PURCHASE_OVER_BUDGET')).toBe(false)
  })

  it('PURCHASE > BUDGET > 0 → warn light (gap within threshold) and one alert per element', () => {
    const projects = make({ '0X225': 45 })
    projects[0].over_budget = overBudgetElements(tree([['BUDGET', 'MAT-SEC', 100], ['PURCHASE', 'MAT-SEC', 150], ['PURCHASE', 'MAT-STL', 5]]), EL)
    const r = portfolio({ month: prod.month, months: prod.months, projects, plant: prod.plant })
    expect(row(r, '0X225').lights.cost.state).toBe('warn')
    expect(r.alerts.filter(a => a.code === 'PURCHASE_OVER_BUDGET')).toHaveLength(1)
  })
})

describe('overBudgetElements / employee labour on account elements', () => {
  const AC = [
    { id: 1, code: '56521', name: 'Steel Accessories Usage', category: 'MATERIAL', group_code: 'MAT-STL' },
    { id: 2, code: 'LAB-DIR', name: 'ค่าแรงทางตรง', category: 'LABOR', group_code: 'LAB-DIR' },
  ]
  it('returns the element name', () => {
    const t = new Map([[1, { ESTIMATE: 0, BUDGET: 100, ACTUAL: 0, PURCHASE: 150 }]])
    expect(overBudgetElements(t, AC)).toEqual([{ code: '56521', name: 'Steel Accessories Usage', budget: 100, purchase: 150 }])
  })
  it('D8 labour_employee matches the element group, not its code', () => {
    const renamed = [{ ...AC[1], code: '61201' }] // placeholder turned into an account later (runbook case A)
    const c = completeness({
      month: '2026-11', projects: [{ id: 1, project_code: '0X225', name: 'P' }], elements: renamed, tree: new Map(), v1Status: new Map(),
      actual: [{ project_id: 1, element_id: 2, period: '2026-11', amount: 10 }], output: [], purchaseBatch: new Map(), countingBatches: [],
      plates: new Map(), bomPlate: new Map(), rates: [],
    })
    expect(c.projects[0].cells.labour_employee.state).toBe('ok')
  })
})

describe('purchases (D4) — today 2026-12-16', () => {
  const base = { supplier: null, mor_date: null, pr_date: null, po_date: null, plan_delivery: null, actual_delivery: null }
  const rows = [
    { ...base, row: 1, element_code: 'MAT-STL', amount: 100, plan_delivery: '2026-12-01', actual_delivery: '2026-12-10', mor_date: '2026-11-01', pr_date: '2026-11-05', po_date: '2026-11-15' },
    { ...base, row: 2, element_code: 'MAT-STL', amount: 200, plan_delivery: '2026-12-01', actual_delivery: '2026-12-03', supplier: '  ACME  ' },
    { ...base, row: 3, element_code: 'MAT-SEC', amount: 300, plan_delivery: '2026-12-05' },
    { ...base, row: 4, element_code: 'MAT-SEC', amount: 400, plan_delivery: '2026-12-20' },
    { ...base, row: 5, element_code: 'MAT-PNT', amount: 500 },
    { ...base, row: 6, element_code: 'MAT-PNT', amount: 600, pr_date: '2026-12-01' },
  ]
  const r = purchases(rows, '2026-12-16')
  const item = (row: number) => r.items.find(i => i.row === row)!

  it('statuses and days late', () => {
    expect(item(1)).toMatchObject({ status: 'late', days_late: 9 })
    expect(item(2)).toMatchObject({ status: 'ok', days_late: 2, supplier: 'ACME' })
    expect(item(3)).toMatchObject({ status: 'overdue', days_late: 11 })
    expect(item(4)).toMatchObject({ status: 'waiting', days_late: null })
    expect(item(5)).toMatchObject({ status: 'unknown', days_late: null })
  })

  it('kpis: 2 behind (400 THB), on time 50 %, 1 PR stuck, lead days', () => {
    expect(r.has_dates).toBe(true)
    expect(r.kpis).toEqual({
      items: 6, late_items: 2, late_amount: 400, on_time_pct: 50, pr_stuck: 1,
      lead_days: { mor_pr: 4, pr_po: 10, po_delivery: 25 },
    })
  })

  it('sort: overdue/late by days late desc, waiting by plan, ok, unknown', () => {
    expect(r.items.map(i => i.row)).toEqual([3, 1, 4, 2, 5, 6])
  })

  it('old batch rows (no date keys) → has_dates false, KPIs null', () => {
    const old = purchases([{ row: 1, element_code: 'MAT-STL', amount: 10, period: '2026-11' }], '2026-12-16')
    expect(old.has_dates).toBe(false)
    expect(old.kpis).toEqual({ items: 1, late_items: null, late_amount: null, on_time_pct: null, pr_stuck: null, lead_days: { mor_pr: null, pr_po: null, po_delivery: null } })
    expect(old.items[0]).toMatchObject({ status: 'unknown', supplier: null })
  })

  it('account = gl_account without ACC., else element_code', () => {
    const x = purchases([
      { row: 1, element_code: 'MAT-STL', gl_account: 'ACC.56521', amount: 1 },
      { row: 2, element_code: '56524', gl_account: '56524', amount: 1 },
      { row: 3, element_code: 'MAT-SEC', gl_account: null, amount: 1 },
    ], '2026-12-16')
    expect(x.items.map(i => [i.element_code, i.account])).toEqual([['MAT-STL', '56521'], ['56524', '56524'], ['MAT-SEC', 'MAT-SEC']])
  })

  it('nothing delivered → on_time null', () => {
    expect(purchases([{ ...base, row: 1, amount: 1, plan_delivery: '2026-12-20' }], '2026-12-16').kpis.on_time_pct).toBeNull()
  })
})
