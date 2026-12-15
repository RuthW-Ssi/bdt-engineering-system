import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import {
  getProgressOverview, getProgressZoneRows, getProgressBimMatch, getProgressProjectRows, getProgressProjectBimMatch,
  getProgressPositions, updateAssemblyProgress, bulkUpdateAssemblyProgress, deletePlaceholderAssembly,
  getDeletedPlaceholderAssemblies, restorePlaceholderAssembly,
  getProgressHistory, getProgressHistoryBatch, getAssemblyProgressHistory, getProgressHistoryUsers, rollbackProgressBatch,
  previewProgressImport, confirmProgressImport,
  getProgressStages, previewProgressPreset, applyProgressPreset, getFabStageHistory,
  getProgressPresets, createProgressPreset, updateProgressPreset, deleteProgressPreset, previewProgressPresetUpdate,
} from '../api/projectProgress'
import type { ProgressHistoryFilters, UpdateAssemblyProgressPayload, BulkUpdateAssemblyProgressPayload, ProgressPresetInput } from '../api/projectProgress'
import { useEffect, useSyncExternalStore } from 'react'
import { setStageLabels, subscribeStageLabels, stageLabelsVersion } from '../lib/fabStageLabels'

export function useProgressOverview(projectCode: string | undefined) {
  return useQuery({
    queryKey: ['project-progress', 'overview', projectCode],
    queryFn: () => getProgressOverview(projectCode!),
    enabled: !!projectCode,
  })
}

export function useProgressZoneRows(projectCode: string | undefined, zoneId: number | null) {
  return useQuery({
    queryKey: ['project-progress', 'zone', projectCode, zoneId],
    queryFn: () => getProgressZoneRows(projectCode!, zoneId!),
    enabled: !!projectCode && zoneId != null,
  })
}

// The match map only changes when a BIM model or BOM dispatch is uploaded —
// no need to refetch alongside every progress edit.
export function useProgressBimMatch(projectCode: string | undefined, zoneId: number | null) {
  return useQuery({
    queryKey: ['project-progress', 'bim-match', projectCode, zoneId],
    queryFn: () => getProgressBimMatch(projectCode!, zoneId!),
    enabled: !!projectCode && zoneId != null,
    staleTime: 5 * 60 * 1000,
  })
}

// Project-wide variants — Overview tab's whole-project 3D view + isolate.
export function useProgressProjectRows(projectCode: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['project-progress', 'project-rows', projectCode],
    queryFn: () => getProgressProjectRows(projectCode!),
    enabled: !!projectCode && enabled,
  })
}

export function useProgressProjectBimMatch(projectCode: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['project-progress', 'project-bim-match', projectCode],
    queryFn: () => getProgressProjectBimMatch(projectCode!),
    enabled: !!projectCode && enabled,
    staleTime: 5 * 60 * 1000,
  })
}

// Overview's Zone/Position toggle — only fetched once the user actually
// switches to the Position view, same lazy pattern as the BIM match hooks.
export function useProgressPositions(projectCode: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['project-progress', 'positions', projectCode],
    queryFn: () => getProgressPositions(projectCode!),
    enabled: !!projectCode && enabled,
  })
}

export function useUpdateAssemblyProgress(projectCode: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ assemblyId, payload }: { assemblyId: number; payload: UpdateAssemblyProgressPayload }) =>
      updateAssemblyProgress(projectCode!, assemblyId, payload),
    onSuccess: () => {
      // Zone rows + overview + project-wide rows all derive from the same
      // table — refresh all three.
      qc.invalidateQueries({ queryKey: ['project-progress', 'zone', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'overview', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'project-rows', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'history', projectCode] })
    },
    meta: { showGlobalErrorToast: true },
  })
}

export function useBulkUpdateAssemblyProgress(projectCode: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ assemblyIds, payload }: { assemblyIds: number[]; payload: BulkUpdateAssemblyProgressPayload }) =>
      bulkUpdateAssemblyProgress(projectCode!, assemblyIds, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['project-progress', 'zone', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'overview', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'project-rows', projectCode] })
    },
    meta: { showGlobalErrorToast: true },
  })
}

export function useDeletePlaceholderAssembly(projectCode: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (assemblyId: number) => deletePlaceholderAssembly(projectCode!, assemblyId),
    onSuccess: () => {
      // Same invalidation set as any other progress-affecting write — the
      // deleted assembly disappears from zone rows, and the placeholder
      // zone's own assembly_count (which drives the hide-when-empty tab
      // guard) lives in overview/project-rows too. Also refresh the
      // deleted-assemblies list — this write is exactly what populates it.
      qc.invalidateQueries({ queryKey: ['project-progress', 'zone', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'overview', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'project-rows', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'deleted-assemblies', projectCode] })
      toast.success('Assembly deleted')
    },
    meta: { showGlobalErrorToast: true },
  })
}

export function useDeletedPlaceholderAssemblies(projectCode: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['project-progress', 'deleted-assemblies', projectCode],
    queryFn: () => getDeletedPlaceholderAssemblies(projectCode!),
    // Lazy — only fetched once the user actually expands the "Deleted"
    // section, same pattern as the BIM match / positions hooks above.
    enabled: !!projectCode && enabled,
  })
}

export function useRestorePlaceholderAssembly(projectCode: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (assemblyId: number) => restorePlaceholderAssembly(projectCode!, assemblyId),
    onSuccess: () => {
      // Mirror of useDeletePlaceholderAssembly's invalidation set — the
      // restored assembly reappears in zone rows/overview, and disappears
      // from the deleted-assemblies list.
      qc.invalidateQueries({ queryKey: ['project-progress', 'zone', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'overview', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'project-rows', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'deleted-assemblies', projectCode] })
      toast.success('Assembly restored')
    },
    meta: { showGlobalErrorToast: true },
  })
}

export function useProgressHistoryUsers(projectCode: string | undefined) {
  return useQuery({
    queryKey: ['project-progress', 'history-users', projectCode],
    queryFn: () => getProgressHistoryUsers(projectCode!),
    enabled: !!projectCode,
  })
}

export function useProgressHistory(projectCode: string | undefined, filters?: ProgressHistoryFilters) {
  return useQuery({
    queryKey: ['project-progress', 'history', projectCode, 'list', filters ?? null],
    queryFn: () => getProgressHistory(projectCode!, filters),
    enabled: !!projectCode,
  })
}

export function useAssemblyProgressHistory(projectCode: string | undefined, assemblyId: number | null, enabled: boolean, filters?: ProgressHistoryFilters) {
  return useQuery({
    queryKey: ['project-progress', 'history', projectCode, 'assembly', assemblyId, filters ?? null],
    queryFn: () => getAssemblyProgressHistory(projectCode!, assemblyId!, filters),
    enabled: !!projectCode && assemblyId != null && enabled,
  })
}

export function useProgressHistoryBatch(projectCode: string | undefined, batchId: number | null) {
  return useQuery({
    queryKey: ['project-progress', 'history', projectCode, batchId],
    queryFn: () => getProgressHistoryBatch(projectCode!, batchId!),
    enabled: !!projectCode && batchId != null,
  })
}

// No showGlobalErrorToast — a "conflicts" response is a normal (200) result
// the caller inspects and renders as a confirm dialog, not an HTTP error.
export function useRollbackProgressBatch(projectCode: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ batchId, force }: { batchId: number; force: boolean }) => rollbackProgressBatch(projectCode!, batchId, force),
    onSuccess: (result) => {
      if (result.newBatchId == null && result.conflicts.length) return // conflict-only response, nothing changed yet
      qc.invalidateQueries({ queryKey: ['project-progress', 'zone', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'overview', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'project-rows', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'history', projectCode] })
    },
  })
}

// No global error toast — a rejected file (wrong project, old export,
// department not allowed) carries a specific message the import modal shows
// inline instead.
export function usePreviewProgressImport(projectCode: string | undefined) {
  return useMutation({
    mutationFn: (file: File) => previewProgressImport(projectCode!, file),
  })
}

export function useConfirmProgressImport(projectCode: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (file: File) => confirmProgressImport(projectCode!, file),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['project-progress', 'zone', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'overview', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'project-rows', projectCode] })
      qc.invalidateQueries({ queryKey: ['project-progress', 'history', projectCode] })
    },
  })
}

// The project's phases and stages — also fills the label registry that forms,
// the diff table, History and the import preview read stage / date names from,
// and gives the forms each phase's `can_edit` for the signed-in user.
export function useProgressStages(projectCode: string | undefined) {
  const q = useQuery({ queryKey: ['progress-stages', projectCode], queryFn: () => getProgressStages(projectCode!), enabled: !!projectCode })
  useEffect(() => { if (q.data) setStageLabels(q.data.phases) }, [q.data])
  return q
}

// For any component that shows progress field names: re-renders once the
// stage names arrive (the page loads them with useProgressStages).
export function useStageLabels() {
  useSyncExternalStore(subscribeStageLabels, stageLabelsVersion)
}

export function usePreviewFabPreset(projectCode: string | undefined) {
  return useMutation({ mutationFn: (presetId: number) => previewProgressPreset(projectCode!, presetId) })
}

export function useApplyFabPreset(projectCode: string | undefined) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (presetId: number) => applyProgressPreset(projectCode!, presetId),
    onSuccess: () => {
      // Stage names, weights and every fab % change with the config.
      qc.invalidateQueries({ queryKey: ['progress-stages', projectCode] })
      qc.invalidateQueries({ queryKey: ['fab-stage-history', projectCode] })
      qc.invalidateQueries({ queryKey: ['fab-presets'] })
      qc.invalidateQueries({ queryKey: ['project-progress'] })
    },
    meta: { showGlobalErrorToast: true },
  })
}

export function useFabStageHistory(projectCode: string | undefined) {
  return useQuery({ queryKey: ['fab-stage-history', projectCode], queryFn: () => getFabStageHistory(projectCode!), enabled: !!projectCode })
}

// Progress-stage presets — shared by every project.
export function useFabPresets() {
  return useQuery({ queryKey: ['fab-presets'], queryFn: getProgressPresets })
}

export function useSaveFabPreset() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, body }: { id?: number; body: ProgressPresetInput }) => (id != null ? updateProgressPreset(id, body) : createProgressPreset(body)),
    onSuccess: () => {
      // Saving a preset updates every project using it — their stages, history and fab % too.
      qc.invalidateQueries({ queryKey: ['fab-presets'] })
      qc.invalidateQueries({ queryKey: ['progress-stages'] })
      qc.invalidateQueries({ queryKey: ['fab-stage-history'] })
      qc.invalidateQueries({ queryKey: ['project-progress'] })
    },
    meta: { showGlobalErrorToast: true },
  })
}

export function usePreviewFabPresetUpdate() {
  return useMutation({ mutationFn: ({ id, body }: { id: number; body: ProgressPresetInput }) => previewProgressPresetUpdate(id, body) })
}

export function useDeleteFabPreset() {
  // Deleting a preset unlinks its projects — their "From preset …" line too.
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => deleteProgressPreset(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['fab-presets'] })
      qc.invalidateQueries({ queryKey: ['progress-stages'] })
    },
    meta: { showGlobalErrorToast: true },
  })
}
