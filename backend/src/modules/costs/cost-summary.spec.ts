import { emptyTotals, KindTotals, RollupKind } from './cost-rollup'
import { groupTotals, labourGroups, summarize, SummaryElement } from './cost-summary'

// Element codes/categories as seeded by migration 20261215100000_project_costing_level1 (+ LAB-OUT).
const EL: SummaryElement[] = [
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

// Same 0X225 cost-sheet budget as cost-versions.spec.ts (V1 23,597,094.45 + contract 25,250,000).
const BUDGET_0X225: Line[] = ([
  ['MAT-PLT', 1550786.96], ['MAT-STL', 7670184.28], ['MAT-SEC', 547093.74], ['MAT-PNT', 1232692.83],
  ['MAT-STL', 4660202.07], ['PRJ-INS', 61256.25], ['LOG-TRN', 104500], ['LOG-TRN', 768040], ['SUB-FAB', 24966.1],
  ['SUB-FAB', 3264092.49], ['SUB-FAB', 396358.48], ['SUB-PNT', 584791.2], ['SUB-PNT', 307863.51], ['ERC-LAB', 2280629.33],
  ['ENG-DES', 63813.01], ['PRJ-INS', 9500], ['LOG-TRN', 44100], ['ENG-DES', 22224.2], ['LOG-TRN', 4000], ['REV-CTR', 25250000],
] as [string, number][]).map(([c, a]) => ['BUDGET', c, a] as Line)
const ACTUAL_NOV: Line[] = [['ACTUAL', 'LAB-DIR', 325099.06], ['ACTUAL', 'MCH-ENR', 76650.1], ['ACTUAL', 'MCH-DEP', 113594.58]]
const PURCHASE_0X225: Line[] = [['PURCHASE', 'MAT-STL', 10487348.1], ['PURCHASE', 'MAT-SEC', 374383.8], ['PURCHASE', 'MAT-PNT', 352325]]
const NOV = ACTUAL_NOV.map(([, code, amount]) => ({ element_id: id(code), period: '2026-11', amount }))

describe('summarize — 0X225 (cost sheet budget, Nov actual, Material Progress PO value)', () => {
  const s = summarize(tree([...BUDGET_0X225, ...ACTUAL_NOV, ...PURCHASE_0X225]), EL, 0, NOV)

  it('actual / purchase / known cost and margins', () => {
    expect(s).toMatchObject({
      budget_cost: 23597094.45, actual_cost: 515343.74, purchase_cost: 11214056.9, known_cost: 11729400.64,
      contract_value: 25250000, budget_margin: 1652905.55, budget_margin_pct: 6.55, actual_margin: null,
    })
    expect(s).not.toHaveProperty('margin')
    expect(s).not.toHaveProperty('margin_pct')
  })

  it('coverage: incomplete, Nov only, budgeted elements with neither actual nor purchase listed', () => {
    expect(s.coverage).toEqual({
      budget_elements: 10, actual_elements: 3, purchase_only_elements: 3,
      budget_actual_elements: 0, budget_purchase_only_elements: 3,
      missing: ['MAT-PLT', 'SUB-FAB', 'SUB-PNT', 'LOG-TRN', 'ERC-LAB', 'ENG-DES', 'PRJ-INS'],
      actual_periods: ['2026-11'], actual_budget_pct: 0, complete: false,
    })
  })
})

describe('summarize — rules', () => {
  it('an element with ACTUAL 100 and PURCHASE 500 adds 100 to known cost', () => {
    const s = summarize(tree([['ACTUAL', 'MAT-STL', 100], ['PURCHASE', 'MAT-STL', 500], ['PURCHASE', 'MAT-SEC', 40]]), EL, 0)
    expect(s).toMatchObject({ actual_cost: 100, purchase_cost: 540, known_cost: 140 })
    expect(s.coverage).toMatchObject({ actual_elements: 1, purchase_only_elements: 1 })
  })

  it('revenue never counts as cost, actual or known', () => {
    const s = summarize(tree([['ACTUAL', 'REV-CTR', 999], ['PURCHASE', 'REV-CTR', 5], ['BUDGET', 'MAT-STL', 10]]), EL, 0)
    expect(s).toMatchObject({ actual_cost: 0, purchase_cost: 0, known_cost: 0, contract_value: 999 })
  })

  it('every budgeted element has actual → complete, actual_margin = contract − actual', () => {
    const s = summarize(tree([
      ['BUDGET', 'REV-CTR', 1000], ['BUDGET', 'MAT-STL', 600], ['BUDGET', 'SUB-FAB', 200],
      ['ACTUAL', 'MAT-STL', 650], ['ACTUAL', 'SUB-FAB', 180], ['ACTUAL', 'LAB-DIR', 30], ['PURCHASE', 'MAT-STL', 700],
    ]), EL, 0, [{ element_id: id('MAT-STL'), period: '2026-12', amount: 650 }, { element_id: id('SUB-FAB'), period: '2026-11', amount: 180 }])
    expect(s).toMatchObject({ actual_cost: 860, known_cost: 860, budget_margin: 200, budget_margin_pct: 20, actual_margin: 140 })
    expect(s.coverage).toMatchObject({ budget_elements: 2, actual_elements: 3, budget_actual_elements: 2, budget_purchase_only_elements: 0, missing: [], actual_budget_pct: 100, complete: true, actual_periods: ['2026-11', '2026-12'] })
  })

  it('no budget → not complete, no budget margin, no actual margin', () => {
    const s = summarize(tree([['ACTUAL', 'LAB-DIR', 50], ['BUDGET', 'REV-CTR', 1000]]), EL, 0)
    expect(s).toMatchObject({ budget_margin: null, budget_margin_pct: null, actual_margin: null })
    expect(s.coverage).toMatchObject({ budget_elements: 0, complete: false, actual_budget_pct: null })
  })

  it('no contract → no margins even when complete', () => {
    const s = summarize(tree([['BUDGET', 'MAT-STL', 10], ['ACTUAL', 'MAT-STL', 12]]), EL, 0)
    expect(s).toMatchObject({ budget_margin: null, actual_margin: null })
    expect(s.coverage.complete).toBe(true)
  })

  it('a token actual on the only budgeted element still counts as complete (interim rule)', () => {
    const s = summarize(tree([['BUDGET', 'MAT-STL', 1000000], ['ACTUAL', 'MAT-STL', 100]]), EL, 0)
    expect(s.coverage).toMatchObject({ budget_elements: 1, budget_actual_elements: 1, complete: true, actual_budget_pct: 100 })
  })

  it('budgeted subset invariant: budget_actual + budget_purchase_only + missing = budget_elements', () => {
    const fixtures: Line[][] = [
      [...BUDGET_0X225, ...ACTUAL_NOV, ...PURCHASE_0X225],
      [['BUDGET', 'MAT-STL', 600], ['BUDGET', 'SUB-FAB', 200], ['ACTUAL', 'MAT-STL', 650], ['ACTUAL', 'SUB-FAB', 180], ['ACTUAL', 'LAB-DIR', 30]],
      [['BUDGET', 'MAT-STL', 10], ['BUDGET', 'MAT-SEC', 10], ['BUDGET', 'LOG-TRN', 10], ['ACTUAL', 'MAT-STL', 5], ['PURCHASE', 'MAT-SEC', 7], ['PURCHASE', 'LAB-DIR', 3]],
      [['ACTUAL', 'LAB-DIR', 50]],
    ]
    for (const lines of fixtures) {
      const c = summarize(tree(lines), EL, 0).coverage
      expect(c.budget_actual_elements + c.budget_purchase_only_elements + c.missing.length).toBe(c.budget_elements)
    }
    const all = summarize(tree(fixtures[2]), EL, 0).coverage
    expect(all).toMatchObject({ budget_elements: 3, budget_actual_elements: 1, budget_purchase_only_elements: 1, missing: ['LOG-TRN'], actual_elements: 1, purchase_only_elements: 2 })
  })

  it('a period whose actual nets to zero is not an actual period', () => {
    const s = summarize(undefined, EL, 0, [{ element_id: 1, period: '2026-10', amount: 0 }, { element_id: 1, period: '2026-11', amount: 5 }])
    expect(s.coverage.actual_periods).toEqual(['2026-11'])
  })
})

describe('labourGroups', () => {
  it('Nov 740,268 on LAB-OUT → OUTSOURCE only, 3 groups in fixed order', () => {
    expect(labourGroups(tree([['ACTUAL', 'LAB-OUT', 740268]]), EL)).toEqual([
      { group: 'EMPLOYEE', budget: 0, actual: 0 },
      { group: 'OUTSOURCE', budget: 0, actual: 740268 },
      { group: 'SUBCONTRACT', budget: 0, actual: 0 },
    ])
  })

  it('0X225 budget: subcontract = SUB-FAB + SUB-PNT + ERC-LAB; employee = LAB-DIR + LAB-OT', () => {
    const g = labourGroups(tree([...BUDGET_0X225, ...ACTUAL_NOV, ['ACTUAL', 'LAB-OT', 10]]), EL)
    expect(g).toEqual([
      { group: 'EMPLOYEE', budget: 0, actual: 325109.06 },
      { group: 'OUTSOURCE', budget: 0, actual: 0 },
      { group: 'SUBCONTRACT', budget: 6858701.11, actual: 0 },
    ])
  })

  it('no lines → zeros', () => {
    expect(labourGroups(undefined, EL).map(g => g.actual)).toEqual([0, 0, 0])
  })
})

describe('labourGroups on account elements (match on group_code)', () => {
  // Same 0X225 subcontract budget after the account-code migration: 67210 + 67212 (BOF + BIF) → SUB-FAB,
  // 67213 → SUB-PNT, 67216 → ERC-LAB. LAB-OUT stays a placeholder (group = itself).
  const AC: SummaryElement[] = [
    { id: 1, code: '67210', category: 'SUBCON', group_code: 'SUB-FAB' }, { id: 2, code: '67212', category: 'SUBCON', group_code: 'SUB-FAB' },
    { id: 3, code: '67213', category: 'SUBCON', group_code: 'SUB-PNT' }, { id: 4, code: '67216', category: 'ERECTION', group_code: 'ERC-LAB' },
    { id: 5, code: 'LAB-OUT', category: 'LABOR', group_code: 'LAB-OUT' }, { id: 6, code: '67299', category: 'ENGINEERING', group_code: 'ENG-DES' },
  ]
  const t = (pairs: [number, number][]) => new Map(pairs.map(([id, b]) => [id, { ...emptyTotals(), BUDGET: b }]))
  it('numbers unchanged vs the old codes', () => {
    const g = labourGroups(t([[1, 24966.1], [2, 3264092.49 + 396358.48], [3, 584791.2 + 307863.51], [4, 2280629.33], [5, 7], [6, 99]]), AC)
    expect(g).toEqual([
      { group: 'EMPLOYEE', budget: 0, actual: 0 },
      { group: 'OUTSOURCE', budget: 7, actual: 0 },
      { group: 'SUBCONTRACT', budget: 6858701.11, actual: 0 },
    ])
  })
})

describe('groupTotals', () => {
  const elements = [{ id: 1, group_code: 'SUB-FAB' }, { id: 2, group_code: 'MAT-STL' }, { id: 3, group_code: null }]
  const groups = [
    { code: 'MAT-STL', name: 'steel', rollup: 'MATERIAL', seq: 10 }, { code: 'MAT-SEC', name: 'sec', rollup: 'MATERIAL', seq: 30 },
    { code: 'PLT-BIF', name: 'BIF', rollup: 'PLANT', seq: 125 }, { code: 'SUB-FAB', name: 'fab', rollup: 'SUBCON', seq: 130 },
  ]
  const subs = [
    { element_id: 1, code: 'BOF', name: 'นอก', group_code: null }, { element_id: 1, code: 'BIF', name: 'ใน', group_code: 'PLT-BIF' },
    { element_id: 2, code: 'SHP', name: 'shape', group_code: null }, { element_id: 2, code: 'ACC', name: 'acc', group_code: 'MAT-SEC' },
  ]
  const kindOf = new Map([[10, 'BUDGET'], [11, 'BUDGET'], [20, 'PURCHASE'], [30, 'OUTPUT']])
  const lines = [
    { batch_id: 10, element_id: 1, sub_code: 'BOF', amount: 3264092.49 },
    { batch_id: 10, element_id: 1, sub_code: 'BIF', amount: 396358.48 },
    { batch_id: 20, element_id: 1, sub_code: null, amount: 3224000 }, // Oracle PO line: no BIF/BOF marker
    { batch_id: 10, element_id: 2, sub_code: 'SHP', amount: 7670184.28 },
    { batch_id: 10, element_id: 2, sub_code: 'ACC', amount: 547093.74 },
    { batch_id: 11, element_id: 2, sub_code: 'SHP', amount: 999 }, // not counting
    { batch_id: 10, element_id: 3, sub_code: null, amount: 5 },
  ]
  const g = groupTotals({ lines, kindOf, counting: new Set([10, 20]), elements, groups, subs })

  it('subs per element in dictionary order, null sub as "ไม่ระบุ" when mixed', () => {
    expect(g.subsOf(1)).toEqual([
      { sub_code: 'BOF', name: 'นอก', group_code: 'SUB-FAB', estimate: 0, budget: 3264092.49, actual: 0, purchase: 0 },
      { sub_code: 'BIF', name: 'ใน', group_code: 'PLT-BIF', estimate: 0, budget: 396358.48, actual: 0, purchase: 0 },
      { sub_code: null, name: 'ไม่ระบุ', group_code: 'SUB-FAB', estimate: 0, budget: 0, actual: 0, purchase: 3224000 },
    ])
    expect(g.subsOf(2).map(s => [s.sub_code, s.budget])).toEqual([['SHP', 7670184.28], ['ACC', 547093.74]])
  })

  it('subs [] when every line has no sub-code', () => {
    expect(g.subsOf(3)).toEqual([])
    expect(g.subsOf(99)).toEqual([])
  })

  it('by_group: sub group overrides element group; ordered by group seq; ungrouped last', () => {
    expect(g.byGroup.map(x => [x.group_code, x.rollup, x.budget, x.purchase])).toEqual([
      ['MAT-STL', 'MATERIAL', 7670184.28, 0], ['MAT-SEC', 'MATERIAL', 547093.74, 0], ['PLT-BIF', 'PLANT', 396358.48, 0],
      ['SUB-FAB', 'SUBCON', 3264092.49, 3224000], [null, null, 5, 0],
    ])
    expect(g.byGroup[4].name).toBe('ไม่ระบุกลุ่ม')
  })
})
