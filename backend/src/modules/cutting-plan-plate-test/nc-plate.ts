import { ARC_TOL_MM, parseNcDetail } from '../bom-upload/nc-parser'

// CP-Plate-Test (CPP-ST-001, 2026-11-30): read one Tekla NC1 plate file into a part for our own plate cutting plans.
// parseNcDetail (bom-upload) gives the header, area and cut length; this file adds what it does not give: the IK loops
// as vertices and holes drawn as IK circles. loopArea() below follows nc-parser's polygon() convention (same arc
// tolerance, ARC_TOL_MM) and a spec proves the two read the same numbers. The only nc-parser change from this story is
// that arc tolerance (2026-12-01: half circles in 2-decimal coordinates were read as straight lines).

/** NC contour point: a non-zero r makes the segment that starts here an arc of radius |r|; the sign gives the bulge side. */
export interface V { x: number; y: number; r: number }
/**
 * A hole: centre (x, y), diameter d. A BO slot (CPP-ST-038) adds slot = v = (dx, dy), the vector from the first end
 * centre (x, y) to the second end centre, in the part's NC1 frame (3 dp); its length L = |v|, its width d.
 */
export interface PlateHole { x: number; y: number; d: number; slot?: { dx: number; dy: number } }
export interface PlatePart {
  mark: string
  file: string
  grade: string | null
  profile: string | null
  thicknessMm: number
  lengthMm: number
  widthMm: number
  qty: number // NC header qty
  unitWeightKgM2: number
  areaM2: number // per piece, gross: holes not taken off (Tekla Part List)
  netAreaM2: number // per piece, net: outline less cut-outs AND holes (CPP-ST-004 AC6, % nesting like the legacy reports)
  weightKg: number // per piece
  cutLengthMm: number // per piece: outline + cut-outs + every hole
  holes: { diameterMm: number; count: number; slotMm?: number }[] // diameter ascending; slots (slotMm = L, 0.1 mm) after the round holes of the same d
  cutouts: number
  geometry: { outer: V[]; inner: V[][]; holes: PlateHole[] }
}
// nonPlate: a valid NC file that is not a plate (L, ROD, PIPE, COUPLING ...). Tao 2026-12-01: dropped silently, no warning.
export type ReadResult = { part: PlatePart } | { reason: string } | { nonPlate: true }

// Real NC1 lines are at most 81 characters. Longer lines are refused before any regex runs (nc-parser's number regex
// is slow on very long tokens).
const MAX_LINE = 200

export const REASON = {
  notNc: 'Not an NC1 file (.nc1 or .nc only)',
  noStEn: 'No ST/EN block - not a readable NC file',
  header: 'Unexpected NC1 header - grade and quantity cannot be read',
  noAk: 'No AK outline - the plate shape is missing',
  noSize: 'No plate size or thickness in the NC1 header',
  noUnitWeight: 'No unit weight in the NC1 header - weight cannot be worked out',
  unitWeight: (expectedKgM2: number, thicknessMm: number) =>
    `Unit weight does not match the thickness (expected about ${expectedKgM2} kg/m² for ${thicknessMm} mm) - check the NC1 header`,
  longLine: `A line is longer than ${MAX_LINE} characters - not a Tekla NC1 file`,
  outOfRange: 'Area, cut length or weight is out of range - check the NC1 coordinates',
  duplicate: 'Same mark as another file - first one kept',
} as const

// parseFloat stops at the first non-number character: '35.00s' -> 35 (face letters). Single-letter tokens ('v') are
// dropped in blocks().
const num = (v: string | undefined): number | null => {
  const n = parseFloat(v ?? '')
  return Number.isFinite(n) ? n : null
}
const BLOCK = /^[A-Z]{2}$/
// h[6] is already trimmed; 'PL' also covers 'PLT'. Case does not matter ('pl10', 'Plt12').
export const PLATE_PROFILE = /^PLT?/i
/** Marks match ignoring case and spaces (CPP-ST-002). The frontend has the same one-line rule in plate-qty.ts. */
export const markKey = (mark: string) => mark.replace(/\s+/g, '').toUpperCase()
/** Round to dp decimals. A value of 1e15 or more has no decimals left to round, and v * 10 ** dp could overflow to Infinity. */
export const round = (v: number, dp: number) => (Math.abs(v) >= 1e15 ? v : Math.round(v * 10 ** dp) / 10 ** dp)

// A plate's NC1 unit weight is kg/m² = thickness (mm) x 7.85 (steel, 7,850 kg/m³); every real sample plate matches exactly.
const STEEL_KG_M2_PER_MM = 7.85
const UNIT_WEIGHT_TOL = 0.02
// Per-mark totals (x qty) stay below this, so a sum over up to a million marks (a group, the whole run) stays finite.
const MAX_TOTAL = Number.MAX_VALUE / 1e6

export function blocks(lines: string[], name: string): string[][][] {
  const out: string[][][] = []
  let cur: string[][] | null = null
  for (const raw of lines) {
    const t = raw.trim()
    if (BLOCK.test(t)) {
      cur = t === name ? [] : null
      if (cur) out.push(cur)
      continue
    }
    if (cur && t) cur.push(t.split(/\s+/).filter(tok => !/^[a-z]$/i.test(tok)))
  }
  return out
}

export function loop(rows: string[][]): V[] {
  return rows
    .map(r => ({ x: num(r[0]), y: num(r[1]), r: num(r[2]) ?? 0 }))
    .filter((p): p is V => p.x != null && p.y != null)
}

/**
 * Area of a loop in mm², arcs included, by the bom-upload/nc-parser polygon() convention (shoelace + one circle segment
 * per arc, r > 0 adds, r < 0 takes off). Not clamped: <= 0 means parseNcDetail skipped the loop. Kept here because the
 * circle test needs the area of each IK loop and parseNcDetail only gives the plate total.
 */
export function loopArea(pts: V[]): number {
  let a = 0
  let bulge = 0
  for (let i = 0; i < pts.length; i++) {
    const { x: x1, y: y1, r } = pts[i]
    const { x: x2, y: y2 } = pts[(i + 1) % pts.length]
    a += x1 * y2 - x2 * y1
    const chord = Math.hypot(x2 - x1, y2 - y1)
    if (r !== 0 && chord > 0 && Math.abs(r) >= chord / 2 - ARC_TOL_MM) {
      const theta = 2 * Math.asin(Math.min(1, chord / (2 * Math.abs(r))))
      bulge += Math.sign(r) * (r * r / 2) * (theta - Math.sin(theta))
    }
  }
  return Math.abs(a) / 2 + bulge
}

const CIRCLE_TOL = 0.01 // loop area within 1 % of πr²

/**
 * An IK loop that is a round hole, else null. A hole: every point an arc of the same |r| and the same sign, and the loop
 * area = πr². Tekla's two half-arcs may have r < 0 (area read as -πr²); with more points r must be > 0, since arcs that
 * bulge inward make a star, not a circle. The centre is the circumcentre of three of the points (the midpoint for two):
 * the points' bounding box is wrong when the arcs are uneven (¼ + ¼ + ½).
 */
export function circleOf(pts: V[]): PlateHole | null {
  const p = [...pts]
  const near = (a: V, b: V) => Math.abs(a.x - b.x) <= 0.01 && Math.abs(a.y - b.y) <= 0.01
  if (p.length > 1 && near(p[0], p[p.length - 1])) p.pop()
  if (p.length < 2) return null
  const r = p[0].r
  if (p.some(q => q.r === 0 || Math.abs(Math.abs(q.r) - Math.abs(r)) > 0.01 || Math.sign(q.r) !== Math.sign(r))) return null
  if (p.length > 2 && r < 0) return null
  const full = Math.PI * r * r
  if (Math.abs(Math.abs(loopArea(p)) - full) > CIRCLE_TOL * full) return null
  const c = p.length === 2 ? { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 } : circumcentre(p[0], p[Math.floor(p.length / 3)], p[Math.floor((2 * p.length) / 3)])
  if (!c) return null
  return { x: round(c.x, 3), y: round(c.y, 3), d: Math.round(2 * Math.abs(r) * 10) / 10 }
}

function circumcentre(a: V, b: V, c: V): { x: number; y: number } | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y))
  if (Math.abs(d) < 1e-9) return null
  const a2 = a.x * a.x + a.y * a.y
  const b2 = b.x * b.x + b.y * b.y
  const c2 = c.x * c.x + c.y * c.y
  return { x: (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d, y: (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d }
}

const SLOT_MIN_MM = 0.01 // a slot shorter than this is read as a round hole

/**
 * One BO row (single-letter tokens already dropped): x, y, d, then a slot when the 4th token ends in 'l' (the l is glued
 * to the depth, '0.00l') and 3 numbers follow: a, b, angle. Confirmed against Smart Production's .dxf (2026-12-02):
 * (x, y) = centre of the FIRST end; v = (a, b) turned counter-clockwise by the angle (degrees); second end = (x, y) + v.
 */
export function boHole(r: string[]): PlateHole {
  const h: PlateHole = { x: num(r[0]) ?? 0, y: num(r[1]) ?? 0, d: num(r[2]) ?? 0 }
  if (!/l$/i.test(r[3] ?? '') || r.length < 7) return h
  const [a, b, deg] = [num(r[4]), num(r[5]), num(r[6])]
  if (a == null || b == null || deg == null) return h
  const t = (deg * Math.PI) / 180
  const dx = round(a * Math.cos(t) - b * Math.sin(t), 3)
  const dy = round(a * Math.sin(t) + b * Math.cos(t), 3)
  return Math.hypot(dx, dy) < SLOT_MIN_MM ? h : { ...h, slot: { dx, dy } }
}
const slotLen = (h: PlateHole) => (h.slot ? Math.hypot(h.slot.dx, h.slot.dy) : 0)

export function readPlate(filename: string, content: string): ReadResult {
  if (!/\.nc1?$/i.test(filename)) return { reason: REASON.notNc }
  const lines = content.replace(/^\uFEFF/, '').split('\n').map(l => l.trimEnd())
  if (lines.some(l => l.length > MAX_LINE)) return { reason: REASON.longLine } // before any regex or parseNcDetail
  const st = lines.findIndex(l => l.trim() === 'ST')
  if (st < 0 || !lines.some(l => l.trim() === 'EN')) return { reason: REASON.noStEn }

  // header = the first 16 lines after ST that are not '**' comments, as parseNcDetail reads it
  const h: string[] = []
  let comments = 0
  for (let i = st + 1; i < lines.length && h.length < 16; i++) {
    const t = lines[i].trim()
    if (t.startsWith('**')) comments++
    else h.push(t)
  }
  // A plate is header code B AND a profile that starts with PL or PLT (CPP-D-09, 2026-12-01): Tekla writes unrolled
  // pipes and couplings ('PIPE 139.8X5', 'COUPLING ...') with code B too, and those are not plates.
  if (h[7] !== 'B' || !PLATE_PROFILE.test(h[6] ?? '')) return { nonPlate: true }
  // parseNcFile reads grade / qty / profile from fixed lines 6-8: right only for ST on line 0 + one comment line
  if (st !== 0 || comments !== 1 || !lines[1].trim().startsWith('**')) return { reason: REASON.header }

  const nc = parseNcDetail(filename, lines.join('\n'))
  if (nc.areaM2 == null || nc.cutLengthMm == null) return { reason: REASON.noAk } // both null when the AK area is not > 0
  const { thicknessMm, lengthMm, widthMm, unitWeight } = nc
  if (!thicknessMm || thicknessMm <= 0 || !lengthMm || lengthMm <= 0 || !widthMm || widthMm <= 0) return { reason: REASON.noSize }
  if (unitWeight == null || unitWeight <= 0) return { reason: REASON.noUnitWeight }
  // The header unit weight drives the weight: a wrong one (39.250 typed as 1e307, or 80.0 on a 12 mm plate) is left out.
  // Written as !(x <= tol) so a NaN or an overflowed expected value is left out too.
  const expectedKgM2 = thicknessMm * STEEL_KG_M2_PER_MM
  if (!(Math.abs(unitWeight / expectedKgM2 - 1) <= UNIT_WEIGHT_TOL)) return { reason: REASON.unitWeight(round(expectedKgM2, 2), thicknessMm) }

  const outer = loop(blocks(lines, 'AK')[0] ?? [])
  // A finite but absurd outline (x = 1e200) would give an astronomic area: it must fit the header size (+ 1 mm).
  const xs = outer.map(p => p.x)
  const ys = outer.map(p => p.y)
  const box = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)].sort((a, b) => a - b)
  const size = [lengthMm, widthMm].sort((a, b) => a - b)
  if (!outer.length || box[0] > size[0] + 1 || box[1] > size[1] + 1) return { reason: REASON.outOfRange }
  const inner: V[][] = []
  const holes: PlateHole[] = blocks(lines, 'BO').flat()
    .map(boHole)
    .filter(b => b.d > 0)
  let addBackMm2 = 0 // parseNcDetail takes every IK loop of area > 0 off the plate and adds its edge to the cut
  // ...and skips loops of area <= 0 (half-arcs with r < 0); a hole is still cut. parseNcDetail counts π·d per BO row,
  // so a slot adds its two straight sides, 2 x L.
  let addCutMm = holes.reduce((s, b) => s + 2 * slotLen(b), 0)
  // BO holes; IK circles are added below. A slot also takes off its straight middle, d x L (CPP-ST-038).
  let holeMm2 = Math.PI * holes.reduce((s, b) => s + (b.d / 2) ** 2, 0) + holes.reduce((s, b) => s + b.d * slotLen(b), 0)
  for (const pts of blocks(lines, 'IK').map(loop)) {
    const c = circleOf(pts)
    if (!c) { inner.push(pts); continue }
    holes.push(c)
    const a = loopArea(pts)
    holeMm2 += Math.abs(a) // within 1 % of πr² (circleOf); exact for Tekla's two half-arcs
    if (a > 0) addBackMm2 += a // exactly what parseNcDetail took off: a hole stays in the gross area
    else addCutMm += Math.PI * c.d
  }

  const areaM2 = nc.areaM2 + addBackMm2 / 1e6
  const cutLengthMm = nc.cutLengthMm + addCutMm
  const weightKg = areaM2 * unitWeight
  if (![areaM2, cutLengthMm, weightKg].every(Number.isFinite)) return { reason: REASON.outOfRange }
  // finite is not enough: the per-mark totals (x qty) must stay small enough that the group and run sums stay finite
  const rounded = { area: round(areaM2, 6), net: round(areaM2 - holeMm2 / 1e6, 6), weight: round(weightKg, 3), cut: round(cutLengthMm, 2) }
  if (![rounded.area, rounded.weight, rounded.cut, rounded.area * nc.qty, rounded.weight * nc.qty].every(v => Math.abs(v) < MAX_TOTAL)) return { reason: REASON.outOfRange }

  const byDia = new Map<string, { diameterMm: number; count: number; slotMm?: number }>()
  for (const x of holes) {
    const slotMm = x.slot ? round(slotLen(x), 1) : undefined
    const k = `${x.d}|${slotMm ?? ''}`
    const e = byDia.get(k) ?? { diameterMm: x.d, count: 0, ...(slotMm != null ? { slotMm } : {}) }
    e.count++
    byDia.set(k, e)
  }
  return {
    part: {
      mark: h[3] || filename.replace(/\.nc1?$/i, ''), // header piece mark, so a renamed file still matches the Part List
      file: filename,
      grade: nc.grade,
      profile: nc.profileBase,
      thicknessMm,
      lengthMm,
      widthMm,
      qty: nc.qty,
      unitWeightKgM2: unitWeight,
      areaM2: rounded.area,
      netAreaM2: rounded.net,
      weightKg: rounded.weight,
      cutLengthMm: rounded.cut,
      holes: [...byDia.values()].sort((a, b) => a.diameterMm - b.diameterMm || (a.slotMm ?? -1) - (b.slotMm ?? -1)),
      cutouts: inner.length,
      geometry: { outer, inner, holes },
    },
  }
}

export interface Box { minX: number; minY: number; sizeX: number; sizeY: number }

/**
 * Bounding box of an NC1 outline, arcs included: the vertices plus each arc's extreme points inside its sweep. Arc
 * convention of bom-upload/nc-parser: a non-zero r on a point makes the segment that starts there an arc of radius |r|,
 * at most a half circle; r > 0 bulges outward, r < 0 inward (ARC_TOL_MM tolerance on the half chord).
 */
export function boxOf(outer: V[]): Box {
  const pts = outer.length > 1 && outer[0].x === outer[outer.length - 1].x && outer[0].y === outer[outer.length - 1].y ? outer.slice(0, -1) : outer
  let shoelace = 0
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    shoelace += a.x * b.y - b.x * a.y
  }
  const ccw = shoelace >= 0
  const xs = pts.map(p => p.x)
  const ys = pts.map(p => p.y)
  for (let i = 0; i < pts.length; i++) {
    const { x: x1, y: y1, r } = pts[i]
    const { x: x2, y: y2 } = pts[(i + 1) % pts.length]
    const dx = x2 - x1
    const dy = y2 - y1
    const chord = Math.hypot(dx, dy)
    if (r === 0 || chord === 0 || Math.abs(r) < chord / 2 - ARC_TOL_MM) continue
    // outward normal: right of travel on a counter-clockwise loop, left on a clockwise one
    const out = ccw ? { x: dy / chord, y: -dx / chord } : { x: -dy / chord, y: dx / chord }
    const bx = r > 0 ? out.x : -out.x
    const by = r > 0 ? out.y : -out.y
    const R = Math.abs(r)
    const h = Math.sqrt(Math.max(0, R * R - (chord / 2) ** 2))
    const cx = (x1 + x2) / 2 - bx * h
    const cy = (y1 + y2) / 2 - by * h
    for (const [ux, uy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const qx = cx + R * ux
      const qy = cy + R * uy
      if ((qx - x1) * bx + (qy - y1) * by >= -1e-9) { xs.push(qx); ys.push(qy) } // on the bulge side of the chord
    }
  }
  const minX = Math.min(...xs)
  const minY = Math.min(...ys)
  return { minX: round(minX, 4), minY: round(minY, 4), sizeX: round(Math.max(...xs) - minX, 4), sizeY: round(Math.max(...ys) - minY, 4) }
}
