import {
  bangkokDate, bangkokDayEnd, buildSnapshot, CapabilityInputError, CriterionInput, decide, DecideInput, effectiveResult, evaluateReadings, identicalValues,
  maxReliableLenMm, normTechnology, periodicValidity, photoKeyError, qcCompare, quickValidity, TestLite, Verdict, weekStart,
} from './capability-rules'

// Pure capability rules (plan §3). Times are UTC instants; Bangkok = UTC+7.
const NOW = new Date('2026-12-16T03:00:00Z') // 10:00 Bangkok, 2026-12-16

let seq = 0
function T(level: string, iso: string, extra: Partial<TestLite> = {}): TestLite {
  const at = new Date(iso)
  return { id: ++seq, level, tested_at: at, shift_date: bangkokDate(at), result: 'PASS', qc_status: level === 'QUICK' ? 'NONE' : 'CONFIRMED', qc_result: level === 'QUICK' ? null : 'PASS', suspect: null, max_reliable_len_mm: level === 'WEEKLY' ? 2000 : null, ...extra }
}

/** A machine in good standing: today's quick check, weekly 2 days ago, monthly 10 days ago (all QC-confirmed). */
function healthy(): TestLite[] {
  return [T('QUICK', '2026-12-16T01:00:00Z'), T('WEEKLY', '2026-12-14T02:00:00Z'), T('MONTHLY', '2026-12-06T02:00:00Z')]
}

function input(over: Partial<DecideInput> = {}, machine: Partial<DecideInput['machine']> = {}): DecideInput {
  return {
    machine: { mode: 'ENFORCE', technologies: ['PLASMA'], current_status: 'OPERATIONAL', consumable_changed_at: null, last_repair_closed_at: null, ...machine },
    tests: healthy(),
    job: { technology: 'PLASMA', thick_mm: 12, max_part_length_mm: 1500 },
    context: 'RELEASE', now: NOW, levels_required: ['QUICK', 'WEEKLY', 'MONTHLY'],
    ...over,
  }
}
const codes = (d: ReturnType<typeof decide>) => d.reasons.map(r => `${r.severity}:${r.code}`)

const CRIT: CriterionInput[] = [
  { id: 1, level: 'QUICK', technology: 'PLASMA', thick_min_mm: null, thick_max_mm: null, metric: 'KERF_MM', unit: 'mm', eval: 'RANGE', pass_base: null, pass_per_thk: 0, limited_base: null, limited_per_thk: 0, min_readings: 1, basis: 'ASSUMPTION', version: 1 },
  { id: 2, level: 'QUICK', technology: 'PLASMA', thick_min_mm: null, thick_max_mm: null, metric: 'SIZE_DEV_MM', unit: 'mm', eval: 'ABS_DEV', pass_base: 1, pass_per_thk: 0, limited_base: 2, limited_per_thk: 0, min_readings: 2, basis: 'ASSUMPTION', version: 1 },
  { id: 3, level: 'QUICK', technology: 'PLASMA', thick_min_mm: null, thick_max_mm: null, metric: 'SQUARENESS_MM', unit: 'mm', eval: 'MAX', pass_base: 0.8, pass_per_thk: 0.02, limited_base: 1.2, limited_per_thk: 0.035, min_readings: 1, basis: 'ASSUMPTION', version: 1 },
  { id: 4, level: 'QUICK', technology: 'PLASMA', thick_min_mm: 30, thick_max_mm: null, metric: 'THICK_ONLY', unit: 'mm', eval: 'MAX', pass_base: 1, pass_per_thk: 0, limited_base: 2, limited_per_thk: 0, min_readings: 1, basis: 'ASSUMPTION', version: 1 },
]
const good = [
  { metric: 'KERF_MM', sample_no: 1, measured: 2.4 },
  { metric: 'SIZE_DEV_MM', sample_no: 1, nominal: 200, measured: 200.4 },
  { metric: 'SIZE_DEV_MM', sample_no: 2, nominal: 100, measured: 99.7 },
  { metric: 'SQUARENESS_MM', sample_no: 1, measured: 0.9 },
]

describe('capability-rules', () => {
  describe('verdict from readings (server-side only)', () => {
    it('snapshot works out the limits at the thickness and drops criteria of other bands', () => {
      const snap = buildSnapshot(CRIT, 12)
      expect(snap.map(c => c.metric)).toEqual(['KERF_MM', 'SIZE_DEV_MM', 'SQUARENESS_MM'])
      expect(snap.find(c => c.metric === 'SQUARENESS_MM')).toMatchObject({ pass_limit: 1.04, limited_limit: 1.62, criterion_id: 3, version: 1 })
      expect(buildSnapshot(CRIT, 30).map(c => c.metric)).toContain('THICK_ONLY')
    })
    it('PASS / LIMITED / FAIL per reading, test = worst, kerf without limits is INFO', () => {
      const snap = buildSnapshot(CRIT, 12)
      const ok = evaluateReadings(snap, good)
      expect(ok.result).toBe('PASS')
      expect(ok.readings.map(r => r.verdict)).toEqual(['INFO', 'PASS', 'PASS', 'PASS'])
      expect(evaluateReadings(snap, [...good.slice(0, 3), { metric: 'SQUARENESS_MM', sample_no: 1, measured: 1.5 }]).result).toBe('LIMITED')
      expect(evaluateReadings(snap, [...good.slice(0, 2), { metric: 'SIZE_DEV_MM', sample_no: 2, nominal: 100, measured: 97.5 }, good[3]]).result).toBe('FAIL')
    })
    it('RANGE judges lo ≤ m ≤ hi (SURFACE_OK 1..1)', () => {
      const snap = buildSnapshot([{ ...CRIT[0], metric: 'SURFACE_OK', pass_base: 1, limited_base: 1 }], 10)
      expect(evaluateReadings(snap, [{ metric: 'SURFACE_OK', sample_no: 1, measured: 1 }]).result).toBe('PASS')
      expect(evaluateReadings(snap, [{ metric: 'SURFACE_OK', sample_no: 1, measured: 0 }]).result).toBe('FAIL')
    })
    it('missing reading → MISSING_READINGS; unknown metric / duplicate sample / no criteria → error', () => {
      const snap = buildSnapshot(CRIT, 12)
      const err = (fn: () => unknown) => { try { fn(); return null } catch (e) { return (e as CapabilityInputError).code } }
      expect(err(() => evaluateReadings(snap, good.filter(r => !(r.metric === 'SIZE_DEV_MM' && r.sample_no === 2))))).toBe('MISSING_READINGS')
      expect(err(() => evaluateReadings(snap, good.filter(r => r.metric !== 'KERF_MM')))).toBe('MISSING_READINGS') // recorded-only still required
      expect(err(() => evaluateReadings(snap, [...good, { metric: 'RESULT', sample_no: 1, measured: 1 }]))).toBe('UNKNOWN_METRIC')
      expect(err(() => evaluateReadings(snap, [...good, good[1]]))).toBe('DUPLICATE_READING')
      expect(err(() => evaluateReadings([], good))).toBe('NO_CRITERIA')
    })
    it('WEEKLY reliable length = size tolerance ÷ worst error per metre', () => {
      expect(maxReliableLenMm([{ metric: 'ERR_PER_M_MM', sample_no: 1, measured: 0.5 }, { metric: 'ERR_PER_M_MM', sample_no: 2, measured: 0.8 }], 1)).toBe(1250)
      expect(maxReliableLenMm([{ metric: 'STRAIGHTNESS_MM', sample_no: 1, measured: 0.5 }], 1)).toBeNull()
    })
  })

  describe('Bangkok calendar', () => {
    it('shift_date flips at Bangkok midnight (17:00 UTC), not UTC midnight', () => {
      expect(bangkokDate(new Date('2026-12-15T16:59:59Z'))).toBe('2026-12-15')
      expect(bangkokDate(new Date('2026-12-15T17:00:00Z'))).toBe('2026-12-16')
      expect(bangkokDate(new Date('2026-12-16T00:30:00Z'))).toBe('2026-12-16')
      expect(bangkokDayEnd('2026-12-16').toISOString()).toBe('2026-12-16T16:59:59.999Z')
      expect(weekStart('2026-12-16')).toBe('2026-12-14') // Wednesday → Monday
      expect(weekStart('2026-12-20')).toBe('2026-12-14') // Sunday → Monday before
    })
    it('a QUICK at 23:30 Bangkok is not valid 1 hour later (next Bangkok day)', () => {
      const late = T('QUICK', '2026-12-15T16:30:00Z') // 23:30 Bangkok 12-15
      expect(quickValidity([late], bangkokDate(new Date('2026-12-15T16:59:00Z')), null).valid).toBe(true)
      expect(quickValidity([late], bangkokDate(new Date('2026-12-15T17:30:00Z')), null)).toMatchObject({ valid: false, why: 'NONE_TODAY' })
      // 06:00 Bangkok on 12-16 is 23:00 UTC 12-15 — still "today" for Bangkok
      const early = T('QUICK', '2026-12-15T23:00:00Z')
      expect(decide(input({ tests: [early, ...healthy().slice(1)], now: new Date('2026-12-16T09:00:00Z') })).verdict).toBe('OK')
    })
  })

  describe('decide() table', () => {
    it('healthy machine → OK', () => {
      const d = decide(input())
      expect(d.verdict).toBe('OK')
      expect(d.reasons).toEqual([])
      expect(d.quick).toMatchObject({ valid: true, valid_until: '2026-12-16' })
      expect(d.weekly).toMatchObject({ due_date: '2026-12-21', state: 'OK' })
    })
    it('no valid QUICK today: RELEASE BLOCK, PLAN WARN', () => {
      const tests = [T('QUICK', '2026-12-15T01:00:00Z'), ...healthy().slice(1)]
      expect(codes(decide(input({ tests })))).toEqual(['BLOCK:NO_QUICK_TODAY'])
      const plan = decide(input({ tests, context: 'PLAN' }))
      expect(plan.verdict).toBe('WARN')
      expect(plan.reasons[0]).toMatchObject({ code: 'NO_QUICK_TODAY', severity: 'WARN', downgraded: true })
    })
    it('consumable changed after the quick check invalidates it; a new quick after the change is valid', () => {
      const changed = new Date('2026-12-16T02:00:00Z') // after the 01:00Z quick
      const d = decide(input({}, { consumable_changed_at: changed }))
      expect(codes(d)).toEqual(['BLOCK:NO_QUICK_TODAY'])
      expect(d.quick?.why).toBe('BEFORE_CONSUMABLE_CHANGE')
      const again = decide(input({ tests: [...healthy(), T('QUICK', '2026-12-16T02:30:00Z', { result: 'PASS' })] }, { consumable_changed_at: changed }))
      expect(again.verdict).toBe('OK')
    })
    it('latest test of any level FAIL → BLOCK until a newer PASS/LIMITED', () => {
      const failedWeekly = [...healthy(), T('WEEKLY', '2026-12-15T02:00:00Z', { result: 'FAIL', qc_status: 'PENDING', qc_result: null })]
      expect(codes(decide(input({ tests: failedWeekly })))).toContain('BLOCK:LATEST_FAIL')
      const fixed = [...failedWeekly, T('WEEKLY', '2026-12-16T02:00:00Z')]
      expect(decide(input({ tests: fixed })).verdict).toBe('OK')
    })
    it('QC MISMATCH: effective = the worse of operator and QC — QC can only downgrade', () => {
      const tests = [T('QUICK', '2026-12-16T01:00:00Z', { result: 'PASS', qc_status: 'MISMATCH', qc_result: 'FAIL' }), ...healthy().slice(1)]
      expect(codes(decide(input({ tests })))).toEqual(['BLOCK:NO_QUICK_TODAY', 'BLOCK:LATEST_FAIL'])
      const eff = (result: Verdict, qc_result: Verdict) => effectiveResult({ result, qc_status: 'MISMATCH', qc_result })
      expect(eff('FAIL', 'PASS')).toBe('FAIL') // QC cannot lift a FAIL
      expect(eff('PASS', 'FAIL')).toBe('FAIL')
      expect(eff('LIMITED', 'PASS')).toBe('LIMITED')
      expect(eff('PASS', 'LIMITED')).toBe('LIMITED')
      expect(effectiveResult({ result: 'FAIL', qc_status: 'CONFIRMED', qc_result: 'PASS' })).toBe('FAIL')
      expect(effectiveResult({ result: 'PASS', qc_status: 'CONFIRMED', qc_result: 'FAIL' })).toBe('FAIL') // CONFIRMED but QC crossed the limit
      expect(effectiveResult({ result: 'PASS', qc_status: 'PENDING', qc_result: null })).toBe('PASS')
      // a failing quick that QC "passes" stays failed: no valid quick, LATEST_FAIL stands
      const lifted = [T('QUICK', '2026-12-16T01:00:00Z', { result: 'FAIL', qc_status: 'MISMATCH', qc_result: 'PASS' }), ...healthy().slice(1)]
      expect(codes(decide(input({ tests: lifted })))).toEqual(['BLOCK:NO_QUICK_TODAY', 'BLOCK:LATEST_FAIL'])
    })
    it('LIMITED in scope → OK with a note; out of scope → BLOCK (PLAN WARN)', () => {
      const tests = [T('QUICK', '2026-12-16T01:00:00Z', { result: 'LIMITED' }), ...healthy().slice(1)]
      const inScope = decide(input({ tests }))
      expect(inScope.verdict).toBe('OK')
      expect(codes(inScope)).toEqual(['NOTE:LIMITED_IN_SCOPE'])
      const out = decide(input({ tests, job: { technology: 'PLASMA', thick_mm: 12, max_part_length_mm: 2500 } }))
      expect(codes(out)).toEqual(['BLOCK:LIMITED_OUT_OF_SCOPE'])
      expect(decide(input({ tests, job: { technology: 'PLASMA', max_part_length_mm: null } })).verdict).toBe('BLOCK') // unknown length = not provably in scope
      expect(decide(input({ tests, context: 'PLAN', job: { technology: 'PLASMA', max_part_length_mm: 2500 } })).verdict).toBe('WARN')
    })
    it('weekly overdue: grace day 2 → WARN, day 3 → BLOCK; never → BLOCK', () => {
      const tests = (weeklyIso: string) => [T('QUICK', '2026-12-16T01:00:00Z'), T('WEEKLY', weeklyIso), T('MONTHLY', '2026-12-06T02:00:00Z')]
      // weekly on 12-07 (Bangkok) → due 12-14 → 12-16 is 2 days over
      const day2 = decide(input({ tests: tests('2026-12-07T02:00:00Z') }))
      expect(codes(day2)).toEqual(['WARN:WEEKLY_DUE'])
      expect(day2.weekly).toMatchObject({ due_date: '2026-12-14', overdue_days: 2 })
      const day3 = decide(input({ tests: tests('2026-12-06T02:00:00Z') }))
      expect(codes(day3)).toEqual(['BLOCK:WEEKLY_OVERDUE'])
      expect(day3.weekly?.overdue_days).toBe(3)
      expect(codes(decide(input({ tests: [T('QUICK', '2026-12-16T01:00:00Z'), T('MONTHLY', '2026-12-06T02:00:00Z')] })))).toEqual(['BLOCK:WEEKLY_NEVER'])
    })
    it('weekly / monthly only count once QC re-measured; a pending newer one never changes the severity, it adds QC_PENDING', () => {
      // overdue 15 days + a pending weekly → still BLOCK, plus the QC_PENDING warning
      const tests = [T('QUICK', '2026-12-16T01:00:00Z'), T('WEEKLY', '2026-12-01T02:00:00Z'), T('WEEKLY', '2026-12-15T02:00:00Z', { qc_status: 'PENDING', qc_result: null }), T('MONTHLY', '2026-12-06T02:00:00Z')]
      expect(periodicValidity(tests, 'WEEKLY', '2026-12-16')).toMatchObject({ state: 'BLOCK', pending_qc_id: tests[2].id })
      expect(codes(decide(input({ tests })))).toEqual(['WARN:QC_PENDING', 'BLOCK:WEEKLY_OVERDUE'])
      expect(decide(input({ tests })).verdict).toBe('BLOCK')
    })
    it('pending + never → BLOCK WEEKLY_NEVER + WARN QC_PENDING (a new machine under ENFORCE stays blocked until QC)', () => {
      const tests = [T('QUICK', '2026-12-16T01:00:00Z'), T('WEEKLY', '2026-12-15T02:00:00Z', { qc_status: 'PENDING', qc_result: null }), T('MONTHLY', '2026-12-06T02:00:00Z')]
      const d = decide(input({ tests }))
      expect(codes(d)).toEqual(['WARN:QC_PENDING', 'BLOCK:WEEKLY_NEVER'])
      expect(d.verdict).toBe('BLOCK')
      expect(d.reasons[0].message).toContain('TP-')
    })
    it('pending + overdue 3 days → BLOCK; pending + overdue 1 day → WARN (grace); pending + in date → OK with the QC_PENDING warning', () => {
      const withPending = (weeklyIso: string) => [T('QUICK', '2026-12-16T01:00:00Z'), T('WEEKLY', weeklyIso), T('WEEKLY', '2026-12-16T02:00:00Z', { qc_status: 'PENDING', qc_result: null }), T('MONTHLY', '2026-12-06T02:00:00Z')]
      const now = new Date('2026-12-16T04:00:00Z')
      expect(codes(decide(input({ tests: withPending('2026-12-06T02:00:00Z'), now })))).toEqual(['WARN:QC_PENDING', 'BLOCK:WEEKLY_OVERDUE'])
      const day1 = decide(input({ tests: withPending('2026-12-08T02:00:00Z'), now }))
      expect(codes(day1)).toEqual(['WARN:QC_PENDING', 'WARN:WEEKLY_DUE'])
      expect(day1.weekly?.overdue_days).toBe(1)
      const inDate = decide(input({ tests: withPending('2026-12-14T02:00:00Z'), now }))
      expect(inDate.verdict).toBe('WARN')
      expect(codes(inDate)).toEqual(['WARN:QC_PENDING'])
    })
    it('after repair: no QC-re-measured MONTHLY after the closed ticket → BLOCK; a pending one does not count; a confirmed one → OK', () => {
      const repaired = new Date('2026-12-10T05:00:00Z')
      expect(codes(decide(input({}, { last_repair_closed_at: repaired })))).toEqual(['BLOCK:AFTER_REPAIR'])
      const pending = [...healthy(), T('MONTHLY', '2026-12-11T02:00:00Z', { qc_status: 'PENDING', qc_result: null })]
      expect(codes(decide(input({ tests: pending }, { last_repair_closed_at: repaired })))).toEqual(['WARN:QC_PENDING', 'BLOCK:AFTER_REPAIR'])
      const confirmed = [...healthy(), T('MONTHLY', '2026-12-11T02:00:00Z')]
      expect(decide(input({ tests: confirmed }, { last_repair_closed_at: repaired })).verdict).toBe('OK')
    })
    it('suspect latest quick and machine not OPERATIONAL → WARN', () => {
      const tests = [T('QUICK', '2026-12-16T01:00:00Z', { suspect: 'IDENTICAL_VALUES' }), ...healthy().slice(1)]
      expect(codes(decide(input({ tests }, { current_status: 'MAINTENANCE' })))).toEqual(['WARN:SUSPECT', 'WARN:MACHINE_STATUS'])
    })
    it('a QUICK picked for QC and not re-measured within 7 days → WARN', () => {
      const tests = [...healthy(), T('QUICK', '2026-12-07T01:00:00Z', { qc_status: 'PENDING' })]
      expect(codes(decide(input({ tests })))).toEqual(['WARN:QC_PENDING'])
    })
    it('mode WARN downgrades every BLOCK; mode OFF skips everything', () => {
      const bad = { tests: [] as TestLite[] }
      expect(decide(input(bad)).verdict).toBe('BLOCK')
      const warn = decide(input(bad, { mode: 'WARN' }))
      expect(warn.verdict).toBe('WARN')
      expect(warn.reasons.every(r => r.severity !== 'BLOCK')).toBe(true)
      const off = decide(input(bad, { mode: 'OFF' }))
      expect(off).toMatchObject({ verdict: 'OK', skipped: true, reasons: [] })
    })
    it('PLAN context never blocks, whatever is wrong', () => {
      const d = decide(input({ tests: [T('QUICK', '2026-12-16T01:00:00Z', { result: 'FAIL' })], context: 'PLAN' }, { last_repair_closed_at: new Date('2026-12-10T00:00:00Z'), technologies: ['GAS'] }))
      expect(d.verdict).toBe('WARN')
      expect(d.reasons.length).toBeGreaterThan(3)
      expect(d.reasons.some(r => r.severity === 'BLOCK')).toBe(false)
    })
    it('levels without criteria are not checked (pipe / drill: QUICK only)', () => {
      const d = decide(input({ tests: [T('QUICK', '2026-12-16T01:00:00Z')], levels_required: ['QUICK'] }, { last_repair_closed_at: new Date('2026-12-10T00:00:00Z') }))
      expect(d.verdict).toBe('OK')
    })
  })

  describe('anti-fake', () => {
    const r = (vals: number[]) => vals.map((v, i) => ({ metric: 'SIZE_DEV_MM', sample_no: i + 1, measured: v }))
    it('IDENTICAL_VALUES only when the previous 3 days all match exactly', () => {
      expect(identicalValues(r([0.2, 0.3]), [r([0.2, 0.3]), r([0.2, 0.3]), r([0.2, 0.3])])).toBe(true)
      expect(identicalValues(r([0.2, 0.3]), [r([0.2, 0.3]), r([0.2, 0.3])])).toBe(false) // only 2 earlier days
      expect(identicalValues(r([0.2, 0.3]), [r([0.2, 0.3]), r([0.2, 0.31]), r([0.2, 0.3])])).toBe(false)
    })
    it('QC re-measure: all |Δ| ≤ 0.3 → CONFIRMED, one 0.31 → MISMATCH, missing/extra reading → error', () => {
      expect(qcCompare(r([0.2, 0.3]), r([0.5, 0.0])).status).toBe('CONFIRMED')
      const m = qcCompare(r([0.2, 0.3]), r([0.2, 0.61]))
      expect(m.status).toBe('MISMATCH')
      expect(m.deltas[1]).toMatchObject({ delta: 0.31 })
      expect(() => qcCompare(r([0.2, 0.3]), r([0.2]))).toThrow(CapabilityInputError)
      expect(() => qcCompare(r([0.2]), r([0.2, 0.3]))).toThrow(CapabilityInputError)
    })
    it('photo key must stay under capability/', () => {
      expect(photoKeyError('capability/2026/12/a.jpg')).toBeNull()
      expect(photoKeyError('drawings/a.pdf')).toMatch(/capability/)
      expect(photoKeyError('capability/../drawings/a.pdf')).not.toBeNull()
      expect(photoKeyError('capability/a b.jpg')).not.toBeNull()
    })
  })

  it('nesting technology text → capability technology', () => {
    expect(normTechnology('Plasma [PlainCuttingUnit]')).toBe('PLASMA')
    expect(normTechnology('Gas [PlainCuttingUnit]')).toBe('GAS')
    expect(normTechnology('')).toBeNull()
    expect(normTechnology('Laser')).toBeNull()
    expect(normTechnology(null)).toBeNull()
  })
})
