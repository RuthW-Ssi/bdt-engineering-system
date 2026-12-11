import { V } from './nc-plate'
import { clear, pairOf } from './plate-pair'
import { flatten, squareAngle, squareAngleLoops } from './plate-turn'
import { HALF_CIRCLE, ncText, SET } from './__fixtures__/synthetic-plates'
import { readPlate } from './nc-plate'

// CPP-ST-048 pair builder. Made-up shapes only. Gap 10 mm (spacing 5 + kerf 5), grid 100 units per mm.
const poly = (a: number[][]): V[] => a.map(([x, y, r]) => ({ x, y, r: r ?? 0 }))
const TRAP = poly([[0, 0], [1000, 0], [600, 400], [0, 400]])
const ARC = poly([[0, 0], [400, 0, 400], [800, 400], [0, 400]]) // quarter arc, centre (400, 400), bulges out
const U = poly([[0, 0], [1000, 0], [1000, 400], [750, 400], [750, 300], [250, 300], [250, 400], [0, 400]])
const STRIP = poly([[0, 0], [100, 0], [1100, 500], [1000, 500]])
const pair = (o: V[]) => pairOf(o, 10, 100, { work: 0 }, 1e9)

// B's outline in the turned frame, as the nester places it (rotation 180 about its own box, box corner at tg from A's)
const placed = (o: V[], r: Awaited<ReturnType<typeof pair>>['pair']) => {
  const rad = (r!.turnDeg * Math.PI) / 180
  const A = flatten(o.map(p => ({ x: p.x * Math.cos(rad) - p.y * Math.sin(rad), y: p.x * Math.sin(rad) + p.y * Math.cos(rad), r: p.r })), 0.001)
  const b = r!.box
  const cb = { x: b.minX + b.sizeX / 2, y: b.minY + b.sizeY / 2 }
  const B = A.map(p => ({ x: 2 * cb.x - p.x + r!.tg.x / 100, y: 2 * cb.y - p.y + r!.tg.y / 100 }))
  return { A, B }
}

describe('clear (CPP-ST-048)', () => {
  const sq = (x: number, y: number, s: number) => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }]
  it('squares 10 mm apart: d 10 true, d 10.01 false', () => {
    expect(clear(sq(0, 0, 100), sq(110, 0, 100), 10)).toBe(true)
    expect(clear(sq(0, 0, 100), sq(110, 0, 100), 10.01)).toBe(false)
  })
  it('a crossing is false, and a small square inside a big one is false', () => {
    expect(clear(sq(0, 0, 100), sq(50, 50, 100), 1)).toBe(false)
    expect(clear(sq(0, 0, 100), sq(40, 40, 10), 1)).toBe(false)
    expect(clear(sq(40, 40, 10), sq(0, 0, 100), 1)).toBe(false)
  })
  it('counts work as |P| x |Q| per call', () => {
    const m = { work: 0 }
    clear(sq(0, 0, 10), sq(100, 0, 10), 5, m)
    expect(m.work).toBe(16)
  })
})

describe('pairOf (CPP-ST-048)', () => {
  it('1 TRAP: slanted side against slanted side, no turn, 1,614.45 to 1,614.50 mm long', async () => {
    const { pair: r, out } = await pair(TRAP)
    expect(out).toBe(false)
    expect(r!.turnDeg).toBe(0)
    expect(r!.box).toEqual({ minX: 0, minY: 0, sizeX: 1000, sizeY: 400 })
    expect(r!.tg.y).toBe(0)
    expect(r!.tg.x).toBeGreaterThanOrEqual(61445)
    expect(r!.tg.x).toBeLessThanOrEqual(61450)
  })
  it('2 ARC: the arc is kept, pair 1,504.3 to 1,504.7 mm long; real outlines at 0.001 mm are at least 9.998 apart', async () => {
    const { pair: r } = await pair(ARC)
    expect(r!.turnDeg).toBe(0)
    const len = r!.box.sizeX + Math.abs(r!.tg.x) / 100
    expect(len).toBeGreaterThanOrEqual(1504.3)
    expect(len).toBeLessThanOrEqual(1504.7)
    const { A, B } = placed(ARC, r)
    expect(clear(A, B, 9.998)).toBe(true)
  })
  it('3 U: the best pair is side by side (2,020 x 410 = the two singles); the nester then drops it under 5 %', async () => {
    const { pair: r } = await pair(U)
    expect(r!.turnDeg).toBe(0)
    expect(r!.tg.x / 100).toBeGreaterThanOrEqual(1010 - 1e-6)
    expect(Math.abs(r!.tg.y)).toBeLessThanOrEqual(1000) // side by side or shifted by at most 10 mm: no interlock
    const wP = 100000 + Math.abs(r!.tg.x)
    const hP = 40000 + Math.abs(r!.tg.y)
    expect(100 * (wP + 1000) * (hP + 1000)).toBeGreaterThan(95 * 2 * (100000 + 1000) * (40000 + 1000))
  })
  it('4 STRIP sent unsquared: turned once, -26.5651 degrees, and the two outlines keep their gap', async () => {
    const { pair: r } = await pair(STRIP)
    expect(r!.turnDeg).toBeCloseTo(-26.5651, 3)
    const { A, B } = placed(STRIP, r)
    expect(clear(A, B, 9.998)).toBe(true)
  })
  it('a work cap that is already used up returns out and no pair', async () => {
    const r = await pairOf(TRAP, 10, 100, { work: 10 }, 5)
    expect(r).toEqual({ pair: null, pairs: [], out: true })
    const r2 = await pairOf(TRAP, 10, 100, { work: 10 }, 5, [{ L: 3630, W: 1080 }])
    expect(r2.pairs).toEqual([])
  })
  it('is deterministic', async () => {
    expect(JSON.stringify(await pair(ARC))).toBe(JSON.stringify(await pair(ARC)))
  })
  it('CPP-ST-052: without sheets, pairs is just [pair]', async () => {
    for (const o of [TRAP, ARC, U, STRIP]) {
      const r = await pair(o)
      expect(r.pairs).toEqual([r.pair])
    }
  })
})

describe('pairOf with sheets (CPP-ST-052)', () => {
  // anonymous long taper with a step: the least-area pair is staggered and longer than the stock, a pair 3,629.5 long fits
  const TP = poly([[0, 0], [3300, 0], [3300, 100], [1500, 100], [0, 400]])
  const SHEETS = [{ L: 3630, W: 1080 }]
  const withSheets = (o: V[], sh = SHEETS) => pairOf(o, 10, 100, { work: 0 }, 1e9, sh)
  const fits = (r: { box: { sizeX: number; sizeY: number }; tg: { x: number; y: number } }, sh: { L: number; W: number }) => {
    const a = [r.box.sizeX + Math.abs(r.tg.x) / 100, r.box.sizeY + Math.abs(r.tg.y) / 100].sort((x, y) => x - y)
    return a[0] + 0.25 <= Math.min(sh.L, sh.W) && a[1] + 0.25 <= Math.max(sh.L, sh.W)
  }
  it('pairs[0] is the smallest-box pair; each other variant fits some sheet; no duplicates', async () => {
    const sheets = [{ L: 1500, W: 1000 }, ...SHEETS]
    for (const o of [TRAP, ARC, TP]) {
      const r = await withSheets(o, sheets)
      expect(r.pairs[0]).toEqual(r.pair)
      r.pairs.slice(1).forEach(p => expect(sheets.some(s => fits(p, s))).toBe(true))
      expect(new Set(r.pairs.map(p => `${p.turnDeg}|${p.tg.x}|${p.tg.y}`)).size).toBe(r.pairs.length)
      expect(r.pairs.every(p => Math.abs(p.turnDeg) <= 45 || [90, 180, 270].includes(Math.abs(p.turnDeg)))).toBe(true)
    }
  })
  it('the taper: the smallest-box pair is longer than the stock, another pair fits', async () => {
    const r = await withSheets(TP)
    const long = Math.max(r.pairs[0].box.sizeX + Math.abs(r.pairs[0].tg.x) / 100, r.pairs[0].box.sizeY + Math.abs(r.pairs[0].tg.y) / 100)
    expect(long).toBeGreaterThan(3630)
    expect(r.pairs.some(p => fits(p, SHEETS[0]))).toBe(true)
  })
  it('two calls give deep-equal results', async () => {
    expect(await withSheets(TP)).toEqual(await withSheets(TP))
  })
})

describe('squareAngleLoops (CPP-ST-048)', () => {
  it('one loop equals squareAngle for the synthetic set and the half circle', () => {
    for (const p of [...SET, HALF_CIRCLE]) {
      const r = readPlate(`${p.mark}.nc1`, ncText(p))
      if (!('part' in r)) throw new Error(p.mark)
      expect(squareAngleLoops([r.part.geometry.outer])).toEqual(squareAngle(r.part.geometry.outer))
    }
  })
})
