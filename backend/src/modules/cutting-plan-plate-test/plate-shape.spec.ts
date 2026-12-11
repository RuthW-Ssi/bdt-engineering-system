import { assertResult, nestPlates, NestInput, PlateNestResult } from './plate-nester'
import { SHAPE_BUDGET, SHAPE_CELL_MM, SHAPE_CELLS_X_KINDS_MAX, SHAPE_MAP_WORDS_CAP, SHAPE_SAFETY_MS, shapeCellMm, shapePass } from './plate-shape'
import { boxPart, NEST_GROUPS } from './__fixtures__/nest-groups'

// CPP-D-132 a (2026-12-11): the true-shape pass runs on every Most parts run. It ends on its work budget (never on the clock), so the
// same input gives the same bytes; its bitmaps count against a word cap; a big job runs on a coarser cell instead of being skipped.
// Synthetic parts only (CPP-D-12): right triangles with made-up marks.
const tri = (mark: string, a: number, b: number) => ({ mark, qty: 1, netAreaM2: (a * b) / 2e6, outer: [{ x: 0, y: 0, r: 0 }, { x: a, y: 0, r: 0 }, { x: 0, y: b, r: 0 }] })
/** 420 kinds on 3,000 x 12,000 mm: the box plan uses 3 plates, the last one light; 1.44 M cells x 420 kinds is over the 5 mm limit */
const BIG: NestInput = {
  grade: 'HY370', thicknessMm: 10, spacingMm: 10, marginMm: 10, kerfMm: 3, stock: [{ widthMm: 3000, lengthMm: 12000 }],
  parts: Array.from({ length: 420 }, (_, i) => tri(`T${i + 1}`, 200 + (i * 37) % 500, 150 + (i * 53) % 400)),
}

describe('shape pass: deterministic and bounded (CPP-D-132 a)', () => {
  let warn: jest.SpyInstance
  let fault: jest.SpyInstance
  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    fault = jest.spyOn(console, 'error').mockImplementation(() => undefined)
  })
  afterEach(() => { warn.mockRestore(); fault.mockRestore() })

  it('the caps and the budget hold their values', () => {
    expect([SHAPE_BUDGET, SHAPE_SAFETY_MS, SHAPE_MAP_WORDS_CAP, SHAPE_CELL_MM, SHAPE_CELLS_X_KINDS_MAX]).toEqual([2_000_000_000, 20_000, 32 * 1024 * 1024, 5, 250_000_000])
  })

  it('the cell grows with the job: 5 mm for a usual group, 10 mm for 420 kinds on 3,000 x 12,000, 20 mm for 2,000 kinds', () => {
    expect(shapeCellMm({ lengthMm: 6000, widthMm: 1524 }, 60)).toBe(5)
    expect(shapeCellMm({ lengthMm: 12000, widthMm: 3000 }, 420)).toBe(10)
    expect(shapeCellMm({ lengthMm: 12000, widthMm: 3000 }, 2000)).toBe(20)
  })

  it('a very large job still runs the pass (10 mm cell), stays within both caps, and returns a checked result; the same bytes twice', async () => {
    const r = await nestPlates(BIG, { mode: 'most-parts', shapeBudget: 1 }) // box plan (a budget of 1 unit stops the pass at once)
    expect(r.totals.plates).toBe(3)
    const runs: PlateNestResult[] = []
    for (let i = 0; i < 2; i++) {
      const t0 = Date.now()
      const s = await shapePass(BIG, r, { budget: 300_000_000 })
      expect(Date.now() - t0).toBeLessThan(SHAPE_SAFETY_MS)
      expect(s).not.toBe(r) // it ran and changed the plan
      assertResult(BIG, s, 'most-parts')
      runs.push(s)
    }
    expect(runs[0].totals.plates).toBe(2)
    expect(JSON.stringify(runs[1])).toBe(JSON.stringify(runs[0]))
    expect(fault).not.toHaveBeenCalled() // ended on work, not on the clock
  }, 60_000)

  it('nestPlates twice with the pass on: byte-identical replies', async () => {
    const a = await nestPlates(BIG, { mode: 'most-parts', shapeBudget: 200_000_000 })
    const b = await nestPlates(BIG, { mode: 'most-parts', shapeBudget: 200_000_000 })
    expect(JSON.stringify(b)).toBe(JSON.stringify(a))
  }, 60_000)

  it('bitmaps over the word cap: the pass stops like on its budget (no skip, no error) and keeps the best plan so far', async () => {
    const r = await nestPlates(BIG, { mode: 'most-parts', shapeBudget: 1 })
    const t0 = Date.now()
    const s = await shapePass(BIG, r, { mapWordsCap: 10 })
    expect(Date.now() - t0).toBeLessThan(5_000)
    expect(s).toBe(r) // nothing could be placed under a 10-word cap
    expect(warn).not.toHaveBeenCalled()
  }, 60_000)

  it('a deadline already past: a logged fault, the box plan kept', async () => {
    const r = await nestPlates(BIG, { mode: 'most-parts', shapeBudget: 1 })
    expect(await shapePass(BIG, r, { deadline: Date.now() - 1 })).toBe(r)
    expect(fault.mock.calls.flat().join(' ')).toMatch(/FAULT: shape pass hit the time exit/)
  }, 60_000)

  it('no possible gain: plates too full for the emptiest one to move (or one plate): the box plan as it is', async () => {
    const g = NEST_GROUPS.find(x => x.name === 'one size, many small parts')!.input
    const r = await nestPlates(g, { mode: 'most-parts', shapeBudget: 1 })
    expect(await shapePass(g, r)).toBe(r)
    const one = { ...g, parts: [boxPart('P1', 400, 300, 2)] }
    const r1 = await nestPlates(one, { mode: 'most-parts' })
    expect(await shapePass(one, r1)).toBe(r1)
  })
})
