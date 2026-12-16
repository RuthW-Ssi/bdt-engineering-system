import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
vi.mock('../hooks/usePermission', () => ({ usePermission: () => true }))
import { PartTagScan } from './PartTagScan'
import { ppKitsApi, type PartTagDTO } from '../api/pp-kits'
import { ppStockApi } from '../api/pp-stock'

const tag = (over: Partial<PartTagDTO> = {}): PartTagDTO => ({
  id: 9, mark: 'P101', project_code: '0X1', qty: 4, qty_sorted: 0, qty_issued: 0, kit_location: null, sorted_uid: null, sorted_at: null, can_sort: true,
  order_part_id: 1, length_mm: 100, width_mm: 50, weight_kg: 0.4,
  co: { id: 4, code: 'CO-000004', status: 'CUT', seq: 1, cut_at: null, nesting_id: 1, cuttingplan_number: 'N-1', upload_id: 1, grade: 'SS400', thick_mm: 12 },
  plate: null,
  kit: { matched: true, reason: null, reason_text: null, assemblies: [{ assembly_id: 1, mark: 'B1', zone: { id: 1, code: 'Z1', label: 'Z1', erection_sequence: 1 }, status: 'CUT', demand: 4, cut: 4, sorted: 0 }] },
  ...over,
})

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
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(ppStockApi, 'listLocations').mockResolvedValue([{ id: 1, code: 'KIT/Area', name: 'Kit area', kind: 'KIT', is_default: true, active: true }, { id: 2, code: 'KIT/B', name: 'Rack B', kind: 'KIT', is_default: false, active: true }])
  })

  it('defaults the sorted qty to the tag qty and confirms it', async () => {
    vi.spyOn(ppKitsApi, 'getTag').mockResolvedValue(tag())
    const sort = vi.spyOn(ppKitsApi, 'sortTag').mockResolvedValue({ id: 9, qty: 4, qty_sorted: 4, changed: true })
    renderPage()
    const input = await screen.findByLabelText('Sorted qty')
    await waitFor(() => expect((input as HTMLInputElement).value).toBe('4'))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm sorted' }))
    await waitFor(() => expect(sort).toHaveBeenCalledWith(9, 4))
  })

  it('blocks sorting while the CO is not CUT', async () => {
    vi.spyOn(ppKitsApi, 'getTag').mockResolvedValue(tag({ can_sort: false, co: { ...tag().co, status: 'ISSUED' } }))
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

  it('sends the chosen kit location and never allows sorted below the issued qty', async () => {
    vi.spyOn(ppKitsApi, 'getTag').mockResolvedValue(tag({ qty_sorted: 3, qty_issued: 2 }))
    const sort = vi.spyOn(ppKitsApi, 'sortTag').mockResolvedValue({ id: 9, qty: 4, qty_sorted: 3, changed: true })
    renderPage()
    expect(await screen.findByText('Issued to kits')).toBeInTheDocument()
    await screen.findByRole('option', { name: /KIT\/B/ })
    fireEvent.change(screen.getByLabelText('Kit location'), { target: { value: 'KIT/B' } })
    fireEvent.change(screen.getByLabelText('Sorted qty'), { target: { value: '1' } })
    expect(screen.getByText('Must be between 2 and 4')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm sorted' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Sorted qty'), { target: { value: '3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm sorted' }))
    await waitFor(() => expect(sort).toHaveBeenCalledWith(9, 3, 'KIT/B'))
  })
})
