import { ARC_TOL_MM } from '../bom-upload/nc-parser'
import { boxOf, round, V } from './nc-plate'

// CP-Plate-Test square-up (CPP-ST-035, CPP-D-43 a / CPP-D-46 a / CPP-D-62 a, 2026-12-02): the parse finds, per part, the
// angle where its bounding box (arcs included) is narrowest and how much narrower it gets. The client turns the part once
// by that angle when the narrowing is at least the page value (suggested 20 mm); that turned outline is the part's 0° and
// the nester still turns only by 0 / 90 / 180 / 270 (CPP-D-04).

/** A part turns only when its short side gets smaller than the NC1 box's by more than this (half the NC1 2-decimal step). */
export const TURN_TOL_MM = 0.01
const CHORD_ERR_MM = 0.01 // arcs are flattened with at most this gap between arc and chord, for the hull only
const TIE_MM = 1e-6

type P = { x: number; y: number }

/** The outline as points, arcs flattened (chord error <= CHORD_ERR_MM). Arc rule of plate-nester boxOf / nc-parser. */
export function flatten(outer: V[], chordErrMm: number = CHORD_ERR_MM): P[] {
  const pts = outer.length > 1 && outer[0].x === outer[outer.length - 1].x && outer[0].y === outer[outer.length - 1].y ? outer.slice(0, -1) : outer
  let shoelace = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    shoelace += a.x * b.y - b.x * a.y
  }
  const ccw = shoelace >= 0
  const out: P[] = []
  for (let i = 0; i < pts.length; i++) {
    const { x: x1, y: y1, r } = pts[i]
    const { x: x2, y: y2 } = pts[(i + 1) % pts.length]
    out.push({ x: x1, y: y1 })
    const dx = x2 - x1
    const dy = y2 - y1
    const chord = Math.hypot(dx, dy)
    if (r === 0 || chord === 0 || Math.abs(r) < chord / 2 - ARC_TOL_MM) continue
    const n = ccw ? { x: dy / chord, y: -dx / chord } : { x: -dy / chord, y: dx / chord } // outward normal
    const bx = r > 0 ? n.x : -n.x // bulge side
    const by = r > 0 ? n.y : -n.y
    const R = Math.abs(r)
    const h = Math.sqrt(Math.max(0, R * R - (chord / 2) ** 2))
    const cx = (x1 + x2) / 2 - bx * h
    const cy = (y1 + y2) / 2 - by * h
    const a1 = Math.atan2(y1 - cy, x1 - cx)
    const a2 = Math.atan2(y2 - cy, x2 - cx)
    const am = Math.atan2(by, bx) // the arc's middle point is centre + R * bulge direction
    let sweep = a2 - a1
    while (sweep <= -Math.PI) sweep += 2 * Math.PI
    while (sweep > Math.PI) sweep -= 2 * Math.PI
    const mid = a1 + sweep / 2
    if (Math.cos(mid - am) < 0) sweep -= Math.sign(sweep || 1) * 2 * Math.PI // the short way misses the bulge
    const step = 2 * Math.acos(Math.max(-1, 1 - chordErrMm / R))
    const k = Math.min(10_000, Math.max(1, Math.ceil(Math.abs(sweep) / step)))
    for (let j = 1; j < k; j++) out.push({ x: cx + R * Math.cos(a1 + (sweep * j) / k), y: cy + R * Math.sin(a1 + (sweep * j) / k) })
  }
  return out
}

/** Convex hull, counter-clockwise (monotone chain). */
export function hull(points: P[]): P[] {
  const p = [...points].sort((a, b) => a.x - b.x || a.y - b.y)
  if (p.length < 3) return p
  const cross = (o: P, a: P, b: P) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  const lower: P[] = []
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop()
    lower.push(q)
  }
  const upper: P[] = []
  for (let i = p.length - 1; i >= 0; i--) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p[i]) <= 0) upper.pop()
    upper.push(p[i])
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)]
}

const turn = (x: number, y: number, c: number, s: number) => ({ x: x * c - y * s, y: x * s + y * c })
export const turnLoop = (l: V[], c: number, s: number): V[] => l.map(q => { const t = turn(q.x, q.y, c, s); return { x: round(t.x, 4), y: round(t.y, 4), r: q.r } })
const shortSide = (outer: V[]) => { const b = boxOf(outer); return Math.min(b.sizeX, b.sizeY) }

/** CPP-ST-035 (revised for CPP-D-62): the narrowest-box turn of one outline. The client applies it (plateTurn.ts applySquare). */
export interface Square { deg: number; narrowingMm: number; boxMm: { widthMm: number; lengthMm: number } }

/**
 * The turn (degrees, counter-clockwise, in (-45, 45]) that gives the narrowest box, with how much narrower it gets
 * (narrowingMm = NC1 box short side - turned box short side, 0.01 mm) and the turned box (arcs included, width <= length,
 * 2 dp). null when nothing gets narrower by more than TURN_TOL_MM (rounding). Candidates: the direction of each convex
 * hull edge, brought into (-45, 45]. The page threshold (default 20 mm) is applied on the client, not here.
 */
export function squareAngle(outer: V[]): Square | null { return squareAngleLoops([outer]) }

/** squareAngle for several loops turned together (CPP-ST-048: a part and its 180 degree copy): hull over all points, box = union of the boxes. */
export function squareAngleLoops(loops: V[][]): Square | null {
  const h = hull(loops.flatMap(l => flatten(l)))
  if (h.length < 3) return null
  const cand = new Set<number>()
  for (let i = 0; i < h.length; i++) {
    const a = h[i]
    const b = h[(i + 1) % h.length]
    let deg = (-Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI // turning by this lays the edge along x
    deg = ((deg % 90) + 90) % 90 // [0, 90)
    if (deg > 45) deg -= 90 // (-45, 45]
    deg = round(deg, 6)
    if (Math.abs(deg) * (Math.PI / 180) >= 1e-9) cand.add(deg)
  }
  const boxOfAll = (ls: V[][]) => {
    const bs = ls.map(boxOf)
    if (bs.length === 1) return bs[0] // exactly today's number, no float round trip
    const x0 = Math.min(...bs.map(b => b.minX))
    const y0 = Math.min(...bs.map(b => b.minY))
    return { minX: x0, minY: y0, sizeX: Math.max(...bs.map(b => b.minX + b.sizeX)) - x0, sizeY: Math.max(...bs.map(b => b.minY + b.sizeY)) - y0 }
  }
  const shortAll = (ls: V[][]) => { const b = boxOfAll(ls); return Math.min(b.sizeX, b.sizeY) }
  const base = shortAll(loops)
  let best = { deg: 0, side: base, loops }
  for (const deg of [...cand].sort((x, y) => x - y)) {
    const t = (deg * Math.PI) / 180
    const turned = loops.map(l => turnLoop(l, Math.cos(t), Math.sin(t)))
    const side = shortAll(turned)
    const better = side < best.side - TIE_MM
      || (Math.abs(side - best.side) <= TIE_MM && best.deg !== 0 && (Math.abs(deg) < Math.abs(best.deg) || (Math.abs(deg) === Math.abs(best.deg) && deg > 0)))
    if (better) best = { deg, side, loops: turned }
  }
  if (best.deg === 0 || !(best.side < base - TURN_TOL_MM)) return null
  const b = boxOfAll(best.loops)
  const [widthMm, lengthMm] = [round(b.sizeX, 2), round(b.sizeY, 2)].sort((x, y) => x - y)
  return { deg: best.deg, narrowingMm: round(base - best.side, 2), boxMm: { widthMm, lengthMm } }
}
