import { Meter } from './plate-pair'

// CPP-ST-053: a one-plate rectangle packer, deterministic (no clock, no random numbers). Corner-forced MaxRects + beam search with greedy roll-outs.
//  - the next piece always goes to the "first" free corner (least x then y, or least y then x), so a state is a sequence of
//    "which piece here" choices (or "leave this corner empty");
//  - every child is scored by finishing it greedily (roll-out); the best `width` children stay;
//  - stops as soon as a roll-out places every piece.
// Sizes are whole grid units and already include the gap (as in plate-nester: w + G inside L + G).
export interface Item { w: number; h: number; qty: number }
/** One placed piece; the same shape as the nester's Put (kept here so the nester and this file do not import each other). */
export interface BeamPut { k: number; x: number; y: number; turned: boolean }
interface Rect { x: number; y: number; w: number; h: number }
interface State { free: Rect[]; left: number[]; puts: BeamPut[]; area: number }

function split(free: Rect[], r: Rect, minSide: number, m: Meter): Rect[] {
  const keep: Rect[] = []
  const add: Rect[] = []
  for (const f of free) {
    if (r.x >= f.x + f.w || r.x + r.w <= f.x || r.y >= f.y + f.h || r.y + r.h <= f.y) { keep.push(f); continue }
    if (r.x > f.x) add.push({ x: f.x, y: f.y, w: r.x - f.x, h: f.h })
    if (r.x + r.w < f.x + f.w) add.push({ x: r.x + r.w, y: f.y, w: f.x + f.w - r.x - r.w, h: f.h })
    if (r.y > f.y) add.push({ x: f.x, y: f.y, w: f.w, h: r.y - f.y })
    if (r.y + r.h < f.y + f.h) add.push({ x: f.x, y: r.y + r.h, w: f.w, h: f.y + f.h - r.y - r.h })
  }
  const inside = (a: Rect, b: Rect) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h
  m.work += free.length + add.length * (add.length + keep.length)
  const out = keep
  for (let i = 0; i < add.length; i++) {
    const a = add[i]
    if (a.w < minSide || a.h < minSide) continue
    if (keep.some(b => inside(a, b))) continue
    if (add.some((b, j) => j !== i && inside(a, b) && (!inside(b, a) || j < i))) continue
    out.push(a)
  }
  return out
}

/** Area of the union of the free rectangles (they overlap): what can still take a piece. */
function unionArea(free: Rect[], m: Meter): number {
  const xs = [...new Set(free.flatMap(f => [f.x, f.x + f.w]))].sort((a, b) => a - b)
  m.work += xs.length * free.length
  let area = 0
  for (let i = 0; i + 1 < xs.length; i++) {
    const iv: [number, number][] = []
    for (const f of free) if (f.x <= xs[i] && f.x + f.w >= xs[i + 1]) iv.push([f.y, f.y + f.h])
    iv.sort((a, b) => a[0] - b[0])
    let end = -Infinity
    let len = 0
    for (const [a, b2] of iv) { if (b2 <= end) continue; len += b2 - Math.max(a, end); end = b2 }
    area += len * (xs[i + 1] - xs[i])
  }
  return area
}
type Corner = 'x' | 'y'
function cornerOf(free: Rect[], c: Corner): Rect | null {
  let best: Rect | null = null
  for (const f of free) {
    if (!best) { best = f; continue }
    if (c === 'x' ? f.x < best.x || (f.x === best.x && f.y < best.y) : f.y < best.y || (f.y === best.y && f.x < best.x)) best = f
  }
  return best
}
interface Move { k: number; turned: boolean; w: number; h: number; s1: number; s2: number }
/** Pieces that fit at the corner (cx, cy), best first: least short-side leftover in the tightest free rectangle there, then the bigger piece. */
function movesAt(items: Item[], st: State, cx: number, cy: number, m: Meter): Move[] {
  const at = st.free.filter(f => f.x === cx && f.y === cy)
  const out: Move[] = []
  m.work += items.length * at.length * 2
  for (let k = 0; k < items.length; k++) {
    if (st.left[k] === 0) continue
    const it = items[k]
    for (const turned of it.w === it.h ? [false] : [false, true]) {
      const w = turned ? it.h : it.w
      const h = turned ? it.w : it.h
      let s1 = Infinity
      for (const f of at) if (w <= f.w && h <= f.h) s1 = Math.min(s1, Math.min(f.w - w, f.h - h))
      if (s1 === Infinity) continue
      if (out.some(o => o.w === w && o.h === h)) continue // same footprint from another kind: one is enough (the earlier kind first)
      out.push({ k, turned, w, h, s1, s2: w * h })
    }
  }
  return out.sort((a, b) => a.s1 - b.s1 || b.s2 - a.s2 || a.k - b.k || Number(a.turned) - Number(b.turned))
}
function apply(items: Item[], st: State, mv: Move, cx: number, cy: number, minSide: number, m: Meter): State {
  const left = st.left.slice()
  left[mv.k]--
  return { free: split(st.free, { x: cx, y: cy, w: mv.w, h: mv.h }, minSide, m), left, puts: [...st.puts, { k: mv.k, x: cx, y: cy, turned: mv.turned }], area: st.area + mv.w * mv.h }
}
const dropCorner = (st: State, cx: number, cy: number): State => ({ ...st, free: st.free.filter(f => !(f.x === cx && f.y === cy)) })
function rollout(items: Item[], st0: State, c: Corner, minSide: number, m: Meter): State {
  let st = st0
  for (;;) {
    const f = cornerOf(st.free, c)
    if (!f) return st
    const mv = movesAt(items, st, f.x, f.y, m)
    st = mv.length ? apply(items, st, mv[0], f.x, f.y, minSide, m) : dropCorner(st, f.x, f.y)
  }
}
/**
 * The most gap-inflated area of `qty` on one L x W plate. Returns the best state found (all = every piece placed).
 * width = states kept per step, branch = moves tried per state, cap = work units (deterministic stop).
 */
export function beamPack(items: Item[], qty: number[], L: number, W: number, o: { width: number; branch: number; cap: number }, m: Meter = { work: 0 }): { puts: BeamPut[]; counts: number[]; all: boolean } {
  const total = qty.reduce((a, q, k) => a + q * items[k].w * items[k].h, 0)
  const minSide = Math.min(...items.filter((_, k) => qty[k] > 0).map(it => Math.min(it.w, it.h)))
  let best: State | null = null
  const better = (a: State, b: State | null) => !b || a.area > b.area
  const start = m.work
  outer: for (const c of ['x', 'y'] as Corner[]) {
    let beam: State[] = [{ free: [{ x: 0, y: 0, w: L, h: W }], left: qty.slice(), puts: [], area: 0 }]
    while (beam.length) {
      const kids: { st: State; score: number; room: number; key: string }[] = []
      for (const st0 of beam) {
        let st = st0
        let f = cornerOf(st.free, c)
        let mv: Move[] = []
        while (f && !(mv = movesAt(items, st, f.x, f.y, m)).length) { st = dropCorner(st, f.x, f.y); f = cornerOf(st.free, c) }
        if (!f) continue
        const tries: (Move | null)[] = mv.slice(0, o.branch)
        tries.push(null) // leave this corner empty on purpose
        for (const t of tries) {
          const kid = t ? apply(items, st, t, f.x, f.y, minSide, m) : dropCorner(st, f.x, f.y)
          const end = rollout(items, kid, c, minSide, m)
          if (better(end, best)) best = end
          if (end.area === total) break outer
          const room = unionArea(kid.free, m) - (total - kid.area) // free area left over after every remaining piece: < 0 = not all can fit
          kids.push({ st: kid, score: end.area, room, key: kid.puts.map(p => `${items[p.k].w},${items[p.k].h},${p.x},${p.y},${p.turned ? 1 : 0}`).sort().join(';') + '|' + kid.free.length })
          if (m.work - start > o.cap) break outer
        }
      }
      kids.sort((a, b) => b.score - a.score || b.room - a.room) // stable: ties keep the order they were made in
      const seen = new Set<string>()
      beam = []
      for (const k of kids) { if (seen.has(k.key)) continue; seen.add(k.key); beam.push(k.st); if (beam.length >= o.width) break }
    }
  }
  const counts = items.map(() => 0)
  if (!best) return { puts: [], counts, all: false }
  for (const p of best!.puts) counts[p.k]++
  return { puts: best!.puts, counts, all: best!.area === total }
}
