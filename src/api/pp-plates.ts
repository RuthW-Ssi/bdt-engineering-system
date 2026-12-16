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

// Shapes match backend/src/modules/part-production/plates.service.ts (checked in WP8).
export interface PlateRef { id: number; code: string; source_plate_no?: string | null; status?: PlateStatus; length_mm?: number | null; width_mm?: number | null }
export interface PlateHistoryEntry {
  id: number
  field: string
  old_value: string | null
  new_value: string | null
  changed_at: string
  changed_by: { id: number; login: string; name: string } | null
}
export interface PlateDetail extends Plate {
  parent_plate: PlateRef | null
  child_plates: PlateRef[]
  cutting_order: { id: number; status: string; nesting_id: number } | null
  import: { id: number; file_name: string; create_date: string } | null
  history: PlateHistoryEntry[]
}

export interface PlateListQuery { status?: string; grade?: string; thick_mm?: string; heat_no?: string; q?: string; page?: number }
export interface PlateListResult { items: Plate[]; total: number; page: number; page_size: number }

export interface ImportRowIssue { row: number; field?: string; message: string }
export interface PlateImportResult {
  ok: boolean
  dry_run: boolean
  import_id: number | null
  row_count: number
  created_count: number
  updated_count: number
  skipped_count: number // non-AVAILABLE plates left alone (on commit the import row also counts unchanged here)
  unchanged_count: number
  errors: ImportRowIssue[]
  warnings: ImportRowIssue[]
  preview: { row: number; source_plate_no: string; action: 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'SKIP'; changes?: string[] }[]
}

export async function getPlates(q: PlateListQuery): Promise<PlateListResult> {
  const params: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') params[k] = v as string | number
  const { data } = await apiClient.get<PlateListResult>('/part-production/plates', { params })
  return data
}
export const getPlate = (id: number) => apiClient.get<PlateDetail>(`/part-production/plates/${id}`).then(r => r.data)
export const withdrawPlate = (id: number, reason: string) =>
  apiClient.post<PlateDetail>(`/part-production/plates/${id}/withdraw`, { reason }).then(r => r.data)
export const restorePlate = (id: number, reason: string) =>
  apiClient.post<PlateDetail>(`/part-production/plates/${id}/restore`, { reason }).then(r => r.data)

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
