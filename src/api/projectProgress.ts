import { apiClient } from './client'

// A row's overall status: not started, in a phase (the furthest one with
// progress, status_phase_id) or done (every active phase at 100%). Shade encodes
// in-progress (light) vs phase-complete-and-waiting (dark) for the 3D view.
export type ProgressStatus = 'notstart' | 'progress' | 'done'
type ProgressShade = 'light' | 'dark'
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
export type PhaseDateKey = `phase:${number}:plan` | `phase:${number}:actual`
export const isPhaseDateKey = (k: string): k is PhaseDateKey => /^phase:[1-9]\d*:(plan|actual)$/.test(k)
// A stage value: percent / pcs / kg as a number, a status stage as its value text.
type StageFields = { [stage: StageKey]: number | string }
type PhaseDateFields = { [key: PhaseDateKey]: string | null }

export type InputType = 'pct' | 'pcs' | 'kg' | 'status'
export interface ProgressStageDef {
  id: number; name: string; input_type: InputType; weight: number; seq: number; active: boolean
  status_values: string[]; status_done: string | null; legacy_key: string | null
}
export interface ProgressPhaseDef {
  id: number; name: string; seq: number; active: boolean; has_dates: boolean
  departments: string[]; legacy_key: string | null
  color: string // #RRGGBB — the phase's colour in 3D, chips and pills
  can_edit: boolean // the caller may edit this phase's values and dates (admin, BCD or a listed department)
  stages: ProgressStageDef[]
}
export interface ProgressStagesResponse {
  // The preset the config came from; changed_since_applied = the preset was edited after it was applied.
  preset: { id: number; name: string; changed_since_applied: boolean } | null
  phases: ProgressPhaseDef[]
  can_edit_config: boolean
}
export interface FabStageChange { id: number; action: string; phase: string | null; stage: string | null; old: string | null; new: string | null; by: string; at: string }
export interface ProgressDrop { phase: string; mark: string; zone: string; from: number; to: number }
export interface ProgressStagesPreview { dropping: ProgressDrop[] }

export async function getProgressStages(projectCode: string): Promise<ProgressStagesResponse> {
  return (await apiClient.get(`/projects/${projectCode}/progress-stages`)).data
}
// A project's phases and stages change only by applying a preset.
export async function previewProgressPreset(projectCode: string, presetId: number): Promise<ProgressStagesPreview> {
  return (await apiClient.post(`/projects/${projectCode}/progress-stages/preview`, { preset_id: presetId })).data
}
export async function applyProgressPreset(projectCode: string, presetId: number): Promise<ProgressStagesResponse> {
  return (await apiClient.post(`/projects/${projectCode}/progress-stages/apply-preset`, { preset_id: presetId })).data
}
export async function getFabStageHistory(projectCode: string): Promise<FabStageChange[]> {
  return (await apiClient.get(`/projects/${projectCode}/progress-stages/history`)).data
}

export interface PresetStage { name: string; input_type: InputType; weight: number; seq: number; status_values: string[]; status_done: string | null }
export interface PresetPhase { name: string; seq: number; has_dates: boolean; departments: string[]; legacy_key: string | null; color: string; stages: PresetStage[] }
// `projects` = codes of the projects using this preset; saving the preset updates them all.
export interface ProgressPreset { id: number; name: string; phases: PresetPhase[]; used_by: number; projects: string[] }
export interface PresetUpdatePreview {
  projects: {
    code: string; dropping: ProgressDrop[]
    phases_added: string[]; phases_removed: string[]; stages_added: string[]; stages_hidden: string[]
  }[]
}
export interface ProgressPresetsResponse { presets: ProgressPreset[]; can_edit: boolean }
// `from` = the phase / stage name before this edit (a rename keeps each project's values).
export interface PresetInputStage { name: string; input_type: InputType; weight: number; status_values: string[]; status_done: string | null; from?: string }
export interface PresetInputPhase { name: string; has_dates: boolean; departments: string[]; legacy_key: string | null; color: string; from?: string; stages: PresetInputStage[] }
export interface ProgressPresetInput { name: string; phases: PresetInputPhase[] }

export async function getProgressPresets(): Promise<ProgressPresetsResponse> {
  return (await apiClient.get('/progress-presets')).data
}
export async function createProgressPreset(body: ProgressPresetInput): Promise<ProgressPreset> {
  return (await apiClient.post('/progress-presets', body)).data
}
export async function previewProgressPresetUpdate(id: number, body: ProgressPresetInput): Promise<PresetUpdatePreview> {
  return (await apiClient.post(`/progress-presets/${id}/preview`, body)).data
}
export async function updateProgressPreset(id: number, body: ProgressPresetInput): Promise<ProgressPreset> {
  return (await apiClient.put(`/progress-presets/${id}`, body)).data
}
export async function deleteProgressPreset(id: number): Promise<{ deleted: true }> {
  return (await apiClient.delete(`/progress-presets/${id}`)).data
}

export interface ProgressZoneRow extends StageFields, PhaseDateFields {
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
  // Each active phase's % for this mark (2dp); a phase with no active stages is absent.
  // null = the phase has a kg stage and this mark has no weight yet (its % waits for the BOM weight).
  phase_pct: Record<number, number | null>
  // Stored kg above the mark's weight, per stage id: how many kg over (kept as typed, for BCD to fix).
  kg_over: Record<number, number>
  // Independent per-phase pass/shade (phase id) — feeds the filter pills; a phase is passed once its % is above 0.
  phases: Record<number, PhaseState>
  status: ProgressStatus
  status_phase_id: number | null
  shade: ProgressShade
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

export interface ProgressPhaseRollup {
  phase_id: number
  pct: number
  basis: 'pcs' | 'weight'
  // kg stored on marks still waiting for a BOM weight (incl. BIM placeholder marks); kg phases only, only when > 0.
  held_kg?: number
  held_by_stage?: { stage_id: number; kg: number }[]
  // Only phases with dates. Scoped to whatever this rollup covers — a zone entry's
  // breakdown only counts that zone's assemblies, the project `total` covers all of them.
  plan_breakdown?: PlanDateBucket[]
}

export interface ProgressRollupTotals {
  assembly_count: number
  total_weight_kg: number
  total_qty: number
  kg_over_count?: number // marks whose stored kg is above their weight (absent for customers)
  phases: ProgressPhaseRollup[]
  // Equal average of the phases with plan / actual dates on; null when none has.
  combined_pct: number | null
  buckets: ProgressBuckets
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
  phase_id: number
  window_start: string | null // YYYY-MM-DD
  window_end: string | null
  total_days: number | null
  elapsed_days: number | null
  plan_pct: number | null
  actual_pct: number
}

export interface ScheduleProgress {
  phases: PhaseSchedule[] // one per active phase with dates, in phase order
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
  phase_pct: Record<number, number | null> | null
  status: ProgressStatus | null
  status_phase_id: number | null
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
export interface UpdateAssemblyProgressPayload extends Partial<StageFields>, Partial<PhaseDateFields> {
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
export interface ProgressImportChange { zone: string; mark: string; field: string; old: unknown; new: unknown; label?: string | null; unit?: string | null }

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

// Optional history filters (also kept in the History page URL).
export interface ProgressHistoryFilters { phase_ids?: number[]; user_id?: number | null; from?: string; to?: string }
const historyParams = (f?: ProgressHistoryFilters) => ({
  phase_ids: f?.phase_ids?.length ? f.phase_ids.join(',') : undefined,
  user_id: f?.user_id ?? undefined, from: f?.from || undefined, to: f?.to || undefined,
})

export async function getProgressHistory(projectCode: string, filters?: ProgressHistoryFilters): Promise<ProgressHistoryBatch[]> {
  return (await apiClient.get(`/projects/${projectCode}/progress/history`, { params: historyParams(filters) })).data
}

export async function getProgressHistoryUsers(projectCode: string): Promise<{ id: number; name: string }[]> {
  return (await apiClient.get(`/projects/${projectCode}/progress/history-users`)).data
}

export async function getProgressHistoryBatch(projectCode: string, batchId: number): Promise<ProgressHistoryBatchDetail> {
  return (await apiClient.get(`/projects/${projectCode}/progress/history/${batchId}`)).data
}

// One mark's own history (Progress page, per-mark history button).
export interface AssemblyHistoryBatch {
  batchId: number
  source: ProgressHistoryBatch['source']
  fileName: string | null
  rolledBackBatchId: number | null
  createdBy: string
  createdAt: string
  changes: { field: string; label: string | null; unit: string | null; old: string | null; new: string | null }[]
}

export async function getAssemblyProgressHistory(projectCode: string, assemblyId: number, filters?: ProgressHistoryFilters): Promise<AssemblyHistoryBatch[]> {
  return (await apiClient.get(`/projects/${projectCode}/progress/assemblies/${assemblyId}/history`, { params: historyParams(filters) })).data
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
