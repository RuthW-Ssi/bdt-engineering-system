import { describe, expect, it } from 'vitest'
import type { PlateNestResult, PlateSpGroup, PlateSpUploadData } from '../../api/cutting-plan-plate-test'
import { combineUploads, compareRuns, duplicateMarks, pickStockSizes, spSizesOf, verdictOf } from './plateCompare'
import type { OurRun } from './plateCompare'

// Made-up values only (CPP-D-12). Our group: 2 plates 1,500 x 6,000 (9 m² each), parts 14.5 m², 2 x 0.9 m² of kept remnants.
const rule = { minShortMm: 106, minLongMm: 1000 }
const ourResult = (over: Partial<PlateNestResult> = {}, marks = [{ mark: 'P-1', qty: 10 }]): PlateNestResult => ({
  grade: 'TG1', thicknessMm: 8, spacingMm: 10, marginMm: 10, kerfMm: 2,
  parts: marks.map(m => ({ ...m, netAreaM2: 1, box: { minX: 0, minY: 0, sizeX: 1, sizeY: 1 } })),
  plates: [{
    no: 1, widthMm: 1500, lengthMm: 6000, repeat: 2, pieces: 5, plateAreaM2: 9, netAreaM2: 7.25, nestingPct: 80, usedLengthMm: 5000,
    marks: [{ mark: 'P-1', pcs: 5 }], placements: [],
    leftover: { remnants: [{ no: 1 }], cuts: [], remnantAreaM2: 0.9, remnantKg: 0, scrapAreaM2: 0, scrapKg: 0, kgPerM2: 62.8, cutMm: 0 },
  }],
  totals: { plates: 2, pieces: 10, plateAreaM2: 18, netAreaM2: 14.5, nestingPct: 80, stockMix: [] },
  tooBig: [], unplaced: [], cutShort: false, ...over,
} as never)
const run = (over: Partial<PlateNestResult> = {}, marks?: { mark: string; qty: number }[]): OurRun => ({ grade: 'TG1', thicknessMm: 8, result: ourResult(over, marks) })

const spPlate = (count: number, nestAreaM2: number, pct: number, cut: number | null) => ({ widthMm: 1500, lengthMm: 6000, count, nestAreaM2, nestingPct: pct, cutLengthMm: cut, technology: 'Plasma' })
const up = (id: number, g: Partial<PlateSpGroup>): PlateSpUploadData => ({ id, groups: [{ grade: 'tg 1', thicknessMm: 8, plates: [], marks: [], remnants: [], ...g }] })
// upload A: 2 plates, cut length known; upload B: 1 plate, no cut length
const A = up(1, { plates: [spPlate(2, 8, 80, 30000)], marks: [{ mark: 'p-1', nested: 6 }], remnants: [{ widthMm: 400, lengthMm: 1500, areaM2: 0.6, count: 1 }, { widthMm: 100, lengthMm: 500, areaM2: 0.05, count: 3 }] })
const B = up(2, { plates: [spPlate(1, 8, 75, null)], marks: [{ mark: 'P-1', nested: 4 }] })

describe('plateCompare (CPP-ST-034)', () => {
  it('combines two uploads per group: plates, marks summed, remnants; grades join upper case without spaces', () => {
    const g = combineUploads([A, B])
    expect(g).toHaveLength(1)
    expect(g[0].plates).toHaveLength(2)
    expect(g[0].marks.map(m => m.nested)).toEqual([6, 4])
    expect(g[0].remnants).toHaveLength(2)
  })

  it('worked comparison, Most parts: plate area 18.00 vs 27.00 m² -> win; the SP figures add up to the plate area', () => {
    const c = compareRuns('most-parts', [run()], [A, B], rule)
    const g = c.groups[0]
    expect(g.sp.plates).toBe(3)
    expect(g.sp.plateAreaM2).toBeCloseTo(27, 6)
    expect(g.sp.partsM2).toBeCloseTo(8 * 0.8 * 2 + 8 * 0.75, 6) // 18.8
    expect(g.sp.remnantsM2).toBeCloseTo(0.6, 6) // the 100 x 500 pieces are under the minimum
    expect(g.sp.movedPieces).toBe(3)
    expect(g.sp.lossM2).toBeNull() // upload B has no cut length
    expect(g.sp.scrapM2).toBeNull()
    expect(g.ours.scrapLossM2).toBeCloseTo(1.7, 6)
    expect(g.oursDeciding).toBe(18)
    expect(g.spDeciding).toBeCloseTo(27, 6)
    expect(g.verdict).toBe('win')
    expect(c.total).toMatchObject({ ours: 18, groups: 1, verdict: 'win' })
    expect(c.movedPieces).toBe(3)
  })

  it('worked comparison, Most parts + remnants: Scrap + Loss 1.70 vs 7.60 m² on the same formula; present although SP Loss is not reported', () => {
    const c = compareRuns('parts-offcut', [run()], [A, B], rule)
    const g = c.groups[0]
    expect(g.oursDeciding).toBeCloseTo(18 - 14.5 - 1.8, 6)
    expect(g.spDeciding).toBeCloseTo(27 - 18.8 - 0.6, 6)
    expect(g.sp.lossM2).toBeNull()
    expect(g.verdict).toBe('win')
    expect(c.total).toMatchObject({ groups: 1, verdict: 'win' })
  })

  it('SP Loss = cut length x kerf when every plate has one; Scrap = plate - Parts - Remnants - Loss', () => {
    const c = compareRuns('most-parts', [run()], [A], rule)
    const sp = c.groups[0].sp
    expect(sp.lossM2).toBeCloseTo((30000 * 2 * 2) / 1e6, 9) // 0.12
    expect(sp.plateAreaM2).toBeCloseTo(sp.partsM2 + sp.remnantsM2 + (sp.scrapM2 as number) + (sp.lossM2 as number), 9)
  })

  it('remnant filter: short side and long side both at least the minimum; the others are counted as moved', () => {
    const g: PlateSpUploadData = up(3, { plates: [spPlate(1, 8, 80, null)], marks: [{ mark: 'P-1', nested: 10 }], remnants: [
      { widthMm: 106, lengthMm: 1000, areaM2: 0.1, count: 2 }, // exactly the minimum: counted
      { widthMm: 105, lengthMm: 1000, areaM2: 0.1, count: 1 }, // short side under
      { widthMm: 200, lengthMm: 999, areaM2: 0.2, count: 4 }, // long side under
    ] })
    const sp = compareRuns('most-parts', [run()], [g], rule).groups[0].sp
    expect(sp.remnantsM2).toBeCloseTo(0.2, 9)
    expect(sp.remnantPieces).toBe(2)
    expect(sp.movedPieces).toBe(5)
  })

  it('like-for-like flags: a different quantity, a mark on one side only, too big, not placed', () => {
    const diff = (r: OurRun, ups: PlateSpUploadData[]) => compareRuns('most-parts', [r], ups, rule).groups[0]
    expect(diff(run({}, [{ mark: 'P-1', qty: 9 }]), [A, B]).differing).toEqual(['P-1: ours 9 pcs, Smart Production 10 pcs'])
    expect(diff(run({}, [{ mark: 'P-1', qty: 10 }, { mark: 'P-9', qty: 1 }]), [A, B]).differing).toEqual(['P-9: not in the picked uploads'])
    expect(diff(run({}, [{ mark: 'P-1', qty: 10 }]), [A, up(2, { plates: [spPlate(1, 8, 75, null)], marks: [{ mark: 'P-1', nested: 4 }, { mark: 'P-7', nested: 2 }] })]).differing).toEqual(['P-7: not in our parts'])
    const big = diff(run({ tooBig: [{ mark: 'P-1', qty: 10, sizeX: 9, sizeY: 9, tried: [] }] }), [A, B])
    expect(big.differing).toEqual(['P-1: too big on our side'])
    expect(big.verdict).toBeNull()
    expect(diff(run({ unplaced: [{ mark: 'P-1', qty: 3 }] }), [A, B]).differing).toEqual(['P-1: not placed on our side'])
  })

  it('the total leaves out not-like-for-like groups and counts verdicts', () => {
    const r2: OurRun = { grade: 'TG2', thicknessMm: 8, result: { ...ourResult({}, [{ mark: 'Q-1', qty: 1 }]), grade: 'TG2' } }
    const g2: PlateSpUploadData = { id: 5, groups: [{ grade: 'TG2', thicknessMm: 8, plates: [spPlate(1, 8, 80, null)], marks: [{ mark: 'Q-1', nested: 2 }], remnants: [] }] }
    const c = compareRuns('most-parts', [run(), r2], [A, B, g2], rule)
    expect(c.counts).toEqual({ win: 1, tie: 0, lose: 0, notLike: 1 })
    expect(c.total).toMatchObject({ ours: 18, sp: 27, groups: 1 })
  })

  it('groups on one side only are listed, not compared', () => {
    const c = compareRuns('most-parts', [run(), { ...run(), grade: 'TG3' }], [A, B, { id: 9, groups: [{ grade: 'TG4', thicknessMm: 12, plates: [], marks: [], remnants: [] }] }], rule)
    expect(c.onlyOurs).toEqual(['TG3 · 8 mm'])
    expect(c.onlySp).toEqual(['TG4 · 12 mm'])
  })

  it('no like-for-like group: no total', () => {
    expect(compareRuns('most-parts', [run({}, [{ mark: 'Z', qty: 1 }])], [A, B], rule).total).toBeNull()
  })
})

describe('verdictOf (CPP-D-41)', () => {
  it('band: below -0.5% win, above +0.5% lose, exactly +-0.5% tie', () => {
    expect(verdictOf(99.4, 100)).toBe('win')
    expect(verdictOf(99.5, 100)).toBe('tie')
    expect(verdictOf(100, 100)).toBe('tie')
    expect(verdictOf(100.5, 100)).toBe('tie')
    expect(verdictOf(100.6, 100)).toBe('lose')
    expect(verdictOf(0.1 + 0.2, 0.3 * 1.0)).toBe('tie') // float noise
  })
  it('SP figure 0: equal (within 0.0001 m²) is a tie, otherwise the lower figure wins', () => {
    expect(verdictOf(0, 0)).toBe('tie')
    expect(verdictOf(0.00005, 0)).toBe('tie')
    expect(verdictOf(0.5, 0)).toBe('lose')
    expect(verdictOf(0, 0.5)).toBe('win')
  })
})

describe('Use upload plate sizes (CPP-D-61 b)', () => {
  const sz = (w: number, l: number, plates: number) => ({ widthMm: w, lengthMm: l, plates })
  it('up to 6 sizes: all of them, most plates first', () => {
    const g: PlateSpGroup = { grade: 'TG1', thicknessMm: 8, plates: [spPlate(1, 1, 1, null), { ...spPlate(5, 1, 1, null), widthMm: 6000, lengthMm: 1500 }], marks: [], remnants: [] }
    expect(spSizesOf(g)).toEqual([sz(1500, 6000, 6)])
    expect(pickStockSizes([sz(1, 2, 3), sz(2, 3, 1)])).toEqual({ picked: [sz(1, 2, 3), sz(2, 3, 1)], leftOut: [] })
  })
  it('8 sizes: the 5 most used plus the largest by area; the rest named with their plate counts', () => {
    const all = [sz(1500, 6000, 9), sz(1500, 3000, 8), sz(1200, 3000, 7), sz(1000, 2000, 6), sz(1000, 1000, 5), sz(900, 900, 4), sz(2000, 12000, 1), sz(800, 800, 2)]
    const { picked, leftOut } = pickStockSizes(all)
    expect(picked).toEqual([...all.slice(0, 5), sz(2000, 12000, 1)])
    expect(leftOut).toEqual([sz(900, 900, 4), sz(800, 800, 2)])
  })
  it('the largest is already among the 5: the 6 most used', () => {
    const all = [sz(2000, 12000, 9), sz(1500, 6000, 8), sz(1500, 3000, 7), sz(1000, 2000, 6), sz(1000, 1000, 5), sz(900, 900, 4), sz(800, 800, 2)]
    const { picked, leftOut } = pickStockSizes(all)
    expect(picked).toEqual(all.slice(0, 6))
    expect(leftOut).toEqual([sz(800, 800, 2)])
  })
})

describe('duplicateMarks (CPP-D-73 b)', () => {
  const m = (mark: string, nested = 1) => ({ mark, nested })
  it('same grade (spacing/case), thickness and mark in two uploads is named with both ids; sums unchanged', () => {
    const a = up(111, { marks: [m('TC-p23'), m('TC-p24')] })
    const b = up(116, { marks: [m('tc-p23'), m('TC-p99')] })
    expect(duplicateMarks([a, b])).toEqual([{ mark: 'TC-p23', grade: 'tg 1', thicknessMm: 8, uploadIds: [111, 116] }])
    expect(combineUploads([a, b])[0].marks).toHaveLength(4)
  })
  it('no warning: different thickness, a repeat inside one upload, zero nested, or a single upload', () => {
    expect(duplicateMarks([up(1, { marks: [m('A')] }), up(2, { thicknessMm: 10, marks: [m('A')] })])).toEqual([])
    expect(duplicateMarks([up(1, { marks: [m('A'), m('A')] })])).toEqual([])
    expect(duplicateMarks([up(1, { marks: [m('A', 0)] }), up(2, { marks: [m('A')] })])).toEqual([])
  })
})
