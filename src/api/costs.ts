import { apiClient } from './client'

// Project costing level 1 (UAP2026 PJ 1.1.12) — see backend/src/modules/costs.
export type CostKind = 'ESTIMATE' | 'BUDGET' | 'ACTUAL'
export type BatchKind = CostKind | 'PURCHASE' | 'OUTPUT' | 'USAGE'
export type BatchStatus = 'STAGED' | 'POSTED' | 'REVERTED'

export interface CostElement { id: number; code: string; name: string; category: string; is_erection: boolean }

export interface CostBatch {
  id: number
  kind: BatchKind
  file_name: string
  status: BatchStatus
  row_count: number
  error_count: number
  total_amount: number
  create_date: string
  posted_at: string | null
  reverted_at: string | null
}
export interface CostRowError { row: number; message: string; level?: 'warn' }
export interface StagedBatch extends CostBatch {
  errors: CostRowError[]
  warnings?: string[] // PURCHASE only: non-blocking notes from the parser
  duplicate_of: { id: number; status: BatchStatus } | null
}

/** How much of the project's cost is in from accounting (ACTUAL) vs Supply Chain PO value (PURCHASE). */
export interface CostCoverage {
  budget_elements: number
  actual_elements: number
  purchase_only_elements: number
  budget_actual_elements: number // budgeted elements with actual
  budget_purchase_only_elements: number // budgeted elements with PO value but no actual
  missing: string[] // element codes with budget but neither actual nor purchase
  actual_periods: string[] // YYYY-MM with actual lines
  actual_budget_pct: number | null
  complete: boolean // every budgeted element has actual
}
export interface CostSummary {
  estimate_cost: number
  budget_cost: number
  actual_cost: number // ACTUAL (accounting) only
  purchase_cost: number // PURCHASE (PO value)
  known_cost: number // per element: actual if non-zero, else purchase
  variance: number
  budget_used_pct: number | null
  contract_value: number
  budget_margin: number | null // contract − budget cost
  budget_margin_pct: number | null
  actual_margin: number | null // contract − actual cost, only when coverage.complete
  coverage: CostCoverage
  weight_kg: number
  actual_thb_per_kg: number | null
  budget_thb_per_kg: number | null
}
export type LabourGroup = 'EMPLOYEE' | 'OUTSOURCE' | 'SUBCONTRACT'
export interface ProjectCostRow extends CostSummary { id: number; project_code: string; name: string; state: string }

export interface ProjectCostDetail {
  project: { id: number; project_code: string; name: string; state: string }
  summary: CostSummary
  by_element: { element_id: number; code: string; name: string; category: string; is_erection: boolean; estimate: number; budget: number; actual: number; purchase: number; variance: number; actual_periods: string[] }[]
  labour: { group: LabourGroup; budget: number; actual: number }[] // always EMPLOYEE, OUTSOURCE, SUBCONTRACT
  actual_by_zone: { zone_id: number | null; code: string | null; label: string | null; actual: number }[]
  actual_by_period: { period: string; actual: number }[]
  batches: CostBatch[]
  output: ProjectOutput
  plate_usage: PlateUsage
}

/** Steel plate V4 (nesting Material usage) vs V3 (cost sheet loss allowance). */
export interface PlateTotals {
  plates: number; plate_kg: number; gross_kg: number; net_kg: number; scrap_kg: number; loss_kg: number
  remnant_kg: number; yield_pct: number | null; planned_kg: number; variance_kg: number; variance_thb: number | null
}
export interface PlateUsage {
  plan_loss_pct: number
  price_thb_per_kg: number | null
  total: PlateTotals
  by_lot: (PlateTotals & { lot: string })[]
  by_thickness: (PlateTotals & { grade: string; thickness_mm: number })[]
  by_file: (PlateTotals & { label: string; lot: string | null; period: string | null })[]
}

/** Level 2 draft: production output + actual cost spread over lots by the basis process weight. */
export interface ProjectOutput {
  basis: string
  processes: string[]
  by_period: { period: string; actual: number; kg_by_process: Record<string, number>; basis_kg: number; thb_per_kg: number | null }[]
  by_lot: { lot: string; basis_kg: number; allocated: number }[]
  unallocated: number
  total_basis_kg: number
  thb_per_kg: number | null
}

export interface ProjectAlias { id: number; alias: string; project: { project_code: string; name: string } }

export const getCostElements = () => apiClient.get<CostElement[]>('/costs/elements').then(r => r.data)
export const getCostBatches = () => apiClient.get<CostBatch[]>('/costs/imports').then(r => r.data)
export const getProjectCosts = () => apiClient.get<ProjectCostRow[]>('/costs/projects').then(r => r.data)
export const getProjectCost = (code: string, basis?: string, planLoss?: number) =>
  apiClient.get<ProjectCostDetail>(`/costs/projects/${encodeURIComponent(code)}`, {
    params: { ...(basis ? { basis } : {}), ...(planLoss != null ? { plan_loss: planLoss } : {}) },
  }).then(r => r.data)

/** Which file a PURCHASE upload is: Oracle PR/PO export (default) or Supply Chain Material Progress. */
export type PurchaseSource = 'ORACLE' | 'MATERIAL_PROGRESS'

export function uploadUsageFiles(files: File[]): Promise<StagedBatch> {
  const form = new FormData()
  for (const f of files) form.append('files', f)
  return apiClient.post('/costs/usage-imports', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
}

export function uploadOutputFile(file: File): Promise<StagedBatch> {
  const form = new FormData()
  form.append('file', file)
  return apiClient.post('/costs/output-imports', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
}
export function uploadMaterialProgress(projectCode: string, file: File): Promise<StagedBatch> {
  const form = new FormData()
  form.append('project_code', projectCode)
  form.append('file', file)
  return apiClient.post('/costs/material-progress-imports', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
}
export function uploadOracleBudget(projectCode: string, file: File): Promise<StagedBatch> {
  const form = new FormData()
  form.append('project_code', projectCode)
  form.append('file', file)
  return apiClient.post('/costs/oracle-budget-imports', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
}
export const getAliases = () => apiClient.get<ProjectAlias[]>('/costs/aliases').then(r => r.data)
export const addAlias = (alias: string, project_code: string) =>
  apiClient.post<ProjectAlias>('/costs/aliases', { alias, project_code }).then(r => r.data)
export const removeAlias = (id: number) => apiClient.delete(`/costs/aliases/${id}`).then(r => r.data)

export function uploadCostFile(kind: CostKind, file: File): Promise<StagedBatch> {
  const form = new FormData()
  form.append('kind', kind)
  form.append('file', file)
  return apiClient.post('/costs/imports', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
}
export const postCostBatch = (id: number) => apiClient.post<CostBatch>(`/costs/imports/${id}/post`).then(r => r.data)
export const revertCostBatch = (id: number) => apiClient.post<CostBatch>(`/costs/imports/${id}/revert`).then(r => r.data)

export async function downloadCostTemplate(): Promise<void> {
  const res = await apiClient.get('/costs/template', { responseType: 'blob' })
  const url = URL.createObjectURL(res.data as Blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'bdt-cost-import-template.xlsx'
  a.click()
  URL.revokeObjectURL(url)
}

// ── Cost versions (V1 budget / V3 engineering qty / V4 actual) — costing/plan/versions-plan.md §3 ──
export type V1Status = 'FROZEN' | 'OPEN' | 'NONE'
export interface V1History { status: 'FROZEN' | 'OPEN'; batch_id: number | null; total_amount: number | null; note: string | null; create_uid: number; create_date: string }
export interface VersionElementRow {
  element_id: number; code: string; name: string; category: string
  v1: number | null; v1_qty: number | null; v1_uom: string | null; v1_unit_price: number | null
  v3: number | null; v3_qty: number | null; v3_source: 'BOM' | 'V1'
  v4: number; v4_qty: number | null; v4_unit_price: number | null
  var_total: number | null; var_price: number | null; var_design_qty: number | null; var_usage: number | null
  split: 'FULL' | 'AMOUNT_ONLY'
  flags: ('NO_BUDGET' | 'NO_QTY')[]
}
export interface VersionPlate {
  v1_kg: number | null; price_thb_per_kg: number | null
  bom_net_kg: number | null; bom_parts: number; bom_parts_no_weight: number
  v3_kg: number | null; v3_thb: number | null
  design_var_kg: number | null; design_var_thb: number | null
  nested_net_kg: number | null; coverage_pct: number | null
  nested_planned_kg: number | null; nested_gross_kg: number | null
  usage_var_kg: number | null; usage_var_thb: number | null
  by_zone: { zone_id: number; code: string | null; label: string | null; bom_net_kg: number | null; v3_kg: number | null; v3_thb: number | null }[]
}
export interface ProjectVersions {
  project: { id: number; project_code: string; name: string; state: string }
  v1: { status: V1Status; batch_id: number | null; pin_lost: boolean; total_amount: number | null; frozen_at: string | null; frozen_by: number | null; note: string | null; history: V1History[] }
  plan_loss_pct: number
  totals: {
    v1: number | null; v3: number | null; v4: number; v4_minus_v1: number | null; v3_minus_v1: number | null
    budget_used_pct: number | null; split_explained: number | null; unreconciled: number | null
  }
  by_element: VersionElementRow[]
  plate: VersionPlate | null
  by_zone: { zone_id: number | null; code: string | null; label: string | null; v3_plate_thb: number | null; v4: number }[]
}

export const getProjectVersions = (code: string, planLoss?: number) =>
  apiClient.get<ProjectVersions>(`/costs/projects/${encodeURIComponent(code)}/versions`, {
    params: planLoss != null ? { plan_loss: planLoss } : {},
  }).then(r => r.data)
export const freezeV1 = (code: string, note?: string) =>
  apiClient.post(`/costs/projects/${encodeURIComponent(code)}/versions/v1/freeze`, note ? { note } : {}).then(r => r.data)
export const unfreezeV1 = (code: string, note: string) =>
  apiClient.post(`/costs/projects/${encodeURIComponent(code)}/versions/v1/unfreeze`, { note }).then(r => r.data)

// ── Standard-rate register ──
export type RateBasis = 'ASSUMPTION' | 'ACTUAL' | 'STUDY' | 'QUOTE'
export type RateStatus = 'DRAFT' | 'APPROVED' | 'RETIRED'
export interface CostRate {
  id: number; rate_code: string; version: number
  product_type: string; process: string; workcenter: string | null; rate_type: string; uom: string
  value: number; basis: RateBasis | string
  source_period: string | null; source_ref: string | null; sample_size: number | null; file_version: string | null
  effective_from: string; effective_to: string | null
  status: RateStatus; change_note: string | null
  approved_at: string | null; create_date: string
}
export interface RateImportResult { inserted: number; unchanged: number; errors: { row: number; message: string }[] }

export const getCostRates = () => apiClient.get<CostRate[]>('/costs/rates').then(r => r.data)
export function importCostRates(file: File): Promise<RateImportResult> {
  const form = new FormData()
  form.append('file', file)
  return apiClient.post('/costs/rates/import', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
}
export const approveCostRate = (id: number) => apiClient.post<CostRate>(`/costs/rates/${id}/approve`).then(r => r.data)
