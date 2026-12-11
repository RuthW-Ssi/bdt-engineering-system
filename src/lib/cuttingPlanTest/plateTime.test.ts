import { machineTime } from '../../components/cuttingPlanTest/plate-setup'
import type { PlateNestPlate, PlateNestResult } from '../../api/cutting-plan-plate-test'
import { plannedPath } from './platePath'
import { loopLength } from './platePath'
import { plateMachine, platePathOf, sumMachine } from './plateTime'

// CPP-ST-007 AC2: synthetic plates, box-only pieces (no geometry).
const BOX_A = { minX: 0, minY: 0, sizeX: 400, sizeY: 200 }
const BOX_B = { minX: 0, minY: 0, sizeX: 300, sizeY: 100 }
const result = { parts: [{ mark: 'A-1', qty: 2, netAreaM2: 0.08, box: BOX_A }, { mark: 'B-2', qty: 1, netAreaM2: 0.03, box: BOX_B }] } as unknown as PlateNestResult
const plate = { placements: [{ mark: 'A-1', x: 10, y: 10, rotation: 0 }, { mark: 'B-2', x: 500, y: 10, rotation: 90 }] } as unknown as PlateNestPlate
const M = { cutFeedMmMin: 2200, rapidFeedMmMin: 10000, pierceMin: 0.1 }

describe('plateTime (CPP-ST-007)', () => {
  it('platePathOf on two box-only pieces equals plannedPath with the same pieces by hand', () => {
    const by = plannedPath([
      { x: 10, y: 10, w: 400, h: 200, rotation: 0, box: BOX_A, geometry: null },
      { x: 500, y: 10, w: 100, h: 300, rotation: 90, box: BOX_B, geometry: null },
    ], [])
    const got = platePathOf(plate, result, new Map(), null)
    expect(got).toEqual(by)
    expect(got!.pierces).toBe(2)
  })

  it('a mark that is not in result.parts -> null', () => {
    const bad = { placements: [{ mark: 'Z-9', x: 0, y: 0, rotation: 0 }] } as unknown as PlateNestPlate
    expect(platePathOf(bad, result, new Map(), null)).toBeNull()
  })

  it('plateMachine: null path -> null; empty machine value -> time null, lengths kept', () => {
    expect(plateMachine(null, M, null)).toBeNull()
    const path = platePathOf(plate, result, new Map(), null)
    const pm = plateMachine(path, { ...M, cutFeedMmMin: null }, null)!
    expect(pm.time).toBeNull()
    expect(pm.cutMm).toBe(path!.cutMm)
    expect(pm.pierces).toBe(2)
    expect(pm.rapids).toBe(path!.rapids.length)
  })

  it('machineTime of 10,000 cut + 5,000 rapid + 4 pierces at the 12 mm values = 5.4455 min', () => {
    expect(machineTime({ cutMm: 10000, rapidMm: 5000, pierces: 4 }, M, null)!.totalMin).toBeCloseTo(5.4455, 4)
  })

  it('sumMachine: each value x repeat; null when a row is null; totalMin null when a time is null', () => {
    const pm = plateMachine({ steps: [], rapids: [], cutMm: 10000, rapidMm: 5000, pierces: 4 }, M, null)!
    const s = sumMachine([{ pm, repeat: 2 }, { pm, repeat: 1 }])!
    expect(s.cutMm).toBe(30000)
    expect(s.rapidMm).toBe(15000)
    expect(s.pierces).toBe(12)
    expect(s.totalMin).toBeCloseTo(3 * (10000 / 2200 + 0.5 + 0.4), 6)
    expect(sumMachine([{ pm, repeat: 1 }, { pm: null, repeat: 1 }])).toBeNull()
    const noTime = plateMachine({ steps: [], rapids: [], cutMm: 10000, rapidMm: 5000, pierces: 4 }, { ...M, pierceMin: null }, null)!
    expect(sumMachine([{ pm, repeat: 1 }, { pm: noTime, repeat: 1 }])!.totalMin).toBeNull()
    expect(sumMachine([{ pm: noTime, repeat: 2 }])!.cutMm).toBe(20000)
  })
})

describe('platePathOf with pairs (CPP-ST-048)', () => {
  // TRAP x 4 as the server places it: two pairs (A at 0 degrees, B at 180) on one plate
  const TRAP = [{ x: 0, y: 0, r: 0 }, { x: 1000, y: 0, r: 0 }, { x: 600, y: 400, r: 0 }, { x: 0, y: 400, r: 0 }]
  const pbox = { minX: 0, minY: 0, sizeX: 1000, sizeY: 400 }
  const res = { parts: [{ mark: 'TRAP', qty: 4, netAreaM2: 0.32, box: pbox, pair: { turnDeg: 0, box: pbox } }] } as unknown as PlateNestResult
  const pl = { placements: [
    { mark: 'TRAP', x: 10, y: 10, rotation: 0, paired: true }, { mark: 'TRAP', x: 624.48, y: 10, rotation: 180, paired: true },
    { mark: 'TRAP', x: 10, y: 420, rotation: 0, paired: true }, { mark: 'TRAP', x: 624.48, y: 420, rotation: 180, paired: true },
  ] } as unknown as PlateNestPlate
  it('4 outer steps, cut length = 4 x the outline length', () => {
    const p = platePathOf(pl, res, new Map([['TRAP', { outer: TRAP, inner: [], holes: [] }]]), null)!
    expect(p.steps.filter(s => s.kind === 'outer')).toHaveLength(4)
    expect(p.cutMm).toBeCloseTo(4 * loopLength(TRAP), 6)
  })
  it('a paired piece on a part with no pair gives null', () => {
    const bad = { parts: [{ ...res.parts[0], pair: undefined }] } as unknown as PlateNestResult
    expect(platePathOf(pl, bad, new Map([['TRAP', { outer: TRAP, inner: [], holes: [] }]]), null)).toBeNull()
  })
})
