// Cost dashboards (D8 completeness, D5 production, D1 portfolio, D4 purchases) — pure, Prisma-free.
// Plan: costing/plan/dashboards-plan.md §4. The service loads counting data with the same rules as
// the cost rollup; everything here only shapes numbers. Values are rounded once, at output.
//   Conversion cost = Σ counting ACTUAL of elements in LABOR / MACHINE / OVERHEAD — never material,
//   subcontract, revenue or PURCHASE.
import { normaliseAccount } from './cost-accounts'
import { KindTotals, round2 } from './cost-rollup'
import { summarize } from './cost-summary'
import { basisOf, OutputLine } from './output-allocation'
import { PlateLine, summarizePlateUsage } from './plate-usage'

// Thresholds — PROPOSALS awaiting the plant / accounting OK (plan §9 open questions), not agreed policy.
export const GAP_RED_PTS = 10 // used % − work % above this → cost light red
export const DATA_WARN_PCT = 80 // data score below this → data light amber
export const YIELD_RED_PTS = 5 // plan yield − actual yield above this → alert
export const LATE_DAYS = 3 // delivery later than plan by more than this → late
export const PR_STUCK_DAYS = 7 // PR without PO for more than this → stuck

export const PROCESS_ORDER = ['cnc', 'built', 'saw', 'fit up', 'blast', 'paint']
const CONVERSION: Record<string, keyof Conversion> = { LABOR: 'labour', MACHINE: 'machine', OVERHEAD: 'overhead' }
const EMPLOYEE_LABOUR = ['LAB-DIR', 'LAB-OT'] // cost groups (matched on group_code)

export type State = 'ok' | 'warn' | 'bad' | 'na'
export interface Cell { state: State; text: string }
export interface DashElement { id: number; code: string; category: string; name?: string; group_code?: string | null }
export interface DashProject { id: number; project_code: string; name: string }
/** Σ counting ACTUAL per project / element / period (revenue already out). */
export interface ActualGroup { project_id: number; element_id: number; period: string; amount: number }
export interface DashOutputLine extends OutputLine { project_id: number }
export interface Conversion { labour: number; machine: number; overhead: number; total: number }
export interface ProjectYield {
  plates: number; yield_pct: number | null; plan_yield_pct: number; gap_pts: number | null
  variance_kg: number; variance_thb: number | null
}

const zeroConv = (): Conversion => ({ labour: 0, machine: 0, overhead: 0, total: 0 })
const roundConv = (c: Conversion): Conversion => ({ labour: round2(c.labour), machine: round2(c.machine), overhead: round2(c.overhead), total: round2(c.total) })
const per = <T>(items: T[], key: (t: T) => number) => {
  const m = new Map<number, T[]>()
  for (const t of items) {
    const k = key(t)
    if (!m.has(k)) m.set(k, [])
    m.get(k)!.push(t)
  }
  return m
}

// ── shared ─────────────────────────────────────────────────────────────

const nextMonth = (p: string) => {
  const [y, m] = p.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}

/** Every month from the earliest to the latest period given (YYYY-MM). */
export function monthsRange(periods: string[]): string[] {
  const valid = periods.filter(p => /^\d{4}-(0[1-9]|1[0-2])$/.test(p)).sort()
  if (!valid.length) return []
  const out: string[] = []
  for (let p = valid[0]; p <= valid[valid.length - 1]; p = nextMonth(p)) out.push(p)
  return out
}

/** Requested month when it is one of `months`, else the latest (null when there are none). */
export function pickMonth(months: string[], requested?: string): string | null {
  if (requested && months.includes(requested)) return requested
  return months.length ? months[months.length - 1] : null
}

/** Months to show: every month spanned by ACTUAL lines (non-zero) and output rows. */
export function dashboardMonths(actual: ActualGroup[], output: DashOutputLine[]): string[] {
  return monthsRange([...actual.filter(a => a.amount !== 0).map(a => a.period), ...output.map(o => o.period)])
}

/** project_id → period → conversion cost (labour / machine / overhead), unrounded. */
export function conversionByProject(actual: ActualGroup[], elements: DashElement[]): Map<number, Map<string, Conversion>> {
  const part = new Map(elements.filter(e => CONVERSION[e.category]).map(e => [e.id, CONVERSION[e.category]]))
  const out = new Map<number, Map<string, Conversion>>()
  for (const a of actual) {
    const k = part.get(a.element_id)
    if (!k) continue
    if (!out.has(a.project_id)) out.set(a.project_id, new Map())
    const byPeriod = out.get(a.project_id)!
    const c = byPeriod.get(a.period) ?? zeroConv()
    c[k] += a.amount
    c.total += a.amount
    byPeriod.set(a.period, c)
  }
  return out
}

const processRank = (p: string) => {
  const i = PROCESS_ORDER.findIndex(k => p.toLowerCase().includes(k))
  return i < 0 ? PROCESS_ORDER.length : i
}
export const sortProcesses = (ps: Iterable<string>) =>
  [...new Set(ps)].sort((a, b) => processRank(a) - processRank(b) || a.localeCompare(b))

const countWarnings = (errors: unknown) =>
  Array.isArray(errors) ? errors.filter(e => e != null && typeof e === 'object' && (e as { level?: unknown }).level === 'warn').length : 0

/** THB/kg split into labour / machine / overhead; the rounding residual goes to the largest part so parts sum to `total`. */
function splitParts(c: Conversion, kg: number, total: number) {
  const parts = { labour: round2(c.labour / kg), machine: round2(c.machine / kg), overhead: round2(c.overhead / kg) }
  const big = (['labour', 'machine', 'overhead'] as const).reduce((a, b) => (Math.abs(parts[b]) > Math.abs(parts[a]) ? b : a))
  parts[big] = round2(parts[big] + total - (parts.labour + parts.machine + parts.overhead))
  return parts
}

// ── D5 production ──────────────────────────────────────────────────────

export interface ProductionInput {
  month?: string
  projects: DashProject[]
  elements: DashElement[]
  actual: ActualGroup[]
  output: DashOutputLine[]
  plates: Map<number, PlateLine[]>
  platePrice: Map<number, number | null>
  planLossPct: number
}

export function production(input: ProductionInput) {
  const months = dashboardMonths(input.actual, input.output)
  const month = pickMonth(months, input.month)
  const idx = month ? months.indexOf(month) : -1
  const prevMonth = idx > 0 ? months[idx - 1] : null
  const conv = conversionByProject(input.actual, input.elements)
  const outBy = per(input.output, o => o.project_id)

  // Per project: basis process from all its output (heaviest-process fallback), then per period numbers.
  const perProject = input.projects.map(p => {
    const lines = outBy.get(p.id) ?? []
    const cp = conv.get(p.id) ?? new Map<string, Conversion>()
    const basis = lines.length ? basisOf(lines) : null
    const isBasis = (proc: string) => basis != null && proc.toLowerCase().includes(basis)
    const at = (period: string | null) => {
      const own = period ? lines.filter(l => l.period === period) : []
      const kg: Record<string, number> = {}
      for (const l of own) kg[l.process] = (kg[l.process] ?? 0) + l.kg
      const basisKg = own.filter(l => isBasis(l.process)).reduce((s, l) => s + l.kg, 0)
      return { kg, basisKg, conv: (period && cp.get(period)) || zeroConv() }
    }
    return { p, basis, at }
  })

  const thb = (cost: number, kg: number) => (kg > 0 && cost !== 0 ? round2(cost / kg) : null)
  const plantAt = (period: string | null) => {
    let outputKg = 0, matchedCost = 0, matchedKg = 0, unallocated = 0
    const matchedConv = zeroConv()
    const total = zeroConv()
    const kgByProcess: Record<string, number> = {}
    for (const { at } of perProject) {
      const x = at(period)
      outputKg += x.basisKg
      for (const k of ['labour', 'machine', 'overhead', 'total'] as const) total[k] += x.conv[k]
      for (const [proc, kg] of Object.entries(x.kg)) kgByProcess[proc] = (kgByProcess[proc] ?? 0) + kg
      // ponytail: plant THB/kg only over projects with both cost and basis kg (same rule as allocateByOutput's overall figure)
      if (x.basisKg > 0 && x.conv.total !== 0) {
        matchedCost += x.conv.total; matchedKg += x.basisKg
        for (const k of ['labour', 'machine', 'overhead'] as const) matchedConv[k] += x.conv[k]
      }
      else if (x.basisKg <= 0) unallocated += x.conv.total
    }
    const thbPerKg = thb(matchedCost, matchedKg)
    return { outputKg, total, kgByProcess, thbPerKg, thbPerKgParts: thbPerKg == null ? null : splitParts(matchedConv, matchedKg, thbPerKg), unallocated }
  }

  const cur = plantAt(month)
  const prev = plantAt(prevMonth)
  const projects = perProject.map(({ p, basis, at }) => {
    const x = at(month)
    const plates = input.plates.get(p.id) ?? []
    let yieldOut: ProjectYield | null = null
    if (plates.length) {
      const s = summarizePlateUsage(plates, input.planLossPct, input.platePrice.get(p.id) ?? null)
      const plan = round2(100 - s.plan_loss_pct)
      yieldOut = {
        plates: s.total.plates, yield_pct: s.total.yield_pct, plan_yield_pct: plan,
        gap_pts: s.total.yield_pct == null ? null : round2(plan - s.total.yield_pct),
        variance_kg: s.total.variance_kg, variance_thb: s.total.variance_thb,
      }
    }
    const perKg = thb(x.conv.total, x.basisKg)
    return {
      project_code: p.project_code, name: p.name, basis,
      kg_by_process: Object.fromEntries(Object.entries(x.kg).map(([k, v]) => [k, round2(v)])),
      basis_kg: round2(x.basisKg), conversion: roundConv(x.conv), thb_per_kg: perKg,
      thb_per_kg_parts: perKg == null ? null : {
        labour: round2(x.conv.labour / x.basisKg), machine: round2(x.conv.machine / x.basisKg), overhead: round2(x.conv.overhead / x.basisKg),
      },
      yield: yieldOut,
    }
  })

  return {
    month, prev_month: prevMonth, months,
    processes: sortProcesses(input.output.map(o => o.process)),
    plant: {
      output_kg: round2(cur.outputKg), output_kg_prev: prevMonth ? round2(prev.outputKg) : null,
      conversion: roundConv(cur.total), thb_per_kg: cur.thbPerKg, thb_per_kg_prev: prevMonth ? prev.thbPerKg : null,
      unallocated: round2(cur.unallocated),
    },
    projects,
    trend: months.map(period => {
      const t = plantAt(period)
      return {
        period, kg_by_process: Object.fromEntries(Object.entries(t.kgByProcess).map(([k, v]) => [k, round2(v)])),
        output_kg: round2(t.outputKg), conversion_total: round2(t.total.total), thb_per_kg: t.thbPerKg,
        thb_per_kg_parts: t.thbPerKgParts,
      }
    }),
  }
}
export type ProductionResult = ReturnType<typeof production>

// ── D8 completeness ────────────────────────────────────────────────────

export interface ImportBatch { id: number; kind: string; file_name: string; errors: unknown }

export interface CompletenessInput {
  month?: string
  projects: DashProject[]
  elements: DashElement[]
  tree: Map<number, Map<number, KindTotals>>
  /** project_id → status of its current V1 row ('FROZEN' | 'OPEN'); missing = never frozen. */
  v1Status: Map<number, string>
  actual: ActualGroup[]
  output: DashOutputLine[]
  /** project_id → its counting PURCHASE batch. */
  purchaseBatch: Map<number, ImportBatch>
  /** Every counting POSTED batch (cost, output, usage) — source of import warnings. */
  countingBatches: ImportBatch[]
  plates: Map<number, PlateLine[]>
  bomPlate: Map<number, { parts: number; net_kg: number }>
  rates: { rate_code: string; version: number; status: string }[]
}

const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 0 })

export function scorePct(cells: Cell[]): number | null {
  const counted = cells.filter(c => c.state !== 'na')
  if (!counted.length) return null
  const pts = counted.reduce((s, c) => s + (c.state === 'ok' ? 1 : c.state === 'warn' ? 0.5 : 0), 0)
  return round2((pts / counted.length) * 100)
}

export function completeness(input: CompletenessInput) {
  const months = dashboardMonths(input.actual, input.output)
  const month = pickMonth(months, input.month)
  const groupOf = new Map(input.elements.map(e => [e.id, e.group_code ?? e.code]))
  const actualBy = per(input.actual, a => a.project_id)
  const outputBy = per(input.output, o => o.project_id)

  const projects = input.projects.map(p => {
    const perEl = input.tree.get(p.id)
    const sum = summarize(perEl, input.elements, 0)
    const hasBudget = [...(perEl?.values() ?? [])].some(t => t.BUDGET !== 0)
    const acts = actualBy.get(p.id) ?? []
    const monthActual = acts.filter(a => a.period === month).reduce((s, a) => s + a.amount, 0)
    const monthOutput = (outputBy.get(p.id) ?? []).filter(o => o.period === month)
    const employee = acts.filter(a => EMPLOYEE_LABOUR.includes(groupOf.get(a.element_id) ?? '')).reduce((s, a) => s + a.amount, 0)
    const purchase = input.purchaseBatch.get(p.id)
    const warns = purchase ? countWarnings(purchase.errors) : 0
    const plates = input.plates.get(p.id) ?? []
    const bom = input.bomPlate.get(p.id)

    let usage: Cell
    if (plates.length) {
      const nested = plates.reduce((s, l) => s + l.net_kg, 0)
      usage = bom && bom.net_kg > 0
        ? { state: 'ok', text: `nesting ${round2((nested / bom.net_kg) * 100)}% ของ BOM` }
        : { state: 'ok', text: `${plates.length} แผ่น` }
    } else if (bom && bom.parts > 0) usage = { state: 'bad', text: 'ยังไม่มีข้อมูล nesting' }
    else usage = { state: 'na', text: 'ไม่ใช้' }

    const cells = {
      budget: !hasBudget ? { state: 'bad', text: 'ไม่มีงบ' }
        : input.v1Status.get(p.id) === 'FROZEN' ? { state: 'ok', text: 'ตรึง V1 แล้ว' } : { state: 'warn', text: 'ยังไม่ตรึง V1' },
      actual: monthActual !== 0 ? { state: 'ok', text: fmt(monthActual) } : { state: 'bad', text: 'ไม่มีต้นทุนจริง' },
      purchase: !purchase ? { state: 'bad', text: 'ไม่มีข้อมูลสั่งซื้อ' }
        : warns ? { state: 'warn', text: `มีคำเตือน ${warns} รายการ` } : { state: 'ok', text: 'ครบ' },
      output: monthOutput.length ? { state: 'ok', text: `${fmt(monthOutput.reduce((s, o) => s + o.kg, 0))} กก.` } : { state: 'bad', text: 'ไม่มีผลผลิต' },
      usage,
      labour_employee: employee !== 0 ? { state: 'ok', text: fmt(employee) } : { state: 'bad', text: 'ไม่มีค่าแรงพนักงาน' },
    } satisfies Record<string, Cell>
    return {
      project_code: p.project_code, name: p.name, score_pct: scorePct(Object.values(cells)), cells,
      coverage: {
        budget_elements: sum.coverage.budget_elements, budget_actual_elements: sum.coverage.budget_actual_elements,
        budget_purchase_only_elements: sum.coverage.budget_purchase_only_elements, missing: sum.coverage.missing,
      },
    }
  })

  const latestRate = new Map<string, { version: number; status: string }>()
  for (const r of input.rates) {
    const cur = latestRate.get(r.rate_code)
    if (!cur || r.version > cur.version) latestRate.set(r.rate_code, r)
  }
  const issues = input.countingBatches.flatMap(b =>
    (Array.isArray(b.errors) ? b.errors : [])
      .filter(e => e != null && typeof e === 'object' && (e as { level?: unknown }).level === 'warn')
      .map(e => ({ batch_id: b.id, kind: b.kind, file_name: b.file_name, message: String((e as { message?: unknown }).message ?? '') })))
  const actualMonths = new Set(input.actual.filter(a => a.amount !== 0).map(a => a.period))

  return {
    month, months,
    kpis: {
      rates_approved: [...latestRate.values()].filter(r => r.status === 'APPROVED').length,
      rates_total: latestRate.size,
      actual_months: months.filter(m => actualMonths.has(m)).length,
      expected_months: months.length,
      import_warnings: issues.length,
    },
    projects,
    by_month: months.map(period => ({
      period,
      actual: round2(input.actual.filter(a => a.period === period).reduce((s, a) => s + a.amount, 0)),
      output: round2(input.output.filter(o => o.period === period).reduce((s, o) => s + o.kg, 0)),
    })),
    issues: issues.slice(0, 100),
  }
}
export type CompletenessResult = ReturnType<typeof completeness>

// ── D1 portfolio ───────────────────────────────────────────────────────

type Summary = ReturnType<typeof summarize>
export interface PortfolioProject {
  project_code: string
  name: string
  summary: Summary
  /** Elements whose PURCHASE exceeds a non-zero BUDGET. */
  over_budget: { code: string; name: string; budget: number; purchase: number }[]
  work_pct: number | null
  yield: ProjectYield | null
  data_score_pct: number | null
}

/** Elements with PURCHASE > BUDGET > 0 (revenue left out). */
export function overBudgetElements(perEl: Map<number, KindTotals> | undefined, elements: DashElement[]) {
  return elements
    .filter(e => e.category !== 'REVENUE')
    .map(e => ({ e, t: perEl?.get(e.id) }))
    .filter(({ t }) => t && t.BUDGET > 0 && t.PURCHASE > t.BUDGET)
    .map(({ e, t }) => ({ code: e.code, name: e.name ?? e.code, budget: round2(t!.BUDGET), purchase: round2(t!.PURCHASE) }))
}

export function portfolio(input: { month: string | null; months: string[]; projects: PortfolioProject[]; plant: ProductionResult['plant'] }) {
  type Alert = { level: 'bad' | 'warn'; project_code: string; code: string; message: string }
  const alerts: Alert[] = []
  const rows = input.projects.map(p => {
    const s = p.summary
    const hasBudget = s.budget_cost !== 0
    const used = hasBudget ? round2((s.known_cost / s.budget_cost) * 100) : null
    const gap = used != null && p.work_pct != null ? round2(used - p.work_pct) : null
    const cost: Cell = !hasBudget ? { state: 'na', text: 'ไม่มีงบ' }
      : p.work_pct == null ? { state: 'na', text: 'ยังไม่ได้กรอกความคืบหน้า' }
        : gap! > GAP_RED_PTS ? { state: 'bad', text: `ใช้เงินเกินงานที่เสร็จ ${gap} จุด` }
          : p.over_budget.length ? { state: 'warn', text: `ยอดสั่งซื้อเกินงบ ${p.over_budget.length} หมวด` }
            : { state: 'ok', text: 'ปกติ' }
    const data: Cell = !hasBudget ? { state: 'bad', text: 'ไม่มีงบ' }
      : p.data_score_pct != null && p.data_score_pct < DATA_WARN_PCT ? { state: 'warn', text: `ข้อมูลครบ ${p.data_score_pct}%` }
        : { state: 'ok', text: `ข้อมูลครบ ${p.data_score_pct ?? '–'}%` }

    const add = (level: Alert['level'], code: string, message: string) => alerts.push({ level, project_code: p.project_code, code, message })
    if (gap != null && gap > GAP_RED_PTS) add('bad', 'GAP', `ใช้เงิน ${used}% แต่งานเสร็จ ${p.work_pct}% (ต่าง ${gap} จุด)`)
    if (!hasBudget) add('bad', 'NO_BUDGET', 'ไม่มีงบ (BUDGET) ที่ post แล้ว')
    if (p.yield?.gap_pts != null && p.yield.gap_pts > YIELD_RED_PTS) {
      const thb = p.yield.variance_thb == null ? 'ไม่มีงบ' : `${fmt(p.yield.variance_thb)} บาท`
      add('bad', 'YIELD_BELOW_PLAN', `yield ${p.yield.yield_pct}% ต่ำกว่าแผน ${p.yield.plan_yield_pct}% — ใช้เหล็กเกิน ${fmt(p.yield.variance_kg)} กก. (${thb})`)
    }
    for (const o of p.over_budget) add('warn', 'PURCHASE_OVER_BUDGET', `${o.name !== o.code ? `${o.code} ${o.name}` : o.code} สั่งซื้อ ${fmt(o.purchase)} เกินงบ ${fmt(o.budget)}`)
    if (hasBudget && !s.coverage.complete) {
      add('warn', 'ACTUAL_INCOMPLETE', `ต้นทุนจริงมี ${s.coverage.budget_actual_elements} จาก ${s.coverage.budget_elements} หมวด`)
    }
    if (hasBudget && p.data_score_pct != null && p.data_score_pct < DATA_WARN_PCT) add('warn', 'DATA_LOW', `ข้อมูลครบ ${p.data_score_pct}%`)

    return {
      project_code: p.project_code, name: p.name,
      contract_value: s.contract_value, budget_cost: hasBudget ? s.budget_cost : null,
      budget_margin: s.budget_margin, budget_margin_pct: s.budget_margin_pct, known_cost: s.known_cost,
      used_pct: used, work_pct: p.work_pct, gap_pts: gap, yield_pct: p.yield?.yield_pct ?? null,
      data_score_pct: p.data_score_pct, coverage_complete: s.coverage.complete,
      lights: { cost, schedule: { state: 'na' as const, text: 'รอแผน baseline' }, data },
    }
  })

  // KPI aggregates over budgeted projects, from unrounded-equivalent sums of the per-project figures.
  const budgeted = input.projects.filter(p => p.summary.budget_cost !== 0)
  const withMargin = budgeted.filter(p => p.summary.budget_margin != null)
  const contract = withMargin.reduce((s, p) => s + p.summary.contract_value, 0)
  const margin = withMargin.reduce((s, p) => s + (p.summary.contract_value - p.summary.budget_cost), 0)
  const known = budgeted.reduce((s, p) => s + p.summary.known_cost, 0)
  const budget = budgeted.reduce((s, p) => s + p.summary.budget_cost, 0)
  const worked = budgeted.filter(p => p.work_pct != null && p.summary.weight_kg > 0)
  const workKg = worked.reduce((s, p) => s + p.summary.weight_kg, 0)
  const usedPct = budget ? round2((known / budget) * 100) : null
  const workPct = workKg > 0 ? round2(worked.reduce((s, p) => s + p.work_pct! * p.summary.weight_kg, 0) / workKg) : null
  const scores = input.projects.map(p => p.data_score_pct).filter((x): x is number => x != null)

  return {
    month: input.month, months: input.months,
    kpis: {
      projects_with_budget: budgeted.length,
      contract_value: withMargin.length ? round2(contract) : null,
      budget_margin: withMargin.length ? round2(margin) : null,
      budget_margin_pct: contract ? round2((margin / contract) * 100) : null,
      forecast_margin: null,
      used_pct: usedPct, work_pct: workPct,
      gap_pts: usedPct != null && workPct != null ? round2(usedPct - workPct) : null,
      schedule: null,
      output_kg: input.plant.output_kg, thb_per_kg: input.plant.thb_per_kg,
      yields: input.projects.filter(p => p.yield?.yield_pct != null).map(p => ({ project_code: p.project_code, yield_pct: p.yield!.yield_pct })),
      data_score_pct: scores.length ? round2(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    },
    projects: rows,
    alerts: alerts.sort((a, b) => (a.level === b.level ? 0 : a.level === 'bad' ? -1 : 1) || a.code.localeCompare(b.code) || a.project_code.localeCompare(b.project_code)),
  }
}

// ── D4 purchases ───────────────────────────────────────────────────────

export const PURCHASE_DATE_KEYS = ['supplier', 'mor_date', 'pr_date', 'po_date', 'plan_delivery', 'actual_delivery'] as const
export type PurchaseStatus = 'late' | 'overdue' | 'waiting' | 'ok' | 'unknown'
const MAX_ITEMS = 500

const day = (s: unknown): number | null => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null
  const t = Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10))
  return Number.isNaN(t) ? null : t / 86_400_000
}
const dateStr = (s: unknown) => (day(s) == null ? null : (s as string))
const meanDays = (pairs: [number | null, number | null][]) => {
  const d = pairs.filter(([a, b]) => a != null && b != null).map(([a, b]) => b! - a!)
  return d.length ? Math.round(d.reduce((x, y) => x + y, 0) / d.length) : null
}

/** D4 follow-up list from the rows JSON of the counting PURCHASE batch. `today` = 'YYYY-MM-DD' (Asia/Bangkok). */
export function purchases(rows: unknown[], today: string) {
  const objs = rows.filter((r): r is Record<string, unknown> => r != null && typeof r === 'object')
  const hasDates = objs.some(r => PURCHASE_DATE_KEYS.some(k => k in r))
  const now = day(today)
  const items = objs.map(r => {
    const plan = day(r.plan_delivery), actual = day(r.actual_delivery)
    let status: PurchaseStatus = 'unknown'
    let daysLate: number | null = null
    if (plan != null && actual != null) { daysLate = actual - plan; status = daysLate > LATE_DAYS ? 'late' : 'ok' }
    else if (plan != null && now != null) {
      if (now - plan > LATE_DAYS) { daysLate = now - plan; status = 'overdue' } else status = 'waiting'
    }
    return {
      row: Number(r.row) || 0, element_code: typeof r.element_code === 'string' ? r.element_code : null,
      // Rows staged before the account-code change carry an old element code; their gl_account holds the account.
      account: normaliseAccount(r.gl_account) ?? (typeof r.element_code === 'string' ? r.element_code : null),
      description: typeof r.description === 'string' ? r.description : null,
      supplier: typeof r.supplier === 'string' && r.supplier.trim() ? r.supplier.trim() : null,
      amount: round2(Number(r.amount) || 0),
      mor_date: dateStr(r.mor_date), pr_date: dateStr(r.pr_date), po_date: dateStr(r.po_date),
      plan_delivery: dateStr(r.plan_delivery), actual_delivery: dateStr(r.actual_delivery),
      days_late: daysLate, status,
    }
  })
  const rank: Record<PurchaseStatus, number> = { late: 0, overdue: 0, waiting: 1, ok: 2, unknown: 3 }
  items.sort((a, b) => rank[a.status] - rank[b.status]
    || (rank[a.status] === 0 ? b.days_late! - a.days_late! : 0)
    || (a.status === 'waiting' ? day(a.plan_delivery)! - day(b.plan_delivery)! : 0)
    || a.row - b.row)

  const behind = items.filter(i => i.status === 'late' || i.status === 'overdue')
  const ok = items.filter(i => i.status === 'ok').length
  const late = items.filter(i => i.status === 'late').length
  const kpis = hasDates ? {
    items: items.length,
    late_items: behind.length,
    late_amount: round2(behind.reduce((s, i) => s + i.amount, 0)),
    on_time_pct: ok + late ? round2((ok / (ok + late)) * 100) : null,
    pr_stuck: items.filter(i => i.pr_date && !i.po_date && now != null && now - day(i.pr_date)! > PR_STUCK_DAYS).length,
    lead_days: {
      mor_pr: meanDays(items.map(i => [day(i.mor_date), day(i.pr_date)])),
      pr_po: meanDays(items.map(i => [day(i.pr_date), day(i.po_date)])),
      po_delivery: meanDays(items.map(i => [day(i.po_date), day(i.actual_delivery)])),
    },
  } : {
    items: items.length, late_items: null, late_amount: null, on_time_pct: null, pr_stuck: null,
    lead_days: { mor_pr: null, pr_po: null, po_delivery: null },
  }
  return { has_dates: hasDates, kpis, items: items.slice(0, MAX_ITEMS) }
}
