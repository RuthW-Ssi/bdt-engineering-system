// D9 Bangpakong plant (cost center 811) — pure, Prisma-free (plan: costing/plan/account-elements-plan.md goal 5).
// Source: the counting CCENTER batch of the cost center and year (Oracle budget / PR / PO / GL per account).
//   used             = PR + PO + GL (PR = request not yet a PO, so nothing is counted twice)
//   budget_avg       = budget of the year ÷ 12 (Oracle lumps the budget into one month)
//   output kg        = Production Report basis kg (Fit up & Weld, else heaviest process) over every project — same as D5
//   absorbed         = output kg × approved plant standard rate (THB/kg) of the month; null without a rate
//   variance         = absorbed − used (+ = over-absorbed)
//   charged          = counting ACTUAL of LABOR / MACHINE / OVERHEAD elements (D5 conversion cost)
// No allocation is posted anywhere: this only shows the numbers side by side.
import { round2 } from './cost-rollup'
import { ActualGroup, conversionByProject, DashElement, DashOutputLine, DashProject, monthsRange, pickMonth, sortProcesses } from './cost-dashboards'
import { basisOf } from './output-allocation'

/** One (batch, year) of a POSTED CCENTER batch that has lines for the cost center. */
export interface CostCenterCandidate { batch_id: number; posted_at: Date | null; cost_center: string; year: string }

/** Per (cost center, year) the latest POSTED CCENTER batch wins (posted_at, then id). */
export function countingCostCenterBatch(cands: CostCenterCandidate[], costCenter: string, year: string): number | null {
  let best: CostCenterCandidate | null = null
  const t = (c: CostCenterCandidate) => c.posted_at?.getTime() ?? 0
  for (const c of cands) {
    if (c.cost_center !== costCenter || c.year !== year) continue
    if (!best || t(c) > t(best) || (t(c) === t(best) && c.batch_id > best.batch_id)) best = c
  }
  return best?.batch_id ?? null
}

export interface PlantLine {
  period: string; source: string; account_code: string; element_id: number | null
  activity_code: string | null; project_id: number | null; amount: number
}
/** Approved plant absorption rate version; dates 'YYYY-MM-DD'. */
export interface PlantRate { value: number; effective_from: string; effective_to: string | null }
export interface PlantElement extends DashElement { name: string }

export interface PlantInput {
  costCenter: string
  year: string | null
  month?: string
  batch: { id: number; file_name: string; posted_at: Date | null } | null
  asOf: string | null
  lines: PlantLine[]
  elements: PlantElement[]
  accountNames: Map<string, string>
  projects: DashProject[]
  output: DashOutputLine[]
  actual: ActualGroup[]
  rates: PlantRate[]
}

const lastDay = (p: string) => {
  const [y, m] = p.split('-').map(Number)
  return `${p}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`
}

/** Rate in force during the month: latest effective_from on or before month end, not ended before month start. */
export function rateAt(rates: PlantRate[], period: string): number | null {
  const start = `${period}-01`, end = lastDay(period)
  const hit = rates
    .filter(r => r.effective_from <= end && (r.effective_to == null || r.effective_to >= start))
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0]
  return hit ? hit.value : null
}

const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0)
const pct = (a: number, b: number) => (b ? round2((a / b) * 100) : null)

export function plant(input: PlantInput) {
  const year = input.year
  const notes: string[] = []
  const inYear = (p: string) => year != null && p.startsWith(`${year}-`)
  const lines = input.lines.filter(l => inYear(l.period))
  const spend = lines.filter(l => l.source !== 'BUDGET')
  const output = input.output.filter(o => inYear(o.period))
  const conv = conversionByProject(input.actual.filter(a => inYear(a.period)), input.elements)

  const dataPeriods = [
    ...spend.filter(l => l.amount !== 0).map(l => l.period), ...output.map(o => o.period),
    ...[...conv.values()].flatMap(m => [...m].filter(([, c]) => c.total !== 0).map(([p]) => p)),
  ]
  const months = year == null ? [] : monthsRange([`${year}-01`, ...dataPeriods])
  const month = pickMonth(months, input.month)
  const ytd = (p: string) => month != null && inYear(p) && p <= month

  // Basis kg per project and month (basis from all of the project's output, like D5).
  const outBy = new Map<number, DashOutputLine[]>()
  for (const o of input.output) {
    if (!outBy.has(o.project_id)) outBy.set(o.project_id, [])
    outBy.get(o.project_id)!.push(o)
  }
  const basisOfProject = new Map([...outBy].map(([pid, ls]) => [pid, basisOf(ls)]))
  const basisKg = (pid: number, period: string) => {
    const key = basisOfProject.get(pid)
    return key == null ? 0 : sum((outBy.get(pid) ?? []).filter(l => l.period === period && l.process.toLowerCase().includes(key)), l => l.kg)
  }
  const plantKg = (period: string) => sum([...outBy.keys()], pid => basisKg(pid, period))
  const chargedAt = (period: string, pid?: number) =>
    sum([...conv].filter(([p]) => pid == null || p === pid), ([, m]) => m.get(period)?.total ?? 0)
  const src = (ls: PlantLine[], s: string) => sum(ls.filter(l => l.source === s), l => l.amount)

  const budgetYear = src(lines, 'BUDGET')
  const hasRates = input.rates.length > 0
  const byMonth = months.map(period => {
    const own = spend.filter(l => l.period === period)
    const pr = src(own, 'PR'), po = src(own, 'PO'), gl = src(own, 'GL')
    const used = pr + po + gl
    const kg = plantKg(period)
    const rate = rateAt(input.rates, period)
    const absorbed = rate == null ? null : kg * rate
    return {
      period, pr: round2(pr), po: round2(po), gl: round2(gl), used: round2(used), budget_avg: round2(budgetYear / 12),
      output_kg: round2(kg), absorbed: absorbed == null ? null : round2(absorbed), charged_to_projects: round2(chargedAt(period)),
      variance: absorbed == null ? null : round2(absorbed - used),
      _raw: { used, kg, absorbed, rate },
    }
  })
  const ytdMonths = byMonth.filter(m => ytd(m.period))
  const spendYtd = spend.filter(l => ytd(l.period))
  const usedYtd = sum(ytdMonths, m => m._raw.used)
  const kgYtd = sum(ytdMonths, m => m._raw.kg)
  const stdRate = month ? rateAt(input.rates, month) : null
  const missingRate = ytdMonths.filter(m => m._raw.kg > 0 && m._raw.rate == null)
  // Absorbed YTD only when every month with output has a rate — a partial sum would read as an under-absorption.
  const absorbedYtd = hasRates && !missingRate.length ? sum(ytdMonths, m => m._raw.absorbed ?? 0) : null
  if (!hasRates) notes.push('ยังไม่มีอัตรามาตรฐานโรงงานที่อนุมัติ')
  else if (missingRate.length) notes.push(`ไม่คำนวณ absorbed / variance สะสม — เดือนที่มีผลผลิตแต่ยังไม่มีอัตรามาตรฐาน: ${missingRate.map(m => m.period).join(', ')}`)

  // By account: budget = whole year, spend = YTD.
  const elById = new Map(input.elements.map(e => [e.id, e]))
  const elByCode = new Map(input.elements.map(e => [e.code, e]))
  const accounts = [...new Set(lines.map(l => l.account_code))].sort()
  const byAccount = accounts.map(acct => {
    const own = lines.filter(l => l.account_code === acct)
    const el = own.map(l => (l.element_id != null ? elById.get(l.element_id) : undefined)).find(Boolean) ?? elByCode.get(acct)
    const y = own.filter(l => ytd(l.period))
    const budget = src(own, 'BUDGET'), pr = src(y, 'PR'), po = src(y, 'PO'), gl = src(y, 'GL')
    const used = pr + po + gl
    return {
      account_code: acct, name: el?.name ?? input.accountNames.get(acct) ?? null, group_code: el?.group_code ?? null,
      budget: round2(budget), pr: round2(pr), po: round2(po), gl: round2(gl), used: round2(used),
      used_pct: pct(used, budget), remaining: round2(budget - used),
    }
  })
  const unlinked = [...new Set(lines.filter(l => l.element_id == null).map(l => l.account_code))]
  if (unlinked.length) notes.push(`บัญชีที่ยังไม่มีใน cost element ${unlinked.length} บัญชี — แสดงตามเลขบัญชี`)

  // Direct trace by Oracle activity code (a project code, or a plant job such as 003M4).
  const codeOf = new Map(input.projects.map(p => [p.id, p.project_code]))
  const activities = [...new Set(lines.map(l => l.activity_code ?? ''))]
  const byActivity = activities.map(act => {
    const own = lines.filter(l => (l.activity_code ?? '') === act)
    const pid = own.find(l => l.project_id != null)?.project_id
    return {
      activity_code: act || null, project_code: pid != null ? codeOf.get(pid) ?? null : null,
      budget: round2(src(own, 'BUDGET')), used: round2(sum(own.filter(l => l.source !== 'BUDGET' && ytd(l.period)), l => l.amount)),
    }
  }).sort((a, b) => b.used - a.used || b.budget - a.budget || (a.activity_code ?? '').localeCompare(b.activity_code ?? ''))

  // Process share of output kg (YTD, every process). THB/kg per process needs the allocation engine (deferred).
  const outYtd = output.filter(o => ytd(o.period))
  const kgAll = sum(outYtd, o => o.kg)
  const byProcess = sortProcesses(outYtd.map(o => o.process)).map(process => {
    const kg = sum(outYtd.filter(o => o.process === process), o => o.kg)
    return { process, kg: round2(kg), share_pct: pct(kg, kgAll), thb_per_kg: null }
  })

  // Project share: basis kg YTD, direct Oracle spend on the project's activity code, absorbed, charged.
  const pids = new Set<number>([...outBy.keys()].filter(pid => ytdMonths.some(m => basisKg(pid, m.period) > 0)))
  for (const l of spend) if (l.project_id != null && ytd(l.period)) pids.add(l.project_id)
  for (const [pid, m] of conv) if ([...m].some(([p, c]) => ytd(p) && c.total !== 0)) pids.add(pid)
  const byProject = input.projects.filter(p => pids.has(p.id)).map(p => {
    const kg = sum(ytdMonths, m => basisKg(p.id, m.period))
    const absorbed = sum(ytdMonths, m => (m._raw.rate == null ? 0 : basisKg(p.id, m.period) * m._raw.rate))
    return {
      project_code: p.project_code, name: p.name, basis: basisOfProject.get(p.id) ?? null, basis_kg: round2(kg),
      share_pct: pct(kg, kgYtd),
      direct_used: round2(sum(spend.filter(l => l.project_id === p.id && ytd(l.period)), l => l.amount)),
      absorbed: absorbedYtd == null ? null : round2(absorbed),
      charged: round2(sum(ytdMonths, m => chargedAt(m.period, p.id))),
    }
  }).sort((a, b) => b.basis_kg - a.basis_kg || a.project_code.localeCompare(b.project_code))

  if (!input.batch) notes.unshift(`ยังไม่มีข้อมูล Cost Center ${input.costCenter} ที่ post แล้ว${year ? ` ของปี ${year}` : ''}`)
  notes.push('ค่าเสื่อมราคา (631xx) ไม่มี PR/PO — จะเห็นเฉพาะเมื่อมีรายการ GL')

  return {
    cost_center: input.costCenter, year, month, months, as_of: input.asOf,
    batch: input.batch,
    kpis: {
      budget_year: round2(budgetYear),
      used_ytd: round2(usedYtd), used_pct: pct(usedYtd, budgetYear),
      pr_ytd: round2(src(spendYtd, 'PR')), po_ytd: round2(src(spendYtd, 'PO')), gl_ytd: round2(src(spendYtd, 'GL')),
      remaining: round2(budgetYear - usedYtd),
      output_kg_ytd: round2(kgYtd), thb_per_kg_ytd: kgYtd > 0 ? round2(usedYtd / kgYtd) : null,
      std_rate: stdRate,
      absorbed_ytd: absorbedYtd == null ? null : round2(absorbedYtd),
      absorption_var_ytd: absorbedYtd == null ? null : round2(absorbedYtd - usedYtd),
    },
    by_month: byMonth.map(({ _raw, ...m }) => m),
    by_account: byAccount,
    by_activity: byActivity,
    by_process: byProcess,
    by_project: byProject,
    notes,
  }
}
export type PlantResult = ReturnType<typeof plant>
