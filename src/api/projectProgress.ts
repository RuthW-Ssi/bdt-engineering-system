import { apiClient } from './client'

// Phase-based statuses (Sprint 26) — furthest phase started. Shade encodes
// in-progress (light) vs phase-complete-and-waiting (dark) for the 3D view.
export type ProgressStatus = 'notstart' | 'fabrication' | 'load' | 'erection' | 'done'
type ProgressShade = 'light' | 'dark'

// The 4 independent, clickable filter pills — NOT a ladder like
// ProgressStatus above. `load`'s internal key is unchanged; only its
// display label became "Transportation" (see statusMeta.ts).
export type PhaseKey = 'fabrication' | 'payment' | 'load' | 'erection'
interface PhaseState { passed: boolean; shade: ProgressShade }

// Fixed 3-value status matching the site team's own tracking sheet wording
// — only "Paid" counts as the Payment phase "passed" (see PHASE_META.payment).
export const PAYMENT_STATUSES = ['Not Disbursed', 'Disbursed', 'Paid'] as const
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number]

// Fabrication stages are per project (2026-12-08): each value travels as a
// `stage:<id>` key. Rows carry every ACTIVE stage of the project, in the
// project's stage order; names/weights come from getFabStages.
export type StageKey = `stage:${number}`
export const isStageKey = (k: string): k is StageKey => /^stage:[1-9]\d*$/.test(k)
type StageFields = { [stage: StageKey]: number }

export interface FabStageDef { id: number; name: string; weight: number; seq: number; active: boolean; legacy_key: string | null }
export interface FabStagesResponse {
  stages: FabStageDef[]
  can_edit: boolean
  // The preset the stages came from; changed_since_applied = the preset was edited after it was applied.
  preset: { id: number; name: string; changed_since_applied: boolean } | null
}
export interface FabStageChange { id: number; action: string; stage: string | null; old: string | null; new: string | null; by: string; at: string }
export interface FabStageInput { id?: number; name: string; weight: number }
export interface FabStagesPreview { dropping: { mark: string; zone: string; from: number; to: number }[] }

export async function getFabStages(projectCode: string): Promise<FabStagesResponse> {
  return (await apiClient.get(`/projects/${projectCode}/fab-stages`)).data
}
// A project's stages change only by applying a preset (2026-12-08, option ข).
export async function previewFabPreset(projectCode: string, presetId: number): Promise<FabStagesPreview> {
  return (await apiClient.post(`/projects/${projectCode}/fab-stages/preview`, { preset_id: presetId })).data
}
export async function applyFabPreset(projectCode: string, presetId: number): Promise<FabStageDef[]> {
  return (await apiClient.put(`/projects/${projectCode}/fab-stages`, { preset_id: presetId })).data
}
export async function getFabStageHistory(projectCode: string): Promise<FabStageChange[]> {
  return (await apiClient.get(`/projects/${projectCode}/fab-stages/history`)).data
}

// `projects` = codes of the projects using this preset; saving the preset updates them all.
export interface FabPreset { id: number; name: string; items: { name: string; weight: number; seq: number }[]; used_by: number; projects: string[] }
export interface FabPresetUpdatePreview {
  projects: { code: string; dropping: { mark: string; zone: string; from: number; to: number }[]; added: string[]; hidden: string[]; renamed: { from: string; to: string }[] }[]
}
export interface FabPresetsResponse { presets: FabPreset[]; can_edit: boolean }
// `from` = the stage's name before this edit (a rename keeps each project's progress).
export interface FabPresetInput { name: string; items: { name: string; weight: number; from?: string }[] }

export async function getFabPresets(): Promise<FabPresetsResponse> {
  return (await apiClient.get('/fab-stage-presets')).data
}
export async function createFabPreset(body: FabPresetInput): Promise<FabPreset> {
  return (await apiClient.post('/fab-stage-presets', body)).data
}
export async function previewFabPresetUpdate(id: number, body: FabPresetInput): Promise<FabPresetUpdatePreview> {
  return (await apiClient.post(`/fab-stage-presets/${id}/preview`, body)).data
}
export async function updateFabPreset(id: number, body: FabPresetInput): Promise<FabPreset> {
  return (await apiClient.put(`/fab-stage-presets/${id}`, body)).data
}
export async function deleteFabPreset(id: number): Promise<{ deleted: true }> {
  return (await apiClient.delete(`/fab-stage-presets/${id}`)).data
}

export interface ProgressZoneRow extends StageFields {
  assembly_id: number
  mark: string
  // Only present on project-wide rows (getProgressProjectRows) — a
  // single-zone caller (getProgressZoneRows) already knows the zone from
  // its own request, so the backend doesn't bother repeating it per row.
  zone_id?: number
  zone_code?: string
  zone_label?: string
  // BIM-first progress entry (2026-09) — true when this row came from the
  // placeholder ("Pending BOM") zone/dispatch rather than a real BOM upload.
  // Drives hiding weight_kg/qty columns (unreliable pre-BOM) in the table.
  is_placeholder: boolean
  // Only meaningful when is_placeholder is true — this mark is no longer
  // present in the project's latest BIM model version (removed or renamed).
  // Row stays visible for manual review; see the design doc's "BIM
  // re-upload" section.
  stale: boolean
  weight_kg: number | null
  qty: number | null
  fab_plan_finish_date: string | null
  fab_actual_finish_date: string | null
  plan_load_date: string | null
  actual_load_date: string | null
  loaded_pcs: number
  erected_pcs: number
  erection_plan_finish_date: string | null
  erection_actual_finish_date: string | null
  payment_status: PaymentStatus
  // Four separate numbers, deliberately no combined total (spec) —
  // fab/payment weighted by weight_kg, load/erect by pieces of qty.
  fab_pct: number
  load_pct: number
  erect_pct: number
  payment_pct: number
  status: ProgressStatus
  shade: ProgressShade
  // Independent per-phase pass/shade — feeds the 4 filter pills. Distinct
  // from status/shade above (the sequential baseline ladder).
  phases: Record<PhaseKey, PhaseState>
}

interface ProgressBuckets {
  notstart: number
  in_progress: number // fabrication | load | erection
  done: number
}

// Plan-vs-actual grouped by each distinct plan-finish date — see the
// backend's computePlanBreakdown comment for why this is per-date counts
// rather than a single averaged number (dates don't average meaningfully
// across many assemblies/zones the way a percent does).
export interface PlanDateBucket {
  date: string // YYYY-MM-DD
  total: number
  not_started: number
  on_time: number
  delay: number
}

export interface ProgressRollupTotals {
  assembly_count: number
  total_weight_kg: number
  fab_pct: number
  payment_pct: number
  total_qty: number
  loaded_pcs: number
  erected_pcs: number
  load_pct: number
  erect_pct: number
  buckets: ProgressBuckets
  // Scoped to whatever this rollup covers — a zone entry's breakdown only
  // counts that zone's assemblies, the project `total` covers all of them.
  fab_plan_breakdown: PlanDateBucket[]
  erection_plan_breakdown: PlanDateBucket[]
}

export interface ProgressZoneRollup extends ProgressRollupTotals {
  zone_id: number
  zone_code: string
  zone_label: string
  is_placeholder: boolean
}

// Project-wide schedule position vs actual — the Overview tab's Plan-vs-
// Actual card. Fab and erection each carry their OWN window (approximated
// from the spread of that phase's own per-assembly plan-finish dates —
// there's no true start-date field to derive it from) since they're not
// the same real span; window_start/end null means no assembly has that
// phase's plan date set at all.
export interface PhaseSchedule {
  window_start: string | null // YYYY-MM-DD
  window_end: string | null
  total_days: number | null
  elapsed_days: number | null
  plan_pct: number | null
  actual_pct: number
}

export interface ScheduleProgress {
  fab: PhaseSchedule
  erection: PhaseSchedule
  combined_plan_pct: number | null
  combined_actual_pct: number
}

export interface ProgressOverview {
  zones: ProgressZoneRollup[]
  total: ProgressRollupTotals
  schedule_progress: ScheduleProgress
}

// Alternate Overview grouping (Zone | Position toggle) — by BIM structural
// position code (grid/elevation, e.g. "2/A/EL.950") instead of Zone. No
// weight here: a mark can span many positions (confirmed on real data —
// about half do), so a per-position weight would either overcount total
// tonnage or need an arbitrary split the team never agreed to. Each entry
// just repeats that mark's own existing progress numbers at every position
// it physically appears.
//
// Driven from the BIM side — every physical instance the model knows
// about, not just marks that happen to have a BOM row — so a mark can be
// null here (assembly_id/pcts/status/shade) meaning it's a real piece in
// the model with no matching BOM upload yet; render its progress as "-"
// rather than omitting it. `unmatched` is the other direction: BOM rows
// with real progress but no BIM position anywhere.
interface ProgressPositionMark {
  assembly_id: number | null
  mark: string
  count: number // BIM instance count at this position (or full qty, for `unmatched`)
  fab_pct: number | null
  load_pct: number | null
  erect_pct: number | null
  payment_pct: number | null
  status: ProgressStatus | null
  shade: ProgressShade | null
}

interface ProgressPositionGroup {
  position: string
  marks: ProgressPositionMark[]
}

export interface ProgressPositions {
  model_id: number | null
  model_version: string | null
  groups: ProgressPositionGroup[]
  unmatched: ProgressPositionMark[] // marks with no BIM position data — never silently dropped
}

export interface BimMatchResult {
  model_id: number | null
  model_version: string | null
  // highest upload number ("v.n", was "อัปโหลดครั้งที่ n") among the zone's ACTIVE dispatches (2026-10-26)
  bom_version?: string | null
  matches: { assembly_id: number; mark: string; global_ids: string[] }[]
}

// Partial update — omitted fields stay unchanged, explicit null clears a
// date. Percents clamp server-side to 0..100, pcs to the assembly's qty.
export interface UpdateAssemblyProgressPayload extends Partial<StageFields> {
  fab_plan_finish_date?: string | null
  fab_actual_finish_date?: string | null
  plan_load_date?: string | null
  actual_load_date?: string | null
  loaded_pcs?: number
  erected_pcs?: number
  erection_plan_finish_date?: string | null
  erection_actual_finish_date?: string | null
  payment_status?: PaymentStatus
}

// Bulk applies ONE payload to rows whose qty differ — loaded_pcs/erected_pcs
// still take a raw pcs count, same as a single row; the backend clamps each
// row independently to its own qty rather than sharing one flat cap.
export type BulkUpdateAssemblyProgressPayload = UpdateAssemblyProgressPayload

export async function getProgressOverview(projectCode: string): Promise<ProgressOverview> {
  return (await apiClient.get(`/projects/${projectCode}/progress/overview`)).data
}

export async function getProgressZoneRows(projectCode: string, zoneId: number): Promise<ProgressZoneRow[]> {
  return (await apiClient.get(`/projects/${projectCode}/progress/zones/${zoneId}`)).data
}

export async function getProgressBimMatch(projectCode: string, zoneId: number): Promise<BimMatchResult> {
  return (await apiClient.get(`/projects/${projectCode}/progress/zones/${zoneId}/bim-match`)).data
}

// Project-wide variants — every zone's assemblies combined, for the Overview
// tab's whole-project 3D view + isolate-by-status.
export async function getProgressProjectRows(projectCode: string): Promise<ProgressZoneRow[]> {
  return (await apiClient.get(`/projects/${projectCode}/progress/rows`)).data
}

export async function getProgressProjectBimMatch(projectCode: string): Promise<BimMatchResult> {
  return (await apiClient.get(`/projects/${projectCode}/progress/bim-match`)).data
}

export async function getProgressPositions(projectCode: string): Promise<ProgressPositions> {
  return (await apiClient.get(`/projects/${projectCode}/progress/positions`)).data
}

export async function updateAssemblyProgress(
  projectCode: string,
  assemblyId: number,
  payload: UpdateAssemblyProgressPayload,
): Promise<ProgressZoneRow> {
  return (await apiClient.patch(`/projects/${projectCode}/progress/assemblies/${assemblyId}`, payload)).data
}

// Soft-deletes a Pending BOM (placeholder) assembly the user doesn't need —
// 404s if the assembly isn't a placeholder-dispatch assembly in this project.
export async function deletePlaceholderAssembly(projectCode: string, assemblyId: number): Promise<{ deleted: boolean }> {
  return (await apiClient.delete(`/projects/${projectCode}/progress/assemblies/${assemblyId}`)).data
}

export interface DeletedPlaceholderAssembly {
  assembly_id: number
  mark: string
  deleted_at: string
}

// Placeholder assemblies a user deleted (restorable) — excludes ones
// deactivated by BOM reconciliation, which are never restorable.
export async function getDeletedPlaceholderAssemblies(projectCode: string): Promise<DeletedPlaceholderAssembly[]> {
  return (await apiClient.get(`/projects/${projectCode}/progress/assemblies/deleted`)).data
}

// Restores a user-deleted placeholder assembly — 404s if it was not
// user-deleted (e.g. it was reconciled into real BOM instead).
export async function restorePlaceholderAssembly(projectCode: string, assemblyId: number): Promise<{ restored: boolean }> {
  return (await apiClient.post(`/projects/${projectCode}/progress/assemblies/${assemblyId}/restore`)).data
}

// Applies the same field values to many assemblies at once (bulk row
// selection) — one request, one backend transaction, not N sequential PATCHes.
export async function bulkUpdateAssemblyProgress(
  projectCode: string,
  assemblyIds: number[],
  payload: BulkUpdateAssemblyProgressPayload,
): Promise<{ updated: number }> {
  return (await apiClient.patch(`/projects/${projectCode}/progress/assemblies/bulk`, { assembly_ids: assemblyIds, ...payload })).data
}

// Field-level diff shape shared by the History batch detail view — `field`
// is intentionally `string` here (not the backend's stricter AuditableField
// union): this is a display-only shape, no reason to duplicate that union
// across the API boundary.
export interface ProgressImportChange { zone: string; mark: string; field: string; old: unknown; new: unknown }

// Blob download — apiClient's Bearer-token interceptor is the only auth
// path in this app, so a plain <a href> to the endpoint wouldn't carry it;
// this fetches authenticated, then hands the caller a blob + filename to
// trigger the actual browser download (URL.createObjectURL + a synthetic
// <a download> click).
export async function exportProgress(projectCode: string): Promise<{ blob: Blob; filename: string }> {
  const res = await apiClient.get(`/projects/${projectCode}/progress/export`, { responseType: 'blob' })
  const disposition: string = res.headers['content-disposition'] ?? ''
  const match = /filename="?([^"]+)"?/.exec(disposition)
  return { blob: res.data, filename: match?.[1] ?? `${projectCode}_progress.xlsx` }
}

// Change History — every write to progress (manual edit, bulk edit,
// import, rollback) is logged as a batch of field-level entries; any batch
// can be rolled back. See ProgressDiffTable for the shared diff-rendering
// component used by both the import review modal and this history view.
export interface ProgressHistoryBatch {
  id: number
  source: 'manual_edit' | 'bulk_edit' | 'import' | 'rollback'
  fileName: string | null
  rolledBackBatchId: number | null
  createdBy: string
  createdAt: string
  affectedAssemblyCount: number
  rolledBack: boolean
}
export interface ProgressHistoryBatchDetail extends ProgressHistoryBatch {
  changes: ProgressImportChange[]
}
export interface ProgressRollbackConflict { mark: string; field: string; changedBy: string; changedAt: string }
export interface ProgressRollbackResult { conflicts: ProgressRollbackConflict[]; newBatchId: number | null }

export async function getProgressHistory(projectCode: string): Promise<ProgressHistoryBatch[]> {
  return (await apiClient.get(`/projects/${projectCode}/progress/history`)).data
}

export async function getProgressHistoryBatch(projectCode: string, batchId: number): Promise<ProgressHistoryBatchDetail> {
  return (await apiClient.get(`/projects/${projectCode}/progress/history/${batchId}`)).data
}

export async function rollbackProgressBatch(projectCode: string, batchId: number, force: boolean): Promise<ProgressRollbackResult> {
  return (await apiClient.post(`/projects/${projectCode}/progress/history/${batchId}/rollback`, {}, {
    params: force ? { force: 'true' } : undefined,
  })).data
}

// Excel import (restored 2026-12-03) — only a file exported from this page.
export interface ProgressImportSkip { zone: string; mark: string; field: string; rawValue: unknown; reason: string }
export interface ProgressImportUnmatched { zone: string; mark: string }
export interface ProgressImportDuplicate { zone: string; mark: string; rows: number[] }
export interface ProgressImportMismatch { zone: string; mark: string; column: string; fileValue: unknown; systemValue: unknown }
export interface ProgressImportComputedEdit { zone: string; mark: string; column: string; fileValue: unknown; systemValue: number | null; editInstead: string }
export interface ProgressImportResult {
  changes: ProgressImportChange[]
  skippedCells: ProgressImportSkip[]
  // Blocking — Apply stays disabled while any of these is non-empty.
  unknownSheets: string[] // sheet name matches no zone
  outOfRangeCells: ProgressImportSkip[] // % or pcs outside its range
  unmatchedMarks: ProgressImportUnmatched[] // mark not in that zone
  duplicateMarks: ProgressImportDuplicate[] // same mark on several rows
  mismatchedCells: ProgressImportMismatch[] // read-only cell differs from the system
  // Not blocking — a computed cell typed over; it is never imported.
  computedEdits?: ProgressImportComputedEdit[]
}

function importForm(file: File) {
  const formData = new FormData()
  formData.append('file', file)
  return formData
}

export async function previewProgressImport(projectCode: string, file: File): Promise<ProgressImportResult> {
  return (await apiClient.post(`/projects/${projectCode}/progress/import/preview`, importForm(file), {
    headers: { 'Content-Type': 'multipart/form-data' },
  })).data
}

export async function confirmProgressImport(projectCode: string, file: File): Promise<{ batchId: number | null; updated: number }> {
  return (await apiClient.post(`/projects/${projectCode}/progress/import/confirm`, importForm(file), {
    headers: { 'Content-Type': 'multipart/form-data' },
  })).data
}
