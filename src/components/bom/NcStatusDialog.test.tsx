import { vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { NcStatusDialog } from './NcStatusDialog'
import type { NcStatusDto } from '../../api/dispatches'

const status: NcStatusDto = {
  need: 4, have: 2, missing: ['P1', 'P2'],
  carried: [{ mark: 'ESB-Xp1', dispatch_id: 7, upload_label: 'v.1' }],
  filled: [{ mark: 'ESB-Xp2', file: 'ESB-Xp2.nc1', at: '2026-12-10T07:05:00.000Z', by: { id: 1, name: 'Admin' }, changes: [{ field: 'qty', old: 4, new: 6 }] }],
}

describe('NcStatusDialog', () => {
  it('lists missing, carried and filled-later parts', () => {
    render(<NcStatusDialog status={status} canUpload onUpload={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Parts without NC (2)')).toBeInTheDocument()
    expect(screen.getByText('NC from previous version (1)')).toBeInTheDocument()
    expect(screen.getByText(/from v\.1/)).toBeInTheDocument()
    expect(screen.getByText('Filled later (1)')).toBeInTheDocument()
    expect(screen.getByText(/ESB-Xp2\.nc1 · qty 4 → 6 · Admin · 10 Dec 2026,? 14:05/)).toBeInTheDocument()
  })

  it('Upload NC button only when allowed', () => {
    const onUpload = vi.fn()
    const { rerender } = render(<NcStatusDialog status={status} canUpload onUpload={onUpload} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Upload NC' }))
    expect(onUpload).toHaveBeenCalled()
    rerender(<NcStatusDialog status={status} canUpload={false} onUpload={onUpload} onClose={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Upload NC' })).toBeNull()
  })
})
