// Pure project cost summary (KPIs + actual coverage + labour groups) — kept apart from Prisma.
//   actual_cost   = Σ ACTUAL (accounting) only.
//   purchase_cost = Σ PURCHASE (PO value from Supply Chain).
//   known_cost    = Σ per element (ACTUAL if non-zero, else PURCHASE) — revenue left out.
//   actual_margin = contract − actual_cost, only once actual is complete.
import { emptyTotals, KindTotals, round2, RollupKind } from './cost-rollup'
import { REVENUE } from './cost-versions'

export interface SummaryElement { id: number; code: string; category: string }
/** Σ ACTUAL of counting ACTUAL batches per element and period (revenue left out). */
export interface PeriodGroup { element_id: number; period: string; amount: number }

// ponytail: code→group map in code, upgrade = column on cost_element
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
      if (!(codes as readonly string[]).includes(e.code)) continue
      const t = perEl?.get(e.id)
      if (!t) continue
      budget += t.BUDGET
      actual += t.ACTUAL
    }
    return { group, budget: round2(budget), actual: round2(actual) }
  })
}
