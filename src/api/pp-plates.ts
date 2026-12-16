// Part Production P1 API client — plate stock + Excel import (/part-production/plates).
import { apiClient } from './client'

export type PlateStatus = 'AVAILABLE' | 'RESERVED' | 'ISSUED' | 'CONSUMED' | 'WITHDRAWN'
export type PlateSourceType = 'MILL_PLATE' | 'COIL_CUT' | 'REMNANT' | 'PURCHASED'

export interface Plate {
  id: number
  code?: string
  source_plate_no: string | null
  source_type: PlateSourceType
  grade: string
  thick_mm: number
  width_mm: number
  length_mm: number
  weight_kg: number | null
  heat_no: string | null
  coil_no: string | null
  production_lot: string | null
  mill_cert_no: string | null
  supplier: string | null
  grn_ref: string | null
  location: string
  status: PlateStatus
  parent_plate_id: number | null
  source_co_id: number | null
  remark: string | null
  create_date?: string
  write_date?: string | null
}

export interface PlateRef { id: number; code?: string; source_plate_no: string | null; status?: PlateStatus; length_mm?: number; width_mm?: number }
export interface PlateHistoryEntry { id: number; action?: string; field?: string | null; old_value?: string | null; new_value?: string | null; reason?: string | null; user?: string | null; create_date: string }
export interface PlateDetail extends Plate {
  parent?: PlateRef | null
  children?: PlateRef[]
  history?: PlateHistoryEntry[]
}

export interface PlateListQuery { status?: string; grade?: string; thick_mm?: string; heat_no?: string; q?: string; page?: number }
export interface PlateListResult { items: Plate[]; total: number; page: number; page_size: number }

export interface ImportRowIssue { row: number; field?: string; level?: 'error' | 'warn'; message: string }
export interface PlateImportResult {
  dry_run: boolean
  file_name?: string
  row_count: number
  created_count: number
  updated_count: number
  skipped_count: number
  errors: ImportRowIssue[]
  warnings?: ImportRowIssue[]
  preview?: Array<Record<string, unknown>>
  import_id?: number
}

export async function getPlates(q: PlateListQuery): Promise<PlateListResult> {
  const params: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') params[k] = v as string | number
  const { data } = await apiClient.get<PlateListResult | Plate[]>('/part-production/plates', { params })
  if (Array.isArray(data)) return { items: data, total: data.length, page: 1, page_size: data.length }
  return data
}
export const getPlate = (id: number) => apiClient.get<PlateDetail>(`/part-production/plates/${id}`).then(r => r.data)
export const withdrawPlate = (id: number, reason: string) =>
  apiClient.post<Plate>(`/part-production/plates/${id}/withdraw`, { reason }).then(r => r.data)
export const restorePlate = (id: number, reason: string) =>
  apiClient.post<Plate>(`/part-production/plates/${id}/restore`, { reason }).then(r => r.data)

export function importPlates(file: File, dryRun: boolean): Promise<PlateImportResult> {
  const form = new FormData()
  form.append('file', file)
  form.append('dry_run', dryRun ? 'true' : 'false')
  return apiClient.post<PlateImportResult>('/part-production/plates/import', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
}

export async function downloadPlateTemplate(): Promise<void> {
  const res = await apiClient.get('/part-production/plates/template', { responseType: 'blob' })
  const url = URL.createObjectURL(res.data as Blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'bdt-plate-import-template.xlsx'
  a.click()
  URL.revokeObjectURL(url)
}
