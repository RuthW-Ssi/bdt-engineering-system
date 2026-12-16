// CNC capability profile (plan §3 "Profile") — computed on read, never stored. Pure: the service loads the tests.
import {
  bangkokDate, effectiveResult, qcDone, ERR_PER_M_METRIC, KERF_METRIC, Level, machineStatus, MachineState, periodicValidity,
  quickValidity, TestLite, Verdict,
} from './capability-rules'

// ponytail: fixed thickness bands; derive from the criteria bands once criteria get thickness ranges.
export const THICK_BANDS: { label: string; min: number; max: number | null }[] = [
  { label: '≤6', min: 0, max: 6 },
  { label: '6–12', min: 6, max: 12 },
  { label: '12–20', min: 12, max: 20 },
  { label: '20–40', min: 20, max: 40 },
  { label: '>40', min: 40, max: null },
]
export const KERF_SAMPLE_TESTS = 30

export function bandOf(thick: number) {
  return THICK_BANDS.find(b => thick > b.min - 1e-9 && (b.max == null || thick <= b.max + 1e-9)) ?? THICK_BANDS[THICK_BANDS.length - 1]
}

export interface ProfileTest extends TestLite {
  technology: string
  thick_mm: number
  readings: { source: string; metric: string; measured: number }[]
}

const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d

export function meanSd(values: number[]) {
  const n = values.length
  if (!n) return { mean: null, sd: null, n: 0 }
  const mean = values.reduce((s, v) => s + v, 0) / n
  const sd = n > 1 ? Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : null
  return { mean: round(mean), sd: sd == null ? null : round(sd), n }
}

/** Readings that count for a test: the QC ones when QC found a mismatch, else the operator's. */
const countedReadings = (t: ProfileTest) => t.readings.filter(r => r.source === (t.qc_status === 'MISMATCH' ? 'QC' : 'OPERATOR'))

export function buildProfile(machine: MachineState, tests: ProfileTest[], levelsByTech: Record<string, Level[]>, now: Date) {
  const today = bangkokDate(now)
  return machine.technologies.map(tech => {
    const mine = tests.filter(t => t.technology === tech)
    const needs = new Set(levelsByTech[tech] ?? [])
    const { status, latest } = machineStatus(mine)
    const quick = quickValidity(mine, today, machine.consumable_changed_at)
    const weekly = needs.has('WEEKLY') ? periodicValidity(mine, 'WEEKLY', today) : null
    const monthly = needs.has('MONTHLY') ? periodicValidity(mine, 'MONTHLY', today) : null
    const w = latest.WEEKLY
    const errs = w ? countedReadings(w as ProfileTest).filter(r => r.metric === ERR_PER_M_METRIC).map(r => Math.abs(r.measured)) : []
    const validQuick = mine.filter(t => t.level === 'QUICK' && effectiveResult(t) !== 'FAIL')
      .sort((a, b) => b.tested_at.getTime() - a.tested_at.getTime() || b.id - a.id)
    const bands = THICK_BANDS.map(b => {
      const inBand = validQuick.filter(t => bandOf(t.thick_mm).label === b.label).slice(0, KERF_SAMPLE_TESTS)
      const kerf = meanSd(inBand.flatMap(t => countedReadings(t).filter(r => r.metric === KERF_METRIC).map(r => r.measured)))
      return { band: b.label, thick_min_mm: b.min, thick_max_mm: b.max, tests: inBand.length, kerf_mm: kerf }
    }).filter(b => b.tests > 0)
    const afterRepairMissing = needs.has('MONTHLY') && machine.last_repair_closed_at != null
      && !mine.some(t => t.level === 'MONTHLY' && t.tested_at > machine.last_repair_closed_at! && qcDone(t) && effectiveResult(t) !== 'FAIL')
    return {
      technology: tech,
      status: status as Verdict | null,
      latest: Object.fromEntries(Object.entries(latest).map(([l, t]) => [l, t && { id: t.id, shift_date: t.shift_date, result: effectiveResult(t), qc_status: t.qc_status }])),
      valid_until: { quick: quick.valid_until, weekly: weekly?.due_date ?? null, monthly: monthly?.due_date ?? null },
      quick, weekly, monthly,
      error_per_m_mm: errs.length ? round(Math.max(...errs)) : null,
      max_reliable_len_mm: w?.max_reliable_len_mm ?? null,
      bands,
      flags: {
        suspect: latest.QUICK?.suspect ?? null,
        qc_pending: mine.filter(t => t.qc_status === 'PENDING').map(t => t.id),
        after_repair_missing: afterRepairMissing,
        consumable_changed_at: machine.consumable_changed_at,
      },
    }
  })
}
