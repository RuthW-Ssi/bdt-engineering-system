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

import { acceptableAssemblies, apiErrorText, defaultIssueSets, issueSetsError, maxIssueSets, reasonError, setsText, STAGE_STATUS_LABEL } from './kitLabels'
import { STAGE_STATUSES } from '../../api/pp-kits'

describe('P2 kit stage rules', () => {
  const kit = (over: Partial<Parameters<typeof maxIssueSets>[0]> = {}) => ({ status: 'READY' as const, sets_total: 10, sets_issued: 2, sets_ready: 3, ...over })
  it('labels every stage status', () => {
    for (const s of STAGE_STATUSES) expect(STAGE_STATUS_LABEL[s]).toBeTruthy()
    expect(STAGE_STATUS_LABEL.ISSUED_PARTIAL).toBe('Partly issued')
  })
  it('words the sets cell, dash when the kit is N/A', () => {
    expect(setsText(kit())).toBe('3 ready · 2/10 issued')
    expect(setsText(kit({ status: 'NA' }))).toBe('-')
    expect(setsText({ ...kit({ status: 'CUT', sets_ready: 1 }), sets_qc_hold: 2 })).toBe('1 ready · 2/10 issued · 2 waiting QC 100%')
    expect(setsText({ ...kit(), sets_qc_hold: 0 })).toBe('3 ready · 2/10 issued')
  })
  it('max issue is ready sets, capped by what is left, 0 when N/A', () => {
    expect(maxIssueSets(kit())).toBe(3)
    expect(maxIssueSets(kit({ sets_ready: 9, sets_issued: 8 }))).toBe(2)
    expect(maxIssueSets(kit({ status: 'NA' }))).toBe(0)
    expect(maxIssueSets(kit({ sets_ready: 0 }))).toBe(0)
  })
  it('dialog opens at 1 set, or 0 when nothing is ready', () => {
    expect(defaultIssueSets(3)).toBe(1)
    expect(defaultIssueSets(0)).toBe(0)
  })
  it('validates whole sets within 1..max', () => {
    expect(issueSetsError(1, 3)).toBeNull()
    expect(issueSetsError(3, 3)).toBeNull()
    expect(issueSetsError(4, 3)).toMatch(/At most 3/)
    expect(issueSetsError(0, 3)).toMatch(/whole number/)
    expect(issueSetsError(1.5, 3)).toMatch(/whole number/)
    expect(issueSetsError(1, 0)).toMatch(/No set is ready/)
  })
  it('sorted qty cannot drop below what kits already took', () => {
    expect(sortQtyError(2, 5, 3)).toBe('Must be between 3 and 5')
    expect(sortQtyError(3, 5, 3)).toBeNull()
  })
  it('shows backend 409 messages as they are', () => {
    const e = { response: { data: { message: 'Only 1 set(s) of Kit-BU are ready' } } }
    expect(apiErrorText(e)).toBe('Only 1 set(s) of Kit-BU are ready')
    expect(apiErrorText({ response: { data: { message: ['a', 'b'] } } })).toBe('a, b')
    expect(apiErrorText(new Error('x'), 'fallback')).toBe('fallback')
  })
  it('accepts only high-confidence assemblies with no stored role and no issued Kit-BU', () => {
    const a = (confidence: string, confirmed: boolean, locked: boolean) => ({ confidence, confirmed, locked })
    expect(acceptableAssemblies([a('high', false, false), a('low', false, false), a('high', true, false), a('high', false, true)])).toHaveLength(1)
  })
  it('void / scrap reason needs 3..200 characters', () => {
    expect(reasonError('  ab ')).toMatch(/3 characters/)
    expect(reasonError('wrong set')).toBeNull()
    expect(reasonError('x'.repeat(201))).toMatch(/too long/)
  })
})
