import type { Box, NestPlate, PlateNestResult } from './plate-nester'

type PlateGeom = Pick<NestPlate, 'widthMm' | 'lengthMm' | 'plateAreaM2' | 'netAreaM2' | 'placements'>

// CP-Plate-Test remnants and scrap-of-cut lines (CPP-ST-012 + ST-014, REQ-009; 2026-12-02). Pure maths, no React.
// CPP-ST-033: moved to the backend so the nester scores off-cut with the SAME rule the page shows (one source of truth).
// The browser (src/lib/cuttingPlanTest/plateRemnant.ts) keeps only the types, the legacy defaults and remnantText.
//
// Rules in force:
// - CPP-D-77 a (was D-08 b): one strip, then empty rectangles anywhere on the plate (with no strip, the first must touch the nest extent). % used is not changed.
// - CPP-D-10 b: Remnant gap, Min short side, Min long side are inputs; legacy defaults 18 / 106 / 1,000 mm.
// - CPP-D-26 a: the cut lines only cut remnants off the plate; throw-away scrap is not cut into small pieces.
// - CPP-D-27 a: a remnant is a rectangle or a trapezoid; the slanted edge may take any angle that follows the last parts.
// - Clearance from every part box to a remnant edge (= the cut line) = Remnant gap + kerf (same spirit as CPP-D-19 b).
// - Remnants reach the plate edge (the edge margin band goes with them).
// - CPP-D-32 b: of the ways to cut a plate, the one with the biggest single remnant piece wins (not the most total area);
//   further remnants are kept only where they do not reduce that piece.
// - CPP-D-33 a: two remnants are a kerf apart (they are cut apart for real); no shared edge with zero gap.
//
// Frame: as ST-004 (origin lower-left, x along the length L, y along the width W, mm). Checks are on part boxes, so a real
// outline is at least as far from a remnant as shown. The true-shape story must move this to polygons.

/** Size of the turned box: sizeX by sizeY for 0 and 180, swapped for 90 and 270 (same as the browser's plateView footprint). */
function footprint(box: Box, rotation: number, turned?: Box): { w: number; h: number } {
  if (turned) return { w: turned.sizeX, h: turned.sizeY } // any angle (shape pass): the box of the turned outline
  return rotation % 180 === 0 ? { w: box.sizeX, h: box.sizeY } : { w: box.sizeY, h: box.sizeX }
}

// CPP-ST-058 (CPP-D-108): minAreaM2 = the smallest area a piece may have to count as a remnant; absent here = no area rule (the nester
// and the DTO treat an absent value as MIN_REMNANT_AREA_M2).
export interface RemnantRule { gapMm: number; minShortMm: number; minLongMm: number; slantMm: number; minAreaM2?: number }
export const MIN_REMNANT_AREA_M2 = 0.4
export const LEGACY_REMNANT: RemnantRule = { gapMm: 18, minShortMm: 106, minLongMm: 1000, slantMm: 10, minAreaM2: MIN_REMNANT_AREA_M2 }
/** Steel plate weight per m² for each mm of thickness (7,850 kg/m³), the NC1 unit weight rule. */
export const KG_PER_M2_PER_MM = 7.85

export type P = { x: number; y: number }
export interface Remnant {
  no: number // R1, R2 … on this plate: the strip first, then inside rectangles biggest first
  kind: 'strip' | 'inside'
  shape: 'rectangle' | 'trapezoid'
  pts: P[] // counter-clockwise, plate frame
  widthMm: number; lengthMm: number // bounding size, width <= length
  sidesMm: [number, number] | null // trapezoid only: its two parallel sides, short first
  acrossMm: number | null // trapezoid only: distance between the parallel sides
  areaM2: number; weightKg: number
}
export interface CutLine { a: P; b: P; remnant: number }
export interface PlateLeftover {
  remnants: Remnant[]
  cuts: CutLine[] // scrap-of-cut lines: remnant edges that are not the plate edge, each cut once
  remnantAreaM2: number; remnantKg: number // for ONE plate
  scrapAreaM2: number; scrapKg: number // plate - parts (net) - remnants, ONE plate
  kgPerM2: number
  cutMm: number // total length of the cut lines, ONE plate (CPP-ST-033)
}

/** CPP-ST-033: deterministic work units, added to the nester's counter when given. */
export type Meter = { work: number }
export type R = { x0: number; y0: number; x1: number; y1: number }
const EPS = 1e-6
// a slant smaller than the rule's slantMm (difference of the two parallel sides) is cut straight at the far point instead
// (never closer to a part). CPP-D-31 b: an input in Run settings; default 10 mm.
export const SLANT_MIN_MM = 10
const MAX_REMNANTS = 20 // per plate; a guard, not a factory value
const r4 = (v: number) => Math.round(v * 1e4) / 1e4

/** Twice the signed area > 0 for counter-clockwise. */
function area2(pts: P[]): number {
  let a = 0
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]
    const q = pts[(i + 1) % pts.length]
    a += p.x * q.y - q.x * p.y
  }
  return a
}

/** The part boxes on one plate (turned footprints), from the placements and the result's part boxes. */
export function partFeet(plate: Pick<NestPlate, 'placements'>, result: Pick<PlateNestResult, 'parts'>): R[] {
  const parts = new Map(result.parts.map(p => [p.mark, p]))
  return plate.placements.map(q => {
    // CPP-ST-048: a paired piece uses its own box (the part's pair.box, from its real outline), never the pair's rectangle
    const b = q.paired ? parts.get(q.mark)?.pair?.box : parts.get(q.mark)?.box
    if (!b) throw new Error(`no box for ${q.mark}`)
    const { w, h } = footprint(b, q.rotation, q.box)
    return { x0: q.x, y0: q.y, x1: q.x + w, y1: q.y + h }
  })
}

// --- the strip outside the nest extent --------------------------------------------------------------------------------

type Side = 'right' | 'top' | 'left' | 'bottom'
const SIDES: Side[] = ['right', 'top', 'left', 'bottom'] // tie order
/**
 * Per side, a (u, v) frame where the remnant lies at high u and the cut runs across the whole v range: u = depth towards
 * that plate edge, v = along it. U = plate size along u, V = along v.
 */
function frame(side: Side, L: number, W: number) {
  switch (side) {
    case 'right': return { U: L, V: W, uv: (p: P) => ({ u: p.x, v: p.y }), xy: (u: number, v: number): P => ({ x: u, y: v }) }
    case 'left': return { U: L, V: W, uv: (p: P) => ({ u: L - p.x, v: p.y }), xy: (u: number, v: number): P => ({ x: L - u, y: v }) }
    case 'top': return { U: W, V: L, uv: (p: P) => ({ u: p.y, v: p.x }), xy: (u: number, v: number): P => ({ x: v, y: u }) }
    case 'bottom': return { U: W, V: L, uv: (p: P) => ({ u: W - p.y, v: p.x }), xy: (u: number, v: number): P => ({ x: v, y: W - u }) }
  }
}

type T = { t: number; u: number } // t = v / V in [0, 1]
/** Upper hull of points in (t, u): the smallest concave chain above them all. */
function upperHull(points: T[]): T[] {
  const best = new Map<number, number>()
  for (const p of points) best.set(p.t, Math.max(best.get(p.t) ?? -Infinity, p.u))
  const pts = [...best.entries()].map(([t, u]) => ({ t, u })).sort((a, b) => a.t - b.t)
  const h: T[] = []
  for (const p of pts) {
    while (h.length >= 2) {
      const o = h[h.length - 2]
      const a = h[h.length - 1]
      if ((a.t - o.t) * (p.u - o.u) - (a.u - o.u) * (p.t - o.t) >= 0) h.pop()
      else break
    }
    h.push(p)
  }
  return h
}

/**
 * The cut line u = ua + (ub - ua) t that leaves every point on its low side, keeps ua and ub in [0, cap], and gives the
 * biggest piece beyond it (the least ua + ub). Two variables, so the best line is one of: flat at the highest point, a
 * hull edge, or a line through a hull vertex and a capped end. Tie: the flatter line, then the smaller ua. null = none fits.
 */
export function bestCut(points: T[], cap: number, slantMm: number = SLANT_MIN_MM): { ua: number; ub: number } | null {
  if (!points.length || cap < -EPS) return null
  const h = upperHull(points)
  const top = Math.max(...h.map(p => p.u))
  const cands: { ua: number; ub: number }[] = [{ ua: top, ub: top }]
  for (let i = 0; i + 1 < h.length; i++) {
    const a = h[i]
    const b = h[i + 1]
    const k = (b.u - a.u) / (b.t - a.t)
    cands.push({ ua: a.u - k * a.t, ub: a.u - k * a.t + k })
  }
  for (const p of h) {
    if (p.t > EPS) { const k = (p.u - cap) / p.t; cands.push({ ua: cap, ub: cap + k }) }
    if (p.t < 1 - EPS) { const k = (cap - p.u) / (1 - p.t); cands.push({ ua: cap - k, ub: cap }) }
  }
  let best: { ua: number; ub: number } | null = null
  for (const c of cands) {
    if (!Number.isFinite(c.ua) || !Number.isFinite(c.ub)) continue
    if (c.ua < -EPS || c.ub < -EPS || c.ua > cap + EPS || c.ub > cap + EPS) continue
    if (h.some(p => c.ua + (c.ub - c.ua) * p.t < p.u - 1e-6)) continue
    const s = c.ua + c.ub
    if (!best) { best = c; continue }
    const bs = best.ua + best.ub
    if (s < bs - 1e-9 || (Math.abs(s - bs) <= 1e-9 && (Math.abs(c.ub - c.ua) < Math.abs(best.ub - best.ua) - 1e-9 || (Math.abs(Math.abs(c.ub - c.ua) - Math.abs(best.ub - best.ua)) <= 1e-9 && c.ua < best.ua)))) best = c
  }
  if (!best) return null
  if (Math.abs(best.ub - best.ua) < slantMm) {
    const m = Math.max(best.ua, best.ub)
    return m <= cap + EPS ? { ua: m, ub: m } : null
  }
  return best
}

/** Smallest depth a strip of length V needs to be a remnant; null = V itself is too short. */
function minDepth(V: number, rule: RemnantRule): number | null {
  if (V < rule.minShortMm - EPS) return null
  return V >= rule.minLongMm - EPS ? rule.minShortMm : rule.minLongMm
}

/** The strip candidates of one side: the best slanted cut (CPP-D-27) and the straight cut, when they fit. */
function stripsOf(side: Side, L: number, W: number, ex: R[], rule: RemnantRule, meter?: Meter) {
  const f = frame(side, L, W)
  const d = minDepth(f.V, rule)
  if (d == null) return []
  const pts: T[] = []
  if (meter) meter.work += ex.length
  for (const r of ex) for (const p of [{ x: r.x0, y: r.y0 }, { x: r.x1, y: r.y0 }, { x: r.x1, y: r.y1 }, { x: r.x0, y: r.y1 }]) {
    const { u, v } = f.uv(p)
    pts.push({ t: Math.min(1, Math.max(0, v / f.V)), u })
  }
  const cap = f.U - d
  const top = Math.max(...pts.map(p => p.u))
  const cuts = [bestCut(pts, cap, rule.slantMm), top <= cap + EPS ? { ua: top, ub: top } : null]
  const seen = new Set<string>()
  const minArea = (rule.minAreaM2 ?? 0) * 1e6
  return cuts.filter((c): c is { ua: number; ub: number } => !!c && !seen.has(`${c.ua},${c.ub}`) && !!seen.add(`${c.ua},${c.ub}`)).filter(c => (f.V * (2 * f.U - c.ua - c.ub)) / 2 >= minArea - 1).map(cut => {
    const poly = [f.xy(cut.ua, 0), f.xy(f.U, 0), f.xy(f.U, f.V), f.xy(cut.ub, f.V)]
    const pts2 = area2(poly) < 0 ? [...poly].reverse() : poly
    const a = f.U - cut.ua
    const b = f.U - cut.ub
    return {
      pts: pts2, area: (f.V * (a + b)) / 2, trap: cut.ua !== cut.ub, sides: [Math.min(a, b), Math.max(a, b)] as [number, number], across: f.V,
      bbox: { x0: Math.min(...pts2.map(p => p.x)), y0: Math.min(...pts2.map(p => p.y)), x1: Math.max(...pts2.map(p => p.x)), y1: Math.max(...pts2.map(p => p.y)) },
    }
  })
}
type Strip = ReturnType<typeof stripsOf>[number]

// --- empty rectangles inside the nest extent (maximal free rectangles, as the ST-004 packer keeps them) ---------------

const overlaps = (a: R, b: R) => a.x0 < b.x1 - EPS && b.x0 < a.x1 - EPS && a.y0 < b.y1 - EPS && b.y0 < a.y1 - EPS
const inside = (a: R, b: R) => a.x0 >= b.x0 - EPS && a.y0 >= b.y0 - EPS && a.x1 <= b.x1 + EPS && a.y1 <= b.y1 + EPS
function cutOut(free: R[], o: R, meter?: Meter): R[] {
  if (meter) meter.work += free.length
  const keep: R[] = []
  const add: R[] = []
  for (const f of free) {
    if (!overlaps(f, o)) { keep.push(f); continue }
    if (o.x0 > f.x0 + EPS) add.push({ ...f, x1: o.x0 })
    if (o.x1 < f.x1 - EPS) add.push({ ...f, x0: o.x1 })
    if (o.y0 > f.y0 + EPS) add.push({ ...f, y1: o.y0 })
    if (o.y1 < f.y1 - EPS) add.push({ ...f, y0: o.y1 })
  }
  const out = [...keep]
  add.forEach((a, i) => {
    if (keep.some(b => inside(a, b))) return
    if (add.some((b, j) => j !== i && inside(a, b) && (!inside(b, a) || j < i))) return
    out.push(a)
  })
  return out
}

// --- one plate ---------------------------------------------------------------------------------------------------------

const onEdge = (a: P, b: P, L: number, W: number) =>
  (Math.abs(a.x) < EPS && Math.abs(b.x) < EPS) || (Math.abs(a.x - L) < EPS && Math.abs(b.x - L) < EPS) ||
  (Math.abs(a.y) < EPS && Math.abs(b.y) < EPS) || (Math.abs(a.y - W) < EPS && Math.abs(b.y - W) < EPS)
/** s lies on the cut line l (collinear and within it). */
function within(s: { a: P; b: P }, l: { a: P; b: P }): boolean {
  const dx = l.b.x - l.a.x
  const dy = l.b.y - l.a.y
  const len = Math.hypot(dx, dy)
  if (len < EPS) return false
  for (const p of [s.a, s.b]) {
    const off = Math.abs((p.x - l.a.x) * dy - (p.y - l.a.y) * dx) / len
    const along = ((p.x - l.a.x) * dx + (p.y - l.a.y) * dy) / len
    if (off > 0.01 || along < -0.01 || along > len + 0.01) return false
  }
  return true
}

/** Scrap-of-cut lines: the remnant edges that are not the plate edge, each cut once. */
export function cutLinesOf(remnants: Pick<Remnant, 'pts' | 'no'>[], L: number, W: number, meter?: Meter): CutLine[] {
  const cuts: CutLine[] = []
  for (const r of remnants) {
    if (meter) meter.work += r.pts.length
    for (let i = 0; i < r.pts.length; i++) {
      const s = { a: r.pts[i], b: r.pts[(i + 1) % r.pts.length] }
      if (Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) < EPS || onEdge(s.a, s.b, L, W)) continue
      if (cuts.some(l => within(s, l))) continue // shared with a remnant before: cut once
      cuts.push({ ...s, remnant: r.no })
    }
  }
  return cuts
}

/**
 * Remnants, scrap-of-cut lines and scrap of one nested plate. Deterministic: same plate + rule, same answer.
 * 1. The strip: per plate side, the piece beyond one straight cut (square to the edge, or slanted to follow the last parts)
 *    that keeps the clearance from every part and whose rectangular core (short parallel side × the cut length) meets the
 *    minimum sizes. Per side two candidates: the biggest slanted piece and the straight one.
 * 2. Inside: the empty rectangles left (clear of every part by the clearance, not over the strip's box), anywhere on the
 *    plate (CPP-D-77 a; with no strip the first one must overlap the nest extent), that meet the minimum sizes; the biggest first, again until none is left.
 * 3. Of all plans (each strip candidate, or none, + the inside rectangles), the one with the biggest single remnant piece.
 */
export function plateLeftover(plate: PlateGeom, result: Pick<PlateNestResult, 'parts' | 'kerfMm' | 'thicknessMm'>, rule: RemnantRule, meter?: Meter): PlateLeftover {
  const L = plate.lengthMm
  const W = plate.widthMm
  const kgPerM2 = result.thicknessMm * KG_PER_M2_PER_MM
  const feet = partFeet(plate, result)
  const c = rule.gapMm + result.kerfMm
  const clip = (r: R): R => ({ x0: Math.max(0, r.x0), y0: Math.max(0, r.y0), x1: Math.min(L, r.x1), y1: Math.min(W, r.y1) })
  const ex = feet.map(f => clip({ x0: f.x0 - c, y0: f.y0 - c, x1: f.x1 + c, y1: f.y1 + c }))
  const fits = (w: number, h: number) => Math.min(w, h) >= rule.minShortMm - EPS && Math.max(w, h) >= rule.minLongMm - EPS
  const remnants: Remnant[] = []
  const make = (kind: Remnant['kind'], pts: P[], trap: boolean, sides: [number, number] | null, across: number | null): Remnant => {
    const xs = pts.map(p => p.x)
    const ys = pts.map(p => p.y)
    const bw = Math.max(...xs) - Math.min(...xs)
    const bh = Math.max(...ys) - Math.min(...ys)
    const areaM2 = Math.abs(area2(pts)) / 2 / 1e6
    return {
      no: remnants.length + 1, kind, shape: trap ? 'trapezoid' : 'rectangle', pts: pts.map(p => ({ x: r4(p.x), y: r4(p.y) })),
      widthMm: r4(Math.min(bw, bh)), lengthMm: r4(Math.max(bw, bh)),
      sidesMm: trap && sides ? [r4(sides[0]), r4(sides[1])] : null, acrossMm: trap && across != null ? r4(across) : null,
      areaM2, weightKg: areaM2 * kgPerM2,
    }
  }

  if (feet.length) {
    const nest: R = { x0: Math.min(...feet.map(f => f.x0)), y0: Math.min(...feet.map(f => f.y0)), x1: Math.max(...feet.map(f => f.x1)), y1: Math.max(...feet.map(f => f.y1)) }
    const k = result.kerfMm
    const grow = (r: R): R => ({ x0: r.x0 - k, y0: r.y0 - k, x1: r.x1 + k, y1: r.y1 + k }) // CPP-D-33 a: a kerf between remnants
    // CPP-D-77 a: a second and later remnant may lie outside the nest extent; only the first piece of a plan with no strip must touch it
    const useful = (r: R) => fits(r.x1 - r.x0, r.y1 - r.y0) && (r.x1 - r.x0) * (r.y1 - r.y0) >= (rule.minAreaM2 ?? 0) * 1e6 - 1
    // the inside rectangles left once a strip (or none) is taken, biggest first
    const insideOf = (strip: Strip | null): R[] => {
      let free: R[] = [{ x0: 0, y0: 0, x1: L, y1: W }]
      if (strip) free = cutOut(free, grow(strip.bbox), meter)
      for (const o of ex) free = cutOut(free, o, meter).filter(useful) // a rectangle that cannot be a remnant never grows one
      free = free.filter(useful)
      const out: R[] = []
      while (free.length && out.length < MAX_REMNANTS - 1) {
        const pool = strip || out.length ? free : free.filter(r => overlaps(r, nest))
        if (!pool.length) break
        const best = [...pool].sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0) || a.y0 - b.y0 || a.x0 - b.x0)[0]
        out.push(best)
        free = cutOut(free, grow(best), meter).filter(useful)
      }
      return out
    }
    const rArea = (r: R) => (r.x1 - r.x0) * (r.y1 - r.y0)
    // plans: each strip candidate (slanted or straight, any side) + the inside rectangles it leaves, and inside only.
    // CPP-D-32 b: kept = the plan with the biggest single remnant piece; tie: the more total area, then the bigger strip,
    // then side order (right, top, left, bottom), slanted before straight. Inside rectangles are taken after the strip's
    // box (plus a kerf), so they never reduce the strip; the strip never reduces a biggest inside rectangle.
    const strips = SIDES.flatMap(s => stripsOf(s, L, W, ex, rule, meter))
    let plan: { strip: Strip | null; rects: R[]; big: number; total: number } | null = null
    for (const strip of [...strips, null]) {
      const rects = insideOf(strip)
      const total = (strip?.area ?? 0) + rects.reduce((a, r) => a + rArea(r), 0)
      const big = Math.max(strip?.area ?? 0, ...rects.map(rArea))
      if (!plan || big > plan.big + 1e-3 || (Math.abs(big - plan.big) <= 1e-3 && (total > plan.total + 1e-3 || (Math.abs(total - plan.total) <= 1e-3 && (strip?.area ?? 0) > (plan.strip?.area ?? 0) + 1e-3)))) plan = { strip, rects, big, total }
    }
    if (plan!.strip) remnants.push(make('strip', plan!.strip.pts, plan!.strip.trap, plan!.strip.sides, plan!.strip.across))
    for (const b of plan!.rects) remnants.push(make('inside', [{ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y0 }, { x: b.x1, y: b.y1 }, { x: b.x0, y: b.y1 }], false, null, null))
  }

  const cuts = cutLinesOf(remnants, L, W, meter)
  const remnantAreaM2 = remnants.reduce((a, r) => a + r.areaM2, 0)
  const scrapAreaM2 = Math.max(0, plate.plateAreaM2 - plate.netAreaM2 - remnantAreaM2)
  const cutMm = cuts.reduce((a, c) => a + Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y), 0)
  return { remnants, cuts, remnantAreaM2, remnantKg: remnantAreaM2 * kgPerM2, scrapAreaM2, scrapKg: scrapAreaM2 * kgPerM2, kgPerM2, cutMm }
}
