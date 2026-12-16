// Pure project cost summary (KPIs + actual coverage + labour groups) — kept apart from Prisma.
//   actual_cost   = Σ ACTUAL (accounting) only.
//   purchase_cost = Σ PURCHASE (PO value from Supply Chain).
//   known_cost    = Σ per element (ACTUAL if non-zero, else PURCHASE) — revenue left out.
//   actual_margin = contract − actual_cost, only once actual is complete.
import { emptyTotals, KindTotals, round2, RollupKind, ROLLUP_KINDS } from './cost-rollup'
import { REVENUE } from './cost-versions'

export interface SummaryElement { id: number; code: string; category: string; group_code?: string | null }
/** Σ ACTUAL of counting ACTUAL batches per element and period (revenue left out). */
export interface PeriodGroup { element_id: number; period: string; amount: number }

// Matched on the element's cost group (old codes = groups since the account-code change), not on its code.
// ponytail: group→labour map in code, upgrade = column on cost_group
export const LABOUR_GROUPS = [
  { group: 'EMPLOYEE', codes: ['LAB-DIR', 'LAB-OT'] },
  { group: 'OUTSOURCE', codes: ['LAB-OUT'] },
  { group: 'SUBCONTRACT', codes: ['SUB-FAB', 'SUB-PNT', 'ERC-LAB'] },
] as const
export type LabourGroup = (typeof LABOUR_GROUPS)[number]['group']

/** Sorted periods whose Σ ACTUAL is non-zero, optionally for one element. */
export function actualPeriods(groups: PeriodGroup[], elementId?: number): string[] {
  const set = new Set(groups.filter(g => g.amount !== 0 && (elementId === undefined || g.element_id === elementId)).map(g => g.period))
  return [...set].sort()
}

export function summarize(
  perEl: Map<number, KindTotals> | undefined, elements: SummaryElement[], kg: number, periods: PeriodGroup[] = [],
) {
  const cost = emptyTotals()
  const revenue = emptyTotals()
  let known = 0
  let budgetElements = 0
  let actualElements = 0
  let purchaseOnly = 0
  let budgetWithActual = 0
  let budgetNoActual = 0
  let budgetActual = 0
  let budgetPurchaseOnly = 0
  const missing: string[] = []
  for (const e of elements) {
    const t = perEl?.get(e.id)
    if (!t) continue
    if (e.category === REVENUE) {
      for (const k of Object.keys(t) as RollupKind[]) revenue[k] += t[k]
      continue
    }
    for (const k of Object.keys(t) as RollupKind[]) cost[k] += t[k]
    known += t.ACTUAL !== 0 ? t.ACTUAL : t.PURCHASE
    if (t.ACTUAL !== 0) actualElements++
    else if (t.PURCHASE !== 0) purchaseOnly++
    if (t.BUDGET !== 0) {
      budgetElements++
      if (t.ACTUAL !== 0) {
        budgetActual++
        budgetWithActual += t.BUDGET
      } else {
        budgetNoActual++
        if (t.PURCHASE !== 0) budgetPurchaseOnly++
        else missing.push(e.code)
      }
    }
  }
  // ponytail: completeness = every budgeted element has some actual (even a token amount), upgrade = accountant close-cost flag per project
  const complete = budgetElements > 0 && budgetNoActual === 0
  const contract = revenue.BUDGET || revenue.ESTIMATE || revenue.ACTUAL || 0
  const budgetMargin = contract && cost.BUDGET ? contract - cost.BUDGET : null
  return {
    estimate_cost: round2(cost.ESTIMATE),
    budget_cost: round2(cost.BUDGET),
    actual_cost: round2(cost.ACTUAL),
    purchase_cost: round2(cost.PURCHASE),
    known_cost: round2(known),
    variance: round2(cost.ACTUAL - cost.BUDGET), // + = over budget
    budget_used_pct: cost.BUDGET ? round2((cost.ACTUAL / cost.BUDGET) * 100) : null,
    contract_value: round2(contract),
    budget_margin: budgetMargin === null ? null : round2(budgetMargin),
    budget_margin_pct: budgetMargin === null ? null : round2((budgetMargin / contract) * 100),
    actual_margin: complete && contract ? round2(contract - cost.ACTUAL) : null,
    coverage: {
      budget_elements: budgetElements,
      actual_elements: actualElements,
      purchase_only_elements: purchaseOnly,
      // budgeted subset: budget_actual + budget_purchase_only + missing.length == budget_elements
      budget_actual_elements: budgetActual,
      budget_purchase_only_elements: budgetPurchaseOnly,
      missing,
      actual_periods: actualPeriods(periods),
      actual_budget_pct: cost.BUDGET ? round2((budgetWithActual / cost.BUDGET) * 100) : null,
      complete,
    },
    weight_kg: round2(kg),
    actual_thb_per_kg: kg > 0 ? round2(cost.ACTUAL / kg) : null,
    budget_thb_per_kg: kg > 0 && cost.BUDGET ? round2(cost.BUDGET / kg) : null,
  }
}

/** Budget / actual per labour group, always the 3 groups in fixed order. */
export function labourGroups(perEl: Map<number, KindTotals> | undefined, elements: SummaryElement[]) {
  return LABOUR_GROUPS.map(({ group, codes }) => {
    let budget = 0
    let actual = 0
    for (const e of elements) {
      if (!(codes as readonly string[]).includes(e.group_code ?? e.code)) continue
      const t = perEl?.get(e.id)
      if (!t) continue
      budget += t.BUDGET
      actual += t.ACTUAL
    }
    return { group, budget: round2(budget), actual: round2(actual) }
  })
}

// ── Groups and sub-codes (account elements, 2026-12-20) ────────────────────

/** Σ per (batch, element, sub_code) for one project. */
export interface SubLineGroup { batch_id: number; element_id: number; sub_code: string | null; amount: number }
export interface GroupRef { code: string; name: string; rollup: string; seq: number }
export interface SubRef { element_id: number; code: string; name: string; group_code: string | null }
export interface GroupElement { id: number; group_code?: string | null }

const totalsOut = (t: KindTotals) => ({ estimate: round2(t.ESTIMATE), budget: round2(t.BUDGET), actual: round2(t.ACTUAL), purchase: round2(t.PURCHASE) })

/**
 * Per element: totals per sub-code ([] when every line has no sub-code; a 'ไม่ระบุ' row when some do and some don't).
 * By group: line group = the sub-code's group when it has one, else the element's group. Only counting batches.
 */
export function groupTotals(input: {
  lines: SubLineGroup[]; kindOf: Map<number, string>; counting: Set<number> | undefined
  elements: GroupElement[]; groups: GroupRef[]; subs: SubRef[]
}) {
  const groupOfEl = new Map(input.elements.map(e => [e.id, e.group_code ?? null]))
  const subRef = new Map(input.subs.map(s => [`${s.element_id}|${s.code}`, s]))
  const perSub = new Map<number, Map<string | null, KindTotals>>()
  const perGroup = new Map<string | null, KindTotals>()
  for (const l of input.lines) {
    const kind = input.kindOf.get(l.batch_id)
    if (!kind || !(ROLLUP_KINDS as readonly string[]).includes(kind) || !input.counting?.has(l.batch_id)) continue
    const k = kind as RollupKind
    const sub = l.sub_code ?? null
    if (!perSub.has(l.element_id)) perSub.set(l.element_id, new Map())
    const m = perSub.get(l.element_id)!
    if (!m.has(sub)) m.set(sub, emptyTotals())
    m.get(sub)![k] += l.amount
    const g = (sub != null ? subRef.get(`${l.element_id}|${sub}`)?.group_code : null) ?? groupOfEl.get(l.element_id) ?? null
    if (!perGroup.has(g)) perGroup.set(g, emptyTotals())
    perGroup.get(g)![k] += l.amount
  }
  const subsOf = (elementId: number) => {
    const m = perSub.get(elementId)
    if (!m || [...m.keys()].every(k => k == null)) return []
    const own = input.subs.filter(s => s.element_id === elementId)
    const order = (c: string | null) => (c == null ? own.length : own.findIndex(s => s.code === c))
    return [...m].sort(([a], [b]) => order(a) - order(b)).map(([code, t]) => {
      const ref = code == null ? undefined : subRef.get(`${elementId}|${code}`)
      return {
        sub_code: code, name: ref?.name ?? (code == null ? 'ไม่ระบุ' : code),
        group_code: ref?.group_code ?? groupOfEl.get(elementId) ?? null, ...totalsOut(t),
      }
    })
  }
  const groupRef = new Map(input.groups.map(g => [g.code, g]))
  const byGroup = [...perGroup]
    .sort(([a], [b]) => (groupRef.get(a ?? '')?.seq ?? 1e9) - (groupRef.get(b ?? '')?.seq ?? 1e9) || (a ?? '').localeCompare(b ?? ''))
    .map(([code, t]) => {
      const ref = code == null ? undefined : groupRef.get(code)
      return { rollup: ref?.rollup ?? null, group_code: code, name: ref?.name ?? (code ?? 'ไม่ระบุกลุ่ม'), ...totalsOut(t) }
    })
  return { subsOf, byGroup }
}
