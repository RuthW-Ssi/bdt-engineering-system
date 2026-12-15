import type { PlateHole, PlatePart, PlateV } from '../../api/cutting-plan-plate-test'

// CP-Plate-Test square-up on the client (CPP-ST-035, CPP-D-62 a, 2026-12-02). The parse finds each part's narrowest-box
// turn (square); this is the one place that applies it, when the narrowing is at least the page value ("Square up if
// narrower by", suggested 20 mm). Everything after it (the /nest outline, the plate view, remnants, torch path, step 1)
// reads the part this returns, so they all see one geometry. Net area, weight, cut length and the hole list are not
// touched: they were worked out on the NC1 outline.

export const SQUARE_SUGGESTED_MM = 20

const round = (v: number, dp: number) => Math.round(v * 10 ** dp) / 10 ** dp
const turn = (x: number, y: number, c: number, s: number) => ({ x: x * c - y * s, y: x * s + y * c })

/**
 * The part turned by square.deg about (0, 0) when square.narrowingMm >= thresholdMm; otherwise the same part object.
 * A null threshold (field empty) turns nothing. Same maths and rounding as the backend plate-turn.ts: outline and inner
 * loops 4 dp (r kept: a turn never mirrors), hole centres 3 dp, a slot vector turned as a vector, 3 dp.
 */
export function applySquare<T extends PlatePart>(part: T, thresholdMm: number | null): T {
  const sq = part.square
  if (!sq || thresholdMm == null || !(sq.narrowingMm >= thresholdMm)) return part
  return { ...part, turnDeg: sq.deg, geometry: turnGeometry(part.geometry, sq.deg) }
}

/** CPP-ST-048: a geometry turned by deg about (0, 0), same maths and rounding as applySquare; deg 0 returns g itself. */
export function turnGeometry(g: PlatePart['geometry'], deg: number): PlatePart['geometry'] {
  if (!deg) return g
  const t = (deg * Math.PI) / 180
  const c = Math.cos(t)
  const s = Math.sin(t)
  const loop = (l: PlateV[]): PlateV[] => l.map(q => { const p = turn(q.x, q.y, c, s); return { x: round(p.x, 4), y: round(p.y, 4), r: q.r } })
  const hole = (h: PlateHole): PlateHole => {
    const p = turn(h.x, h.y, c, s)
    const out: PlateHole = { ...h, x: round(p.x, 3), y: round(p.y, 3) }
    if (h.slot) { const v = turn(h.slot.dx, h.slot.dy, c, s); out.slot = { dx: round(v.x, 3), dy: round(v.y, 3) } }
    return out
  }
  return { outer: loop(g.outer), inner: g.inner.map(loop), holes: g.holes.map(hole) }
}

/** The box step 1 shows: the turned box when the part is turned, else the NC1 outline box (both from the backend boxOf). */
export const shownBox = (p: PlatePart) => (p.turnDeg && p.square ? p.square.boxMm : p.outerMm)
