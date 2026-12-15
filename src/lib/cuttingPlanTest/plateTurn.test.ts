import { describe, expect, it } from 'vitest'
import type { PlatePart } from '../../api/cutting-plan-plate-test'
import { applySquare, shownBox, turnGeometry } from './plateTurn'

// CPP-ST-035 (CPP-D-62 a): synthetic parts only (CPP-D-12).
const v = (x: number, y: number, r = 0) => ({ x, y, r })
const part = (narrowingMm: number | null, deg = -5): PlatePart => ({
  mark: 'SYN-T', file: 'SYN-T.nc1', grade: 'HY370', profile: 'PL10', thicknessMm: 10, lengthMm: 1000, widthMm: 200, qty: 2, unitWeightKgM2: 78.5,
  areaM2: 0.1, netAreaM2: 0.09, weightKg: 7.85, cutLengthMm: 2200, holes: [{ diameterMm: 20, count: 1 }, { diameterMm: 20, count: 1, slotMm: 30 }], cutouts: 1,
  outerMm: { widthMm: 186.77, lengthMm: 1004.92 },
  square: narrowingMm == null ? null : { deg, narrowingMm, boxMm: { widthMm: 100, lengthMm: 1000 } },
  geometry: {
    outer: [v(0, 0), v(996.19, 87.16), v(987.48, 186.78, 50), v(-8.72, 99.62)],
    inner: [[v(100, 50), v(200, 50), v(200, 80), v(100, 80)]],
    holes: [{ x: 400, y: 60, d: 20 }, { x: 600, y: 70, d: 20, slot: { dx: 30, dy: 0 } }],
  },
})

describe('applySquare (CPP-ST-035)', () => {
  it('threshold 20: narrowing 19.99 gives the same object; 20.00 and 20.01 turn', () => {
    const under = part(19.99)
    expect(applySquare(under, 20)).toBe(under)
    expect(applySquare(part(20), 20).turnDeg).toBe(-5)
    expect(applySquare(part(20.01), 20).turnDeg).toBe(-5)
  })

  it('threshold 0: no square gives the same object; narrowing 0.02 turns. An empty field (null) turns nothing', () => {
    const none = part(null)
    expect(applySquare(none, 0)).toBe(none)
    expect(applySquare(part(0.02), 0).turnDeg).toBe(-5)
    const big = part(500)
    expect(applySquare(big, null)).toBe(big)
  })

  it('a part under the threshold is byte-identical (same geometry arrays, no turnDeg)', () => {
    const p = part(5)
    const before = JSON.stringify(p)
    const q = applySquare(p, 20)
    expect(q.geometry).toBe(p.geometry)
    expect(JSON.stringify(q)).toBe(before)
  })

  it('turns outline, inner loops, hole centres and the slot vector together; r kept; numbers unchanged', () => {
    const p = part(80, 90)
    const q = applySquare(p, 20)
    // 90°: (x, y) -> (-y, x)
    expect(q.geometry.outer[1]).toEqual({ x: -87.16, y: 996.19, r: 0 })
    expect(q.geometry.outer[2].r).toBe(50)
    expect(q.geometry.inner[0][1]).toEqual({ x: -50, y: 200, r: 0 })
    expect(q.geometry.holes[0]).toEqual({ x: -60, y: 400, d: 20 })
    expect(q.geometry.holes[1]).toEqual({ x: -70, y: 600, d: 20, slot: { dx: 0, dy: 30 } }) // the slot turns as a vector, L stays 30
    for (const k of ['areaM2', 'netAreaM2', 'weightKg', 'cutLengthMm', 'holes', 'qty', 'outerMm'] as const) expect(q[k]).toEqual(p[k])
    expect(p.geometry.holes[1].slot).toEqual({ dx: 30, dy: 0 }) // the input is not changed
  })

  it('a slot at 30° turned by -5° keeps its length (CPP-ST-038 with CPP-ST-035)', () => {
    const p = part(80)
    p.geometry.holes[1] = { x: 40, y: 50, d: 20, slot: { dx: 25.981, dy: 15 } }
    const s = applySquare(p, 20).geometry.holes[1].slot!
    expect(Math.hypot(s.dx, s.dy)).toBeCloseTo(30, 2)
    expect(Math.atan2(s.dy, s.dx) * 180 / Math.PI).toBeCloseTo(25, 2)
  })

  it('the same part and threshold give the same result twice', () => {
    expect(applySquare(part(80), 20)).toEqual(applySquare(part(80), 20))
  })

  it('shownBox: the turned box when turned, else the NC1 outline box', () => {
    expect(shownBox(applySquare(part(80), 20))).toEqual({ widthMm: 100, lengthMm: 1000 })
    expect(shownBox(applySquare(part(5), 20))).toEqual({ widthMm: 186.77, lengthMm: 1004.92 })
  })
})

describe('turnGeometry (CPP-ST-048)', () => {
  it('equals the geometry applySquare makes, and deg 0 returns the same object', () => {
    const p = part(30, -5)
    expect(turnGeometry(p.geometry, -5)).toEqual(applySquare(p, 20).geometry)
    expect(turnGeometry(p.geometry, 0)).toBe(p.geometry)
  })
})
