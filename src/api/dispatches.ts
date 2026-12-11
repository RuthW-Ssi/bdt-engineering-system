import { apiClient } from './client'
import type { DocType } from '../lib/bom/filenameClassifier'

export type DispatchStatus = 'pending' | 'partial' | 'complete'

export interface DispatchSummaryDto {
  id: number
  project_id: number
  zone_id: number
  sub_zone_id: number | null
  status: DispatchStatus
  upload_mode: 'combined' | 'separate'
  revision: number
  source: string // BOM_UPLOAD | PRE_SHOP (BOM-page pre-shop, revision ≥ 1) | BIM_PLACEHOLDER
  doc_count: number
  nc_file_count?: number // stored NC1 files of this upload
  uploaded_at: string
  zone: { id: number; code: string; label: string }
  sub_zone: { id: number; name: string; code: string | null } | null
  uploader: { id: number; name: string }
  assembly_count: number | null
  part_count: number | null
  total_weight_kg: number | null
  upload_no: number | null
}

export interface AssemblyPartDto {
  id: number
  part_mark: string
  description: string | null
  profile: string | null
  grade: string | null
  length_mm: number | null
  part_qty: number
  unit_weight_kg: number | null
  match_status: string | null
  /** Set when the part was entered by hand at upload (2026-12-10) */
  manual_entry?: ManualEntryDto | null
}

/** `bom_part.attributes.manual_entry` — who entered the part and what they changed against the prefill. */
export interface ManualEntryDto { by: { id: number; name: string }; at: string; changes: { field: string; old: string | number | null; new: string | number | null }[] }

interface AssemblyProductDto {
  id: number
  product_code: string
  product_type: string
  name: string
}

export interface AssemblyDto {
  id: number
  assembly_mark: string
  name: string | null
  assembly_qty: number
  total_weight_kg: number | null
  surface_area_m2: number | null
  length_mm: number | null
  width_mm: number | null
  height_mm: number | null
  parts: AssemblyPartDto[]
  match_status: string | null
  product: AssemblyProductDto | null
  rev: number
  rev_source: RevSource | null
  /** Earlier names from confirmed BOM renames, nearest first (2026-10-27). */
  former_marks?: string[]
}

/** NC status of a BOM (2026-12-10): parts that need an NC file, how many have one, and the NC uploads made later. */
export interface NcFilledDto { mark: string; file: string; at: string; by: { id: number; name: string } | null; changes: { field: string; old: string | number | null; new: string | number | null }[] }
export interface NcCarriedDto { mark: string; dispatch_id: number; upload_label: string }
export interface NcStatusDto { need: number; have: number; missing: string[]; carried: NcCarriedDto[]; filled: NcFilledDto[] }

export interface DispatchDetailDto extends DispatchSummaryDto {
  /** null for a pre-shop */
  nc_status?: NcStatusDto | null
  doc_revisions: RevisionHistoryDto[]
  assemblies?: AssemblyDto[]
  orphan_parts?: AssemblyPartDto[]
  /** Present on `POST /bom/upload` responses only (WO BOM-Version Hold, Sprint 20). */
  hold_summary?: { held_wo_count: number; held_wo_ids: number[] }
  /** `POST /bom/upload` with `renames` only: whether the pairs were saved (QA-05, 2026-11-30). */
  renames_saved?: boolean
}

interface RevisionHistoryDto {
  id: number
  dispatch_id: number
  doc_type: DocType
  filename: string
  uploaded_at: string
  uploader: { id: number; name: string }
}

export interface DispatchListResponse {
  total: number
  page: number
  limit: number
  pages: number
  items: DispatchSummaryDto[]
  assembly_total?: number
  part_total?: number
}

export interface DiffMetricDto {
  prev: number | null
  curr: number | null
  delta: number | null
}

export interface DiffChangesDto {
  added: number
  removed: number
  changed: number
}

export interface DiffAggregateDto {
  weight_kg: DiffMetricDto
  area_m2: DiffMetricDto
  assembly_count: DiffMetricDto
  assembly_changes: DiffChangesDto
  part_total: DiffMetricDto
  part_changes: DiffChangesDto
}

export type DiffStatus = 'added' | 'removed' | 'changed' | 'unchanged'

export interface DiffRowDto<T> {
  status: DiffStatus
  prev: T | null
  curr: T | null
  /** Set when this row is a confirmed rename pair — the old mark it was paired from. */
  renamed_from?: string
  /** The `bom_mark_rename` pair id backing `renamed_from`, for undo. */
  rename_id?: number
}

export interface AssemblyDiffItemDto {
  assembly_mark: string
  name: string | null
  qty: number | null
  weight_kg: number | null
  surface_area_m2: number | null
  length_mm: number | null
  width_mm: number | null
  height_mm: number | null
}

export interface PartDiffItemDto {
  part_mark: string
  description: string | null
  profile: string | null
  grade: string | null
  qty: number | null
  length_mm: number | null
  weight_kg: number | null
}

export interface JunctionDiffItem {
  assembly_mark: string
  part_mark: string
  qty: number
}

export interface DispatchDiffDto {
  prev_id: number
  curr_id: number
  prev_no?: number | null // upload number (full shop) / revision (pre-shop)
  curr_no?: number | null
  prev_source?: 'BOM_UPLOAD' | 'PRE_SHOP' // PRE_SHOP when a first full shop compares with the last pre-shop
  warning: string | null
  aggregate: DiffAggregateDto
  assembly_diff: DiffRowDto<AssemblyDiffItemDto>[]
  part_diff: DiffRowDto<PartDiffItemDto>[]
  junction_diff: DiffRowDto<JunctionDiffItem>[]
}

export interface PreviewJunctionsResult {
  unmatchedAssemblyMarks: string[]
  unmatchedPartMarks: string[]
}

// ── Per-mark BOM rev (2026-10-26) ────────────────────────────────
export type RevSource = 'DISPATCH_NOTE' | 'CARRIED' | 'NEW' | 'MANUAL'
export type RevWarning = 'CHANGED_NO_REV_UP' | 'REV_UP_NO_CHANGE' | 'DN_REV_LOWER'
export interface RevChangeDto { field: string; old: string | number | null; new: string | number | null }
export interface PartLineDto { part_mark: string; qty: number | null; description: string | null; profile: string | null; grade: string | null; length_mm: number | null; weight_kg: number | null }
export interface MarkSnapshotDto { mark: string; qty: number | null; name: string | null; length_mm: number | null; width_mm: number | null; height_mm: number | null; weight_kg: number | null; surface_area_m2: number | null; parts: PartLineDto[] }
export interface MarkDiffDto { fields: RevChangeDto[]; parts_added: PartLineDto[]; parts_removed: PartLineDto[]; parts_changed: { part_mark: string; changes: RevChangeDto[] }[] }
export interface RevReviewRowDto {
  mark: string
  kind: 'added' | 'changed' | 'unchanged' | 'removed'
  prev_rev: number | null
  suggested_rev: number | null
  suggested_source: RevSource | null
  dn_rev: number | null
  dn_status: string | null
  in_dn: boolean
  warning: RevWarning | null
  dn_cancelled_in_files: boolean
  rename_hint: string | null
  editable: boolean
  diff: MarkDiffDto | null
  slot: 'MAIN' | 'ACC' | null // separate mode; renames are offered within one slot (2026-11-23)
  /** removed rows (2026-12-10): the part whose data changed in this upload — the mark cannot be kept; null/absent = it can */
  keep_block?: string | null
}
/** A part this upload removes, or a new part (2026-11-23): removed ones are renamed or deleted before save, like marks.
 *  `still_used` = still named by the uploaded Assembly Part List or a kept assembly → the Part List may be incomplete. */
export interface PartReviewRowDto { mark: string; kind: 'removed' | 'added'; slot: 'MAIN' | 'ACC' | null; rename_hint: string | null; still_used: boolean
  /** ACTIVE assemblies linking this part — one the user keeps keeps the part too (2026-12-10) */
  used_by?: string[]
  /** assemblies of the uploaded Assembly Part List that name this part (it is missing from the uploaded Part List) */
  apl_used_by?: string[] }
/** `keep` of an upload: missing marks copied into the new version instead of deleted (2026-12-10). */
export interface KeepChoice { assemblies: string[]; parts: string[] }
/** Same part mark in both MAIN and ACC Part Lists with different data — MAIN's row is kept (2026-11-23). */
export interface PartConflictDto { mark: string; fields: { field: string; main: string | number | null; acc: string | number | null }[] }
/** Plate whose Part List thickness differs from its NC file — the Part List profile is kept (2026-11-25). */
export interface NcProfileMismatchDto { mark: string; part_list: string; nc: string }
export interface RevReviewDto { base_dispatch_id: number | null; has_dn: boolean; rows: RevReviewRowDto[]; parts?: PartReviewRowDto[]; part_conflicts?: PartConflictDto[]; nc_profile_mismatches?: NcProfileMismatchDto[]; /** parts that need NC and have none — sorted marks (2026-12-10) */ nc_missing?: string[]; /** parts that took NC values from the previous version (BDT-D-05) */ nc_carried?: { mark: string; from: string }[]; nc_warnings?: string[]; dn_only_marks: string[]; dn_warnings: string[] }
/** A part the Assembly Part List names but the Part List lacks, with what the server could prefill (2026-12-10). */
export interface ManualPartPrefillDto {
  part_mark: string
  slot: 'MAIN' | 'ACC' | null
  profile: string | null
  grade: string | null
  length_mm: number | null
  weight_kg: number | null
  qty: number
  description: string | null
  used_by: string[]
  conflicts: string[]
  nc_file: string | null
}
/** One manual row as sent in `manual_parts` (weight per piece, qty total). */
export interface ManualPartInput { part_mark: string; profile: string; grade?: string; length_mm?: number; weight_kg: number; qty: number; description?: string }
export interface UploadPreviewDto extends PreviewJunctionsResult { manual_prefill: ManualPartPrefillDto[]; review: RevReviewDto }
export interface RevEdit { mark: string; rev: number }
export interface MarkRevEntryDto {
  rev: number; mark: string; renamed_from: string | null; rev_source: RevSource | null; dn_status: string | null
  upload_no: number | null; dispatch_id: number; uploaded_at: string; uploaded_by: string
  first: boolean; values: MarkSnapshotDto | null; diff: MarkDiffDto | null
}
export interface MarkRevHistoryDto { assembly_id: number; mark: string; current_rev: number; entries: MarkRevEntryDto[] }

// ── BOM Diff 3D model comparison ────────────────────────────────
interface DiffBimModelMatch {
  model_id: number
  version: string
  matches: Record<string, string[]> // assembly_mark -> global_ids[]
}

export interface DispatchDiffBimModelsDto {
  old: DiffBimModelMatch | null
  new: DiffBimModelMatch | null
}

// ── BOM mark/part rename pairing (disappeared ↔ fresh names across versions) ──
export type RenameKind = 'ASSEMBLY' | 'PART'

export interface RenameDataSetDto {
  progress: { field: string; value: string | number }[]
  paint: { paint_type: string; material: string | null; layers: number }[]
}

export interface RenameOptionDto {
  mark: string
  ref_id: number
  score: number | null
  data: RenameDataSetDto | null
}

export interface DisappearedMarkDto {
  mark: string
  ref_id: number
  data: RenameDataSetDto | null
  suggestions: RenameOptionDto[]
}

export interface RenameCandidatesDto {
  dispatch_id: number
  latest: boolean
  assemblies: DisappearedMarkDto[]
  parts: DisappearedMarkDto[]
  new_assemblies: RenameOptionDto[]
  new_parts: RenameOptionDto[]
}

export interface RenamePairInput {
  kind: RenameKind
  from_mark: string
  to_mark: string
  keep?: 'old' | 'new'
}

export interface RenameChangeDto {
  field: string
  old: string | number | null
  new: string | number | null
}

export interface RenamePairDto {
  id: number
  kind: RenameKind
  from_mark: string
  to_mark: string
  keep: 'old' | 'new' | null
  confirmed_by: string
  confirmed_at: string
  used_at: string | null
  undo_blocked: string | null
}

export interface RenameEventDto {
  id: number
  kind: RenameKind
  action: 'PAIR' | 'UNDO'
  from_mark: string
  to_mark: string
  keep: 'old' | 'new' | null
  changes: RenameChangeDto[]
  recorded_by: string
  recorded_at: string
}

export interface RenameListDto {
  pairs: RenamePairDto[]
  history: RenameEventDto[]
}

/** Upload NC later (2026-12-10): what each NC file would fill or change. */
export interface NcFillRowDto { mark: string; file: string; kind: 'fills_missing' | 'replaces' | 'same'; changes: { field: string; old: string | number | null; new: string | number | null }[] }
export interface NcFillPreviewDto {
  base_dispatch_id: number
  rows: NcFillRowDto[]
  thickness_mismatches: NcProfileMismatchDto[]
  warnings: string[]
  nc_status_after: { have: number; need: number; missing: string[] }
}

export const dispatchesApi = {
  list(params?: {
    project_id?: number
    zone_id?: number
    sub_zone_id?: number
    status?: DispatchStatus
    page?: number
    limit?: number
  }): Promise<DispatchListResponse> {
    return apiClient.get('/dispatches', { params }).then(r => r.data)
  },

  get(id: number): Promise<DispatchDetailDto> {
    return apiClient.get(`/dispatches/${id}`).then(r => r.data)
  },

  getMarkRevHistory(assemblyId: number): Promise<MarkRevHistoryDto> {
    return apiClient.get(`/bom/assemblies/${assemblyId}/rev-history`).then(r => r.data)
  },

  getDiff(id: number): Promise<DispatchDiffDto | null> {
    return apiClient
      .get(`/dispatches/${id}/diff`, { validateStatus: s => s === 200 || s === 204 })
      .then(r => (r.status === 204 ? null : r.data))
  },

  getDiffBimModels(id: number, opts?: { oldModelId?: number; newModelId?: number }): Promise<DispatchDiffBimModelsDto | null> {
    return apiClient
      .get(`/dispatches/${id}/diff/bim-models`, {
        params: { old_model_id: opts?.oldModelId, new_model_id: opts?.newModelId },
        validateStatus: s => s === 200 || s === 204,
      })
      .then(r => (r.status === 204 ? null : r.data))
  },

  upload(
    formData: FormData,
    onProgress?: (pct: number) => void,
  ): Promise<DispatchDetailDto> {
    return apiClient
      .post('/bom/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: onProgress
          ? e => { if (e.total) onProgress(Math.round((e.loaded / e.total) * 100)) }
          : undefined,
      })
      .then(r => r.data)
  },

  previewNc(formData: FormData): Promise<NcFillPreviewDto> {
    return apiClient.post('/bom/nc/preview', formData, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
  },

  saveNc(formData: FormData, onProgress?: (pct: number) => void): Promise<{ updated: number; rows: NcFillRowDto[]; nc_status_after: NcFillPreviewDto['nc_status_after'] }> {
    return apiClient
      .post('/bom/nc', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: onProgress ? e => { if (e.total) onProgress(Math.round((e.loaded / e.total) * 100)) } : undefined,
      })
      .then(r => r.data)
  },

  previewUpload(formData: FormData): Promise<UploadPreviewDto> {
    return apiClient
      .post('/bom/upload/preview', formData, { headers: { 'Content-Type': 'multipart/form-data' } })
      .then(r => r.data)
  },

  /** The zone's upload type (2026-11-25): its Full shop's, else its BOM-page pre-shop's; null = not chosen yet. */
  async getZoneUploadMode(projectId: number, zoneId: number, subZoneId: number | null = null): Promise<{ mode: 'combined' | 'separate' | null; hasFullShop: boolean }> {
    const r = await apiClient.get('/dispatches', { params: { project_id: projectId, zone_id: zoneId, limit: 1, source: 'BOM_UPLOAD' } })
    const items: DispatchSummaryDto[] = r.data.items ?? []
    if (items.length > 0) return { mode: items[0].upload_mode, hasFullShop: true }
    const pre = await apiClient.get('/bom/preshop', { params: { project_id: projectId, zone_id: zoneId, ...(subZoneId != null && { sub_zone_id: subZoneId }) } })
    return { mode: pre.data?.upload_mode ?? null, hasFullShop: false }
  },

  getRenameCandidates(id: number): Promise<RenameCandidatesDto> {
    return apiClient.get(`/dispatches/${id}/rename-candidates`).then(r => r.data)
  },
  getRenames(id: number): Promise<RenameListDto> {
    return apiClient.get(`/dispatches/${id}/renames`).then(r => r.data)
  },
  saveRenames(id: number, renames: RenamePairInput[]): Promise<RenameListDto> {
    return apiClient.post(`/dispatches/${id}/renames`, { renames }).then(r => r.data)
  },
  undoRename(id: number, renameId: number): Promise<RenameListDto> {
    return apiClient.delete(`/dispatches/${id}/renames/${renameId}`).then(r => r.data)
  },
}
