import { apiClient } from './client'

// Project costing level 1 (UAP2026 PJ 1.1.12) — see backend/src/modules/costs.
export type CostKind = 'ESTIMATE' | 'BUDGET' | 'ACTUAL'
export type BatchKind = CostKind | 'OUTPUT' | 'USAGE'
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
  duplicate_of: { id: number; status: BatchStatus } | null
}

export interface CostSummary {
  estimate_cost: number
  budget_cost: number
  actual_cost: number
  variance: number
  budget_used_pct: number | null
  contract_value: number
  margin: number | null
  margin_pct: number | null
  weight_kg: number
  actual_thb_per_kg: number | null
  budget_thb_per_kg: number | null
}
export interface ProjectCostRow extends CostSummary { id: number; project_code: string; name: string; state: string }

export interface ProjectCostDetail {
  project: { id: number; project_code: string; name: string; state: string }
  summary: CostSummary
  by_element: { element_id: number; code: string; name: string; category: string; is_erection: boolean; estimate: number; budget: number; actual: number; variance: number }[]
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
