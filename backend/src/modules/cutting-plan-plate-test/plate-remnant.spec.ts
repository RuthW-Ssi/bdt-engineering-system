import type { NestPlate, PlateNestResult } from './plate-nester'
import { bestCut, LEGACY_REMNANT, partFeet, plateLeftover } from './plate-remnant'
import type { P, PlateLeftover } from './plate-remnant'

// CPP-ST-012 / ST-014 / REQ-009 (CPP-D-26, D-27) / CPP-D-28. Synthetic boxes only (CPP-D-12).
// Plate 1,524 x 6,000, margin 10, kerf 3, 12 mm (94.2 kg/m²). Clearance part -> remnant = gap 18 + kerf 3 = 21 mm.
type Part = { mark: string; w: number; h: number; x: number; y: number }
function nest(parts: Part[], plate = { W: 1524, L: 6000 }): { plate: NestPlate; result: PlateNestResult } {
  const net = parts.reduce((a, p) => a + (p.w * p.h) / 1e6, 0)
  const area = (plate.W * plate.L) / 1e6
  const p: NestPlate = {
    no: 1, widthMm: plate.W, lengthMm: plate.L, repeat: 1, pieces: parts.length, plateAreaM2: area, netAreaM2: net, nestingPct: (net / area) * 100, usedLengthMm: 0,
    marks: parts.map(x => ({ mark: x.mark, pcs: 1 })), placements: parts.map(x => ({ mark: x.mark, x: x.x, y: x.y, rotation: 0 as const })),
  }
  const result: PlateNestResult = {
    grade: 'HY370', thicknessMm: 12, spacingMm: 9, marginMm: 10, kerfMm: 3,
    parts: parts.map(x => ({ mark: x.mark, qty: 1, netAreaM2: (x.w * x.h) / 1e6, box: { minX: 0, minY: 0, sizeX: x.w, sizeY: x.h } })),
    plates: [p], totals: { plates: 1, pieces: parts.length, plateAreaM2: area, netAreaM2: net, nestingPct: 0, stockMix: [] }, tooBig: [], unplaced: [], cutShort: false,
  }
  return { plate: p, result }
}

// smallest distance from any part box to any remnant polygon (boxes are convex: corner-to-edge and edge-to-corner)
function segDist(p: P, a: P, b: P) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}
function clearance(lo: PlateLeftover, plate: NestPlate, result: PlateNestResult) {
  let min = Infinity
  for (const f of partFeet(plate, result)) {
    const box = [{ x: f.x0, y: f.y0 }, { x: f.x1, y: f.y0 }, { x: f.x1, y: f.y1 }, { x: f.x0, y: f.y1 }]
    for (const r of lo.remnants) {
      for (let i = 0; i < 4; i++) for (let j = 0; j < r.pts.length; j++) {
        min = Math.min(min, segDist(box[i], r.pts[j], r.pts[(j + 1) % r.pts.length]), segDist(r.pts[j], box[i], box[(i + 1) % 4]))
      }
    }
  }
  return min
}

describe('plateLeftover: the strip outside the nest (CPP-ST-012)', () => {
  it('one part at the start: the strip beyond it, full width, at gap + kerf from the part; area and weight', () => {
    const { plate, result } = nest([{ mark: 'A', w: 1000, h: 1000, x: 13, y: 13 }])
    const lo = plateLeftover(plate, result, LEGACY_REMNANT)
    expect(lo.remnants.map(x => x.kind)).toEqual(['strip', 'inside']) // CPP-D-77 a: the corner above the part (1,031 x 490) is a second remnant, outside the nest
    const r = lo.remnants[0]
    expect(r).toMatchObject({ no: 1, kind: 'strip', shape: 'rectangle', widthMm: 1524, lengthMm: 4966, sidesMm: null })
    expect(r.pts.map(p => p.x).sort((a, b) => a - b)).toEqual([1034, 1034, 6000, 6000]) // 13 + 1,000 + 18 + 3
    expect(r.areaM2).toBeCloseTo(4.966 * 1.524, 6)
    expect(r.weightKg).toBeCloseTo(4.966 * 1.524 * 94.2, 4)
    // the strip's cut line first, across the plate; the corner piece adds its own cut lines
    expect(lo.cuts[0].remnant).toBe(1)
    expect(Math.abs(lo.cuts[0].a.x - 1034) + Math.abs(lo.cuts[0].b.x - 1034)).toBe(0)
    // scrap = plate - parts - remnant; % used is untouched (not part of this result)
    expect(lo.scrapAreaM2).toBeCloseTo(9.144 - 1 - lo.remnantAreaM2, 6)
    expect(lo.scrapKg).toBeCloseTo(lo.scrapAreaM2 * 94.2, 6)
  })

  it('too short a strip is scrap: no remnant, no cut, scrap = plate - parts', () => {
    const { plate, result } = nest([{ mark: 'A', w: 5900, h: 1480, x: 13, y: 13 }])
    const lo = plateLeftover(plate, result, LEGACY_REMNANT)
    expect(lo.remnants).toEqual([])
    expect(lo.cuts).toEqual([])
    expect(lo.scrapAreaM2).toBeCloseTo(9.144 - 5.9 * 1.48, 6)
  })

  // CPP-ST-058 (CPP-D-108): mode 2 shares the area rule. a strip of about 0.3 m2 that passes the side rules
  it('Min remnant area: a 0.314 m2 rectangle is dropped at 0.4 and kept at 0 (mode 2 leftover)', () => {
    const { plate, result } = nest([{ mark: 'A', w: 250, h: 300, x: 0, y: 0 }], { W: 300, L: 1300 }) // the strip beyond x = 250 + 3 is 1,047 x 300 = 0.314 m2
    const rule = { gapMm: 0, minShortMm: 106, minLongMm: 1000, slantMm: 10 }
    expect(plateLeftover(plate, result, { ...rule, minAreaM2: 0.4 }).remnants).toEqual([])
    expect(plateLeftover(plate, result, { ...rule, minAreaM2: 0 }).remnants.map(r => Math.round(r.areaM2 * 1000))).toEqual([314])
  })

  it('min sizes are the rule: raising Min long side above the strip drops it; Min short side too', () => {
    const { plate, result } = nest([{ mark: 'A', w: 5800, h: 1000, x: 13, y: 13 }]) // right strip 166 x 1,524, top strip 490 x 6,000
    expect(plateLeftover(plate, result, LEGACY_REMNANT).remnants[0]).toMatchObject({ widthMm: 490, lengthMm: 6000 })
    expect(plateLeftover(plate, result, { ...LEGACY_REMNANT, minShortMm: 500 }).remnants).toEqual([])
    expect(plateLeftover(plate, result, { ...LEGACY_REMNANT, minLongMm: 7000 }).remnants).toEqual([])
  })
})

describe('plateLeftover: slanted strip, a trapezoid (CPP-D-27)', () => {
  it('the last parts end 50 mm apart (too thin for an inside remnant): the cut slants to follow them, clearance kept', () => {
    const { plate, result } = nest([{ mark: 'A', w: 2000, h: 700, x: 13, y: 13 }, { mark: 'B', w: 1950, h: 700, x: 13, y: 800 }])
    const lo = plateLeftover(plate, result, LEGACY_REMNANT)
    expect(lo.remnants).toHaveLength(1)
    const r = lo.remnants[0]
    expect(r.shape).toBe('trapezoid')
    expect(r.acrossMm).toBe(1524)
    expect(r.sidesMm![0]).toBeGreaterThanOrEqual(106)
    expect(r.sidesMm![1] - r.sidesMm![0]).toBeGreaterThan(50) // a real slant, not a rounding
    // bigger than the straight cut at 2,034 (3,966 x 1,524)
    expect(r.areaM2).toBeGreaterThan(3.966 * 1.524)
    expect(clearance(lo, plate, result)).toBeGreaterThanOrEqual(21 - 1e-6)
    expect(lo.cuts).toHaveLength(1)
    const c = lo.cuts[0]
    expect(c.a.x).not.toBeCloseTo(c.b.x, 0)
    expect([c.a.y, c.b.y].sort((a, b) => a - b)).toEqual([0, 1524])
  })
})

describe('plateLeftover: rectangles inside the nest (CPP-ST-014)', () => {
  it('an empty corner inside the nest extent (no strip fits): one inside rectangle, to the plate edge, two cut lines', () => {
    const { plate, result } = nest([{ mark: 'A', w: 5900, h: 700, x: 13, y: 13 }, { mark: 'B', w: 2000, h: 700, x: 13, y: 760 }])
    const lo = plateLeftover(plate, result, LEGACY_REMNANT)
    expect(lo.remnants).toHaveLength(1)
    expect(lo.remnants[0]).toMatchObject({ kind: 'inside', shape: 'rectangle', widthMm: 790, lengthMm: 3966 })
    expect(lo.cuts).toHaveLength(2)
    expect(clearance(lo, plate, result)).toBeGreaterThanOrEqual(21 - 1e-6)
  })

  it('CPP-D-32 b: when a plate can be cut several ways, the ONE biggest remnant piece wins, not the most total area', () => {
    const { plate, result } = nest([{ mark: 'A', w: 3000, h: 700, x: 13, y: 13 }, { mark: 'B', w: 1500, h: 700, x: 13, y: 760 }])
    // strip + inside corner would keep 2.966 x 1.524 + 0.79 x 1.5 = 5.705 m² in two pieces; one slanted trapezoid is bigger as a piece
    const lo = plateLeftover(plate, result, LEGACY_REMNANT)
    expect(lo.remnants.map(r => [r.kind, r.shape])).toEqual([['strip', 'trapezoid']])
    expect(lo.remnants[0].areaM2).toBeGreaterThan(2.966 * 1.524)
    expect(lo.remnants[0].areaM2).toBeCloseTo(4.6059, 3)
    expect(clearance(lo, plate, result)).toBeGreaterThanOrEqual(21 - 1e-6)
  })

  it('CPP-D-33 a: two remnants are a kerf (3 mm) apart, no shared edge; sizes shrink by the kerf; every edge is a cut', () => {
    const { plate, result } = nest([{ mark: 'A', w: 3000, h: 700, x: 13, y: 13 }, { mark: 'B', w: 1500, h: 700, x: 13, y: 760 }])
    const lo = plateLeftover(plate, result, { ...LEGACY_REMNANT, slantMm: 5000 }) // never slanted: strip + inside corner
    expect(lo.remnants.map(r => [r.kind, r.shape])).toEqual([['strip', 'rectangle'], ['inside', 'rectangle']])
    expect(lo.remnants[0]).toMatchObject({ widthMm: 1524, lengthMm: 2966 })
    expect(lo.remnants[1]).toMatchObject({ widthMm: 790, lengthMm: 1497 }) // 1,500 before the kerf gap
    expect(clearance(lo, plate, result)).toBeGreaterThanOrEqual(21 - 1e-6)
    const [a, b] = lo.remnants.map(r => ({ x0: Math.min(...r.pts.map(p => p.x)), x1: Math.max(...r.pts.map(p => p.x)), y0: Math.min(...r.pts.map(p => p.y)), y1: Math.max(...r.pts.map(p => p.y)) }))
    expect(a.x0 - b.x1).toBeGreaterThanOrEqual(3 - 1e-6) // strip starts 3 mm after the inside rectangle ends
    expect(lo.cuts).toHaveLength(4) // strip cut + the inside rectangle's three non-plate-edge sides: nothing shared
    expect(lo.remnantAreaM2).toBeCloseTo(2.966 * 1.524 + 0.79 * 1.497, 6)
  })

  it('same input, same answer (deterministic), and the remnant area never counts as parts', () => {
    const parts = [{ mark: 'A', w: 3000, h: 700, x: 13, y: 13 }, { mark: 'B', w: 1500, h: 700, x: 13, y: 760 }, { mark: 'C', w: 400, h: 300, x: 1550, y: 760 }]
    const one = plateLeftover(nest(parts).plate, nest(parts).result, LEGACY_REMNANT)
    expect(plateLeftover(nest(parts).plate, nest(parts).result, LEGACY_REMNANT)).toEqual(one)
    const { plate } = nest(parts)
    expect(one.scrapAreaM2 + one.remnantAreaM2 + plate.netAreaM2).toBeCloseTo(plate.plateAreaM2, 6)
  })
})

describe('bestCut', () => {
  it('flat points give a straight cut; a point that would need a cut beyond the cap gives none', () => {
    expect(bestCut([{ t: 0, u: 100 }, { t: 1, u: 100 }], 500)).toEqual({ ua: 100, ub: 100 })
    expect(bestCut([{ t: 0.5, u: 600 }], 500)).toBeNull()
  })
  it('CPP-D-31 b: a slant under the tolerance (default 10 mm) is cut straight at the far point; the tolerance is an input', () => {
    expect(bestCut([{ t: 0, u: 100 }, { t: 1, u: 120 }], 500, 25)).toEqual({ ua: 120, ub: 120 })
    expect(bestCut([{ t: 0, u: 100 }, { t: 1, u: 120 }], 500, 20)).toEqual({ ua: 100, ub: 120 })
    expect(bestCut([{ t: 0, u: 100 }, { t: 1, u: 101 }], 500, 0)).toEqual({ ua: 100, ub: 101 })

    expect(bestCut([{ t: 0, u: 100 }, { t: 1, u: 109 }], 500)).toEqual({ ua: 109, ub: 109 })
    expect(bestCut([{ t: 0, u: 100 }, { t: 1, u: 110 }], 500)).toEqual({ ua: 100, ub: 110 })
  })
})

describe('plateLeftover: cutMm and work meter (CPP-ST-033)', () => {
  it('cutMm = sum of the cut-line lengths; the meter only adds work, the answer is the same', () => {
    const { plate, result } = nest([{ mark: 'A', w: 3000, h: 700, x: 13, y: 13 }, { mark: 'B', w: 1500, h: 700, x: 13, y: 760 }])
    const lo = plateLeftover(plate, result, { ...LEGACY_REMNANT, slantMm: 5000 })
    expect(lo.cutMm).toBeCloseTo(lo.cuts.reduce((a, c) => a + Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y), 0), 9)
    expect(lo.cutMm).toBeGreaterThan(0)
    const meter = { work: 0 }
    expect(plateLeftover(plate, result, { ...LEGACY_REMNANT, slantMm: 5000 }, meter)).toEqual(lo)
    expect(meter.work).toBeGreaterThan(0)
    const again = { work: 0 }
    plateLeftover(plate, result, { ...LEGACY_REMNANT, slantMm: 5000 }, again)
    expect(again.work).toBe(meter.work)
  })
})

describe('plateLeftover: a second remnant may lie outside the nest extent (CPP-D-77 a)', () => {
  // one long thin part at the bottom-left of a 1,480 x 6,000 plate: top strip, plus a free block right of the part
  const one = () => nest([{ mark: 'A', w: 3262, h: 200, x: 15, y: 15 }], { W: 1480, L: 6000 })
  const box = (r: { pts: P[] }) => ({ x0: Math.min(...r.pts.map(p => p.x)), x1: Math.max(...r.pts.map(p => p.x)), y0: Math.min(...r.pts.map(p => p.y)), y1: Math.max(...r.pts.map(p => p.y)) })

  it('kept when it passes 106 / 1,000 mm; the biggest piece is unchanged; a kerf apart; clear of the part; cut lines drawn', () => {
    const { plate, result } = one()
    const lo = plateLeftover(plate, result, LEGACY_REMNANT)
    expect(lo.remnants.map(r => [r.kind, r.shape])).toEqual([['strip', 'rectangle'], ['inside', 'rectangle']])
    expect(lo.remnants[1].widthMm).toBeGreaterThanOrEqual(106)
    expect(lo.remnants[1].lengthMm).toBeGreaterThanOrEqual(1000)
    expect(lo.remnants[0].areaM2).toBeGreaterThan(lo.remnants[1].areaM2) // the biggest piece is still the strip
    const [a, b] = lo.remnants.map(box)
    expect(b.y1 - a.y0).toBeLessThanOrEqual(-3 + 1e-6) // second piece ends a kerf (3 mm) below the strip
    expect(clearance(lo, plate, result)).toBeGreaterThanOrEqual(21 - 1e-6)
    expect(new Set(lo.cuts.map(c => c.remnant))).toEqual(new Set([1, 2]))
    expect(lo.scrapAreaM2).toBeCloseTo(plate.plateAreaM2 - plate.netAreaM2 - lo.remnantAreaM2, 9)
  })

  it('the first remnant, i.e. the biggest piece, is the same with or without the second one (never shrunk)', () => {
    const { plate, result } = one()
    const withTwo = plateLeftover(plate, result, LEGACY_REMNANT)
    const onlyBig = plateLeftover(plate, result, { ...LEGACY_REMNANT, minShortMm: 500 }) // the second block (about 443 mm) no longer passes
    expect(onlyBig.remnants).toHaveLength(1)
    expect(withTwo.remnants[0].areaM2).toBeCloseTo(onlyBig.remnants[0].areaM2, 9)
  })

  it('refused when it is under the minimum size', () => {
    const { plate, result } = one()
    expect(plateLeftover(plate, result, { ...LEGACY_REMNANT, minShortMm: 500 }).remnants).toHaveLength(1) // short side ~443 < 500
    expect(plateLeftover(plate, result, { ...LEGACY_REMNANT, minLongMm: 3000, minShortMm: 106 }).remnants.some(r => r.kind === 'inside')).toBe(false) // long side ~2,702 < 3,000
  })

  it('a plan with no strip still needs its first remnant to touch the nest extent', () => {
    const { plate, result } = nest([{ mark: 'A', w: 5900, h: 700, x: 13, y: 13 }, { mark: 'B', w: 2000, h: 700, x: 13, y: 760 }])
    const lo = plateLeftover(plate, result, LEGACY_REMNANT)
    expect(lo.remnants).toHaveLength(1)
    expect(lo.remnants[0].kind).toBe('inside')
  })
})

describe('partFeet with a pair (CPP-ST-048)', () => {
  it('a paired piece is counted by its own box (pair.box), never by the pair rectangle', () => {
    const own = { minX: 0, minY: 0, sizeX: 1000, sizeY: 400 }
    const result = { parts: [{ mark: 'T', qty: 2, netAreaM2: 0.32, box: own, pair: { turnDeg: 0, box: own } }] } as unknown as PlateNestResult
    const plate = { placements: [{ mark: 'T', x: 10, y: 10, rotation: 0, paired: true }, { mark: 'T', x: 624.48, y: 10, rotation: 180, paired: true }] }
    expect(partFeet(plate as never, result)).toEqual([{ x0: 10, y0: 10, x1: 1010, y1: 410 }, { x0: 624.48, y0: 10, x1: 1624.48, y1: 410 }])
    expect(() => partFeet(plate as never, { parts: [{ ...result.parts[0], pair: undefined }] } as never)).toThrow(/no box/)
  })
})
