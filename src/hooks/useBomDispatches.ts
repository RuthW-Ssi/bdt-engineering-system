import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { dispatchesApi } from '../api/dispatches'
import type { KeepChoice, ManualPartInput, RevEdit, RevReviewDto, UploadPreviewDto, RenamePairInput } from '../api/dispatches'

export function useDispatches(params?: Parameters<typeof dispatchesApi.list>[0]) {
  return useQuery({
    queryKey: ['dispatches', params],
    queryFn: () => dispatchesApi.list(params),
  })
}

export function useDispatchDetail(id: number | undefined, opts?: { skipGlobalErrorToast?: boolean }) {
  return useQuery({
    queryKey: ['dispatch', id],
    queryFn: () => dispatchesApi.get(id!),
    enabled: !!id,
    meta: { skipGlobalErrorToast: opts?.skipGlobalErrorToast },
  })
}

export function useDispatchDiff(id: number | undefined) {
  return useQuery({
    queryKey: ['dispatch-diff', id],
    queryFn: () => dispatchesApi.getDiff(id!),
    enabled: !!id,
    staleTime: 60_000,
    meta: { skipGlobalErrorToast: true },
  })
}

export function useDispatchDiffBimModels(
  id: number | undefined,
  opts?: { oldModelId?: number; newModelId?: number },
) {
  return useQuery({
    queryKey: ['dispatch-diff-bim-models', id, opts?.oldModelId ?? null, opts?.newModelId ?? null],
    queryFn: () => dispatchesApi.getDiffBimModels(id!, opts),
    enabled: !!id,
    staleTime: 60_000,
    meta: { skipGlobalErrorToast: true },
  })
}

export function useZoneUploadMode(projectId: number | null, zoneId: number | null, subZoneId: number | null = null) {
  return useQuery({
    queryKey: ['zone-upload-mode', projectId, zoneId, subZoneId],
    queryFn: () => dispatchesApi.getZoneUploadMode(projectId!, zoneId!, subZoneId),
    enabled: !!projectId && !!zoneId,
    staleTime: 30_000,
  })
}

export function useMarkRevHistory(assemblyId: number | undefined) {
  return useQuery({
    queryKey: ['mark-rev-history', assemblyId],
    queryFn: () => dispatchesApi.getMarkRevHistory(assemblyId!),
    enabled: !!assemblyId,
  })
}

// ── BOM mark/part rename pairing ────────────────────────────────
export function useRenameCandidates(id: number | undefined) {
  return useQuery({
    queryKey: ['rename-candidates', id],
    queryFn: () => dispatchesApi.getRenameCandidates(id!),
    enabled: !!id,
    meta: { skipGlobalErrorToast: true },
  })
}

export function useDispatchRenames(id: number | undefined) {
  return useQuery({
    queryKey: ['dispatch-renames', id],
    queryFn: () => dispatchesApi.getRenames(id!),
    enabled: !!id,
    meta: { skipGlobalErrorToast: true },
  })
}

function useRenameInvalidate(id: number) {
  const qc = useQueryClient()
  return () => {
    for (const k of ['rename-candidates', 'dispatch-renames', 'dispatch-diff', 'dispatch']) {
      qc.invalidateQueries({ queryKey: [k, id] })
    }
    // a pair / undo also changes what other pages show (final review): MO BOM
    // compare + drawing notice ('mo'), WO version status / Visual ('wo'),
    // carried paint ('paint-config', 'mbom'), progress ('project-progress') and
    // a mark's Rev history ('mark-rev-history' — a pair / undo can move a rev)
    for (const k of ['mo', 'wo', 'paint-config', 'mbom', 'project-progress', 'mark-rev-history']) {
      qc.invalidateQueries({ queryKey: [k] })
    }
  }
}

export function useSaveRenames(id: number) {
  const invalidate = useRenameInvalidate(id)
  return useMutation({
    mutationFn: (renames: RenamePairInput[]) => dispatchesApi.saveRenames(id, renames),
    onSuccess: invalidate,
  })
}

export function useUndoRename(id: number) {
  const invalidate = useRenameInvalidate(id)
  return useMutation({
    mutationFn: (renameId: number) => dispatchesApi.undoRename(id, renameId),
    onSuccess: invalidate,
  })
}

function useUploadBom() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      formData,
      onProgress,
    }: {
      formData: FormData
      onProgress?: (pct: number) => void
    }) => dispatchesApi.upload(formData, onProgress),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['dispatches'] }),
  })
}

function usePreviewBomUpload() {
  return useMutation({
    mutationFn: (formData: FormData) => dispatchesApi.previewUpload(formData),
  })
}

function buildPreviewFormData(formData: FormData): FormData {
  const preview = new FormData()
  // the review compares with the zone's current BOM, using NC-merged parts (2026-10-26)
  for (const k of ['project_id', 'zone_id', 'sub_zone_id', 'upload_mode']) {
    const v = formData.get(k)
    if (v != null) preview.append(k, v)
  }
  for (const k of ['bom_files', 'doc_types', 'nc_files', 'manual_parts']) for (const v of formData.getAll(k)) preview.append(k, v)
  return preview
}

/** preview → (junction mismatch?) → (Rev review?) → upload with the confirmed revs. */
export function useUploadBomWithPreview() {
  const uploadMutation = useUploadBom()
  const previewMutation = usePreviewBomUpload()
  const [pendingMismatch, setPendingMismatch] = useState<UploadPreviewDto | null>(null)
  const [pendingReview, setPendingReview] = useState<RevReviewDto | null>(null)
  const pending = useRef<{ formData: FormData; onProgress?: (pct: number) => void; review: RevReviewDto } | null>(null)

  function clear() {
    pending.current = null
    setPendingMismatch(null)
    setPendingReview(null)
  }

  async function save(revs: RevEdit[], renames: RenamePairInput[] = [], keep?: KeepChoice) {
    const p = pending.current!
    const fd = new FormData()
    for (const [k, v] of p.formData.entries()) fd.append(k, v)
    fd.append('revs', JSON.stringify(revs))
    if (renames.length) fd.append('renames', JSON.stringify(renames))
    if (keep && (keep.assemblies.length || keep.parts.length)) fd.append('keep', JSON.stringify(keep))
    fd.append('base_dispatch_id', p.review.base_dispatch_id == null ? 'null' : String(p.review.base_dispatch_id))
    let res
    try {
      res = await uploadMutation.mutateAsync({ formData: fd, onProgress: p.onProgress })
    } catch (err) {
      // 409 = someone uploaded this zone meanwhile: the review is stale and a retry
      // would 409 again — close it so the user re-uploads, as the message says.
      if ((err as { response?: { status?: number } } | null)?.response?.status === 409) clear()
      throw err
    }
    clear() // after success; any other failed save keeps the review open to retry or cancel
    return res
  }

  function next() {
    const review = pending.current!.review
    // a parts-only removal asks too (2026-12-10; it used to save without asking)
    // parts that need NC and have none are listed too (2026-12-10, BDT-D-01: saving without NC is allowed, never silent)
    if (review.rows.length > 0 || review.dn_only_marks.length > 0 || (review.parts ?? []).some(p => p.kind === 'removed') || (review.nc_missing ?? []).length > 0 || (review.nc_warnings ?? []).length > 0) {
      setPendingReview(review)
      return null
    }
    return save([])
  }

  async function submit(formData: FormData, onProgress?: (pct: number) => void) {
    const result = await previewMutation.mutateAsync(buildPreviewFormData(formData))
    pending.current = { formData, onProgress, review: result.review }
    setPendingReview(null)
    if (result.unmatchedAssemblyMarks.length + result.unmatchedPartMarks.length > 0) {
      setPendingMismatch(result)
      return null
    }
    setPendingMismatch(null)
    return next()
  }

  /** Enter parts manually (2026-12-10): preview again with the rows. Still blocked → the modal again; a 400 throws (the
   *  caller toasts and keeps the dialog open with its edits); clean → the rows ride along with the upload. */
  async function submitManual(rows: ManualPartInput[]) {
    const p = pending.current
    if (!p) return null
    const json = JSON.stringify(rows)
    const fd = buildPreviewFormData(p.formData)
    fd.set('manual_parts', json)
    const result = await previewMutation.mutateAsync(fd)
    pending.current = { ...p, review: result.review }
    if (result.unmatchedAssemblyMarks.length + result.unmatchedPartMarks.length > 0) {
      setPendingMismatch(result)
      return null
    }
    p.formData.set('manual_parts', json)
    setPendingMismatch(null)
    return next()
  }

  /** `renames`: missing marks the user said were renamed (2026-11-23) — sent with the
   *  upload, which pairs them before the MO sync (QA-05, 2026-11-30: one "renamed" in
   *  MO History instead of "removed" then "renamed"). A failed pairing never fails the upload. */
  async function confirmReview(revs: RevEdit[], renames: RenamePairInput[] = [], keep?: KeepChoice) {
    if (!pending.current) return null
    const res = await save(revs, renames, keep)
    if (!renames.length || !res) return res
    if (res.renames_saved === false) {
      toast.warning('บันทึก BOM แล้ว แต่จับคู่ชื่อไม่สำเร็จ — จับคู่ได้ในหน้าถัดไป หรือที่หน้า BOM version')
      return { ...res, renamesSaved: false }
    }
    return { ...res, renamesSaved: true }
  }

  return { submit, submitManual, confirmReview, cancel: clear, pendingMismatch, pendingReview, isPreviewing: previewMutation.isPending, uploadMutation }
}

// ── Upload NC later (2026-12-10, wiki features/bom-nc-later-plan) ──
export function usePreviewNc() {
  return useMutation({ mutationFn: (formData: FormData) => dispatchesApi.previewNc(formData) })
}

export function useSaveNc() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ formData, onProgress }: { formData: FormData; onProgress?: (pct: number) => void }) => dispatchesApi.saveNc(formData, onProgress),
    // same version, no new dispatch: refresh the BOM page (NC chip, part data) and what reads bom_part.qty
    onSuccess: () => { for (const k of ['dispatch', 'dispatches', 'mo', 'mbom']) qc.invalidateQueries({ queryKey: [k] }) },
  })
}
