import { describe, expect, it } from 'vitest'
import { baselineFor, usedPct } from './plateBaseline'
import type { PlateBaseline, PlateNestResult } from '../../api/cutting-plan-plate-test'

type P = PlateNestResult['plates'][number]
// Synthetic plates (no customer data); only the fields the figure reads
const plate = (no: number, widthMm: number, lengthMm: number, netAreaM2: number, repeat: number, remnantAreaM2?: number): P =>
  ({ no, widthMm, lengthMm, repeat, netAreaM2, plateAreaM2: (widthMm * lengthMm) / 1e6, usedLengthMm: 1, pieces: 1, nestingPct: 0, marks: [], placements: [],
    ...(remnantAreaM2 == null ? {} : { leftover: { remnants: [], cuts: [], remnantAreaM2, remnantKg: 0, scrapAreaM2: 0, scrapKg: 0, kgPerM2: 0, cutMm: 0 } }) }) as P
const res = (plates: P[]) => ({ plates }) as PlateNestResult

describe('usedPct (CPP-ST-006, CPP-D-67 a)', () => {
  it('no kept remnant: net 1.5 on 1,000 x 2,000 -> 75.0', () => {
    const r = usedPct(res([plate(1, 1000, 2000, 1.5, 1)]))
    expect(r.plates[0].pct).toBeCloseTo(75, 10)
    expect(r.group).toBeCloseTo(75, 10)
  })
  it('one kept remnant 1,000 x 500: net 1.5 / (2.0 - 0.5) -> 100.0', () => {
    const r = usedPct(res([plate(1, 1000, 2000, 1.5, 1, 0.5)]))
    expect(r.plates[0].pct).toBeCloseTo(100, 10)
    expect(r.group).toBeCloseTo(100, 10)
  })
  it('group: sum(net x repeat) / sum((plate - remnant) x repeat)', () => {
    // (1.0 x 2) + (0.5 x 1) = 2.5 over (2.0 x 2) + (1.0 x 1) = 5.0 -> 50
    const r = usedPct(res([plate(1, 1000, 2000, 1.0, 2), plate(2, 1000, 1000, 0.5, 1)]))
    expect(r.group).toBeCloseTo(50, 10)
    expect(r.plates.map(p => p.no)).toEqual([1, 2])
  })
  it('null: no plates, or the remnants take the whole plate', () => {
    expect(usedPct(res([])).group).toBeNull()
    const r = usedPct(res([plate(1, 1000, 2000, 1, 1, 2)]))
    expect(r.plates[0].pct).toBeNull()
    expect(r.group).toBeNull()
  })
})

describe('baselineFor', () => {
  const list: PlateBaseline[] = [{ grade: 'SM520B', thicknessMm: 16, plates: 2, medianPct: 90, p25Pct: 85, p75Pct: 95 }]
  it('grade null -> null; SM520 does not match SM520B; thickness is ===', () => {
    expect(baselineFor(list, null, 16)).toBeNull()
    expect(baselineFor(list, 'SM520', 16)).toBeNull()
    expect(baselineFor(list, 'SM520B', 12)).toBeNull()
    expect(baselineFor(list, 'SM520B', 16)).toBe(list[0])
  })
})
