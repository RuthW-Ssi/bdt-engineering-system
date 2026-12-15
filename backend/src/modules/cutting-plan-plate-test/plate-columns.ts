// CPP-ST-058 (CPP-ST-044 step 2): the column fill try. Tao's criterion in code form: pieces stand in columns across the full usable
// width, the columns stack from the plate origin, so the block ends as soon as it can. Pure, grid units as plate-beam.ts.

export interface ColItem { w: number; h: number; qty: number } // w, h include the gap G (grid units); qty unused here (counts rule)
export interface ColPut { k: number; x: number; y: number; turned: boolean }
const GRID = 100
const MAX_CELLS = 8_000_000 // DP table guard: past it a column is filled greedily in the same preference order (deterministic)

/**
 * axis 'x': columns run across the full usable width W and stack along x from 0. lie false = each piece turned so its LONG side lies
 * along W when that fits, else the other turn; lie true = the short side along W. axis 'y' = the same with x and y swapped (rows
 * along L, stacked from y = 0). Loop: open a column of the widest across-size left (tie: lower kind index); take the subset of the
 * pieces left whose along-sizes add up to the most <= the usable side (whole-mm subset-sum DP, sizes rounded up, the side down; tie:
 * more pieces as wide as the column, then lower kind index); stack them from 0. Stop when a column does not fit or nothing fits.
 * The caller checks the returned counts. meter.work += candidates x side_mm / 1000 per column.
 */
export function columnPack(items: ColItem[], counts: number[], L: number, W: number, axis: 'x' | 'y', lie: boolean, meter: { work: number }): { puts: ColPut[]; counts: number[] } {
  const alongMax = axis === 'x' ? W : L // usable side the column runs along
  const acrossMax = axis === 'x' ? L : W // the stack direction
  const left = [...counts]
  const out = items.map(() => 0)
  const puts: ColPut[] = []
  // per kind: { across, along, turned } or null when the kind fits neither way
  const dir = items.map((it): { across: number; along: number; turned: boolean } | null => {
    const long = Math.max(it.w, it.h)
    const short = Math.min(it.w, it.h)
    const pref = lie ? [short, long] : [long, short]
    const along = pref.find(a => a <= alongMax)
    if (along === undefined) return null
    const across = along === it.h ? it.w : it.h
    // axis x: x-size = turned ? h : w, y-size = turned ? w : h. axis y: x-size = turned ? h : w is the along size.
    let turned: boolean
    if (axis === 'x') turned = along === it.w && along !== it.h // y-size must be `along`
    else turned = !(along === it.w) // x-size must be `along`
    return { across, along, turned }
  })
  const sideMm = Math.floor(alongMax / GRID + 1e-9)
  let pos = 0
  for (;;) {
    let width = 0
    for (let i = 0; i < items.length; i++) if (left[i] > 0 && dir[i] && dir[i]!.across > width) width = dir[i]!.across
    if (width === 0 || pos + width > acrossMax) break
    // candidate pieces, one entry each: full-width ones first, then narrower ones, each group by kind index
    const cand: { k: number; mm: number }[] = []
    for (const full of [true, false]) {
      for (let i = 0; i < items.length; i++) {
        const d = dir[i]
        if (!d || left[i] <= 0 || (d.across === width) !== full) continue
        const mm = Math.ceil(d.along / GRID - 1e-9)
        const n = Math.min(left[i], mm > 0 ? Math.floor(sideMm / mm) : left[i])
        for (let c = 0; c < n; c++) cand.push({ k: i, mm })
      }
    }
    if (!cand.length) break
    meter.work += (cand.length * sideMm) / 1000
    const take = pick(cand, width, dir, sideMm)
    if (!take.length) break
    let at = 0
    for (const c of take) {
      const d = dir[c.k]!
      puts.push(axis === 'x' ? { k: c.k, x: pos, y: at, turned: d.turned } : { k: c.k, x: at, y: pos, turned: d.turned })
      at += d.along
      left[c.k]--
      out[c.k]++
    }
    pos += width
  }
  return { puts, counts: out }
}

/** The subset (candidate indices in order) with the largest sum <= side; tie: more full-width pieces, then earlier ones. */
function pick(cand: { k: number; mm: number }[], width: number, dir: ({ across: number } | null)[], side: number): { k: number; mm: number }[] {
  const n = cand.length
  const total = cand.reduce((a, c) => a + c.mm, 0)
  if (total <= side) return cand
  const fw = cand.map(c => (dir[c.k]!.across === width ? 1 : 0))
  if ((n + 1) * (side + 1) > MAX_CELLS) {
    const res: typeof cand = []
    let s = 0
    for (const c of cand) if (s + c.mm <= side) { res.push(c); s += c.mm }
    return res
  }
  // F[i][s] = most full-width pieces among items i.. whose sizes add up to exactly s; -1 = not reachable
  const w = side + 1
  const F = new Int16Array((n + 1) * w).fill(-1)
  F[n * w] = 0
  for (let i = n - 1; i >= 0; i--) {
    const a = cand[i].mm
    const row = i * w
    const nxt = (i + 1) * w
    for (let s = 0; s <= side; s++) {
      let v = F[nxt + s]
      if (s >= a) {
        const t = F[nxt + s - a]
        if (t >= 0 && t + fw[i] > v) v = t + fw[i]
      }
      F[row + s] = v
    }
  }
  let s = side
  while (s > 0 && F[s] < 0) s--
  const res: typeof cand = []
  for (let i = 0; i < n && s > 0; i++) {
    const a = cand[i].mm
    if (s >= a && F[(i + 1) * w + s - a] >= 0 && F[(i + 1) * w + s - a] + fw[i] === F[i * w + s]) { res.push(cand[i]); s -= a }
  }
  return res
}
