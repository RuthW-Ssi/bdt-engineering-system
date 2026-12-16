// Part Production P1 API client — kit status and part tags (/part-production/kits, /tags).
// Shapes match backend/src/modules/part-production/kit.service.ts + kit-allocation.ts (checked in WP8).
// The kit covers PLATE parts only (open question 4).
import { apiClient } from './client'

export type KitStatus = 'NO_PLATE_PARTS' | 'NOT_STARTED' | 'PARTIAL' | 'CUT' | 'COMPLETE'
export const KIT_STATUSES: KitStatus[] = ['NO_PLATE_PARTS', 'NOT_STARTED', 'PARTIAL', 'CUT', 'COMPLETE']
export type CoStatus = 'DRAFT' | 'RESERVED' | 'ISSUED' | 'CUT'

// P2: each assembly has a Kit-BU (web + flange) and a Kit-FIT (rest + finished BU pieces).
export type StageStatus = 'NA' | 'NOT_STARTED' | 'PARTIAL' | 'CUT' | 'READY' | 'ISSUED_PARTIAL' | 'ISSUED'
export const STAGE_STATUSES: StageStatus[] = ['NA', 'NOT_STARTED', 'PARTIAL', 'CUT', 'READY', 'ISSUED_PARTIAL', 'ISSUED']
export type Stage = 'BU' | 'FIT'
export type GateMode = 'OFF' | 'WARN' | 'BLOCK'
export interface StageKitSummary {
  status: StageStatus
  sets_total: number
  sets_issued: number
  sets_ready: number
  lines_total: number
  bu_in_stock?: number // FIT only
}
export interface AssemblyKits { bu: StageKitSummary; fit: StageKitSummary }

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
  kits?: AssemblyKits
}

export interface KitLineTag {
  tag_id: number
  qty: number
  qty_sorted: number
  qty_issued?: number
  kit_location?: string | null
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

export interface StageKitLine { key: string; mark: string; role: 'WEB' | 'FLANGE' | 'FIT' | string; qty_per_set: number; demand: number; issued: number; open: number; sorted: number; cut: number }
export interface StageKitDetail extends StageKitSummary { lines: StageKitLine[] }
export interface KitDetail extends KitAssemblyRow {
  project: KitProject
  lines: KitLine[]
  kits?: { bu: StageKitDetail; fit: StageKitDetail }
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
  kit_gate_mode?: GateMode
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
  qty_issued?: number
  kit_location?: string | null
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

export interface PpLocation { id: number; code: string; name: string; kind: string; is_default: boolean; active: boolean }

export interface KitIssueRequest {
  assembly_id: number
  stage: Stage
  sets: number
  lines?: { tag_id: number; qty?: number }[]
  bu_piece_ids?: number[]
  to_location?: string
}
export interface KitIssueResult {
  id: number
  code: string
  stage: Stage
  sets: number
  assembly_mark: string
  lines: { tag_id: number; part_mark: string; qty: number }[]
  bu_pieces_created: { id: number; code: string }[]
  bu_pieces_issued: { id: number; code: string }[]
}

export type KitIssueStatus = 'ISSUED' | 'VOID'
export interface KitIssueRow {
  id: number
  code: string
  project_id: number
  zone: { id: number; code: string; label: string }
  assembly_mark: string
  bom_assembly_id: number | null
  stage: Stage
  sets: number
  status: KitIssueStatus
  to_location: string
  issued_at: string
  lines: number
  bu_pieces: number
}
export interface KitIssueLabel {
  kind: 'BU' | 'KIT'
  code: string
  issue_code: string
  project_code: string
  zone: string
  assembly_mark: string
  stage: Stage
  sets: number
  set_no?: number
  bu_piece_id?: number
  url: string
  qr: string
}
export interface KitIssueDetail extends Omit<KitIssueRow, 'lines' | 'bu_pieces' | 'project_id'> {
  project: KitProject
  issued_user: { id: number; name: string } | null
  void_at: string | null
  void_reason: string | null
  lines: {
    id: number; part_mark: string; qty: number; tag_id: number | null; bu_piece_id: number | null; bu_piece_code: string | null
    co_id: number | null; co_code: string | null; plate_code: string | null; heat_no: string | null; production_lot: string | null
  }[]
  bu_pieces: { id: number; code: string; status: string; location: string; done_at: string | null }[]
  labels: KitIssueLabel[]
}

// Roles (web / flange) per assembly of a zone.
export type PartRole = 'WEB' | 'FLANGE' | 'FIT'
export interface RolePart {
  part_mark: string; width_mm: number | null; length_mm: number | null; qty_per_set: number; long: boolean
  suggested_role: PartRole; role: PartRole | null; source: 'AUTO' | 'MANUAL' | null
}
export interface RoleAssembly {
  assembly_id: number; assembly_mark: string; name: string | null; qty: number | null
  confidence: 'high' | 'low' | string; reason: string; locked: boolean; confirmed: boolean; has_bu: boolean
  parts: RolePart[]
}
export interface RolesResponse {
  zone: { id: number; code: string; label: string }
  counts: { assemblies: number; high: number; confirmed: number; with_bu: number }
  assemblies: RoleAssembly[]
}
export interface PutRolesBody {
  project_id: number
  zone_id: number
  items?: { assembly_mark: string; part_mark: string; role: PartRole; source?: 'AUTO' | 'MANUAL' }[]
  accept_suggestions?: boolean
}

export const ppKitsApi = {
  issue(body: KitIssueRequest): Promise<KitIssueResult> {
    return apiClient.post('/part-production/kits/issue', body).then(r => r.data)
  },
  listIssues(params: { project_id?: number; stage?: Stage; status?: KitIssueStatus; assembly_id?: number }): Promise<KitIssueRow[]> {
    return apiClient.get('/part-production/kit-issues', { params }).then(r => r.data)
  },
  getIssue(id: number): Promise<KitIssueDetail> {
    return apiClient.get(`/part-production/kit-issues/${id}`).then(r => r.data)
  },
  voidIssue(id: number, reason: string): Promise<{ id: number; code: string; status: 'VOID' }> {
    return apiClient.post(`/part-production/kit-issues/${id}/void`, { reason }).then(r => r.data)
  },
  getRoles(project_id: number, zone_id: number): Promise<RolesResponse> {
    return apiClient.get('/part-production/roles', { params: { project_id, zone_id } }).then(r => r.data)
  },
  putRoles(body: PutRolesBody): Promise<{ changed: number; created: number; updated: number }> {
    return apiClient.put('/part-production/roles', body).then(r => r.data)
  },
  // Active locations of one kind (the sort page offers KIT locations). A6's pp-stock.ts has the full stock API.
  listLocations(kind: string): Promise<PpLocation[]> {
    return apiClient.get('/part-production/locations', { params: { kind, active: 'true' } }).then(r => r.data)
  },
  list(params: { project_id: number; zone_id?: number; status?: KitStatus }): Promise<KitListResponse> {
    return apiClient.get('/part-production/kits', { params }).then(r => r.data)
  },
  get(assemblyId: number): Promise<KitDetail> {
    return apiClient.get(`/part-production/kits/${assemblyId}`).then(r => r.data)
  },
  getTag(id: number): Promise<PartTagDTO> {
    return apiClient.get(`/part-production/tags/${id}`).then(r => r.data)
  },
  sortTag(id: number, qty_sorted: number, location_code?: string): Promise<SortTagResult> {
    return apiClient.post(`/part-production/tags/${id}/sort`, { qty_sorted, ...(location_code ? { location_code } : {}) }).then(r => r.data)
  },
}
