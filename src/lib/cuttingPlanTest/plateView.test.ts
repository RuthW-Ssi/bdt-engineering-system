import { clampZoom, footprint, placedShape, holePath, labelPlan, loopPath, panBy, partPath, screenScale, signedArea, slotLoop, turnPoint, zoomAround, zoomBox } from './plateView'
import { loopLength } from './platePath'
import type { Box, Rotation } from './plateView'
import type { PlateV } from '../../api/cutting-plan-plate-test'

// CPP-ST-005: synthetic geometry only (CPP-D-12)
const v = (x: number, y: number, r = 0): PlateV => ({ x, y, r })
const ROTS: Rotation[] = [0, 90, 180, 270]

// an L-shaped part whose box is not at the origin: minX 10, minY 20, 100 x 60
const L = [v(10, 20), v(110, 20), v(110, 40), v(40, 40), v(40, 80), v(10, 80)]
const LBOX: Box = { minX: 10, minY: 20, sizeX: 100, sizeY: 60 }

// SVG arc commands read back: the point an arc passes half way, in y-up coordinates. sweep 1 = positive angle = counter-
// clockwise, so with large-arc 0 the centre is left of travel and the arc bulges to the right (and the other way round).
type Seg = { kind: 'L' | 'A'; from: { x: number; y: number }; to: { x: number; y: number }; r?: number; large?: number; sweep?: number }
function segments(d: string): Seg[] {
  const out: Seg[] = []
  let cur = { x: 0, y: 0 }
  const re = /([MLAZ])([^MLAZ]*)/g
  for (const [, cmd, args] of d.matchAll(re)) {
    const n = args.trim().split(/[ ,]+/).filter(Boolean).map(Number)
    if (cmd === 'M') cur = { x: n[0], y: n[1] }
    else if (cmd === 'L') { const to = { x: n[0], y: n[1] }; out.push({ kind: 'L', from: cur, to }); cur = to }
    else if (cmd === 'A') { const to = { x: n[5], y: n[6] }; out.push({ kind: 'A', from: cur, to, r: n[0], large: n[3], sweep: n[4] }); cur = to }
  }
  return out
}
function arcMid(s: Seg) {
  const dx = s.to.x - s.from.x
  const dy = s.to.y - s.from.y
  const c = Math.hypot(dx, dy)
  const R = Math.max(s.r!, c / 2)
  const sag = R - Math.sqrt(R * R - (c / 2) ** 2)
  const right = { x: dy / c, y: -dx / c }
  const k = s.sweep === 1 ? sag : -sag
  return { x: (s.from.x + s.to.x) / 2 + right.x * k, y: (s.from.y + s.to.y) / 2 + right.y * k }
}

describe('turns (ST-004 convention)', () => {
  const at = { x: 500, y: 300 }
  // the corner table of the architect design, maxX = 110, maxY = 80
  const expected: Record<Rotation, (p: { x: number; y: number }) => { x: number; y: number }> = {
    0: p => ({ x: at.x + p.x - 10, y: at.y + p.y - 20 }),
    90: p => ({ x: at.x + 80 - p.y, y: at.y + p.x - 10 }),
    180: p => ({ x: at.x + 110 - p.x, y: at.y + 80 - p.y }),
    270: p => ({ x: at.x + p.y - 20, y: at.y + 110 - p.x }),
  }
  for (const rot of ROTS) {
    it(`${rot}: box lower-left lands on (x, y), footprint, every corner by the table, no mirror`, () => {
      const placed = L.map(p => { const t = turnPoint(p, LBOX, rot); return { x: at.x + t.x, y: at.y + t.y } })
      expect(Math.min(...placed.map(p => p.x))).toBe(at.x)
      expect(Math.min(...placed.map(p => p.y))).toBe(at.y)
      const fp = footprint(LBOX, rot)
      expect(fp).toEqual(rot % 180 === 0 ? { w: 100, h: 60 } : { w: 60, h: 100 })
      expect(Math.max(...placed.map(p => p.x)) - at.x).toBe(fp.w)
      expect(Math.max(...placed.map(p => p.y)) - at.y).toBe(fp.h)
      L.forEach((p, i) => expect(placed[i]).toEqual(expected[rot](p)))
      expect(Math.sign(signedArea(placed))).toBe(Math.sign(signedArea(L)))
    })
  }
})

describe('arcs to SVG', () => {
  // 100 x 40 rectangle (0,0)-(100,40) with a half circle on its right side: segment (100,0) -> (100,40), r = 20
  const ccw = (r: number) => [v(0, 0), v(100, 0, r), v(100, 40), v(0, 40)]
  const arcOf = (d: string) => segments(d).find(s => s.kind === 'A')!
  const inside = (p: { x: number; y: number }) => p.x > 0 && p.x < 100 && p.y > 0 && p.y < 40

  it('ccw loop, r > 0: sweep 1, bulges out of the rectangle', () => {
    const d = loopPath(ccw(20))
    expect(d).toContain('A20 20 0 0 1 100,40')
    const m = arcMid(arcOf(d))
    expect(m.x).toBeCloseTo(120)
    expect(m.y).toBeCloseTo(20)
    expect(inside(m)).toBe(false)
  })
  it('the same loop clockwise: sweep 0, still bulges out', () => {
    const cw = [v(0, 0), v(0, 40), v(100, 40, 20), v(100, 0)]
    const d = loopPath(cw)
    expect(d).toContain('A20 20 0 0 0 100,0')
    expect(arcMid(arcOf(d)).x).toBeCloseTo(120)
  })
  it('ccw loop, r < 0: sweep 0, cuts into the rectangle', () => {
    const d = loopPath(ccw(-20))
    expect(d).toContain('A20 20 0 0 0 100,40')
    const m = arcMid(arcOf(d))
    expect(m.x).toBeCloseTo(80)
    expect(inside(m)).toBe(true)
  })
  it('large-arc is always 0', () => {
    for (const r of [20, -20, 50]) expect(arcOf(loopPath(ccw(r))).large).toBe(0)
  })
  it('tolerance: chord/2 = |r| + 0.01 is still an arc; + 0.05 is a line; r = 0 is a line', () => {
    expect(loopPath(ccw(19.99))).toContain('A19.99 19.99')
    expect(loopPath(ccw(19.95))).not.toContain('A')
    expect(loopPath(ccw(0))).not.toContain('A')
  })
  it('a repeated closing point adds no segment', () => {
    const open = loopPath(ccw(20))
    const closed = loopPath([...ccw(20), v(0, 0)])
    expect(segments(closed)).toHaveLength(segments(open).length)
    expect(segments(closed)).toHaveLength(4)
  })
  it('a turned arc keeps its side: the half-circle part at 90 still bulges outward', () => {
    const box: Box = { minX: 0, minY: 0, sizeX: 120, sizeY: 40 }
    for (const rot of ROTS) {
      const d = partPath({ outer: ccw(20), inner: [], holes: [] }, box, rot)
      const m = arcMid(arcOf(d))
      const want = turnPoint({ x: 120, y: 20 }, box, rot) // the outer tip of the round end
      expect(m.x).toBeCloseTo(want.x)
      expect(m.y).toBeCloseTo(want.y)
    }
  })
  it('a 2-point lens loop draws without NaN', () => {
    const d = loopPath([v(0, 0, 10), v(20, 0, 10)])
    expect(d).not.toContain('NaN')
    const arcs = segments(d)
    expect(arcs.map(a => a.kind)).toEqual(['A', 'A'])
    // each half bulges to its own outer side, so the lens closes
    expect(Math.sign(arcMid(arcs[0]).y)).toBe(-Math.sign(arcMid(arcs[1]).y))
  })
  it('fewer than 2 points: empty', () => {
    expect(loopPath([v(1, 1)])).toBe('')
  })
})

describe('holes and whole parts', () => {
  it('a hole is two A 9 9 half arcs around its turned centre', () => {
    const box: Box = { minX: 0, minY: 0, sizeX: 200, sizeY: 100 }
    const d = partPath({ outer: [v(0, 0), v(200, 0), v(200, 100), v(0, 100)], inner: [], holes: [{ x: 50, y: 30, d: 18 }] }, box, 90)
    const hole = d.slice(d.lastIndexOf('M'))
    // turned 90: centre (50, 30) -> (100 - 30, 50) = (70, 50)
    expect(hole).toBe('M61,50 A9 9 0 1 0 79,50 A9 9 0 1 0 61,50 Z')
    expect(holePath({ x: 0, y: 0, d: 18 }).match(/A9 9/g)).toHaveLength(2)
  })
  it('outer + 1 inner + 2 holes = 4 subpaths', () => {
    const box: Box = { minX: 0, minY: 0, sizeX: 200, sizeY: 100 }
    const d = partPath({
      outer: [v(0, 0), v(200, 0), v(200, 100), v(0, 100)],
      inner: [[v(80, 30), v(120, 30), v(120, 70), v(80, 70)]],
      holes: [{ x: 20, y: 20, d: 10 }, { x: 180, y: 80, d: 10 }],
    }, box, 0)
    expect(d.match(/M/g)).toHaveLength(4)
    expect(d).not.toContain('NaN')
  })
})

describe('slots (CPP-ST-038)', () => {
  it('slotLoop for v = (30, 0): 4 points, straight long sides, half arcs r = d/2 at the ends', () => {
    expect(slotLoop({ x: 40, y: 50, d: 20, slot: { dx: 30, dy: 0 } })).toEqual([v(40, 60), v(70, 60, 10), v(70, 40), v(40, 40, 10)])
  })
  it('slotLoop for v = (0, 30): the slot runs along y', () => {
    expect(slotLoop({ x: 40, y: 50, d: 20, slot: { dx: 0, dy: 30 } })).toEqual([v(30, 50), v(30, 80, 10), v(50, 80), v(50, 50, 10)])
  })
  it('loopLength of a slot = π·d + 2·L, also when slanted', () => {
    expect(loopLength(slotLoop({ x: 40, y: 50, d: 20, slot: { dx: 30, dy: 0 } }))).toBeCloseTo(Math.PI * 20 + 60, 6)
    expect(loopLength(slotLoop({ x: 40, y: 50, d: 26, slot: { dx: 25.981, dy: 15 } }))).toBeCloseTo(Math.PI * 26 + 2 * Math.hypot(25.981, 15), 4)
  })
  it('partPath draws the slot as a loop with two arcs, turned with the part, inside the box', () => {
    const box: Box = { minX: 0, minY: 0, sizeX: 200, sizeY: 100 }
    const d = partPath({ outer: [v(0, 0), v(200, 0), v(200, 100), v(0, 100)], inner: [], holes: [{ x: 40, y: 50, d: 20, slot: { dx: 30, dy: 0 } }] }, box, 90)
    const slot = d.slice(d.lastIndexOf('M'))
    expect(slot.match(/A10 10/g)).toHaveLength(2)
    // turned 90 in a 200 x 100 box: (x, y) -> (100 - y, x); every point inside the turned 100 x 200 footprint
    const nums = [...slot.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map(m => [Number(m[1]), Number(m[2])])
    for (const [x, y] of nums) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThanOrEqual(100); expect(y).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(200) }
    expect(slot.startsWith('M40,40')).toBe(true) // P1 + r·n = (40, 60) -> (100 - 60, 40)
  })
})

describe('labelPlan', () => {
  // 0.6 em per char: "A-1" = 1.8 em. 6,000 mm plate drawn 1,000 px wide: 1/6 px per mm.
  const s = 1 / 6
  it('a roomy piece gets the maximum font, not turned', () => {
    expect(labelPlan(1.8, 1200, 600, s)).toEqual({ fontPx: 14, turn: false }) // 200 x 100 px
  })
  it('the font shrinks to the piece width', () => {
    const p = labelPlan(1.8, 132, 132, s)! // 22 x 22 px: (22 - 6) / 1.8 = 8.9 px
    expect(p.fontPx).toBeCloseTo(16 / 1.8, 9)
    expect(p.turn).toBe(false)
  })
  it('the font shrinks to the piece height too', () => {
    expect(labelPlan(1.8, 1200, 60, s)!.fontPx).toBeCloseTo(10 / 1.2, 9) // 10 px high
  })
  it('a tall piece turns the text -90 degrees and runs it along the height', () => {
    const p = labelPlan(1.8, 60, 1200, s)! // 10 x 200 px
    expect(p.turn).toBe(true)
    expect(p.fontPx).toBeCloseTo(10 / 1.2, 9)
  })
  it('CPP-ST-042: does not fit at 8 px: no label (so labels never overlap); zoomed in, the same piece gets one', () => {
    expect(labelPlan(1.8, 30, 30, s)).toBeNull() // 5 x 5 px
    expect(labelPlan(1.8, 120, 40, s)).toBeNull() // 20 x 6.7 px: too low for 8 px
    expect(labelPlan(1.8, 30, 30, s * 4)).toBeNull() // 20 x 20 px at 400%: 7.8 px, still none
    expect(labelPlan(1.8, 30, 30, s * 10)).toEqual({ fontPx: 14, turn: false }) // 50 x 50 px at 1,000%
  })
  it('not laid out yet (scale 0) or no text: null', () => {
    expect(labelPlan(1.8, 1e6, 1e6, 0)).toBeNull()
    expect(labelPlan(0, 100, 100, s)).toBeNull()
  })
})

describe('screenScale (preserveAspectRatio meet)', () => {
  it('the tighter side wins', () => {
    expect(screenScale(1000, 480, 6240, 1764)).toBeCloseTo(1000 / 6240, 9)
    expect(screenScale(1000, 200, 6240, 1764)).toBeCloseTo(200 / 1764, 9)
  })
  it('no box yet: 0', () => { expect(screenScale(0, 0, 6240, 1764)).toBe(0) })
})

// CPP-ST-042: a 1,524 x 12,000 plate (pad 240), drawn in a 1,100 x 240 px box
describe('zoom and pan (viewBox)', () => {
  const full = { x: -240, y: -240, w: 12480, h: 2004 }
  const bw = 1100
  const bh = 240
  const s0 = screenScale(bw, bh, full.w, full.h) // 0.0881 px/mm
  it('fit (z 1) is the full viewBox; zoomed it fills the box at fit scale x z, and never goes past the full one', () => {
    expect(zoomBox(full, bw, bh, { z: 1, cx: 0, cy: 0 })).toBe(full)
    const b = zoomBox(full, bw, bh, { z: 10, cx: 6000, cy: 762 })
    expect(b.w).toBeCloseTo(bw / (s0 * 10), 6)
    expect(b.h).toBeCloseTo(bh / (s0 * 10), 6)
    expect(b.x + b.w / 2).toBeCloseTo(6000, 6)
    const edge = zoomBox(full, bw, bh, { z: 10, cx: -99999, cy: 99999 })
    expect(edge.x).toBe(-240)
    expect(edge.y + edge.h).toBeCloseTo(full.y + full.h, 6)
    // at 125% the box height (240 px / 0.110 px/mm = 2,179 mm) is still more than the full 2,004: centred on it
    const z2 = zoomBox(full, bw, bh, { z: 1.25, cx: 0, cy: 0 })
    expect(z2.y + z2.h / 2).toBeCloseTo(full.y + full.h / 2, 6)
  })
  it('the wheel keeps the point under the cursor in place; the buttons zoom round the centre', () => {
    const v = zoomAround(full, bw, bh, { z: 4, cx: 3000, cy: 762 }, 1.25, 200, 120)
    const before = zoomBox(full, bw, bh, { z: 4, cx: 3000, cy: 762 })
    const after = zoomBox(full, bw, bh, v)
    const at = (b: typeof full) => b.x + 200 * (b.w / bw)
    expect(v.z).toBe(5)
    expect(at(after)).toBeCloseTo(at(before), 6)
  })
  it('zoom stays between 100% and 5,000%; back to fit snaps to exactly 1', () => {
    expect(clampZoom(60)).toBe(50)
    let v = { z: 1, cx: 0, cy: 0 }
    for (let i = 0; i < 30; i++) v = zoomAround(full, bw, bh, v, 1.25, bw / 2, bh / 2)
    expect(v.z).toBe(50)
    for (let i = 0; i < 30; i++) v = zoomAround(full, bw, bh, v, 1 / 1.25, bw / 2, bh / 2)
    expect(v.z).toBe(1)
  })
  it('a drag pans by the screen distance, stops at the edge, and does nothing at fit', () => {
    const v = { z: 10, cx: 6000, cy: 762 }
    const moved = panBy(full, bw, bh, v, -100, 0)
    expect(moved.cx).toBeCloseTo(6000 + 100 / (s0 * 10), 6)
    const far = panBy(full, bw, bh, v, 1e7, 0)
    expect(zoomBox(full, bw, bh, far).x).toBe(-240)
    const fit = { z: 1, cx: 0, cy: 0 }
    expect(panBy(full, bw, bh, fit, 50, 50)).toBe(fit)
  })
})

describe('placedShape (CPP-ST-048)', () => {
  const g = { outer: [v(0, 0), v(100, 0), v(100, 50), v(0, 50)], inner: [], holes: [] }
  const part = { mark: 'P', qty: 2, netAreaM2: 0.004, box: { minX: 0, minY: 0, sizeX: 100, sizeY: 50 }, pair: { turnDeg: 90, box: { minX: -50, minY: 0, sizeX: 50, sizeY: 100 } } }
  it('unpaired: the part box, the geometry as sent, no tag', () => {
    const s = placedShape({ mark: 'P', x: 0, y: 0, rotation: 0 }, part, g)
    expect(s).toEqual({ box: part.box, geometry: g, tag: '', rotation: 0 }) // rotation: what to draw with (a free angle draws at 0)
    expect(s.geometry).toBe(g)
  })
  it('paired: the pair box, the outline turned by turnDeg, tag ~p', () => {
    const s = placedShape({ mark: 'P', x: 0, y: 0, rotation: 180, paired: true }, part, g)
    expect(s.box).toEqual(part.pair.box)
    expect(s.tag).toBe('~p')
    expect(s.geometry.outer.map(q => [q.x, q.y])).toEqual([[0, 0], [0, 100], [-50, 100], [-50, 0]])
  })
  it('paired with no pair on the part throws', () => {
    expect(() => placedShape({ mark: 'P', x: 0, y: 0, rotation: 0, paired: true }, { ...part, pair: undefined }, g)).toThrow()
  })
})
