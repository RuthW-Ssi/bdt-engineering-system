import { allocateByOutput, basisOf, DEFAULT_BASIS } from './output-allocation'

describe('allocateByOutput', () => {
  const lines = [
    { period: '2026-10', lot: 'A', process: 'Fit up & Weld', pcs: 1, kg: 300 },
    { period: '2026-10', lot: 'B', process: 'Fit up & Weld', pcs: 1, kg: 100 },
    { period: '2026-10', lot: 'A', process: 'Primer Painting', pcs: 1, kg: 999 },
    { period: '2026-11', lot: 'B', process: 'Primer Painting', pcs: 1, kg: 50 },
  ]
  const actual = [{ period: '2026-10', actual: 4000 }, { period: '2026-11', actual: 1000 }]

  it('spreads each month by the basis process weight and leaves months without it unallocated', () => {
    const r = allocateByOutput(lines, actual)
    expect(r.by_lot).toEqual([{ lot: 'A', basis_kg: 300, allocated: 3000 }, { lot: 'B', basis_kg: 100, allocated: 1000 }])
    expect(r.unallocated).toBe(1000)
    expect(r.by_period[0]).toMatchObject({ period: '2026-10', basis_kg: 400, thb_per_kg: 10 })
    expect(r.by_period[1]).toMatchObject({ period: '2026-11', basis_kg: 0, thb_per_kg: null })
    expect(r.thb_per_kg).toBe(10)
  })

  it('falls back to the heaviest process when the project has no Fit up rows, and leaves THB/kg empty without cost', () => {
    const cut = [{ period: '2026-11', lot: 'NP', process: 'CNC cut', pcs: 1, kg: 200 }, { period: '2026-10', lot: 'NP', process: 'CNC cut', pcs: 1, kg: 50 }]
    const r = allocateByOutput(cut, [{ period: '2026-11', actual: 1000 }])
    expect(r.basis).toBe('cnc cut')
    expect(r.by_period.map(p => p.thb_per_kg)).toEqual([null, 5])
    expect(r.by_lot).toEqual([{ lot: 'NP', basis_kg: 200, allocated: 1000 }])
  })

  it('basis can be another process', () => {
    const r = allocateByOutput(lines, actual, 'primer')
    expect(r.unallocated).toBe(0)
    expect(r.by_lot).toEqual([{ lot: 'A', basis_kg: 999, allocated: 4000 }, { lot: 'B', basis_kg: 50, allocated: 1000 }])
  })
})

describe('basisOf', () => {
  const l = (process: string, kg: number) => ({ period: '2026-11', lot: 'A', process, pcs: 1, kg })

  it('uses Fit up & Weld when present, even if another process is heavier', () => {
    expect(basisOf([l('Fit up & Weld', 10), l('CNC cut', 500)])).toBe(DEFAULT_BASIS)
  })

  it('falls back to the heaviest process without Fit up rows', () => {
    expect(basisOf([l('CNC cut', 100), l('Saw', 50), l('CNC cut', 100), l('Blast', 150)])).toBe('cnc cut')
  })

  it('empty lines → default; explicit basis is trimmed and lower-cased', () => {
    expect(basisOf([])).toBe(DEFAULT_BASIS)
    expect(basisOf([l('CNC cut', 1)], '  Primer ')).toBe('primer')
  })
})
