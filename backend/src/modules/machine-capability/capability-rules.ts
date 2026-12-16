// CNC capability check — pure rules (plan part-production/p2-dev-plan.md §3 "Capability verdict / Validity / Status /
// decide()"). No Prisma, no clock: callers pass `now`. The verdict of a test is always computed here from the stored
// criteria snapshot; the client never sends PASS / LIMITED / FAIL.

export const LEVELS = ['QUICK', 'WEEKLY', 'MONTHLY'] as const
export type Level = (typeof LEVELS)[number]
export const TECHNOLOGIES = ['PLASMA', 'GAS', 'PIPE_PLASMA', 'DRILL'] as const
export type Technology = (typeof TECHNOLOGIES)[number]
export const MODES = ['OFF', 'WARN', 'ENFORCE'] as const
export type Mode = (typeof MODES)[number]
export const TRIGGERS = ['SHIFT_START', 'CONSUMABLE', 'SCHEDULED', 'AFTER_REPAIR', 'RETEST'] as const
export const EVALS = ['ABS_DEV', 'MAX', 'RANGE'] as const
export type EvalKind = (typeof EVALS)[number]
export const BASES = ['ASSUMPTION', 'STANDARD', 'STUDY'] as const
export const QC_STATUSES = ['NONE', 'PENDING', 'CONFIRMED', 'MISMATCH'] as const
export type QcStatus = (typeof QC_STATUSES)[number]
export const CONTEXTS = ['RELEASE', 'PLAN'] as const
export type DecideContext = (typeof CONTEXTS)[number]

export type Verdict = 'PASS' | 'LIMITED' | 'FAIL'
export type ReadingVerdict = Verdict | 'INFO'

// ponytail: fixed day counts and tolerance from plan §3 / §6 Q14; move to a settings row if QC wants to tune them.
export const WEEKLY_DAYS = 7
export const MONTHLY_DAYS = 30
export const GRACE_DAYS = 2
export const QC_TOLERANCE_MM = 0.3
export const QUICK_QC_PENDING_DAYS = 7 // a QUICK picked for QC re-measure and not done within a week → WARN
export const IDENTICAL_LOOKBACK = 3
export const DEFAULT_SIZE_TOL_MM = 1.0
export const MAX_RELIABLE_CAP_MM = 99999.9
export const KERF_METRIC = 'KERF_MM'
export const SIZE_METRIC = 'SIZE_DEV_MM'
export const ERR_PER_M_METRIC = 'ERR_PER_M_MM'
export const CAPABILITY_PERMISSION = 'machine-capability'
export const OVERRIDE_REASON_MIN = 10
export const PHOTO_PREFIX = 'capability/'

const BANGKOK_OFFSET_MS = 7 * 3600 * 1000 // Asia/Bangkok: UTC+7, no daylight saving
const DAY_MS = 86400 * 1000
const EPS = 1e-9

const RANK: Record<Verdict, number> = { PASS: 0, LIMITED: 1, FAIL: 2 }
export const worst = (vs: Verdict[]): Verdict => vs.reduce<Verdict>((w, v) => (RANK[v] > RANK[w] ? v : w), 'PASS')

/** Nesting file technology text ("Plasma [PlainCuttingUnit]", "Gas [PlainCuttingUnit]") → capability technology. */
export function normTechnology(raw: string | null | undefined): Technology | null {
  if (!raw) return null
  if (/^\s*plasma/i.test(raw)) return 'PLASMA'
  if (/^\s*gas/i.test(raw)) return 'GAS'
  return null
}

// ── Bangkok calendar ──
/** Asia/Bangkok calendar day of an instant, 'YYYY-MM-DD'. */
export function bangkokDate(d: Date): string {
  return new Date(d.getTime() + BANGKOK_OFFSET_MS).toISOString().slice(0, 10)
}
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
}
/** b − a in whole days (both 'YYYY-MM-DD'). */
export function dayDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS)
}
/** Monday of the day's ISO week — the QC sampling bucket for QUICK tests. */
export function weekStart(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay() // 0 = Sunday
  return addDays(day, -((dow + 6) % 7))
}
/** End of a Bangkok day as an instant (the QUICK test is valid until then). */
export function bangkokDayEnd(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS - BANGKOK_OFFSET_MS - 1)
}

// ── criteria → snapshot → verdict ──
export interface CriterionInput {
  id: number
  level: string
  technology: string
  thick_min_mm: number | null
  thick_max_mm: number | null
  metric: string
  unit: string
  eval: string
  pass_base: number | null
  pass_per_thk: number
  limited_base: number | null
  limited_per_thk: number
  min_readings: number
  basis: string
  version: number
}

/** One criterion with its limits worked out for the test thickness — stored on the test (criteria_snapshot). */
export interface SnapshotCriterion {
  criterion_id: number
  version: number
  metric: string
  unit: string
  eval: EvalKind
  pass_limit: number | null // RANGE: lower bound
  limited_limit: number | null // RANGE: upper bound
  min_readings: number
  basis: string
}

export interface Reading {
  metric: string
  sample_no: number
  nominal?: number | null
  measured: number
}

export interface JudgedReading extends Reading {
  verdict: ReadingVerdict
  value: number // the number compared with the limits (|dev| for ABS_DEV)
}

export class CapabilityInputError extends Error {
  constructor(public readonly code: string, message: string, public readonly detail?: unknown) {
    super(message)
  }
}

const r3 = (n: number) => Math.round(n * 1000) / 1000

export function criterionApplies(c: Pick<CriterionInput, 'thick_min_mm' | 'thick_max_mm'>, thick: number): boolean {
  return (c.thick_min_mm == null || thick >= c.thick_min_mm - EPS) && (c.thick_max_mm == null || thick <= c.thick_max_mm + EPS)
}

export function buildSnapshot(criteria: CriterionInput[], thick: number): SnapshotCriterion[] {
  return criteria
    .filter(c => criterionApplies(c, thick))
    .map(c => ({
      criterion_id: c.id, version: c.version, metric: c.metric, unit: c.unit, eval: c.eval as EvalKind,
      pass_limit: c.pass_base == null ? null : r3(c.pass_base + c.pass_per_thk * thick),
      limited_limit: c.limited_base == null ? null : r3(c.limited_base + c.limited_per_thk * thick),
      min_readings: c.min_readings, basis: c.basis,
    }))
    .sort((a, b) => a.metric.localeCompare(b.metric))
}

export function judgeReading(c: SnapshotCriterion, r: Reading): JudgedReading {
  const value = c.eval === 'ABS_DEV' ? Math.abs(r.measured - (r.nominal ?? 0)) : r.measured
  let verdict: ReadingVerdict
  if (c.pass_limit == null || c.limited_limit == null) verdict = 'INFO'
  else if (c.eval === 'RANGE') verdict = value >= c.pass_limit - EPS && value <= c.limited_limit + EPS ? 'PASS' : 'FAIL'
  else verdict = value <= c.pass_limit + EPS ? 'PASS' : value <= c.limited_limit + EPS ? 'LIMITED' : 'FAIL'
  return { ...r, value: r3(value), verdict }
}

const readingKey = (r: Pick<Reading, 'metric' | 'sample_no'>) => `${r.metric}#${r.sample_no}`

/** Every reading is judged; every criterion needs ≥ min_readings (else CapabilityInputError → 400). Result = worst. */
export function evaluateReadings(snapshot: SnapshotCriterion[], readings: Reading[]): { result: Verdict; readings: JudgedReading[] } {
  if (!snapshot.length) throw new CapabilityInputError('NO_CRITERIA', 'No active criteria for this level, technology and thickness')
  const byMetric = new Map(snapshot.map(c => [c.metric, c]))
  const seen = new Set<string>()
  for (const r of readings) {
    if (!byMetric.has(r.metric)) throw new CapabilityInputError('UNKNOWN_METRIC', `Metric ${r.metric} is not a criterion of this test`)
    if (!Number.isFinite(r.measured) || (r.nominal != null && !Number.isFinite(r.nominal))) throw new CapabilityInputError('BAD_READING', `Reading ${readingKey(r)} is not a number`)
    if (seen.has(readingKey(r))) throw new CapabilityInputError('DUPLICATE_READING', `Reading ${r.metric} sample ${r.sample_no} is given twice`)
    seen.add(readingKey(r))
  }
  const missing = snapshot
    .map(c => ({ metric: c.metric, need: c.min_readings, got: readings.filter(r => r.metric === c.metric).length }))
    .filter(m => m.got < m.need)
  if (missing.length) {
    throw new CapabilityInputError('MISSING_READINGS', `Missing readings: ${missing.map(m => `${m.metric} ${m.got}/${m.need}`).join(', ')}`, missing)
  }
  const judged = readings.map(r => judgeReading(byMetric.get(r.metric)!, r))
  const result = worst(judged.flatMap(j => (j.verdict === 'INFO' ? [] : [j.verdict])))
  return { result, readings: judged }
}

/** WEEKLY: max reliable part length (mm) = size tolerance (mm) ÷ worst error per metre (mm/m). Null without a reading. */
export function maxReliableLenMm(readings: Reading[], sizeTolMm: number): number | null {
  const errs = readings.filter(r => r.metric === ERR_PER_M_METRIC).map(r => Math.abs(r.measured))
  if (!errs.length) return null
  const err = Math.max(...errs)
  if (err <= EPS) return MAX_RELIABLE_CAP_MM
  return Math.min(MAX_RELIABLE_CAP_MM, Math.round((sizeTolMm / err) * 1000 * 10) / 10)
}

// ── anti-fake ──
/** QC re-measure: every operator reading must be re-measured (no extras); all |Δ| ≤ tol → CONFIRMED else MISMATCH. */
export function qcCompare(operator: Reading[], qc: Reading[], tol = QC_TOLERANCE_MM) {
  const qcBy = new Map(qc.map(r => [readingKey(r), r]))
  const opKeys = new Set(operator.map(readingKey))
  const missing = operator.filter(r => !qcBy.has(readingKey(r))).map(readingKey)
  const extra = qc.filter(r => !opKeys.has(readingKey(r))).map(readingKey)
  if (missing.length || extra.length) {
    throw new CapabilityInputError('QC_READINGS_MISMATCH', `QC must re-measure exactly the operator readings${missing.length ? ` — missing ${missing.join(', ')}` : ''}${extra.length ? ` — not measured by the operator ${extra.join(', ')}` : ''}`, { missing, extra })
  }
  const deltas = operator.map(r => ({ metric: r.metric, sample_no: r.sample_no, operator: r.measured, qc: qcBy.get(readingKey(r))!.measured, delta: r3(qcBy.get(readingKey(r))!.measured - r.measured) }))
  const status: 'CONFIRMED' | 'MISMATCH' = deltas.every(d => Math.abs(d.delta) <= tol + EPS) ? 'CONFIRMED' : 'MISMATCH'
  return { status, deltas }
}

/** IDENTICAL_VALUES: the readings equal those of each of the previous 3 QUICK tests (same machine + technology,
 *  each on another day). `previous` = newest first, one test per earlier day. */
export function identicalValues(current: Reading[], previous: Reading[][], lookback = IDENTICAL_LOOKBACK): boolean {
  if (previous.length < lookback || !current.length) return false
  const sig = (rs: Reading[]) => rs.map(r => `${readingKey(r)}=${r3(r.measured)}`).sort().join('|')
  const mine = sig(current)
  return previous.slice(0, lookback).every(p => sig(p) === mine)
}

// ── status / validity / decide ──
export interface TestLite {
  id: number
  level: string
  tested_at: Date
  shift_date: string // 'YYYY-MM-DD' (Bangkok)
  result: Verdict
  qc_status: string
  qc_result: Verdict | null
  suspect: string | null
  max_reliable_len_mm: number | null
}

/** Once QC has re-measured (CONFIRMED or MISMATCH): the worse of the operator and the QC verdict — a QC re-measure can
 *  only downgrade a test, never lift a FAIL to PASS (S30-CAP-AUD #2, re-audit L2). */
export const effectiveResult = (t: Pick<TestLite, 'result' | 'qc_status' | 'qc_result'>): Verdict =>
  t.qc_result ? worst([t.result, t.qc_result]) : t.result

const newestFirst = (a: TestLite, b: TestLite) => b.tested_at.getTime() - a.tested_at.getTime() || b.id - a.id
const latestOf = (tests: TestLite[], level: Level) => tests.filter(t => t.level === level).sort(newestFirst)[0] ?? null

/** Worst effective result over the latest (non-void) test of each level. FAIL stands until a newer PASS/LIMITED. */
export function machineStatus(tests: TestLite[]) {
  const latest = Object.fromEntries(LEVELS.map(l => [l, latestOf(tests, l)])) as Record<Level, TestLite | null>
  const present = LEVELS.flatMap(l => (latest[l] ? [effectiveResult(latest[l]!)] : []))
  return { status: present.length ? worst(present) : null, latest }
}

export interface PeriodicValidity {
  level: Level
  last_valid_id: number | null
  last_valid_date: string | null
  due_date: string | null
  overdue_days: number | null // null = never had a valid test
  state: 'OK' | 'WARN' | 'BLOCK'
  pending_qc_id: number | null // a newer test waiting for QC re-measure
}

/** QC has re-measured the test (CONFIRMED or MISMATCH). */
export const qcDone = (t: Pick<TestLite, 'qc_status'>) => t.qc_status === 'CONFIRMED' || t.qc_status === 'MISMATCH'

/** WEEKLY/MONTHLY: a test counts once QC re-measured it (CONFIRMED / MISMATCH) and it did not FAIL. */
export function periodicValidity(tests: TestLite[], level: 'WEEKLY' | 'MONTHLY', today: string): PeriodicValidity {
  const days = level === 'WEEKLY' ? WEEKLY_DAYS : MONTHLY_DAYS
  const ofLevel = tests.filter(t => t.level === level).sort(newestFirst)
  const lastValid = ofLevel.find(t => qcDone(t) && effectiveResult(t) !== 'FAIL') ?? null
  const pending = ofLevel.find(t => t.qc_status === 'PENDING' && t.result !== 'FAIL' && (!lastValid || t.tested_at > lastValid.tested_at)) ?? null
  if (!lastValid) return { level, last_valid_id: null, last_valid_date: null, due_date: null, overdue_days: null, state: 'BLOCK', pending_qc_id: pending?.id ?? null }
  const due = addDays(lastValid.shift_date, days)
  const overdue = dayDiff(due, today)
  const state = overdue <= 0 ? 'OK' : overdue <= GRACE_DAYS ? 'WARN' : 'BLOCK'
  return { level, last_valid_id: lastValid.id, last_valid_date: lastValid.shift_date, due_date: due, overdue_days: Math.max(0, overdue), state, pending_qc_id: pending?.id ?? null }
}

export interface QuickValidity {
  valid: boolean
  test_id: number | null
  valid_until: string | null // Bangkok day
  why: 'OK' | 'NONE_TODAY' | 'BEFORE_CONSUMABLE_CHANGE' | 'FAILED'
}

/** QUICK: valid for its Bangkok shift day only, and only when tested after the last consumable change. */
export function quickValidity(tests: TestLite[], today: string, consumableChangedAt: Date | null): QuickValidity {
  const t = tests.filter(x => x.level === 'QUICK' && x.shift_date === today).sort(newestFirst)[0]
  if (!t) return { valid: false, test_id: null, valid_until: null, why: 'NONE_TODAY' }
  if (consumableChangedAt && t.tested_at.getTime() <= consumableChangedAt.getTime()) return { valid: false, test_id: t.id, valid_until: null, why: 'BEFORE_CONSUMABLE_CHANGE' }
  if (effectiveResult(t) === 'FAIL') return { valid: false, test_id: t.id, valid_until: null, why: 'FAILED' }
  return { valid: true, test_id: t.id, valid_until: today, why: 'OK' }
}

export interface MachineState {
  mode: string
  technologies: string[]
  current_status: string
  consumable_changed_at: Date | null
  last_repair_closed_at: Date | null
}

export interface DecideJob {
  technology: string
  thick_mm?: number | null
  max_part_length_mm?: number | null
}

export type Severity = 'BLOCK' | 'WARN' | 'NOTE'
export interface Reason {
  code: string
  severity: Severity
  message: string
  level?: Level
  downgraded?: boolean // was BLOCK, shown as WARN (PLAN context or mode WARN)
}

export interface Decision {
  verdict: 'OK' | 'WARN' | 'BLOCK'
  skipped: boolean // mode OFF
  mode: string
  context: DecideContext
  reasons: Reason[]
  status: Verdict | null
  quick: QuickValidity | null
  weekly: PeriodicValidity | null
  monthly: PeriodicValidity | null
  max_reliable_len_mm: number | null
}

export interface DecideInput {
  machine: MachineState
  tests: TestLite[] // non-void tests of this machine × technology
  job: DecideJob
  context: DecideContext
  now: Date
  /** levels that have active criteria for the technology (no WEEKLY/MONTHLY criteria → those checks are skipped). */
  levels_required: Level[]
}

/**
 * Release / plan decision (plan §3 decide() table). RELEASE context with mode ENFORCE may BLOCK; mode WARN and the
 * PLAN context turn every BLOCK into WARN; mode OFF skips everything.
 * WEEKLY / MONTHLY severity comes from the last QC-re-measured test only (S30-CAP-AUD #1): a test waiting for QC never
 * changes it, it only adds a QC_PENDING warning. So a new machine under ENFORCE is BLOCKed (WEEKLY_NEVER /
 * MONTHLY_NEVER) until QC confirms its first weekly and monthly — run a new machine in mode WARN until then.
 */
export function decide(input: DecideInput): Decision {
  const { machine, job, context, now } = input
  const base = { mode: machine.mode, context, status: null, quick: null, weekly: null, monthly: null, max_reliable_len_mm: null }
  if (machine.mode === 'OFF') return { ...base, verdict: 'OK', skipped: true, reasons: [] }

  const today = bangkokDate(now)
  const tests = input.tests
  const reasons: Reason[] = []
  const add = (code: string, severity: Severity, message: string, level?: Level) => reasons.push({ code, severity, message, ...(level ? { level } : {}) })
  const needs = new Set(input.levels_required)

  if (!machine.technologies.includes(job.technology)) add('TECH_NOT_SUPPORTED', 'BLOCK', `The machine is not set up for ${job.technology}`)

  const quick = quickValidity(tests, today, machine.consumable_changed_at)
  if (needs.has('QUICK') && !quick.valid) {
    const why = { NONE_TODAY: 'no quick check today', BEFORE_CONSUMABLE_CHANGE: 'consumable changed after the last quick check', FAILED: "today's quick check failed", OK: '' }[quick.why]
    add('NO_QUICK_TODAY', 'BLOCK', `No valid quick check for ${today} (${why})`, 'QUICK')
  }

  const { status, latest } = machineStatus(tests)
  const failed = LEVELS.filter(l => latest[l] && effectiveResult(latest[l]!) === 'FAIL')
  for (const l of failed) add('LATEST_FAIL', 'BLOCK', `Latest ${l} test failed — a new test must pass first`, l)

  const weeklyTest = latest.WEEKLY
  const maxLen = weeklyTest?.max_reliable_len_mm ?? null
  const limited = LEVELS.filter(l => latest[l] && effectiveResult(latest[l]!) === 'LIMITED')
  if (limited.length && !failed.length) {
    const len = job.max_part_length_mm ?? null
    if (len != null && maxLen != null && len <= maxLen + EPS) {
      add('LIMITED_IN_SCOPE', 'NOTE', `Machine is LIMITED (${limited.join(', ')}); longest part ${len} mm ≤ reliable length ${maxLen} mm`)
    } else {
      const why = len == null ? 'longest part length unknown' : maxLen == null ? 'no reliable length from a weekly test' : `longest part ${len} mm > reliable length ${maxLen} mm`
      add('LIMITED_OUT_OF_SCOPE', 'BLOCK', `Machine is LIMITED (${limited.join(', ')}) and the job is out of scope: ${why}`)
    }
  }

  let weekly: PeriodicValidity | null = null
  let monthly: PeriodicValidity | null = null
  for (const level of ['WEEKLY', 'MONTHLY'] as const) {
    if (!needs.has(level)) continue
    const v = periodicValidity(tests, level, today)
    if (level === 'WEEKLY') weekly = v
    else monthly = v
    if (v.pending_qc_id != null) add('QC_PENDING', 'WARN', `${level} test ${testCode(v.pending_qc_id)} waiting for QC re-measure — it counts once QC has re-measured it`, level)
    if (v.state === 'OK') continue
    if (v.overdue_days == null) {
      add(`${level}_NEVER`, 'BLOCK', `No valid ${level.toLowerCase()} calibration on record`, level)
    } else if (v.state === 'WARN') {
      add(`${level}_DUE`, 'WARN', `${level} calibration overdue ${v.overdue_days} day(s) (due ${v.due_date}, grace ${GRACE_DAYS})`, level)
    } else {
      add(`${level}_OVERDUE`, 'BLOCK', `${level} calibration overdue ${v.overdue_days} days (due ${v.due_date})`, level)
    }
  }

  if (needs.has('MONTHLY') && machine.last_repair_closed_at) {
    const closed = machine.last_repair_closed_at.getTime()
    const ok = tests.some(t => t.level === 'MONTHLY' && t.tested_at.getTime() > closed && qcDone(t) && effectiveResult(t) !== 'FAIL')
    if (!ok) add('AFTER_REPAIR', 'BLOCK', `No QC-confirmed monthly calibration after the repair closed ${machine.last_repair_closed_at.toISOString()}`, 'MONTHLY')
  }

  const latestQuick = latest.QUICK
  if (latestQuick?.suspect) add('SUSPECT', 'WARN', `Latest quick check flagged ${latestQuick.suspect}`, 'QUICK')
  const oldPendingQuick = tests.find(t => t.level === 'QUICK' && t.qc_status === 'PENDING' && dayDiff(t.shift_date, today) > QUICK_QC_PENDING_DAYS)
  if (oldPendingQuick) add('QC_PENDING', 'WARN', `Quick check TP-${String(oldPendingQuick.id).padStart(6, '0')} waiting for QC re-measure since ${oldPendingQuick.shift_date}`, 'QUICK')

  if (machine.current_status !== 'OPERATIONAL') add('MACHINE_STATUS', 'WARN', `Machine status is ${machine.current_status}`)

  if (context === 'PLAN' || machine.mode === 'WARN') {
    for (const r of reasons) if (r.severity === 'BLOCK') Object.assign(r, { severity: 'WARN', downgraded: true })
  }
  const verdict = reasons.some(r => r.severity === 'BLOCK') ? 'BLOCK' : reasons.some(r => r.severity === 'WARN') ? 'WARN' : 'OK'
  return { ...base, verdict, skipped: false, reasons, status, quick, weekly, monthly, max_reliable_len_mm: maxLen }
}

/** Test code TP-000123 from the id. */
export const testCode = (id: number) => `TP-${String(id).padStart(6, '0')}`

/** photo_key must be a file-storage key under capability/ — no traversal, no other prefix. */
export function photoKeyError(key: string): string | null {
  if (!key.startsWith(PHOTO_PREFIX)) return `photo_key must start with ${PHOTO_PREFIX}`
  if (key.includes('..') || key.includes('\\') || key.includes('//')) return 'photo_key is not a valid storage key'
  if (!/^[A-Za-z0-9/_.-]+$/.test(key)) return 'photo_key has characters a storage key cannot have'
  return null
}
