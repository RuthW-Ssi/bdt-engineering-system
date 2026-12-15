import { Box, boxOf, markKey, round, V } from './nc-plate'
import { beamPack } from './plate-beam'
import { clear, pairOf, PAIR_MIN_WASTE } from './plate-pair'
import { columnPack } from './plate-columns'
import { cutLeftover, steelUsedM2, twoCuts } from './plate-cut'
import { KG_PER_M2_PER_MM, MIN_REMNANT_AREA_M2, partFeet, plateLeftover, PlateLeftover, RemnantRule } from './plate-remnant'
import { turnLoop } from './plate-turn'
import { outlineClash, pieceShape, shapePass } from './plate-shape'
import { BlockPiece, discOf, notchBlock, notchesOf, sameNotch } from './plate-notch'

// CP-Plate-Test nesting, first version (CPP-ST-004, 2026-12-01). Each part is placed by its outer bounding box, so a
// correct, checkable plan exists before true-shape nesting. Our own MaxRects packer (best short side fit), a search over
// plate sizes for the least total plate area, then fewer plates (CPP-D-101 b, CPP-D-03), turns of 0 / 90 only for a box (180 / 270 give the same
// footprint; the type allows all four, CPP-D-04), and a result check (assertResult) before anything goes out.
// CPP-ST-053: for groups of at most 300 pieces a beam-search packer adds one more phase 1 candidate; the same plate rule chooses.
// Kerf is added between parts AND at the plate edge (CPP-D-19 b): edge gap = margin + kerf, part gap = spacing + kerf.
//
// Coordinates (for the 2D view): plate origin = lower-left corner, x along the plate length, y along its width, mm.
// A placement { x, y, rotation } = turn the NC1 outline counter-clockwise by rotation, then move it so that its turned
// box's lower-left corner sits at (x, y). parts[].box is each part's box in NC1 coordinates.

// marginMm: this size's own edge margin (CPP-ST-039, CPP-D-48 a); absent = the input's marginMm
export interface NestStock { widthMm: number; lengthMm: number; marginMm?: number }
export interface NestPart { mark: string; qty: number; netAreaM2: number; outer: V[] }
export interface NestInput {
  grade: string | null
  thicknessMm: number
  spacingMm: number
  marginMm: number
  kerfMm: number
  stock: NestStock[]
  parts: NestPart[]
  /** CPP-ST-033: the remnant rule; when set, each plate row carries its `leftover`, and mode parts-offcut needs it */
  remnant?: RemnantRule
  /** CPP-ST-059 (CPP-D-110, D-117 a, D-120 a): sizes a mark that fits no checked size may be added on (suggested stock + sizes used before; other marks may then sit there too); never counted as checked sizes. Per-size margin is ignored. */
  suggestedStock?: NestStock[]
  /** CPP-ST-057 (CPP-D-112 a): remnants picked from the register; used before any stock plate. The sent size and count are trusted (nothing is read or reserved). */
  remnantStock?: NestRemnant[]
}
export interface NestRemnant { id: number; offcutNo: string; widthMm: number; lengthMm: number; count: number }
export type Rotation = 0 | 90 | 180 | 270
export type { Box }
export { boxOf }
/**
 * paired (CPP-ST-048): one of the two pieces of a pair. Take the outline as sent, turn it by parts[].pair.turnDeg (same maths and
 * 4 dp rounding as plate-turn turnLoop), use parts[].pair.box as its box, then the usual quarter rotation and (x, y).
 */
export interface Placement {
  mark: string
  x: number
  y: number
  /** degrees counter-clockwise; the box plan uses 0 / 90 / 180 / 270, the shape pass (plate-shape.ts) any angle */
  rotation: number
  paired?: true
  /** only for an angle that is not a right angle: the box of the turned outline (turnLoop by rotation, 4 dp); (x, y) is its lower-left corner */
  box?: Box
}
/** One row per layout. pieces, plateAreaM2, netAreaM2, marks and placements are for ONE plate; repeat = how many plates have it. */
export interface NestPlate {
  no: number
  widthMm: number
  lengthMm: number
  repeat: number
  pieces: number
  plateAreaM2: number
  netAreaM2: number
  nestingPct: number
  /** only when this size carried its own edge margin (CPP-ST-039); else the result's marginMm holds */
  marginMm?: number
  usedLengthMm: number // furthest part edge + margin + kerf: the legacy "Nesting Dim" length
  marks: { mark: string; pcs: number }[]
  placements: Placement[]
  /** CPP-ST-033: remnants, cut lines and scrap of ONE plate; only when the request carried the remnant rule */
  leftover?: PlateLeftover
  /** CPP-ST-057: this plate is cut from a register remnant (not a stock plate) */
  remnant?: { id: number; offcutNo: string }
  /** CPP-ST-059: this plate is on a size that was added for marks too big for every checked size */
  added?: true
  /** true-shape pass (plate-shape.ts): pieces placed by their real outlines; boxes may overlap, the outlines are checked */
  shaped?: true
}
export interface TooBig { mark: string; qty: number; sizeX: number; sizeY: number; tried: NestStock[] }
export interface PlateNestResult {
  grade: string | null
  thicknessMm: number
  spacingMm: number
  marginMm: number
  kerfMm: number
  /** pair: only for a mark that has a paired piece in the final plan (CPP-ST-048) */
  parts: { mark: string; qty: number; netAreaM2: number; box: Box; pair?: { turnDeg: number; box: Box } }[]
  plates: NestPlate[]
  totals: { plates: number; pieces: number; plateAreaM2: number; netAreaM2: number; nestingPct: number; stockMix: { widthMm: number; lengthMm: number; plates: number }[]; /** CPP-ST-057: plates cut from register remnants (counted in plates); only when one is used; stockMix lists stock sizes only */ remnantPlates?: number }
  tooBig: TooBig[]
  /** pieces left off a partial plan (the time or work limit ran out before any full plan); empty otherwise */
  unplaced: { mark: string; qty: number }[]
  cutShort: boolean
  /** CPP-ST-059: sizes added for marks too big for every checked size (marks = those marks; D-120 a: other marks may sit on the plates too); present (maybe empty) only when the request carried suggestedStock */
  added?: { widthMm: number; lengthMm: number; marks: string[] }[]
  /** CPP-D-121 b: a longer suggested size that would let 180° pairs fit and use less steel (about steelSavedKg); never used in this plan, the user ticks it. Only when the request carried suggestedStock. */
  suggestion?: { widthMm: number; lengthMm: number; steelSavedKg: number }
}

/** Bad input (a 400). A failed result check is a plain Error (a 500), never a wrong plan. */
export class PlateNestError extends Error {}

const GRID = 100 // whole 0.01 mm units: spacing and margin hold exactly by construction, with no float slips
const up = (v: number) => Math.ceil(v * GRID - 1e-6)
const down = (v: number) => Math.floor(v * GRID + 1e-6)
const EPS = 1e-3 // mm, for the result check (outputs are rounded to 4 decimals)
// work units per group (free-rectangle tests, splits, sorts, per-kind bookkeeping); past it the remaining candidates are
// skipped. It, not SAFETY_MS, normally ends a long search. Re-measured for CPP-ST-036 (10,000 pcs, seeded synthetic groups,
// Apple M1, node 22, 2026-12-02): 500 marks x 20 pcs on 6 pilot sizes ~61 M (1.2-2.7 s); 1 mark x 10,000 pcs ~0.8 M;
// 500 tiny marks x 20 pcs on one 5,000 x 20,000 sheet ~188 M, so it is cut short at this budget after ~1.5 s.
export const WORK_BUDGET = 150_000_000
// CPP-ST-051 (CPP-D-97): work units of the 180 degree pair search for one group, on its own meter; never WORK_BUDGET. Research
// 2026-12-08: the heaviest group's pairing took 224 M units (0.3-0.5 s); these units are much cheaper than phase 1's.
export const PAIR_GROUP_CAP = 600_000_000
// Notch blocks (security review 2026-12-11): their own meter and cap, like PAIR_GROUP_CAP for pairOf, plus the request deadline. Units:
// clear() segment pairs, and for the notch scan 4 turns x outline points x box side (mm). Only the most promising kinds are tried.
export const BLOCK_GROUP_CAP = 100_000_000 // the heaviest real groups tried use 3-4 M (bangna-12 HY370 10 mm, 2026-12-11)
export const BLOCK_TOP_NOTCHED = 24 // notched kinds tried: most box waste (box - net area) first
export const BLOCK_TOP_DISCS = 8 // discs tried: largest box first, among the discs that fit some notch
// CPP-ST-045 (CPP-D-80 b): work units for the move search of one group, apart from phase 2's budget.
export const MOVE_BUDGET = 100_000_000 // calibrated 2026-12-04 on Apple M-series, node 22: scale case (a) of CPP-ST-036 (500 marks x 20 pcs, 6 sizes), move search ~1.0 s
// CPP-ST-053 (CPP-D-97): the beam packer is one more phase 1 candidate on groups of at most BEAM_MAX_PCS pieces. All values come from the
// research measurement of 2026-12-08; BEAM_BUDGET is its own work budget, BEAM_PLATE_CAP the cap of one plate's beam search.
const BEAM_MAX_PCS = 300
export const BEAM_BUDGET = 20_000_000
const BEAM_PLATE_CAP = 10_000_000
const BEAM_WIDTH = 5
const BEAM_BRANCH = 4
// CPP-ST-058 (CPP-D-110): own work budget of the compaction of the winning plan; improvement only, so running out keeps the best so far
// and does not set cutShort. Same size as BEAM_BUDGET.
export const COMPACT_BUDGET = 20_000_000
const SAFETY_MS = 60_000 // the only time-based exit, as in CP-Shape-Test
const MAX_FREE = 400 // free rectangles kept per plate (the smallest are dropped, deterministic)
const fmt = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })
/** The edge margin of one stock size: its own (CPP-ST-039), else the page value. */
const marginOf = (input: { marginMm: number }, s: NestStock) => s.marginMm ?? input.marginMm
const byKey = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })

// CPP-ST-048: a pair kind (qty = pairs) is one rectangle of two pieces. a, b = grid offsets of the two boxes inside it; base = index of the single kind.
interface PairShape { turnDeg: number; box: Box; a: { x: number; y: number }; b: { x: number; y: number } }
interface Kind { i: number; mark: string; key: string; qty: number; net: number; box: Box; w: number; h: number; pair?: PairShape; base?: number; pairAt?: number; block?: { pieces: BlockPiece[]; gain: number }; inBlocks?: { k: number; n: number }[] } // w, h: grid footprint at turn 0 (x, y)
interface Sheet { i: number; widthMm: number; lengthMm: number; marginMm?: number; remnant?: { id: number; offcutNo: string }; edge: number; area: number; L: number; W: number } // edge: margin + kerf of this size; L, W: usable grid + one gap
interface Rect { x: number; y: number; w: number; h: number }
interface Put { k: number; x: number; y: number; turned: boolean }
interface Layout { s: number; puts: Put[]; counts: number[]; repeat: number }
interface Ctx { kinds: Kind[]; G: number; work: number; counted: number } // counted: kinds in the per-pass work units (the plain run counts singles only, as before pairs existed)

const fitsOn = (k: Kind, s: Sheet, G: number) => (k.w + G <= s.L && k.h + G <= s.W) || (k.h + G <= s.L && k.w + G <= s.W)

/**
 * CPP-ST-033: how a piece picks its free rectangle. bssf = best short side fit (Most parts, unchanged); left = least x + w,
 * then y (packs toward x = 0, the strip opens at the far end); bottom = least y + h, then x (packs toward y = 0).
 */
type PackRule = 'bssf' | 'left' | 'bottom' | 'beam' // beam only in the phase 1 beam candidate (PACK_RULES stays the three)
const PACK_RULES: PackRule[] = ['bssf', 'left', 'bottom']
const TURN_MODES: (0 | 90 | undefined)[] = [undefined, 0, 90] // free turn (as before), every piece 0°, every piece 90°; phase 1 (CPP-ST-049) and phase 2 both use them
const RANDOM_ORDERS = 8 // CPP-ST-049: seeded piece orders added to the 7 sort orders
const ORDER_SEED = 12345 // fixed, so the same input gives the same plan

/** Pack the remaining pieces (kind by kind, in order) onto one plate. MaxRects, best short side fit by default. */
function packPlate(ctx: Ctx, order: number[], remaining: number[], s: Sheet, rule: PackRule = 'bssf', turn?: 0 | 90): { puts: Put[]; counts: number[] } {
  const { kinds, G } = ctx
  if (rule === 'beam') {
    // CPP-ST-053: corner-forced beam search with roll-outs; piece order and turn mode do not apply
    const m = { work: 0 }
    const r = beamPack(kinds.map(k => ({ w: k.w + G, h: k.h + G, qty: 0 })), remaining, s.L, s.W, { width: BEAM_WIDTH, branch: BEAM_BRANCH, cap: BEAM_PLATE_CAP }, m)
    ctx.work += m.work
    return { puts: r.puts, counts: r.counts }
  }
  let free: Rect[] = s.L > 0 && s.W > 0 ? [{ x: 0, y: 0, w: s.L, h: s.W }] : []
  const puts: Put[] = []
  const counts = kinds.map(() => 0)
  const left = [...remaining]
  // smallest side still to come from position oi on (a kind's count only drops during its own turn, so one pass up front
  // gives the same value as a scan at each turn, in O(kinds) instead of O(kinds²))
  const minFrom: number[] = new Array(order.length + 1).fill(Infinity)
  for (let oi = order.length - 1; oi >= 0; oi--) {
    const k = kinds[order[oi]]
    minFrom[oi] = left[k.i] > 0 ? Math.min(minFrom[oi + 1], k.w + G, k.h + G) : minFrom[oi + 1]
  }
  ctx.work += 3 * ctx.counted // minFrom, counts, left
  for (let oi = 0; oi < order.length; oi++) {
    const k = kinds[order[oi]]
    // no free rectangle smaller than the smallest piece still to come can ever be used: drop it
    const minSide = minFrom[oi]
    ctx.work += free.length
    free = free.filter(f => f.w >= minSide && f.h >= minSide)
    while (left[k.i] > 0) {
      let best: { f: Rect; w: number; h: number; turned: boolean; s1: number; s2: number; s3: number } | null = null
      ctx.work += free.length
      for (const f of free) {
        for (const turned of k.w === k.h ? [false] : turn === 0 ? [false] : turn === 90 ? [true] : [false, true]) {
          const w = (turned ? k.h : k.w) + G
          const h = (turned ? k.w : k.h) + G
          if (w > f.w || h > f.h) continue
          if (rule !== 'bssf') {
            const k1 = rule === 'left' ? f.x + w : f.y + h
            const k2 = rule === 'left' ? f.y : f.x
            const k3 = turned ? 1 : 0
            if (!best || k1 < best.s1 || (k1 === best.s1 && (k2 < best.s2 || (k2 === best.s2 && k3 < best.s3)))) best = { f, w, h, turned, s1: k1, s2: k2, s3: k3 }
            continue
          }
          const a = Math.min(f.w - w, f.h - h)
          const b = Math.max(f.w - w, f.h - h)
          if (!best || a < best.s1 || (a === best.s1 && (b < best.s2 || (b === best.s2 && (f.y < best.f.y || (f.y === best.f.y && f.x < best.f.x))))))
            best = { f, w, h, turned, s1: a, s2: b, s3: 0 }
        }
      }
      if (!best) break
      const r = { x: best.f.x, y: best.f.y, w: best.w, h: best.h }
      puts.push({ k: k.i, x: r.x, y: r.y, turned: best.turned })
      counts[k.i]++
      left[k.i]--
      free = split(ctx, free, r)
    }
  }
  return { puts, counts }
}

function split(ctx: Ctx, free: Rect[], r: Rect): Rect[] {
  const keep: Rect[] = []
  const add: Rect[] = []
  for (const f of free) {
    if (r.x >= f.x + f.w || r.x + r.w <= f.x || r.y >= f.y + f.h || r.y + r.h <= f.y) { keep.push(f); continue }
    if (r.x > f.x) add.push({ x: f.x, y: f.y, w: r.x - f.x, h: f.h })
    if (r.x + r.w < f.x + f.w) add.push({ x: r.x + r.w, y: f.y, w: f.x + f.w - r.x - r.w, h: f.h })
    if (r.y > f.y) add.push({ x: f.x, y: f.y, w: f.w, h: r.y - f.y })
    if (r.y + r.h < f.y + f.h) add.push({ x: f.x, y: r.y + r.h, w: f.w, h: f.y + f.h - r.y - r.h })
  }
  // a new rectangle is a part of a cut one, so it can only be inside another new one or an old one (never the other way)
  const inside = (a: Rect, b: Rect) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h
  ctx.work += add.length * (add.length + keep.length)
  const out = [...keep]
  add.forEach((a, i) => {
    if (keep.some(b => inside(a, b))) return
    if (add.some((b, j) => j !== i && inside(a, b) && (!inside(b, a) || j < i))) return
    out.push(a)
  })
  if (out.length <= MAX_FREE) return out
  ctx.work += out.length * Math.ceil(Math.log2(out.length)) // the sort
  return out.sort((a, b) => b.w * b.h - a.w * a.h || a.y - b.y || a.x - b.x).slice(0, MAX_FREE)
}

// ponytail: rectangle step only, runs on the request thread and yields after every single plate packing; upgrade =
// worker_threads like mo-print-render.ts when true-shape nesting comes
const tick = () => new Promise<void>(res => setImmediate(res))

interface Stop { budget: number; endAt: number }
// with a plan in hand, the work budget (deterministic) or the deadline ends the search; without one only the deadline
// does, so the first candidate always finishes unless SAFETY_MS runs out (CPP-ST-004 AC8)
const overrun = (ctx: Ctx, stop: Stop, hasBest: boolean) => (hasBest && ctx.work > stop.budget) || Date.now() > stop.endAt
/** done = every piece placed. stopped = a limit ran out on the way (then done may be false). */
interface PlanRun { layouts: Layout[]; done: boolean; stopped: boolean; unfit?: true; before?: Layout[] } // unfit: a fixed turn mode left a piece that no size takes (CPP-ST-049), the try is skipped

/**
 * Plates for every remaining piece. sheet = one size for all, or null = mixed greedy (each plate: the size whose packing
 * gives the best net area / plate area; tie: the smaller plate, then stock order). A plate that the next step would pack
 * again exactly the same (every kind on it still has at least as many pieces left) becomes one layout with a repeat.
 * The limits are checked after every packing. When they run out: with a plan already in hand (hasBest) this candidate
 * is dropped (null); without one (only the deadline can stop it), the plates packed so far come back as a partial plan.
 */
async function plan(ctx: Ctx, order: number[], sheets: Sheet[], only: Sheet | null, stop: Stop, hasBest: boolean, qty: number[], rule: PackRule = 'bssf', turn?: 0 | 90): Promise<PlanRun | null> {
  const remaining = [...qty]
  const out: Layout[] = []
  const pool = only ? [only] : sheets
  while (remaining.some(v => v > 0)) {
    let best: { s: Sheet; puts: Put[]; counts: number[]; ratio: number } | null = null
    const packs: { counts: number[] }[] = []
    for (const s of pool) {
      const p = packPlate(ctx, order, remaining, s, rule, turn)
      packs.push(p)
      ctx.work += 2 * ctx.counted // ratio, repeat
      if (p.puts.length) {
        const ratio = p.counts.reduce((a, c, i) => a + c * ctx.kinds[i].net, 0) / s.area
        if (!best || ratio > best.ratio + 1e-12 || (Math.abs(ratio - best.ratio) <= 1e-12 && s.area < best.s.area)) best = { s, ...p, ratio }
      }
      await tick()
      if (overrun(ctx, stop, hasBest)) {
        if (hasBest) return null
        // the best plate of this step so far is a real plate (its counts are within what is left); once, not repeated
        if (best) out.push({ s: best.s.i, puts: best.puts, counts: best.counts, repeat: 1 })
        return { layouts: out, done: false, stopped: true }
      }
    }
    if (!best) {
      if (turn !== undefined) return { layouts: [], done: false, stopped: false, unfit: true } // a piece that fits only turned, and the mode forbids it
      throw new Error('CP-Plate-Test: a piece that fits a size was not placed') // fit is checked first
    }
    // every size packs the same again while each kind it placed has that many left: the choice cannot change
    let repeat = Infinity
    for (const p of packs) p.counts.forEach((c, i) => { if (c > 0) repeat = Math.min(repeat, Math.floor(remaining[i] / c)) })
    best.counts.forEach((c, i) => { remaining[i] -= c * repeat })
    out.push({ s: best.s.i, puts: best.puts, counts: best.counts, repeat })
  }
  // the last plate goes on the smallest size that holds all its pieces
  const pre = out.map(l => ({ ...l })) // CPP-ST-058: the plan before that step, kept as one more candidate when it was changed
  const last = out[out.length - 1]
  const lastArea = sheets[last.s].area
  for (const s of [...sheets].sort((a, b) => a.area - b.area || a.i - b.i)) {
    if (s.area >= lastArea) break
    const p = packPlate(ctx, order, last.counts, s, rule, turn)
    await tick()
    if (p.counts.every((c, i) => c === last.counts[i])) {
      if (last.repeat > 1) { last.repeat--; out.push({ s: s.i, puts: p.puts, counts: p.counts, repeat: 1 }) } else out[out.length - 1] = { s: s.i, puts: p.puts, counts: p.counts, repeat: 1 }
      break
    }
    if (overrun(ctx, stop, hasBest)) {
      if (hasBest) return null
      return { layouts: out, done: true, stopped: true } // complete, only not shrunk
    }
  }
  return { layouts: out, done: true, stopped: false, ...(out.some((l, i) => pre[i] === undefined || l.s !== pre[i].s || l.repeat !== pre[i].repeat) || out.length !== pre.length ? { before: pre } : {}) }
}

const planArea = (sheets: Sheet[], l: Layout[]) => l.reduce((a, x) => a + sheets[x.s].area * x.repeat, 0)
const planPlates = (l: Layout[]) => l.reduce((a, x) => a + x.repeat, 0)
const planSizes = (l: Layout[]) => new Set(l.map(x => x.s)).size

// --- CPP-ST-058: phase 1 as a callable search, the extent of a layout, steel used ----------------------------------------------

type Try = { order: number[]; rule: PackRule; turn?: 0 | 90 }
/** CPP-D-118 b: candidates whose steel used is within this share of the least steel used count as equal in steel; the one with fewer plates wins. */
export const STEEL_TIE = 0.02
/** State of a stock search; stockSearch updates it. cands only in mode parts-offcut. */
interface Search {
  bestScore: number[] | null; bestPlan: Layout[]; bestQ: number[]; partial: boolean; cutShort: boolean; cands: { layouts: Layout[]; area: number; plates: number }[]
  /** CPP-D-118 b (Most parts with a remnant rule): the candidates within STEEL_TIE of the least steel used so far, in candidate order */
  pool: { score: number[]; layouts: Layout[]; q: number[] }[]
}
/** rule: the remnant rule; with it a plan is scored by steel used, without it by plate area (so the reply is today's). */
/** offset = steel used (mm²) of the plates fixed on remnant sheets, the same for every candidate: it counts in the 2 % band (CPP-D-118 b, remnants + stock as one plan) */
interface SearchEnv { ctx: Ctx; sheets: Sheet[]; kinds: Kind[]; mode: 'most-parts' | 'parts-offcut'; rule?: RemnantRule; kerfMm: number; offset?: number }

/**
 * The part extent of one layout in the plate frame (mm): the furthest x and y edge of any piece, the same box maths as layoutRow.
 * Works on any sheet of `sheets` (a layout's `s` is an index into `sheets`, never into the stock list).
 */
export function extentOf(sheets: Sheet[], kinds: Kind[], l: Layout): { x1: number; y1: number } {
  const edge = sheets[l.s].edge
  let usedX = 0
  let usedY = 0
  for (const p of l.puts) {
    const k = kinds[p.k]
    if (!k.pair) {
      usedX = Math.max(usedX, edge + p.x / GRID + (p.turned ? k.box.sizeY : k.box.sizeX))
      usedY = Math.max(usedY, edge + p.y / GRID + (p.turned ? k.box.sizeX : k.box.sizeY))
      continue
    }
    const { box: pb, a, b } = k.pair
    for (const [off, base] of [[a, 0], [b, 180]] as const) {
      const rotation = (p.turned ? base + 90 : base) as Rotation
      const x = p.turned ? edge + (p.x + k.h - off.y) / GRID - pb.sizeY : edge + (p.x + off.x) / GRID
      const y = p.turned ? edge + (p.y + off.x) / GRID : edge + (p.y + off.y) / GRID
      usedX = Math.max(usedX, x + (rotation % 180 === 0 ? pb.sizeX : pb.sizeY))
      usedY = Math.max(usedY, y + (rotation % 180 === 0 ? pb.sizeY : pb.sizeX))
    }
  }
  return { x1: usedX, y1: usedY }
}

/** [steel used mm² (plate area, or with a rule plate area less the rectangular remnants of the 2 cuts), plates, sizes] of the layouts given. */
function searchScore(env: SearchEnv, p: Layout[]): number[] {
  const { sheets, kinds, rule, kerfMm } = env
  const steel = rule ? p.reduce((a, l) => a + l.repeat * (sheets[l.s].area - twoCuts(sheets[l.s].lengthMm, sheets[l.s].widthMm, extentOf(sheets, kinds, l), rule, kerfMm).areaMm2), 0) : planArea(sheets, p)
  return [steel, planPlates(p), planSizes(p)]
}

/**
 * Phase 1: every try x every size (and the mixed greedy) for the quantities q, on the sheets given. The score counts only the layouts
 * of this search (stock plates; CPP-ST-057 may append remnant sheets after them). false = the search must stop (a limit ran out, or no
 * plan to compare with is complete). The score work is not added to ctx.work, so the budget stops at the same candidate as without it.
 */
export async function stockSearch(env: SearchEnv, S: Search, q: number[], list: Try[], st: Stop): Promise<boolean> {
  const { ctx, sheets, kinds } = env
  for (const { order, rule, turn } of list) {
    for (const only of [...sheets, null]) {
      if (only && !kinds.every(k => q[k.i] === 0 || fitsOn(k, only, ctx.G))) continue
      if (S.bestScore && overrun(ctx, st, true)) return false
      const run = await plan(ctx, order, sheets, only, st, !!S.bestScore, q, rule, turn)
      if (!run) return false
      if (run.unfit) continue
      if (run.stopped) S.cutShort = true
      if (!run.done) { S.bestPlan = run.layouts; S.partial = true; return false } // no plan before this one: the partial plan is all there is
      // CPP-ST-058: with a rule, the plan before the last plate moved to a smaller size is a candidate too (a bigger plate can leave a remnant)
      for (const p of env.rule && run.before ? [run.layouts, run.before] : [run.layouts]) {
        const score = searchScore(env, p)
        if (env.mode === 'parts-offcut') S.cands.push({ layouts: p, area: planArea(sheets, p), plates: score[1] })
        if (env.mode === 'most-parts' && env.rule) {
          // CPP-D-118 b: steel used stays the metric, but among the candidates within STEEL_TIE of the least steel used (remnant sheets
          // counted with the stock plates) the one with fewer plates wins; then least steel used, fewer sizes, the earlier candidate.
          // The band hangs off the least steel used, so the choice does not depend on the order the candidates come in.
          S.pool.push({ score, layouts: p, q })
          const off = env.offset ?? 0
          const least = Math.min(...S.pool.map(c => c.score[0])) + off
          S.pool = S.pool.filter(c => c.score[0] + off <= least * (1 + STEEL_TIE) + 1e-6)
          let win = S.pool[0]
          for (const c of S.pool) if (c.score[1] < win.score[1] || (c.score[1] === win.score[1] && (c.score[0] < win.score[0] - 1e-6 || (Math.abs(c.score[0] - win.score[0]) <= 1e-6 && c.score[2] < win.score[2])))) win = c
          S.bestScore = win.score; S.bestPlan = win.layouts; S.bestQ = win.q
          continue
        }
        // least steel used (without a rule: plate area); tie: fewer plates (repeats counted); then fewer sizes; then candidate order (CPP-D-101 b, CPP-D-112, CPP-D-03)
        const bs = S.bestScore
        const better = !bs || score[0] < bs[0] - 1e-6 || (Math.abs(score[0] - bs[0]) <= 1e-6 && (score[1] < bs[1] || (score[1] === bs[1] && score[2] < bs[2])))
        if (better) { S.bestScore = score; S.bestPlan = p; S.bestQ = q }
      }
    }
  }
  return true
}

type NestOpts = { budget?: number; moveBudget?: number; deadline?: number; pairCap?: number; blockCap?: number; shapeBudget?: number; mode?: 'most-parts' | 'parts-offcut'; noBlocks?: boolean }
const norm = (s: NestStock): NestStock => ({ widthMm: Math.min(s.widthMm, s.lengthMm), lengthMm: Math.max(s.widthMm, s.lengthMm) })
const sizeKey = (s: { widthMm: number; lengthMm: number }) => `${s.widthMm}x${s.lengthMm}`

/** [steel used (m²; Most parts: plate area less the kept remnants, mode 2: plate area), plates, sizes] of a whole result: remnant plates and stock plates as one plan. */
function resultScore(r: PlateNestResult, mode: 'most-parts' | 'parts-offcut'): number[] {
  const steel = mode === 'most-parts' ? r.plates.reduce((a, p) => a + p.repeat * steelUsedM2(p), 0) : r.totals.plateAreaM2
  return [steel, r.totals.plates, new Set(r.plates.filter(p => !p.remnant).map(sizeKey)).size]
}
/**
 * CPP-D-118 b: the index of the best score. Candidates within `tol` of the least steel used are equal in steel: fewest plates, then
 * least steel used, then fewer sizes, then the earlier candidate. tol 0 = least steel used, then plates, then sizes, then earlier.
 */
export function pickScore(scores: number[][], tol: number): number {
  const least = Math.min(...scores.map(x => x[0]))
  let win = -1
  scores.forEach((x, i) => {
    if (x[0] > least * (1 + tol) + 1e-6) return
    if (win < 0) { win = i; return }
    const w = scores[win]
    if (x[1] < w[1] || (x[1] === w[1] && (x[0] < w[0] - 1e-6 || (Math.abs(x[0] - w[0]) <= 1e-6 && x[2] < w[2])))) win = i
  })
  return win
}

/** One shared deadline for every nestCore call of one nestPlates call: the caller's, else now + SAFETY_MS */
export const withDeadline = (opts: NestOpts, now: number): NestOpts => ({ ...opts, deadline: opts.deadline ?? now + SAFETY_MS })

/** Compaction order: the layout with the most free area first, ties by index */
export const compactOrder = (free: number[]): number[] => free.map((_, j) => j).sort((x, y) => free[y] - free[x] || x - y)

/**
 * CPP-ST-059 (CPP-D-110, D-117 a, D-120 a): nest with the checked stock; every mark that fits no checked size goes on the smallest size of
 * `suggestedStock` it fits (least area, then shorter, then narrower), so several added sizes may come up in one group. Two plans are tried:
 * (i) the too-big marks alone on the added sizes, nested apart from the checked-size run; (ii) one run on the checked sizes plus the added
 * sizes, where other marks may sit on added plates too. The one with less steel used stays (D-118 b band, then the earlier = (i)). A mark
 * that fits no suggested size either stays in tooBig.
 * CPP-D-121 b: one more probe run (Most parts only): the smallest longer suggested size is tried; when it lowers the steel used and
 * pairs sit on it, the reply carries `suggestion`. It is never used in the plan.
 */
export async function nestPlates(input: NestInput, opts: NestOpts = {}): Promise<PlateNestResult> {
  opts = withDeadline(opts, Date.now())
  const r = await nestBoxPlan(input, opts)
  if ((opts.mode ?? 'most-parts') !== 'most-parts') return r
  // true-shape consolidation (2026-12-09): Most parts only; returns r itself when nothing improves or a check fails
  const shaped = await shapePass(input, r, { deadline: opts.deadline, budget: opts.shapeBudget }) // shapeBudget: specs pass a small one
  if (shaped === r) return r
  try { assertResult(input, shaped, 'most-parts') } catch (e) { console.warn(`[cp-plate-test] shape pass result failed the check, box plan kept: ${(e as Error).message}`); return r }
  return shaped
}

async function nestBoxPlan(input: NestInput, opts: NestOpts = {}): Promise<PlateNestResult> {
  // audit 2026-12-09: one deadline for every nestCore call (r1, r2, rC, the probe), unless the caller gave one
  opts = withDeadline(opts, Date.now())
  const { suggestedStock, ...base } = input
  const r1 = await nestCore(base, opts)
  if (!suggestedStock) return r1
  const mode = opts.mode ?? 'most-parts'
  const tol = mode === 'most-parts' && base.remnant ? STEEL_TIE : 0
  const checked = new Set(base.stock.map(s => sizeKey(norm(s))))
  const seen = new Set<string>()
  const sugg = suggestedStock.map(norm).filter(s => { const k = sizeKey(s); if (checked.has(k) || seen.has(k)) return false; seen.add(k); return true })
    .sort((a, b) => a.widthMm * a.lengthMm - b.widthMm * b.lengthMm || a.lengthMm - b.lengthMm || a.widthMm - b.widthMm)
  const G = up(base.spacingMm + base.kerfMm)
  const grid = sugg.map(s => { const e = base.marginMm + base.kerfMm; return { s, L: down(s.lengthMm - 2 * e) + G, W: down(s.widthMm - 2 * e) + G } })
  const need = new Map<string, NestStock>() // mark -> smallest suggested size it fits
  for (const t of r1.tooBig) {
    const part = base.parts.find(p => p.mark === t.mark)!
    const b = boxOf(part.outer)
    const w = up(b.sizeX)
    const h = up(b.sizeY)
    const hit = grid.find(x => (w + G <= x.L && h + G <= x.W) || (h + G <= x.L && w + G <= x.W)) // grid is sorted smallest first
    if (hit) need.set(t.mark, hit.s)
  }
  const addedStock = [...new Map([...need.values()].map(s => [sizeKey(s), s])).values()]
  const { remnantStock: _rs, ...baseNoRem } = base // register remnants were used in the checked run only
  const sizeOrder = (a: { widthMm: number; lengthMm: number }, b: { widthMm: number; lengthMm: number }) => a.widthMm * a.lengthMm - b.widthMm * b.lengthMm || a.lengthMm - b.lengthMm || a.widthMm - b.widthMm
  /** the plates on a size that is not checked and not a remnant carry the Added flag; the rows list the sizes with their marks */
  const flagAdded = (r: PlateNestResult): PlateNestResult => {
    const plates = r.plates.map(p => (!p.remnant && !checked.has(sizeKey(p)) ? { ...p, added: true as const } : p))
    const rows = new Map<string, { widthMm: number; lengthMm: number; marks: Set<string> }>()
    for (const p of plates) {
      if (!p.added) continue
      const row = rows.get(sizeKey(p)) ?? { widthMm: p.widthMm, lengthMm: p.lengthMm, marks: new Set<string>() }
      for (const m of p.marks) if (need.has(m.mark)) row.marks.add(m.mark) // the row names the marks that are too big for every checked size
      rows.set(sizeKey(p), row)
    }
    return { ...r, plates, added: [...rows.values()].filter(a => a.marks.size).map(a => ({ widthMm: a.widthMm, lengthMm: a.lengthMm, marks: [...a.marks].sort(byKey) })).sort(sizeOrder) }
  }
  const triedAll = [...(r1.tooBig[0]?.tried ?? base.stock.map(norm)), ...sugg]

  let chosen: PlateNestResult
  if (!need.size) {
    chosen = { ...r1, added: [], tooBig: r1.tooBig.map(t => ({ ...t, tried: triedAll })) }
  } else {
    // (i) the too-big marks alone on the added sizes
    const r2 = await nestCore({ ...baseNoRem, stock: addedStock, parts: base.parts.filter(p => need.has(p.mark)) }, opts)
    const plates: NestPlate[] = [...r1.plates, ...r2.plates.map(p => ({ ...p, added: true as const }))].map((p, i) => ({ ...p, no: i + 1 }))
    const mix = new Map<string, { widthMm: number; lengthMm: number; plates: number }>()
    for (const m of [...r1.totals.stockMix, ...r2.totals.stockMix]) {
      const had = mix.get(sizeKey(m))
      if (had) had.plates += m.plates
      else mix.set(sizeKey(m), { ...m })
    }
    const plateAreaM2 = round(r1.totals.plateAreaM2 + r2.totals.plateAreaM2, 6)
    const netAreaM2 = round(r1.totals.netAreaM2 + r2.totals.netAreaM2, 6)
    const byMarkPart = new Map(r2.parts.map(p => [p.mark, p]))
    const merged: PlateNestResult = flagAdded({
      ...r1,
      parts: r1.parts.map(p => byMarkPart.get(p.mark) ?? p),
      plates,
      totals: {
        plates: r1.totals.plates + r2.totals.plates,
        pieces: r1.totals.pieces + r2.totals.pieces,
        plateAreaM2,
        netAreaM2,
        nestingPct: plateAreaM2 ? round((netAreaM2 / (plateAreaM2)) * 100, 2) : 0,
        stockMix: [...mix.values()].sort((a, b) => b.widthMm * b.lengthMm - a.widthMm * a.lengthMm),
        ...(r1.totals.remnantPlates ? { remnantPlates: r1.totals.remnantPlates } : {}),
      },
      tooBig: [...r1.tooBig.filter(t => !need.has(t.mark)).map(t => ({ ...t, tried: triedAll })), ...r2.tooBig.map(t => ({ ...t, tried: triedAll }))],
      unplaced: [...r1.unplaced, ...r2.unplaced],
      cutShort: r1.cutShort || r2.cutShort,
    })
    assertResult({ ...base, stock: [...base.stock, ...addedStock] }, merged, mode)
    chosen = merged
    // (ii) one run on the checked and added sizes: other marks may sit on added plates (register remnants are used here too)
    const rC = await nestCore({ ...base, stock: [...base.stock, ...addedStock] }, opts)
    const stayTooBig = new Set(r1.tooBig.filter(t => !need.has(t.mark)).map(t => t.mark))
    const sameCover = !rC.unplaced.length && rC.tooBig.length === stayTooBig.size && rC.tooBig.every(t => stayTooBig.has(t.mark))
    if (sameCover) {
      const combined = flagAdded({ ...rC, tooBig: rC.tooBig.map(t => ({ ...t, tried: triedAll })) })
      if (pickScore([resultScore(merged, mode), resultScore(combined, mode)], tol) === 1) chosen = combined
    }
  }
  // CPP-ST-059 (f), D-120 a: the Added flag matches the size, and a mark that fits no checked size is never on a checked plate
  const fail = (what: string) => { throw new Error(`CP-Plate-Test: nesting failed the check — ${what}`) }
  for (const p of chosen.plates) {
    const onAddedSize = !p.remnant && !checked.has(sizeKey(p))
    if (!!p.added !== onAddedSize) fail(`plate ${p.no} added flag does not match its size`)
    if (!p.added) for (const m of p.marks) if (need.has(m.mark)) fail(`${m.mark} is too big for every checked size but is on a checked plate`)
  }

  // CPP-D-121 b: one probe, Most parts only, not after a cut-short search
  if (mode === 'most-parts' && !chosen.cutShort) {
    const reach = Math.max(...base.stock.map(s => norm(s).lengthMm), ...addedStock.map(s => s.lengthMm))
    const minWidth = Math.min(...base.stock.map(s => norm(s).widthMm))
    const addedKeys = new Set(addedStock.map(sizeKey))
    const cand = sugg.find(s => !addedKeys.has(sizeKey(s)) && s.lengthMm > reach && s.widthMm >= minWidth)
    if (cand) {
      const probe = await nestCore({ ...base, stock: [...base.stock, ...addedStock, cand] }, { ...opts, budget: Math.floor((opts.budget ?? WORK_BUDGET) / 2) })
      const left = new Set(chosen.tooBig.map(t => t.mark))
      const sameCover = !probe.unplaced.length && probe.tooBig.length === left.size && probe.tooBig.every(t => left.has(t.mark))
      const paired = probe.plates.some(p => sizeKey(p) === sizeKey(cand) && p.placements.some(x => x.paired))
      if (sameCover && !probe.cutShort && paired) {
        const now = resultScore(chosen, mode)
        const then = resultScore(probe, mode)
        const savedM2 = now[0] - then[0]
        if (savedM2 > 1e-6 && pickScore([now, then], tol) === 1) {
          return { ...chosen, suggestion: { widthMm: cand.widthMm, lengthMm: cand.lengthMm, steelSavedKg: Math.round(savedM2 * chosen.thicknessMm * KG_PER_M2_PER_MM) } }
        }
      }
    }
  }
  return chosen
}

/** Nest one grade + thickness group. Async: it yields between plate packings, so other requests get turns. */
async function nestCore(input: NestInput, opts: NestOpts = {}): Promise<PlateNestResult> {
  const started = Date.now()
  const endAt = opts.deadline ?? started + SAFETY_MS
  const budget = opts.budget ?? WORK_BUDGET
  const pairCap = opts.pairCap ?? PAIR_GROUP_CAP
  const { spacingMm, kerfMm } = input
  const G = up(spacingMm + kerfMm)

  // canonical order first, so the drop order and the stock order do not matter (AC8). A size's own margin (CPP-ST-039) is
  // kept on it; the same size twice is one size when both margins come to the same value, else a 400.
  const seen = new Map<string, NestStock>()
  for (const s of input.stock) {
    const c: NestStock = { widthMm: Math.min(s.widthMm, s.lengthMm), lengthMm: Math.max(s.widthMm, s.lengthMm), ...(s.marginMm != null ? { marginMm: s.marginMm } : {}) }
    const k = `${c.widthMm}x${c.lengthMm}`
    const had = seen.get(k)
    if (!had) { seen.set(k, c); continue }
    if (marginOf(input, had) !== marginOf(input, c)) throw new PlateNestError(`Size ${fmt(c.widthMm)} x ${fmt(c.lengthMm)} is listed twice with different edge margins`)
    if (had.marginMm == null && c.marginMm != null) seen.set(k, c) // same value: keep the typed one, whatever the order
  }
  const stock = [...seen.values()].sort((a, b) => a.widthMm - b.widthMm || a.lengthMm - b.lengthMm)
  if (!stock.length) throw new PlateNestError('No checked stock size')
  const sheets: Sheet[] = stock.map((s, i) => {
    const edge = marginOf(input, s) + kerfMm
    return { i, ...s, edge, area: s.widthMm * s.lengthMm, L: down(s.lengthMm - 2 * edge) + G, W: down(s.widthMm - 2 * edge) + G }
  })

  // CPP-ST-057: remnant sheets, kept OUT of `sheets` (plan(), tooBig and the stock search see stock sizes only); `all` = stock + remnants,
  // the array toResult / layoutRow / compaction read (Layout.s indexes it; stock indices do not move). Same edge (group margin + kerf),
  // spacing and kerf as stock. Canonical order (offcutNo, id) so the request order does not matter.
  const remnants = [...(input.remnantStock ?? [])].sort((a, b) => byKey(a.offcutNo, b.offcutNo) || a.id - b.id)
  for (let i = 1; i < remnants.length; i++) if (remnants[i].id === remnants[i - 1].id) throw new PlateNestError(`Remnant ${remnants[i].offcutNo} is listed twice`)
  const remSheets: Sheet[] = remnants.map((r, j) => {
    const w = Math.min(r.widthMm, r.lengthMm)
    const l = Math.max(r.widthMm, r.lengthMm)
    const edge = input.marginMm + kerfMm
    return { i: sheets.length + j, widthMm: w, lengthMm: l, remnant: { id: r.id, offcutNo: r.offcutNo }, edge, area: w * l, L: down(l - 2 * edge) + G, W: down(w - 2 * edge) + G }
  })
  const allSheets: Sheet[] = [...sheets, ...remSheets]

  const sorted = [...input.parts].sort((a, b) => byKey(markKey(a.mark), markKey(b.mark)))
  const all = sorted.map((p, i) => {
    const box = boxOf(p.outer)
    return { i, mark: p.mark, key: markKey(p.mark), qty: p.qty, net: round(p.netAreaM2, 6) * 1e6, box, w: up(box.sizeX), h: up(box.sizeY) }
  })

  // a mark that fits no checked size is listed, the rest nests (AC5)
  const tooBig: TooBig[] = all.filter(k => !sheets.some(s => fitsOn(k, s, G)))
    .map(k => ({ mark: k.mark, qty: k.qty, sizeX: round(k.box.sizeX, 2), sizeY: round(k.box.sizeY, 2), tried: stock.map(s => ({ ...s })) }))
  const fit = all.filter(k => sheets.some(s => fitsOn(k, s, G)))
  const kinds: Kind[] = fit.map((k, i) => ({ ...k, i }))
  const nSingle = kinds.length
  const ctx: Ctx = { kinds, G, work: 0, counted: nSingle }

  // CPP-ST-048: pair kinds, appended after the single kinds (single kinds keep their indices). A mark with a wasteful box and at
  // least 2 pieces is paired with its 180 degree copy when the pair's box is at least PAIR_MIN_GAIN smaller (integer grid test).
  const pairMeter = { work: 0 } // its own meter and its own cap PAIR_GROUP_CAP, never WORK_BUDGET: phase 1 keeps its budget
  const pairCache = new Map<string, Awaited<ReturnType<typeof pairOf>>>()
  const gapMm = G / GRID
  let pairOut = false
  for (let si = 0; si < nSingle && !pairOut; si++) {
    const k = kinds[si]
    if (k.qty < 2 || !(k.net <= (1 - PAIR_MIN_WASTE) * k.box.sizeX * k.box.sizeY + 1e-6)) continue
    const outer = sorted[fit[si].i].outer
    const ck = JSON.stringify(outer)
    let res = pairCache.get(ck)
    if (!res) {
      res = await pairOf(outer, gapMm, GRID, pairMeter, pairCap, sheets.map(s => ({ L: (s.L - G) / GRID, W: (s.W - G) / GRID })))
      if (res.out) { pairOut = true; break } // never cached: this mark and the marks not reached stay single
      pairCache.set(ck, res)
    }
    // CPP-ST-052: the least-area pair first, then the pair that fits each stock size; one pair kind per mark, the first variant that
    // passes the gain test and fits some sheet
    for (const v of res.pairs) {
      const { turnDeg, box, tg } = v
      const wP = up(box.sizeX) + Math.abs(tg.x)
      const hP = up(box.sizeY) + Math.abs(tg.y)
      if (100 * (wP + G) * (hP + G) > 95 * 2 * (k.w + G) * (k.h + G)) continue
      const pk: Kind = {
        i: kinds.length, mark: k.mark, key: k.key, qty: Math.floor(k.qty / 2), net: 2 * k.net,
        box: { minX: 0, minY: 0, sizeX: wP / GRID, sizeY: hP / GRID }, w: wP, h: hP, base: k.i,
        pair: { turnDeg, box, a: { x: Math.max(0, -tg.x), y: Math.max(0, -tg.y) }, b: { x: Math.max(0, tg.x), y: Math.max(0, tg.y) } },
      }
      if (!sheets.some(s => fitsOn(pk, s, G))) continue
      k.pairAt = pk.i
      kinds.push(pk)
      break
    }
  }

  // R&D 2026-12-10 notch blocks (plate-notch.ts): two notched pieces notch to notch, a disc in the round hole, packed as one box
  const nPaired = kinds.length
  const blockOut = opts.noBlocks ? false : await buildBlocks(kinds, nSingle, fit.map(f => sorted[f.i].outer), gapMm, G, sheets, endAt, opts.blockCap ?? BLOCK_GROUP_CAP)
  const mode = opts.mode ?? 'most-parts'
  if (mode === 'parts-offcut' && !input.remnant) throw new PlateNestError('Most parts + remnants needs the remnant values')
  // CPP-ST-058 (CPP-D-108): an absent Min remnant area means 0.4 m²; no rule at all = no remnant can be counted
  if (input.remnant && input.remnant.minAreaM2 == null) input = { ...input, remnant: { ...input.remnant, minAreaM2: MIN_REMNANT_AREA_M2 } }
  const rule = input.remnant
  const fixed: Layout[] = [] // CPP-ST-057: layouts on remnant sheets, fixed before the stock search
  const S: Search = { bestScore: null, bestPlan: [], bestQ: [], partial: false, cutShort: false, cands: [], pool: [] }
  const env: SearchEnv = { ctx, sheets, kinds, mode, rule, kerfMm }
  if (nSingle) {
    const orders = [
      (k: Kind) => [k.w * k.h], // area
      (k: Kind) => [Math.max(k.w, k.h), Math.min(k.w, k.h)], // long side
      (k: Kind) => [k.w + k.h], // perimeter
    ].map(f => kinds.map(k => k.i).sort((a, b) => {
      const fa = f(kinds[a])
      const fb = f(kinds[b])
      for (let j = 0; j < fa.length; j++) if (fa[j] !== fb[j]) return fb[j] - fa[j]
      return a - b
    }))
    // CPP-ST-049 (CPP-D-92): 15 piece orders (the 3 above, 4 more sorts, 8 seeded random) x 3 rules x 3 turn modes = 135 tries. Today's
    // 3 (the 3 orders, bssf, free turn) go first in each run and win ties, so no group gets worse. Phase 2 keeps using `orders`.
    const sortBy = (f: (k: Kind) => number[]) => kinds.map(k => k.i).sort((a, b) => {
      const fa = f(kinds[a])
      const fb = f(kinds[b])
      for (let j = 0; j < fa.length; j++) if (fa[j] !== fb[j]) return fb[j] - fa[j]
      return a - b
    })
    const wide = [
      ...orders,
      sortBy(k => [Math.min(k.w, k.h), Math.max(k.w, k.h)]), // short side
      sortBy(k => [k.w, k.h]),
      sortBy(k => [k.h, k.w]),
      sortBy(k => [k.w * k.h * k.qty]), // total box area of the kind
    ]
    let seed = ORDER_SEED
    const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff }
    for (let t = 0; t < RANDOM_ORDERS; t++) {
      const key = kinds.map(k => k.w * k.h * (0.5 + rnd()))
      wide.push(kinds.map(k => k.i).sort((a, b) => key[b] - key[a] || a - b))
    }
    const tries: Try[] = orders.map(order => ({ order, rule: 'bssf' as PackRule }))
    wide.forEach((order, oi) => PACK_RULES.forEach(rule => TURN_MODES.forEach(turn => {
      if (!(oi < orders.length && rule === 'bssf' && turn === undefined)) tries.push({ order, rule, ...(turn !== undefined ? { turn } : {}) })
    })))
    const stop: Stop = { budget, endAt }
    // CPP-ST-048: the unpaired run (today's candidates) first, with today's budget, then the paired run; a tie keeps the earlier
    // plan, so no group uses more plates, then more plate area, than without pairs. qty per kind: pair kinds count pairs, their single the odd one.
    // CPP-ST-057: the remnant pass first. Among the remnants with uses left, pack the pieces still to come with 3 orders x bssf and keep the
    // best net / area ratio (tie: smaller area, then offcutNo, then id = the sorted index); stop when none places a piece or none is left.
    // Single kinds only. `left` is what the stock search gets; no remnants = left is qty, the code before this story.
    const left = kinds.map(k => (k.pair || k.block ? 0 : k.qty))
    const uses = remnants.map(r => r.count)
    if (remnants.length) {
      ctx.counted = nSingle
      while (left.some(v => v > 0) && uses.some(u => u > 0)) {
        let pick: { j: number; puts: Put[]; counts: number[]; ratio: number } | null = null
        for (let j = 0; j < remnants.length; j++) {
          if (uses[j] < 1) continue
          for (const order of orders) {
            const p = packPlate(ctx, order, left, remSheets[j], 'bssf')
            if (!p.puts.length) continue
            const ratio = p.counts.reduce((a, c, i) => a + c * kinds[i].net, 0) / remSheets[j].area
            if (!pick || ratio > pick.ratio + 1e-12 || (Math.abs(ratio - pick.ratio) <= 1e-12 && remSheets[j].area < remSheets[pick.j].area)) pick = { j, ...p, ratio }
          }
          await tick()
        }
        if (!pick) break
        pick.counts.forEach((c, i) => { left[i] -= c })
        uses[pick.j]--
        fixed.push({ s: remSheets[pick.j].i, puts: pick.puts, counts: pick.counts, repeat: 1 })
      }
    }
    // CPP-D-118 b: the steel used of the plates fixed on remnants counts in the band of the stock search
    env.offset = fixed.reduce((a, l) => a + allSheets[l.s].area - (rule ? twoCuts(allSheets[l.s].lengthMm, allSheets[l.s].widthMm, extentOf(allSheets, kinds, l), rule, kerfMm).areaMm2 : 0), 0)
    const runs: number[][] = [left]
    const pairRun = (rest: number[]) => kinds.map(k => (k.block ? 0 : k.pair ? Math.floor(rest[k.base!] / 2) : k.pairAt != null ? rest[k.i] % 2 : rest[k.i]))
    if (nPaired > nSingle) runs.push(pairRun(left))
    if (kinds.length > nPaired) {
      // notch blocks: greedy by box area saved on the pieces left; the rest single (one run) or in 180 degree pairs (one run)
      const rest = [...left]
      const nb = kinds.map(() => 0)
      const blocks = kinds.filter(k => k.block).sort((a, b) => b.block!.gain - a.block!.gain || a.i - b.i)
      for (let more = true; more;) {
        more = false
        for (const b of blocks) {
          const need = new Map<number, number>()
          for (const p of b.block!.pieces) need.set(p.part, (need.get(p.part) ?? 0) + 1)
          if ([...need].every(([i, n]) => rest[i] >= n)) { need.forEach((n, i) => { rest[i] -= n }); nb[b.i]++; more = true; break }
        }
      }
      if (nb.some(v => v > 0)) {
        runs.push(kinds.map(k => (k.block ? nb[k.i] : k.pair ? 0 : rest[k.i])))
        if (nPaired > nSingle) runs.push(pairRun(rest).map((v, i) => (kinds[i].block ? nb[i] : v)))
      }
    }
    S.bestQ = runs[0]
    for (let ri = 0; ri < runs.length; ri++) {
      ctx.counted = ri === 0 ? nSingle : kinds.length
      if (runs[ri].every(v => v === 0)) continue // every piece went on remnants
      // CPP-ST-051 / audit 2026-12-09: the paired run gets its own work budget, so a group whose unpaired run ran out still tries its pairs
      const rstop: Stop = ri === 0 ? stop : { budget: ctx.work + budget, endAt }
      if (!(await stockSearch(env, S, runs[ri], tries, rstop))) { S.cutShort = true; if (S.partial) break }
    }
    // CPP-ST-053: one more candidate from the beam packer, on the best choice of pairs so far and then without pairs, with its own work
    // budget. It goes through the same comparison; running out of its budget does not set cutShort and the old plan stays.
    if (!S.partial && S.bestScore && kinds.slice(0, nSingle).reduce((a, k) => a + k.qty, 0) <= BEAM_MAX_PCS) {
      const bstop: Stop = { budget: ctx.work + BEAM_BUDGET, endAt }
      const beam: Try[] = [{ order: orders[0], rule: 'beam' as PackRule }]
      const paired = S.bestQ !== runs[0]
      ctx.counted = kinds.length
      const ok = await stockSearch(env, S, S.bestQ, beam, bstop)
      if (paired && ok) await stockSearch(env, S, runs[0], beam, bstop)
    }
    ctx.counted = kinds.length
    if (mode === 'parts-offcut' && S.bestScore && !S.partial) {
      const a1 = planArea(sheets, S.bestPlan)
      const p1 = S.bestPlan
      const list = [{ layouts: p1 }, ...S.cands.filter(c => c.layouts !== p1 && c.area <= a1 + 1e-6)]
      const meta = { parts: partsOf(all, kinds, null), kerfMm: input.kerfMm, thicknessMm: input.thicknessMm }
      const chosen = await offcutSearch(ctx, input, sheets, kinds, meta, orders, list.map(c => c.layouts), { budget: ctx.work + budget, endAt }, opts.moveBudget ?? MOVE_BUDGET)
      if (chosen.cutShort) S.cutShort = true
      if (planArea(sheets, chosen.layouts) > a1 + 1e-6) throw new Error('CP-Plate-Test: off-cut search raised the plate area')
      S.bestPlan = chosen.layouts
    }
    // CPP-ST-058 (CPP-D-110): the winning plan only: pack each plate that is not full into the tightest block, layouts with the most steel used first
    if (mode === 'most-parts' && rule && (S.bestScore || fixed.length) && !S.partial) {
      const cstop: Stop = { budget: ctx.work + COMPACT_BUDGET, endAt }
      // CPP-ST-057: remnant layouts are compacted too (they index allSheets); the stock plan stays first
      const plan = [...S.bestPlan, ...fixed]
      const nStock = S.bestPlan.length
      // audit 2026-12-09: most free area first (sheet area minus the net area of its pieces); a full plate has nothing to gain and must not use the shared budget first
      const per = plan.map(l => allSheets[l.s].area - l.counts.reduce((a, c, i) => a + c * kinds[i].net, 0))
      for (const i of compactOrder(per)) {
        // audit 2026-12-09: a remnant sheet (after the stock plan in `plan`) gets its own compaction budget, so a long stock plan cannot starve it
        const lstop: Stop = i >= nStock ? { budget: ctx.work + COMPACT_BUDGET, endAt } : cstop
        if (overrun(ctx, lstop, true)) continue
        plan[i] = await compactLayout(ctx, allSheets, kinds, orders, plan[i], rule, kerfMm, lstop)
      }
      S.bestPlan = plan.slice(0, S.bestPlan.length)
      fixed.splice(0, fixed.length, ...plan.slice(S.bestPlan.length))
    }
  }

  const result = toResult(input, allSheets, kinds, all, [...S.bestPlan, ...fixed], tooBig, S.cutShort || pairOut || blockOut) // pairOut: the pairing cap (PAIR_GROUP_CAP, never WORK_BUDGET) ran out, the marks not reached stay single
  // CPP-ST-058: Most parts leftover = the (at most 2) rectangular cuts; mode 2 keeps plateLeftover
  if (rule) for (const p of result.plates) p.leftover = mode === 'most-parts' ? cutLeftover(p, result, rule) : plateLeftover(p, result, rule)
  try {
    assertResult(input, result, mode)
  } catch (e) {
    // notch blocks: a plan with blocks that fails the real-outline check falls back to the plan without blocks for this group
    if (kinds.length > nPaired && !opts.noBlocks) {
      console.warn(`[cp-plate-test] notch-block plan failed the check, plan without blocks used: ${(e as Error).message}`)
      return nestCore(input, { ...opts, noBlocks: true })
    }
    throw e
  }
  return result
}

/**
 * R&D 2026-12-10 (plate-notch.ts): block kinds of two notched pieces (same or other marks, notch radii within 1 mm) set notch to
 * notch, with a disc in the hole when one fits. One kind per (A, B, disc) that saves box area against the single boxes; qty = the
 * greedy count on the full quantities (the runs choose again on what is left). Appended after the pair kinds.
 * Bounded (security review 2026-12-11): the top BLOCK_TOP_NOTCHED notched kinds and BLOCK_TOP_DISCS discs only, its own meter capped
 * at `cap` and the request deadline `endAt`; when either is hit it stops and keeps the blocks found so far. Returns true when it stopped.
 */
export async function buildBlocks(kinds: Kind[], nSingle: number, outers: V[][], gapMm: number, G: number, sheets: Sheet[], endAt: number, cap: number = BLOCK_GROUP_CAP): Promise<boolean> {
  const meter = { work: 0 }
  const out = () => meter.work > cap || Date.now() > endAt
  let stopped = false
  const notch = new Map<number, ReturnType<typeof notchesOf>>()
  const discs: { part: number; outer: V[]; d: number }[] = []
  for (let i = 0; i < nSingle; i++) {
    if (out()) { stopped = true; break }
    const d = discOf(outers[i])
    if (d) { discs.push({ part: i, outer: outers[i], d }); continue }
    meter.work += 4 * outers[i].length * Math.ceil(Math.max(kinds[i].box.sizeX, kinds[i].box.sizeY))
    const ns = notchesOf(outers[i])
    if (ns.length) notch.set(i, ns)
    if (i % 32 === 31) await tick()
  }
  if (!notch.size) return stopped
  const foot = (i: number) => (kinds[i].w + G) * (kinds[i].h + G)
  const cands: { pieces: BlockPiece[]; w: number; h: number; gain: number }[] = []
  const ids = [...notch.keys()].sort((a, b) => (foot(b) - kinds[b].net) - (foot(a) - kinds[a].net) || a - b).slice(0, BLOCK_TOP_NOTCHED).sort((a, b) => a - b)
  const maxR = Math.max(...ids.flatMap(i => notch.get(i)!.map(n => n.r)))
  const useDiscs = discs.filter(d => d.d + 2 * gapMm <= 2 * maxR + 1).sort((p, q) => foot(q.part) - foot(p.part) || p.part - q.part).slice(0, BLOCK_TOP_DISCS).sort((p, q) => p.part - q.part)
  scan: for (let x = 0; x < ids.length; x++) {
    if (x) await tick()
    for (let y = x; y < ids.length; y++) {
      const a = ids[x]
      const b = ids[y]
      if (a === b && kinds[a].qty < 2) continue
      for (const A of notch.get(a)!) for (const B of notch.get(b)!) {
        if (!sameNotch(A, B)) continue
        for (const disc of [...useDiscs.filter(d => d.d + 2 * gapMm <= 2 * Math.min(A.r, B.r) + 1), null]) {
          if (out()) { stopped = true; break scan }
          const blk = notchBlock(a, A, b, B, outers[b], gapMm, GRID, disc, meter)
          if (!blk) continue
          const singles = foot(a) + foot(b) + (disc ? foot(disc.part) : 0)
          const gain = singles - (blk.w + G) * (blk.h + G)
          if (gain < 0.05 * singles) continue // the pair rule (PAIR_MIN_GAIN): a block must save at least 5 % of the single boxes
          const kd = { w: blk.w, h: blk.h } as Kind
          if (!sheets.some(s => fitsOn(kd, s, G))) continue
          cands.push({ ...blk, gain })
        }
      }
    }
  }
  if (!cands.length) return stopped
  cands.sort((p, q) => q.gain - p.gain)
  const rest = kinds.map(k => k.qty)
  const count = cands.map(() => 0)
  for (let more = true; more;) {
    more = false
    if (out()) { stopped = true; break } // counts so far stay
    for (let c = 0; c < cands.length; c++) {
      meter.work++
      const need = new Map<number, number>()
      for (const p of cands[c].pieces) need.set(p.part, (need.get(p.part) ?? 0) + 1)
      if ([...need].every(([i, n]) => rest[i] >= n)) { need.forEach((n, i) => { rest[i] -= n }); count[c]++; more = true; break }
    }
  }
  cands.forEach((c, ci) => {
    if (!count[ci]) return
    const i = kinds.length
    const marks = c.pieces.map(p => kinds[p.part].mark)
    kinds.push({
      i, mark: marks.join('+'), key: kinds[c.pieces[0].part].key, qty: count[ci], net: c.pieces.reduce((a, p) => a + kinds[p.part].net, 0),
      box: { minX: 0, minY: 0, sizeX: c.w / GRID, sizeY: c.h / GRID }, w: c.w, h: c.h, block: { pieces: c.pieces, gain: c.gain },
    })
    const per = new Map<number, number>()
    for (const p of c.pieces) per.set(p.part, (per.get(p.part) ?? 0) + 1)
    per.forEach((n, part) => { (kinds[part].inBlocks ??= []).push({ k: i, n }) })
  })
  return stopped
}

// --- CPP-ST-033: phase 2 of Most parts + remnants -----------------------------------------------------------------------
// Same sheets as Most parts, so plate area cannot change. Each plate is packed again with other rules, and
// the try with the least scrap-after-off-cut stays. Counts per plate may change (CPP-ST-045: a piece moves to another plate
// of the same size), but the set of plates does not: none is added, none goes empty, no sheet changes.

type Hit<T = Score> = { puts: Put[]; sc: T }
interface Score { S: number; big: number; plates: number } // S in mm² (plate - off-cut - remnant cut x kerf); big = biggest single off-cut, mm²
/** a is better than b: least S; within 1 mm², the bigger single off-cut; then fewer plates; else the earlier one stays. */
export function better(a: Score, b: Score): boolean {
  if (a.S < b.S - 1) return true
  if (a.S > b.S + 1) return false
  if (a.big > b.big + 1) return true
  if (a.big < b.big - 1) return false
  return a.plates < b.plates
}
const planScore = (parts: Score[], layouts: Layout[]): Score => ({
  S: parts.reduce((a, s, i) => a + s.S * layouts[i].repeat, 0),
  big: Math.max(0, ...parts.map(s => s.big)),
  plates: planPlates(layouts),
})

async function offcutSearch(
  ctx: Ctx, input: NestInput, sheets: Sheet[], kinds: Kind[], meta: Pick<PlateNestResult, 'parts' | 'kerfMm' | 'thicknessMm'>, orders: number[][],
  plans: Layout[][], stop: Stop, moveBudget: number,
): Promise<{ layouts: Layout[]; cutShort: boolean }> {
  const rule = input.remnant!
  const score = (l: Layout, puts: Put[]): Score => {
    const lo = plateLeftover(layoutRow(input, sheets, kinds, { ...l, puts }).row, meta, rule, ctx)
    const big = Math.max(0, ...lo.remnants.map(r => r.areaM2 * 1e6))
    return { S: sheets[l.s].area - lo.remnantAreaM2 * 1e6 - lo.cutMm * input.kerfMm, big, plates: 1 }
  }
  const keyOf = (l: Layout) => `${l.s}|${l.counts.join(',')}`
  // 27 tries (packTries); a try that does not place every piece of these counts is dropped. Start from seed; keep the best.
  const packBest = (s: number, counts: number[], seed: Hit | null, st: Stop = stop) =>
    packTries<Score>(ctx, sheets, orders, s, counts, seed, st, puts => score({ s, counts, puts: [], repeat: 1 }, puts), better, false)
  // baseline first, no budget check: P1 as it is, so the result is never worse than Most parts
  const own = plans[0].map(l => score(l, l.puts))
  await tick()
  let best = { layouts: plans[0], sc: planScore(own, plans[0]), per: own }
  const cache = new Map<string, Hit | null>()
  let cutShort = false
  for (let pi = 0; pi < plans.length && !cutShort; pi++) {
    const layouts = plans[pi]
    const out: Hit[] = []
    for (let li = 0; li < layouts.length; li++) {
      const l = layouts[li]
      const k = keyOf(l)
      let hit = cache.get(k) ?? null
      if (!hit) {
        const r = await packBest(l.s, l.counts, { puts: l.puts, sc: pi === 0 ? own[li] : score(l, l.puts) })
        hit = r.hit!
        cache.set(k, hit)
        if (r.out) cutShort = true
      }
      // P1 keeps its own layout when the cached one is not better (a layout with the same counts may have set the cache)
      out.push(pi === 0 && !better(hit.sc, own[li]) ? { puts: l.puts, sc: own[li] } : hit)
      if (cutShort) {
        // layouts not reached keep their own puts (P1 only); another candidate counts only when complete
        if (pi === 0) for (let j = li + 1; j < layouts.length; j++) out.push({ puts: layouts[j].puts, sc: own[j] })
        else out.length = 0
        break
      }
    }
    if (pi > 0 && out.length < layouts.length) break
    const plan = layouts.map((l, i) => ({ ...l, puts: out[i].puts }))
    const sc = planScore(out.map(o => o.sc), layouts)
    if (pi === 0 || better(sc, best.sc)) best = { layouts: plan, sc, per: out.map(o => o.sc) }
  }
  // CPP-ST-045: move one piece between two plates of the same size, re-pack both with the same 27 tries. Own work budget
  // (CPP-D-80 b), counted in the same units as phase 2, so the cap is the same on every machine.
  const moveSearch = async (start: Layout[], startPer: Score[]): Promise<{ layouts: Layout[]; out: boolean }> => {
    const mstop: Stop = { budget: ctx.work + moveBudget, endAt: stop.endAt }
    const memo = new Map<string, Score>()
    const seedScore = (l: Layout, puts: Put[], counts: number[]): Score => {
      const key = `${l.s}|${puts.map(p => `${p.k},${p.x},${p.y},${p.turned ? 1 : 0}`).join(';')}`
      let sc = memo.get(key)
      if (!sc) { sc = score({ s: l.s, counts, puts: [], repeat: 1 }, puts); memo.set(key, sc) }
      return sc
    }
    const fresh = async (s: number, counts: number[]): Promise<{ hit: Hit | null; out: boolean }> => {
      const k = `${s}|${counts.join(',')}`
      if (cache.has(k)) return { hit: cache.get(k)!, out: false }
      const r = await packBest(s, counts, null, mstop)
      if (!r.out) cache.set(k, r.hit)
      return r
    }
    let layouts = start
    let per = startPer
    let cur = planScore(per, layouts)
    const netOf = (l: Layout) => l.counts.reduce((a, c, i) => a + c * kinds[i].net, 0)
    for (;;) {
      const srcs = layouts.map((_, i) => i).sort((x, y) => per[y].S - per[x].S || x - y)
      let moved = false
      scan: for (const a of srcs) {
        const la = layouts[a]
        if (la.puts.length < 2) continue // a plate never goes empty
        const tgts = layouts.map((_, i) => i).filter(i => layouts[i].s === la.s && (i !== a || la.repeat >= 2)).sort((x, y) => netOf(layouts[x]) - netOf(layouts[y]) || x - y)
        for (const b of tgts) {
          const lb = layouts[b]
          for (const kd of kinds) {
            if (la.counts[kd.i] === 0) continue
            const sh = sheets[la.s]
            const cB = lb.counts.map((c, i) => c + (i === kd.i ? 1 : 0))
            ctx.work += kinds.length
            if (cB.reduce((acc, c, i) => acc + c * (kinds[i].w + ctx.G) * (kinds[i].h + ctx.G), 0) > sh.L * sh.W) continue
            const fb = await fresh(la.s, cB)
            if (fb.out) return { layouts, out: true }
            if (!fb.hit) continue
            const cA = la.counts.map((c, i) => c - (i === kd.i ? 1 : 0))
            // the piece of kind k that sticks out furthest in x, then y, then the last one: it leaves, the rest stays put
            let drop = -1
            let dx = -1
            let dy = -1
            la.puts.forEach((p, j) => {
              if (p.k !== kd.i) return
              const ox = p.x + (p.turned ? kd.h : kd.w)
              const oy = p.y + (p.turned ? kd.w : kd.h)
              if (ox > dx || (ox === dx && oy >= dy)) { drop = j; dx = ox; dy = oy }
            })
            const seed = la.puts.filter((_, j) => j !== drop)
            let pa: Hit = { puts: seed, sc: seedScore(la, seed, cA) }
            const fa = await fresh(la.s, cA)
            if (fa.out) return { layouts, out: true }
            if (fa.hit && better(fa.hit.sc, pa.sc)) pa = fa.hit
            const nl: Layout[] = []
            const np: Score[] = []
            layouts.forEach((l, i) => {
              const rem = l.repeat - (i === a ? 1 : 0) - (i === b ? 1 : 0)
              if (rem > 0) { nl.push({ ...l, repeat: rem }); np.push(per[i]) }
              if (i === a) { nl.push({ s: l.s, puts: pa.puts, counts: cA, repeat: 1 }); np.push(pa.sc) }
              if (i === b) { nl.push({ s: l.s, puts: fb.hit!.puts, counts: cB, repeat: 1 }); np.push(fb.hit!.sc) }
            })
            const nsc = planScore(np, nl)
            ctx.work += nl.length
            if (overrun(ctx, mstop, true)) return { layouts, out: true }
            if (better(nsc, cur) && nsc.S <= cur.S) { layouts = nl; per = np; cur = nsc; moved = true; break scan }
          }
        }
      }
      if (!moved) return { layouts, out: false }
    }
  }
  if (!cutShort) {
    const m = await moveSearch(best.layouts, best.per)
    best.layouts = m.layouts
    if (m.out) cutShort = true
  }
  return { layouts: best.layouts, cutShort }
}

/**
 * Pack the plate again with the 27 tries (turn mode free / every piece 0° / every piece 90°, CPP-ST-044) x 3 rules x the orders; with
 * `columns` the 4 column fill tries follow (axis x / y x lie false / true, CPP-ST-058). A try that does not place every piece of
 * `counts` is dropped. Start from seed; keep what `isBetter` prefers. out = a limit ran out on the way.
 */
async function packTries<T>(
  ctx: Ctx, sheets: Sheet[], orders: number[][], s: number, counts: number[], seed: Hit<T> | null, st: Stop,
  scoreOf: (puts: Put[]) => T, isBetter: (a: T, b: T) => boolean, columns: boolean,
): Promise<{ hit: Hit<T> | null; out: boolean }> {
  let hit = seed
  for (const turn of TURN_MODES) {
    for (const r of PACK_RULES) {
      for (const order of orders) {
        const t = packPlate(ctx, order, counts, sheets[s], r, turn)
        await tick()
        if (overrun(ctx, st, true)) return { hit, out: true }
        if (!t.counts.every((c, i) => c === counts[i])) continue
        const sc = scoreOf(t.puts)
        if (!hit || isBetter(sc, hit.sc)) hit = { puts: t.puts, sc }
        await tick()
        if (overrun(ctx, st, true)) return { hit, out: true }
      }
    }
  }
  if (columns) {
    for (const axis of ['x', 'y'] as const) {
      for (const lie of [false, true]) {
        const t = colTry(ctx, sheets[s], counts, axis, lie)
        await tick()
        if (overrun(ctx, st, true)) return { hit, out: true }
        if (!t.counts.every((c, i) => c === counts[i])) continue
        const sc = scoreOf(t.puts)
        if (!hit || isBetter(sc, hit.sc)) hit = { puts: t.puts, sc }
      }
    }
  }
  return { hit, out: false }
}

/** One column fill try on a sheet; the work goes on ctx.work. */
function colTry(ctx: Ctx, s: Sheet, counts: number[], axis: 'x' | 'y', lie: boolean): { puts: Put[]; counts: number[] } {
  const m = { work: 0 }
  const r = columnPack(ctx.kinds.map(k => ({ w: k.w + ctx.G, h: k.h + ctx.G, qty: 0 })), counts, s.L, s.W, axis, lie, m)
  ctx.work += m.work
  return r
}

/**
 * CPP-ST-058 (CPP-D-110, CPP-D-113): one layout packed into the tightest block. The 27 tries + 4 column fills on the real sheet, then
 * shrink-to-fit of the best one: binary search on the usable length t (x), the usable width (y), and the width with the length fixed
 * at the best x. A probe packs into the shrunk sheet with the rule that packs toward the origin (3 orders x 3 turn modes), then the
 * column fills; the first try that places every piece makes t feasible. The try with the least steel used (the 2 cuts on the real sheet)
 * is kept, and replaces the layout only when it is more than 1 mm² better. Running out of budget keeps the best so far.
 */
export type CScore = { steel: number; ext: number }
/** compactLayout score order: less steel by more than 1 mm², or equal steel (not higher) with a smaller bounding extent area */
export const compactBetter = (a: CScore, b: CScore): boolean => a.steel < b.steel - 1 || (a.steel <= b.steel && Math.abs(a.steel - b.steel) <= 1 && a.ext < b.ext)

export async function compactLayout(ctx: Ctx, sheets: Sheet[], kinds: Kind[], orders: number[][], layout: Layout, rule: RemnantRule, kerfMm: number, stop: Stop): Promise<Layout> {
  const sh = sheets[layout.s]
  const G = ctx.G
  // audit 2026-12-09: the score is a pair: steel used first (more than 1 mm² lower wins); equal steel (never higher) -> the smaller bounding
  // extent area wins; then the earlier try (strict < keeps it). Steel used never rises.
  const steel = (puts: Put[]): CScore => {
    const ex = extentOf(sheets, kinds, { ...layout, puts })
    return { steel: sh.area - twoCuts(sh.lengthMm, sh.widthMm, ex, rule, kerfMm).areaMm2, ext: ex.x1 * ex.y1 }
  }
  const isBetter = compactBetter
  const own = steel(layout.puts)
  let best: Hit<CScore> = { puts: layout.puts, sc: own }
  const r = await packTries<CScore>(ctx, sheets, orders, layout.s, layout.counts, best, stop, steel, isBetter, true)
  if (r.hit) best = r.hit
  if (!r.out) {
    const counts = layout.counts
    const foot = (p: Put, k: Kind) => (p.turned ? { w: k.h + G, h: k.w + G } : { w: k.w + G, h: k.h + G })
    const extent = (puts: Put[], axis: 'x' | 'y') => puts.reduce((a, p) => { const f = foot(p, kinds[p.k]); return Math.max(a, axis === 'x' ? p.x + f.w : p.y + f.h) }, 0)
    const area = counts.reduce((a, c, i) => a + c * (kinds[i].w + G) * (kinds[i].h + G), 0)
    const small = Math.max(0, ...counts.map((c, i) => (c > 0 ? Math.min(kinds[i].w, kinds[i].h) + G : 0)))
    // one probe: the first try that places every piece into the shrunk sheet; null = none, undefined = a limit ran out
    const probe = async (axis: 'x' | 'y', t: number, fixL?: number, fixW?: number): Promise<Put[] | null | undefined> => {
      const sheet: Sheet = axis === 'x' ? { ...sh, L: t, ...(fixW != null ? { W: fixW } : {}) } : { ...sh, W: t, ...(fixL != null ? { L: fixL } : {}) }
      for (const turn of TURN_MODES) {
        for (const order of orders) {
          const tr = packPlate(ctx, order, counts, sheet, axis === 'x' ? 'left' : 'bottom', turn)
          await tick()
          if (overrun(ctx, stop, true)) return undefined
          if (tr.counts.every((c, i) => c === counts[i])) return tr.puts
        }
      }
      for (const lie of [false, true]) {
        const tr = colTry(ctx, sheet, counts, axis, lie)
        await tick()
        if (overrun(ctx, stop, true)) return undefined
        if (tr.counts.every((c, i) => c === counts[i])) return tr.puts
      }
      return null
    }
    // shrink along one axis from the best so far; returns the smallest feasible t (the start extent when none) and keeps the best by steel
    // wide = start from the whole sheet (a narrower or shorter fixed side may need a longer or wider block than the best so far has)
    const shrink = async (axis: 'x' | 'y', fixL?: number, fixW?: number, wide = false): Promise<{ t: number; out: boolean }> => {
      let hi = wide ? (axis === 'x' ? sh.L : sh.W) : extent(best.puts, axis)
      if (wide) {
        // the whole sheet length / width is not known to be feasible with the fixed other side: try it once
        const pr = await probe(axis, hi, fixL, fixW)
        if (pr === undefined) return { t: hi, out: true }
        if (pr === null) return { t: hi, out: false }
        const sc = steel(pr)
        if (isBetter(sc, best.sc)) best = { puts: pr, sc }
      }
      const other = axis === 'x' ? fixW ?? sh.W : fixL ?? sh.L
      const lo0 = Math.min(hi, Math.max(small, Math.ceil(area / other)))
      let lo = lo0
      while (hi - lo > G) {
        const t = Math.floor((lo + hi) / 2)
        const pr = await probe(axis, t, fixL, fixW)
        if (pr === undefined) return { t: hi, out: true }
        if (pr === null) { lo = t; continue }
        hi = t
        const sc = steel(pr)
        if (isBetter(sc, best.sc)) best = { puts: pr, sc }
      }
      return { t: hi, out: false }
    }
    const x = await shrink('x')
    if (!x.out) {
      const y = await shrink('y')
      if (!y.out) {
        const z = await shrink('y', x.t)
        // audit 2026-12-09: a block that stops just short of the plate edge throws the narrow strip away. Try a block that leaves a strip which
        // passes the remnant rule: first across the width (strip along the length), then along the length (strip across the width).
        // Only a plan with less steel used replaces the best so far (isBetter), so this never makes a layout worse.
        if (!z.out) {
          const c = rule.gapMm + kerfMm
          const toGrid = (y1: number) => Math.floor((y1 - sh.edge) * GRID) + G
          const needW = Math.max(rule.minShortMm, sh.lengthMm < rule.minLongMm ? rule.minLongMm : 0, ((rule.minAreaM2 ?? 0) * 1e6) / sh.lengthMm)
          const thrY = toGrid(sh.widthMm - needW - c)
          if (thrY > small && thrY < sh.W && extent(best.puts, 'y') > thrY) await shrink('x', undefined, thrY, true)
          const needL = Math.max(rule.minShortMm, sh.widthMm < rule.minLongMm ? rule.minLongMm : 0, ((rule.minAreaM2 ?? 0) * 1e6) / sh.widthMm)
          const thrX = toGrid(sh.lengthMm - needL - c)
          if (thrX > small && thrX < sh.L && extent(best.puts, 'x') > thrX) await shrink('y', thrX, undefined, true)
        }
      }
    }
  }
  return isBetter(best.sc, own) ? { ...layout, puts: best.puts } : layout
}
/** Pieces of a single kind's mark in one layout: its own count plus 2 per pair. */
const pcsOf = (counts: number[], kinds: Kind[], k: Kind) => counts[k.i] + (k.pairAt != null ? 2 * counts[k.pairAt] : 0) + (k.inBlocks ?? []).reduce((a, b) => a + b.n * counts[b.k], 0)

/** parts[] of the reply (and of the remnant meta): pair only for a mark that has a pair kind, and in the final plan only when `used` has it. */
function partsOf(all: Omit<Kind, 'i'>[], kinds: Kind[], used: Set<string> | null): PlateNestResult['parts'] {
  const pairs = new Map(kinds.filter(k => k.pair && (!used || used.has(k.mark))).map(k => [k.mark, k.pair!]))
  return all.map(k => ({ mark: k.mark, qty: k.qty, netAreaM2: round(k.net / 1e6, 6), box: k.box, ...(pairs.has(k.mark) ? { pair: { turnDeg: pairs.get(k.mark)!.turnDeg, box: pairs.get(k.mark)!.box } } : {}) }))
}

/** The result row of one layout (ONE plate) and its merge key; two layouts with the same key are the same row. */
function layoutRow(input: NestInput, sheets: Sheet[], kinds: Kind[], l: Layout): { key: string; row: Omit<NestPlate, 'no'> & { fill: number } } {
  const s = sheets[l.s]
  const edge = s.edge
  const placements: Placement[] = []
  const usedX = extentOf(sheets, kinds, l).x1
  let shaped = false
  for (const p of l.puts) {
    const k = kinds[p.k]
    if (k.block) {
      // a block put = its pieces at their quarter turns; a turned put turns the whole block: (u, v) -> (h - v, u)
      shaped = true
      for (const b of k.block.pieces) {
        const m = kinds[b.part].mark
        const rotation = ((p.turned ? b.rot + 90 : b.rot) % 360) as Rotation
        const x = p.turned ? edge + (p.x + k.h - b.dy) / GRID - b.sy : edge + (p.x + b.dx) / GRID
        const y = p.turned ? edge + (p.y + b.dx) / GRID : edge + (p.y + b.dy) / GRID
        placements.push({ mark: m, x: round(x, 4), y: round(y, 4), rotation })
      }
      continue
    }
    if (!k.pair) {
      placements.push({ mark: k.mark, x: round(edge + p.x / GRID, 4), y: round(edge + p.y / GRID, 4), rotation: p.turned ? 90 : 0 })
      continue
    }
    // a pair put = two pieces: A (turned pair as is, rotation 0) and B (rotation 180), each at its own box offset; the whole
    // pair rectangle is turned a quarter when the put is turned: (u, v) -> (h - v, u), the plateView turnPoint convention
    const { box: pb, a, b } = k.pair
    for (const [off, base] of [[a, 0], [b, 180]] as const) {
      const rotation = (p.turned ? base + 90 : base) as Rotation
      const x = p.turned ? edge + (p.x + k.h - off.y) / GRID - pb.sizeY : edge + (p.x + off.x) / GRID
      const y = p.turned ? edge + (p.y + off.x) / GRID : edge + (p.y + off.y) / GRID
      placements.push({ mark: k.mark, x: round(x, 4), y: round(y, 4), rotation, paired: true })
    }
  }
  const key = `${s.remnant ? `R${s.remnant.id}|` : ''}${s.widthMm}x${s.lengthMm}|${placements.map(p => `${p.mark}@${p.x},${p.y},${p.rotation}${p.paired ? 'p' : ''}`).join(';')}`
  const net = l.counts.reduce((a, c, i) => a + c * kinds[i].net, 0)
  return {
    key,
    row: {
      widthMm: s.widthMm,
      lengthMm: s.lengthMm,
      ...(s.marginMm != null ? { marginMm: s.marginMm } : {}),
      ...(s.remnant ? { remnant: { ...s.remnant } } : {}),
      repeat: l.repeat,
      pieces: placements.length,
      plateAreaM2: round(s.area / 1e6, 6),
      netAreaM2: round(net / 1e6, 6),
      nestingPct: round((net / s.area) * 100, 2),
      usedLengthMm: round(usedX + edge, 2),
      marks: kinds.filter(k => !k.pair && !k.block && pcsOf(l.counts, kinds, k) > 0).map(k => ({ mark: k.mark, pcs: pcsOf(l.counts, kinds, k) })),
      placements,
      ...(shaped ? { shaped: true as const } : {}), // block pieces: boxes overlap, the result check goes by the real outlines
      fill: net / s.area,
    },
  }
}

function toResult(input: NestInput, sheets: Sheet[], kinds: Kind[], all: Omit<Kind, 'i'>[], layouts: Layout[], tooBig: TooBig[], cutShort: boolean): PlateNestResult {
  const rows = new Map<string, Omit<NestPlate, 'no'> & { fill: number }>()
  for (const l of layouts) {
    const { key, row: made } = layoutRow(input, sheets, kinds, l)
    const row = rows.get(key)
    if (row) { row.repeat += l.repeat; continue }
    rows.set(key, made)
  }
  const plates: NestPlate[] = [...rows.entries()]
    .sort(([ka, a], [kb, b]) => {
      // CPP-ST-057: remnant rows first (offcutNo, then id), stock rows in today's order
      if (a.remnant || b.remnant) return a.remnant && b.remnant ? byKey(a.remnant.offcutNo, b.remnant.offcutNo) || a.remnant.id - b.remnant.id || b.fill - a.fill || byKey(ka, kb) : a.remnant ? -1 : 1
      return b.plateAreaM2 - a.plateAreaM2 || b.fill - a.fill || byKey(ka, kb)
    })
    .map(([, { fill: _fill, ...p }], i) => ({ no: i + 1, ...p }))
  const plateArea = layouts.reduce((a, l) => a + sheets[l.s].area * l.repeat, 0)
  const net = layouts.reduce((a, l) => a + l.repeat * l.counts.reduce((b, c, i) => b + c * kinds[i].net, 0), 0)
  const placedPcs = kinds.map(() => 0)
  const pairedMarks = new Set<string>()
  for (const l of layouts) l.counts.forEach((c, i) => {
    const k = kinds[i]
    if (k.block) { for (const b of k.block.pieces) placedPcs[b.part] += c * l.repeat; return }
    placedPcs[k.pair ? k.base! : i] += c * l.repeat * (k.pair ? 2 : 1)
    if (k.pair && c > 0) pairedMarks.add(k.mark)
  })
  const unplaced = kinds.filter(k => !k.pair && !k.block && placedPcs[k.i] < k.qty).map(k => ({ mark: k.mark, qty: k.qty - placedPcs[k.i] }))
  const mix = new Map<string, { widthMm: number; lengthMm: number; plates: number }>()
  let remnantPlates = 0
  for (const p of plates) {
    if (p.remnant) { remnantPlates += p.repeat; continue } // stockMix lists stock sizes only
    const k = `${p.widthMm}x${p.lengthMm}`
    const m = mix.get(k) ?? { widthMm: p.widthMm, lengthMm: p.lengthMm, plates: 0 }
    m.plates += p.repeat
    mix.set(k, m)
  }
  return {
    grade: input.grade,
    thicknessMm: input.thicknessMm,
    spacingMm: input.spacingMm,
    marginMm: input.marginMm,
    kerfMm: input.kerfMm,
    parts: partsOf(all, kinds, pairedMarks),
    plates,
    totals: {
      plates: planPlates(layouts),
      pieces: plates.reduce((a, p) => a + p.pieces * p.repeat, 0),
      plateAreaM2: round(plateArea / 1e6, 6),
      netAreaM2: round(net / 1e6, 6),
      nestingPct: plateArea ? round((net / plateArea) * 100, 2) : 0,
      stockMix: [...mix.values()].sort((a, b) => b.widthMm * b.lengthMm - a.widthMm * a.lengthMm),
      ...(remnantPlates ? { remnantPlates } : {}),
    },
    tooBig,
    unplaced,
    cutShort,
  }
}

/**
 * The result is checked before it goes out (a failure is a 500, never a wrong plan). Checks on boxes are conservative:
 * real outlines are at least as far apart. The true-shape story must move these checks to polygons.
 */
export function assertResult(input: NestInput, r: PlateNestResult, mode: 'most-parts' | 'parts-offcut' = 'most-parts') {
  const fail = (what: string) => { throw new Error(`CP-Plate-Test: nesting failed the check — ${what}`) }
  // each plate keeps margin + kerf of its own size (CPP-ST-039, CPP-D-19)
  const edgeOf = new Map(input.stock.map(s => [`${Math.min(s.widthMm, s.lengthMm)}x${Math.max(s.widthMm, s.lengthMm)}`, marginOf(input, s) + input.kerfMm]))
  const gap = input.spacingMm + input.kerfMm
  const box = new Map(r.parts.map(p => [p.mark, p]))
  const outerOf = new Map(input.parts.map(p => [p.mark, p.outer]))
  // CPP-ST-052: one mark, one entry; a second entry would be a second pair variant of the same mark (CPP-D-91)
  const listed = new Set<string>()
  for (const p of r.parts) {
    if (listed.has(p.mark)) fail(`${p.mark}: listed twice in parts, two pair variants`)
    listed.add(p.mark)
  }
  // CPP-ST-048 (1): a pair's turn is within 45 degrees and its box is the box of the input outline turned by it
  for (const p of r.parts) {
    if (!p.pair) continue
    if (!(Math.abs(p.pair.turnDeg) <= 45)) fail(`${p.mark}: pair turned ${p.pair.turnDeg}°`)
    const o = outerOf.get(p.mark)
    if (!o) fail(`${p.mark} is not a part of this group`)
    const rad = (p.pair.turnDeg * Math.PI) / 180
    const want = boxOf(p.pair.turnDeg ? turnLoop(o!, Math.cos(rad), Math.sin(rad)) : o!)
    for (const f of ['minX', 'minY', 'sizeX', 'sizeY'] as const) if (Math.abs(want[f] - p.pair.box[f]) > EPS) fail(`${p.mark}: the pair box is not the box of the turned outline`)
  }
  // real outline of a placed piece (CPP-ST-048 (3)), flattened, quarter-turned about its box, moved to (x, y); memo per mark/pair/rotation
  // any angle (plate-shape pieceShape): a quarter turn uses the exact formulas, another angle turnLoop + its box
  const flat = new Map<string, ReturnType<typeof pieceShape>>()
  const localOf = (q: { mark: string; paired?: true; rotation: number }) => {
    const fk = `${q.mark}|${q.paired ? 1 : 0}|${q.rotation}`
    let sh = flat.get(fk)
    if (!sh) { sh = pieceShape(outerOf.get(q.mark)!, box.get(q.mark)!, !!q.paired, q.rotation); flat.set(fk, sh) }
    return sh
  }
  const shapeOf = (q: { mark: string; paired?: true; rotation: number; x: number; y: number }) => localOf(q).poly.map(p => ({ x: p.x + q.x, y: p.y + q.y }))
  const clearMemo = new Map<string, boolean>()
  const want = new Map(input.parts.map(p => [p.mark, p.qty]))
  const placed = new Map<string, number>()
  const rem = new Map((input.remnantStock ?? []).map(r => [r.id, r]))
  const remUsed = new Map<number, number>()
  const sizes = new Set(input.stock.map(s => `${Math.min(s.widthMm, s.lengthMm)}x${Math.max(s.widthMm, s.lengthMm)}`))
  let plates = 0
  let remnantPlates = 0
  let pieces = 0
  let plateArea = 0
  let netArea = 0
  for (const p of r.plates) {
    const tag = `plate ${p.no} (${fmt(p.widthMm)} x ${fmt(p.lengthMm)})`
    let edge: number
    if (p.remnant) {
      // CPP-ST-057: the size is the picked remnant's, used at most `count` times, edge as stock (group margin + kerf)
      const e = rem.get(p.remnant.id)
      if (!e) fail(`${tag}: remnant ${p.remnant.offcutNo} was not picked`)
      if (p.widthMm !== Math.min(e!.widthMm, e!.lengthMm) || p.lengthMm !== Math.max(e!.widthMm, e!.lengthMm) || p.remnant.offcutNo !== e!.offcutNo) fail(`${tag}: size or offcut no. is not that of remnant ${p.remnant.offcutNo}`)
      remUsed.set(p.remnant.id, (remUsed.get(p.remnant.id) ?? 0) + p.repeat)
      if (remUsed.get(p.remnant.id)! > e!.count) fail(`remnant ${p.remnant.offcutNo} used ${remUsed.get(p.remnant.id)} times, ${e!.count} picked`)
      edge = input.marginMm + input.kerfMm
    } else {
      if (!sizes.has(`${p.widthMm}x${p.lengthMm}`)) fail(`${tag} is not a checked stock size`)
      edge = edgeOf.get(`${p.widthMm}x${p.lengthMm}`)!
    }
    if (!Number.isInteger(p.repeat) || p.repeat < 1) fail(`${tag} repeats ${p.repeat} times`)
    if (p.pieces !== p.placements.length || p.marks.reduce((a, m) => a + m.pcs, 0) !== p.pieces) fail(`${tag}: pieces, marks and placements do not agree`)
    const feet = p.placements.map(q => {
      const quarterTurn = [0, 90, 180, 270].includes(q.rotation)
      if (!Number.isFinite(q.rotation) || q.rotation < 0 || q.rotation >= 360 || (!quarterTurn && (!p.shaped || !q.box))) fail(`${tag}: ${q.mark} turned ${q.rotation}°`)
      const b = box.get(q.mark)
      if (!b) fail(`${tag}: ${q.mark} is not a part of this group`)
      if (q.paired && !b!.pair) fail(`${tag}: ${q.mark} is paired but its part has no pair`)
      const own = q.paired ? b!.pair!.box : b!.box // a paired piece has its own box, never the pair's rectangle
      let sx = q.rotation % 180 === 0 ? own.sizeX : own.sizeY
      let sy = q.rotation % 180 === 0 ? own.sizeY : own.sizeX
      if (!quarterTurn) {
        // the sent box must be the box of the outline turned by this angle
        const want = localOf(q).box!
        for (const f of ['minX', 'minY', 'sizeX', 'sizeY'] as const) if (Math.abs(want[f] - q.box![f]) > EPS) fail(`${tag}: ${q.mark} box is not the box of its outline turned ${q.rotation}°`)
        sx = q.box!.sizeX
        sy = q.box!.sizeY
      }
      if (q.x < edge - EPS || q.y < edge - EPS || q.x + sx > p.lengthMm - edge + EPS || q.y + sy > p.widthMm - edge + EPS) fail(`${tag}: ${q.mark} at (${fmt(q.x)}, ${fmt(q.y)}) is closer to the edge than ${fmt(edge)} mm`)
      return { m: q.mark, x0: q.x, y0: q.y, x1: q.x + sx, y1: q.y + sy, q }
    })
    const counted = new Map<string, number>()
    for (const f of feet) counted.set(f.m, (counted.get(f.m) ?? 0) + 1)
    for (const m of p.marks) if (counted.get(m.mark) !== m.pcs) fail(`${tag}: ${m.mark} listed ${m.pcs} times, placed ${counted.get(m.mark) ?? 0}`)
    // a shaped plate: every two pieces at least spacing + kerf apart on their real outlines (boxes may overlap)
    if (p.shaped) {
      const clash = outlineClash(feet.map(f => ({ m: f.m, x0: f.x0, y0: f.y0, x1: f.x1, y1: f.y1, poly: () => shapeOf(f.q) })), gap)
      if (clash) fail(`${tag}: ${clash} are closer than ${fmt(gap)} mm`)
    }
    // every pair at least spacing + kerf apart in x or in y (sweep along x)
    feet.sort((a, b) => a.x0 - b.x0)
    for (let i = 0; i < feet.length && !p.shaped; i++) {
      for (let j = i + 1; j < feet.length && feet[j].x0 < feet[i].x1 + gap - EPS; j++) {
        const a = feet[i]
        const b = feet[j]
        const apartY = b.y0 >= a.y1 + gap - EPS || a.y0 >= b.y1 + gap - EPS
        if (apartY) continue
        // boxes closer than the gap: only a pair may be here, and then the real outlines must be a gap + 0.2 mm apart (the pair's flattening allowance)
        if (!a.q.paired && !b.q.paired) fail(`${tag}: ${a.m} and ${b.m} are closer than ${fmt(gap)} mm`)
        const mk = `${a.m}|${a.q.paired ? 1 : 0}|${a.q.rotation}|${b.m}|${b.q.paired ? 1 : 0}|${b.q.rotation}|${round(b.q.x - a.q.x, 3)}|${round(b.q.y - a.q.y, 3)}`
        let ok = clearMemo.get(mk)
        if (ok === undefined) { ok = clear(shapeOf(a.q), shapeOf(b.q), gap + 0.2 - EPS); clearMemo.set(mk, ok) }
        if (!ok) fail(`${tag}: ${a.m} and ${b.m} are closer than ${fmt(gap)} mm`)
      }
    }
    const net = p.marks.reduce((a, m) => a + m.pcs * box.get(m.mark)!.netAreaM2, 0)
    const area = (p.widthMm * p.lengthMm) / 1e6
    if (Math.abs(p.plateAreaM2 - area) > 1e-5 || Math.abs(p.netAreaM2 - net) > 1e-5 || Math.abs(p.nestingPct - (net / area) * 100) > 0.011) fail(`${tag}: areas or % do not add up`)
    if (mode === 'most-parts' && p.leftover && input.remnant) {
      // CPP-ST-058 (CPP-D-115): at most 2 rectangles inside the plate, each passes the rule and is clear of every part by gap + kerf; plate = net + scrap + remnants
      const lo = p.leftover
      const rr = { ...input.remnant, minAreaM2: input.remnant.minAreaM2 ?? MIN_REMNANT_AREA_M2 }
      const clearMm = rr.gapMm + input.kerfMm
      if (lo.remnants.length > 2) fail(`${tag}: ${lo.remnants.length} remnants, at most 2`)
      for (const m of lo.remnants) {
        const xs = m.pts.map(q => q.x)
        const ys = m.pts.map(q => q.y)
        const x0 = Math.min(...xs)
        const x1 = Math.max(...xs)
        const y0 = Math.min(...ys)
        const y1 = Math.max(...ys)
        if (m.shape !== 'rectangle') fail(`${tag}: remnant R${m.no} is not a rectangle`)
        if (x0 < -EPS || y0 < -EPS || x1 > p.lengthMm + EPS || y1 > p.widthMm + EPS) fail(`${tag}: remnant R${m.no} is outside the plate`)
        const w = x1 - x0
        const h = y1 - y0
        if (w * h < rr.minAreaM2 * 1e6 - 1 || Math.min(w, h) < rr.minShortMm - EPS || Math.max(w, h) < rr.minLongMm - EPS) fail(`${tag}: remnant R${m.no} does not pass the remnant rule`)
        for (const f of feet) if (f.x1 > x0 - clearMm + EPS && f.x0 < x1 + clearMm - EPS && f.y1 > y0 - clearMm + EPS && f.y0 < y1 + clearMm - EPS) fail(`${tag}: ${f.m} is closer than ${fmt(clearMm)} mm to remnant R${m.no}`)
      }
      if (Math.abs(p.plateAreaM2 - (p.netAreaM2 + lo.scrapAreaM2 + lo.remnantAreaM2)) > 1e-6) fail(`${tag}: plate area is not net + scrap + remnants`)
    }
    for (const m of p.marks) placed.set(m.mark, (placed.get(m.mark) ?? 0) + m.pcs * p.repeat)
    plates += p.repeat
    if (p.remnant) remnantPlates += p.repeat
    pieces += p.pieces * p.repeat
    plateArea += area * p.repeat
    netArea += net * p.repeat
  }
  const big = new Set(r.tooBig.map(t => t.mark))
  const left = new Map(r.unplaced.map(u => [u.mark, u.qty]))
  if (left.size && !r.cutShort) fail('pieces are left off a plan that was not cut short')
  for (const [mark, qty] of want) {
    const n = placed.get(mark) ?? 0
    if (big.has(mark)) {
      if (n || left.has(mark)) fail(`${mark} is placed or left off and also listed as too big`)
      if (r.tooBig.find(t => t.mark === mark)!.qty !== qty) fail(`${mark}: too-big quantity is not ${qty}`)
    } else if (n + (left.get(mark) ?? 0) !== qty || (left.get(mark) ?? 1) < 1) fail(`${mark}: ${qty} pcs needed, ${n} placed, ${left.get(mark) ?? 0} left off`)
  }
  for (const mark of [...placed.keys(), ...big, ...left.keys()]) if (!want.has(mark)) fail(`${mark} placed or listed but not asked for`)
  const t = r.totals
  if (t.plates !== plates || t.pieces !== pieces || Math.abs(t.plateAreaM2 - plateArea) > 1e-4 || Math.abs(t.netAreaM2 - netArea) > 1e-4 || (plateArea > 0 && Math.abs(t.nestingPct - (netArea / plateArea) * 100) > 0.011))
    fail('the totals do not add up')
  if ((t.remnantPlates ?? 0) !== remnantPlates) fail('the remnant plate count does not add up')
  if (t.stockMix.reduce((a, m) => a + m.plates, 0) !== plates - remnantPlates) fail('the stock mix does not add up')
}
