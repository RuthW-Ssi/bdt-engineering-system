import type { ProjectCostDetail } from '../../api/costs'

/** Material elements (plus any element that has PO value) with budget vs PO. Pure so tests can reuse it. */
export function materialRows(detail: ProjectCostDetail) {
  return detail.by_element
    .filter(e => e.category !== 'REVENUE' && (e.category === 'MATERIAL' || e.purchase !== 0))
    .map(e => ({
      code: e.code, name: e.name, budget: e.budget, purchase: e.purchase,
      pct: e.budget > 0 ? (e.purchase / e.budget) * 100 : null,
      over: e.budget > 0 && e.purchase > e.budget,
    }))
}
