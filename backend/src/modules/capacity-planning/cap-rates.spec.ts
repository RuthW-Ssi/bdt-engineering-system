import { capacityTon } from './capacity-calc'
import { RateRow, effectiveRates, missingRates, prefillCapacity } from './cap-rates'
import { RATES_2027, STAGES } from './testing/cap-2027.fixture'

const row = (o: Partial<RateRow>): RateRow => ({
  rate_code: 'CAP-THR-PLATE', version: 1, product_type: 'ALL', process: 'PLATE_CUT', rate_type: 'THROUGHPUT', uom: 'kg/h', value: 900,
  basis: 'ACTUAL', source_ref: null, status: 'APPROVED', effective_from: new Date('2026-01-01'), effective_to: null, ...o,
})

describe('effectiveRates', () => {
  it('approved at the date, retired with a covering end date, highest version; never drafts or never-effective retired rows', () => {
    const rows = [
      row({ version: 1, status: 'RETIRED', value: 800, effective_to: new Date('2026-06-30') }),
      row({ version: 2, status: 'APPROVED', value: 927, effective_from: new Date('2026-07-01') }),
      row({ version: 3, status: 'DRAFT', value: 1000, effective_from: new Date('2026-08-01') }),
      row({ rate_code: 'CAP-HRS-SHIFT', rate_type: 'HOURS_PER_SHIFT', process: 'ALL', status: 'RETIRED', value: 8 }), // draft that never took effect
      row({ rate_code: 'LAB-X', value: 1 }), // not a CAP- code
    ]
    expect(effectiveRates(rows, new Date('2026-03-01')).map(r => [r.rate_code, r.value])).toEqual([['CAP-THR-PLATE', 800]])
    expect(effectiveRates(rows, new Date('2027-01-01')).map(r => [r.rate_code, r.value])).toEqual([['CAP-THR-PLATE', 927]])
    expect(effectiveRates(rows, new Date('2025-01-01'))).toEqual([])
  })
})

describe('missingRates', () => {
  it('complete 2027 set: only paint shares and AirTruss / AirBuild THB/t are missing', () => {
    expect(missingRates(RATES_2027, STAGES.map(s => s.code))).toEqual([
      { rate_type: 'STAGE_SHARE', product_type: '*', process: 'PAINT' },
      { rate_type: 'THB_PER_TON', product_type: 'AirTruss', process: 'ALL' },
      { rate_type: 'THB_PER_TON', product_type: 'AirBuild', process: 'ALL' },
    ])
  })
  it('lists a missing share and missing hours', () => {
    const m = missingRates(RATES_2027.filter(r => !['CAP-SHR-BUO-FIT', 'CAP-HRS-SHIFT'].includes(r.rate_code)), ['FIT_WELD'])
    expect(m).toContainEqual({ rate_type: 'STAGE_SHARE', product_type: 'BU-only', process: 'FIT_WELD' })
    expect(m).toContainEqual({ rate_type: 'HOURS_PER_SHIFT', product_type: 'ALL', process: 'ALL' })
  })
})

describe('prefillCapacity', () => {
  it('1 shift rows from rates reproduce 219.23 / 103.55 / 110.96 / 108.33 t/month; paint gets no row', () => {
    const rows = prefillCapacity(STAGES, RATES_2027)
    expect(rows.map(r => r.method)).toEqual(['RATE', 'RATE', 'RATE', 'DIRECT'])
    expect(rows.map(r => +capacityTon(r)!.toFixed(2))).toEqual([219.23, 103.55, 110.96, 108.33])
    expect(rows[0].source_ref).toBe('CAP-THR-PLATE v1, CAP-MCH-PLATE v1, CAP-UTL-PLATE v1, CAP-HRS-SHIFT v1, CAP-DAYS-MONTH v1')
    expect(rows[0].basis).toBe('ASSUMPTION')
    expect(rows[3]).toMatchObject({ basis: 'ACTUAL', source_ref: 'CAP-CAP-FIT v1' })
  })
})
