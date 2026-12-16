// Capacity Planning — pure calculation (plan capacity-planning/dev-plan-v1.md §4.1–4.4, 4.6). No Prisma import:
// every input is a plain object, every std value comes in as an approved CAP-* cost_rate row. Numbers stay JS doubles
// here; the service rounds at the API edge.

export const PRODUCT_TYPES = ['AirPEB', 'AirTruss', 'AirBuild', 'AirDesign'] as const
export const STAGE_PROFILES = [...PRODUCT_TYPES, 'BU-only'] as const
export const UPSTREAM_STAGES = ['PLATE_CUT', 'PIPE_CUT', 'BUILD_UP'] as const
export const FIT_STAGE = 'FIT_WELD'
export const ALL_PERIOD = 'ALL'
export const OVERLOAD_TOL_T = 0.5
export const LABELS = ['IN_HOUSE', 'OUTSOURCE', 'KIT_OUT', 'BUY_PARTS', 'SPLIT'] as const
export type StrategyLabel = (typeof LABELS)[number]
// Line flags; the first three block approve (§4.7). CLAMPED is a warning.
export const BLOCKING_FLAGS = ['NO_TONS', 'NO_PHASING', 'NO_SHARE'] as const

export interface CapRate {
  rate_code: string
  version: number
  product_type: string
  process: string
  rate_type: string
  uom: string
  value: number
  basis: string
  source_ref: string | null
  effective_from?: string
}

export interface CalcLine {
  id: number
  line_no: number
  product_type: string
  stage_profile: string
  firmness: string // FIRM | TARGET
  tons_total: number | null
  value_mb_total: number | null
  value_mb_plan: number | null
  gp_pct: number | null
  tons_plan: number | null // honoured only when tons_basis = MANUAL
  tons_basis: string | null
  monthly_revenue: Record<string, number> // MB per revenue month
  priority_rank: number | null
}
export interface CalcStage { id: number; code: string }
export interface CalcCapacity {
  stage_id: number
  period: string
  method: string // RATE | DIRECT
  rate_kg_h: number | null
  machines: number | null
  shifts: number | null
  hours_per_shift: number | null
  work_days: number | null
  utilization: number | null
  direct_ton: number | null
}
export interface CalcDecision {
  line_id: number
  stage_id: number
  period: string
  inhouse_pct: number
  vendor_id: number | null
  origin: string // MANUAL | AUTO
}
export interface CalcScenario { period_from: string; period_to: string; prod_offset_months: number }

export interface MonthCell { load: number; inhouse: number; outsourced: number; pct: number; vendor_id: number | null }
export interface LineStage { load: number; inhouse: number; outsourced: number; inhouse_pct: number | null; months: Record<string, MonthCell> }
export interface LineResult {
  id: number
  line_no: number
  firmness: string
  stage_profile: string
  tons_plan: number | null
  tons_basis: string | null
  tons_source: string | null
  thb_per_ton: number | null // money: THB/t of the line (value_mb_plan / tons_plan)
  flags: string[]
  prod: Record<string, number>
  stages: Record<string, LineStage>
  label: StrategyLabel | null
}
export interface StageMonth {
  load: number
  inhouse: number
  outsourced: number
  by_vendor: Record<string, number> // vendor id or 'none'
  capacity: number | null
  gap: number | null
  utilization: number | null
  overload: boolean
}
export interface StageResult { stage_id: number; code: string; has_shares: boolean; months: Record<string, StageMonth> }
export interface CalcResult {
  months: string[]
  tail_month_incomplete: boolean
  lines: LineResult[]
  stages: StageResult[]
}

// ── months ──────────────────────────────────────────────────────────────────────────────────────
export function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number)
  const t = y * 12 + (m - 1) + n
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`
}
export function monthRange(from: string, to: string): string[] {
  const out: string[] = []
  for (let m = from; m <= to && out.length < 240; m = addMonths(m, 1)) out.push(m)
  return out
}

// ── rates ───────────────────────────────────────────────────────────────────────────────────────
export function findRate(rates: CapRate[], rate_type: string, process: string, product_type = 'ALL'): CapRate | undefined {
  return rates.find(r => r.rate_type === rate_type && r.process === process && r.product_type === product_type)
}
export const shareRate = (rates: CapRate[], profile: string, stage: string) => findRate(rates, 'STAGE_SHARE', stage, profile)
export const thbtRate = (rates: CapRate[], productType: string) => findRate(rates, 'THB_PER_TON', 'ALL', productType)
export const stageHasShares = (rates: CapRate[], stage: string) => rates.some(r => r.rate_type === 'STAGE_SHARE' && r.process === stage)

// §4.1 tons in the plan
export function tonsPlan(line: CalcLine, rates: CapRate[]) {
  if (line.tons_basis === 'MANUAL' && line.tons_plan != null) {
    return { tons_plan: line.tons_plan, tons_basis: 'MANUAL', tons_source: null as string | null, thb_rate: null as number | null }
  }
  if ((line.tons_total ?? 0) > 0 && (line.value_mb_total ?? 0) > 0) {
    return {
      tons_plan: (line.tons_total as number) * (line.value_mb_plan ?? 0) / (line.value_mb_total as number),
      tons_basis: 'FILE_RATIO', tons_source: 'tons × value in plan ÷ total value (sales file)', thb_rate: null,
    }
  }
  const r = thbtRate(rates, line.product_type)
  if (r && r.value > 0) {
    return { tons_plan: (line.value_mb_plan ?? 0) * 1e6 / r.value, tons_basis: 'THB_PER_TON', tons_source: `${r.rate_code} v${r.version}`, thb_rate: r.value }
  }
  return { tons_plan: null, tons_basis: null, tons_source: null, thb_rate: null }
}

// §4.2 production tons per month: revenue month − offset; months outside the plan are clamped to its edge.
export function phase(tons: number, revenue: Record<string, number>, offset: number, from: string, to: string) {
  const prod: Record<string, number> = {}
  const flags: string[] = []
  const R = Object.values(revenue).reduce((s, v) => s + (Number(v) || 0), 0)
  if (!(R > 0)) return { prod, flags: ['NO_PHASING'] }
  for (const [rm, v] of Object.entries(revenue)) {
    if (!v) continue
    let m = addMonths(rm, -offset)
    if (m < from || m > to) { m = m < from ? from : to; if (!flags.includes('CLAMPED')) flags.push('CLAMPED') }
    prod[m] = (prod[m] ?? 0) + tons * Number(v) / R
  }
  return { prod, flags }
}

// §4.3 capacity t/month of one row
export function capacityTon(c: CalcCapacity): number | null {
  if (c.method === 'DIRECT') return c.direct_ton
  const f = [c.rate_kg_h, c.hours_per_shift, c.work_days, c.shifts, c.machines, c.utilization]
  if (f.some(v => v == null)) return null
  return f.reduce((p, v) => (p as number) * (v as number), 1)! / 1000
}

// month row beats the 'ALL' row
export function pickPeriod<T extends { period: string }>(rows: T[], month: string): T | undefined {
  return rows.find(r => r.period === month) ?? rows.find(r => r.period === ALL_PERIOD)
}

// §4.4 strategy label from plan-total in-house % per stage code (stages without load are left out)
export function strategyLabel(pct: Record<string, number>): StrategyLabel | null {
  const codes = Object.keys(pct)
  if (!codes.length) return null
  const hi = (c: string) => pct[c] >= 99.5
  const lo = (c: string) => pct[c] <= 0.5
  if (codes.every(hi)) return 'IN_HOUSE'
  if (codes.every(lo)) return 'OUTSOURCE'
  const up = codes.filter(c => (UPSTREAM_STAGES as readonly string[]).includes(c))
  if (up.length && pct[FIT_STAGE] != null) {
    if (up.every(hi) && lo(FIT_STAGE)) return 'KIT_OUT'
    if (up.every(lo) && hi(FIT_STAGE)) return 'BUY_PARTS'
  }
  return 'SPLIT'
}

// Presets of §4.4 → in-house % per stage code ('ALL' rows). Stages after fit-up (paint) follow fit-up.
export function presetPct(preset: string, stageCode: string): number {
  const up = (UPSTREAM_STAGES as readonly string[]).includes(stageCode)
  switch (preset) {
    case 'IN_HOUSE': return 100
    case 'OUTSOURCE': return 0
    case 'KIT_OUT': return up ? 100 : 0
    case 'BUY_PARTS': return up ? 0 : 100
  }
  throw new Error(`unknown preset ${preset}`)
}

const groupBy = <T, K>(rows: T[], key: (r: T) => K) => {
  const m = new Map<K, T[]>()
  for (const r of rows) { const k = key(r); m.set(k, [...(m.get(k) ?? []), r]) }
  return m
}

export function computeScenario(
  sc: CalcScenario, stages: CalcStage[], lines: CalcLine[], capacity: CalcCapacity[], decisions: CalcDecision[], rates: CapRate[],
): CalcResult {
  const months = monthRange(sc.period_from, sc.period_to)
  const decBy = groupBy(decisions, d => `${d.line_id}:${d.stage_id}`)
  const capBy = groupBy(capacity, c => c.stage_id)
  const hasShares = new Map(stages.map(s => [s.code, stageHasShares(rates, s.code)]))
  const stageRes: StageResult[] = stages.map(s => ({
    stage_id: s.id, code: s.code, has_shares: hasShares.get(s.code)!,
    months: Object.fromEntries(months.map(m => {
      const row = pickPeriod(capBy.get(s.id) ?? [], m)
      const cap = row ? capacityTon(row) : null
      return [m, { load: 0, inhouse: 0, outsourced: 0, by_vendor: {}, capacity: cap, gap: null, utilization: null, overload: false }]
    })),
  }))

  const lineRes = lines.map((l): LineResult => {
    const t = tonsPlan(l, rates)
    const flags: string[] = []
    let prod: Record<string, number> = {}
    if (t.tons_plan == null) flags.push('NO_TONS')
    else {
      const p = phase(t.tons_plan, l.monthly_revenue ?? {}, sc.prod_offset_months, sc.period_from, sc.period_to)
      prod = p.prod
      flags.push(...p.flags)
    }
    const out: LineResult = {
      id: l.id, line_no: l.line_no, firmness: l.firmness, stage_profile: l.stage_profile,
      tons_plan: t.tons_plan, tons_basis: t.tons_basis, tons_source: t.tons_source,
      thb_per_ton: t.tons_plan && l.value_mb_plan != null ? l.value_mb_plan * 1e6 / t.tons_plan : null,
      flags, prod, stages: {}, label: null,
    }
    const totalPct: Record<string, number> = {}
    stages.forEach((s, si) => {
      const sr = shareRate(rates, l.stage_profile, s.code)
      // A stage nobody has shares for yet (PAINT today) is reported on the stage, not as a line flag.
      if (!sr && hasShares.get(s.code) && !flags.includes('NO_SHARE')) flags.push('NO_SHARE')
      const share = sr ? sr.value / 100 : 0
      const decs = decBy.get(`${l.id}:${s.id}`) ?? []
      const ls: LineStage = { load: 0, inhouse: 0, outsourced: 0, inhouse_pct: null, months: {} }
      for (const [m, tons] of Object.entries(prod)) {
        const load = tons * share
        const d = pickPeriod(decs, m)
        const pct = d ? d.inhouse_pct : 100
        const inhouse = load * pct / 100
        const cell: MonthCell = { load, inhouse, outsourced: load - inhouse, pct, vendor_id: d?.vendor_id ?? null }
        ls.months[m] = cell
        ls.load += load; ls.inhouse += inhouse; ls.outsourced += cell.outsourced
        const sm = stageRes[si].months[m]
        sm.load += load; sm.inhouse += inhouse; sm.outsourced += cell.outsourced
        if (cell.outsourced > 0) {
          const k = String(cell.vendor_id ?? 'none')
          sm.by_vendor[k] = (sm.by_vendor[k] ?? 0) + cell.outsourced
        }
      }
      if (ls.load > 0) { ls.inhouse_pct = ls.inhouse / ls.load * 100; totalPct[s.code] = ls.inhouse_pct }
      out.stages[s.code] = ls
    })
    out.label = strategyLabel(totalPct)
    return out
  })

  for (const s of stageRes) {
    for (const sm of Object.values(s.months)) {
      if (sm.capacity == null) continue
      sm.gap = sm.capacity - sm.inhouse
      sm.utilization = sm.capacity > 0 ? sm.inhouse / sm.capacity : null
      sm.overload = sm.inhouse > sm.capacity + OVERLOAD_TOL_T
    }
  }
  // The last plan month(s) need revenue months after the file's last one (Jan 2028 for Dec 2027 at offset 1).
  const lastRev = lines.flatMap(l => Object.keys(l.monthly_revenue ?? {})).sort().pop()
  const tail_month_incomplete = sc.prod_offset_months > 0 && (!lastRev || lastRev < addMonths(sc.period_to, sc.prod_offset_months))
  return { months, tail_month_incomplete, lines: lineRes, stages: stageRes }
}

// §4.6 scenario totals
export interface ScenarioTotals {
  total_tons: number
  firm_tons: number
  stages: Array<{
    stage_id: number; code: string; load: number; capacity: number | null; inhouse: number; outsourced: number
    utilization: number | null; overloaded_months: number
  }>
  outsourced_by_vendor: Record<string, number>
  labels: Record<string, number>
  flags: Record<string, number>
}
export function scenarioTotals(r: CalcResult): ScenarioTotals {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
  const outsourced_by_vendor: Record<string, number> = {}
  const stages = r.stages.map(s => {
    const ms = Object.values(s.months)
    const caps = ms.filter(m => m.capacity != null)
    const capacity = caps.length ? sum(caps.map(m => m.capacity as number)) : null
    const inhouse = sum(ms.map(m => m.inhouse))
    for (const m of ms) for (const [k, v] of Object.entries(m.by_vendor)) outsourced_by_vendor[k] = (outsourced_by_vendor[k] ?? 0) + v
    return {
      stage_id: s.stage_id, code: s.code, load: sum(ms.map(m => m.load)), capacity, inhouse,
      outsourced: sum(ms.map(m => m.outsourced)), utilization: capacity ? inhouse / capacity : null,
      overloaded_months: ms.filter(m => m.overload).length,
    }
  })
  const labels: Record<string, number> = {}
  const flags: Record<string, number> = {}
  for (const l of r.lines) {
    if (l.label) labels[l.label] = (labels[l.label] ?? 0) + 1
    for (const f of l.flags) flags[f] = (flags[f] ?? 0) + 1
  }
  return {
    total_tons: sum(r.lines.map(l => l.tons_plan ?? 0)),
    firm_tons: sum(r.lines.filter(l => l.firmness === 'FIRM').map(l => l.tons_plan ?? 0)),
    stages, outsourced_by_vendor, labels, flags,
  }
}

export function compareTotals(a: ScenarioTotals, b: ScenarioTotals) {
  const d = (x: number | null, y: number | null) => (x == null || y == null ? null : y - x)
  return {
    total_tons: d(a.total_tons, b.total_tons),
    stages: a.stages.map(sa => {
      const sb = b.stages.find(s => s.code === sa.code)
      return {
        code: sa.code, load: d(sa.load, sb?.load ?? null), capacity: d(sa.capacity, sb?.capacity ?? null),
        inhouse: d(sa.inhouse, sb?.inhouse ?? null), outsourced: d(sa.outsourced, sb?.outsourced ?? null),
        overloaded_months: d(sa.overloaded_months, sb?.overloaded_months ?? null),
      }
    }),
  }
}
