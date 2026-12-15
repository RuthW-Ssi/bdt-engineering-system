import { apiClient } from './client'

// Project costing level 1 (UAP2026 PJ 1.1.12) — see backend/src/modules/costs.
export type CostKind = 'ESTIMATE' | 'BUDGET' | 'ACTUAL'
export type BatchStatus = 'STAGED' | 'POSTED' | 'REVERTED'

export interface CostElement { id: number; code: string; name: string; category: string; is_erection: boolean }

export interface CostBatch {
  id: number
  kind: CostKind
  file_name: string
  status: BatchStatus
  row_count: number
  error_count: number
  total_amount: number
  create_date: string
  posted_at: string | null
  reverted_at: string | null
}
export interface CostRowError { row: number; message: string }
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
}

export const getCostElements = () => apiClient.get<CostElement[]>('/costs/elements').then(r => r.data)
export const getCostBatches = () => apiClient.get<CostBatch[]>('/costs/imports').then(r => r.data)
export const getProjectCosts = () => apiClient.get<ProjectCostRow[]>('/costs/projects').then(r => r.data)
export const getProjectCost = (code: string) =>
  apiClient.get<ProjectCostDetail>(`/costs/projects/${encodeURIComponent(code)}`).then(r => r.data)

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
