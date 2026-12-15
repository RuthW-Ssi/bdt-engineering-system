import { vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { dispatchesApi } from '../api/dispatches'
import type { UploadPreviewDto, RevReviewDto } from '../api/dispatches'
import { useUploadBomWithPreview, useSaveRenames, useUndoRename } from './useBomDispatches'

vi.mock('../api/dispatches', () => ({
  dispatchesApi: {
    previewUpload: vi.fn(),
    upload: vi.fn(),
    saveRenames: vi.fn(),
  },
}))
vi.mock('sonner', () => ({ toast: { warning: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

const mockedApi = vi.mocked(dispatchesApi)

const emptyReview: RevReviewDto = { base_dispatch_id: 7, has_dn: false, rows: [], dn_only_marks: [], dn_warnings: [] }
const cleanResult: UploadPreviewDto = { unmatchedAssemblyMarks: [], unmatchedPartMarks: [], manual_prefill: [], review: emptyReview }
const mismatchResult: UploadPreviewDto = { unmatchedAssemblyMarks: ['A9'], unmatchedPartMarks: [], manual_prefill: [], review: emptyReview }
const prefill = { part_mark: 'p10', slot: null, profile: 'PL10', grade: null, length_mm: null, weight_kg: 1.5, qty: 2, description: null, used_by: ['A1 ×1'], conflicts: [], nc_file: null }
const partsGap: UploadPreviewDto = { unmatchedAssemblyMarks: [], unmatchedPartMarks: ['p10'], manual_prefill: [prefill], review: emptyReview }
const manualRows = [{ part_mark: 'p10', profile: 'PL10', length_mm: 300, weight_kg: 1.5, qty: 2 }]
const reviewRow = { mark: 'B1', kind: 'changed' as const, prev_rev: 1, suggested_rev: 2, suggested_source: 'MANUAL' as const, dn_rev: null, dn_status: null, in_dn: false, warning: 'CHANGED_NO_REV_UP' as const, dn_cancelled_in_files: false, rename_hint: null, editable: true, diff: null, slot: null }
const reviewResult: UploadPreviewDto = { ...cleanResult, review: { ...emptyReview, rows: [reviewRow] } }

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
}

function makeFormData(): FormData {
  return new FormData()
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('useUploadBomWithPreview', () => {
  it('clean submit: preview finds no mismatch, upload proceeds directly', async () => {
    mockedApi.previewUpload.mockResolvedValue(cleanResult)
    mockedApi.upload.mockResolvedValue({} as never)

    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })

    await act(async () => {
      await result.current.submit(makeFormData())
    })

    expect(mockedApi.previewUpload).toHaveBeenCalledTimes(1)
    expect(mockedApi.upload).toHaveBeenCalledTimes(1)
    expect(result.current.pendingMismatch).toBeNull()
  })

  it('opens the review when only nc_missing is set (BDT-D-01): nothing is saved until the user confirms', async () => {
    mockedApi.previewUpload.mockResolvedValue({ ...cleanResult, review: { ...emptyReview, nc_missing: ['P1', 'P2'] } })
    mockedApi.upload.mockResolvedValue({} as never)
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    await act(async () => { await result.current.submit(makeFormData()) })
    expect(mockedApi.upload).not.toHaveBeenCalled()
    expect(result.current.pendingReview?.nc_missing).toEqual(['P1', 'P2'])
  })

  it('mismatch found: upload is held, pendingMismatch is set', async () => {
    mockedApi.previewUpload.mockResolvedValue(mismatchResult)
    mockedApi.upload.mockResolvedValue({} as never)

    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })

    await act(async () => {
      await result.current.submit(makeFormData())
    })

    expect(mockedApi.previewUpload).toHaveBeenCalledTimes(1)
    expect(mockedApi.upload).not.toHaveBeenCalled()
    expect(result.current.pendingMismatch).toEqual(mismatchResult)
  })

  it('there is no confirm() any more — a blocked upload cannot be forced through', () => {
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    expect('confirm' in result.current).toBe(false)
  })

  it('submitManual(): re-previews with manual_parts, then the upload carries the rows', async () => {
    mockedApi.previewUpload.mockResolvedValueOnce(partsGap).mockResolvedValueOnce(cleanResult)
    mockedApi.upload.mockResolvedValue({} as never)
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    const fd = makeFormData()
    fd.append('project_id', '1')
    await act(async () => { await result.current.submit(fd) })
    expect(result.current.pendingMismatch).toEqual(partsGap)

    await act(async () => { await result.current.submitManual(manualRows) })

    const previewFd = mockedApi.previewUpload.mock.calls[1][0] as FormData
    expect(JSON.parse(previewFd.get('manual_parts') as string)).toEqual(manualRows)
    expect(result.current.pendingMismatch).toBeNull()
    expect(mockedApi.upload).toHaveBeenCalledTimes(1)
    const uploadFd = mockedApi.upload.mock.calls[0][0] as FormData
    expect(JSON.parse(uploadFd.get('manual_parts') as string)).toEqual(manualRows)
  })

  it('submitManual(): still blocked → the modal again, nothing uploaded', async () => {
    mockedApi.previewUpload.mockResolvedValueOnce(partsGap).mockResolvedValueOnce(mismatchResult)
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    await act(async () => { await result.current.submit(makeFormData()) })
    await act(async () => { await result.current.submitManual(manualRows) })
    expect(result.current.pendingMismatch).toEqual(mismatchResult)
    expect(mockedApi.upload).not.toHaveBeenCalled()
  })

  it('submitManual(): a 400 rejects, the blocked state stays so the dialog keeps its edits', async () => {
    mockedApi.previewUpload.mockResolvedValueOnce(partsGap).mockRejectedValueOnce({ response: { status: 400 } })
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    await act(async () => { await result.current.submit(makeFormData()) })
    await act(async () => { await expect(result.current.submitManual(manualRows)).rejects.toBeDefined() })
    expect(result.current.pendingMismatch).toEqual(partsGap)
    expect(mockedApi.upload).not.toHaveBeenCalled()
  })

  it('submitManual(): a clean preview with review rows opens the review; cancel() forgets the rows', async () => {
    mockedApi.previewUpload.mockResolvedValueOnce(partsGap).mockResolvedValueOnce(reviewResult)
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    await act(async () => { await result.current.submit(makeFormData()) })
    await act(async () => { await result.current.submitManual(manualRows) })
    expect(result.current.pendingReview).not.toBeNull()
    expect(result.current.pendingMismatch).toBeNull()
    act(() => { result.current.cancel() })
    await act(async () => { expect(await result.current.submitManual(manualRows)).toBeNull() }) // nothing pending any more
    expect(mockedApi.previewUpload).toHaveBeenCalledTimes(2)
  })

  it('cancel(): clears pendingMismatch without ever uploading', async () => {
    mockedApi.previewUpload.mockResolvedValue(mismatchResult)
    mockedApi.upload.mockResolvedValue({} as never)

    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })

    await act(async () => {
      await result.current.submit(makeFormData())
    })
    expect(result.current.pendingMismatch).toEqual(mismatchResult)

    act(() => {
      result.current.cancel()
    })

    await waitFor(() => expect(result.current.pendingMismatch).toBeNull())
    expect(mockedApi.upload).not.toHaveBeenCalled()
  })

  it('regression (2026-07-06 bug): a clean resubmit after an earlier mismatch clears the stale pendingMismatch', async () => {
    mockedApi.upload.mockResolvedValue({} as never)

    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })

    // first submit: mismatch found, held
    mockedApi.previewUpload.mockResolvedValueOnce(mismatchResult)
    await act(async () => {
      await result.current.submit(makeFormData())
    })
    expect(result.current.pendingMismatch).toEqual(mismatchResult)

    // user edits the file set and resubmits — this time it's clean
    mockedApi.previewUpload.mockResolvedValueOnce(cleanResult)
    await act(async () => {
      await result.current.submit(makeFormData())
    })

    expect(result.current.pendingMismatch).toBeNull()
    expect(mockedApi.upload).toHaveBeenCalledTimes(1) // only the clean submit uploaded
  })

  it('review rows → upload is held and pendingReview is set; confirmReview sends revs + base_dispatch_id', async () => {
    mockedApi.previewUpload.mockResolvedValue(reviewResult)
    mockedApi.upload.mockResolvedValue({} as never)
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    const fd = new FormData()
    fd.append('zone_id', '2')
    await act(async () => { await result.current.submit(fd) })
    expect(mockedApi.upload).not.toHaveBeenCalled()
    expect(result.current.pendingReview).toEqual(reviewResult.review)
    await act(async () => { await result.current.confirmReview([{ mark: 'B1', rev: 3 }]) })
    const sent = mockedApi.upload.mock.calls[0][0] as FormData
    expect(sent.get('zone_id')).toBe('2')
    expect(sent.get('revs')).toBe('[{"mark":"B1","rev":3}]')
    expect(sent.get('base_dispatch_id')).toBe('7')
    expect(result.current.pendingReview).toBeNull()
  })

  // A missing mark renamed in the review rides along with the upload (2026-11-23);
  // QA-05 2026-11-30: in the same request, paired before the MO sync — no second call
  it('confirmReview with renames: sends them with the upload, no separate pairing call', async () => {
    mockedApi.previewUpload.mockResolvedValue(reviewResult)
    mockedApi.upload.mockResolvedValue({ id: 101, renames_saved: true } as never)
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    await act(async () => { await result.current.submit(new FormData()) })
    let res: unknown
    const pairs = [{ kind: 'ASSEMBLY' as const, from_mark: 'CO1', to_mark: 'CO1A' }, { kind: 'PART' as const, from_mark: 'w1', to_mark: 'w1b' }]
    await act(async () => { res = await result.current.confirmReview([], pairs) })
    const sent = mockedApi.upload.mock.calls[0][0] as FormData
    expect(JSON.parse(String(sent.get('renames')))).toEqual(pairs)
    expect(mockedApi.saveRenames).not.toHaveBeenCalled()
    expect(res).toMatchObject({ id: 101, renamesSaved: true })
  })

  it('no renames → no renames field on the upload', async () => {
    mockedApi.previewUpload.mockResolvedValue(reviewResult)
    mockedApi.upload.mockResolvedValue({ id: 103 } as never)
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    await act(async () => { await result.current.submit(new FormData()) })
    await act(async () => { await result.current.confirmReview([]) })
    expect((mockedApi.upload.mock.calls[0][0] as FormData).has('renames')).toBe(false)
  })

  it('keep: sent as JSON with the upload; nothing kept → no keep field', async () => {
    mockedApi.previewUpload.mockResolvedValue(reviewResult)
    mockedApi.upload.mockResolvedValue({ id: 104 } as never)
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    await act(async () => { await result.current.submit(new FormData()) })
    await act(async () => { await result.current.confirmReview([], [], { assemblies: ['RF1'], parts: ['p1'] }) })
    expect(JSON.parse(String((mockedApi.upload.mock.calls[0][0] as FormData).get('keep')))).toEqual({ assemblies: ['RF1'], parts: ['p1'] })
    mockedApi.previewUpload.mockResolvedValue(reviewResult)
    await act(async () => { await result.current.submit(new FormData()) })
    await act(async () => { await result.current.confirmReview([], [], { assemblies: [], parts: [] }) })
    expect((mockedApi.upload.mock.calls[1][0] as FormData).has('keep')).toBe(false)
  })

  it('parts-only removal (no mark rows) still opens the review instead of saving without asking', async () => {
    mockedApi.previewUpload.mockResolvedValue({ ...cleanResult, review: { ...emptyReview, parts: [{ mark: 'w1', kind: 'removed', slot: null, rename_hint: null, still_used: false }] } })
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    await act(async () => { await result.current.submit(new FormData()) })
    expect(mockedApi.upload).not.toHaveBeenCalled()
    expect(result.current.pendingReview?.parts).toHaveLength(1)
  })

  it('only added parts (nothing to decide) saves straight away as before', async () => {
    mockedApi.previewUpload.mockResolvedValue({ ...cleanResult, review: { ...emptyReview, parts: [{ mark: 'n1', kind: 'added', slot: null, rename_hint: null, still_used: false }] } })
    mockedApi.upload.mockResolvedValue({ id: 105 } as never)
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    await act(async () => { await result.current.submit(new FormData()) })
    expect(mockedApi.upload).toHaveBeenCalledTimes(1)
  })

  it('a failed pairing does not fail the upload — it says so and the post-save dialog can pair', async () => {
    mockedApi.previewUpload.mockResolvedValue(reviewResult)
    mockedApi.upload.mockResolvedValue({ id: 102, renames_saved: false } as never)
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    await act(async () => { await result.current.submit(new FormData()) })
    let res: unknown
    await act(async () => { res = await result.current.confirmReview([], [{ kind: 'ASSEMBLY', from_mark: 'CO1', to_mark: 'CO1A' }]) })
    expect(res).toMatchObject({ id: 102, renamesSaved: false })
  })

  // final review fix 4: a stale-preview 409 must not leave the review open (retrying would 409 forever)
  it('a 409 (someone uploaded meanwhile) on save clears the pending review so the user re-uploads', async () => {
    mockedApi.previewUpload.mockResolvedValue(reviewResult)
    mockedApi.upload.mockRejectedValue({ response: { status: 409, data: { message: 'stale' } } })
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    await act(async () => { await result.current.submit(new FormData()) })
    expect(result.current.pendingReview).toEqual(reviewResult.review)
    await act(async () => { await expect(result.current.confirmReview([{ mark: 'B1', rev: 3 }])).rejects.toBeTruthy() })
    expect(result.current.pendingReview).toBeNull()
  })

  it('any other failed save keeps the review open to retry or cancel', async () => {
    mockedApi.previewUpload.mockResolvedValue(reviewResult)
    mockedApi.upload.mockRejectedValue({ response: { status: 500 } })
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    await act(async () => { await result.current.submit(new FormData()) })
    await act(async () => { await expect(result.current.confirmReview([{ mark: 'B1', rev: 3 }])).rejects.toBeTruthy() })
    expect(result.current.pendingReview).toEqual(reviewResult.review)
  })

  it('the preview gets the NC files and the zone (it compares with the zone\'s current BOM)', async () => {
    mockedApi.previewUpload.mockResolvedValue(cleanResult)
    mockedApi.upload.mockResolvedValue({} as never)
    const { result } = renderHook(() => useUploadBomWithPreview(), { wrapper })
    const fd = new FormData()
    for (const [k, v] of [['project_id', '1'], ['zone_id', '2'], ['sub_zone_id', '3'], ['upload_mode', 'combined']]) fd.append(k, v)
    fd.append('nc_files', new File(['x'], 'p1.nc1'))
    await act(async () => { await result.current.submit(fd) })
    const preview = mockedApi.previewUpload.mock.calls[0][0] as FormData
    expect([preview.get('project_id'), preview.get('zone_id'), preview.get('sub_zone_id'), preview.get('upload_mode')]).toEqual(['1', '2', '3', 'combined'])
    expect((preview.getAll('nc_files')[0] as File).name).toBe('p1.nc1')
    expect((mockedApi.upload.mock.calls[0][0] as FormData).get('base_dispatch_id')).toBe('7')
  })
})

// final review: a pair / undo changes MO compare, WO version status, paint
// config and Project Progress — their caches refresh too, not just the BOM page
describe('useSaveRenames / useUndoRename cache refresh', () => {
  const EXPECTED = [
    ['rename-candidates', 5], ['dispatch-renames', 5], ['dispatch-diff', 5], ['dispatch', 5],
    ['mo'], ['wo'], ['paint-config'], ['mbom'], ['project-progress'],
  ]
  function setup() {
    const api = mockedApi as unknown as Record<string, unknown>
    api.saveRenames = vi.fn().mockResolvedValue({})
    api.undoRename = vi.fn().mockResolvedValue({})
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
    const spy = vi.spyOn(qc, 'invalidateQueries')
    const w = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    const keys = () => spy.mock.calls.map(c => (c[0] as { queryKey: unknown[] }).queryKey)
    return { w, keys }
  }

  it('useSaveRenames invalidates the BOM page keys and the mo / wo / paint-config / mbom / project-progress prefixes', async () => {
    const { w, keys } = setup()
    const { result } = renderHook(() => useSaveRenames(5), { wrapper: w })
    await act(async () => { await result.current.mutateAsync([]) })
    expect(keys()).toEqual(expect.arrayContaining(EXPECTED))
  })

  it('useUndoRename invalidates the same keys', async () => {
    const { w, keys } = setup()
    const { result } = renderHook(() => useUndoRename(5), { wrapper: w })
    await act(async () => { await result.current.mutateAsync(9) })
    expect(keys()).toEqual(expect.arrayContaining(EXPECTED))
  })
})
