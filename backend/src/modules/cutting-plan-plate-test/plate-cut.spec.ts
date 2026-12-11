import { cutLeftover, steelUsedM2, twoCuts } from './plate-cut'
import { RemnantRule } from './plate-remnant'

// CPP-ST-058: the 2 guillotine cuts of Most parts. Numbers only, no customer data. Plate 1,524 x 6,000 (L = 6,000 along x, W = 1,524 along y).
const RULE: RemnantRule = { gapMm: 0, minShortMm: 106, minLongMm: 1000, slantMm: 10, minAreaM2: 0.4 }
const L = 6000
const W = 1524
const ext = { x1: 3500, y1: 1000 } // a block 3,500 x 1,000 at the origin

describe('twoCuts', () => {
  it('AC3: block 3,500 x 1,000, gap 0, kerf 0 -> 3,810,000 + 1,834,000 mm2 = 5.644 m2 (cross then length)', () => {
    const r = twoCuts(L, W, ext, RULE, 0)
    expect(r.rects).toEqual([{ x0: 3500, y0: 0, x1: 6000, y1: 1524 }, { x0: 0, y0: 1000, x1: 3500, y1: 1524 }])
    const m2 = r.rects.map(x => ((x.x1 - x.x0) * (x.y1 - x.y0)) / 1e6)
    expect(Math.abs(m2[0] - 3.81)).toBeLessThan(1e-6)
    expect(Math.abs(m2[1] - 1.834)).toBeLessThan(1e-6)
    expect(Math.abs(r.areaMm2 / 1e6 - 5.644)).toBeLessThan(1e-6)
  })

  it('Min short side 600: the 524 mm piece fails, only 3.81 m2 stays', () => {
    const r = twoCuts(L, W, ext, { ...RULE, minShortMm: 600 }, 0)
    expect(r.rects).toHaveLength(1)
    expect(Math.abs(r.areaMm2 / 1e6 - 3.81)).toBeLessThan(1e-6)
  })

  it('a 0.3 m2 piece (1,000 x 300) fails Min remnant area 0.4 and passes with 0', () => {
    const e = { x1: 300, y1: 300 }
    expect(twoCuts(1300, 300, e, RULE, 0).rects).toHaveLength(0)
    expect(twoCuts(1300, 300, e, { ...RULE, minAreaM2: 0 }, 0).rects).toEqual([{ x0: 300, y0: 0, x1: 1300, y1: 300 }])
  })

  it('a block that fills the plate: no remnant', () => {
    expect(twoCuts(L, W, { x1: L, y1: W }, RULE, 0)).toEqual({ rects: [], areaMm2: 0 })
  })

  it('kerf 10: the second piece is 10 mm shorter', () => {
    const r = twoCuts(L, W, ext, RULE, 10)
    expect(r.rects[0]).toEqual({ x0: 3510, y0: 0, x1: 6000, y1: 1524 })
    expect(r.rects[1]).toEqual({ x0: 0, y0: 1010, x1: 3500, y1: 1524 }) // X - kerf = 3,500
  })
})

describe('steelUsedM2 and cutLeftover', () => {
  const part = { mark: 'A', qty: 1, netAreaM2: 3.5, box: { minX: 0, minY: 0, sizeX: 3500, sizeY: 1000 } }
  const plate = { widthMm: W, lengthMm: L, plateAreaM2: 9.144, netAreaM2: 3.5, placements: [{ mark: 'A', x: 0, y: 0, rotation: 0 as const }] }
  const lo = cutLeftover(plate, { parts: [part], kerfMm: 0, thicknessMm: 10 }, RULE)

  it('the leftover has the 2 rectangles; plate = net + scrap + remnants; steel used = plate - remnants', () => {
    expect(lo.remnants.map(r => [r.kind, r.shape, r.no])).toEqual([['strip', 'rectangle', 1], ['strip', 'rectangle', 2]])
    expect(Math.abs(lo.remnantAreaM2 - 5.644)).toBeLessThan(1e-6)
    expect(Math.abs(plate.plateAreaM2 - (plate.netAreaM2 + lo.scrapAreaM2 + lo.remnantAreaM2))).toBeLessThan(1e-6)
    expect(Math.abs(steelUsedM2({ plateAreaM2: 9.144, leftover: lo }) - 3.5)).toBeLessThan(1e-6)
    expect(lo.cuts.length).toBe(2) // the cross cut and the lengthwise cut, each once
  })

  it('no leftover: steel used is the plate area; a trapezoid is not counted', () => {
    expect(steelUsedM2({ plateAreaM2: 9.144 })).toBe(9.144)
    const trap = { ...lo, remnants: [{ ...lo.remnants[0], shape: 'trapezoid' as const }, lo.remnants[1]] }
    expect(Math.abs(steelUsedM2({ plateAreaM2: 9.144, leftover: trap }) - (9.144 - 1.834))).toBeLessThan(1e-6)
  })
})
