import { Box, boxOf, circleOf, V } from './nc-plate'
import { clear, PAIR_FLAT_MM, type Meter } from './plate-pair'
import { pieceShape } from './plate-shape'

// CP-Plate-Test notch blocks (R&D 2026-12-10, Tao: "ทำให้เหมือน smart production"). Smart Production sets two parts that each have a
// half-round notch on one side face to face, notch towards notch, so the two half holes make one round hole, and puts a disc
// part in that hole. This file finds the notches and builds such blocks on the real outlines (arcs flattened); plate-nester
// turns the blocks into kinds its box search packs, like the 180 degree pairs of plate-pair.ts.

type P = { x: number; y: number }

/** the two notch radii may differ by this much (mm) */
export const NOTCH_R_TOL_MM = 1
const MIN_DEPTH_MM = 20 // a dip shallower than this is no notch
const FIT_RES_MM = 1.5 // a point belongs to the arc when it is this close to the fitted circle
const MIN_SPAN = 1.6 // the arc must cover at least this many radii along the side (a half circle covers 2)
const CENTRE_TOL = 0.15 // the circle centre lies on the side line within this share of r (+ 2 mm): a half-round notch
const BISECT_MM = 0.05

/** A notch with the piece turned by `rot` (quarter turn about its box) so the notch opens onto the TOP side of the turned box. */
export interface Notch { rot: number; r: number; cx: number; cy: number; w: number; h: number; poly: P[] }
/** One block piece: which part, its quarter turn and its box lower-left offset inside the block (grid units). */
export interface BlockPiece { part: number; rot: number; dx: number; dy: number; sx: number; sy: number }
export interface Block { pieces: BlockPiece[]; w: number; h: number } // w, h: grid footprint of the union of the piece boxes

/** Diameter of a disc part (its outline is one circle), else null. */
export function discOf(outer: V[]): number | null {
  const c = circleOf(outer)
  return c ? c.d : null
}

/** upper envelope of a closed polyline at x: the highest crossing of the vertical line, or null */
function topAt(poly: P[], x: number): number | null {
  let best: number | null = null
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j]
    const b = poly[i]
    if ((a.x > x) === (b.x > x)) continue
    const y = a.y + ((x - a.x) * (b.y - a.y)) / (b.x - a.x)
    if (best === null || y > best) best = y
  }
  return best
}

/** algebraic (Kasa) circle fit */
function fitCircle(pts: P[]): { cx: number; cy: number; r: number } | null {
  const n = pts.length
  if (n < 5) return null
  let mx = 0
  let my = 0
  for (const p of pts) { mx += p.x; my += p.y }
  mx /= n
  my /= n
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0
  for (const p of pts) {
    const u = p.x - mx
    const v = p.y - my
    suu += u * u; svv += v * v; suv += u * v
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u
  }
  const det = suu * svv - suv * suv
  if (Math.abs(det) < 1e-9) return null
  const b1 = (suuu + suvv) / 2
  const b2 = (svvv + svuu) / 2
  const uc = (b1 * svv - b2 * suv) / det
  const vc = (suu * b2 - suv * b1) / det
  return { cx: uc + mx, cy: vc + my, r: Math.sqrt(uc * uc + vc * vc + (suu + svv) / n) }
}

/** The notch on the top side of a turned outline (local frame, box lower-left at 0, 0), or null. */
function topNotch(poly: P[], w: number, h: number): { r: number; cx: number; cy: number } | null {
  const env: P[] = []
  for (let x = 0.5; x < w; x += 1) {
    const y = topAt(poly, x)
    if (y !== null) env.push({ x, y })
  }
  if (!env.length) return null
  let deep = env[0]
  for (const p of env) if (p.y < deep.y) deep = p
  if (h - deep.y < MIN_DEPTH_MM) return null
  // the pocket: the run of the envelope below the top line around the deepest point
  const i0 = env.indexOf(deep)
  let a = i0
  let b = i0
  while (a > 0 && env[a - 1].y < h - 0.5) a--
  while (b < env.length - 1 && env[b + 1].y < h - 0.5) b++
  let pts = env.slice(a, b + 1)
  let c: { cx: number; cy: number; r: number } | null = null
  for (let it = 0; it < 4; it++) {
    c = fitCircle(pts)
    if (!c) return null
    const cc = c
    const keep = env.slice(a, b + 1).filter(p => Math.abs(Math.hypot(p.x - cc.cx, p.y - cc.cy) - cc.r) <= FIT_RES_MM)
    if (keep.length < 5) return null
    pts = keep
  }
  if (!c) return null
  const span = pts[pts.length - 1].x - pts[0].x
  if (span < MIN_SPAN * c.r) return null
  if (Math.abs(c.cy - h) > CENTRE_TOL * c.r + 2) return null
  if (c.cx - c.r < -FIT_RES_MM - 0.5 * c.r || c.cx + c.r > w + FIT_RES_MM + 0.5 * c.r) return null
  return c
}

/** Every half-round notch of one part (at most one per side), each with the quarter turn that puts it on top. */
export function notchesOf(outer: V[]): Notch[] {
  const box = boxOf(outer)
  const out: Notch[] = []
  for (const rot of [0, 90, 180, 270]) {
    const s = pieceShape(outer, { box }, false, rot)
    const n = topNotch(s.poly, s.w, s.h)
    if (n) out.push({ rot, r: n.r, cx: n.cx, cy: n.cy, w: s.w, h: s.h, poly: s.poly })
  }
  return out
}

/**
 * A notch-to-notch block: piece A turned so its notch is on top, piece B turned the other way (notch at the bottom), the two circle
 * centres on one vertical line, B slid down until the real outlines are the gap apart. disc: the disc part and its diameter, put
 * in the middle of the hole when it is clear of both by the gap. Positions are snapped to the grid and checked again (gap + 0.2).
 * null = the notches do not face each other cleanly, or (with a disc) the disc does not fit.
 */
export function notchBlock(
  pa: number, A: Notch, pb: number, B: Notch, outerB: V[], gapMm: number, grid: number,
  disc: { part: number; outer: V[]; d: number } | null,
  meter?: Meter, // every clear() adds |A| x |B| to it (plate-nester's block meter)
): Block | null {
  const boxB = boxOf(outerB)
  const rotB = (B.rot + 180) % 360
  const sB = pieceShape(outerB, { box: boxB }, false, rotB)
  // in B's flipped frame its circle centre is at (w - cx, h - cy)
  const bcx = B.w - B.cx
  const bcy = B.h - B.cy
  const Gt = gapMm + 2 * PAIR_FLAT_MM + 0.02
  const tx = Math.round((A.cx - bcx) * grid) / grid
  const at = (ty: number) => sB.poly.map(p => ({ x: p.x + tx, y: p.y + ty }))
  let hi = A.h + Gt + 1 // boxes apart: clear
  let lo = A.h - Math.min(A.h, B.h) / 2
  if (clear(A.poly, at(lo), Gt, meter)) return null // they slide into each other: not a face-to-face fit
  while (hi - lo > BISECT_MM) {
    const mid = (lo + hi) / 2
    if (clear(A.poly, at(mid), Gt, meter)) hi = mid
    else lo = mid
  }
  const ty = Math.ceil(hi * grid) / grid
  const PB = at(ty)
  if (!clear(A.poly, PB, gapMm + 2 * PAIR_FLAT_MM, meter)) return null
  const pieces: { part: number; rot: number; x: number; y: number; sx: number; sy: number }[] = [
    { part: pa, rot: A.rot, x: 0, y: 0, sx: A.w, sy: A.h },
    { part: pb, rot: rotB, x: tx, y: ty, sx: sB.w, sy: sB.h },
  ]
  if (disc) {
    const ccx = A.cx
    const ccy = (A.cy + ty + bcy) / 2
    const rd = disc.d / 2
    const dbox: Box = boxOf(disc.outer)
    const sD = pieceShape(disc.outer, { box: dbox }, false, 0)
    const dx = Math.round((ccx - sD.w / 2) * grid) / grid
    const dy = Math.round((ccy - sD.h / 2) * grid) / grid
    if (rd <= 0) return null
    const PD = sD.poly.map(p => ({ x: p.x + dx, y: p.y + dy }))
    if (!clear(A.poly, PD, gapMm + 2 * PAIR_FLAT_MM, meter) || !clear(PB, PD, gapMm + 2 * PAIR_FLAT_MM, meter)) return null
    pieces.push({ part: disc.part, rot: 0, x: dx, y: dy, sx: sD.w, sy: sD.h })
  }
  const minX = Math.min(...pieces.map(p => p.x))
  const minY = Math.min(...pieces.map(p => p.y))
  const out: BlockPiece[] = pieces.map(p => ({ part: p.part, rot: p.rot, dx: Math.round((p.x - minX) * grid), dy: Math.round((p.y - minY) * grid), sx: p.sx, sy: p.sy }))
  const w = Math.max(...out.map(p => Math.ceil(p.dx + p.sx * grid - 1e-6)))
  const h = Math.max(...out.map(p => Math.ceil(p.dy + p.sy * grid - 1e-6)))
  return { pieces: out, w, h }
}

/** Notch radii match within NOTCH_R_TOL_MM */
export const sameNotch = (a: Notch, b: Notch) => Math.abs(a.r - b.r) <= NOTCH_R_TOL_MM
