import { apiClient } from './client'

// Cost dashboards (D1, D4, D5, D8) — payload shapes follow costing/plan/dashboards-plan.md §4.
export type DashState = 'ok' | 'warn' | 'bad' | 'na'
export interface DashCell { state: DashState; text: string }

// ── D8 completeness ──
export interface CompletenessCells { budget: DashCell; actual: DashCell; purchase: DashCell; output: DashCell; usage: DashCell; labour_employee: DashCell }
export interface Completeness {
  month: string | null
  months: string[]
  kpis: { rates_approved: number; rates_total: number; actual_months: number; expected_months: number; import_warnings: number }
  projects: {
    project_code: string; name: string; score_pct: number | null
    cells: CompletenessCells
    coverage: { budget_elements: number; budget_actual_elements: number; budget_purchase_only_elements: number; missing: string[] }
  }[]
  by_month: { period: string; actual: number; output: number }[] // THB / kg in the month; 0 = nothing imported
  issues: { batch_id: number; kind: string; file_name: string; message: string }[]
}

// ── D5 production ──
export interface Conversion { labour: number; machine: number; overhead: number; total: number }
export interface ProductionYield { plates: number; yield_pct: number | null; plan_yield_pct: number | null; gap_pts: number | null; variance_kg: number | null; variance_thb: number | null }
export interface Production {
  month: string | null
  prev_month: string | null
  months: string[]
  processes: string[]
  plant: { output_kg: number; output_kg_prev: number | null; conversion: Conversion; thb_per_kg: number | null; thb_per_kg_prev: number | null; unallocated: number }
  projects: {
    project_code: string; name: string; basis: string | null
    kg_by_process: Record<string, number>; basis_kg: number
    conversion: Conversion; thb_per_kg: number | null
    thb_per_kg_parts: { labour: number; machine: number; overhead: number } | null
    yield: ProductionYield | null
  }[]
  trend: { period: string; kg_by_process: Record<string, number>; output_kg: number; conversion_total: number; thb_per_kg: number | null; thb_per_kg_parts: { labour: number; machine: number; overhead: number } | null }[]
}

// ── D1 portfolio ──
export interface Light { state: DashState; text: string }
export interface Portfolio {
  month: string | null
  months: string[]
  kpis: {
    projects_with_budget: number; contract_value: number | null; budget_margin: number | null; budget_margin_pct: number | null
    forecast_margin: null; used_pct: number | null; work_pct: number | null; gap_pts: number | null; schedule: null
    output_kg: number; thb_per_kg: number | null
    yields: { project_code: string; yield_pct: number | null }[]
    data_score_pct: number | null
  }
  projects: {
    project_code: string; name: string; contract_value: number; budget_cost: number | null
    budget_margin: number | null; budget_margin_pct: number | null; known_cost: number
    used_pct: number | null; work_pct: number | null; gap_pts: number | null; yield_pct: number | null
    data_score_pct: number | null; coverage_complete: boolean
    lights: { cost: Light; schedule: Light; data: Light }
  }[]
  alerts: { level: 'bad' | 'warn'; project_code: string; code: string; message: string }[]
}

// ── D4 purchases ──
export type PurchaseStatus = 'late' | 'overdue' | 'waiting' | 'ok' | 'unknown'
export interface PurchaseItem {
  row: number; element_code: string | null; description: string | null; supplier: string | null; amount: number
  mor_date: string | null; pr_date: string | null; po_date: string | null; plan_delivery: string | null; actual_delivery: string | null
  days_late: number | null; status: PurchaseStatus
}
export interface Purchases {
  project: { id: number; project_code: string; name: string }
  batch: { id: number; file_name: string; posted_at: string | null } | null
  has_dates: boolean
  kpis: {
    items: number; late_items: number | null; late_amount: number | null; on_time_pct: number | null; pr_stuck: number | null
    lead_days: { mor_pr: number | null; pr_po: number | null; po_delivery: number | null } | null
  }
  items: PurchaseItem[]
}

const monthParams = (month?: string) => ({ params: month ? { month } : {} })
export const getCompleteness = (month?: string) => apiClient.get<Completeness>('/costs/dashboards/completeness', monthParams(month)).then(r => r.data)
export const getProduction = (month?: string) => apiClient.get<Production>('/costs/dashboards/production', monthParams(month)).then(r => r.data)
export const getPortfolio = (month?: string) => apiClient.get<Portfolio>('/costs/dashboards/portfolio', monthParams(month)).then(r => r.data)
export const getPurchases = (code: string) => apiClient.get<Purchases>(`/costs/projects/${encodeURIComponent(code)}/purchases`).then(r => r.data)
