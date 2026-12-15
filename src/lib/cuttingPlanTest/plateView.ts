import type { PlateHole, PlateNestPlate, PlateNestResult, PlatePart, PlateV } from '../../api/cutting-plan-plate-test'
import { turnGeometry } from './plateTurn'

// CP-Plate-Test 2D plate view (CPP-ST-005, 2026-12-01): pure maths for one nested plate, drawn as SVG paths. No React.
// Frame (ST-004): plate origin lower-left, x along the plate length, y along its width, mm, y up. A placement turns the
// NC1 outline counter-clockwise by rotation, then moves it so its turned box's lower-left corner sits at (x, y).
// Paths here are in a part's local frame (turned box lower-left at 0,0); the view adds translate(x y).

export type Rotation = 0 | 90 | 180 | 270
export interface Box { minX: number; minY: number; sizeX: number; sizeY: number }
export type Geometry = PlatePart['geometry']
type P = { x: number; y: number }

// same as backend bom-upload/nc-parser ARC_TOL_MM: a segment is an arc when |r| >= chord/2 - this
const ARC_TOL_MM = 0.015

const f = (v: number) => String(Math.round(v * 1000) / 1000 || 0) // 3 decimals, no "-0"

/**
 * CPP-ST-048: the box, outline and path-cache tag of one placement. Unpaired: the part's box and outline as sent. Paired: the
 * pair's own box and the outline turned by pair.turnDeg (the server's Oθ); the usual quarter rotation then applies on top.
 * Throws when a paired placement has no pair on its part (callers catch).
 */
export function placedShape(q: PlateNestPlate['placements'][number], part: PlateNestResult['parts'][number], g: Geometry): { box: Box; geometry: Geometry; tag: string; rotation: Rotation } {
  let s: { box: Box; geometry: Geometry; tag: string }
  if (!q.paired) s = { box: part.box, geometry: g, tag: '' }
  else {
    if (!part.pair) throw new Error(`paired piece of ${q.mark} but no pair on its part`)
    s = { box: part.pair.box, geometry: turnGeometry(g, part.pair.turnDeg), tag: '~p' }
  }
  // a free angle (shape pass): the outline turned by it, drawn at rotation 0 in the box the server sent
  if (q.rotation % 90 !== 0) {
    if (!q.box) throw new Error(`${q.mark} turned ${q.rotation} degrees but has no box`)
    return { box: q.box, geometry: turnGeometry(s.geometry, q.rotation), tag: `${s.tag}~${q.rotation}`, rotation: 0 }
  }
  return { ...s, rotation: q.rotation as Rotation }
}

/** Size of the turned box: sizeX by sizeY for 0 and 180, swapped for 90 and 270. */
export function footprint(box: Box, rotation: Rotation): { w: number; h: number } {
  return rotation % 180 === 0 ? { w: box.sizeX, h: box.sizeY } : { w: box.sizeY, h: box.sizeX }
}

/** An NC1 point in the local frame: exact quarter-turn formulas (no cos), so a turn never mirrors. */
export function turnPoint(p: P, box: Box, rotation: Rotation): P {
  const maxX = box.minX + box.sizeX
  const maxY = box.minY + box.sizeY
  if (rotation === 90) return { x: maxY - p.y, y: p.x - box.minX }
  if (rotation === 180) return { x: maxX - p.x, y: maxY - p.y }
  if (rotation === 270) return { x: p.y - box.minY, y: maxX - p.x }
  return { x: p.x - box.minX, y: p.y - box.minY }
}

/** Twice the signed shoelace area: > 0 for a counter-clockwise loop (y up). */
export function signedArea(pts: P[]): number {
  let a = 0
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]
    const q = pts[(i + 1) % pts.length]
    a += p.x * q.y - q.x * p.y
  }
  return a
}

/**
 * One closed loop as SVG path commands. A segment pi -> pi+1 is an arc when ri != 0 and |ri| >= chord/2 - ARC_TOL_MM
 * (same test as nc-plate loopArea), else a line. NC arcs are at most a half circle, so large-arc = 0. The NC sign is
 * relative to the loop's inside (r > 0 bulges out), not to the travel direction, so in y-up coordinates
 * sweep = 1 when (r > 0) === ccw. NOT the DXF bulge rule, which is direction-based. A 2-point loop counts as ccw.
 */
export function loopPath(pts: PlateV[]): string {
  if (pts.length < 2) return ''
  const ccw = signedArea(pts) >= 0
  const out = [`M${f(pts[0].x)},${f(pts[0].y)}`]
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    const chord = Math.hypot(b.x - a.x, b.y - a.y)
    if (chord < 1e-9) continue // AK often repeats its first point
    if (a.r !== 0 && Math.abs(a.r) >= chord / 2 - ARC_TOL_MM) {
      const r = f(Math.abs(a.r))
      out.push(`A${r} ${r} 0 0 ${(a.r > 0) === ccw ? 1 : 0} ${f(b.x)},${f(b.y)}`)
    } else out.push(`L${f(b.x)},${f(b.y)}`)
  }
  return `${out.join(' ')} Z`
}

/** A round hole as two half arcs around its centre. */
export function holePath(h: { x: number; y: number; d: number }): string {
  const r = h.d / 2
  return `M${f(h.x - r)},${f(h.y)} A${f(r)} ${f(r)} 0 1 0 ${f(h.x + r)},${f(h.y)} A${f(r)} ${f(r)} 0 1 0 ${f(h.x - r)},${f(h.y)} Z`
}

/**
 * A slot (CPP-ST-038) as a closed NC loop of 4 points: P1 + r·n, P2 + r·n, P2 - r·n, P1 - r·n, where P1 = (x, y), P2 = P1 +
 * slot, u = slot / L, n = (-u.y, u.x), r = d / 2. The P2 and P1 ends are half arcs of radius r (r > 0: bulges out, NC
 * sign rule); the long sides are straight. Quarter turns then go point by point through turnPoint.
 */
export function slotLoop(h: PlateHole): PlateV[] {
  const { dx, dy } = h.slot!
  const L = Math.hypot(dx, dy)
  const r = h.d / 2
  const nx = (-dy / L) * r
  const ny = (dx / L) * r
  const p2 = { x: h.x + dx, y: h.y + dy }
  return [
    { x: h.x + nx, y: h.y + ny, r: 0 },
    { x: p2.x + nx, y: p2.y + ny, r },
    { x: p2.x - nx, y: p2.y - ny, r: 0 },
    { x: h.x - nx, y: h.y - ny, r },
  ]
}

/** Outer loop, inner contours and holes of one part as one path (draw with fill-rule evenodd), in the local frame. */
export function partPath(g: Geometry, box: Box, rotation: Rotation): string {
  const turn = (p: PlateV): PlateV => ({ ...turnPoint(p, box, rotation), r: p.r })
  return [
    loopPath(g.outer.map(turn)),
    ...g.inner.map(l => loopPath(l.map(turn))),
    ...g.holes.map(h => (h.slot ? loopPath(slotLoop(h).map(turn)) : holePath({ ...turnPoint(h, box, rotation), d: h.d }))),
  ].filter(Boolean).join(' ')
}

/** A rectangle w x h from the local origin (the dashed fallback for a part with no outline). */
export function rectPath(w: number, h: number): string {
  return `M0,0 L${f(w)},0 L${f(w)},${f(h)} L0,${f(h)} Z`
}

/**
 * Mark label rule (CPP-ST-042, CPP-D-55 a, replaces the 12-02 "every piece, 7 px at the least"): a label shows only when
 * it fits inside its piece at the current zoom, at minPx or more, so no two labels overlap. The text runs along the
 * footprint's longer side on screen (turned -90 degrees for a tall piece) and its font shrinks to fit, up to maxPx.
 * textEm = text width in em (width at a 1 px font); w, h = footprint in mm; pxPerMm = the drawing's screen scale at the
 * current zoom (0 = not laid out yet). null = no label.
 */
export function labelPlan(textEm: number, w: number, h: number, pxPerMm: number, maxPx = 14, minPx = 8): { fontPx: number; turn: boolean } | null {
  if (!(pxPerMm > 0) || !(textEm > 0)) return null
  const wPx = w * pxPerMm
  const hPx = h * pxPerMm
  const turn = hPx > wPx
  const along = (turn ? hPx : wPx) - 6
  const across = turn ? wPx : hPx
  const fit = Math.min(along / textEm, across / 1.2)
  return fit >= minPx ? { fontPx: Math.min(maxPx, fit), turn } : null
}

// CPP-ST-042: zoom and pan of the plate view as a viewBox change. full = the fit viewBox; boxW, boxH = the drawing box
// on screen in px (0 = not laid out: the viewBox keeps the full one's shape); z = zoom, 1 = fit; (cx, cy) = centre.
export interface VBox { x: number; y: number; w: number; h: number }
export interface Zoom { z: number; cx: number; cy: number }
export const ZOOM = { max: 50, step: 1.25 } as const // 100% (fit) to 5,000%, x1.25 a notch
export const clampZoom = (z: number) => (z < 1.001 ? 1 : Math.min(ZOOM.max, z))

/** The viewBox at zoom z: as wide as the box shows at fit scale x z, never past the full viewBox (centred when wider). */
export function zoomBox(full: VBox, boxW: number, boxH: number, v: Zoom): VBox {
  if (v.z <= 1) return full
  const s0 = screenScale(boxW, boxH, full.w, full.h)
  const w = s0 > 0 ? boxW / (s0 * v.z) : full.w / v.z
  const h = s0 > 0 ? boxH / (s0 * v.z) : full.h / v.z
  const axis = (c: number, size: number, lo: number, span: number) => (size >= span ? lo + (span - size) / 2 : Math.min(Math.max(c - size / 2, lo), lo + span - size))
  return { x: axis(v.cx, w, full.x, full.w), y: axis(v.cy, h, full.y, full.h), w, h }
}

const centreOf = (b: VBox, z: number): Zoom => ({ z, cx: b.x + b.w / 2, cy: b.y + b.h / 2 })

/** Zoom by factor around the screen point (px, py from the box's top-left): the drawing point under it stays put. */
export function zoomAround(full: VBox, boxW: number, boxH: number, v: Zoom, factor: number, px: number, py: number): Zoom {
  const z = clampZoom(v.z * factor)
  if (z === 1) return centreOf(full, 1)
  const b = zoomBox(full, boxW, boxH, v)
  const s = screenScale(boxW, boxH, b.w, b.h)
  const fx = s > 0 ? px : b.w / 2
  const fy = s > 0 ? py : b.h / 2
  // the drawing point under the cursor ("meet": the drawing is centred in the box)
  const p = s > 0 ? { x: b.x + (fx - (boxW - b.w * s) / 2) / s, y: b.y + (fy - (boxH - b.h * s) / 2) / s } : { x: b.x + fx, y: b.y + fy }
  const size = zoomBox(full, boxW, boxH, { z, cx: 0, cy: 0 })
  const rx = s > 0 ? fx / boxW : 0.5
  const ry = s > 0 ? fy / boxH : 0.5
  return centreOf(zoomBox(full, boxW, boxH, { z, cx: p.x - rx * size.w + size.w / 2, cy: p.y - ry * size.h + size.h / 2 }), z)
}

/** Pan by a drag of (dx, dy) screen px; never past the full viewBox. Nothing moves at fit. */
export function panBy(full: VBox, boxW: number, boxH: number, v: Zoom, dx: number, dy: number): Zoom {
  if (v.z <= 1) return v
  const b = zoomBox(full, boxW, boxH, v)
  const s = screenScale(boxW, boxH, b.w, b.h)
  if (!(s > 0)) return v
  return centreOf(zoomBox(full, boxW, boxH, { z: v.z, cx: b.x + b.w / 2 - dx / s, cy: b.y + b.h / 2 - dy / s }), v.z)
}

/** Screen scale of an SVG drawn with preserveAspectRatio "meet": the smaller of the two box / viewBox ratios. */
export function screenScale(boxW: number, boxH: number, viewW: number, viewH: number): number {
  return boxW > 0 && boxH > 0 && viewW > 0 && viewH > 0 ? Math.min(boxW / viewW, boxH / viewH) : 0
}
