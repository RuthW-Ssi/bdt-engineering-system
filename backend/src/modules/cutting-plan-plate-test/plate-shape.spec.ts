import { nestPlates, PlateNestResult } from './plate-nester'
import { SHAPE_CELLS_X_KINDS_MAX, SHAPE_MAP_WORDS_CAP, SHAPE_PASS, shapePass } from './plate-shape'
import { boxPart, NEST_GROUPS } from './__fixtures__/nest-groups'

// Security review 2026-12-11: the true-shape pass (off, CPP-D-131 a) must stay safe to switch on: its bitmaps count against a
// word cap and the work budget, it stops at the deadline, and it is skipped when the maps could not fit.
describe('shape pass bounds (security review 2026-12-11)', () => {
  const group = NEST_GROUPS.find(g => g.name === 'one size, many small parts')!.input
  let warn: jest.SpyInstance
  beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined) })
  afterEach(() => warn.mockRestore())

  it('is off (CPP-D-131 a): nestPlates returns the box plan, and the caps hold their values', async () => {
    expect([SHAPE_PASS, SHAPE_MAP_WORDS_CAP, SHAPE_CELLS_X_KINDS_MAX]).toEqual([false, 32 * 1024 * 1024, 250_000_000])
    const r = await nestPlates(group)
    expect(r.plates.some(p => (p as { shaped?: boolean }).shaped)).toBe(false)
  })

  it('a deadline already past: returns the box plan at once', async () => {
    const r = await nestPlates(group)
    const t0 = Date.now()
    expect(await shapePass(group, r, { deadline: Date.now() - 1 })).toBe(r)
    expect(Date.now() - t0).toBeLessThan(2_000)
  })

  it('a tiny work budget: stops within it, the result is the box plan or a checked one', async () => {
    const r = await nestPlates(group)
    const t0 = Date.now()
    const s = await shapePass(group, r, { budget: 100_000 })
    expect(Date.now() - t0).toBeLessThan(5_000)
    expect(s.totals.pieces).toBe(r.totals.pieces)
  })

  it('bitmaps over the word cap: the pass stops and the box plan stays', async () => {
    const r = await nestPlates(group)
    expect(r.plates.reduce((a, p) => a + p.repeat, 0)).toBeGreaterThan(1) // the pass needs 2+ plates to start
    expect(await shapePass(group, r, { mapWordsCap: 10 })).toBe(r)
    expect(warn.mock.calls.flat().join(' ')).toMatch(/map memory over 10 words/)
  })

  it('largest plate cells x distinct kinds over the limit: skipped before any map is built', async () => {
    // 200 marks of 10 x 10 mm on two 3,000 x 12,000 plates: ~1.45 M cells x 200 kinds > 250 M
    const parts = Array.from({ length: 200 }, (_, i) => boxPart(`K${i + 1}`, 10, 10, 1))
    const input = { grade: 'HY370', thicknessMm: 12, spacingMm: 10, marginMm: 10, kerfMm: 3, stock: [{ widthMm: 3000, lengthMm: 12000 }], parts }
    const place = (from: number) => parts.slice(from, from + 100).map((p, j) => ({ mark: p.mark, x: 20 + (j % 50) * 30, y: 20 + Math.floor(j / 50) * 30, rotation: 0 }))
    const r = {
      marginMm: 10, kerfMm: 3, totals: { pieces: 200 },
      parts: parts.map(p => ({ mark: p.mark, netAreaM2: p.netAreaM2, box: { minX: 0, minY: 0, sizeX: 10, sizeY: 10 } })),
      plates: [0, 100].map(from => ({ lengthMm: 12000, widthMm: 3000, repeat: 1, placements: place(from) })),
    } as unknown as PlateNestResult
    expect(await shapePass(input as never, r, { mapWordsCap: 10 })).toBe(r) // a run would hit the 10-word cap and warn
    expect(warn).not.toHaveBeenCalled()
  })
})
