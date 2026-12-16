import { describe, expect, it } from 'vitest'
import { defaultSortQty, lineMissing, lineStandings, sortQtyError } from './kitLabels'
import type { KitLine } from '../../api/pp-kits'

describe('kit labels', () => {
  it('words where the missing pieces stand, with their COs', () => {
    const tag = (co_code: string, co_status: KitLine['tags'][number]['co_status']) => ({ tag_id: 1, qty: 1, qty_sorted: 0, co_id: 1, co_code, co_status, cuttingplan_number: 'N', seq: 1 })
    const line: KitLine = {
      key: 'P1', mark: 'P1', profile: 'PL12', qty_per_set: 10, demand: 10, sorted: 2, cut: 3, issued: 1, reserved: 1, waiting_plate: 2, not_nested: 3,
      tags: [tag('CO-000001', 'CUT'), tag('CO-000002', 'ISSUED'), tag('CO-000003', 'DRAFT'), tag('CO-000004', 'DRAFT')],
    }
    expect(lineMissing(line)).toBe(8)
    expect(lineStandings(line)).toEqual([
      '1 cut, waiting to be sorted (CO-000001)', '1 on issued plate (CO-000002)', '1 on reserved plate',
      '2 waiting for plate (CO-000003, CO-000004)', '3 not nested',
    ])
  })
  it('defaults the sorted qty to the tag qty until something was recorded', () => {
    expect(defaultSortQty(5, 0)).toBe(5)
    expect(defaultSortQty(5, 3)).toBe(3)
  })
  it('keeps the sorted qty within 0..qty', () => {
    expect(sortQtyError(0, 5)).toBeNull()
    expect(sortQtyError(5, 5)).toBeNull()
    expect(sortQtyError(6, 5)).not.toBeNull()
    expect(sortQtyError(-1, 5)).not.toBeNull()
    expect(sortQtyError(1.5, 5)).not.toBeNull()
  })
})
