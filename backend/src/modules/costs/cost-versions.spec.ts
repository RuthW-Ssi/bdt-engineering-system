import { bomPlateNet, computeVersions, VersionElement, VersionLine, VersionsInput } from './cost-versions'
import { effectiveQty } from '../projects/progress-shared'

// Element ids/codes/categories as seeded by migration 20261215100000_project_costing_level1.
const EL: VersionElement[] = [
  ['MAT-STL', 'MATERIAL'], ['56515', 'MATERIAL'], ['MAT-SEC', 'MATERIAL'], ['MAT-PNT', 'MATERIAL'],
  ['LAB-DIR', 'LABOR'], ['MCH-ENR', 'MACHINE'], ['MCH-DEP', 'MACHINE'], ['SUB-FAB', 'SUBCON'], ['SUB-PNT', 'SUBCON'],
  ['LOG-TRN', 'LOGISTICS'], ['ERC-LAB', 'ERECTION'], ['ENG-DES', 'ENGINEERING'], ['PRJ-INS', 'PROJECT'], ['REV-CTR', 'REVENUE'],
].map(([code, category], i) => ({ id: i + 1, code, name: code, category }))
const id = (code: string) => EL.find(e => e.code === code)!.id
const B = (code: string, amount: number, qty: number | null = null, uom: string | null = null): VersionLine => ({ kind: 'BUDGET', element_id: id(code), qty, uom, amount })
const A = (code: string, amount: number, qty: number | null = null, uom: string | null = null): VersionLine => ({ kind: 'ACTUAL', element_id: id(code), qty, uom, amount })
const input = (over: Partial<VersionsInput>): VersionsInput => ({
  elements: EL, lines: [], hasBudget: true, planLossPct: 8, bom: null, nested: null, actualByZone: [], zones: [], ...over,
})

// Real data: budget-v1-0X225-from-cost-sheet.xlsx (20 lines incl. revenue) + actual-2026-11-from-accounting.xlsx.
const BUDGET_0X225 = [
  B('56515', 1550786.96, 66110.173, 'kg'), B('MAT-STL', 7670184.28), B('MAT-SEC', 547093.74), B('MAT-PNT', 1232692.83),
  B('MAT-STL', 4660202.07), B('PRJ-INS', 61256.25), B('LOG-TRN', 104500), B('LOG-TRN', 768040), B('SUB-FAB', 24966.1),
  B('SUB-FAB', 3264092.49), B('SUB-FAB', 396358.48), B('SUB-PNT', 584791.2), B('SUB-PNT', 307863.51), B('ERC-LAB', 2280629.33),
  B('ENG-DES', 63813.01), B('PRJ-INS', 9500), B('LOG-TRN', 44100), B('ENG-DES', 22224.2), B('LOG-TRN', 4000), B('REV-CTR', 25250000),
]
const ACTUAL_NOV = {
  '0X224': [A('MCH-ENR', 68150.05), A('MCH-DEP', 100997.62), A('LAB-DIR', 289047.5)],
  '0X225': [A('MCH-ENR', 76650.1), A('MCH-DEP', 113594.58), A('LAB-DIR', 325099.06)],
  '0X230': [A('MCH-ENR', 29736.26), A('MCH-DEP', 44068.8), A('LAB-DIR', 126121.56)],
}

describe('computeVersions — 0X225 real data (V1 cost sheet, Nov actual)', () => {
  const out = computeVersions(input({ lines: [...BUDGET_0X225, ...ACTUAL_NOV['0X225']] }))
  const row = (code: string) => out.by_element.find(r => r.code === code)!

  it('totals', () => {
    expect(out.totals).toMatchObject({
      v1: 23597094.45, v3: 23597094.45, v4: 515343.74, v4_minus_v1: -23081750.71, v3_minus_v1: 0,
      budget_used_pct: 2.18, split_explained: 0, unreconciled: -23081750.71,
    })
  })

  it('13 element rows, revenue left out, all AMOUNT_ONLY', () => {
    expect(out.by_element).toHaveLength(13)
    expect(out.by_element.find(r => r.code === 'REV-CTR')).toBeUndefined()
    expect(out.by_element.every(r => r.split === 'AMOUNT_ONLY')).toBe(true)
  })

  it('per element', () => {
    expect(row('MAT-STL').v1).toBe(12330386.35)
    expect(row('SUB-FAB').v1).toBe(3685417.07)
    expect(row('LOG-TRN').v1).toBe(920640)
    expect(row('LAB-DIR')).toMatchObject({ v1: 0, v4: 325099.06, var_total: 325099.06, flags: ['NO_BUDGET'], var_price: null })
    expect(row('MCH-ENR')).toMatchObject({ v4: 76650.1, flags: ['NO_BUDGET'] })
    expect(row('MCH-DEP')).toMatchObject({ v4: 113594.58, flags: ['NO_BUDGET'] })
    expect(row('56515')).toMatchObject({ v1: 1550786.96, v1_qty: 66110.17, v1_uom: 'kg', v1_unit_price: 23.46, v3_source: 'V1', v4: 0, flags: [] })
    expect(out.plate).toMatchObject({ v1_kg: 66110.17, price_thb_per_kg: 23.46, v3_kg: null, bom_parts: 0 })
  })
})

describe('computeVersions — projects without a budget', () => {
  it.each([['0X224', 458195.17], ['0X230', 199926.62]] as const)('%s: v1 null, no variance, v4 %d', (code, v4) => {
    const out = computeVersions(input({ lines: ACTUAL_NOV[code], hasBudget: false }))
    expect(out.totals).toMatchObject({ v1: null, v3: null, v4, v4_minus_v1: null, budget_used_pct: null, unreconciled: null })
    expect(out.by_element.every(r => r.v1 === null && r.var_total === null && r.flags[0] === 'NO_BUDGET')).toBe(true)
    expect(out.plate).toBeNull()
  })
})

describe('computeVersions — plate V3 from BOM and usage from nesting', () => {
  const bom = { net_kg: 1045, parts: 3, parts_no_weight: 1, by_zone: new Map([[5, 1045]]) }
  const out = computeVersions(input({
    lines: [B('56515', 20000, 1000, 'kg')], planLossPct: 5, bom,
    nested: { net_kg: 475, gross_kg: 520, plates: 4 }, zones: [{ id: 5, code: 'Z1', label: 'Zone 1' }],
  }))

  it('V3 = BOM net ÷ (1 − loss) × V1 price; design variance', () => {
    expect(out.plate).toMatchObject({
      v1_kg: 1000, price_thb_per_kg: 20, bom_net_kg: 1045, bom_parts: 3, bom_parts_no_weight: 1,
      v3_kg: 1100, v3_thb: 22000, design_var_kg: 100, design_var_thb: 2000,
    })
    expect(out.by_element[0]).toMatchObject({ code: '56515', v3: 22000, v3_qty: 1100, v3_source: 'BOM' })
    expect(out.totals.v3_minus_v1).toBe(2000)
  })

  it('rows carry the element group (null when the element has none)', () => {
    const els = [{ id: 1, code: '56515', name: 'Plate Usage', category: 'MATERIAL', group_code: 'MAT-PLT' }]
    const o = computeVersions(input({ elements: els, lines: [{ kind: 'BUDGET', element_id: 1, qty: null, uom: null, amount: 5 }] }))
    expect(o.by_element[0]).toMatchObject({ code: '56515', group_code: 'MAT-PLT' })
    expect(out.by_element[0].group_code).toBeNull()
  })

  it('usage on the nested portion only; not added to V4 money', () => {
    expect(out.plate).toMatchObject({ nested_net_kg: 475, nested_gross_kg: 520, nested_planned_kg: 500, usage_var_kg: 20, usage_var_thb: 400, coverage_pct: 45.45 })
    expect(out.totals.v4).toBe(0)
  })

  it('per zone', () => {
    expect(out.plate!.by_zone).toEqual([{ zone_id: 5, code: 'Z1', label: 'Zone 1', bom_net_kg: 1045, v3_kg: 1100, v3_thb: 22000 }])
    expect(out.by_zone).toEqual([{ zone_id: 5, code: 'Z1', label: 'Zone 1', v3_plate_thb: 22000, v4: 0 }])
  })

  it('no BOM parts → V3 = V1', () => {
    const o = computeVersions(input({ lines: [B('56515', 20000, 1000, 'kg')], bom: { net_kg: 0, parts: 0, parts_no_weight: 0, by_zone: new Map() } }))
    expect(o.by_element[0]).toMatchObject({ v3: 20000, v3_qty: 1000, v3_source: 'V1' })
    expect(o.plate!.v3_kg).toBeNull()
  })
})

describe('computeVersions — variance split', () => {
  const v1 = B('56515', 20000, 1000, 'kg')
  const v4 = A('56515', 24200, 1100, 'กก.')

  it('FULL with V3: design + usage + price = v4 − v1', () => {
    const bom = { net_kg: 1050 * 0.95, parts: 1, parts_no_weight: 0, by_zone: new Map([[1, 1050 * 0.95]]) }
    const out = computeVersions(input({ lines: [v1, v4], planLossPct: 5, bom }))
    expect(out.by_element[0]).toMatchObject({ split: 'FULL', var_total: 4200, var_design_qty: 1000, var_usage: 1000, var_price: 2200, v4_unit_price: 22, flags: [] })
    expect(out.totals).toMatchObject({ v4_minus_v1: 4200, split_explained: 4200, unreconciled: 0 })
  })

  it('FULL without V3: qty variance goes to usage, design null', () => {
    const out = computeVersions(input({ lines: [v1, v4] }))
    expect(out.by_element[0]).toMatchObject({ split: 'FULL', var_design_qty: null, var_usage: 2000, var_price: 2200, v3_source: 'V1' })
    expect(out.totals.unreconciled).toBe(0)
  })

  it('uom mismatch or a line without qty → AMOUNT_ONLY', () => {
    const mism = computeVersions(input({ lines: [B('MAT-STL', 100, 10, 'kg'), A('MAT-STL', 120, 2, 'pcs')] }))
    expect(mism.by_element[0]).toMatchObject({ split: 'AMOUNT_ONLY', var_total: 20, var_price: null, var_usage: null, flags: ['NO_QTY'] })
    const missing = computeVersions(input({ lines: [B('MAT-STL', 100, 10, 'kg'), A('MAT-STL', 60, 5, 'kg'), A('MAT-STL', 60)] }))
    expect(missing.by_element[0]).toMatchObject({ split: 'AMOUNT_ONLY', v4_qty: null, flags: ['NO_QTY'] })
    expect(missing.totals).toMatchObject({ split_explained: 0, unreconciled: 20 })
  })

  it('parts sum to the satang with awkward numbers', () => {
    const out = computeVersions(input({ lines: [B('MAT-STL', 1000.01, 3, 'kg'), A('MAT-STL', 1234.57, 7, 'kg')] }))
    const r = out.by_element[0]
    expect(Math.round(((r.var_price ?? 0) + (r.var_usage ?? 0)) * 100)).toBe(Math.round(r.var_total! * 100))
  })
})

describe('bomPlateNet', () => {
  const link = (over: Partial<Parameters<typeof bomPlateNet>[0][number]>) => ({
    part_id: 1, part_mark: 'A1-P1', profile: 'PL10*200', weight_kg: 2.5, link_qty: 4, asm_qty: 3, zone_id: 7, ...over,
  })

  it('assembly qty × link qty × piece weight, each once; PX/LPX and non-PL out; null weights counted', () => {
    const r = bomPlateNet([
      link({}), // 3 × 4 × 2.5 = 30
      link({ part_id: 2, asm_qty: null as unknown as number, link_qty: 2, weight_kg: 1 }), // null asm qty → 1 → 2
      link({ part_id: 3, part_mark: 'A1-PX1' }), link({ part_id: 4, part_mark: 'LPX2' }),
      link({ part_id: 5, profile: 'H200*100' }), link({ part_id: 6, weight_kg: null }),
      link({ part_id: 1, zone_id: 8, asm_qty: 1, link_qty: 1 }), // same part in another assembly/zone → 2.5
    ], effectiveQty)
    expect(r.net_kg).toBeCloseTo(34.5, 6)
    expect(r.parts).toBe(3)
    expect(r.parts_no_weight).toBe(1)
    expect([...r.by_zone]).toEqual([[7, 32], [8, 2.5]])
  })
})
