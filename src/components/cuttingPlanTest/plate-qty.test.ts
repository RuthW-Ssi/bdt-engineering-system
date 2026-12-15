import { describe, expect, it } from 'vitest'
import { applyBom, bomRevLabel, markKey } from './plate-qty'
import type { PlateBomRow, PlatePart } from '../../api/cutting-plan-plate-test'

const part = (mark: string, grade: string | null, t: number, qty: number): PlatePart => ({
  mark, file: `${mark}.nc1`, grade, profile: `PL${t}`, thicknessMm: t, lengthMm: 300, widthMm: 100, qty, unitWeightKgM2: t * 7.85,
  areaM2: 0.03, netAreaM2: 0.03, weightKg: 0.03 * t * 7.85, cutLengthMm: 800, holes: [], cutouts: 0, geometry: { outer: [], inner: [], holes: [] },
})
const row = (mark: string, qty: number, grade: string | null = 'SS400', thicknessMm: number | null = 10): PlateBomRow => ({ mark, profile: `PL${thicknessMm}`, grade, thicknessMm, qty })

describe('applyBom', () => {
  it('AC1: each mark takes its BOM quantity and the group pieces follow', () => {
    const r = applyBom([part('A-1', 'SS400', 10, 2), part('A-2', 'SS400', 10, 5)], [row('A-1', 4), row('A-2', 5)])
    expect(r.parts.map(p => [p.qty, p.ncQty, p.bomQty])).toEqual([[4, 2, 4], [5, 5, 5]])
    expect(r.groups).toHaveLength(1)
    expect(r.groups[0]).toMatchObject({ parts: 2, pieces: 9 })
    expect(r.groups[0].areaM2).toBeCloseTo(0.27)
  })
  it('AC2: a quantity that differs is a warning with both quantities, the BOM quantity is used', () => {
    const r = applyBom([part('A-1', 'SS400', 10, 2)], [row('A-1', 4)])
    expect(r.warnings).toEqual([{ kind: 'qty', mark: 'A-1', ncQty: 2, bomQty: 4 }])
    expect(r.parts[0].qty).toBe(4)
  })
  it('AC3: a BOM mark with no NC file is a warning, not a part and not in the groups', () => {
    const r = applyBom([part('A-1', 'SS400', 10, 2)], [row('A-1', 2), row('A-18', 2)])
    expect(r.warnings).toEqual([{ kind: 'noNc', mark: 'A-18', bomQty: 2 }])
    expect(r.parts).toHaveLength(1)
    expect(r.groups[0].pieces).toBe(2)
  })
  it('AC4: an NC part not in the BOM keeps its NC quantity and is a warning', () => {
    const r = applyBom([part('A-1', 'SS400', 10, 2), part('A-17', 'SS400', 10, 8)], [row('A-1', 2)])
    expect(r.warnings).toEqual([{ kind: 'notInBom', mark: 'A-17', ncQty: 8 }])
    expect(r.parts[1]).toMatchObject({ qty: 8, bomQty: null })
    expect(r.groups[0].pieces).toBe(10)
  })
  it('AC5/AC6: a mark the server summed from several BOM rows (sub-zones) is one row; its summed quantity is nested, and equal to NC1 it warns about nothing', () => {
    const same = applyBom([part('A-1', 'SS400', 10, 7)], [row('A-1', 7)])
    expect(same.warnings).toEqual([])
    expect(same.parts[0]).toMatchObject({ qty: 7, ncQty: 7, bomQty: 7 })
    expect(same.groups[0]).toMatchObject({ parts: 1, pieces: 7 })
    const diff = applyBom([part('A-1', 'SS400', 10, 4)], [row('A-1', 7)]) // the NC1 file has only one of the two rows' quantity
    expect(diff.warnings).toEqual([{ kind: 'qty', mark: 'A-1', ncQty: 4, bomQty: 7 }])
    expect(diff.groups[0].pieces).toBe(7)
  })
  it('the match ignores case and spaces: "sp - 1" = "SP-1"', () => {
    expect(markKey('sp - 1')).toBe(markKey('SP-1'))
    const r = applyBom([part('SP-1', 'SS400', 10, 2)], [row('sp - 1', 3)])
    expect(r.parts[0].qty).toBe(3)
    expect(r.warnings.map(w => w.kind)).toEqual(['qty'])
  })
  it('marks that differ by more than case and spaces do not match: "SYN--p1" is not "SYN-p1"', () => {
    expect(markKey('SYN--p1')).not.toBe(markKey('SYN-p1'))
    const r = applyBom([part('SYN-p1', 'SS400', 10, 2)], [row('SYN--p1', 2)])
    expect(r.warnings.map(w => w.kind).sort()).toEqual(['noNc', 'notInBom'])
    expect(r.parts[0]).toMatchObject({ qty: 2, bomQty: null })
  })
  it('AC9: grade or thickness that differs is a warning, the NC1 values stand', () => {
    const r = applyBom([part('A-5', 'hy370 ', 8, 2), part('A-6', 'SS400', 10, 2)], [row('A-5', 2, 'SS400', 10), row('A-6', 2, null, null)])
    expect(r.warnings).toEqual([{ kind: 'gradeThickness', mark: 'A-5', nc: { grade: 'hy370 ', thicknessMm: 8 }, bom: { grade: 'SS400', thicknessMm: 10 } }])
    expect(r.parts[0]).toMatchObject({ grade: 'hy370 ', thicknessMm: 8 })
  })
  it('same grade in another case or with spaces, and a blank BOM thickness: no warning', () => {
    expect(applyBom([part('A-1', 'SS400', 10, 2)], [row('A-1', 2, ' ss400 ', null)]).warnings).toEqual([])
  })
  it('a part with no weight makes its group weight null (shows "-"), not counted as 0; other groups keep theirs', () => {
    const noWeight = (w: unknown) => ({ ...part('A-2', 'SS400', 10, 2), weightKg: w as number }) // what JSON can send: null for NaN/Infinity
    for (const w of [null, NaN, Infinity, undefined]) {
      const r = applyBom([part('A-1', 'SS400', 10, 2), noWeight(w), part('B-1', 'SS400', 12, 1)], [row('A-1', 2), row('A-2', 3), row('B-1', 1, 'SS400', 12)])
      expect(r.groups.map(g => [g.thicknessMm, g.pieces, g.weightKg])).toEqual([[10, 5, null], [12, 1, 0.03 * 12 * 7.85]])
      expect(r.groups[0].areaM2).toBeCloseTo(0.15) // area still adds up
    }
  })
  it('no BOM: NC quantities, no warnings; warnings come in natural mark order', () => {
    expect(applyBom([part('A-1', 'SS400', 10, 2)], null)).toMatchObject({ warnings: [], parts: [{ qty: 2, bomQty: null }] })
    const r = applyBom([part('px10', 'SS400', 10, 1), part('px2', 'SS400', 10, 1)], [])
    expect(r.warnings.map(w => w.mark)).toEqual(['px2', 'px10'])
  })
})

// CPP-ST-037: no NC1 mark in the zone's BOM = the zone is probably wrong. Synthetic marks only.
describe('applyBom noMatch (CPP-ST-037)', () => {
  const nc = [part('SYN-1', 'SS400', 10, 2), part('SYN-2', 'SS400', 10, 3)]
  it('BOM plate rows and NC1 parts, not one mark matched: noMatch; quantities stay NC1', () => {
    const r = applyBom(nc, [row('OTHER-1', 5), row('OTHER-2', 1)])
    expect(r.noMatch).toBe(true)
    expect(r.parts.map(p => p.qty)).toEqual([2, 3])
  })
  it('one mark matched (case and spaces ignored), no BOM, a BOM with no plate rows, or no NC1 part: no noMatch', () => {
    expect(applyBom(nc, [row('syn - 2', 3), row('OTHER-1', 5)]).noMatch).toBe(false)
    expect(applyBom(nc, null).noMatch).toBe(false)
    expect(applyBom(nc, []).noMatch).toBe(false)
    expect(applyBom([], [row('OTHER-1', 5)]).noMatch).toBe(false)
  })
})

describe('bomRevLabel', () => {
  it('one upload, Main + Acc uploads (separate mode), sub-zones', () => {
    expect(bomRevLabel([{ subZone: null, revision: 3 }])).toBe('BOM rev 3')
    expect(bomRevLabel([{ subZone: null, revision: 3 }, { subZone: null, revision: 4 }])).toBe('BOM rev 3, 4')
    expect(bomRevLabel([{ subZone: 'SZ-A', revision: 2 }, { subZone: 'SZ-B', revision: 4 }, { subZone: null, revision: 1 }])).toBe('BOM rev 2 (SZ-A) · rev 4 (SZ-B) · rev 1 (zone)')
  })
})
