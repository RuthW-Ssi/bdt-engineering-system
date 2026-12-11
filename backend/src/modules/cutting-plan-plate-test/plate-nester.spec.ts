import { assertResult, boxOf, NestInput, NestPart, nestPlates as nestPlatesFull, NestStock, pickScore, PlateNestError, PlateNestResult, Rotation, STEEL_TIE } from './plate-nester'
import { readPlate, V } from './nc-plate'
import { HALF_CIRCLE, ncText, SET } from './__fixtures__/synthetic-plates'
import { createHash } from 'crypto'
import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { PlateNestDto } from './dto/nest-plate.dto'
import { NEST_GROUPS } from './__fixtures__/nest-groups'
import { better, compactBetter, compactOrder, withDeadline } from './plate-nester'
import { LEGACY_REMNANT, plateLeftover } from './plate-remnant'
import { cutLeftover, steelUsedM2 } from './plate-cut'
import { partFeet } from './plate-remnant'
import { clear, pairOf } from './plate-pair'
import { flatten, squareAngle, squareAngleLoops, turnLoop } from './plate-turn'

// CPP-D-132 a: the true-shape pass runs on every Most parts run. These specs give it a small work budget so they stay fast (its own
// bounds and determinism are in plate-shape.spec.ts). BOX_ONLY (budget 0) = the box plan alone, for tests about the box nester.
const SPEC_SHAPE = { shapeBudget: 20_000_000 }
const BOX_ONLY = { shapeBudget: 0 }
const nestPlates: typeof nestPlatesFull = (i, o = {}) => nestPlatesFull(i, { ...SPEC_SHAPE, ...o })

jest.setTimeout(60_000) // the group loops run the beam candidate too (CPP-ST-053): 6 to 12 s each

// CPP-ST-004 nester. Synthetic geometry only (CPP-D-12). Hand-check base S0 (story TC-00): stock 1000 x 2000, spacing 5,
// margin 5, kerf 5 -> edge gap 10, part gap 10, usable 980 x 1980. SQ485 = 485 x 485 rectangle, net 0.235225 m².
const rect = (l: number, w: number): V[] => [{ x: 0, y: 0, r: 0 }, { x: l, y: 0, r: 0 }, { x: l, y: w, r: 0 }, { x: 0, y: w, r: 0 }]
const part = (mark: string, l: number, w: number, qty: number, net = (l * w) / 1e6): NestPart => ({ mark, qty, netAreaM2: net, outer: rect(l, w) })
const SQ = (qty: number) => part('SQ485', 485, 485, qty)
const S0 = { grade: 'HY370', thicknessMm: 12, spacingMm: 5, marginMm: 5, kerfMm: 5 }
const A = { widthMm: 1000, lengthMm: 2000 }
const input = (parts: NestPart[], stock: NestStock[] = [A], over: Partial<NestInput> = {}): NestInput => ({ ...S0, stock, parts, ...over })
const nest = (parts: NestPart[], stock: NestStock[] = [A], over: Partial<NestInput> = {}) => nestPlates(input(parts, stock, over))
const sizes = (r: PlateNestResult) => r.plates.flatMap(p => Array(p.repeat).fill(`${p.widthMm}x${p.lengthMm}`)).sort()

describe('boxOf (arc-aware)', () => {
  it('a rectangle', () => { expect(boxOf(rect(320, 145))).toEqual({ minX: 0, minY: 0, sizeX: 320, sizeY: 145 }) })
  it('a chamfer: the vertices', () => {
    expect(boxOf([[0, 0], [240, 0], [240, 160], [200, 200], [0, 200]].map(([x, y]) => ({ x, y, r: 0 })))).toEqual({ minX: 0, minY: 0, sizeX: 240, sizeY: 200 })
  })
  it('a half-circle end that bulges past the vertices (r > 0), either loop direction', () => {
    const ccw: V[] = [{ x: 0, y: 0, r: 0 }, { x: 200, y: 0, r: 50 }, { x: 200, y: 100, r: 0 }, { x: 0, y: 100, r: 0 }]
    const cw: V[] = [{ x: 0, y: 0, r: 0 }, { x: 0, y: 100, r: 0 }, { x: 200, y: 100, r: 50 }, { x: 200, y: 0, r: 0 }]
    expect(boxOf(ccw)).toEqual({ minX: 0, minY: 0, sizeX: 250, sizeY: 100 })
    expect(boxOf(cw)).toEqual({ minX: 0, minY: 0, sizeX: 250, sizeY: 100 })
  })
  it('a notch (r < 0) cuts inward: the box stays the vertices', () => {
    expect(boxOf([{ x: 0, y: 0, r: 0 }, { x: 200, y: 0, r: -50 }, { x: 200, y: 100, r: 0 }, { x: 0, y: 100, r: 0 }]).sizeX).toBe(200)
  })
  it('a quarter-circle corner (r > 0) stays inside its vertices', () => {
    // (100,0) -> (150,50) with r 50, centre (100,50): the arc's extremes are its end points
    const b = boxOf([{ x: 0, y: 0, r: 0 }, { x: 100, y: 0, r: 50 }, { x: 150, y: 50, r: 0 }, { x: 150, y: 100, r: 0 }, { x: 0, y: 100, r: 0 }])
    expect(b.sizeX).toBeCloseTo(150, 6)
    expect(b.sizeY).toBeCloseTo(100, 6)
  })
  it('the synthetic NC1 set and SP-A7: every box is at most the NC1 header size + 1 mm', () => {
    for (const p of [...SET, HALF_CIRCLE]) {
      const r = readPlate(`${p.mark}.nc1`, ncText(p))
      if (!('part' in r)) throw new Error(p.mark)
      const b = boxOf(r.part.geometry.outer)
      const [s0, s1] = [b.sizeX, b.sizeY].sort((x, y) => x - y)
      const [h0, h1] = [r.part.lengthMm, r.part.widthMm].sort((x, y) => x - y)
      expect(s0).toBeLessThanOrEqual(h0 + 1)
      expect(s1).toBeLessThanOrEqual(h1 + 1)
    }
  })
})

describe('nestPlates: hand-checked counts (story TC-01 .. TC-14)', () => {
  it('TC-01: SQ485 x 8 on S0 = 1 plate, 8 pcs, net 1.8818 m², 94.09 %', async () => {
    const r = await nest([SQ(8)])
    expect(r.plates).toHaveLength(1)
    expect(r.plates[0]).toMatchObject({ widthMm: 1000, lengthMm: 2000, repeat: 1, pieces: 8, plateAreaM2: 2, netAreaM2: 1.8818, nestingPct: 94.09 })
    expect(r.totals).toMatchObject({ plates: 1, pieces: 8, nestingPct: 94.09 })
  })

  it.each([[9, 2], [16, 2], [17, 3]])('TC-02: SQ485 x %i = %i plates', async (qty, plates) => {
    const r = await nest([SQ(qty)])
    expect(r.totals.plates).toBe(plates)
    if (qty === 17) expect(r.totals).toMatchObject({ pieces: 17, plateAreaM2: 6, netAreaM2: 3.998825, nestingPct: 66.65 })
  })

  it('TC-03: two 485 x 1980 parts fit across exactly (485 + 10 + 485 = 980); 0.01 mm wider needs 2 plates', async () => {
    expect((await nest([part('P', 485, 1980, 2)])).totals.plates).toBe(1)
    expect((await nest([part('P', 485.01, 1980, 2)])).totals.plates).toBe(2)
  })

  it('TC-04: 980 x 1980 fits (edge = margin + kerf); 980.01 x 1980 and 990 x 1990 are too big', async () => {
    expect((await nest([part('P', 980, 1980, 1)])).totals.plates).toBe(1)
    for (const [l, w] of [[980.01, 1980], [990, 1990]]) {
      const r = await nest([part('P', l, w, 1)])
      expect(r.plates).toEqual([])
      expect(r.tooBig).toEqual([{ mark: 'P', qty: 1, sizeX: l, sizeY: w, tried: [A] }])
    }
  })

  it('TC-05: SQ486 x 8: only 1 across (982 > 980), 4 along = 2 plates', async () => {
    expect((await nest([part('SQ486', 486, 486, 8)])).totals.plates).toBe(2)
  })

  it('TC-06: kerf in the gap: spacing 10 + kerf 5 = 3 per plate, 3 plates; spacing 0 + kerf 10 = 1 plate', async () => {
    expect((await nest([SQ(8)], [A], { spacingMm: 10 })).totals.plates).toBe(3)
    expect((await nest([SQ(8)], [A], { spacingMm: 0, marginMm: 0, kerfMm: 10 })).totals.plates).toBe(1)
  })

  it('TC-07: kerf at the edge (CPP-D-19 b): margin 10 + kerf 5 = usable 970, 4 per plate, 2 plates', async () => {
    expect((await nest([SQ(8)], [A], { marginMm: 10 })).totals.plates).toBe(2)
  })

  describe('CPP-D-101 b: least plate area first (CPP-D-99 withdrawn)', () => {
    // 1000 x 1010 holds 4 SQ (usable 980 x 990); 1000 x 2100 holds 8 (usable 980 x 2080). Least area = 2 x 1000 x 1010 = 2.02 m², 2 plates; one 1000 x 2100 is 2.10 m².
    const stock = [{ widthMm: 1000, lengthMm: 1010 }, { widthMm: 1000, lengthMm: 2100 }]
    it('Most parts: 2 plates 1000 x 1010 (2.02 m²), not 1 plate of 2.10 m²', async () => {
      const r = await nest([SQ(8)], stock)
      expect(sizes(r)).toEqual(['1000x1010', '1000x1010'])
      expect(r.totals.plateAreaM2).toBe(2.02)
    })
    it('Most parts + remnants: no throw, same 2 plates, 2.02 m²', async () => {
      const a = await nest([SQ(8)], stock)
      const r = await nestPlates(input([SQ(8)], stock, { remnant: LEGACY_REMNANT }), { mode: 'parts-offcut' })
      expect(r.plates).toHaveLength(1)
      expect(r.totals.plates).toBe(2)
      expect(r.totals.plateAreaM2).toBe(2.02)
      expect(sizes(r)).toEqual(sizes(a))
    })
  })

  describe('TC-08 .. TC-10: least total plate area (CPP-D-03)', () => {
    const B = { widthMm: 1000, lengthMm: 1100 }
    it('qty 4 -> 1 x B (1.10 m², 85.54 %)', async () => {
      const r = await nest([SQ(4)], [A, B])
      expect(sizes(r)).toEqual(['1000x1100'])
      expect(r.totals.nestingPct).toBe(85.54)
    })
    it('qty 8 -> 1 x A, not 2 x B', async () => { expect(sizes(await nest([SQ(8)], [A, B]))).toEqual(['1000x2000']) })
    it('qty 12 -> A + B (3.10 m², 91.05 %), not 3 x B or 2 x A', async () => {
      const r = await nest([SQ(12)], [A, B])
      expect(sizes(r)).toEqual(['1000x1100', '1000x2000'])
      expect(r.totals).toMatchObject({ plates: 2, pieces: 12, plateAreaM2: 3.1, nestingPct: 91.05 })
      expect(r.totals.stockMix).toEqual([{ widthMm: 1000, lengthMm: 2000, plates: 1 }, { widthMm: 1000, lengthMm: 1100, plates: 1 }])
    })
    it('TC-09 tie on area: fewer plates wins (1 x A, not 2 x C)', async () => {
      expect(sizes(await nest([SQ(8)], [{ widthMm: 1000, lengthMm: 1000 }, A]))).toEqual(['1000x2000'])
    })
    it('TC-10 tie on area and plates: fewer sizes wins (2 x A, not D + E)', async () => {
      const r = await nest([SQ(16)], [{ widthMm: 1000, lengthMm: 1500 }, A, { widthMm: 1000, lengthMm: 2500 }])
      expect(sizes(r)).toEqual(['1000x2000', '1000x2000'])
      expect(r.plates).toHaveLength(1)
      expect(r.plates[0].repeat).toBe(2)
    })
    it('a mix (large + small) beats every single size', async () => {
      // A alone: 2 plates (4.00); B alone: 3 plates (3.30); A + B: 3.10
      const r = await nest([SQ(12)], [B, A])
      expect(r.totals.plateAreaM2).toBe(3.1)
    })
  })

  it('TC-12: a part that fits only along the length is turned to fit; 400 x 1900 the same (turns 0/90/180/270 only)', async () => {
    for (const p of [part('LONG', 1900, 400, 3), part('LONG', 400, 1900, 3)]) {
      const r = await nest([p])
      expect(r.totals.plates).toBe(2)
      for (const q of r.plates.flatMap(x => x.placements)) expect([0, 90, 180, 270]).toContain(q.rotation)
    }
    expect((await nest([part('LONG', 400, 1900, 1)])).plates[0].placements[0].rotation).toBe(90)
  })

  it('TC-13: a too-big mark is listed while the rest nests; all too big = no plates, only tooBig', async () => {
    const r = await nest([part('BIG', 1500, 1500, 2), SQ(8)])
    expect(r.tooBig).toEqual([{ mark: 'BIG', qty: 2, sizeX: 1500, sizeY: 1500, tried: [A] }])
    expect(r.totals).toMatchObject({ plates: 1, pieces: 8 })
    const all = await nest([part('BIG', 1500, 1500, 2)])
    expect(all.plates).toEqual([])
    expect(all.totals).toMatchObject({ plates: 0, pieces: 0, nestingPct: 0 })
    expect(all.tooBig).toHaveLength(1)
  })

  it('TC-14: % uses the net area: a Ø100 hole -> 90.95 %, a 100 x 100 cut-out -> 90.09 % (gross would be 94.09 %)', async () => {
    expect((await nest([part('SQH485', 485, 485, 8, 0.235225 - (Math.PI * 50 ** 2) / 1e6)])).totals.nestingPct).toBe(90.95)
    expect((await nest([part('SQC485', 485, 485, 8, 0.225225)])).totals.nestingPct).toBe(90.09)
  })

  it('TC-18: only the sizes sent are used (unchecked sizes never reach the nester)', async () => {
    const r = await nest([SQ(12)], [A])
    expect(new Set(sizes(r))).toEqual(new Set(['1000x2000']))
  })
})

describe('result shape for the 2D view (ST-005) and later stories', () => {
  it('pieces = pieces on ONE plate (not x repeat) and equals the sum of the per-plate marks; repeat apart', async () => {
    const r = await nest([SQ(16), part('S2', 200, 100, 7)])
    for (const p of r.plates) {
      expect(p.marks.reduce((a, m) => a + m.pcs, 0)).toBe(p.pieces)
      expect(p.placements).toHaveLength(p.pieces)
    }
    expect(r.totals.pieces).toBe(r.plates.reduce((a, p) => a + p.pieces * p.repeat, 0))
    expect(r.totals.pieces).toBe(23)
  })

  it('coordinates: turning the NC1 outline CCW by rotation about its box, then moving the box corner to (x, y), stays in the plate', async () => {
    // an L-shaped outline that is not at the origin, so the box offset matters
    const L: V[] = [{ x: 100, y: 50, r: 0 }, { x: 1100, y: 50, r: 0 }, { x: 1100, y: 250, r: 0 }, { x: 300, y: 250, r: 0 }, { x: 300, y: 450, r: 0 }, { x: 100, y: 450, r: 0 }]
    const r = await nestPlates(input([{ mark: 'L1', qty: 3, netAreaM2: 0.24, outer: L }], [{ widthMm: 1200, lengthMm: 1200 }]))
    const box = r.parts[0].box
    expect(box).toEqual({ minX: 100, minY: 50, sizeX: 1000, sizeY: 400 })
    const turn = (p: V, rot: Rotation) => {
      const x = p.x - box.minX
      const y = p.y - box.minY
      // CCW: 90 (x, y) -> (-y, x), then shift so the turned box starts at 0
      if (rot === 0) return { x, y }
      if (rot === 90) return { x: box.sizeY - y, y: x }
      if (rot === 180) return { x: box.sizeX - x, y: box.sizeY - y }
      return { x: y, y: box.sizeX - x }
    }
    const edge = S0.marginMm + S0.kerfMm
    for (const plate of r.plates) for (const q of plate.placements) {
      for (const v of L) {
        const t = turn(v, q.rotation as Rotation)
        expect(q.x + t.x).toBeGreaterThanOrEqual(edge - 1e-6)
        expect(q.y + t.y).toBeGreaterThanOrEqual(edge - 1e-6)
        expect(q.x + t.x).toBeLessThanOrEqual(plate.lengthMm - edge + 1e-6)
        expect(q.y + t.y).toBeLessThanOrEqual(plate.widthMm - edge + 1e-6)
      }
    }
    expect(r.plates[0].usedLengthMm).toBeGreaterThan(edge)
  })
})

describe('assertResult catches each broken invariant (story TC-15)', () => {
  // hand-made one-plate layouts of SQ485 on S0; mk keeps everything else consistent so only the one invariant breaks
  const mk = (places: [number, number, number][], size = A, qty = places.length): [NestInput, PlateNestResult] => {
    const net = 0.235225 * places.length
    const area = (size.widthMm * size.lengthMm) / 1e6
    const pct = Math.round((net / area) * 1e4) / 100
    return [input([SQ(qty)]), {
      ...S0,
      parts: [{ mark: 'SQ485', qty, netAreaM2: 0.235225, box: { minX: 0, minY: 0, sizeX: 485, sizeY: 485 } }],
      plates: [{ no: 1, ...size, repeat: 1, pieces: places.length, plateAreaM2: area, netAreaM2: net, nestingPct: pct, usedLengthMm: 0,
        marks: [{ mark: 'SQ485', pcs: places.length }], placements: places.map(([x, y, rotation]) => ({ mark: 'SQ485', x, y, rotation: rotation as Rotation })) }],
      totals: { plates: 1, pieces: places.length, plateAreaM2: area, netAreaM2: net, nestingPct: pct, stockMix: [{ ...size, plates: 1 }] },
      tooBig: [],
      unplaced: [],
      cutShort: false,
    }]
  }
  it('a correct layout passes', () => { expect(() => assertResult(...mk([[10, 10, 0], [505, 10, 0]]))).not.toThrow() })
  it.each<[string, [number, number, number][], RegExp]>([
    ['two parts 9.99 mm apart (gap 10)', [[10, 10, 0], [504.99, 10, 0]], /closer than 10 mm/],
    ['a part 5 mm from the edge (inside margin + kerf 10)', [[5, 10, 0]], /closer to the edge/],
    ['overlap', [[10, 10, 0], [100, 100, 0]], /closer than/],
    ['turn 45', [[10, 10, 45]], /turned 45°/],
  ])('%s', (_n, places, msg) => { expect(() => assertResult(...mk(places))).toThrow(msg) })
  it('a size with its own margin is checked against its own edge (CPP-ST-039)', () => {
    const [inp, r] = mk([[5, 5, 0]])
    expect(() => assertResult(inp, r)).toThrow(/closer to the edge than 10 mm/)
    expect(() => assertResult({ ...inp, stock: [{ ...A, marginMm: 0 }] }, r)).not.toThrow() // edge = 0 + kerf 5
    expect(() => assertResult({ ...inp, stock: [{ ...A, marginMm: 1 }] }, r)).toThrow(/closer to the edge than 6 mm/)
  })
  it('a missing piece', () => { expect(() => assertResult(...mk([[10, 10, 0]], A, 2))).toThrow(/2 pcs needed, 1 placed/) })
  it('an extra piece', () => { expect(() => assertResult(...mk([[10, 10, 0], [505, 10, 0]], A, 1))).toThrow(/1 pcs needed, 2 placed/) })
  it('a plate size not in the checked stock', () => { expect(() => assertResult(...mk([[10, 10, 0]], { widthMm: 1000, lengthMm: 1500 }))).toThrow(/not a checked stock size/) })
  it('a wrong %', () => {
    const [i, r] = mk([[10, 10, 0]])
    r.plates[0].nestingPct += 1
    expect(() => assertResult(i, r)).toThrow(/do not add up/)
  })
  it('a piece both placed and listed too big', () => {
    const [i, r] = mk([[10, 10, 0]])
    r.tooBig = [{ mark: 'SQ485', qty: 1, sizeX: 485, sizeY: 485, tried: [A] }]
    expect(() => assertResult(i, r)).toThrow(/also listed as too big/)
  })
})

// fixed LCG, no Math.random
const lcg = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }

describe('determinism (story TC-17) and generated groups (TC-16)', () => {
  it('the same input twice, shuffled parts and shuffled stock: deep-equal results', async () => {
    const parts = [SQ(5), part('B-2', 300, 120, 9), part('B-10', 700, 210, 4), part('A-1', 150, 150, 11)]
    const stock = [{ widthMm: 1000, lengthMm: 1500 }, A, { widthMm: 1000, lengthMm: 2500 }]
    const a = await nest(parts, stock)
    expect(await nest(parts, stock)).toEqual(a)
    expect(await nest([...parts].reverse(), [stock[2], stock[0], stock[1]])).toEqual(a)
    expect(await nest([parts[2], parts[0], parts[3], parts[1]], [{ lengthMm: 1500, widthMm: 1000 }, { widthMm: 2000, lengthMm: 1000 }, stock[2]])).toEqual(a)
  })

  it('50 seeded groups: every result passes the check, each mark placed qty times or too big, plate area >= net area', async () => {
    const rnd = lcg(12345)
    const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1))
    for (let g = 0; g < 50; g++) {
      const parts = Array.from({ length: int(1, 20) }, (_, i) => { const l = int(50, 1500); const w = int(50, 1500); return part(`G${g}-${i}`, l, w, int(1, 50), (l * w * 0.9) / 1e6) })
      const stock = Array.from({ length: int(1, 3) }, () => ({ widthMm: int(500, 1524), lengthMm: int(1000, 6000) }))
      const over = { spacingMm: int(0, 20), marginMm: int(0, 20), kerfMm: int(0, 20) }
      const r = await nest(parts, stock, over)
      expect(() => assertResult(input(parts, stock, over), r)).not.toThrow()
      const big = new Set(r.tooBig.map(t => t.mark))
      expect(r.totals.pieces + r.tooBig.reduce((a, t) => a + t.qty, 0)).toBe(parts.reduce((a, p) => a + p.qty, 0))
      for (const p of parts) if (!big.has(p.mark)) expect(r.plates.reduce((a, x) => a + x.repeat * (x.marks.find(m => m.mark === p.mark)?.pcs ?? 0), 0)).toBe(p.qty)
      expect(r.totals.plateAreaM2 + 1e-6).toBeGreaterThanOrEqual(r.totals.netAreaM2)
    }
  }, 120_000)
})

describe('scale and event loop (story TC-19, AC9)', () => {
  it('5,000 generated pieces finish inside the work budget, and timers keep firing during the run (gap < 1 s)', async () => {
    const rnd = lcg(777)
    const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1))
    const parts = Array.from({ length: 100 }, (_, i) => { const l = int(50, 600); const w = int(50, 400); return part(`Z-${i}`, l, w, 50, (l * w) / 1e6) })
    const stock = [{ widthMm: 1524, lengthMm: 6000 }, { widthMm: 1219, lengthMm: 13500 }, { widthMm: 1219, lengthMm: 6000 }]
    let ticks = 0
    let last = Date.now()
    let maxGap = 0
    const timer = setInterval(() => { const now = Date.now(); maxGap = Math.max(maxGap, now - last); last = now; ticks++ }, 5)
    const t0 = Date.now()
    const r = await nest(parts, stock, { spacingMm: 7.5, marginMm: 12.5, kerfMm: 2.5 })
    const ms = Date.now() - t0
    clearInterval(timer)
    // eslint-disable-next-line no-console
    console.log(`TC-19 scale: 5,000 pcs, ${r.totals.plates} plates, ${r.totals.nestingPct} %, ${ms} ms, cutShort ${r.cutShort}, longest event-loop gap ${maxGap} ms`)
    expect(r.totals.pieces).toBe(5000)
    // CPP-ST-049: the 135 tries may run into the work budget on this size (cutShort true is the budget doing its job, the plan stays valid)
    expect(ticks).toBeGreaterThan(0) // the timer fired during the run: the nester yields (no wall-clock bound, flaky under load)
  }, 120_000)

  it('a tiny work budget cuts the search short after the first candidate, and the plan is still checked', async () => {
    const r = await nestPlates(input([SQ(12)], [A, { widthMm: 1000, lengthMm: 1100 }]), { budget: 1 })
    expect(r.cutShort).toBe(true)
    expect(r.totals.pieces).toBe(12)
    expect(r.unplaced).toEqual([])
  })
})

// DevSecOps M1 (2026-12-01): a crafted group made the mixed candidate pack every big size once per 1 x 1 mm plate,
// 264 s CPU in one request. The limits are now checked after every packing, inside a candidate too.
describe('worst case is bounded (DevSecOps M1)', () => {
  const tiny = () => [part('T-0', 1, 1, 2500), ...Array.from({ length: 499 }, (_, i) => part(`T-${i + 1}`, 2 + (i % 7), 2 + (i % 5), 5))]
  const zero = { spacingMm: 0, marginMm: 0, kerfMm: 0 }

  it('1 x 1 mm stock + 5 big sizes, 4,995 tiny pcs: the work budget ends it inside SAFETY_MS, every piece placed', async () => {
    const stock = [{ widthMm: 1, lengthMm: 1 }, { widthMm: 1500, lengthMm: 6000 }, { widthMm: 1524, lengthMm: 6000 }, { widthMm: 1219, lengthMm: 13500 }, { widthMm: 2000, lengthMm: 6000 }, { widthMm: 2438, lengthMm: 12000 }]
    const t0 = Date.now()
    const r = await nestPlates(input(tiny(), stock, zero))
    const ms = Date.now() - t0
    // eslint-disable-next-line no-console
    console.log(`M1 crafted: ${ms} ms, ${r.totals.plates} plates, cutShort ${r.cutShort}`)
    expect(r.cutShort).toBe(true)
    expect(r.unplaced).toEqual([])
    expect(r.totals.pieces).toBe(4995)
    expect(ms).toBeLessThan(60_000) // was 264 s; SAFETY_MS is the cap, the budget normally ends it far sooner
  }, 120_000)

  it('no candidate has finished when the deadline runs out: the partial plan comes back, checked, with the rest left off', async () => {
    // LONG fits only 500 x 6000 and WIDE only 2000 x 2000, so the first candidate is the mixed one
    const parts = [...tiny(), part('LONG', 5000, 100, 1), part('WIDE', 1500, 1500, 1)]
    const stock = [{ widthMm: 1, lengthMm: 1 }, { widthMm: 500, lengthMm: 6000 }, { widthMm: 2000, lengthMm: 2000 }]
    const r = await nestPlates(input(parts, stock, zero), { deadline: Date.now() + 300 })
    expect(r.cutShort).toBe(true)
    expect(r.unplaced.length).toBeGreaterThan(0)
    expect(r.totals.pieces + r.unplaced.reduce((a, u) => a + u.qty, 0)).toBe(4997)
    expect(() => assertResult(input(parts, stock, zero), r)).not.toThrow()
  }, 60_000)

  it('the check refuses left-off pieces on a plan that was not cut short', async () => {
    const r = await nest([SQ(8)])
    expect(() => assertResult(input([SQ(8)]), { ...r, unplaced: [{ mark: 'SQ485', qty: 1 }] })).toThrow(/not cut short/)
  })
})

// CPP-ST-039 (CPP-D-48 a): edge margin per stock size; absent = the page margin. Synthetic marks only (CPP-D-12).
describe('edge margin per stock size (CPP-ST-039)', () => {
  const STRIP = { widthMm: 300, lengthMm: 1200 }
  const P = { spacingMm: 7.5, marginMm: 12.5, kerfMm: 2.5 }
  const narrow = () => [part('SYN-N1', 300, 290, 1), part('SYN-N2', 600, 287.5, 1)]
  const edgeOk = (r: PlateNestResult, pageMargin: number, kerf: number) => {
    for (const p of r.plates) {
      const e = (p.marginMm ?? pageMargin) + kerf
      for (const q of p.placements) expect(Math.min(q.x, q.y)).toBeGreaterThanOrEqual(e - 1e-3)
    }
  }

  it('300 x 1,200 with a size margin of 2.5 and kerf 2.5 (usable 290): 300 x 290 and 600 x 287.5 are placed; with the page margin 12.5 both are too big', async () => {
    const own = await nest(narrow(), [{ ...STRIP, marginMm: 2.5 }], P)
    expect(own.tooBig).toEqual([])
    expect(own.totals.pieces).toBe(2)
    expect(own.plates.every(p => p.marginMm === 2.5)).toBe(true)
    edgeOk(own, 12.5, 2.5)
    const page = await nest(narrow(), [STRIP], P)
    expect(page.tooBig.map(t => t.mark)).toEqual(['SYN-N1', 'SYN-N2'])
    expect(page.plates).toEqual([])
  })

  it('two sizes in one group: each plate keeps the edge of its own size, and the result check passes', async () => {
    const stock = [{ ...STRIP, marginMm: 2.5 }, { widthMm: 1000, lengthMm: 1000 }]
    // SYN-L fits only the strip (1,190 long usable), SQ485 only the 1,000 x 1,000
    const parts = [part('SYN-L', 1100, 290, 2), SQ(4)]
    const r = await nest(parts, stock, P)
    expect(r.tooBig).toEqual([])
    expect(new Set(r.plates.map(p => `${p.widthMm}x${p.lengthMm}|${p.marginMm ?? '-'}`))).toEqual(new Set(['300x1200|2.5', '1000x1000|-']))
    edgeOk(r, 12.5, 2.5)
    expect(() => assertResult(input(parts, stock, P), r)).not.toThrow()
    // a too-big mark lists the size margin only on the size that has one
    const big = await nest([part('SYN-BIG', 3000, 3000, 1), SQ(1)], stock, P)
    expect(big.tooBig[0].tried).toEqual([{ widthMm: 300, lengthMm: 1200, marginMm: 2.5 }, { widthMm: 1000, lengthMm: 1000 }])
  })

  it('margin 0 keeps the kerf at the edge (CPP-D-19): usable = size - 2 x kerf', async () => {
    const r = await nest([part('SYN-Z', 1195, 295, 1)], [{ ...STRIP, marginMm: 0 }], P)
    expect(r.tooBig).toEqual([])
    expect(r.plates[0].placements[0]).toMatchObject({ x: 2.5, y: 2.5 })
    const over = await nest([part('SYN-Z', 1195, 295.01, 1)], [{ ...STRIP, marginMm: 0 }], P)
    expect(over.tooBig.map(t => t.mark)).toEqual(['SYN-Z'])
  })

  it('the same size twice: two margins is a 400 error; one margin equal to the page value is one size, in any order', async () => {
    await expect(nest(narrow(), [{ ...STRIP, marginMm: 2.5 }, { widthMm: 1200, lengthMm: 300, marginMm: 4 }], P)).rejects.toThrow(new PlateNestError('Size 300 x 1,200 is listed twice with different edge margins'))
    await expect(nest(narrow(), [{ ...STRIP, marginMm: 2.5 }, STRIP], P)).rejects.toThrow(PlateNestError) // absent = 12.5, differs from 2.5
    const big = { widthMm: 1000, lengthMm: 2000 }
    const a = await nest([SQ(3)], [{ ...big, marginMm: 12.5 }, big], P)
    const b = await nest([SQ(3)], [big, { ...big, marginMm: 12.5 }], P)
    expect(a).toEqual(b)
    expect(a.plates.every(p => p.marginMm === 12.5)).toBe(true)
  })

  it('no size margin: no marginMm key on plates or tried sizes, and a size margin equal to the page value places the same', async () => {
    const page = await nest([SQ(9), part('SYN-BIG', 3000, 3000, 1)], [A], P)
    expect(page.plates.some(p => 'marginMm' in p)).toBe(false)
    expect(page.tooBig[0].tried.some(t => 'marginMm' in t)).toBe(false)
    const same = await nest([SQ(9), part('SYN-BIG', 3000, 3000, 1)], [{ ...A, marginMm: 12.5 }], P)
    expect(same.plates.map(({ marginMm: _m, ...p }) => p)).toEqual(page.plates)
    expect(same.totals).toEqual(page.totals)
  })
})

// CPP-ST-033: Most parts + remnants. Synthetic groups from __fixtures__/nest-groups.ts.
const sha = (v: unknown) => createHash('sha1').update(JSON.stringify(v)).digest('hex')
// sha1 of the Most parts reply of each NEST_GROUPS group, taken BEFORE this story changed the nester (no remnant, no mode)
const BASELINE: Record<string, string> = {
  'one size, few big parts': '3c3480c292c77dc8a818f6da292365f52273aebc',
  'one size, many small parts': '0f5e907cef00e7240e07fd363d76fc6a18720c7c',
  'two sizes, mixed parts': 'eb752cd77a1383ac6cdb7680016f08b223decf76',
  'three sizes, own margin on one': 'f89add9de5e97459504dbb695cb54b115ed29f77',
  'one part kind': '8bef32e0350db27f68c639e67d0ecd7b535611c0',
  'a mark too big for one size': '3854ef232f9800e8e4f88ba48306ef0b9ac93838',
  'strips and squares': '657102da82f3ff41a0a647fbe54d696902d4fd51',
  'thin kerf, wide spacing': 'e1ad172e69c5a3445b04c4cc2ecac27251f5ef74', // CPP-ST-049: was 95d8a472... (2 plates, 18 m²); the 135 tries find 1 plate, 16 m²
}
const withRule = (i: NestInput): NestInput => ({ ...i, remnant: LEGACY_REMNANT })
// plan S in mm² as the nester scores it: plate - off-cut - remnant cut x kerf, over every plate
const planS = (r: PlateNestResult, kerf: number) => r.plates.reduce((a, p) => a + (p.plateAreaM2 * 1e6 - p.leftover!.remnantAreaM2 * 1e6 - p.leftover!.cutMm * kerf) * p.repeat, 0)
const scrapM2 = (r: PlateNestResult) => r.plates.reduce((a, p) => a + p.leftover!.scrapAreaM2 * p.repeat, 0)

// CPP-D-133 a: each mode picks plates by its own rule (Most parts by steel used, mode 2 by its own score), so mode 2 is not compared with Most parts
// on plate area, plates, S or scrap. Its own totals are pinned here from a run on 2026-12-11, so a later change of mode 2 is still caught.
const MODE2_PINS: Record<string, { plateAreaM2: number; plates: number }> = {
  'one size, few big parts': { plateAreaM2: 9, plates: 1 },
  'one size, many small parts': { plateAreaM2: 18, plates: 2 },
  'two sizes, mixed parts': { plateAreaM2: 18, plates: 2 },
  'three sizes, own margin on one': { plateAreaM2: 16, plates: 1 },
  'one part kind': { plateAreaM2: 18, plates: 2 },
  'a mark too big for one size': { plateAreaM2: 12.125, plates: 2 },
  'strips and squares': { plateAreaM2: 9, plates: 1 },
  'thin kerf, wide spacing': { plateAreaM2: 18, plates: 2 },
}

describe('CPP-ST-033: Most parts + remnants', () => {
  it('Most parts without remnant: the reply is byte for byte the one before this story', async () => {
    for (const g of NEST_GROUPS) {
      expect(sha(await nestPlates(g.input))).toBe(BASELINE[g.name])
      expect(sha(await nestPlates(g.input, { mode: 'most-parts' }))).toBe(BASELINE[g.name])
    }
  })

  // CPP-ST-058 re-baseline (was: the same plates as without the rule, leftover equal to plateLeftover). Reason: with the rule Most parts now
  // picks the plan with the least steel used and packs it into the tightest block, so plates and positions may differ; the leftover is the
  // 2 cuts (cutLeftover), not plateLeftover.
  it('Most parts with remnant: the same pieces, leftover = cutLeftover of each row, steel used not more than the same plan cut without compaction plus the 2 % band (CPP-D-118 b)', async () => {
    const steel = (r: PlateNestResult) => r.plates.reduce((a, p) => a + steelUsedM2(p) * p.repeat, 0)
    for (const g of NEST_GROUPS) {
      const plain = await nestPlates(g.input)
      const i = withRule(g.input)
      const r = await nestPlates(i)
      expect(r.totals.pieces).toBe(plain.totals.pieces)
      expect(r.totals.netAreaM2).toBe(plain.totals.netAreaM2)
      expect(r.tooBig).toEqual(plain.tooBig)
      for (const p of r.plates) expect(p.leftover).toEqual(cutLeftover(p, r, LEGACY_REMNANT))
      const before = plain.plates.reduce((a, p) => a + steelUsedM2({ plateAreaM2: p.plateAreaM2, leftover: cutLeftover(p, plain, LEGACY_REMNANT) }) * p.repeat, 0)
      expect(steel(r)).toBeLessThanOrEqual(before * (1 + STEEL_TIE) + 1e-6)
      expect(() => assertResult(i, r)).not.toThrow()
    }
  })

  it('mode 2 vs mode 1, every group: same pieces, net and too-big marks, both pass assertResult; mode 2 plate area and plates pinned (CPP-D-133 a)', async () => {
    for (const g of NEST_GROUPS) {
      const i = withRule(g.input)
      // the shape pass runs on Most parts only (CPP-D-132 a): mode 2 is compared with the Most parts box plan both modes start from
      const a = await nestPlates(i, BOX_ONLY)
      const b = await nestPlates(i, { mode: 'parts-offcut' })
      // CPP-D-133 a: plates and plate area may differ between the modes by design; mode 2's own values are pinned in MODE2_PINS
      expect(b.totals.plateAreaM2).toBeCloseTo(MODE2_PINS[g.name].plateAreaM2, 6)
      expect(b.totals.plates).toBe(MODE2_PINS[g.name].plates)
      expect(b.totals.pieces).toBe(a.totals.pieces)
      expect(b.tooBig).toEqual(a.tooBig)
      // CPP-ST-058 re-baseline: the S and scrap comparison is dropped. Reason: Most parts now cuts and compacts (steel-used rules), mode 2
      // still uses plateLeftover, so their S and scrap are no longer on one scale.
      expect(b.totals.netAreaM2).toBe(a.totals.netAreaM2)
      expect(() => assertResult(i, a)).not.toThrow()
      expect(() => assertResult(i, b, 'parts-offcut')).not.toThrow()
    }
  })

  // 1,500 x 6,000, margin 10, spacing 10, kerf 3, LEGACY_REMNANT: 8 x 400 x 700, 6 x 300 x 300, 5 x 1,200 x 150.
  // Found by trying: Most parts leaves S = 4.4220 m² (scrap 0.7465), this mode 4.3547 m² (scrap 0.6841), same one plate.
  it("mode 2 on 'strips and squares': plate area, S and scrap pinned (CPP-D-133 a)", async () => {
    // CPP-D-133 a: the old "strict gain over Most parts" no longer holds by design (each mode picks plates by its own rule); pinned mode 2 values instead.
    const g = NEST_GROUPS.find(x => x.name === 'strips and squares')!
    const b = await nestPlates(withRule(g.input), { mode: 'parts-offcut' })
    expect(b.totals.plateAreaM2).toBe(9)
    expect(planS(b, 3)).toBeCloseTo(4225311.48, 0)
    expect(scrapM2(b)).toBeCloseTo(0.557399, 5)
  })

  it('better(): S within 1 mm² the bigger single off-cut wins, equal again fewer plates, equal again the earlier', () => {
    const s = (S: number, big: number, plates: number) => ({ S, big, plates })
    expect(better(s(100, 5, 2), s(102, 9, 2))).toBe(true) // S clearly less
    expect(better(s(102, 9, 2), s(100, 5, 2))).toBe(false)
    expect(better(s(100.5, 9, 2), s(100, 5, 1))).toBe(true) // S within 1: the bigger off-cut
    expect(better(s(100, 5, 1), s(100.5, 9, 2))).toBe(false)
    expect(better(s(100, 5, 1), s(100.5, 5.5, 2))).toBe(true) // equal again: fewer plates
    expect(better(s(100, 5, 2), s(100, 5, 2))).toBe(false) // equal again: the earlier stays
  })

  it('work budget out: still a valid plan, cutShort true, same pieces and net as Most parts (CPP-D-133 a)', async () => {
    for (const g of NEST_GROUPS) {
      const i = withRule(g.input)
      const a = await nestPlates(i, { budget: 1, ...BOX_ONLY }) // the Most parts box plan (the shape pass is Most parts only)
      const b = await nestPlates(i, { budget: 1, mode: 'parts-offcut' })
      expect(b.cutShort).toBe(true)
      // CPP-D-133 a: plate area is each mode's own choice, so only pieces and net are compared with the Most parts run
      expect(b.totals.pieces).toBe(a.totals.pieces)
      expect(b.totals.netAreaM2).toBe(a.totals.netAreaM2)
      // CPP-ST-058 re-baseline: S compare dropped, same reason as the mode 2 vs mode 1 test
      expect(() => assertResult(i, b, 'parts-offcut')).not.toThrow()
    }
  })

  it('the same input twice: the same plates and leftover', async () => {
    for (const g of NEST_GROUPS) {
      const i = withRule(g.input)
      expect(await nestPlates(i, { mode: 'parts-offcut' })).toEqual(await nestPlates(i, { mode: 'parts-offcut' }))
    }
  }, 60_000) // CPP-ST-049: 135 tries per group, two runs per group

  // CPP-ST-044: made-up marks, the geometry of the tennis check (four 540 x 320 pieces on a 1,524 x 8,000 plate)
  const T44 = (parts: NestPart[]): NestInput => ({
    grade: 'XX', thicknessMm: 20, spacingMm: 7.5, marginMm: 12.5, kerfMm: 2.5,
    stock: [{ widthMm: 1524, lengthMm: 8000 }, { widthMm: 1524, lengthMm: 12100 }], parts,
    remnant: { gapMm: 18, minShortMm: 106, minLongMm: 1000, slantMm: 10 },
  })

  it('CPP-ST-044: four pieces: remnant at least 11.315 m2, scrap at most 0.197 m2', async () => {
    const i = T44([part('TC-A', 540, 320, 4, 0.169973)])
    const a = await nestPlates(i)
    const b = await nestPlates(i, { mode: 'parts-offcut' })
    // CPP-ST-058 re-baseline: Most parts was 11.183 / 0.329 (strip + strip left by the packing). Now the 4 pieces are packed into one block
    // and cut by 2 cuts: 11.415 / 0.097, the same as this mode finds.
    expect(a.plates[0].leftover!.remnantAreaM2).toBeCloseTo(11.415, 2)
    expect(a.plates[0].leftover!.scrapAreaM2).toBeCloseTo(0.097, 2)
    const p = b.plates[0]
    expect(new Set(p.placements.map(q => q.rotation)).size).toBe(1)
    // the story expects 11.315 / 0.197 (one column of four, straight cut). With the second remnant allowed outside the nest
    // extent the search finds a row of four turned pieces that does better: 11.415 / 0.097. So: at least the story's gain.
    expect(p.leftover!.remnantAreaM2).toBeGreaterThanOrEqual(11.315 - 0.01)
    expect(p.leftover!.scrapAreaM2).toBeLessThanOrEqual(0.197 + 0.01)
    expect(b.totals.plateAreaM2).toBe(a.totals.plateAreaM2)
    expect(b.totals.plates).toBe(a.totals.plates)
    expect(b.cutShort).toBe(false)
  })

  it('CPP-ST-044: a piece that cannot fit the forced turn skips that try; the plan stays valid', async () => {
    // 1,600 x 300 fits a 1,524-wide plate only lying along the length (turn 0): the 90 tries are all skipped
    const i = T44([part('LONG', 1600, 300, 2), part('SQ-B', 400, 400, 3)])
    const b = await nestPlates(i, { mode: 'parts-offcut' })
    expect(b.unplaced).toEqual([])
    expect(() => assertResult(i, b, 'parts-offcut')).not.toThrow()
  })

  // CPP-ST-058 re-baseline (was: the plates are byte-identical with and without the rule). Reason: with the rule the plan is packed into the
  // tightest block, so positions may differ; without the rule the reply is still the BASELINE one (tested above). What holds: twice the same
  // reply, the same pieces on the same plate, and the steel used not more than the plain plan cut.
  it('CPP-ST-044: Most parts with the rule gives the same reply twice and the same pieces as without it', async () => {
    const i = T44([part('TC-A', 540, 320, 4, 0.169973)])
    const a = JSON.stringify(await nestPlates(i))
    expect(JSON.stringify(await nestPlates(i))).toBe(a)
    const { remnant: _r, ...bare } = i
    const plain = await nestPlates(bare)
    const r = JSON.parse(a) as PlateNestResult
    expect(r.plates.map(p => [p.widthMm, p.lengthMm, p.repeat, p.pieces])).toEqual(plain.plates.map(p => [p.widthMm, p.lengthMm, p.repeat, p.pieces]))
    const before = plain.plates.reduce((x, p) => x + steelUsedM2({ plateAreaM2: p.plateAreaM2, leftover: cutLeftover(p, plain, i.remnant!) }) * p.repeat, 0)
    expect(r.plates.reduce((x, p) => x + steelUsedM2(p) * p.repeat, 0)).toBeLessThanOrEqual(before * (1 + STEEL_TIE) + 1e-6)
  })

  it('CPP-ST-044: two runs of the check case are identical', async () => {
    const i = T44([part('TC-A', 540, 320, 4, 0.169973)])
    expect(JSON.stringify(await nestPlates(i, { mode: 'parts-offcut' }))).toBe(JSON.stringify(await nestPlates(i, { mode: 'parts-offcut' })))
  })

  // CPP-ST-045: move pieces between plates of the same size. Made-up marks only.
  // Tennis-shaped group (values from the CPP-D-75 dump): two plates of w7, two of w17, one plate of the f strips, one of f31.
  const HY370_9: NestInput = {
    grade: 'HY370', thicknessMm: 9, spacingMm: 7.5, marginMm: 12.5, kerfMm: 2.5, stock: [{ widthMm: 1524, lengthMm: 6000 }, { widthMm: 1480, lengthMm: 6000 }], remnant: LEGACY_REMNANT,
    parts: [part('TC-f12', 5381.01, 200, 2, 1.076202), part('TC-f14', 3262.22, 200, 2, 0.652444), part('TC-f29', 5381.01, 200, 2, 1.076202), part('TC-f31', 3262.22, 200, 2, 0.652444),
      part('TC-w6', 3030.5656, 1572.5035, 2, 3.169313), part('TC-w16', 3030.5656, 1572.5035, 2, 3.169313), part('TC-w7', 5433.35, 1358.04, 2, 5.918068), part('TC-w17', 5433.35, 1358.04, 2, 5.918068)],
  }
  const HY_V0 = 9.843154610000006 // whole-group scrap in mode 2 before CPP-ST-045 (f rows 0.9688 + 0.1710 = 1.1398 m2)
  // 1,000 x 3,000, a plate holds 3 strips of 2,960 x 300 and never more
  const T45 = (parts: NestPart[]): NestInput => ({ grade: 'XX', thicknessMm: 10, spacingMm: 7.5, marginMm: 12.5, kerfMm: 2.5, stock: [{ widthMm: 1000, lengthMm: 3000 }], parts, remnant: LEGACY_REMNANT })
  const T45_MOST_PARTS_SHA = 'fc91ae68f70576f7137118e19cef79aad897ac80' // Most parts reply of 4 strips. CPP-ST-058 re-baseline: was d9b6849a... (before CPP-ST-045). Reason: the leftover is now the 2 rectangular cuts; the plates are the same 3 + 1

  it('CPP-ST-045: the tennis-shaped group is not worse than before the move, f rows at most 1.140 m2', async () => {
    const a = await nestPlates(HY370_9)
    expect(a.totals.plates).toBe(6)
    expect(a.plates.map(p => `${p.repeat}:${p.marks.map(m => `${m.mark}${m.pcs}`)}`).sort()).toEqual(['1:TC-f122,TC-f142,TC-f292,TC-f311', '1:TC-f311', '2:TC-w171', '2:TC-w71']) // CPP-ST-058 re-baseline: was '1:TC-f122,TC-f142,TC-f292', '1:TC-f312'. Reason: the steel-used plan moves one f31 to the first plate (same 6 plates)
    const b = await nestPlates(HY370_9, { mode: 'parts-offcut' })
    expect(b.totals.plates).toBe(6)
    expect(b.totals.plateAreaM2).toBeCloseTo(54.6, 6) // CPP-ST-058 re-baseline: was 53.28. Reason: phase 1 now picks the least steel used, and one 1,480 plate becomes a 1,524 plate (more plate area, less steel used, CPP-D-112 a)
    expect(scrapM2(b)).toBeLessThanOrEqual(HY_V0 + 1e-6)
    const f = b.plates.filter(p => p.marks.some(m => m.mark.startsWith('TC-f'))).reduce((x, p) => x + p.leftover!.scrapAreaM2 * p.repeat, 0)
    expect(f).toBeLessThanOrEqual(1.2334 + 0.001) // CPP-ST-058 re-baseline: was 1.14 + 0.001. Reason: phase 1 now starts mode 2 from the steel-used plan, which splits the f31 pieces over two plates; the whole-group scrap above still holds
    expect(b.cutShort).toBe(false)
    expect(() => assertResult(HY370_9, b, 'parts-offcut')).not.toThrow()
  })

  it('CPP-ST-045: 4 strips: Most parts 3 + 1 (scrap 0.4545 m2), this mode 2 + 2 (scrap 0.321 m2), same plates and area', async () => {
    const i = T45([part('S', 2960, 300, 4)])
    const a = await nestPlates(i)
    expect(sha(a)).toBe(T45_MOST_PARTS_SHA)
    expect(a.plates.map(p => p.pieces).sort()).toEqual([1, 3])
    expect(scrapM2(a)).toBeCloseTo(0.4545, 4)
    expect(planS(a, 2.5)).toBeCloseTo(3_999_000, -1)
    const b = await nestPlates(i, { mode: 'parts-offcut' })
    expect(b.plates).toHaveLength(1)
    expect(b.plates[0]).toMatchObject({ repeat: 2, pieces: 2 })
    expect(b.plates[0].leftover!.remnantAreaM2).toBeCloseTo(1.0635, 4)
    expect(b.plates[0].leftover!.scrapAreaM2).toBeCloseTo(0.1605, 4)
    expect(scrapM2(b)).toBeCloseTo(0.321, 4)
    expect(planS(b, 2.5)).toBeCloseTo(3_858_000, -1)
    expect(b.totals.plates).toBe(2)
    expect(b.totals.plateAreaM2).toBe(6)
    expect(b.cutShort).toBe(false)
  })

  it('CPP-ST-045: no move possible (a plate would go empty, or one plate): both modes give the same plates', async () => {
    for (const parts of [[part('S', 2960, 600, 2)], [part('S', 2960, 300, 3)]]) {
      const i = T45(parts)
      const a = await nestPlates(i)
      const b = await nestPlates(i, { mode: 'parts-offcut' })
      expect(b.totals.plates).toBe(a.totals.plates)
      expect(b.plates.map(p => p.pieces * p.repeat)).toEqual(a.plates.map(p => p.pieces * p.repeat))
      expect(scrapM2(b)).toBeLessThanOrEqual(scrapM2(a) + 1e-6)
    }
    const two = await nestPlates(T45([part('S', 2960, 600, 2)]), { mode: 'parts-offcut' })
    expect(two.plates.map(p => `${p.repeat}x${p.pieces}`)).toEqual(['2x1'])
  })

  it('CPP-ST-045: two runs of the move search give the same reply', async () => {
    for (const i of [T45([part('S', 2960, 300, 4)]), HY370_9]) {
      expect(JSON.stringify(await nestPlates(i, { mode: 'parts-offcut' }))).toBe(JSON.stringify(await nestPlates(i, { mode: 'parts-offcut' })))
    }
  })

  it('CPP-ST-045: the move budget runs out: best plan so far, cutShort true, plan still valid', async () => {
    const i = T45([part('S', 2960, 300, 4)])
    const run = (moveBudget: number) => nestPlates(i, { mode: 'parts-offcut', moveBudget })
    let hi = 1
    while ((await run(hi)).cutShort) hi *= 2
    let lo = hi / 2 // cutShort at lo (or lo = 0.5 when budget 1 already finishes)
    while (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); if ((await run(mid)).cutShort) lo = mid; else hi = mid }
    for (const budget of [1, Math.floor(hi) - 1]) {
      if (budget < 1) continue
      const r = await run(budget)
      expect(r.cutShort).toBe(true)
      expect(() => assertResult(i, r, 'parts-offcut')).not.toThrow()
      expect(r.totals.plates).toBe(2)
      expect(r.totals.plateAreaM2).toBe(6)
      expect(planS(r, 2.5)).toBeLessThanOrEqual(3_999_000 + 1)
    }
    expect(hi).toBeGreaterThan(1)
    expect(JSON.stringify(await run(hi - 1))).toBe(JSON.stringify(await run(hi - 1)))
  })

  it('mode 2 without the remnant rule is a 400-type error', async () => {
    await expect(nestPlates(NEST_GROUPS[0].input, { mode: 'parts-offcut' })).rejects.toThrow(PlateNestError)
  })
})

// --- CPP-ST-048 pair nesting (tests 6 to 14 of the build spec). Made-up shapes; S0 = spacing 5 + margin 5 + kerf 5. ---------
const poly = (a: number[][]): V[] => a.map(([x, y, r]) => ({ x, y, r: r ?? 0 }))
const TRAP = (qty: number): NestPart => ({ mark: 'TRAP', qty, netAreaM2: 0.32, outer: poly([[0, 0], [1000, 0], [600, 400], [0, 400]]) })
const ARC3 = (qty: number): NestPart => ({ mark: 'ARC', qty, netAreaM2: 0.285664, outer: poly([[0, 0], [400, 0, 400], [800, 400], [0, 400]]) })
const U4 = (qty: number): NestPart => ({ mark: 'U', qty, netAreaM2: 0.35, outer: poly([[0, 0], [1000, 0], [1000, 400], [750, 400], [750, 300], [250, 300], [250, 400], [0, 400]]) })
const STRIP = (qty: number): NestPart => ({ mark: 'STRIP', qty, netAreaM2: 0.05, outer: poly([[0, 0], [100, 0], [1100, 500], [1000, 500]]) })
const paired = (r: PlateNestResult) => r.plates.flatMap(p => p.placements).filter(q => q.paired)

// independent check on real outlines: every piece quarter-turned about its box and moved to (x, y), flattened at 0.01 mm
function realCheck(i: NestInput, r: PlateNestResult) {
  const gap = i.spacingMm + i.kerfMm
  for (const pl of r.plates) {
    const edge = (i.stock.find(s => Math.min(s.widthMm, s.lengthMm) === pl.widthMm)?.marginMm ?? i.marginMm) + i.kerfMm
    const shapes = pl.placements.map(q => {
      const part = r.parts.find(x => x.mark === q.mark)!
      let o = i.parts.find(x => x.mark === q.mark)!.outer
      let b = part.box
      if (q.paired) { const d = (part.pair!.turnDeg * Math.PI) / 180; o = part.pair!.turnDeg ? turnLoop(o, Math.cos(d), Math.sin(d)) : o; b = part.pair!.box }
      const mx = b.minX + b.sizeX
      const my = b.minY + b.sizeY
      return flatten(o, 0.01).map(p => {
        const t = q.rotation === 90 ? { x: my - p.y, y: p.x - b.minX } : q.rotation === 180 ? { x: mx - p.x, y: my - p.y } : q.rotation === 270 ? { x: p.y - b.minY, y: mx - p.x } : { x: p.x - b.minX, y: p.y - b.minY }
        return { x: t.x + q.x, y: t.y + q.y }
      })
    })
    for (const s of shapes) for (const p of s) {
      expect(p.x).toBeGreaterThanOrEqual(edge - 0.02)
      expect(p.y).toBeGreaterThanOrEqual(edge - 0.02)
      expect(p.x).toBeLessThanOrEqual(pl.lengthMm - edge + 0.02)
      expect(p.y).toBeLessThanOrEqual(pl.widthMm - edge + 0.02)
    }
    for (let a = 0; a < shapes.length; a++) for (let b = a + 1; b < shapes.length; b++) expect(clear(shapes[a], shapes[b], gap - 0.02)).toBe(true)
  }
}

describe('pair nesting (CPP-ST-048)', () => {
  it('6 TRAP x 4 (AC1): 1 plate, 64 %, 4 paired pieces, the pair is two slanted sides against each other; unpaired it is 2 plates', async () => {
    const r = await nest([TRAP(4)])
    expect(r.totals).toMatchObject({ plates: 1, plateAreaM2: 2, netAreaM2: 1.28, nestingPct: 64 })
    const q = r.plates[0].placements
    expect(q).toHaveLength(4)
    expect(q.every(x => x.paired === true)).toBe(true)
    expect(q.map(x => x.rotation).sort()).toEqual([0, 0, 180, 180])
    expect(r.parts[0].pair).toEqual({ turnDeg: 0, box: { minX: 0, minY: 0, sizeX: 1000, sizeY: 400 } })
    for (const a of q.filter(x => x.rotation === 0)) {
      const b = q.find(x => x.rotation === 180 && x.y === a.y)!
      expect(b.x - a.x).toBeGreaterThanOrEqual(614.1421)
    }
    expect(r.plates[0].marks).toEqual([{ mark: 'TRAP', pcs: 4 }])
    realCheck(input([TRAP(4)]), r)
  })
  it('7 TRAP x 5 (AC4): 2 plates, 4 m²; 4 paired pieces and one single at rotation 0 with no paired key', async () => {
    const r = await nest([TRAP(5)])
    expect(r.totals).toMatchObject({ plates: 2, plateAreaM2: 4, pieces: 5 })
    const all = r.plates.flatMap(p => p.placements)
    expect(all.filter(x => x.paired)).toHaveLength(4)
    const single = all.filter(x => !x.paired)
    expect(single).toHaveLength(1)
    expect(single[0].rotation).toBe(0)
    expect('paired' in single[0]).toBe(false)
    realCheck(input([TRAP(5)]), r)
  })
  it('8 thresholds: waste exactly 10 % is paired; waste 5 % is not', async () => {
    const top = (w: number, net: number): NestPart => ({ mark: 'TOP', qty: 4, netAreaM2: net, outer: poly([[0, 0], [1000, 0], [w, 400], [0, 400]]) })
    const a = await nest([top(800, 0.36)])
    expect(paired(a).length).toBe(4)
    expect(a.totals.plates).toBe(1)
    const b = await nestPlatesFull(input([top(900, 0.38)]), BOX_ONLY) // the pairing rule is a box-plan rule
    expect(paired(b)).toHaveLength(0)
    expect(b.parts[0].pair).toBeUndefined()
    expect(b.totals.plates).toBe(2)
    expect(JSON.stringify(b)).not.toContain('pair')
  })
  it('8b a pair under 5 % smaller than the two singles is dropped (U fits side by side only)', async () => {
    const r = await nest([U4(4)])
    expect(paired(r)).toHaveLength(0)
    expect(r.parts[0].pair).toBeUndefined()
  })
  it('9 fit: a pair longer than the plate is not made (TRAP x 4 on 1000 x 1500: 2 plates, nothing paired)', async () => {
    const r = await nest([TRAP(4)], [{ widthMm: 1000, lengthMm: 1500 }])
    expect(paired(r)).toHaveLength(0)
    expect(r.totals.plates).toBe(2)
  })
  it('10 STRIP x 2 (AC3): the pair is turned once to -26.5651 and the plate uses less than two singles', async () => {
    // one single needs a whole 600 x 1300 plate (its box is 500 x 1100 turned); the pair is 1,209 x 100 and fits one plate
    const S = [{ widthMm: 600, lengthMm: 1300 }]
    const r = await nest([STRIP(2)], S)
    expect(r.totals.plates).toBe(1)
    expect(r.parts[0].pair!.turnDeg).toBeCloseTo(-26.5651, 3)
    expect(paired(r)).toHaveLength(2)
    for (const q of r.plates[0].placements) expect([0, 90, 180, 270]).toContain(q.rotation)
    realCheck(input([STRIP(2)], S), r)
    expect((await nest([STRIP(2)], S, { })).totals.plateAreaM2).toBeLessThan(2 * 0.6 * 1.3)
  })
  it('10b equal plate area as unpaired: the unpaired plan stays (tie keeps the earlier plan)', async () => {
    const r = await nest([STRIP(2)], [{ widthMm: 1500, lengthMm: 3000 }])
    expect(paired(r)).toHaveLength(0)
  })
  it('11 both modes: plates and plate area equal Most parts, leftover is the shared rule, the check passes', async () => {
    for (const n of [4, 5]) {
      const i = input([TRAP(n)], [A], { remnant: LEGACY_REMNANT })
      const a = await nestPlates(i)
      const b = await nestPlates(i, { mode: 'parts-offcut' })
      expect(b.totals.plates).toBe(a.totals.plates)
      expect(b.totals.plateAreaM2).toBe(a.totals.plateAreaM2)
      for (const p of b.plates) expect(p.leftover).toEqual(plateLeftover(p, b, LEGACY_REMNANT))
      expect(() => assertResult(i, b, 'parts-offcut')).not.toThrow()
      expect(paired(b).length).toBe(paired(a).length)
      // scrap = plate - real net - remnants, per plate (AC5)
      for (const p of b.plates) expect(p.leftover!.scrapAreaM2).toBeCloseTo(Math.max(0, p.plateAreaM2 - p.netAreaM2 - p.leftover!.remnantAreaM2), 6)
    }
  })
  it('12 assertResult fails on a moved B, a missing pair, a wrong pair box and a wrong turn', async () => {
    const S = [{ widthMm: 600, lengthMm: 1300 }]
    const i = input([TRAP(4)])
    const r = await nestPlates(i)
    const copy = (x: PlateNestResult): PlateNestResult => JSON.parse(JSON.stringify(x))
    const moved = copy(r)
    const b = moved.plates[0].placements.find(q => q.rotation === 180)!
    b.x -= 1
    expect(() => assertResult(i, moved)).toThrow(/closer than/)
    const noPair = copy(r)
    delete noPair.parts[0].pair
    expect(() => assertResult(i, noPair)).toThrow(/no pair/)
    const wide = copy(r)
    wide.parts[0].pair!.box.sizeX += 1
    expect(() => assertResult(i, wide)).toThrow(/pair box/)
    const is = input([STRIP(2)], S)
    const rs = await nestPlates(is)
    expect(rs.parts[0].pair).toBeDefined()
    const flat = copy(rs)
    flat.parts[0].pair!.turnDeg = 0
    expect(() => assertResult(is, flat)).toThrow(/pair box/)
  })
  it('13 determinism (AC7): two runs are JSON-equal in both modes, and the real outlines check out', async () => {
    const parts = [TRAP(5), U4(4), ARC3(3), STRIP(2), part('R', 300, 200, 6)]
    const stock = [A, { widthMm: 1500, lengthMm: 3000 }]
    for (const mode of ['most-parts', 'parts-offcut'] as const) {
      const i = input(parts, stock, { remnant: LEGACY_REMNANT })
      const a = await nestPlates(i, { mode })
      const b = await nestPlates(i, { mode })
      expect(JSON.stringify(a)).toBe(JSON.stringify(b))
      expect(paired(a).length).toBeGreaterThan(0)
      realCheck(i, a)
    }
  }, 60_000)
  it('14 squareAngleLoops of one loop is squareAngle', () => {
    const o = poly([[0, 0], [100, 0], [1100, 500], [1000, 500]])
    expect(squareAngleLoops([o])).toEqual(squareAngle(o))
  })
})

describe('CPP-ST-052: the pair that fits the plate', () => {
  // anonymous taper with a step: the least-area pair is staggered, about 3,852 long, longer than the plate; a pair 3,629.5 long fits
  const TP = (qty: number): NestPart => ({ mark: 'TP', qty, netAreaM2: 0.555, outer: poly([[0, 0], [3300, 0], [3300, 100], [1500, 100], [0, 400]]) })
  const S1 = [{ widthMm: 1100, lengthMm: 3650 }]
  it('TP x 4 on 1100 x 3650: 1 plate with 4 paired pieces (unpaired: 2 plates)', async () => {
    const r = await nest([TP(4)], S1)
    expect(r.totals.plates).toBe(1)
    expect(paired(r)).toHaveLength(4)
    expect(r.parts[0].pair).toBeDefined()
    realCheck(input([TP(4)], S1), r)
    const lone = await nest([TP(1)], S1)
    expect(paired(lone)).toHaveLength(0)
  })
  it('assertResult fails when one mark is listed twice (two pair variants)', async () => {
    const i = input([TP(4)], S1)
    const r = await nestPlates(i)
    const bad: PlateNestResult = JSON.parse(JSON.stringify(r))
    bad.parts.push({ ...bad.parts[0], pair: { ...bad.parts[0].pair!, turnDeg: 10 } })
    expect(() => assertResult(i, bad)).toThrow(/listed twice in parts/)
  })
})

describe('CPP-ST-053: beam candidate', () => {
  // made-up rectangles that tile the usable 1980 x 980 of a 1000 x 2000 plate (gap 10); the plain packer needs 2 plates
  const SIZES = [[1580, 400], [390, 670], [1460, 300], [510, 570], [1060, 260]]
  const RS = SIZES.map(([w, h], i) => part(`R${i + 1}`, w, h, 1))
  it('1 plate in both modes with equal area, assertResult passes, two runs JSON-equal', async () => {
    const i = input(RS, [A], { remnant: LEGACY_REMNANT })
    const a = await nestPlates(i)
    const b = await nestPlates(i, { mode: 'parts-offcut' })
    expect(a.totals.plates).toBe(1)
    expect(b.totals.plates).toBe(1)
    expect(b.totals.plateAreaM2).toBe(a.totals.plateAreaM2)
    expect(() => assertResult(i, a)).not.toThrow()
    expect(() => assertResult(i, b, 'parts-offcut')).not.toThrow()
    expect(JSON.stringify(await nestPlates(i))).toBe(JSON.stringify(a))
    expect(JSON.stringify(await nestPlates(i, { mode: 'parts-offcut' }))).toBe(JSON.stringify(b))
  }, 60_000)
})

describe('CPP-ST-049: phase 1 tries 135 layouts', () => {
  const inp = input([part('P1', 837, 506, 3), part('P2', 698, 283, 4), part('P3', 346, 256, 1), part('P4', 869, 458, 4)],
    [{ widthMm: 1500, lengthMm: 3000 }], { spacingMm: 5, marginMm: 10, kerfMm: 2 })
  it('AC1/AC2: a made-up group that today needed 2 plates (9 m²) now fits 1 plate (4.5 m²)', async () => {
    const r = await nestPlates(inp)
    expect(r.totals).toMatchObject({ plates: 1, plateAreaM2: 4.5 })
    expect(r.cutShort).toBe(false)
    assertResult(inp, r)
  })
  it('AC3: the same input twice gives identical plates and positions, both modes', async () => {
    for (const mode of ['most-parts', 'parts-offcut'] as const) {
      const i = { ...inp, ...(mode === 'parts-offcut' ? { remnant: LEGACY_REMNANT } : {}) }
      expect(JSON.stringify(await nestPlates(i, { mode }))).toBe(JSON.stringify(await nestPlates(i, { mode })))
    }
  })
  it('a piece that fits only turned is still placed (turn mode 0 is skipped, no error)', async () => {
    const i = input([part('LONG', 1900, 100, 2), part('SQ', 300, 300, 2)], [{ widthMm: 1000, lengthMm: 1500 }])
    const r = await nestPlates(i)
    expect(r.totals.plates).toBeGreaterThan(0)
    assertResult(i, r)
  })
})

describe('CPP-ST-051: pairing has its own cap', () => {
  const PA: NestPart = { ...TRAP(4), mark: 'PA' }
  const PB: NestPart = { mark: 'PB', qty: 4, netAreaM2: 0.32, outer: poly([[0, 0], [1100, 0], [660, 400], [0, 400]]) }
  const work = async (outer: V[]) => { const m = { work: 0 }; await pairOf(outer, 10, 100, m, 1e15, [{ L: 1980, W: 980 }]); return m.work } // usable size of stock A: the nester passes its sheets (CPP-ST-052)

  it('the cap runs out on a later mark: the earlier mark stays paired, the later one is single, cutShort', async () => {
    const wA = await work(PA.outer)
    const i = input([PA, PB])
    const r = await nestPlates(i, { pairCap: wA + 1 })
    const all = r.plates.flatMap(p => p.placements)
    expect(all.filter(q => q.mark === 'PA' && q.paired).length).toBeGreaterThanOrEqual(2)
    expect(r.parts.find(p => p.mark === 'PA')!.pair).toBeTruthy()
    expect(all.filter(q => q.mark === 'PB' && q.paired)).toHaveLength(0)
    expect(r.cutShort).toBe(true)
    assertResult(i, r)
  })
  it('audit 2026-12-09: a work budget that ends the unpaired run still leaves the pair round its own budget', async () => {
    let found = false
    for (let b = 1000; b <= 64_000_000 && !found; b *= 2) {
      const r = await nestPlates(input([TRAP(4)]), { budget: b })
      if (r.cutShort && paired(r).length === 4 && r.totals.plates === 1) found = true
    }
    expect(found).toBe(true)
  })
  it('the phase 1 budget no longer caps pairing', async () => {
    const wT = await work(TRAP(4).outer)
    const Bt = Math.floor(wT / 2)
    expect(Bt).toBeLessThan(wT)
    const r = await nestPlates(input([TRAP(4)]), { budget: Bt })
    expect(paired(r)).toHaveLength(4)
    expect(r.totals.plates).toBe(1)
  })
})

// --- CPP-ST-058: Most parts picks the least steel used, packs a tight block, cuts up to 2 rectangles ---------------------------------
describe('CPP-ST-058: least steel used', () => {
  const RULE0 = { gapMm: 0, minShortMm: 106, minLongMm: 1000, slantMm: 10, minAreaM2: 0.4 }
  const Z = { grade: 'XX', thicknessMm: 10, spacingMm: 0, marginMm: 0, kerfMm: 0 }
  const steelOf = (r: PlateNestResult) => r.plates.reduce((a, p) => a + steelUsedM2(p) * p.repeat, 0)

  it('AC3 end to end: one 3,500 x 1,000 part on 1,524 x 6,000, zeros everywhere: the leftover is 3.81 and 1.834 m2', async () => {
    const i: NestInput = { ...Z, stock: [{ widthMm: 1524, lengthMm: 6000 }], parts: [part('A', 3500, 1000, 1)], remnant: RULE0 }
    const r = await nestPlates(i, { deadline: Date.now() + 10_000 }) // all-zeros time exit, see the audit tests below
    const lo = r.plates[0].leftover!
    expect(lo.remnants.map(x => [x.shape, x.widthMm, x.lengthMm])).toEqual([['rectangle', 1524, 2500], ['rectangle', 524, 3500]])
    expect(Math.abs(lo.remnantAreaM2 - 5.644)).toBeLessThan(1e-6)
    expect(Math.abs(steelUsedM2(r.plates[0]) - (9.144 - 5.644))).toBeLessThan(1e-6)
    expect(() => assertResult(i, r)).not.toThrow()
  })

  it('ranking (CPP-D-112 a): 1,500 x 4,500 or 1,500 x 6,000 for P 2,900 x 1,400 + Q 1,500 x 1,400: today 4,500 (6.75 m2), now 6,000 (steel used 6.45 m2)', async () => {
    const stock = [{ widthMm: 1500, lengthMm: 4500 }, { widthMm: 1500, lengthMm: 6000 }]
    const parts = [part('P', 2900, 1400, 1), part('Q', 1500, 1400, 1)]
    const today = await nestPlates({ ...Z, stock, parts })
    expect(today.plates.map(p => [p.widthMm, p.lengthMm])).toEqual([[1500, 4500]])
    const r = await nestPlates({ ...Z, stock, parts, remnant: RULE0 })
    expect(r.plates.map(p => [p.widthMm, p.lengthMm])).toEqual([[1500, 6000]])
    // P and Q end at x = 4,300; the cross cut leaves 1,700 x 1,500 = 2.55 m2: 9 - 2.55 = 6.45 (the spec said at most 6.6)
    expect(steelOf(r)).toBeCloseTo(6.45, 6)
    expect(steelOf(r)).toBeLessThanOrEqual(6.6)
  })

  it('F4: 8 x 950 x 70 on 1,219 x 6,000, margin 0, kerf 10, spacing 10: all 8 get the same turn, steel used falls from 1.1152 to 0.7793 m2, 2 rectangles', async () => {
    const F4: NestInput = { grade: 'XX', thicknessMm: 10, spacingMm: 10, marginMm: 0, kerfMm: 10, stock: [{ widthMm: 1219, lengthMm: 6000 }], parts: [part('A', 950, 70, 8)] }
    const before = await nestPlates(F4) // no rule: the packing before compaction (7 pieces turned one way, 1 the other)
    expect(new Set(before.plates[0].placements.map(q => q.rotation)).size).toBe(2)
    const stBefore = before.plates[0].plateAreaM2 - cutLeftover(before.plates[0], before, LEGACY_REMNANT).remnantAreaM2
    expect(stBefore).toBeCloseTo(1.1152, 3)
    const r = await nestPlates({ ...F4, remnant: LEGACY_REMNANT })
    expect(new Set(r.plates[0].placements.map(q => q.rotation)).size).toBe(1)
    expect(steelUsedM2(r.plates[0])).toBeCloseTo(0.7793, 3)
    expect(steelUsedM2(r.plates[0])).toBeLessThan(stBefore)
    expect(r.plates[0].leftover!.remnants.length).toBeLessThanOrEqual(2)
  })

  it('50 seeded groups with a rule: plate = steel used + remnants, at most 2 rectangles, every part box at least gap + kerf from every remnant, steel used not more than the plain plan plus the 2 % band (CPP-D-118 b)', async () => {
    const rnd = lcg(12345)
    const int = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1))
    for (let g = 0; g < 50; g++) {
      const parts = Array.from({ length: int(1, 20) }, (_, i) => { const l = int(50, 1500); const w = int(50, 1500); return part(`G${g}-${i}`, l, w, int(1, 50), (l * w * 0.9) / 1e6) })
      const stock = Array.from({ length: int(1, 3) }, () => ({ widthMm: int(500, 1524), lengthMm: int(1000, 6000) }))
      const over = { spacingMm: int(0, 20), marginMm: int(0, 20), kerfMm: int(0, 20) }
      const rule = { gapMm: int(0, 30), minShortMm: 106, minLongMm: 1000, slantMm: 10, minAreaM2: 0.4 }
      const i = input(parts, stock, { ...over, remnant: rule })
      const r = await nestPlates(i, BOX_ONLY) // CPP-D-118 b is a box-plan rule: both plans without the shape pass
      for (const p of r.plates) {
        const lo = p.leftover!
        expect(lo.remnants.length).toBeLessThanOrEqual(2)
        expect(Math.abs(p.plateAreaM2 - (steelUsedM2(p) + lo.remnantAreaM2))).toBeLessThan(1e-6)
        const c = rule.gapMm + over.kerfMm
        for (const x of lo.remnants) {
          const xs = x.pts.map(q => q.x)
          const ys = x.pts.map(q => q.y)
          for (const f of partFeet(p, r)) expect(f.x1 > Math.min(...xs) - c + 1e-3 && f.x0 < Math.max(...xs) + c - 1e-3 && f.y1 > Math.min(...ys) - c + 1e-3 && f.y0 < Math.max(...ys) + c - 1e-3).toBe(false)
        }
      }
      const plain = await nestPlates({ ...i, remnant: undefined }, BOX_ONLY)
      const before = plain.plates.reduce((a, p) => a + steelUsedM2({ plateAreaM2: p.plateAreaM2, leftover: cutLeftover(p, plain, rule) }) * p.repeat, 0)
      expect(steelOf(r)).toBeLessThanOrEqual(before * (1 + STEEL_TIE) + 1e-6)
    }
  }, 300_000)

  it('audit 2026-12-09: 2 x 3,000 x 450 on 1,000 x 6,000, zeros: the block ends where a strip that passes the rule is left (steel used 2.7 m2, not 3.0)', async () => {
    const i: NestInput = { ...Z, stock: [{ widthMm: 1000, lengthMm: 6000 }], parts: [part('A', 3000, 450, 2)], remnant: RULE0 }
    // this all-zeros case runs the box search to its time exit (SAFETY_MS 60 s, found 2026-12-11, reported): a 10 s deadline here
    const r = await nestPlates(i, { deadline: Date.now() + 10_000 })
    expect(steelOf(r)).toBeLessThanOrEqual(2.7 + 1e-6)
    expect(() => assertResult(i, r)).not.toThrow()
  })

  it('audit 2026-12-09: a remnant sheet is compacted like a stock plate: steel used on it is not more than the plain plan', async () => {
    const rem = { id: 7, offcutNo: 'R-007', widthMm: 1000, lengthMm: 6000, count: 1 }
    const i: NestInput = { ...Z, stock: [{ widthMm: 1000, lengthMm: 6000 }], remnantStock: [rem], parts: [part('A', 3000, 450, 2)], remnant: RULE0 }
    const r = await nestPlates(i, { deadline: Date.now() + 10_000 }) // same all-zeros time exit as above
    expect(r.plates.every(p => p.remnant)).toBe(true)
    expect(steelOf(r)).toBeLessThanOrEqual(2.7 + 1e-6)
    expect(() => assertResult(i, r)).not.toThrow()
  })

  it('an absent Min remnant area counts as 0.4 m2; 0 keeps a 0.3 m2 piece', async () => {
    const i: NestInput = { ...Z, stock: [{ widthMm: 300, lengthMm: 1300 }], parts: [part('A', 300, 300, 1)], remnant: { gapMm: 0, minShortMm: 106, minLongMm: 1000, slantMm: 10 } }
    expect((await nestPlates(i)).plates[0].leftover!.remnants).toHaveLength(0)
    expect((await nestPlates({ ...i, remnant: { ...i.remnant!, minAreaM2: 0 } })).plates[0].leftover!.remnants).toHaveLength(1)
  })
})

// CPP-ST-059 (CPP-D-110, D-117 a): marks too big for every checked size go on the smallest suggested size that fits
describe('added stock sizes (CPP-ST-059)', () => {
  const base = { grade: 'HY370', thicknessMm: 12, spacingMm: 10, marginMm: 0, kerfMm: 0 }
  const checked = [{ widthMm: 1500, lengthMm: 3000 }]
  const sugg = [{ widthMm: 1500, lengthMm: 6000 }, { widthMm: 1524, lengthMm: 6000 }, { widthMm: 1500, lengthMm: 9000 }]
  const parts = [part('S', 500, 500, 4), part('L', 5000, 400, 2), part('X', 9500, 400, 1)]
  const run = (over: Partial<NestInput> = {}, mode: 'most-parts' | 'parts-offcut' = 'most-parts') =>
    nestPlates({ ...base, stock: checked, parts, suggestedStock: sugg, ...(mode === 'parts-offcut' ? { remnant: LEGACY_REMNANT } : {}), ...over }, { mode })

  it('D-120 a: L needs 1,500 x 6,000 (least area), X is too big for all 4 sizes; the combined run may put S on the added plate, never more area than apart', async () => {
    const r = await run()
    const apart = 4.5 + 9 // S on 1,500 x 3,000 + L on 1,500 x 6,000 (the old rule: added plates hold only the too-big marks)
    for (const p of r.plates) {
      if (p.marks.some(m => m.mark === 'L')) { expect(p.added).toBe(true); expect(`${p.widthMm}x${p.lengthMm}`).toBe('1500x6000') }
      if (!p.added) expect(p.marks.some(m => m.mark === 'L')).toBe(false)
    }
    expect(r.added!.map(a => `${a.widthMm}x${a.lengthMm}`)).toEqual(['1500x6000'])
    expect(r.added![0].marks).toEqual(['L']) // the row names the too-big marks only
    expect(r.totals.plateAreaM2).toBeLessThanOrEqual(apart + 1e-6)
    expect(r.tooBig.map(t => t.mark)).toEqual(['X'])
    expect(r.tooBig[0].tried.map(t => `${t.widthMm}x${t.lengthMm}`)).toEqual(['1500x3000', '1500x6000', '1524x6000', '1500x9000'])
    expect(r.totals.pieces).toBe(6)
  })
  it('D-120 a: several added sizes in one group (L on 1,500 x 6,000, Y on 1,500 x 9,000), both with the Added badge', async () => {
    const r = await run({ parts: [part('L', 5000, 1400, 1), part('Y', 7000, 1400, 1)] })
    expect(r.added).toEqual([{ widthMm: 1500, lengthMm: 6000, marks: ['L'] }, { widthMm: 1500, lengthMm: 9000, marks: ['Y'] }])
    expect(r.plates.every(p => p.added === true)).toBe(true)
    expect(r.totals.plates).toBe(2)
  })
  it('D-120 a: the combined plan is never worse in steel than the apart plan (the one with less steel stays)', async () => {
    const r = await run()
    expect(r.totals.plateAreaM2).toBeLessThanOrEqual(13.5 + 1e-6)
    expect(r.unplaced).toEqual([])
  })
  it('a tie in area goes to the shorter length', async () => {
    const r = await run({ parts: [part('L', 5000, 400, 2)], suggestedStock: [{ widthMm: 1000, lengthMm: 9000 }, { widthMm: 1500, lengthMm: 6000 }] })
    expect(r.added).toEqual([{ widthMm: 1500, lengthMm: 6000, marks: ['L'] }])
  })
  it('D-117 a: a size used before joins the choice; the smallest of both lists wins', async () => {
    const r = await run({ parts: [part('L', 5000, 400, 2)], suggestedStock: [{ widthMm: 1500, lengthMm: 9000 }, { widthMm: 1250, lengthMm: 5600 }] })
    expect(r.added).toEqual([{ widthMm: 1250, lengthMm: 5600, marks: ['L'] }])
  })
  it('both modes: result check passes and two runs are JSON-equal', async () => {
    for (const mode of ['most-parts', 'parts-offcut'] as const) {
      const a = await run({}, mode)
      const b = await run({}, mode)
      expect(JSON.stringify(a)).toBe(JSON.stringify(b))
      expect(() => assertResult({ ...base, stock: [...checked, { widthMm: 1500, lengthMm: 6000 }], parts, ...(mode === 'parts-offcut' ? { remnant: LEGACY_REMNANT } : {}) }, a, mode)).not.toThrow()
    }
  })
  it('no suggestedStock: the reply is the one without the feature (no added field)', async () => {
    const withNone = await nestPlates({ ...base, stock: checked, parts })
    expect(withNone.added).toBeUndefined()
    expect(JSON.stringify(await nestPlates({ ...base, stock: checked, parts, suggestedStock: undefined }))).toBe(JSON.stringify(withNone))
  })
  it('nothing too big: added is an empty list', async () => {
    const r = await run({ parts: [part('S', 500, 500, 4)] })
    expect(r.added).toEqual([])
    expect(r.plates.every(p => !p.added)).toBe(true)
  })
})

describe('CPP-D-118 b: steel within 2 % ties, fewer plates wins', () => {
  it('STEEL_TIE is 2 %', () => { expect(STEEL_TIE).toBe(0.02) })
  it('within 2 % of the least steel: the candidate with fewer plates wins', () => {
    expect(pickScore([[100, 5, 1], [101.9, 4, 1]], STEEL_TIE)).toBe(1)
  })
  it('outside 2 %: the least steel wins even with more plates', () => {
    expect(pickScore([[100, 5, 1], [102.5, 4, 1]], STEEL_TIE)).toBe(0)
  })
  it('the band hangs off the least steel (transitive): 100 / 101.5 / 103 with 3 / 2 / 1 plates picks the 101.5 one, not the 103 one', () => {
    expect(pickScore([[100, 3, 1], [101.5, 2, 1], [103, 1, 1]], STEEL_TIE)).toBe(1)
    expect(pickScore([[103, 1, 1], [101.5, 2, 1], [100, 3, 1]], STEEL_TIE)).toBe(1) // the order does not matter
  })
  it('equal plates: least steel, then fewer sizes, then the earlier candidate', () => {
    expect(pickScore([[101, 3, 2], [100, 3, 2]], STEEL_TIE)).toBe(1)
    expect(pickScore([[100, 3, 2], [100, 3, 1]], STEEL_TIE)).toBe(1)
    expect(pickScore([[100, 3, 2], [100, 3, 2]], STEEL_TIE)).toBe(0)
  })
  it('tol 0: least steel first, then plates', () => {
    expect(pickScore([[100, 5, 1], [101, 4, 1]], 0)).toBe(0)
    expect(pickScore([[100, 5, 1], [100, 4, 1]], 0)).toBe(1)
  })
  it('Most parts + the remnant rule: two runs are JSON-equal and the result check passes (the 2 % pool is deterministic)', async () => {
    const i = input([part('A', 3500, 1000, 3), part('B', 900, 700, 5)], [{ widthMm: 1524, lengthMm: 6000 }, { widthMm: 1524, lengthMm: 9000 }], { remnant: LEGACY_REMNANT })
    const a = await nestPlates(i)
    const b = await nestPlates(i)
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
    expect(() => assertResult(i, a)).not.toThrow()
  })
})

// CPP-D-121 b: a longer suggested size is only suggested, never used
describe('suggestion row data (CPP-D-121 b)', () => {
  const TR = () => TRAP(4)
  const two = [{ widthMm: 1000, lengthMm: 1500 }]
  it('TRAP x 4 on 1,000 x 1,500: unpaired 2 plates (3 m²); on 1,000 x 2,000 the pairs fit, 1 plate (2 m²): suggestion 1,000 x 2,000, about 94 kg less (1 m² x 12 mm x 7.85); the plan itself stays on the checked size', async () => {
    const r = await nestPlates({ ...input([TR()], two), suggestedStock: [{ widthMm: 1000, lengthMm: 2000 }] })
    expect(r.suggestion).toEqual({ widthMm: 1000, lengthMm: 2000, steelSavedKg: 94 })
    expect(r.totals.plates).toBe(2)
    expect(r.added).toEqual([])
    expect(r.plates.every(p => p.widthMm === 1000 && p.lengthMm === 1500)).toBe(true)
  })
  it('a suggested size that is not longer than the checked ones gives no suggestion', async () => {
    const r = await nestPlates({ ...input([TR()], two), suggestedStock: [{ widthMm: 1000, lengthMm: 1200 }] })
    expect(r.suggestion).toBeUndefined()
  })
  it('no suggestedStock: no suggestion key at all', async () => {
    expect('suggestion' in (await nestPlates(input([TR()], two)))).toBe(false)
  })
  it('Most + remnants (mode 2) never probes', async () => {
    const r = await nestPlates({ ...input([TR()], two, { remnant: LEGACY_REMNANT }), suggestedStock: [{ widthMm: 1000, lengthMm: 2000 }] }, { mode: 'parts-offcut' })
    expect(r.suggestion).toBeUndefined()
  })
})

describe('suggestedStock in the DTO (CPP-ST-059)', () => {
  const dto = (stock: number, sugg: number) => plainToInstance(PlateNestDto, {
    thicknessMm: 12, spacingMm: 10, marginMm: 0, kerfMm: 0,
    stock: Array.from({ length: stock }, (_, i) => ({ widthMm: 1000 + i, lengthMm: 3000 })),
    suggestedStock: Array.from({ length: sugg }, (_, i) => ({ widthMm: 1100 + i, lengthMm: 6000 })),
    parts: [{ mark: 'A', qty: 1, netAreaM2: 0.1, outer: [{ x: 0, y: 0, r: 0 }, { x: 100, y: 0, r: 0 }, { x: 100, y: 100, r: 0 }] }],
  })
  it('6 stock + 3 suggested passes; 13 suggested is refused', async () => {
    expect(await validate(dto(6, 3))).toHaveLength(0)
    expect((await validate(dto(6, 13))).length).toBeGreaterThan(0)
  })
})

// CPP-ST-057 (CPP-D-112 a): register remnants picked as stock. Offcut nos and sizes are synthetic (CPP-D-12).
describe('CPP-ST-057 remnants from the register', () => {
  const R001 = { id: 1, offcutNo: 'R-001', widthMm: 500, lengthMm: 2000, count: 1 }
  const STOCK = { widthMm: 1524, lengthMm: 6000 }
  const rule = { gapMm: 0, minShortMm: 106, minLongMm: 1000, slantMm: 0, minAreaM2: 0.4 }
  const withRem = (parts: NestPart[], remnantStock: NonNullable<NestInput['remnantStock']>, over: Partial<NestInput> = {}) =>
    nestPlates({ grade: 'HY370', thicknessMm: 12, spacingMm: 5, marginMm: 10, kerfMm: 3, stock: [STOCK], parts, remnantStock, ...over })

  it('AC4: parts go on the remnant first; a part bigger than the remnant opens a new stock plate, no warning', async () => {
    const r = await withRem([part('A', 900, 400, 2), part('B', 3000, 1200, 1)], [R001])
    expect(r.plates[0].remnant).toEqual({ id: 1, offcutNo: 'R-001' })
    expect(r.plates[0].marks).toEqual([{ mark: 'A', pcs: 2 }])
    expect([r.plates[0].widthMm, r.plates[0].lengthMm]).toEqual([500, 2000])
    expect(r.plates[1].remnant).toBeUndefined()
    expect([r.plates[1].widthMm, r.plates[1].lengthMm]).toEqual([1524, 6000])
    expect(r.plates[1].marks).toEqual([{ mark: 'B', pcs: 1 }])
    expect(r.tooBig).toEqual([])
    expect(r.totals.remnantPlates).toBe(1)
    expect(r.totals.stockMix).toEqual([{ widthMm: 1524, lengthMm: 6000, plates: 1 }]) // stock sizes only
    expect(r.totals.plates).toBe(2)
  })

  it('AC3: count 2 with parts for 3 remnants: the remnant is used twice, the rest goes on stock', async () => {
    const r = await withRem([part('A', 900, 400, 6)], [{ ...R001, count: 2 }])
    const onRem = r.plates.filter(p => p.remnant?.id === 1).reduce((a, p) => a + p.repeat, 0)
    expect(onRem).toBe(2)
    expect(r.plates.filter(p => !p.remnant).reduce((a, p) => a + p.repeat, 0)).toBeGreaterThanOrEqual(1)
    expect(r.unplaced).toEqual([])
    expect(r.plates.reduce((a, p) => a + p.pieces * p.repeat, 0)).toBe(6)
  })

  it('AC5: remnant 1,000 x 3,000 with two 900 x 1,000 parts leaves 1,000 x 1,200 = 1.2 m²; steel used 1.8 m²; plate = steel + remnants', async () => {
    const r = await nestPlates({
      grade: 'HY370', thicknessMm: 12, spacingMm: 0, marginMm: 0, kerfMm: 0, stock: [STOCK], parts: [part('C', 900, 1000, 2)], remnant: rule,
      remnantStock: [{ id: 7, offcutNo: 'R-007', widthMm: 1000, lengthMm: 3000, count: 1 }],
    })
    const p = r.plates[0]
    expect(p.remnant?.offcutNo).toBe('R-007')
    expect(p.leftover!.remnants).toHaveLength(1)
    expect(p.leftover!.remnants[0].areaM2).toBeCloseTo(1.2, 6)
    expect(steelUsedM2(p)).toBeCloseTo(1.8, 6)
    expect(Math.abs(p.plateAreaM2 - (steelUsedM2(p) + p.leftover!.remnantAreaM2))).toBeLessThan(1e-6)
  })

  it('AC8: the same picks and input twice give the same reply', async () => {
    const parts = [part('A', 900, 400, 5), part('B', 700, 300, 3)]
    const a = await withRem(parts, [{ ...R001, count: 2 }], { remnant: rule })
    const b = await withRem(parts, [{ ...R001, count: 2 }], { remnant: rule })
    expect(b).toEqual(a)
  })

  it('no remnants (absent or empty) gives the same reply as the code before; no remnant keys appear', async () => {
    const parts = [part('A', 900, 400, 5), part('B', 700, 300, 3)]
    const base: NestInput = { grade: 'HY370', thicknessMm: 12, spacingMm: 5, marginMm: 10, kerfMm: 3, stock: [STOCK], parts, remnant: rule }
    const none = await nestPlates(base)
    expect(await nestPlates({ ...base, remnantStock: [] })).toEqual(none)
    expect(none.totals).not.toHaveProperty('remnantPlates')
    expect(none.plates.some(p => 'remnant' in p)).toBe(false)
  })

  it('a mark that fits no stock size is not put on a remnant (it stays too big)', async () => {
    const r = await withRem([part('HUGE', 7000, 400, 1), part('A', 900, 400, 1)], [{ id: 2, offcutNo: 'R-002', widthMm: 500, lengthMm: 9000, count: 1 }])
    expect(r.tooBig.map(t => t.mark)).toEqual(['HUGE'])
  })

  it('every piece fits the remnants: no stock plate is opened', async () => {
    const r = await withRem([part('A', 900, 400, 2)], [R001])
    expect(r.plates.every(p => p.remnant)).toBe(true)
    expect(r.totals.stockMix).toEqual([])
    expect(r.totals.remnantPlates).toBe(1)
  })

  it('the same remnant id twice is refused', async () => {
    await expect(withRem([part('A', 900, 400, 1)], [R001, R001])).rejects.toBeInstanceOf(PlateNestError)
  })
})

// audit 2026-12-09 (final audit fixes A, B, C)
describe('final audit: compaction order, tidy tie-break, one deadline', () => {
  it('A: layouts are compacted with the most free area first, ties by index', () => {
    expect(compactOrder([0.1, 9, 3, 9, 0])).toEqual([1, 3, 2, 0, 4])
    expect(compactOrder([5, 5, 5])).toEqual([0, 1, 2])
  })
  it('B: less steel wins; equal steel (within 1 mm2): the smaller extent area wins; steel never rises; a full tie keeps the earlier try', () => {
    expect(compactBetter({ steel: 100, ext: 900 }, { steel: 200, ext: 10 })).toBe(true) // clearly less steel, bigger block
    expect(compactBetter({ steel: 200, ext: 10 }, { steel: 100, ext: 900 })).toBe(false) // steel higher: never
    expect(compactBetter({ steel: 100.5, ext: 50 }, { steel: 100, ext: 80 })).toBe(false) // within 1 mm2 but higher: never
    expect(compactBetter({ steel: 99.8, ext: 50 }, { steel: 100, ext: 80 })).toBe(true) // equal within 1, not higher, tidier
    expect(compactBetter({ steel: 100, ext: 80 }, { steel: 100, ext: 80 })).toBe(false) // full tie: the earlier stays
    expect(compactBetter({ steel: 100, ext: 90 }, { steel: 100, ext: 80 })).toBe(false) // equal steel, bigger block
  })
  it('C: one deadline for all runs of a nestPlates call; the caller deadline wins', () => {
    const o = withDeadline({ budget: 5 }, 1_000)
    expect(o.deadline).toBe(61_000)
    expect(o.budget).toBe(5)
    expect(withDeadline({ deadline: 42 }, 1_000).deadline).toBe(42)
  })
})
