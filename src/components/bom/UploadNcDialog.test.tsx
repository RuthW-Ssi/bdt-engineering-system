import { vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { UploadNcDialog } from './UploadNcDialog'
import { usePreviewNc, useSaveNc } from '../../hooks/useBomDispatches'

vi.mock('../../hooks/useBomDispatches', () => ({ usePreviewNc: vi.fn(), useSaveNc: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
/* eslint-disable @typescript-eslint/no-explicit-any */
const preview = vi.fn()
const save = vi.fn()
const result = {
  base_dispatch_id: 9,
  rows: [{ mark: 'P1', file: 'P1.nc1', kind: 'replaces', changes: [{ field: 'qty', old: 4, new: 6 }] }],
  thickness_mismatches: [{ mark: 'P1', part_list: 'PL16', nc: 'PL12' }],
  warnings: [], nc_status_after: { have: 5, need: 6, missing: ['P9'] },
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(usePreviewNc).mockReturnValue({ mutateAsync: preview, isPending: false } as any)
  vi.mocked(useSaveNc).mockReturnValue({ mutateAsync: save, isPending: false } as any)
})
const pick = (...names: string[]) => fireEvent.change(document.querySelector('input[type=file]') as HTMLInputElement, { target: { files: names.map(n => new File(['x'], n)) } })

describe('UploadNcDialog', () => {
  it('check → table with changes and thickness warning → Save NC sends base_dispatch_id', async () => {
    preview.mockResolvedValue(result)
    save.mockResolvedValue({ updated: 1 })
    const onClose = vi.fn()
    render(<UploadNcDialog dispatchId={9} onClose={onClose} />)
    pick('P1.nc1')
    fireEvent.click(screen.getByRole('button', { name: 'Check files' }))
    expect(await screen.findByText('qty 4 → 6')).toBeInTheDocument()
    expect(screen.getByText(/Part List thickness kept/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save NC' }))
    await waitFor(() => expect(save).toHaveBeenCalled())
    const fd: FormData = save.mock.calls[0][0].formData
    expect(fd.get('dispatch_id')).toBe('9')
    expect(fd.get('base_dispatch_id')).toBe('9')
    expect(onClose).toHaveBeenCalled()
  })

  it('NC_NO_PART lists the files; Remove these files drops them', async () => {
    preview.mockRejectedValue({ response: { data: { code: 'NC_NO_PART', message: 'NC files with no matching part in the Part List: Z9.nc1 — remove them and try again', files: ['Z9.nc1'] } } })
    render(<UploadNcDialog dispatchId={9} onClose={vi.fn()} />)
    pick('P1.nc1', 'Z9.nc1')
    fireEvent.click(screen.getByRole('button', { name: 'Check files' }))
    expect(await screen.findByText(/Z9\.nc1 — remove them/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove these files' }))
    expect(screen.getByText('1 NC file selected')).toBeInTheDocument()
  })

  it('the same file name twice keeps one', () => {
    render(<UploadNcDialog dispatchId={9} onClose={vi.fn()} />)
    pick('P1.nc1', 'P1.nc1')
    expect(screen.getByText('1 NC file selected')).toBeInTheDocument()
  })
})
