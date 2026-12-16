import {
  CalcLine, addMonths, capacityTon, compareTotals, computeScenario, monthRange, phase, pickPeriod, presetPct, scenarioTotals,
  strategyLabel, tonsPlan,
} from './capacity-calc'
import { CAP_S1, CAP_S2, LINES_2027, RATES_2027, SCENARIO_2027, STAGES } from './testing/cap-2027.fixture'

const run = (lines = LINES_2027, cap = CAP_S1, decisions: any[] = [], sc = SCENARIO_2027, rates = RATES_2027) =>
  computeScenario(sc, STAGES, lines, cap, decisions, rates)
const stage = (r: ReturnType<typeof run>, code: string) => r.stages.find(s => s.code === code)!
const line = (r: ReturnType<typeof run>, no: number) => r.lines.find(l => l.line_no === no)!
const yearLoad = (r: ReturnType<typeof run>, code: string) => Object.values(stage(r, code).months).reduce((s, m) => s + m.load, 0)

describe('months', () => {
  it('adds months across years and builds ranges', () => {
    expect(addMonths('2027-01', -1)).toBe('2026-12')
    expect(addMonths('2026-12', 13)).toBe('2028-01')
    expect(monthRange('2026-12', '2027-12')).toHaveLength(13)
  })
})

describe('§4.1 tons in the plan (2027 data set, §7.2)', () => {
  const r = run()
  it('17 lines, 13 FIRM / 4 TARGET', () => {
    expect(r.lines).toHaveLength(17)
    expect(r.lines.filter(l => l.firmness === 'FIRM')).toHaveLength(13)
  })
  it('total 14,099.81 t and FIRM 8,626.00 t', () => {
    const t = scenarioTotals(r)
    expect(t.total_tons).toBeCloseTo(14099.81, 1)
    expect(Math.abs(t.total_tons - 14099.81)).toBeLessThan(0.05)
    expect(Math.abs(t.firm_tons - 8626.0)).toBeLessThan(0.05)
  })
  it('file ratio lines (line 1 = 1,190.00, line 2 = 161.00)', () => {
    expect(line(r, 1).tons_plan).toBeCloseTo(1190.0, 2)
    expect(line(r, 1).tons_basis).toBe('FILE_RATIO')
    expect(line(r, 2).tons_plan).toBeCloseTo(161.0, 2)
  })
  it('THB/t lines 805.27 / 1,073.69 / 2,612.53 / 982.31 with code + version as source', () => {
    expect([14, 15, 16, 17].map(n => +line(r, n).tons_plan!.toFixed(2))).toEqual([805.27, 1073.69, 2612.53, 982.31])
    expect(line(r, 17).tons_basis).toBe('THB_PER_TON')
    expect(line(r, 17).tons_source).toBe('CAP-THBT-PEB v1')
  })
  it('BU-only line keeps 5,000 t', () => {
    expect(line(r, 6).stage_profile).toBe('BU-only')
    expect(line(r, 6).tons_plan).toBeCloseTo(5000, 6)
  })
  it('no THB/t rate → NO_TONS, no load', () => {
    const noRate = run(LINES_2027, CAP_S1, [], SCENARIO_2027, RATES_2027.filter(x => x.rate_code !== 'CAP-THBT-DSN'))
    expect(line(noRate, 14).flags).toContain('NO_TONS')
    expect(line(noRate, 14).stages.FIT_WELD.load).toBe(0)
  })
  it('MANUAL basis wins', () => {
    const l: CalcLine = { ...LINES_2027[0], tons_plan: 10, tons_basis: 'MANUAL' }
    expect(tonsPlan(l, RATES_2027)).toMatchObject({ tons_plan: 10, tons_basis: 'MANUAL' })
  })
})

describe('§4.2 phasing', () => {
  it('offset 1 shifts revenue one month back, Dec 2027 incomplete', () => {
    const r = run()
    expect(r.months[0]).toBe('2026-12')
    expect(r.tail_month_incomplete).toBe(true)
    expect(Object.keys(line(r, 1).prod).sort()).toEqual(['2026-12', '2027-01', '2027-02', '2027-03'])
  })
  it('offset 0 → no tail flag; offset 2 clamps Jan revenue into period_from', () => {
    expect(run(LINES_2027, CAP_S1, [], { ...SCENARIO_2027, prod_offset_months: 0 }).tail_month_incomplete).toBe(false)
    const r2 = run(LINES_2027, CAP_S1, [], { ...SCENARIO_2027, prod_offset_months: 2 })
    expect(line(r2, 1).flags).toContain('CLAMPED')
    expect(line(r2, 1).prod['2026-12']).toBeCloseTo(1190 * (13.325 * 2) / 48.79, 6)
  })
  it('zero revenue → NO_PHASING', () => {
    expect(phase(10, { '2027-01': 0 }, 1, '2026-12', '2027-12').flags).toEqual(['NO_PHASING'])
  })
})

describe('§4.3 load, capacity, gap', () => {
  const r = run()
  it('year load PLATE 12,015.85 / PIPE 308.00 / BU 10,195.88 / FIT 9,099.81', () => {
    const exp: Record<string, number> = { PLATE_CUT: 12015.85, PIPE_CUT: 308.0, BUILD_UP: 10195.88, FIT_WELD: 9099.81 }
    for (const [code, v] of Object.entries(exp)) expect(Math.abs(yearLoad(r, code) - v)).toBeLessThan(0.05)
  })
  it('monthly load Dec 2026 … Nov 2027 (±0.1)', () => {
    const exp: Record<string, number[]> = {
      PLATE_CUT: [587.2, 655.5, 1215.8, 990.1, 1016.4, 1124.3, 1253.8, 979.5, 862.6, 1143.0, 1143.0, 1044.7],
      PIPE_CUT: [0.0, 53.5, 84.3, 66.5, 12.9, 12.9, 12.9, 12.9, 12.9, 12.9, 12.9, 12.9],
      BUILD_UP: [440.4, 480.1, 1018.8, 853.3, 884.5, 965.4, 1062.6, 856.8, 769.2, 979.5, 979.5, 905.7],
      FIT_WELD: [734.0, 876.7, 985.2, 683.9, 659.3, 794.2, 956.2, 613.2, 467.1, 817.6, 817.6, 694.7],
    }
    for (const [code, vals] of Object.entries(exp)) {
      vals.forEach((v, i) => expect(Math.abs(stage(r, code).months[r.months[i]].load - v)).toBeLessThan(0.1))
    }
    expect(stage(r, 'FIT_WELD').months['2027-12'].load).toBe(0)
  })
  it('capacity 1 shift t/month 219.23 / 103.55 / 110.96 / 108.33 and t/year 2,630.78 / 1,242.65 / 1,331.56 / 1,300.00', () => {
    const month = CAP_S1.map(c => capacityTon(c)!)
    expect(month.map(v => +v.toFixed(2))).toEqual([219.23, 103.55, 110.96, 108.33])
    ;[2630.78, 1242.65, 1331.56, 1300.0].forEach((v, i) => expect(Math.abs(month[i] * 12 - v)).toBeLessThan(0.05))
    expect(7.58 * 26).toBeCloseTo(197.08, 3) // hours per month, 1 shift
  })
  it('no decisions: 12 overloaded months on plate, BU, fit-up; 0 on pipe; paint has no capacity', () => {
    const t = scenarioTotals(r)
    const om = Object.fromEntries(t.stages.map(s => [s.code, s.overloaded_months]))
    expect(om).toEqual({ PLATE_CUT: 12, PIPE_CUT: 0, BUILD_UP: 12, FIT_WELD: 12, PAINT: 0 })
    expect(t.stages.find(s => s.code === 'PAINT')!.capacity).toBeNull()
    expect(stage(r, 'PAINT').has_shares).toBe(false)
    expect(stage(r, 'PAINT').months['2027-01'].gap).toBeNull()
    expect(r.lines.every(l => !l.flags.includes('NO_SHARE'))).toBe(true) // a stage without any share rate is not a line flag
  })
  it('missing share for a configured stage → NO_SHARE on the line', () => {
    const r2 = run(LINES_2027, CAP_S1, [], SCENARIO_2027, RATES_2027.filter(x => x.rate_code !== 'CAP-SHR-BUO-FIT'))
    expect(line(r2, 6).flags).toContain('NO_SHARE')
  })
  it('month capacity row beats ALL', () => {
    const cap = [...CAP_S1, { ...CAP_S1[3], period: '2027-07', direct_ton: 200 }]
    const r2 = run(LINES_2027, cap)
    expect(stage(r2, 'FIT_WELD').months['2027-07'].capacity).toBe(200)
    expect(stage(r2, 'FIT_WELD').months['2027-06'].capacity).toBe(108.333)
  })
  it('decisions: month row beats ALL, outsourced grouped by vendor, Σ in + out = load', () => {
    const decisions = [
      { line_id: 101, stage_id: 4, period: 'ALL', inhouse_pct: 0, vendor_id: 7, origin: 'MANUAL' },
      { line_id: 101, stage_id: 4, period: '2027-01', inhouse_pct: 50, vendor_id: null, origin: 'MANUAL' },
    ]
    const r2 = run(LINES_2027, CAP_S1, decisions)
    const fit = line(r2, 1).stages.FIT_WELD
    expect(fit.months['2027-01'].pct).toBe(50)
    expect(fit.months['2027-02'].pct).toBe(0)
    const jan = stage(r2, 'FIT_WELD').months['2027-01']
    expect(jan.by_vendor.none).toBeCloseTo(fit.months['2027-01'].load / 2, 6)
    expect(stage(r2, 'FIT_WELD').months['2027-02'].by_vendor['7']).toBeCloseTo(fit.months['2027-02'].load, 6)
    for (const s of r2.stages) for (const m of Object.values(s.months)) expect(Math.abs(m.inhouse + m.outsourced - m.load)).toBeLessThan(0.01)
    expect(line(r2, 1).label).toBe('SPLIT') // Jan fit-up 50% in-house
  })
})

describe('§4.4 strategy label + presets', () => {
  it.each([
    [{ PLATE_CUT: 100, BUILD_UP: 99.6, FIT_WELD: 100 }, 'IN_HOUSE'],
    [{ PLATE_CUT: 0, FIT_WELD: 0.4 }, 'OUTSOURCE'],
    [{ PLATE_CUT: 100, BUILD_UP: 100, FIT_WELD: 0 }, 'KIT_OUT'],
    [{ PLATE_CUT: 0, PIPE_CUT: 0, FIT_WELD: 100 }, 'BUY_PARTS'],
    [{ PLATE_CUT: 50, FIT_WELD: 100 }, 'SPLIT'],
    [{ PLATE_CUT: 100, BUILD_UP: 0 }, 'SPLIT'],
    [{}, null],
  ])('%j → %s', (pct, label) => expect(strategyLabel(pct as Record<string, number>)).toBe(label))
  it('presets map to stage percentages', () => {
    expect(['PLATE_CUT', 'FIT_WELD', 'PAINT'].map(s => presetPct('KIT_OUT', s))).toEqual([100, 0, 0])
    expect(['PLATE_CUT', 'FIT_WELD', 'PAINT'].map(s => presetPct('BUY_PARTS', s))).toEqual([0, 100, 100])
    expect(() => presetPct('X', 'PAINT')).toThrow()
  })
  it('pickPeriod prefers the month row', () => {
    expect(pickPeriod([{ period: 'ALL', v: 1 }, { period: '2027-01', v: 2 }], '2027-01')!.v).toBe(2)
    expect(pickPeriod([{ period: 'ALL', v: 1 }], '2027-02')!.v).toBe(1)
    expect(pickPeriod([], '2027-02')).toBeUndefined()
  })
})

describe('§4.6 totals + compare', () => {
  it('compare S1 vs S2 capacity', () => {
    const a = scenarioTotals(run()); const b = scenarioTotals(run(LINES_2027, CAP_S2))
    const c = compareTotals(a, b)
    expect(c.total_tons).toBe(0)
    expect(c.stages.find(s => s.code === 'FIT_WELD')!.capacity).toBeCloseTo((130 - 108.333) * 13, 3)
  })
  it('RATE capacity with a missing factor is unknown', () => {
    expect(capacityTon({ ...CAP_S1[0], machines: null })).toBeNull()
  })
})
