import type { ProjectCostDetail, ProjectVersions, VersionElementRow } from '../../api/costs'
import { buildD3Rows } from './d3Rows'

const el = (o: Partial<ProjectCostDetail['by_element'][number]>): ProjectCostDetail['by_element'][number] => ({
  element_id: 1, code: 'MAT-STL', name: 'เหล็ก', category: 'MATERIAL', is_erection: false, estimate: 0, budget: 1000, actual: 0, purchase: 0, variance: 0, actual_periods: [], ...o,
})
const ver = (o: Partial<VersionElementRow>): VersionElementRow => ({
  element_id: 1, code: 'MAT-STL', name: 'เหล็ก', category: 'MATERIAL', v1: 1000, v1_qty: null, v1_uom: null, v1_unit_price: null, v3: 900, v3_qty: null, v3_source: 'V1',
  v4: 500, v4_qty: null, v4_unit_price: null, var_total: -500, var_price: null, var_design_qty: null, var_usage: null, split: 'AMOUNT_ONLY', flags: [], ...o,
})
const detail = (by_element: ProjectCostDetail['by_element'], complete: boolean) => ({ by_element, summary: { coverage: { complete } } }) as unknown as ProjectCostDetail
const versions = (by_element: VersionElementRow[]) => ({ by_element }) as unknown as ProjectVersions

describe('buildD3Rows', () => {
  it('chips: บัญชี / สั่งซื้อ / นอกงบ / ไม่มี', () => {
    const rows = buildD3Rows(detail([
      el({ element_id: 1, actual: 400 }),
      el({ element_id: 2, code: 'MAT-SEC', purchase: 300 }),
      el({ element_id: 3, code: 'LAB-DIR', category: 'LABOR', budget: 0, actual: 50 }),
      el({ element_id: 4, code: 'MAT-CON', budget: 0 }),
    ], true), versions([ver({ element_id: 1 }), ver({ element_id: 3, flags: ['NO_BUDGET'], v1: null, v3: null, var_total: null })]))
    expect(rows.map(r => r.chip.text)).toEqual(['บัญชี', 'สั่งซื้อ', 'นอกงบ', 'ไม่มี'])
  })

  it('variance: number only when complete; นอกงบ for NO_BUDGET; hidden otherwise', () => {
    const els = [el({ element_id: 1, actual: 400 }), el({ element_id: 3, code: 'LAB-DIR', budget: 0, actual: 50 })]
    const vs = versions([ver({ element_id: 1, var_total: -600 }), ver({ element_id: 3, flags: ['NO_BUDGET'], var_total: null })])
    const done = buildD3Rows(detail(els, true), vs)
    expect(done[0].variance).toEqual({ kind: 'value', value: -600 })
    expect(done[1].variance).toEqual({ kind: 'out' })
    const partial = buildD3Rows(detail(els, false), vs)
    expect(partial[0].variance).toEqual({ kind: 'hidden' })
    expect(partial[1].variance).toEqual({ kind: 'out' })
  })

  it('excludes revenue and keeps null versions as null (not 0)', () => {
    const rows = buildD3Rows(detail([el({ element_id: 9, code: 'REV-CTR', category: 'REVENUE' }), el({ element_id: 5, code: 'X' })], false), versions([]))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ v1: null, v3: null, v4: null })
  })
})
