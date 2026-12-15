import { Box, boxOf, markKey, round, V } from './nc-plate'
import { clear, PAIR_FLAT_MM } from './plate-pair'
import { cutLeftover, twoCuts } from './plate-cut'
import { MIN_REMNANT_AREA_M2, RemnantRule } from './plate-remnant'
import { flatten, turnLoop } from './plate-turn'
import type { NestInput, NestPlate, Placement, PlateNestResult } from './plate-nester'

// CP-Plate-Test true-shape pass (2026-12-09, Tao: "ควรจะจัดได้แน่นเต็มแผ่น"). Runs after the box plan of a group, mode Most parts
// only. Pieces are placed by their real outlines on a raster: the cover of a piece = every grid cell that touches its outline
// (arcs flattened) grown by half the gap, so two pieces whose covers share no cell are at least the gap apart. For every
// (piece kind, angle) a bitmap of forbidden positions is kept and updated after each placement; a piece goes to the left-most
// free position (then the lowest). Consolidation: the plate with the least net area is emptied into the free space of the other
// plates (fill the gaps first, then ruin-and-recreate: take out small pieces or a window and put them back together with the
// incoming pieces, seeded orders). An emptied plate is removed; a partial move stays only when the group's steel used falls.
// Every move is checked on the real outlines before it is kept (part-part >= spacing + kerf, inside plate minus edge).
// Angles: 0 / 90 / 180 / 270 first; FREE_ROTATION adds finer angles (Tao 2026-12-09: free rotation allowed, no mirror) for a
// piece that fits nowhere at a right angle. Deterministic: work units, fixed seeds; the deadline is only a safety exit.

type P = { x: number; y: number }

/** Grid cell of the pass (mm). CPP-D-132 a (2026-12-11): a big job runs on a coarser cell (x 2 until cells x kinds fits), never skipped. */
export const SHAPE_CELL_MM = 5
/** Free rotation (Tao 2026-12-09): finer angles for a piece that fits at no right angle. */
export const FREE_ROTATION = true
export const FREE_STEP_DEG = 15
const FREE_ANGLES = FREE_ROTATION ? Array.from({ length: 360 / FREE_STEP_DEG }, (_, i) => i * FREE_STEP_DEG).filter(a => a % 90 !== 0) : []
const QUARTERS = [0, 90, 180, 270]
/** Work units of the shape pass of one group (cells tested, bitmap ranges set, words scanned). */
export const SHAPE_BUDGET = 2_000_000_000 // CPP-D-132 a: <= ~4 s on Apple M-series, node 22 (0X181 Z1 HY370 8 mm ~2 s; a 420-kind job at the 10 mm cell ~4 s), so ~12 s on a 3x slower CPU, well under SHAPE_SAFETY_MS
/** Safety exit only (the work budget normally ends the pass). */
export const SHAPE_SAFETY_MS = 20_000
/** Bitmap words (Uint32) one packing attempt may hold at once (security review 2026-12-11): 32 Mi words = 128 MB. Over it the
 *  pass stops and the box plan stays. Allocated words also count as work, so they spend the budget like other work. */
export const SHAPE_MAP_WORDS_CAP = 32 * 1024 * 1024
/** Largest plate's grid cells x distinct kinds the pass runs at: over it the cell doubles (5, 10, 20 ... mm) until it fits, so all maps
 *  of one attempt (~ cells x kinds / 8 words with 4 turns) stay under SHAPE_MAP_WORDS_CAP. 12,000 x 2,500 mm at 5 mm = 1.2 M cells. */
export const SHAPE_CELLS_X_KINDS_MAX = 250_000_000
/** Work units of one segment-to-cell distance test in cover() (it costs ~16 cheap units: hypot, 4 crossings); keeps units ~ time. */
const SEG_TEST_UNITS = 16

/** The cell for a job: SHAPE_CELL_MM, doubled while the largest plate's cells x kinds is over SHAPE_CELLS_X_KINDS_MAX. */
export function shapeCellMm(maxPlate: { lengthMm: number; widthMm: number }, kinds: number): number {
  let S = SHAPE_CELL_MM
  while ((maxPlate.lengthMm / S) * (maxPlate.widthMm / S) * kinds > SHAPE_CELLS_X_KINDS_MAX) S *= 2
  return S
}
type Meter = { work: number }
const FLAT = PAIR_FLAT_MM // chord error of the flattening; polygons are checked at gap + 2 x FLAT
const EPS = 1e-3
const WIN_ITERS = 6
const BIG_KEEP = [0.85, 0.7]
/** a plate is only tried for emptying when its net area is at most this share of the free area of the other plates */
const EMPTY_FILL = 0.8
const SHRINK_BAND_MM = 40 // shrink: depth of the band taken from a plate's far end
const LIGHT_WINS = 3
const REPACK_SEEDS = [0, 1, 2]

// ---------------------------------------------------------------------------------------------------------------------
// outline of a placed piece

/** Exact quarter turn about the box (the nester's convention) */
function quarter(p: P, b: Box, R: number): P {
  const maxX = b.minX + b.sizeX
  const maxY = b.minY + b.sizeY
  if (R === 90) return { x: maxY - p.y, y: p.x - b.minX }
  if (R === 180) return { x: maxX - p.x, y: maxY - p.y }
  if (R === 270) return { x: p.y - b.minY, y: maxX - p.x }
  return { x: p.x - b.minX, y: p.y - b.minY }
}
const isQuarter = (r: number) => r === 0 || r === 90 || r === 180 || r === 270
const r4box = (b: Box): Box => ({ minX: round(b.minX, 4), minY: round(b.minY, 4), sizeX: round(b.sizeX, 4), sizeY: round(b.sizeY, 4) })

export interface PieceShape { poly: P[]; w: number; h: number; box?: Box }
/**
 * The outline of one piece in its local frame (turned box lower-left at 0, 0), flattened with chord error FLAT.
 * Quarter angle: the nester's exact formulas about the part box (or the pair box). Any other angle: the outline (turned by the
 * pair turn first when paired) turned counter-clockwise by `rotation` (plate-turn turnLoop, 4 dp), box = its boxOf (4 dp).
 */
export function pieceShape(outer: V[], part: { box: Box; pair?: { turnDeg: number; box: Box } }, paired: boolean, rotation: number): PieceShape {
  let base = outer
  if (paired && part.pair && part.pair.turnDeg) { const t = (part.pair.turnDeg * Math.PI) / 180; base = turnLoop(outer, Math.cos(t), Math.sin(t)) }
  if (isQuarter(rotation)) {
    const pb = paired && part.pair ? part.pair.box : part.box
    const pts = flatten(base, FLAT)
    const swap = rotation === 90 || rotation === 270
    return { poly: pts.map(p => quarter(p, pb, rotation)), w: swap ? pb.sizeY : pb.sizeX, h: swap ? pb.sizeX : pb.sizeY }
  }
  const t = (rotation * Math.PI) / 180
  const turned = turnLoop(base, Math.cos(t), Math.sin(t))
  const box = r4box(boxOf(turned))
  return { poly: flatten(turned, FLAT).map(p => ({ x: p.x - box.minX, y: p.y - box.minY })), w: box.sizeX, h: box.sizeY, box }
}

/** null = every pair is clear; else the two marks that are too close. items: boxes (plate frame) and outlines (plate frame). */
export function outlineClash(items: { m: string; x0: number; y0: number; x1: number; y1: number; poly: () => P[] }[], gap: number, meter?: Meter): string | null {
  const s = [...items].sort((a, b) => a.x0 - b.x0)
  for (let i = 0; i < s.length; i++) {
    for (let j = i + 1; j < s.length && s[j].x0 < s[i].x1 + gap - EPS; j++) {
      const a = s[i]
      const b = s[j]
      if (meter) meter.work++
      if (b.y0 >= a.y1 + gap - EPS || a.y0 >= b.y1 + gap - EPS) continue
      if (!clear(a.poly(), b.poly(), gap + 2 * FLAT - EPS, meter)) return `${a.m} and ${b.m}`
    }
  }
  return null
}

// ---------------------------------------------------------------------------------------------------------------------
// raster

interface Cov { r0: number; rows: Int32Array[] } // rows[k] = runs [c0, c1) of covered columns, row r0 + k

function ptRect(px: number, py: number, x0: number, y0: number, x1: number, y1: number) { const dx = Math.max(x0 - px, 0, px - x1); const dy = Math.max(y0 - py, 0, py - y1); return Math.hypot(dx, dy) }
function segCross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) {
  const o = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) => (qx - px) * (ry - py) - (qy - py) * (rx - px)
  const d1 = o(cx, cy, dx, dy, ax, ay)
  const d2 = o(cx, cy, dx, dy, bx, by)
  const d3 = o(ax, ay, bx, by, cx, cy)
  const d4 = o(ax, ay, bx, by, dx, dy)
  return d1 * d2 < 0 && d3 * d4 < 0
}
/** distance of segment ab to the square [x0, x1] x [y0, y1]; 0 when they meet */
function segSquare(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number) {
  if ((ax >= x0 && ax <= x1 && ay >= y0 && ay <= y1) || (bx >= x0 && bx <= x1 && by >= y0 && by <= y1)) return 0
  if (segCross(ax, ay, bx, by, x0, y0, x1, y0) || segCross(ax, ay, bx, by, x1, y0, x1, y1) || segCross(ax, ay, bx, by, x1, y1, x0, y1) || segCross(ax, ay, bx, by, x0, y1, x0, y0)) return 0
  let m = Math.min(ptRect(ax, ay, x0, y0, x1, y1), ptRect(bx, by, x0, y0, x1, y1))
  const vx = bx - ax
  const vy = by - ay
  const l2 = vx * vx + vy * vy
  for (const [cx, cy] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) {
    let t = l2 ? ((cx - ax) * vx + (cy - ay) * vy) / l2 : 0
    t = Math.max(0, Math.min(1, t))
    m = Math.min(m, Math.hypot(cx - (ax + t * vx), cy - (ay + t * vy)))
  }
  return m
}

/** Cover of one polygon on the grid whose cell (c, r) is [ox + c S, ox + (c+1) S) x [oy + r S, ...). Conservative. */
function cover(poly: P[], ox: number, oy: number, S: number, infl: number, meter: Meter): Cov {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const p of poly) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y }
  const c0 = Math.floor((x0 - infl - ox) / S) - 1
  const c1 = Math.ceil((x1 + infl - ox) / S) + 1
  const r0 = Math.floor((y0 - infl - oy) / S) - 1
  const r1 = Math.ceil((y1 + infl - oy) / S) + 1
  const nc = c1 - c0 + 1
  const nr = r1 - r0 + 1
  const g = new Uint8Array(nc * nr)
  const n = poly.length
  for (let r = 0; r < nr; r++) {
    const yc = oy + (r0 + r + 0.5) * S
    const xs: number[] = []
    for (let i = 0; i < n; i++) {
      const a = poly[i]
      const b = poly[(i + 1) % n]
      if ((a.y <= yc && b.y > yc) || (b.y <= yc && a.y > yc)) xs.push(a.x + ((b.x - a.x) * (yc - a.y)) / (b.y - a.y))
    }
    xs.sort((p, q) => p - q)
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const ca = Math.max(0, Math.ceil((xs[k] - ox) / S - 0.5) - c0)
      const cb = Math.min(nc - 1, Math.floor((xs[k + 1] - ox) / S - 0.5) - c0)
      for (let c = ca; c <= cb; c++) g[r * nc + c] = 1
    }
    meter.work += n
  }
  for (let i = 0; i < n; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % n]
    const ca = Math.max(0, Math.floor((Math.min(a.x, b.x) - infl - ox) / S) - 1 - c0)
    const cb = Math.min(nc - 1, Math.ceil((Math.max(a.x, b.x) + infl - ox) / S) + 1 - c0)
    const ra = Math.max(0, Math.floor((Math.min(a.y, b.y) - infl - oy) / S) - 1 - r0)
    const rb = Math.min(nr - 1, Math.ceil((Math.max(a.y, b.y) + infl - oy) / S) + 1 - r0)
    const dy = b.y - a.y
    for (let r = ra; r <= rb; r++) {
      // only the columns the segment can come within infl of in this row's band (a long slanted edge has a big box, a thin band)
      const yLo = oy + (r0 + r) * S - infl
      const yHi = yLo + S + 2 * infl
      let t1 = 0
      let t2 = 1
      if (dy !== 0) {
        t1 = (yLo - a.y) / dy
        t2 = (yHi - a.y) / dy
        if (t1 > t2) { const t = t1; t1 = t2; t2 = t }
        t1 = Math.max(0, t1)
        t2 = Math.min(1, t2)
        if (t1 > t2) continue
      } else if (a.y < yLo || a.y > yHi) continue
      const xa = a.x + (b.x - a.x) * t1
      const xb = a.x + (b.x - a.x) * t2
      const cr0 = Math.max(ca, Math.floor((Math.min(xa, xb) - infl - ox) / S) - 1 - c0)
      const cr1 = Math.min(cb, Math.ceil((Math.max(xa, xb) + infl - ox) / S) + 1 - c0)
      for (let c = cr0; c <= cr1; c++) {
      meter.work++
      if (g[r * nc + c]) continue
      meter.work += SEG_TEST_UNITS
      const X0 = ox + (c0 + c) * S
      const Y0 = oy + (r0 + r) * S
      if (segSquare(a.x, a.y, b.x, b.y, X0, Y0, X0 + S, Y0 + S) <= infl) g[r * nc + c] = 1
      }
    }
  }
  const rows: Int32Array[] = []
  for (let r = 0; r < nr; r++) {
    const runs: number[] = []
    let c = 0
    while (c < nc) { if (g[r * nc + c]) { let d = c; while (d < nc && g[r * nc + d]) d++; runs.push(c0 + c, c0 + d); c = d } else c++ }
    rows.push(Int32Array.from(runs))
  }
  return { r0, rows }
}
const shiftCov = (cv: Cov, I: number): Int32Array[] => cv.rows.map(r => { const o = new Int32Array(r.length); for (let q = 0; q < r.length; q++) o[q] = r[q] + I; return o })

// ---------------------------------------------------------------------------------------------------------------------
// kinds, variants, plates

interface Variant { rot: number; shape: PieceShape; cv: Cov; nz: number[]; sig: string }
interface SKind { mark: string; paired: boolean; area: number; outer: V[]; part: PlateNestResult['parts'][number]; shapes: Map<number, PieceShape>; quarters: Variant[] | null; fine: Variant[] | null; round: boolean }
interface Piece { k: number; x: number; y: number; rot: number; w: number; h: number; box?: Box; cov?: Cov; covKey?: number; poly?: P[] }
interface Grid { id: number; L: number; W: number; e: number; S: number; infl: number; pad: number; ox: number; oy: number; NX: number; NY: number }

class Group {
  kinds: SKind[] = []
  index = new Map<string, number>()
  memOut = false // the map memory cap was reached: the pass stops like on its work budget (best result so far)
  constructor(public input: NestInput, public result: PlateNestResult, public S: number, public infl: number, public meter: Meter, public mapCap = SHAPE_MAP_WORDS_CAP) {}
  kindOf(mark: string, paired: boolean): number {
    const key = `${mark}|${paired ? 1 : 0}`
    let i = this.index.get(key)
    if (i != null) return i
    const part = this.result.parts.find(p => p.mark === mark)!
    const outer = this.input.parts.find(p => p.mark === mark)!.outer
    i = this.kinds.length
    this.kinds.push({ mark, paired, area: part.netAreaM2 * 1e6, outer, part, shapes: new Map(), quarters: null, fine: null, round: false })
    this.index.set(key, i)
    return i
  }
  shape(k: number, rot: number): PieceShape {
    const kd = this.kinds[k]
    let s = kd.shapes.get(rot)
    if (!s) { s = pieceShape(kd.outer, kd.part, kd.paired, rot); kd.shapes.set(rot, s); this.meter.work += 4 * (kd.outer.length + s.poly.length) }
    return s
  }
  private variant(k: number, rot: number): Variant {
    const s = this.shape(k, rot)
    const pad = Math.ceil(this.infl / this.S) * this.S
    const cv = cover(s.poly, -pad, -pad, this.S, this.infl, this.meter)
    const nz: number[] = []
    cv.rows.forEach((r, a) => { if (r.length) nz.push(a) })
    return { rot, shape: s, cv, nz, sig: `${round(s.w, 2)}x${round(s.h, 2)}:${cv.r0}:${cv.rows.map(r => r.join(',')).join('|')}` }
  }
  quarters(k: number): Variant[] {
    const kd = this.kinds[k]
    if (!kd.quarters) {
      const seen = new Set<string>()
      kd.quarters = []
      for (const R of QUARTERS) { const v = this.variant(k, R); if (seen.has(v.sig)) continue; seen.add(v.sig); kd.quarters.push(v) }
      const s0 = this.shape(k, 0)
      kd.round = kd.quarters.length === 1 && Math.abs(s0.w - s0.h) < 0.5 // a disc (or a square): finer angles add nothing
    }
    return kd.quarters
  }
  fine(k: number): Variant[] {
    const kd = this.kinds[k]
    this.quarters(k)
    if (!kd.fine) {
      kd.fine = []
      if (!kd.round) {
        const seen = new Set<string>(kd.quarters!.map(v => v.sig))
        for (const a of FREE_ANGLES) { const v = this.variant(k, a); if (seen.has(v.sig)) continue; seen.add(v.sig); kd.fine.push(v) }
      }
    }
    return kd.fine
  }
  pieceCov(p: Piece, g: Grid): Cov {
    if (p.cov && p.covKey === g.id) return p.cov
    p.cov = cover(this.polyAbs(p), g.ox, g.oy, g.S, g.infl, this.meter)
    p.covKey = g.id
    return p.cov
  }
  polyAbs(p: Piece): P[] {
    if (!p.poly) { p.poly = this.shape(p.k, p.rot).poly.map(q => ({ x: q.x + p.x, y: q.y + p.y })); this.meter.work += p.poly.length }
    return p.poly
  }
}

interface Map2 { k: number; v: Variant; Imax: number; Jmax: number; Wd: number; bits: Uint32Array; cur: Int32Array }
const clz = Math.clz32

/** One packing attempt on one plate: fixed pieces, then entries placed greedily (left-most free position, then lowest). */
class Pack {
  occ: Uint8Array
  private occRowsCache: Int32Array[] | null = null
  maps = new Map<number, Map2[]>()
  maxX = 0
  words = 0 // bitmap words this attempt holds now (SHAPE_MAP_WORDS_CAP)
  constructor(private G: Group, private g: Grid, fixed: Piece[], private xLimit = Infinity, private yLimit = Infinity) {
    this.occ = new Uint8Array(g.NX * g.NY)
    for (const p of fixed) { const cv = G.pieceCov(p, g); this.markOcc(cv.rows, cv.r0); this.maxX = Math.max(this.maxX, p.x + p.w) }
  }
  private markOcc(rows: Int32Array[], rr0: number) {
    const { NX, NY } = this.g
    for (let k = 0; k < rows.length; k++) {
      const y = rr0 + k
      if (y < 0 || y >= NY) continue
      const r = rows[k]
      for (let u = 0; u < r.length; u += 2) { const c0 = Math.max(0, r[u]); const c1 = Math.min(NX, r[u + 1]); this.G.meter.work += 1 + Math.max(0, c1 - c0); for (let c = c0; c < c1; c++) this.occ[y * NX + c] = 1 }
    }
    this.occRowsCache = null
  }
  private occRows(): Int32Array[] {
    if (this.occRowsCache) return this.occRowsCache
    const { NX, NY } = this.g
    const out: Int32Array[] = []
    for (let y = 0; y < NY; y++) {
      const runs: number[] = []
      let c = 0
      const b = y * NX
      while (c < NX) { if (this.occ[b + c]) { let d = c; while (d < NX && this.occ[b + d]) d++; runs.push(c, d); c = d } else c++ }
      out.push(Int32Array.from(runs))
    }
    this.G.meter.work += NX * NY
    this.occRowsCache = out
    return out
  }
  private setRange(m: Map2, row: number, i0: number, i1: number) {
    this.G.meter.work++
    if (i1 < 0 || i0 > m.Imax) return
    if (i0 < 0) i0 = 0
    if (i1 > m.Imax) i1 = m.Imax
    const base = row * m.Wd
    const w0 = i0 >> 5
    const w1 = i1 >> 5
    const lo = (~0 << (i0 & 31)) >>> 0
    const hi = (~0 >>> (31 - (i1 & 31))) >>> 0
    if (w0 === w1) m.bits[base + w0] |= lo & hi
    else { m.bits[base + w0] |= lo; for (let w = w0 + 1; w < w1; w++) m.bits[base + w] = 0xffffffff; m.bits[base + w1] |= hi }
    this.G.meter.work += 1 + w1 - w0
  }
  /** a map for one variant, built from the occupied cells (null = the piece does not fit the plate at this angle) */
  private build(k: number, v: Variant): Map2 | null {
    const { L, W, e, S } = this.g
    const Imax = Math.floor((Math.min(L - e, this.xLimit) - e - v.shape.w - 0.001) / S) // xLimit: no piece may end past it
    const Jmax = Math.floor((Math.min(W - e, this.yLimit) - e - v.shape.h - 0.001) / S)
    if (Imax < 0 || Jmax < 0) return null
    const Wd = (Imax + 1 + 31) >> 5
    const words = (Jmax + 1) * Wd
    if (this.words + words > this.G.mapCap) { this.G.memOut = true; return null } // a hard limit: the pass stops (over()), best result so far
    this.words += words
    this.G.meter.work += words
    const m: Map2 = { k, v, Imax, Jmax, Wd, bits: new Uint32Array(words), cur: new Int32Array(Jmax + 1) }
    const rows = this.occRows()
    const NY = this.g.NY
    for (let J = 0; J <= Jmax; J++) {
      this.G.meter.work += v.nz.length
      for (const a of v.nz) {
        const y = J + v.cv.r0 + a
        if (y < 0 || y >= NY) continue
        const pr = rows[y]
        if (!pr.length) continue
        const ar = v.cv.rows[a]
        for (let u = 0; u < pr.length; u += 2) for (let q = 0; q < ar.length; q += 2) this.setRange(m, J, pr[u] - ar[q + 1] + 1, pr[u + 1] - 1 - ar[q])
      }
    }
    return m
  }
  need(k: number) {
    if (this.maps.has(k)) return
    const list: Map2[] = []
    for (const v of this.G.quarters(k)) { const m = this.build(k, v); if (m) list.push(m) }
    this.maps.set(k, list)
  }
  private release(m: Map2) { this.words -= m.bits.length }
  /** drop the maps of a kind with no piece left to place (or none that fits): later placements do not update them */
  private drop(k: number) {
    for (const m of this.maps.get(k) ?? []) this.release(m)
    this.maps.delete(k)
  }
  private apply(rows: Int32Array[], rr0: number, active: Map2[]) {
    for (const m of active) {
      const mr = m.v.cv.rows
      const mr0 = m.v.cv.r0
      for (let k = 0; k < rows.length; k++) {
        const pr = rows[k]
        if (!pr.length) continue
        const y = rr0 + k
        this.G.meter.work += m.v.nz.length
        for (const a of m.v.nz) {
          const J = y - (mr0 + a)
          if (J < 0 || J > m.Jmax) continue
          const ar = mr[a]
          for (let u = 0; u < pr.length; u += 2) for (let q = 0; q < ar.length; q += 2) this.setRange(m, J, pr[u] - ar[q + 1] + 1, pr[u + 1] - 1 - ar[q])
        }
      }
    }
  }
  private firstFree(m: Map2, row: number): number {
    let i = m.cur[row]
    const base = row * m.Wd
    while (i <= m.Imax) {
      const wi = i >> 5
      const x = (~m.bits[base + wi] >>> 0) & ((~0 << (i & 31)) >>> 0)
      this.G.meter.work++
      if (x) { const j = (wi << 5) + (31 - clz(x & -x)); if (j > m.Imax) break; m.cur[row] = j; return j }
      i = (wi + 1) << 5
    }
    m.cur[row] = m.Imax + 1
    return -1
  }
  private bestOf(m: Map2): { I: number; J: number } | null {
    let bi = -1
    let bj = -1
    for (let J = 0; J <= m.Jmax; J++) {
      if (m.cur[J] > m.Imax) continue
      const i = this.firstFree(m, J)
      if (i >= 0 && (bi < 0 || i < bi)) { bi = i; bj = J }
    }
    return bi < 0 ? null : { I: bi, J: bj }
  }
  /** place entries (kind indices) in order; returns the placed pieces per entry index and the entry indices left over */
  run(order: number[], fineOk: () => boolean, stop: () => boolean): { placed: Map<number, Piece>; un: number[] } {
    const left = new Map<number, number>()
    for (const k of order) left.set(k, (left.get(k) ?? 0) + 1) // maps are built when a kind's first piece comes (lazily)
    const dead = new Set<number>()
    const placed = new Map<number, Piece>()
    const un: number[] = []
    const { e, S } = this.g
    order.forEach((k, idx) => {
      left.set(k, left.get(k)! - 1)
      if (dead.has(k) || stop()) { un.push(idx); return }
      this.need(k) // built from the cells taken so far: the same map as built first and updated by every placement since
      let best: { m: Map2; I: number; J: number } | null = null
      for (const m of this.maps.get(k)!) {
        const b = this.bestOf(m)
        if (!b) continue
        if (!best || b.I < best.I || (b.I === best.I && b.J < best.J)) best = { m, ...b }
      }
      if (!best && FREE_ROTATION && fineOk()) {
        for (const v of this.G.fine(k)) {
          const m = this.build(k, v)
          if (!m) continue
          const b = this.bestOf(m)
          this.release(m) // fine-angle maps are used once, never updated
          if (b && (!best || b.I < best.I || (b.I === best.I && b.J < best.J))) best = { m, ...b }
        }
      }
      if (!best) { dead.add(k); this.drop(k); un.push(idx); return }
      const { m, I, J } = best
      const rows = shiftCov(m.v.cv, I)
      const rr0 = J + m.v.cv.r0
      this.markOcc(rows, rr0)
      const s = m.v.shape
      const x = e + I * S
      const y = e + J * S
      // the piece keeps the cover it was placed with (the variant's, shifted): no new cover when it is fixed in a later pack on this plate
      placed.set(idx, { k, x, y, rot: m.v.rot, w: s.w, h: s.h, ...(s.box ? { box: s.box } : {}), cov: { r0: rr0, rows }, covKey: this.g.id })
      this.maxX = Math.max(this.maxX, x + s.w)
      if (left.get(k) === 0) this.drop(k)
      const act: Map2[] = []
      for (const [k2, ms] of this.maps) if ((left.get(k2) ?? 0) > 0 && !dead.has(k2)) act.push(...ms)
      this.apply(rows, rr0, act)
    })
    return { placed, un }
  }
}

function mulberry(a: number) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const tick = () => new Promise<void>(res => setImmediate(res))

// ---------------------------------------------------------------------------------------------------------------------
// the pass

interface Inst { row: NestPlate; g: Grid; pieces: Piece[]; alive: boolean; touched: boolean; area: number }

/**
 * The true-shape consolidation pass of one Most parts result. Returns the same result when nothing improves, when the pass
 * fails, or when the result check fails; plates the pass changed carry `shaped: true` and are checked on their outlines.
 */
export async function shapePass(input: NestInput, r: PlateNestResult, opts: ShapeOpts = {}): Promise<PlateNestResult> {
  try {
    return await shapeRun(input, r, opts)
  } catch (e) {
    console.warn(`[cp-plate-test] shape pass stopped, box plan kept: ${(e as Error).message}`)
    return r // never worse than the box plan
  }
}

/** deadline / budget: as the box search; mapWordsCap: SHAPE_MAP_WORDS_CAP unless a spec sets a smaller one */
export interface ShapeOpts { deadline?: number; budget?: number; mapWordsCap?: number }

async function shapeRun(input: NestInput, r: PlateNestResult, opts: ShapeOpts): Promise<PlateNestResult> {
  const started = Date.now()
  const endAt = Math.min(opts.deadline ?? Infinity, started + SHAPE_SAFETY_MS)
  const budget = opts.budget ?? SHAPE_BUDGET
  const meter: Meter = { work: 0 }
  // CPP-D-132 a: the pass ends on its work budget (or the map memory cap), so the same input gives the same result. The clock is a
  // safety net only: a run that reaches it is a fault (the result may then differ run to run), logged once.
  let clockFault = false
  const over = () => {
    if (meter.work > budget || G.memOut) return true
    if (Date.now() <= endAt) return false
    if (!clockFault) { clockFault = true; console.error(`[cp-plate-test] FAULT: shape pass hit the time exit before its work budget (work ${meter.work} of ${budget}); this result may differ run to run`) }
    return true
  }
  const stockRows = r.plates.filter(row => !row.remnant && !row.added)
  const kindCount = new Set(stockRows.flatMap(row => row.placements.map(q => `${q.mark}|${q.paired ? 1 : 0}`))).size
  const maxPlate = stockRows.reduce((a, row) => (row.lengthMm * row.widthMm > a.lengthMm * a.widthMm ? row : a), { lengthMm: 0, widthMm: 0 })
  const S = shapeCellMm(maxPlate, kindCount) // a big job runs on a coarser cell, never skipped (Tao 2026-12-11)
  const gap = input.spacingMm + input.kerfMm
  const infl = (gap + 2 * FLAT) / 2 + 0.05 // covers apart => flattened outlines >= gap + 2 FLAT + 0.1 apart
  const pad = Math.ceil(infl / S) * S
  const rule: RemnantRule | undefined = input.remnant ? { ...input.remnant, minAreaM2: input.remnant.minAreaM2 ?? MIN_REMNANT_AREA_M2 } : undefined
  const G = new Group(input, r, S, infl, meter, opts.mapWordsCap)

  // plate instances: stock plates that are not on an added size; remnant and added plates stay as they are
  const insts: Inst[] = []
  const keepRows: NestPlate[] = []
  let gid = 0
  for (const row of r.plates) {
    if (row.remnant || row.added) { keepRows.push(row); continue }
    const e = (row.marginMm ?? r.marginMm) + r.kerfMm
    for (let n = 0; n < row.repeat; n++) {
      const g: Grid = { id: gid++, L: row.lengthMm, W: row.widthMm, e, S, infl, pad, ox: e - pad, oy: e - pad, NX: Math.ceil((row.lengthMm - 2 * e) / S) + 2 * Math.round(pad / S) + 4, NY: Math.ceil((row.widthMm - 2 * e) / S) + 2 * Math.round(pad / S) + 4 }
      const pieces = row.placements.map(q => {
        const k = G.kindOf(q.mark, !!q.paired)
        const s = G.shape(k, q.rotation)
        return { k, x: q.x, y: q.y, rot: q.rotation, w: s.w, h: s.h, ...(s.box ? { box: s.box } : {}) } as Piece
      })
      insts.push({ row, g, pieces, alive: true, touched: false, area: row.lengthMm * row.widthMm })
    }
  }
  if (insts.length < 2) return r

  const net = (ps: Piece[]) => ps.reduce((a, p) => a + G.kinds[p.k].area, 0)
  // CPP-D-132 a: run only where a gain is possible: 2+ plates (above) and the emptiest plate's pieces could fit the other plates'
  // free area (usable area less parts, EMPTY_FILL of it). Not a size skip: with less room than that no plate can go.
  {
    const usable = (it: Inst) => (it.g.L - 2 * it.g.e) * (it.g.W - 2 * it.g.e)
    const order = insts.map((_, i) => i).sort((a, b) => net(insts[a].pieces) - net(insts[b].pieces) || a - b)
    const free = order.slice(1).reduce((a, i) => a + usable(insts[i]) - net(insts[i].pieces), 0)
    if (net(insts[order[0]].pieces) > EMPTY_FILL * free) return r
  }
  const steelOf = (it: Inst, ps: Piece[]) => {
    if (!ps.length) return 0
    if (!rule) return it.area
    const ext = { x1: Math.max(...ps.map(p => p.x + p.w)), y1: Math.max(...ps.map(p => p.y + p.h)) }
    meter.work += ps.length
    return it.area - twoCuts(it.row.lengthMm, it.row.widthMm, ext, rule, r.kerfMm).areaMm2
  }
  const check = (it: Inst, ps: Piece[]): boolean => {
    const { L, W, e } = it.g
    for (const p of ps) if (p.x < e - EPS || p.y < e - EPS || p.x + p.w > L - e + EPS || p.y + p.h > W - e + EPS) return false
    const items = ps.map(p => ({ m: G.kinds[p.k].mark, x0: p.x, y0: p.y, x1: p.x + p.w, y1: p.y + p.h, poly: () => G.polyAbs(p) }))
    meter.work += ps.length
    return outlineClash(items, gap, meter) == null
  }
  const area = (k: number) => G.kinds[k].area
  const byArea = (a: number, b: number) => area(b) - area(a) || markKey(G.kinds[a].mark).localeCompare(markKey(G.kinds[b].mark), 'en', { numeric: true }) || a - b

  /** One attempt on host h: keep `keep`, put `ruined` + `pool` back. ok only when every ruined piece is placed again. */
  const attempt = (it: Inst, keep: Piece[], ruined: Piece[], pool: Piece[], seed: number, lim?: { x: number; y: number }) => {
    const entries = [...ruined.map(p => ({ k: p.k, src: p, own: true })), ...pool.map(p => ({ k: p.k, src: p, own: false }))]
    let key = entries.map(en => area(en.k))
    if (seed) { const rnd = mulberry(seed); key = key.map(v => v * (0.6 + 0.8 * rnd())) }
    const idx = entries.map((_, i) => i).sort((a, b) => key[b] - key[a] || byArea(entries[a].k, entries[b].k) || a - b)
    const pack = new Pack(G, it.g, keep, lim?.x ?? Infinity, lim?.y ?? Infinity)
    const res = pack.run(idx.map(i => entries[i].k), () => !over(), over)
    const placedPos = new Map<number, Piece>() // entry index -> new piece
    idx.forEach((ei, pos) => { const pp = res.placed.get(pos); if (pp) placedPos.set(ei, pp) })
    const lostOwn = entries.some((en, ei) => en.own && !placedPos.has(ei))
    const moved = new Set<Piece>()
    const newPieces = [...keep]
    entries.forEach((en, ei) => { const pp = placedPos.get(ei); if (pp) { newPieces.push(pp); if (!en.own) moved.add(en.src) } })
    return { ok: !lostOwn && moved.size > 0, pieces: newPieces, moved }
  }

  /** move as many pieces of `pool` as fit into the hosts (fill gaps, then ruin-and-recreate); nothing is committed */
  const movePool = async (pool: Piece[], hosts: number[], light = false, base?: Map<number, Piece[]>, limit?: Map<number, { x: number; y: number }>) => {
    const next = new Map<number, Piece[]>()
    for (const h of hosts) {
      if (!pool.length || over()) break
      const it = insts[h]
      let cur = base?.get(h) ?? it.pieces
      const tries: { kind: 'fill' | 'big' | 'win'; frac?: number; seed: number; it?: number }[] = light
        ? [{ kind: 'fill', seed: 0 }, ...Array.from({ length: LIGHT_WINS }, (_, i) => ({ kind: 'win' as const, seed: 201 + i, it: i }))]
        : [
            { kind: 'fill', seed: 0 },
            ...BIG_KEEP.map(frac => ({ kind: 'big' as const, frac, seed: 0 })),
            ...BIG_KEEP.map((frac, i) => ({ kind: 'big' as const, frac, seed: 11 + i })),
            ...Array.from({ length: WIN_ITERS }, (_, i) => ({ kind: 'win' as const, seed: 101 + i, it: i })),
          ]
      for (const t of tries) {
        if (!pool.length || over()) break
        let keep: Piece[]
        let ruined: Piece[]
        if (t.kind === 'fill') { keep = cur; ruined = [] }
        else if (t.kind === 'big') {
          const sorted = [...cur].sort((a, b) => byArea(a.k, b.k))
          const tot = net(cur)
          let cum = 0
          keep = []
          ruined = []
          for (const p of sorted) { if (cum < t.frac! * tot) { keep.push(p); cum += area(p.k) } else ruined.push(p) }
        } else {
          const { L, e } = it.g
          const n = cur.length + pool.length
          const win = Math.max(400, Math.min(2500, (L * 22) / Math.max(1, n)))
          const x0 = e + ((t.it! * 0.6180339887) % 1) * Math.max(1, L - 2 * e - win)
          keep = []
          ruined = []
          for (const p of cur) { const cx = p.x + p.w / 2; (cx >= x0 && cx < x0 + win ? ruined : keep).push(p) }
        }
        const a = attempt(it, keep, ruined, pool, t.seed, limit?.get(h))
        if (a.ok && check(it, a.pieces)) {
          cur = a.pieces
          pool = pool.filter(p => !a.moved.has(p))
          next.set(h, cur)
        }
        await tick()
      }
    }
    return { next, rest: pool }
  }
  const commit = (P: Inst, rest: Piece[], next: Map<number, Piece[]>) => {
    for (const [h, ps] of next) { insts[h].pieces = ps; insts[h].touched = true }
    P.pieces = rest
    P.touched = true
    if (!rest.length) P.alive = false
  }
  const steelGain = (P: Inst, rest: Piece[], next: Map<number, Piece[]>) => {
    const before = steelOf(P, P.pieces) + [...next.keys()].reduce((a, h) => a + steelOf(insts[h], insts[h].pieces), 0)
    const after = steelOf(P, rest) + [...next].reduce((a, [h, ps]) => a + steelOf(insts[h], ps), 0)
    return before - after
  }

  /**
   * Plate pi: (1) empty it into the others (an emptied plate is removed); (2) else keep a partial move that lowers the steel used;
   * (3) else shrink it: move its tail pieces (furthest along the length) so its cut-off remnant grows, kept only when every
   * tail piece moved and the steel used falls.
   */
  const tryEmpty = async (pi: number): Promise<boolean> => {
    const P = insts[pi]
    const hosts = insts.map((_, i) => i).filter(i => i !== pi && insts[i].alive)
      .sort((a, b) => (insts[b].area - net(insts[b].pieces)) - (insts[a].area - net(insts[a].pieces)) || a - b)
    // (1)-(2) only when the hosts' free area could take the plate's pieces (usable area minus net, EMPTY_FILL of it)
    const free = hosts.reduce((a, h) => { const g = insts[h].g; return a + (g.L - 2 * g.e) * (g.W - 2 * g.e) - net(insts[h].pieces) }, 0)
    if (net(P.pieces) <= EMPTY_FILL * free) {
      const full = await movePool([...P.pieces], hosts)
      if (full.next.size && !full.rest.length) { commit(P, [], full.next); return true }
      if (full.next.size && steelGain(P, full.rest, full.next) > 1) { commit(P, full.rest, full.next); return true }
    }
    // (3) shrink from the far end, along the length (x) or the width (y): the pieces that reach the last band go into the gaps of
    // this plate below the new end first, then into the other plates; kept when every band piece moved and the steel used does
    // not rise (the plate's own end moved in, so its cut-off remnant grows or stays), then the next band
    let changed = false
    let moved = true
    while (moved && !over() && P.pieces.length > 1) {
      moved = false
      for (const axis of ['y', 'x'] as const) {
        if (over()) break
        const end = (p: Piece) => (axis === 'x' ? p.x + p.w : p.y + p.h)
        const ext = Math.max(...P.pieces.map(end))
        const band = P.pieces.filter(p => end(p) > ext - SHRINK_BAND_MM)
        if (band.length >= P.pieces.length) continue
        const rest = P.pieces.filter(p => !band.includes(p))
        // hold every block: this plate inside its new end, every other plate inside its current part extent (its gaps only)
        const extOf = (ps: Piece[]) => ({ x: Math.max(...ps.map(p => p.x + p.w)), y: Math.max(...ps.map(p => p.y + p.h)) })
        const own = extOf(P.pieces)
        const lims = new Map<number, { x: number; y: number }>(hosts.map(h => [h, extOf(insts[h].pieces)]))
        lims.set(pi, axis === 'x' ? { x: ext - SHRINK_BAND_MM, y: own.y } : { x: own.x, y: ext - SHRINK_BAND_MM })
        const m = await movePool(band, [pi, ...hosts], true, new Map([[pi, rest]]), lims)
        if (m.rest.length) continue
        const mine = m.next.get(pi) ?? rest
        const others = new Map([...m.next].filter(([h]) => h !== pi))
        const before = steelOf(P, P.pieces) + [...others.keys()].reduce((a, h) => a + steelOf(insts[h], insts[h].pieces), 0)
        const after = steelOf(P, mine) + [...others].reduce((a, [h, ps]) => a + steelOf(insts[h], ps), 0)
        if (after > before + 1) continue
        commit(P, mine, others)
        changed = moved = true
        break
      }
    }
    // (4) re-pack the whole plate by real shape inside a smaller block (one band less along y, then x), seeded orders
    for (const axis of ['y', 'x'] as const) {
      for (const seed of REPACK_SEEDS) {
        if (over() || P.pieces.length < 2) break
        const own = { x: Math.max(...P.pieces.map(p => p.x + p.w)), y: Math.max(...P.pieces.map(p => p.y + p.h)) }
        const lim = axis === 'x' ? { x: own.x - SHRINK_BAND_MM, y: own.y } : { x: own.x, y: own.y - SHRINK_BAND_MM }
        const a = attempt(P, [], P.pieces, [], seed, lim)
        await tick()
        if (a.pieces.length !== P.pieces.length || !check(P, a.pieces)) continue
        if (steelOf(P, a.pieces) > steelOf(P, P.pieces) + 1) continue
        commit(P, a.pieces, new Map())
        changed = true
      }
    }
    if (changed) return true
    return false
  }

  const failed = new Set<number>()
  let changed = true
  while (changed && !over()) {
    changed = false
    const order = insts.map((_, i) => i).filter(i => insts[i].alive && !failed.has(i)).sort((a, b) => net(insts[a].pieces) - net(insts[b].pieces) || a - b)
    if (insts.filter(x => x.alive).length < 2) break
    for (const pi of order) {
      if (over()) break
      if (await tryEmpty(pi)) { changed = true; failed.clear(); break }
      failed.add(pi)
    }
  }
  if (!insts.some(x => x.touched)) return r

  // every piece exactly once
  const count = (list: { mark: string }[]) => { const m = new Map<string, number>(); for (const q of list) m.set(q.mark, (m.get(q.mark) ?? 0) + 1); return m }
  const before = new Map<string, number>()
  for (const row of r.plates) if (!row.remnant && !row.added) for (const q of row.placements) before.set(q.mark, (before.get(q.mark) ?? 0) + row.repeat)
  const now = count(insts.flatMap(it => it.pieces.map(p => ({ mark: G.kinds[p.k].mark }))))
  if (now.size !== before.size || [...before].some(([m, n]) => now.get(m) !== n)) { console.warn('[cp-plate-test] shape pass lost or added a piece, box plan kept'); return r }
  for (const it of insts) if (it.touched && it.alive && !check(it, it.pieces)) { console.warn('[cp-plate-test] shape pass plate failed the outline check, box plan kept'); return r }

  return rebuild(r, G, insts, keepRows, rule)
}

function rebuild(r: PlateNestResult, G: Group, insts: Inst[], keepRows: NestPlate[], rule: RemnantRule | undefined): PlateNestResult {
  const byKey = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })
  const rows = new Map<string, NestPlate & { fill: number }>()
  for (const it of insts) {
    if (!it.alive) continue
    if (!it.touched) {
      const key = `orig|${it.row.no}`
      const had = rows.get(key)
      if (had) had.repeat++
      else rows.set(key, { ...it.row, repeat: 1, fill: it.row.netAreaM2 / it.row.plateAreaM2 })
      continue
    }
    const pieces = [...it.pieces].sort((a, b) => a.x - b.x || a.y - b.y)
    const placements: Placement[] = pieces.map(p => {
      const kd = G.kinds[p.k]
      return { mark: kd.mark, x: round(p.x, 4), y: round(p.y, 4), rotation: p.rot, ...(kd.paired ? { paired: true as const } : {}), ...(p.box ? { box: p.box } : {}) }
    })
    const pcs = new Map<string, number>()
    for (const q of placements) pcs.set(q.mark, (pcs.get(q.mark) ?? 0) + 1)
    const netM2 = [...pcs].reduce((a, [m, n]) => a + n * G.result.parts.find(p => p.mark === m)!.netAreaM2, 0)
    const areaM2 = (it.row.widthMm * it.row.lengthMm) / 1e6
    const usedX = Math.max(...pieces.map(p => p.x + p.w))
    const key = `${it.row.widthMm}x${it.row.lengthMm}|${placements.map(p => `${p.mark}@${p.x},${p.y},${p.rotation}${p.paired ? 'p' : ''}`).join(';')}`
    const had = rows.get(key)
    if (had) { had.repeat++; continue }
    const row: NestPlate & { fill: number } = {
      no: 0,
      widthMm: it.row.widthMm,
      lengthMm: it.row.lengthMm,
      ...(it.row.marginMm != null ? { marginMm: it.row.marginMm } : {}),
      repeat: 1,
      pieces: placements.length,
      plateAreaM2: round(areaM2, 6),
      netAreaM2: round(netM2, 6),
      nestingPct: round((netM2 / areaM2) * 100, 2),
      usedLengthMm: round(usedX + it.g.e, 2),
      marks: [...pcs].sort((a, b) => byKey(markKey(a[0]), markKey(b[0]))).map(([mark, n]) => ({ mark, pcs: n })),
      placements,
      shaped: true,
      fill: netM2 / areaM2,
    }
    rows.set(key, row)
  }
  const stockRows = [...rows.entries()].sort(([ka, a], [kb, b]) => b.plateAreaM2 - a.plateAreaM2 || b.fill - a.fill || byKey(ka, kb)).map(([, { fill: _f, ...p }]) => p)
  if (rule) for (const p of stockRows) if (p.shaped) p.leftover = cutLeftover(p, r, rule)
  const remRows = keepRows.filter(p => p.remnant)
  const addedRows = keepRows.filter(p => !p.remnant)
  const plates = [...remRows, ...stockRows, ...addedRows].map((p, i) => ({ ...p, no: i + 1 }))
  const plateArea = plates.reduce((a, p) => a + p.plateAreaM2 * p.repeat, 0)
  const netArea = plates.reduce((a, p) => a + p.netAreaM2 * p.repeat, 0)
  const mix = new Map<string, { widthMm: number; lengthMm: number; plates: number }>()
  let remnantPlates = 0
  for (const p of plates) {
    if (p.remnant) { remnantPlates += p.repeat; continue }
    const k = `${p.widthMm}x${p.lengthMm}`
    const m = mix.get(k) ?? { widthMm: p.widthMm, lengthMm: p.lengthMm, plates: 0 }
    m.plates += p.repeat
    mix.set(k, m)
  }
  return {
    ...r,
    plates,
    totals: {
      plates: plates.reduce((a, p) => a + p.repeat, 0),
      pieces: plates.reduce((a, p) => a + p.pieces * p.repeat, 0),
      plateAreaM2: round(plateArea, 6),
      netAreaM2: round(netArea, 6),
      nestingPct: plateArea ? round((netArea / plateArea) * 100, 2) : 0,
      stockMix: [...mix.values()].sort((a, b) => b.widthMm * b.lengthMm - a.widthMm * a.lengthMm),
      ...(remnantPlates ? { remnantPlates } : {}),
    },
  }
}
