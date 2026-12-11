import { Box, boxOf, round, V } from './nc-plate'
import { flatten, hull, squareAngleLoops, turnLoop } from './plate-turn'

// CPP-ST-048 pair nesting (CPP-D-91, CPP-D-93): a part with a wasteful box is joined with its own copy turned 180 degrees
// into one rectangle. This file builds the pair of ONE outline: the slide search, the narrowest-box turn and the exact
// clearance check on the real outline (arcs flattened). plate-nester decides which marks to pair and packs the result.

/** CPP-D-93, fixed in the system: a part is a candidate when its box wastes at least this share of the box area. */
export const PAIR_MIN_WASTE = 0.1
/** CPP-D-93, fixed: the pair's box (with gap) must be at least this share smaller than the two single boxes together. */
export const PAIR_MIN_GAIN = 0.05
export const PAIR_FLAT_MM = 0.1 // chord error of the flattening; the gap allowance below is twice this
export const PAIR_SLIDES = 48 // offsets per axis, from -48 to 48 of box size / 48 (the QA search)
const BISECT_MM = 0.05

type P = { x: number; y: number }
export type Meter = { work: number }

function inside(p: P, poly: P[]): boolean {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]
    const b = poly[j]
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c
  }
  return c
}

const cross = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
function pointSeg2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const l2 = dx * dx + dy * dy
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2))
  const ex = ax + t * dx - px
  const ey = ay + t * dy - py
  return ex * ex + ey * ey
}
/** Squared distance of two segments; 0 when they cross or touch. */
function segSeg2(a: P, b: P, c: P, d: P): number {
  const d1 = cross(a.x, a.y, b.x, b.y, c.x, c.y)
  const d2 = cross(a.x, a.y, b.x, b.y, d.x, d.y)
  const d3 = cross(c.x, c.y, d.x, d.y, a.x, a.y)
  const d4 = cross(c.x, c.y, d.x, d.y, b.x, b.y)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0
  return Math.min(pointSeg2(a.x, a.y, c.x, c.y, d.x, d.y), pointSeg2(b.x, b.y, c.x, c.y, d.x, d.y), pointSeg2(c.x, c.y, a.x, a.y, b.x, b.y), pointSeg2(d.x, d.y, a.x, a.y, b.x, b.y))
}

/**
 * Two closed polylines are at least d apart (a segment pair closer than d, a crossing, or one inside the other = false).
 * meter.work counts |P| x |Q| per call (the nester's own pairing meter).
 */
export function clear(Pp: P[], Qq: P[], d: number, meter?: Meter): boolean {
  if (meter) meter.work += Pp.length * Qq.length
  const d2 = d * d
  const n = Pp.length
  const m = Qq.length
  for (let i = 0; i < n; i++) {
    const a = Pp[i]
    const b = Pp[(i + 1) % n]
    const aMinX = Math.min(a.x, b.x)
    const aMaxX = Math.max(a.x, b.x)
    const aMinY = Math.min(a.y, b.y)
    const aMaxY = Math.max(a.y, b.y)
    for (let j = 0; j < m; j++) {
      const c = Qq[j]
      const e = Qq[(j + 1) % m]
      if (aMinX - Math.max(c.x, e.x) >= d || Math.min(c.x, e.x) - aMaxX >= d || aMinY - Math.max(c.y, e.y) >= d || Math.min(c.y, e.y) - aMaxY >= d) continue
      if (segSeg2(a, b, c, e) < d2) return false
    }
  }
  return !(inside(Pp[0], Qq) || inside(Qq[0], Pp)) // no crossing and no close segment: one is wholly inside the other or neither is
}

export interface PairResult { turnDeg: number; box: Box; tg: { x: number; y: number } }
const tick = () => new Promise<void>(res => setImmediate(res))

// CPP-ST-052: a direction counts as fitting a sheet only with this much to spare. It covers the 0.1 mm flattening of the outline against the exact box.
const FIT_SAFE_MM = 0.25
/**
 * The narrowest-box score of two point sets (CPP-D-43 a rule): the pair's (W + gap) x (H + gap) at the best of 0 and each hull edge direction.
 * CPP-ST-052: fit[i] = the least (W + gap) x (H + gap) over the directions whose box fits sheet i (usable L x W), with that direction.
 */
function score(pts: P[], gapMm: number, sheets: { L: number; W: number }[] = []): { sc: number; fit: ({ area: number; u: P } | null)[] } {
  const h = hull(pts)
  const dirs: P[] = [{ x: 1, y: 0 }]
  for (let i = 0; i < h.length; i++) {
    const a = h[i]
    const b = h[(i + 1) % h.length]
    const l = Math.hypot(b.x - a.x, b.y - a.y)
    if (l > 1e-9) dirs.push({ x: (b.x - a.x) / l, y: (b.y - a.y) / l })
  }
  let best = { side: Infinity, area: Infinity, W: 0, H: 0 }
  const fit: ({ area: number; u: P } | null)[] = sheets.map(() => null)
  for (const u of dirs) {
    let x0 = Infinity
    let x1 = -Infinity
    let y0 = Infinity
    let y1 = -Infinity
    for (const p of h) {
      const s = p.x * u.x + p.y * u.y
      const t = -p.x * u.y + p.y * u.x
      if (s < x0) x0 = s
      if (s > x1) x1 = s
      if (t < y0) y0 = t
      if (t > y1) y1 = t
    }
    const W = x1 - x0
    const H = y1 - y0
    const side = Math.min(W, H)
    if (side < best.side - 1e-6 || (Math.abs(side - best.side) <= 1e-6 && W * H < best.area)) best = { side, area: W * H, W, H }
    const lo = Math.min(W, H) + FIT_SAFE_MM
    const hi = Math.max(W, H) + FIT_SAFE_MM
    const ar = (W + gapMm) * (H + gapMm)
    sheets.forEach((s, i) => { if (lo <= Math.min(s.L, s.W) && hi <= Math.max(s.L, s.W) && (!fit[i] || ar < fit[i]!.area - 1e-6)) fit[i] = { area: ar, u } })
  }
  return { sc: (best.W + gapMm) * (best.H + gapMm), fit }
}

/**
 * The pair of one outline (as sent): its copy turned 180 degrees about the box centre, slid to the least (W + gap) x (H + gap)
 * along 388 fixed directions, then the pair is turned once to its narrowest box (squareAngleLoops). tg = the second box's
 * lower-left corner minus the first's, in grid units, in the turned frame. out = the work cap ran out (no pair, stop pairing).
 * CPP-ST-052: sheets = the usable L x W of each stock size (mm). pairs = the pair above, then for each sheet the least-area pair whose
 * box fits it (no duplicates, stock order); pairs is [] when out.
 */
export async function pairOf(outer: V[], gapMm: number, grid: number, meter: Meter, cap: number, sheets: { L: number; W: number }[] = []): Promise<{ pair: PairResult | null; pairs: PairResult[]; out: boolean }> {
  const flat = flatten(outer, PAIR_FLAT_MM)
  const b0 = boxOf(outer)
  const c0 = { x: b0.minX + b0.sizeX / 2, y: b0.minY + b0.sizeY / 2 }
  const Q = flat.map(p => ({ x: 2 * c0.x - p.x, y: 2 * c0.y - p.y }))
  const Gt = gapMm + 0.22 // 2 x 0.1 chord error + 0.02 for the snap to the grid
  const shifted = (t: P) => Q.map(p => ({ x: p.x + t.x, y: p.y + t.y }))
  let best: { score: number; t: P } | null = null
  const bestFit: ({ area: number; t: P; u: P } | null)[] = sheets.map(() => null)
  for (const axis of [0, 1]) {
    // CPP-ST-052: besides the 97 fixed offsets, the offsets that make the pair exactly as long as a stock side (the staggered pair of a long tapered web)
    const size = axis === 0 ? b0.sizeX : b0.sizeY
    const offs: number[] = []
    for (let i = -PAIR_SLIDES; i <= PAIR_SLIDES; i++) offs.push((size * i) / PAIR_SLIDES)
    for (const sh of sheets) for (const D of [sh.L, sh.W]) {
      const o = Math.floor((D - 2 * FIT_SAFE_MM - size) * grid) / grid
      if (o > 0 && o < size) offs.push(o, -o)
    }
    for (const off of offs) {
      for (const sgn of [1, -1]) {
        const at = (s: number): P => (axis === 0 ? { x: off, y: sgn * s } : { x: sgn * s, y: off })
        if (meter.work > cap) return { pair: null, pairs: [], out: true }
        let s = 0
        if (!clear(flat, shifted(at(0)), Gt, meter)) {
          let lo = 0
          let hi = (axis === 0 ? b0.sizeY : b0.sizeX) + Gt + 1 // box-clear, so feasible
          while (hi - lo > BISECT_MM) {
            if (meter.work > cap) return { pair: null, pairs: [], out: true }
            const mid = (lo + hi) / 2
            if (clear(flat, shifted(at(mid)), Gt, meter)) hi = mid
            else lo = mid
          }
          s = hi
        }
        const t = at(s)
        const r = score([...flat, ...shifted(t)], gapMm, sheets)
        if (!best || r.sc < best.score - 1e-6) best = { score: r.sc, t }
        r.fit.forEach((f, si) => { if (f && (!bestFit[si] || f.area < bestFit[si]!.area - 1e-6)) bestFit[si] = { area: f.area, t, u: f.u } })
        await tick()
      }
    }
  }
  // the pair of one slide t; deg = a given turn (a per-sheet variant), else the narrowest-box turn as before
  const finish = (t: P, deg?: number): PairResult | null => {
    const Bt = outer.map(q => ({ x: 2 * c0.x - q.x + t.x, y: 2 * c0.y - q.y + t.y, r: q.r })) // a turn keeps r
    const theta = deg ?? squareAngleLoops([outer, Bt])?.deg ?? 0
    const rad = (theta * Math.PI) / 180
    const cs = Math.cos(rad)
    const sn = Math.sin(rad)
    const O = theta ? turnLoop(outer, cs, sn) : outer
    const b = boxOf(O)
    const cb = { x: b.minX + b.sizeX / 2, y: b.minY + b.sizeY / 2 }
    const R = (p: P): P => ({ x: p.x * cs - p.y * sn, y: p.x * sn + p.y * cs })
    const rt = R(t)
    const rc = R(c0)
    const T = { x: rt.x + 2 * (rc.x - cb.x), y: rt.y + 2 * (rc.y - cb.y) }
    const tg = { x: Math.round(T.x * grid), y: Math.round(T.y * grid) }
    const Pth = flatten(O, PAIR_FLAT_MM)
    const Bth = Pth.map(p => ({ x: 2 * cb.x - p.x + tg.x / grid, y: 2 * cb.y - p.y + tg.y / grid }))
    if (!clear(Pth, Bth, gapMm + 0.2, meter)) return null
    return { turnDeg: round(theta, 6), box: b, tg }
  }
  const first = finish(best!.t)
  const pairs: PairResult[] = first ? [first] : []
  const seen = new Set<string>(first ? [`${first.turnDeg}|${first.tg.x}|${first.tg.y}`] : [])
  for (const f of bestFit) {
    if (!f) continue
    let deg = (-Math.atan2(f.u.y, f.u.x) * 180) / Math.PI
    deg = ((deg % 90) + 90) % 90
    if (deg > 45) deg -= 90
    deg = round(deg, 6)
    const p = finish(f.t, deg)
    if (!p) continue
    const k = `${p.turnDeg}|${p.tg.x}|${p.tg.y}`
    if (seen.has(k)) continue
    seen.add(k)
    pairs.push(p)
  }
  return { pair: first, pairs, out: false }
}
