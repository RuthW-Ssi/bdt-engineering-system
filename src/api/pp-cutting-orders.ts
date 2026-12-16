// Part Production P1 API client — Cutting Orders, part tags, shortage, labels (/part-production/...). Shapes follow plan section 4.
import { apiClient } from './client'

export type CoStatus = 'DRAFT' | 'RESERVED' | 'ISSUED' | 'CUT'
export const CO_STATUSES: CoStatus[] = ['DRAFT', 'RESERVED', 'ISSUED', 'CUT']

export interface PpUserRef { id: number; name: string }

export interface PpPlateSummary {
  id: number
  code?: string
  source_plate_no: string | null
  grade: string
  thick_mm: number | string
  width_mm: number | string
  length_mm: number | string
  heat_no?: string | null
  location?: string | null
  status?: string
}

export interface PpPartTag {
  id: number
  co_id: number
  order_part_id: number
  qty: number
  qty_sorted: number
  part_mark?: string | null
  tag_part?: number | null
  project_code?: string | null
  // soft BOM match (computed on read); unmatched tags carry a reason and never block cutting
  bom_matched?: boolean
  unmatched_reason?: string | null
}

export interface CuttingOrderListItem {
  id: number
  code?: string
  nesting_id: number
  seq: number
  status: CoStatus
  plate_id: number | null
  plate?: PpPlateSummary | null
  nesting?: {
    id: number
    cuttingplan_number: string
    quality?: string | null
    thick_mm?: number | string | null
    width_mm?: number | string | null
    length_mm?: number | string | null
    upload_id?: number
    project_code?: string | null
  } | null
  project_code?: string | null
  upload_id?: number | null
  create_date?: string
}

export interface CuttingOrderListResponse { items: CuttingOrderListItem[]; total: number; page: number; limit?: number }

export interface CuttingOrderRemnantPlan { length_mm: number | string; width_mm: number | string; count?: number | null }

export interface CuttingOrderDetailData extends CuttingOrderListItem {
  override_reason?: string | null
  reserved_at?: string | null
  issued_at?: string | null
  cut_at?: string | null
  reserved_by?: PpUserRef | null
  issued_by?: PpUserRef | null
  cut_by?: PpUserRef | null
  // nesting information
  nesting_info?: {
    cuttingplan_number: string
    nc_file?: string | null
    technology?: string | null
    quality?: string | null
    thick_mm?: number | string | null
    width_mm?: number | string | null
    length_mm?: number | string | null
    count?: number | null
    nesting_percent?: number | null
    time_min?: number | null
    weight_kg?: number | string | null
  } | null
  // planned remnants of the nesting, already expanded by count (prefill for the cut dialog)
  planned_remnants?: CuttingOrderRemnantPlan[]
  tags?: PpPartTag[]
  // ponytail: the plan has no /history route, so the detail response is expected to embed the CO's history rows
  history?: CuttingOrderHistoryRow[]
}

export interface CuttingOrderCandidate extends PpPlateSummary {
  fits: boolean
  mismatch?: string[] // e.g. ['grade','width']; thickness mismatch is never offered
}

export interface CuttingOrderHistoryRow {
  id: number
  entity?: string
  field: string
  old_value: string | null
  new_value: string | null
  changed_at: string
  changed_by: PpUserRef | null
}

export interface ShortageRow {
  grade: string
  thick_mm: number | string
  width_mm: number | string
  length_mm: number | string
  draft_count: number
  available_count: number // AVAILABLE plates that pass the fit check
}

export interface GenerateResult { created: number; existing: number; nesting_count?: number }
export interface CutResult { already?: boolean; remnants?: PpPlateSummary[]; status?: CoStatus }

export interface TagLabel {
  id: number
  qr: string // data:image/png;base64,...
  part_mark: string
  project: string
  co_code: string
  tag_part: number | null
  qty: number
}
export interface TagLabelsResponse { co_code?: string; labels?: TagLabel[]; tags?: TagLabel[] }

const BASE = '/part-production'

export async function listCuttingOrders(params: { project_id?: number; upload_id?: number; status?: CoStatus; page?: number }): Promise<CuttingOrderListResponse> {
  return (await apiClient.get(`${BASE}/cutting-orders`, { params })).data
}
export async function getCuttingOrder(id: number): Promise<CuttingOrderDetailData> {
  return (await apiClient.get(`${BASE}/cutting-orders/${id}`)).data
}
export async function generateCuttingOrders(body: { upload_id: number; nesting_ids?: number[] }): Promise<GenerateResult> {
  return (await apiClient.post(`${BASE}/cutting-orders/generate`, body)).data
}
export async function getCandidates(id: number): Promise<CuttingOrderCandidate[]> {
  return (await apiClient.get(`${BASE}/cutting-orders/${id}/candidates`)).data
}
export async function reserveCuttingOrder(id: number, body: { plate_id: number; override_reason?: string }) {
  return (await apiClient.post(`${BASE}/cutting-orders/${id}/reserve`, body)).data
}
export async function releaseCuttingOrder(id: number) { return (await apiClient.post(`${BASE}/cutting-orders/${id}/release`)).data }
export async function issueCuttingOrder(id: number) { return (await apiClient.post(`${BASE}/cutting-orders/${id}/issue`)).data }
export async function cutCuttingOrder(id: number, body: { remnants?: { length_mm: number; width_mm: number }[]; no_remnant?: boolean }): Promise<CutResult> {
  return (await apiClient.post(`${BASE}/cutting-orders/${id}/cut`, body)).data
}
export async function deleteCuttingOrder(id: number) { return (await apiClient.delete(`${BASE}/cutting-orders/${id}`)).data }
export async function getTagLabels(id: number): Promise<TagLabelsResponse | TagLabel[]> {
  return (await apiClient.get(`${BASE}/cutting-orders/${id}/tags/labels`)).data
}
export async function getShortage(params?: { project_id?: number }): Promise<ShortageRow[]> {
  return (await apiClient.get(`${BASE}/shortage`, { params })).data
}
