// Part Production P1 API client — kit status and part tags (/part-production/kits, /tags).
// Shapes match backend/src/modules/part-production/kit.service.ts + kit-allocation.ts (checked in WP8).
// The kit covers PLATE parts only (open question 4).
import { apiClient } from './client'

export type KitStatus = 'NO_PLATE_PARTS' | 'NOT_STARTED' | 'PARTIAL' | 'CUT' | 'COMPLETE'
export const KIT_STATUSES: KitStatus[] = ['NO_PLATE_PARTS', 'NOT_STARTED', 'PARTIAL', 'CUT', 'COMPLETE']
export type CoStatus = 'DRAFT' | 'RESERVED' | 'ISSUED' | 'CUT'

export interface KitZone { id: number; code: string; label: string; erection_sequence: number | null }
export interface KitProject { id: number; project_code: string; name: string }

export interface KitAssemblyRow {
  id: number
  mark: string
  name: string | null
  qty: number
  zone: KitZone
  status: KitStatus
  demand: number
  cut: number // includes sorted
  sorted: number
  lines_total: number
  lines_cut: number
  lines_sorted: number
}

export interface KitLineTag {
  tag_id: number
  qty: number
  qty_sorted: number
  co_id: number
  co_code: string
  co_status: CoStatus
  cuttingplan_number: string
  seq: number
}

// Pieces still missing for this assembly sit in waiting_plate (DRAFT CO), reserved, issued or not_nested.
export interface KitLine {
  key: string
  mark: string
  profile: string | null
  qty_per_set: number
  demand: number
  cut: number
  sorted: number
  issued: number
  reserved: number
  waiting_plate: number
  not_nested: number
  tags: KitLineTag[]
}

export interface KitDetail extends KitAssemblyRow {
  project: KitProject
  lines: KitLine[]
}

export type UnmatchedReason = 'NO_MARK' | 'NOT_IN_BOM' | 'NOT_PLATE' | 'NO_ASSEMBLY'
export interface UnmatchedTag {
  tag_id: number
  co_id: number
  co_code: string
  co_status: CoStatus
  mark: string | null
  qty: number
  qty_sorted: number
  reason: UnmatchedReason
  reason_text: string
}

export interface MarkSurplus { key: string; mark: string; demand: number; cut: number; sorted: number; surplus: number }

export interface KitListResponse {
  project: KitProject
  counts: Record<KitStatus, number>
  assemblies: KitAssemblyRow[]
  unmatched: UnmatchedTag[]
  surplus: MarkSurplus[]
}

export interface PartTagKitAssembly { assembly_id: number; mark: string; zone: KitZone; status: KitStatus; demand: number; cut: number; sorted: number }

export interface PartTagDTO {
  id: number
  qty: number
  qty_sorted: number
  sorted_uid: number | null
  sorted_at: string | null
  can_sort: boolean
  mark: string | null
  project_code: string | null
  order_part_id: number
  length_mm: number | null
  width_mm: number | null
  weight_kg: number | null
  co: {
    id: number; code: string; status: CoStatus; seq: number; cut_at: string | null
    nesting_id: number; cuttingplan_number: string; upload_id: number; grade: string | null; thick_mm: number | null
  }
  plate: { id: number; code: string; grade: string; thick_mm: number | null; heat_no: string | null; production_lot: string | null } | null
  kit: { matched: boolean; reason: string | null; reason_text: string | null; assemblies: PartTagKitAssembly[] }
}

export interface SortTagResult { id: number; qty: number; qty_sorted: number; changed: boolean; sorted_uid?: number; sorted_at?: string }

export const ppKitsApi = {
  list(params: { project_id: number; zone_id?: number; status?: KitStatus }): Promise<KitListResponse> {
    return apiClient.get('/part-production/kits', { params }).then(r => r.data)
  },
  get(assemblyId: number): Promise<KitDetail> {
    return apiClient.get(`/part-production/kits/${assemblyId}`).then(r => r.data)
  },
  getTag(id: number): Promise<PartTagDTO> {
    return apiClient.get(`/part-production/tags/${id}`).then(r => r.data)
  },
  sortTag(id: number, qty_sorted: number): Promise<SortTagResult> {
    return apiClient.post(`/part-production/tags/${id}/sort`, { qty_sorted }).then(r => r.data)
  },
}
