import { describe, expect, it } from 'vitest'
import { LEGACY_REMNANT, remnantText, steelUsedM2 } from './plateRemnant'
import type { Remnant } from './plateRemnant'
import { plannedPath } from './platePath'
import type { Geometry } from './plateView'

// CPP-ST-033: the remnant maths moved to the backend (plate-remnant.spec.ts, same cases and values). Here: remnantText and
// plannedPath (CPP-D-28), which reads the cut lines from whatever leftover it is given.
describe('remnantText', () => {
  const base: Remnant = { no: 1, kind: 'strip', shape: 'rectangle', pts: [], widthMm: 1524, lengthMm: 4966, sidesMm: null, acrossMm: null, areaM2: 0, weightKg: 0 }
  it('a rectangle: width × length; a trapezoid: its parallel sides × the distance between them', () => {
    expect(remnantText(base)).toBe('1,524 × 4,966')
    expect(remnantText({ ...base, shape: 'trapezoid', sidesMm: [1200.4, 2500.6], acrossMm: 1524 })).toBe('1,200–2,501 × 1,524')
  })
})

describe('plannedPath (CPP-D-28)', () => {
  const v = (x: number, y: number, r = 0) => ({ x, y, r })
  const geo: Geometry = { outer: [v(0, 0), v(400, 0), v(400, 200), v(0, 200)], inner: [[v(100, 50), v(200, 50), v(200, 150), v(100, 150)]], holes: [{ x: 300, y: 100, d: 20 }] }
  const piece = (x: number, y: number) => ({ x, y, w: 400, h: 200, rotation: 0 as const, box: { minX: 0, minY: 0, sizeX: 400, sizeY: 200 }, geometry: geo })

  it('holes and inner contours before the outline, nearest part next, remnant cuts last; lengths add up', () => {
    const cut = { a: { x: 2000, y: 0 }, b: { x: 2000, y: 1524 }, remnant: 1 }
    const path = plannedPath([piece(1000, 13), piece(13, 13)], [cut])
    expect(path.steps.map(s => s.kind)).toEqual(['inner', 'hole', 'outer', 'inner', 'hole', 'outer', 'remnant-cut'])
    // the part nearer the origin first: its inner contour is pierced at the vertex nearest the origin
    expect(path.steps[0].pierce).toEqual({ x: 113, y: 63 })
    // the outline is pierced at its vertex nearest the head and closes back on it
    expect(path.steps[2].d.startsWith('M')).toBe(true)
    expect(path.pierces).toBe(7)
    expect(path.rapids).toHaveLength(7) // origin -> first pierce, then one before every other pierce
    const contour = 2 * (400 + 200) + 2 * (100 + 100) + Math.PI * 20
    expect(path.cutMm).toBeCloseTo(2 * contour + 1524, 6)
    // the remnant cut starts at its nearer end
    expect(path.steps[6].pierce).toEqual({ x: 2000, y: 0 })
  })

  it('an arc outline counts its arc length; a part with no outline cuts its box', () => {
    const round: Geometry = { outer: [v(0, 0, 100), v(200, 0, 100), v(0, 0)], inner: [], holes: [] } // a full circle as two half arcs, first point repeated
    const p = plannedPath([{ ...piece(0, 0), w: 200, h: 100, box: { minX: 0, minY: -100, sizeX: 200, sizeY: 200 }, geometry: round }], [])
    expect(p.cutMm).toBeCloseTo(Math.PI * 200, 6)
    const box = plannedPath([{ ...piece(0, 0), geometry: null }], [])
    expect(box.cutMm).toBeCloseTo(1200, 6)
    expect(box.rapids).toHaveLength(0) // pierced at the origin corner
  })

  it('CPP-ST-038: a slot is one hole step and 1 pierce, cut length π·d + 2·L', () => {
    const slotted: Geometry = { outer: [v(0, 0), v(400, 0), v(400, 200), v(0, 200)], inner: [], holes: [{ x: 40, y: 50, d: 20, slot: { dx: 30, dy: 0 } }, { x: 300, y: 100, d: 20 }] }
    const p = plannedPath([{ ...piece(0, 0), geometry: slotted }], [])
    expect(p.steps.map(s => s.kind)).toEqual(['hole', 'hole', 'outer'])
    expect(p.pierces).toBe(3)
    expect(p.steps[0].lengthMm).toBeCloseTo(Math.PI * 20 + 60, 6)
    expect(p.cutMm).toBeCloseTo(1200 + Math.PI * 20 * 2 + 60, 6)
  })
})

describe('CPP-ST-058: steelUsedM2 and the legacy Min remnant area', () => {
  const rem = (shape: 'rectangle' | 'trapezoid', areaM2: number) => ({ no: 1, kind: 'strip', shape, pts: [], widthMm: 0, lengthMm: 0, sidesMm: null, acrossMm: null, areaM2, weightKg: 0 }) as Remnant
  const lo = (r: Remnant[]) => ({ remnants: r, cuts: [], remnantAreaM2: 0, remnantKg: 0, scrapAreaM2: 0, scrapKg: 0, kgPerM2: 0, cutMm: 0 })
  it('plate area minus the rectangular remnants; a trapezoid and a missing leftover do not count', () => {
    expect(steelUsedM2({ plateAreaM2: 9.144, leftover: lo([rem('rectangle', 3.81), rem('rectangle', 1.834)]) })).toBeCloseTo(3.5, 6)
    expect(steelUsedM2({ plateAreaM2: 9.144, leftover: lo([rem('trapezoid', 2), rem('rectangle', 1)]) })).toBeCloseTo(8.144, 6)
    expect(steelUsedM2({ plateAreaM2: 9.144 })).toBe(9.144)
  })
  it('LEGACY_REMNANT carries Min remnant area 0.4', () => { expect(LEGACY_REMNANT.minAreaM2).toBe(0.4) })
})
