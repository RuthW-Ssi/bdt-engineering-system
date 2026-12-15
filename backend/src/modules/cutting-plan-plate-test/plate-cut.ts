import type { NestPlate, PlateNestResult } from './plate-nester'
import { cutLinesOf, KG_PER_M2_PER_MM, partFeet, PlateLeftover, Remnant, RemnantRule } from './plate-remnant'

// CPP-ST-058 (CPP-D-113, CPP-D-115): the cuts of mode Most parts. A plate is cut with at most 2 straight through-cuts (a cross
// cut and/or a lengthwise cut), on the high-x and high-y side only (the packers start at the origin). Pure maths, mm.
// Frame as plate-remnant.ts: origin lower-left, x along the length L, y along the width W.

export interface CutRect { x0: number; y0: number; x1: number; y1: number }
const EPS_MM2 = 1 // the tolerance of CPP-D-112: within 1 mm² two plans are the same steel used
const EPS_MM = 1e-6

const passes = (r: CutRect, rule: RemnantRule) => {
  const w = r.x1 - r.x0
  const h = r.y1 - r.y0
  return w > 0 && h > 0 && w * h >= (rule.minAreaM2 ?? 0) * 1e6 - EPS_MM2 && Math.min(w, h) >= rule.minShortMm - EPS_MM && Math.max(w, h) >= rule.minLongMm - EPS_MM
}
const areaOf = (r: CutRect) => (r.x1 - r.x0) * (r.y1 - r.y0)

/**
 * The best of 4 guillotine options for a plate L x W whose parts end at ext {x1, y1} (plate frame, mm); null = no parts.
 * c = remnant gap + kerf. X = min(L, x1 + c), Y = min(W, y1 + c). Options: (1) cross then length [X,L]x[0,W] + [0,X-kerf]x[Y,W];
 * (2) length then cross [0,L]x[Y,W] + [X,L]x[0,Y-kerf]; (3) cross only; (4) length only. Pieces that fail the rule are dropped.
 * Best = most area; tie within 1 mm²: the bigger single piece, then option order.
 */
export function twoCuts(L: number, W: number, ext: { x1: number; y1: number } | null, rule: RemnantRule, kerfMm: number): { rects: CutRect[]; areaMm2: number } {
  const c = rule.gapMm + kerfMm
  const X = ext ? Math.min(L, ext.x1 + c) : 0
  const Y = ext ? Math.min(W, ext.y1 + c) : 0
  const options: CutRect[][] = [
    [{ x0: X, y0: 0, x1: L, y1: W }, { x0: 0, y0: Y, x1: X - kerfMm, y1: W }],
    [{ x0: 0, y0: Y, x1: L, y1: W }, { x0: X, y0: 0, x1: L, y1: Y - kerfMm }],
    [{ x0: X, y0: 0, x1: L, y1: W }],
    [{ x0: 0, y0: Y, x1: L, y1: W }],
  ]
  let best: { rects: CutRect[]; area: number; big: number } | null = null
  for (const o of options) {
    const rects = o.filter(r => passes(r, rule))
    const area = rects.reduce((a, r) => a + areaOf(r), 0)
    const big = Math.max(0, ...rects.map(areaOf))
    if (!best || area > best.area + EPS_MM2 || (Math.abs(area - best.area) <= EPS_MM2 && big > best.big + EPS_MM2)) best = { rects, area, big }
  }
  return { rects: best!.rects, areaMm2: best!.area }
}

/** Steel used of ONE plate in m²: plate area minus the kept rectangular remnants. The one helper every caller uses (nester score, bench, CPP-ST-057). */
export function steelUsedM2(plate: Pick<NestPlate, 'plateAreaM2' | 'leftover'>): number {
  return plate.plateAreaM2 - (plate.leftover?.remnants.filter(r => r.shape === 'rectangle').reduce((a, r) => a + r.areaM2, 0) ?? 0)
}

/** The leftover of one plate made by the 2 cuts: kind 'strip', shape 'rectangle', one cut line per edge that is not a plate edge. */
export function cutLeftover(plate: Pick<NestPlate, 'widthMm' | 'lengthMm' | 'plateAreaM2' | 'netAreaM2' | 'placements'>, result: Pick<PlateNestResult, 'parts' | 'kerfMm' | 'thicknessMm'>, rule: RemnantRule): PlateLeftover {
  const L = plate.lengthMm
  const W = plate.widthMm
  const feet = partFeet(plate, result)
  const ext = feet.length ? { x1: Math.max(...feet.map(f => f.x1)), y1: Math.max(...feet.map(f => f.y1)) } : null
  const kgPerM2 = result.thicknessMm * KG_PER_M2_PER_MM
  const r4 = (v: number) => Math.round(v * 1e4) / 1e4
  const remnants: Remnant[] = twoCuts(L, W, ext, rule, result.kerfMm).rects.map((r, i) => {
    const w = r.x1 - r.x0
    const h = r.y1 - r.y0
    const areaM2 = (w * h) / 1e6
    return {
      no: i + 1, kind: 'strip', shape: 'rectangle',
      pts: [{ x: r4(r.x0), y: r4(r.y0) }, { x: r4(r.x1), y: r4(r.y0) }, { x: r4(r.x1), y: r4(r.y1) }, { x: r4(r.x0), y: r4(r.y1) }],
      widthMm: r4(Math.min(w, h)), lengthMm: r4(Math.max(w, h)), sidesMm: null, acrossMm: null, areaM2, weightKg: areaM2 * kgPerM2,
    }
  })
  const cuts = cutLinesOf(remnants, L, W)
  const remnantAreaM2 = remnants.reduce((a, r) => a + r.areaM2, 0)
  const scrapAreaM2 = Math.max(0, plate.plateAreaM2 - plate.netAreaM2 - remnantAreaM2)
  const cutMm = cuts.reduce((a, c) => a + Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y), 0)
  return { remnants, cuts, remnantAreaM2, remnantKg: remnantAreaM2 * kgPerM2, scrapAreaM2, scrapKg: scrapAreaM2 * kgPerM2, kgPerM2, cutMm }
}
