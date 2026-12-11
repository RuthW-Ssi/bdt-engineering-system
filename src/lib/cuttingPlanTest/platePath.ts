import type { PlateV } from '../../api/cutting-plan-plate-test'
import { loopPath, slotLoop, turnPoint } from './plateView'
import type { Box, Geometry, Rotation } from './plateView'
import type { CutLine, P } from './plateRemnant'

// CP-Plate-Test planned torch path (CPP-D-28 a, 2026-12-02). OUR planned order, not the machine's NC program. Pure.
// Order (the one any machine-time sum must use): the head starts at the plate origin (0, 0); next part = the one whose box
// is nearest the head (tie: placement order); in a part, holes and inner contours first, each time the nearest one, then
// the outline; each contour is pierced at its vertex (or circle point) nearest the head and ends back at its pierce point.
// After the parts, the scrap-of-cut lines, nearest end first. Rapid = straight torch-off move between pierce points.

const ARC_TOL_MM = 0.015 // same as plateView / backend nc-parser
export interface PathPiece { x: number; y: number; w: number; h: number; rotation: Rotation; box: Box; geometry: Geometry | null }
export interface PathStep { kind: 'hole' | 'inner' | 'outer' | 'remnant-cut'; pierce: P; d: string; lengthMm: number }
export interface PlannedPath { steps: PathStep[]; rapids: { a: P; b: P }[]; cutMm: number; rapidMm: number; pierces: number }

const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y)
const f = (v: number) => String(Math.round(v * 1000) / 1000 || 0)

/** Length of a closed NC loop, arcs included (an arc segment when r != 0 and |r| >= chord/2 - tolerance). */
export function loopLength(pts: PlateV[]): number {
  let s = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    const chord = dist(a, b)
    if (chord < 1e-9) continue
    const R = Math.abs(a.r)
    s += a.r !== 0 && R >= chord / 2 - ARC_TOL_MM ? 2 * R * Math.asin(Math.min(1, chord / (2 * R))) : chord
  }
  return s
}

/** A circle drawn from point p on it: two half arcs through the opposite point. */
function circleFrom(c: P, r: number, p: P): string {
  const q = { x: 2 * c.x - p.x, y: 2 * c.y - p.y }
  return `M${f(p.x)},${f(p.y)} A${f(r)} ${f(r)} 0 1 0 ${f(q.x)},${f(q.y)} A${f(r)} ${f(r)} 0 1 0 ${f(p.x)},${f(p.y)} Z`
}

type Contour = { kind: 'hole' | 'inner' | 'outer'; loop?: PlateV[]; hole?: { c: P; r: number } }
function contours(p: PathPiece): Contour[] {
  const turn = (q: PlateV): PlateV => { const t = turnPoint(q, p.box, p.rotation); return { x: t.x + p.x, y: t.y + p.y, r: q.r } }
  if (!p.geometry || p.geometry.outer.length < 2) {
    return [{ kind: 'outer', loop: [{ x: p.x, y: p.y, r: 0 }, { x: p.x + p.w, y: p.y, r: 0 }, { x: p.x + p.w, y: p.y + p.h, r: 0 }, { x: p.x, y: p.y + p.h, r: 0 }] }]
  }
  const g = p.geometry
  const dedupe = (l: PlateV[]) => (l.length > 1 && l[0].x === l[l.length - 1].x && l[0].y === l[l.length - 1].y ? l.slice(0, -1) : l)
  return [
    // a slot (CPP-ST-038) is cut as one hole step along its loop: pi·d + 2·L, pierced at its nearest point
    ...g.holes.map((h): Contour => {
      if (h.slot) return { kind: 'hole', loop: slotLoop(h).map(turn) }
      const t = turnPoint(h, p.box, p.rotation)
      return { kind: 'hole', hole: { c: { x: t.x + p.x, y: t.y + p.y }, r: h.d / 2 } }
    }),
    ...g.inner.filter(l => l.length >= 2).map(l => ({ kind: 'inner' as const, loop: dedupe(l).map(turn) })),
    { kind: 'outer', loop: dedupe(g.outer).map(turn) },
  ]
}

/** Nearest pierce point of a contour to the head, and its distance. */
function pierceOf(k: Contour, head: P): { at: P; i: number; d: number } {
  if (k.hole) {
    const { c, r } = k.hole
    const d = dist(head, c)
    const at = d < 1e-9 ? { x: c.x + r, y: c.y } : { x: c.x + ((head.x - c.x) / d) * r, y: c.y + ((head.y - c.y) / d) * r }
    return { at, i: 0, d: Math.abs(d - r) }
  }
  let best = { at: { x: k.loop![0].x, y: k.loop![0].y }, i: 0, d: Infinity }
  k.loop!.forEach((q, i) => { const d = dist(head, q); if (d < best.d - 1e-9) best = { at: { x: q.x, y: q.y }, i, d } })
  return best
}

const boxDist = (p: P, x0: number, y0: number, x1: number, y1: number) => Math.hypot(Math.max(x0 - p.x, 0, p.x - x1), Math.max(y0 - p.y, 0, p.y - y1))

export function plannedPath(pieces: PathPiece[], cuts: CutLine[]): PlannedPath {
  const steps: PathStep[] = []
  const rapids: { a: P; b: P }[] = []
  let head: P = { x: 0, y: 0 }
  const move = (to: P) => { if (dist(head, to) > 1e-9) rapids.push({ a: head, b: to }); head = to }
  const cutContour = (k: Contour) => {
    const p = pierceOf(k, head)
    move(p.at)
    if (k.hole) {
      steps.push({ kind: 'hole', pierce: p.at, d: circleFrom(k.hole.c, k.hole.r, p.at), lengthMm: 2 * Math.PI * k.hole.r })
    } else {
      const loop = [...k.loop!.slice(p.i), ...k.loop!.slice(0, p.i)]
      steps.push({ kind: k.kind, pierce: p.at, d: loopPath(loop), lengthMm: loopLength(loop) })
    }
  }
  const left = pieces.map((_, i) => i)
  while (left.length) {
    let bi = 0
    let bd = Infinity
    left.forEach((pi, j) => { const p = pieces[pi]; const d = boxDist(head, p.x, p.y, p.x + p.w, p.y + p.h); if (d < bd - 1e-9) { bd = d; bi = j } })
    const piece = pieces[left.splice(bi, 1)[0]]
    const ks = contours(piece)
    const innerKs = ks.filter(k => k.kind !== 'outer')
    while (innerKs.length) {
      let ki = 0
      let kd = Infinity
      innerKs.forEach((k, j) => { const d = pierceOf(k, head).d; if (d < kd - 1e-9) { kd = d; ki = j } })
      cutContour(innerKs.splice(ki, 1)[0])
    }
    cutContour(ks.find(k => k.kind === 'outer')!)
  }
  const todo = [...cuts]
  while (todo.length) {
    let ci = 0
    let cd = Infinity
    let flip = false
    todo.forEach((c, j) => {
      const da = dist(head, c.a)
      const db = dist(head, c.b)
      if (Math.min(da, db) < cd - 1e-9) { cd = Math.min(da, db); ci = j; flip = db < da }
    })
    const c = todo.splice(ci, 1)[0]
    const [a, b] = flip ? [c.b, c.a] : [c.a, c.b]
    move(a)
    steps.push({ kind: 'remnant-cut', pierce: a, d: `M${f(a.x)},${f(a.y)} L${f(b.x)},${f(b.y)}`, lengthMm: dist(a, b) })
    head = b
  }
  return {
    steps, rapids,
    cutMm: steps.reduce((s, x) => s + x.lengthMm, 0),
    rapidMm: rapids.reduce((s, r) => s + dist(r.a, r.b), 0),
    pierces: steps.length,
  }
}
