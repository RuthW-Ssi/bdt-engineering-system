import { mergeNc, type NcMergeRow } from './nc-merge'
import type { NcDetail } from './nc-parser'

const nc = (o: Partial<NcDetail> = {}): NcDetail => ({
  partMark: 'P1', grade: 'SS400', qty: 6, profileBase: 'PL16', lengthMm: 200, weightKg: 125.6,
  orderNo: null, code: 'B', widthMm: null, thicknessMm: 16, unitWeight: 125.6, areaM2: null, pieceWeightKg: 9.5, cutLengthMm: null, holes: [],
  ...o,
})

describe('mergeNc', () => {
  it('keeps the Part List per-piece weight of a plate (NC line is kg/m2)', () => {
    const r = mergeNc({ profile: 'PL16x200', qty: 4, weight_kg: 12.3 }, nc())
    expect(r.weight_kg).toBe(12.3)
    expect(r.qty).toBe(6)
  })
  it('uses the NC piece weight for a plate only when the old weight is empty', () => {
    expect(mergeNc({ profile: 'PL16x200', weight_kg: null }, nc()).weight_kg).toBe(9.5)
  })
  it('keeps the Part List profile (PL16 never replaces PL16x200)', () => {
    expect(mergeNc({ profile: 'PL16x200' }, nc()).profile).toBe('PL16x200')
  })
  it('takes the NC profile when the Part List profile is empty', () => {
    expect(mergeNc({ profile: '  ' }, nc()).profile).toBe('PL16')
    expect(mergeNc<NcMergeRow>({}, nc()).profile).toBe('PL16')
  })
  it('takes the weight from the NC for a section', () => {
    const r = mergeNc({ profile: 'L50x50x5', weight_kg: 1 }, nc({ weightKg: 7.5, profileBase: 'L50x50x5' }))
    expect(r.weight_kg).toBe(7.5)
  })
  it('keeps old grade and length when the NC has none', () => {
    const r = mergeNc({ profile: 'PL10', grade: 'A36', length_mm: 100 }, nc({ grade: null, lengthMm: null }))
    expect(r.grade).toBe('A36')
    expect(r.length_mm).toBe(100)
  })
  it('does not mutate the input row', () => {
    const row = { profile: 'PL10', qty: 1 }
    mergeNc(row, nc())
    expect(row.qty).toBe(1)
  })
})
