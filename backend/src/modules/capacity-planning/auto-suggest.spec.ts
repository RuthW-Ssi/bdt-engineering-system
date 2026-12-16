import { autoSuggest, mergeSuggestion, orderLines } from './auto-suggest'
import { CalcDecision, CalcLine, computeScenario, scenarioTotals } from './capacity-calc'
import { CAP_S1, CAP_S2, LINES_2027, RATES_2027, SCENARIO_2027, STAGES } from './testing/cap-2027.fixture'

const calc = (cap = CAP_S1, decisions: CalcDecision[] = [], lines: CalcLine[] = LINES_2027) =>
  computeScenario(SCENARIO_2027, STAGES, lines, cap, decisions, RATES_2027)
const apply = (cap = CAP_S1, rule = 'GP_DESC', decisions: CalcDecision[] = [], keep_manual = true, stage_ids?: number[], lines = LINES_2027) => {
  const res = autoSuggest(lines, calc(cap, decisions, lines), decisions, { keep_manual, priority_rule: rule, stage_ids })
  const merged = mergeSuggestion(decisions, res, keep_manual)
  const after = calc(cap, merged, lines)
  return { res, after, totals: scenarioTotals(after) }
}
const inOut = (t: ReturnType<typeof scenarioTotals>, code: string) => {
  const s = t.stages.find(x => x.code === code)!
  return [+s.inhouse.toFixed(1), +s.outsourced.toFixed(1)]
}

describe('auto-suggest §4.5 / §7.2', () => {
  it.each(['GP_DESC', 'THBT_DESC'])('S1 1 shift (%s): in-house / outsourced per stage', rule => {
    const { totals } = apply(CAP_S1, rule)
    expect(inOut(totals, 'PLATE_CUT')).toEqual([2630.8, 9385.1])
    expect(inOut(totals, 'PIPE_CUT')).toEqual([308.0, 0.0])
    expect(inOut(totals, 'BUILD_UP')).toEqual([1331.6, 8864.3])
    expect(inOut(totals, 'FIT_WELD')).toEqual([1300.0, 7799.8])
  })
  it('S2 2 shifts + fit-up DIRECT 130', () => {
    const { totals } = apply(CAP_S2)
    expect(inOut(totals, 'PLATE_CUT')).toEqual([5261.6, 6754.3])
    expect(inOut(totals, 'PIPE_CUT')).toEqual([308.0, 0.0])
    expect(inOut(totals, 'BUILD_UP')).toEqual([2663.1, 7532.8])
    expect(inOut(totals, 'FIT_WELD')).toEqual([1560.0, 7539.8])
    const s1 = apply(CAP_S1).totals.stages.find(s => s.code === 'FIT_WELD')!
    const s2 = totals.stages.find(s => s.code === 'FIT_WELD')!
    expect(s2.inhouse - s1.inhouse).toBeCloseTo(260.0, 1)
    expect(s2.outsourced - s1.outsourced).toBeCloseTo(-260.0, 1)
  })
  it('S1 GP_DESC fit-up in-house of the first three lines: 170.0, 63.0, 151.1', () => {
    const { after } = apply()
    const order = orderLines(LINES_2027, after, 'GP_DESC').slice(0, 3)
    expect(order.map(l => l.line_no)).toEqual([13, 4, 2])
    expect(order.map(l => +after.lines.find(x => x.id === l.id)!.stages.FIT_WELD.inhouse.toFixed(1))).toEqual([170.0, 63.0, 151.1])
  })
  it('after auto-suggest no stage is overloaded and in-house never exceeds capacity', () => {
    const { after, totals } = apply()
    expect(totals.stages.map(s => s.overloaded_months)).toEqual([0, 0, 0, 0, 0])
    for (const s of after.stages) for (const m of Object.values(s.months)) if (m.capacity != null) expect(m.inhouse).toBeLessThanOrEqual(m.capacity + 1e-9)
  })
  it('deterministic, AUTO month rows only, no row for zero load, vendor unassigned', () => {
    const a = apply().res; const b = apply().res
    expect(a).toEqual(b)
    expect(a.rows.every(r => r.origin === 'AUTO' && /^\d{4}-\d{2}$/.test(r.period) && r.vendor_id === null)).toBe(true)
    expect(a.rows.some(r => r.stage_id === 4 && r.line_id === 106)).toBe(false) // BU-only line has no fit-up load
    expect(a.stage_ids).toEqual([1, 2, 3, 4]) // paint has no capacity → not filled
  })
  it('order: rank first, FIRM before TARGET, GP desc, THB/t desc, then line_no; MANUAL = rank + line_no', () => {
    const c = calc()
    const lines = LINES_2027.map(l => (l.line_no === 16 ? { ...l, priority_rank: 1 } : l))
    expect(orderLines(lines, c, 'GP_DESC')[0].line_no).toBe(16)
    const gp = orderLines(LINES_2027, c, 'GP_DESC').map(l => l.line_no)
    expect(gp.indexOf(14)).toBeGreaterThan(gp.indexOf(3)) // TARGET after every FIRM
    // GP ties (0.1) broken by THB/t desc: line 5 (≈337,838 THB/t) before line 6 (7,500 THB/t)
    expect(gp.indexOf(5)).toBeLessThan(gp.indexOf(6))
    expect(orderLines(LINES_2027, c, 'THBT_DESC')[0].line_no).toBe(5)
    expect(orderLines(LINES_2027, c, 'MANUAL').map(l => l.line_no).slice(0, 3)).toEqual([1, 2, 3])
  })
  it('keep_manual: manual pair untouched and its in-house load counted first', () => {
    const manual: CalcDecision[] = [{ line_id: 101, stage_id: 4, period: 'ALL', inhouse_pct: 100, vendor_id: null, origin: 'MANUAL' }]
    const { res, after } = apply(CAP_S1, 'GP_DESC', manual)
    expect(res.rows.some(r => r.line_id === 101 && r.stage_id === 4)).toBe(false)
    // line 1 is ~620 t of fit-up in Dec 2026 → that month is over capacity from the manual row alone, everyone else 0
    expect(after.lines.find(l => l.id === 101)!.stages.FIT_WELD.inhouse).toBeCloseTo(1190, 3)
    const dec = after.stages.find(s => s.code === 'FIT_WELD')!.months['2026-12']
    expect(dec.inhouse).toBeCloseTo(after.lines.find(l => l.id === 101)!.stages.FIT_WELD.months['2026-12'].load, 6)
  })
  it('keep_manual=false replaces manual rows of the filled stages', () => {
    const manual: CalcDecision[] = [{ line_id: 101, stage_id: 4, period: 'ALL', inhouse_pct: 100, vendor_id: null, origin: 'MANUAL' }]
    const { res, totals } = apply(CAP_S1, 'GP_DESC', manual, false)
    expect(res.rows.some(r => r.line_id === 101 && r.stage_id === 4)).toBe(true)
    expect(inOut(totals, 'FIT_WELD')).toEqual([1300.0, 7799.8])
  })
  it('stage subset: only that stage gets rows, others keep their decisions', () => {
    const old: CalcDecision[] = [{ line_id: 101, stage_id: 1, period: 'ALL', inhouse_pct: 30, vendor_id: null, origin: 'AUTO' }]
    const { res, after } = apply(CAP_S1, 'GP_DESC', old, true, [4])
    expect(new Set(res.rows.map(r => r.stage_id))).toEqual(new Set([4]))
    expect(after.lines.find(l => l.id === 101)!.stages.PLATE_CUT.months['2027-01'].pct).toBe(30)
  })
  it('zero-load months produce no rows', () => {
    const res = apply().res
    expect(res.rows.some(r => r.period === '2027-12')).toBe(false)
  })
})
