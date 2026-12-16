import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
vi.mock('../hooks/usePermission', () => ({ usePermission: () => true }))
import { PartTagScan } from './PartTagScan'
import { ppKitsApi, type PartTagDTO } from '../api/pp-kits'

const tag = (over: Partial<PartTagDTO> = {}): PartTagDTO => ({ id: 9, part_mark: 'P101', project_code: '0X1', co_id: 4, co_status: 'CUT', qty: 4, qty_sorted: 0, ...over })

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/part-production/tags/9']}>
        <Routes><Route path="/part-production/tags/:id" element={<PartTagScan />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('PartTagScan', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('defaults the sorted qty to the tag qty and confirms it', async () => {
    vi.spyOn(ppKitsApi, 'getTag').mockResolvedValue(tag())
    const sort = vi.spyOn(ppKitsApi, 'sortTag').mockResolvedValue(tag({ qty_sorted: 4 }))
    renderPage()
    const input = await screen.findByLabelText('Sorted qty')
    await waitFor(() => expect((input as HTMLInputElement).value).toBe('4'))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm sorted' }))
    await waitFor(() => expect(sort).toHaveBeenCalledWith(9, 4))
  })

  it('blocks sorting while the CO is not CUT', async () => {
    vi.spyOn(ppKitsApi, 'getTag').mockResolvedValue(tag({ co_status: 'ISSUED' }))
    renderPage()
    expect(await screen.findByRole('alert')).toHaveTextContent('not cut yet')
    expect(screen.getByRole('button', { name: 'Confirm sorted' })).toBeDisabled()
  })

  it('shows the server error when saving is refused', async () => {
    vi.spyOn(ppKitsApi, 'getTag').mockResolvedValue(tag())
    vi.spyOn(ppKitsApi, 'sortTag').mockRejectedValue({ response: { data: { message: 'Cutting order is not CUT' } } })
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm sorted' }))
    expect(await screen.findByText('Cutting order is not CUT')).toBeInTheDocument()
  })
})
