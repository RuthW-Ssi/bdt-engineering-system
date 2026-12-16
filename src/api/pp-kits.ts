// Part Production P1 API client — kit status and part tags (/part-production/kits, /tags). Shapes follow plan section 4;
// the kit covers PLATE parts only (open question 4).
import { apiClient } from './client'

export type KitStatus = 'NO_PLATE_PARTS' | 'NOT_STARTED' | 'PARTIAL' | 'CUT' | 'COMPLETE'
export const KIT_STATUSES: KitStatus[] = ['NO_PLATE_PARTS', 'NOT_STARTED', 'PARTIAL', 'CUT', 'COMPLETE']

export type MissingReasonCode = 'WAITING_PLATE' | 'ON_CO_RESERVED' | 'ON_CO_ISSUED' | 'NOT_NESTED'

export interface KitMissingReason {
  code: MissingReasonCode
  co_id?: number | null
  co_code?: string | null
  qty?: number
}

export interface KitLine {
  part_mark: string
  demand: number
  cut: number
  sorted: number
  missing: number
  reasons: KitMissingReason[]
}

export interface KitAssemblyRow {
  assembly_id: number
  assembly_mark: string
  zone_id: number | null
  zone_code: string | null
  qty: number
  status: KitStatus
  demand: number
  cut: number
  sorted: number
  missing: number
}

export interface KitDetail extends KitAssemblyRow {
  lines: KitLine[]
}

export interface UnmatchedTag {
  tag_id: number
  co_id: number
  co_code?: string | null
  part_mark: string
  qty: number
  reason: string
}

export interface KitListResponse {
  project_id: number
  counts: Partial<Record<KitStatus, number>>
  items: KitAssemblyRow[]
  unmatched_tags: UnmatchedTag[]
}

export interface PartTagDTO {
  id: number
  part_mark: string
  project_code: string | null
  co_id: number
  co_code?: string | null
  co_status: 'DRAFT' | 'RESERVED' | 'ISSUED' | 'CUT'
  qty: number
  qty_sorted: number
  sorted_at?: string | null
}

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
  sortTag(id: number, qty_sorted: number): Promise<PartTagDTO> {
    return apiClient.post(`/part-production/tags/${id}/sort`, { qty_sorted }).then(r => r.data)
  },
}
