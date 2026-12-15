import { vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { toast } from 'sonner'
import { UpdateBomModal } from './UpdateBomModal'

// Dispatch Note now goes in through the same picker as the Tekla lists
// (2026-10-26); separate mode gives Main and Acc each their own DN, mapped
// to MAIN_DISPATCH_NOTE / ACC_DISPATCH_NOTE. Same mocking precedent as
// useBomDispatches.test.tsx (QueryClientProvider wrapper, mocked api hooks).
const submit = vi.fn().mockResolvedValue({ id: 99, hold_summary: null })
const submitManual = vi.hoisted(() => vi.fn())
const flowState = vi.hoisted(() => ({ pendingMismatch: null as unknown }))
const detailState = vi.hoisted(() => ({ data: undefined as unknown }))
vi.mock('./UploadNcDialog', () => ({ UploadNcDialog: ({ onDone, onClose }: { onDone?: () => void; onClose: () => void }) => (
  <div data-testid="upload-nc-dialog"><button onClick={() => { onDone?.(); onClose() }}>nc-done</button></div>
) }))
vi.mock('../../hooks/useBomDispatches', () => ({
  useDispatchDetail: () => ({ data: detailState.data }),
  useUploadBomWithPreview: () => ({
    submit,
    submitManual,
    confirmReview: vi.fn(),
    cancel: vi.fn(),
    pendingMismatch: flowState.pendingMismatch,
    pendingReview: null,
    uploadMutation: { isPending: false },
    isPreviewing: false,
  }),
}))
vi.mock('../../hooks/usePermission', () => ({ usePermission: () => true }))
const afterUpload = vi.hoisted(() => vi.fn())
const onClose = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/useRenameStep', () => ({
  useRenameStep: () => ({ dispatchId: null, partsOnly: false, afterUpload, close: vi.fn() }),
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() } }))

afterEach(() => {
  vi.clearAllMocks()
  flowState.pendingMismatch = null
  detailState.data = undefined
})
beforeEach(() => { afterUpload.mockResolvedValue(false) })

function renderModal(uploadMode: 'combined' | 'separate' = 'combined') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <UpdateBomModal dispatchId={7} projectId={1} zoneId={1} subZoneId={null} uploadMode={uploadMode} onClose={onClose} />
    </QueryClientProvider>,
  )
}

// Dropzones render in DOM order: BOM section(s) first, NC Files last.
function fileInputs() {
  return screen.getAllByText('Drag files here, or click to select').map(label => {
    const zone = label.closest('div')!.parentElement!
    return zone.querySelector('input[type="file"]') as HTMLInputElement
  })
}

function makeFile(name: string) {
  return new File(['x'], name, { type: 'application/vnd.ms-excel' })
}

describe('UpdateBomModal — Dispatch Note in the same picker', () => {
  it('the same NC file name picked twice is listed once', () => {
    renderModal('combined')
    const [, ncInput] = fileInputs()
    fireEvent.change(ncInput, { target: { files: [new File(['x'], 'a.nc1')] } })
    fireEvent.change(ncInput, { target: { files: [new File(['y'], 'a.nc1')] } })
    expect(screen.getByText('NC FILES (1)')).toBeInTheDocument()
  })

  it('NC FILES has Clear all: removes every NC file at once', () => {
    renderModal('combined')
    const [, ncInput] = fileInputs()
    fireEvent.change(ncInput, { target: { files: [new File(['x'], 'a.nc1'), new File(['y'], 'b.nc1')] } })
    expect(screen.getByText('NC FILES (2)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(screen.queryByText(/NC FILES/)).toBeNull()
  })

  it('combined mode: a DN among the files lands in the list and is sent as DISPATCH_NOTE', async () => {
    renderModal('combined')
    const [bomInput, ncInput] = fileInputs()
    fireEvent.change(bomInput, {
      target: {
        files: [
          makeFile('Assembly List.xlsx'),
          makeFile('Assembly Part List.xlsx'),
          makeFile('Part List.xlsx'),
          makeFile('Dispatch Note.xlsx'),
        ],
      },
    })
    expect(screen.getByText('Dispatch Note (ไม่ใส่ก็ได้)')).toBeInTheDocument()

    fireEvent.change(ncInput, { target: { files: [new File(['x'], 'a.nc1')] } })
    fireEvent.click(screen.getByRole('button', { name: /Upload/ }))

    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
    // marks and parts are both decided in the Rev review now (2026-11-23) → no pairing dialog after save
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(afterUpload).not.toHaveBeenCalled()
    const formData = submit.mock.calls[0][0] as FormData
    expect(formData.getAll('doc_types')).toEqual(
      expect.arrayContaining(['ASSEMBLY_LIST', 'ASSEMBLY_PART_LIST', 'PART_LIST', 'DISPATCH_NOTE']),
    )
  })

  it('separate mode: Main and Acc each take their own DN (MAIN_DISPATCH_NOTE / ACC_DISPATCH_NOTE)', async () => {
    renderModal('separate')
    const [mainInput, accInput, ncInput] = fileInputs()

    fireEvent.change(mainInput, {
      target: {
        files: [
          makeFile('MAIN Assembly List.xlsx'),
          makeFile('MAIN Assembly Part List.xlsx'),
          makeFile('MAIN Part List.xlsx'),
          makeFile('Dispatch Note.xlsx'),
        ],
      },
    })
    fireEvent.change(accInput, {
      target: {
        files: [
          makeFile('ACC Assembly List.xlsx'),
          makeFile('ACC Assembly Part List.xlsx'),
          makeFile('ACC Part List.xlsx'),
          makeFile('Dispatch Note.xlsx'),
        ],
      },
    })
    // one DN row per section
    expect(screen.getAllByText('Dispatch Note.xlsx')).toHaveLength(2)

    fireEvent.change(ncInput, { target: { files: [new File(['x'], 'a.nc1')] } })
    fireEvent.click(screen.getByRole('button', { name: /Upload/ }))

    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
    const formData = submit.mock.calls[0][0] as FormData
    expect(formData.getAll('doc_types')).toEqual(expect.arrayContaining(['MAIN_DISPATCH_NOTE', 'ACC_DISPATCH_NOTE']))
  })

  it('a second DN in the same dropzone shows the toast and is not added', () => {
    renderModal('separate')
    const [mainInput] = fileInputs()
    fireEvent.change(mainInput, { target: { files: [makeFile('Dispatch Note.xlsx')] } })
    expect(screen.getAllByText('Dispatch Note.xlsx')).toHaveLength(1)

    fireEvent.change(mainInput, { target: { files: [makeFile('Dispatch Note 2.xlsx')] } })
    expect(toast.error).toHaveBeenCalledWith('ใส่ Dispatch Note ได้ไฟล์เดียว')
    expect(screen.queryByText('Dispatch Note 2.xlsx')).toBeNull()
  })

  it('an ACC-named DN dropped in the MAIN box gets an inline wrong-box error, not reclassified', () => {
    renderModal('separate')
    const [mainInput] = fileInputs()
    fireEvent.change(mainInput, { target: { files: [makeFile('ACC Dispatch Note.xlsx')] } })
    expect(screen.getByText('ไฟล์นี้เป็น Dispatch Note ของ Acc — ใส่ในช่อง Acc')).toBeInTheDocument()
    // not accepted as this slot's DN
    expect(screen.queryByText('Dispatch Note (Main) (ไม่ใส่ก็ได้)')).toBeNull()
  })

  it('a MAIN-named DN dropped in the ACC box gets an inline wrong-box error', () => {
    renderModal('separate')
    const [, accInput] = fileInputs()
    fireEvent.change(accInput, { target: { files: [makeFile('MAIN Dispatch Note.xlsx')] } })
    expect(screen.getByText('ไฟล์นี้เป็น Dispatch Note ของ Main — ใส่ในช่อง Main')).toBeInTheDocument()
  })

  it('a slot with only a DN and no lists blocks submit and shows the orphan message', () => {
    renderModal('separate')
    const [mainInput, accInput, ncInput] = fileInputs()
    // Main complete, Acc gets only a Dispatch Note (no Acc lists) — a likely mistake.
    fireEvent.change(mainInput, {
      target: {
        files: [
          makeFile('MAIN Assembly List.xlsx'),
          makeFile('MAIN Assembly Part List.xlsx'),
          makeFile('MAIN Part List.xlsx'),
        ],
      },
    })
    fireEvent.change(accInput, { target: { files: [makeFile('ACC Dispatch Note.xlsx')] } })
    fireEvent.change(ncInput, { target: { files: [new File(['x'], 'a.nc1')] } })

    expect(screen.getByText('ใส่ Dispatch Note ของ Acc แล้ว แต่ไม่มีไฟล์ BOM ของ Acc')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Upload/ })).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: /Upload/ }))
    expect(submit).not.toHaveBeenCalled()
  })
})

// Same layout as Upload BOM (2026-11-23, Tao: "update bom ควรเปลี่ยนตามด้วย")
describe('UpdateBomModal — file sections layout', () => {
  it('Combined: BOM Files and NC Files sit in one row', () => {
    renderModal('combined')
    const row = screen.getByTestId('bom-nc-row')
    expect(row).toHaveTextContent('BOM Files')
    expect(row).toHaveTextContent('NC Files')
  })

  it('Separate: MAIN and ACC share a row, NC Files is below on its own', () => {
    renderModal('separate')
    const row = screen.getByTestId('main-acc-row')
    expect(row).toHaveTextContent('MAIN BOM Files')
    expect(row).toHaveTextContent('ACC BOM Files')
    expect(row).not.toHaveTextContent('NC Files')
  })
})

describe('UpdateBomModal — parts the Part List lacks (2026-12-10)', () => {
  const prefill = { part_mark: 'p10', slot: null, profile: 'PL10x100', grade: null, length_mm: null, weight_kg: 1.5, qty: 36, description: null, used_by: ['A9 ×2'], conflicts: [], nc_file: null }
  it('parts only: Cancel and Enter parts manually (no Upload anyway); Continue sends the rows', async () => {
    flowState.pendingMismatch = { unmatchedAssemblyMarks: [], unmatchedPartMarks: ['p10'], manual_prefill: [prefill], review: {} }
    submitManual.mockResolvedValue(null)
    renderModal('combined')
    expect(screen.queryByText('Upload anyway')).toBeNull()
    fireEvent.click(screen.getByText('Enter parts manually'))
    fireEvent.change(screen.getByLabelText('Length p10'), { target: { value: '1200' } })
    fireEvent.click(screen.getByText('Continue'))
    await waitFor(() => expect(submitManual).toHaveBeenCalledWith([{ part_mark: 'p10', profile: 'PL10x100', length_mm: 1200, weight_kg: 1.5, qty: 36 }]))
  })
  it('an assembly missing from the Assembly List: Cancel only', () => {
    flowState.pendingMismatch = { unmatchedAssemblyMarks: ['Z1'], unmatchedPartMarks: [], manual_prefill: [], review: {} }
    renderModal('combined')
    expect(screen.queryByText('Enter parts manually')).toBeNull()
    expect(screen.getByRole('dialog', { name: "Can't upload" })).toBeTruthy()
  })
})

describe('UpdateBomModal — NC must be complete first (BDT-D-09)', () => {
  const dropAllBom = () => {
    const [bomInput] = fileInputs()
    fireEvent.change(bomInput, { target: { files: [makeFile('Assembly List.xlsx'), makeFile('Assembly Part List.xlsx'), makeFile('Part List.xlsx')] } })
  }

  it('nothing missing: no box, Upload enabled once the files are in', () => {
    detailState.data = { nc_status: { need: 2, have: 2, missing: [], carried: [], filled: [] } }
    renderModal('combined')
    dropAllBom()
    expect(screen.queryByTestId('nc-incomplete')).toBeNull()
    expect(screen.getByRole('button', { name: 'Upload' })).toBeEnabled()
  })

  it('missing parts: box with the count and marks, Upload disabled even with all files', () => {
    detailState.data = { nc_status: { need: 3, have: 1, missing: ['ESB-LP1', 'ESB-LP2'], carried: [], filled: [] } }
    renderModal('combined')
    dropAllBom()
    expect(screen.getByTestId('nc-incomplete')).toHaveTextContent('Upload NC for 2 parts before uploading a new revision')
    expect(screen.getByTestId('nc-incomplete')).toHaveTextContent('ESB-LP1, ESB-LP2')
    expect(screen.getByRole('button', { name: 'Upload' })).toBeDisabled()
  })

  it('the Upload NC button opens the Upload NC dialog', () => {
    detailState.data = { nc_status: { need: 1, have: 0, missing: ['ESB-LP1'], carried: [], filled: [] } }
    renderModal('combined')
    expect(screen.queryByTestId('upload-nc-dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Upload NC' }))
    expect(screen.getByTestId('upload-nc-dialog')).toBeInTheDocument()
  })

  it('a stale page: a 409 NC_INCOMPLETE shows the same box and blocks Upload', async () => {
    detailState.data = { nc_status: { need: 1, have: 1, missing: [], carried: [], filled: [] } }
    submit.mockRejectedValueOnce({ response: { data: { code: 'NC_INCOMPLETE', message: 'Upload NC for these parts before uploading a new BOM revision: ESB-LP1', parts: ['ESB-LP1'] } } })
    renderModal('combined')
    dropAllBom()
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(screen.getByTestId('nc-incomplete')).toHaveTextContent('Upload NC for 1 part before uploading a new revision'))
    expect(screen.getByRole('button', { name: 'Upload' })).toBeDisabled()
  })

  it('after the NC upload the 409 box goes away', async () => {
    detailState.data = { nc_status: { need: 1, have: 1, missing: [], carried: [], filled: [] } }
    submit.mockRejectedValueOnce({ response: { data: { code: 'NC_INCOMPLETE', message: 'x', parts: ['ESB-LP1'] } } })
    renderModal('combined')
    dropAllBom()
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }))
    await waitFor(() => expect(screen.getByTestId('nc-incomplete')).toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Upload NC' }))
    fireEvent.click(screen.getByText('nc-done'))
    expect(screen.queryByTestId('nc-incomplete')).toBeNull()
  })
})
