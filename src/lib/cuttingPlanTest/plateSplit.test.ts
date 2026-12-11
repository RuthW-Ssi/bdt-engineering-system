import { plateSplit } from './plateSplit'
import type { PlateNestPlate } from '../../api/cutting-plan-plate-test'
import type { PlateLeftover } from './plateRemnant'

// CPP-ST-031: Parts + Remnants + Scrap + Loss = the plate area. Synthetic numbers only (CPP-D-12).
const plate = { no: 1, widthMm: 1000, lengthMm: 2000, repeat: 1, pieces: 3, plateAreaM2: 2, netAreaM2: 0.5, nestingPct: 25, usedLengthMm: 900,
  marks: [{ mark: 'A', pcs: 2 }, { mark: 'B', pcs: 1 }], placements: [] } as PlateNestPlate
const lo = (over: Partial<PlateLeftover> = {}): PlateLeftover => ({
  remnants: [{ no: 1 }, { no: 2 }] as PlateLeftover['remnants'],
  cuts: [{ a: { x: 0, y: 0 }, b: { x: 600, y: 800 }, remnant: 1 }, { a: { x: 0, y: 0 }, b: { x: 0, y: 500 }, remnant: 2 }], // 1,000 + 500 mm
  remnantAreaM2: 1.2, remnantKg: 0, scrapAreaM2: 0.3, scrapKg: 0, kgPerM2: 0, cutMm: 1500, ...over,
})
const cut = (m: string) => ({ A: 400, B: 300 } as Record<string, number>)[m]

describe('plateSplit', () => {
  it('Loss = (part cut lengths x pieces + remnant cut lines) x kerf; Scrap takes it out; the four add up to the plate', () => {
    const s = plateSplit(plate, 3, lo(), cut)
    // cut = 2 x 400 + 300 + 1,000 + 500 = 2,600 mm; x 3 mm = 7,800 mm2 = 0.0078 m2
    expect(s.partsM2).toBe(0.5)
    expect(s.rest!.remnantsM2).toBe(1.2)
    expect(s.rest!.lossM2).toBeCloseTo(0.0078, 9)
    expect(s.rest!.scrapM2).toBeCloseTo(0.2922, 9)
    expect(s.rest!.remnantCount).toBe(2)
    expect(s.partsM2 + s.rest!.remnantsM2 + s.rest!.scrapM2 + s.rest!.lossM2).toBeCloseTo(plate.plateAreaM2, 9)
  })
  it('remnants not worked out, or a mark with no cut length: Parts only', () => {
    expect(plateSplit(plate, 3, null, cut)).toEqual({ partsM2: 0.5, rest: null })
    expect(plateSplit(plate, 3, lo(), undefined).rest).toBeNull()
    expect(plateSplit(plate, 3, lo(), m => (m === 'A' ? 400 : undefined)).rest).toBeNull()
  })
  it('a plate with no remnant has Remnants 0 and only the part cut lengths in Loss', () => {
    const s = plateSplit(plate, 3, lo({ remnants: [], cuts: [], remnantAreaM2: 0, scrapAreaM2: 1.5 }), cut)
    expect(s.rest).toMatchObject({ remnantsM2: 0, remnantCount: 0 })
    expect(s.rest!.lossM2).toBeCloseTo((1100 * 3) / 1e6, 9)
  })
  it('audit 2026-12-09: cut length x kerf above the plate left: Loss is limited, Scrap 0, the four still add up', () => {
    // plate 2, parts 0.5, no remnant: room 1.5 m2; cut 1,100 mm x 2,000 mm kerf = 2.2 m2 > room
    const s = plateSplit(plate, 2000, lo({ remnants: [], cuts: [], remnantAreaM2: 0 }), cut)
    expect(s.rest!.lossM2).toBeCloseTo(1.5, 9)
    expect(s.rest!.scrapM2).toBe(0)
    expect(s.partsM2 + s.rest!.remnantsM2 + s.rest!.scrapM2 + s.rest!.lossM2).toBeCloseTo(plate.plateAreaM2, 9)
  })
})
