// Part Production P1 API client — Cutting Orders, shortage, labels (/part-production/...).
// Shapes match backend/src/modules/part-production/cutting-orders.service.ts and kit.service.ts (checked in WP8).
// Prisma Decimal columns arrive as strings ("12.00"); wrap with Number() when displaying.
import { apiClient } from './client'
import type { CapabilityPlan, CapabilityReadiness, CoMachines } from './machine-capability'

export type CoStatus = 'DRAFT' | 'RESERVED' | 'ISSUED' | 'CUT'
export const CO_STATUSES: CoStatus[] = ['DRAFT', 'RESERVED', 'ISSUED', 'CUT']

type Dec = number | string
export interface PpUserRef { id: number; login: string; name?: string }

export interface PpPlateSummary {
  id: number
  code: string
  source_plate_no: string | null
  source_type?: string
  grade: string
  thick_mm: Dec
  width_mm: Dec
  length_mm: Dec
  weight_kg?: Dec | null
  heat_no?: string | null
  coil_no?: string | null
  production_lot?: string | null
  location?: string | null
  status?: string
  parent_plate_id?: number | null
  source_co_id?: number | null
}

export interface CoNesting {
  id: number
  upload_id: number
  cuttingplan_number: string
  nc_file: string | null
  quality: string | null
  thick_mm: Dec | null
  width_mm: Dec | null
  length_mm: Dec | null
  count: number | null
  weight_kg: Dec | null
  nesting_percent: Dec | null
  upload?: { id: number; file_id?: number; project: { id: number; project_code: string } | null; zone: { id: number; code: string } | null }
  remnants?: { id: number; plate_number: string | null; length_mm: Dec; width_mm: Dec; count: number | null }[]
}

export interface CuttingOrderListItem {
  id: number
  code: string
  nesting_id: number
  seq: number
  status: CoStatus
  plate_id: number | null
  override_reason: string | null
  machine_id?: number | null // CNC capability: the cutter chosen at issue
  capability_override_reason?: string | null
  qc_100?: boolean // an overridden capability BLOCK puts every part of this order on 100% QC
  qc_100_done_at?: string | null
  capability_technology?: string | null // list: technology key used for capability_by_technology
  plate: PpPlateSummary | null
  nesting: CoNesting
  create_date?: string
  _count?: { tags: number }
}

export interface CuttingOrderListResponse {
  items: CuttingOrderListItem[]; total: number; page: number; page_size: number
  capability_by_technology?: Record<string, CapabilityReadiness>
}

export interface CuttingOrderTag {
  id: number
  co_id: number
  order_part_id: number
  qty: number
  qty_sorted: number
  order_part: {
    id: number
    drawing_part_no_version_no: string | null
    tag_part: number | null
    order_number: string | null
    project_code: string | null
    nested: number | null
    length_mm: Dec | null
    width_mm: Dec | null
    weight_kg: Dec | null
  }
}

export interface CuttingOrderHistoryRow {
  id: number
  field: string
  old_value: string | null
  new_value: string | null
  changed_at: string
  changed_by: PpUserRef | null
}

export interface RemnantSize { length_mm: number; width_mm: number }

export interface CuttingOrderDetailData extends CuttingOrderListItem {
  reserved_at: string | null
  issued_at: string | null
  cut_at: string | null
  tags: CuttingOrderTag[]
  remnants: PpPlateSummary[] // remnant plates created by Cut done
  planned_remnants: RemnantSize[] // what Cut done creates by default (one row per physical remnant)
  history: CuttingOrderHistoryRow[]
  capability_plan?: CapabilityPlan | null // DRAFT/RESERVED only
}

export interface FitProblem { field: 'thickness' | 'grade' | 'size'; message: string; overridable: boolean }
export interface CuttingOrderCandidate extends PpPlateSummary { problems: FitProblem[] }
export interface CandidatesResponse { co_id: number; thick_mm: number | null; items: CuttingOrderCandidate[] }

export interface ShortageGroup {
  grade: string | null
  thick_mm: number | null
  width_mm: number | null
  length_mm: number | null
  co_count: number
  available_plates: number // AVAILABLE plates that pass the fit check without override
  short: number
  projects: string[]
  cutting_orders: { id: number; code: string; cuttingplan_number: string }[]
}
export interface ShortageResponse { groups: ShortageGroup[]; total_cos: number; total_short: number }

export interface GenerateResult { created: number; existing: number; tags_created: number; created_ids: number[] }
export type CutResult = CuttingOrderDetailData & { already: boolean }

export interface TagLabel {
  tag_id: number
  url: string
  qr: string // data:image/png;base64,...
  mark: string | null
  tag_part: number | null
  qty: number
  project_code: string | null
  length_mm: number | null
  width_mm: number | null
  weight_kg: number | null
}
export interface TagLabelsResponse {
  co: {
    id: number; code: string; status: CoStatus; seq: number; count: number; cuttingplan_number: string; qc_100?: boolean
    grade: string | null; thick_mm: number | null; plate_code: string | null; heat_no: string | null; production_lot: string | null
  }
  labels: TagLabel[]
}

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
  const data: CandidatesResponse = (await apiClient.get(`${BASE}/cutting-orders/${id}/candidates`)).data
  return data.items
}
export async function reserveCuttingOrder(id: number, body: { plate_id: number; override_reason?: string }): Promise<CuttingOrderDetailData> {
  return (await apiClient.post(`${BASE}/cutting-orders/${id}/reserve`, body)).data
}
export async function releaseCuttingOrder(id: number): Promise<CuttingOrderDetailData> { return (await apiClient.post(`${BASE}/cutting-orders/${id}/release`)).data }
export interface IssueBody { machine_id?: number; capability_override_reason?: string }
export async function issueCuttingOrder(id: number, body: IssueBody = {}): Promise<CuttingOrderDetailData> { return (await apiClient.post(`${BASE}/cutting-orders/${id}/issue`, body)).data }
export async function getCuttingOrderMachines(id: number): Promise<CoMachines> { return (await apiClient.get(`${BASE}/cutting-orders/${id}/machines`)).data }
export async function qc100Done(id: number): Promise<CuttingOrderDetailData> { return (await apiClient.post(`${BASE}/cutting-orders/${id}/qc100-done`)).data }
export async function cutCuttingOrder(id: number, body: { remnants?: RemnantSize[]; no_remnant?: boolean }): Promise<CutResult> {
  return (await apiClient.post(`${BASE}/cutting-orders/${id}/cut`, body)).data
}
export async function deleteCuttingOrder(id: number): Promise<{ deleted: true; id: number }> { return (await apiClient.delete(`${BASE}/cutting-orders/${id}`)).data }
export async function getTagLabels(id: number): Promise<TagLabelsResponse> {
  return (await apiClient.get(`${BASE}/cutting-orders/${id}/tags/labels`)).data
}
export async function getShortage(params?: { project_id?: number }): Promise<ShortageResponse> {
  return (await apiClient.get(`${BASE}/shortage`, { params })).data
}
