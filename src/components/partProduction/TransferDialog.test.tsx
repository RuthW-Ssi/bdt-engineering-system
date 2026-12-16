import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TransferDialog, transferError, type TransferItem } from './TransferDialog'
import { ppStockApi, type PpLocation } from '../../api/pp-stock'

const loc = (id: number, code: string, kind: PpLocation['kind'], active = true): PpLocation => ({ id, code, name: code, kind, is_default: false, active })
const kit = [loc(1, 'KIT/Area', 'KIT'), loc(2, 'KIT/B', 'KIT')]
const tag: TransferItem = { type: 'TAG', id: 9, code: 'tag #9', location: 'KIT/Area', qty: 4 }

function renderDialog(item = tag, onClose = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(<QueryClientProvider client={qc}><TransferDialog item={item} onClose={onClose} /></QueryClientProvider>)
  return onClose
}

describe('transferError', () => {
  it('validates target, kind, current place and active flag', () => {
    const all = [...kit, loc(3, 'BU/Stock', 'BU_STOCK'), loc(4, 'KIT/Old', 'KIT', false)]
    expect(transferError(tag, '', all)).toBe('Pick a target location')
    expect(transferError(tag, 'KIT/Area', all)).toBe('Already at KIT/Area')
    expect(transferError(tag, 'KIT/Old', all)).toBe('KIT/Old is deactivated')
    expect(transferError(tag, 'BU/Stock', all)).toMatch(/can only go to a KIT location/)
    expect(transferError(tag, 'KIT/B', all)).toBeNull()
  })
})

describe('TransferDialog', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('keeps Transfer disabled until a location is picked, then sends the whole tag (no qty)', async () => {
    vi.spyOn(ppStockApi, 'listLocations').mockResolvedValue(kit)
    const transfer = vi.spyOn(ppStockApi, 'transfer').mockResolvedValue({})
    const onClose = renderDialog()
    const btn = screen.getByRole('button', { name: 'Transfer' })
    expect(btn).toBeDisabled()
    await screen.findByRole('option', { name: /KIT\/B/ })
    expect(screen.queryByRole('option', { name: /KIT\/Area/ })).toBeNull() // current place is not offered
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'KIT/B' } })
    expect(btn).toBeEnabled()
    fireEvent.click(btn)
    await waitFor(() => expect(transfer).toHaveBeenCalledWith({ item_type: 'TAG', item_id: 9, to_location: 'KIT/B' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('shows the backend error and stays open', async () => {
    vi.spyOn(ppStockApi, 'listLocations').mockResolvedValue(kit)
    vi.spyOn(ppStockApi, 'transfer').mockRejectedValue({ response: { data: { message: 'Tag 9 was just changed by someone else' } } })
    const onClose = renderDialog()
    await screen.findByRole('option', { name: /KIT\/B/ })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'KIT/B' } })
    fireEvent.click(screen.getByRole('button', { name: 'Transfer' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('just changed by someone else')
    expect(onClose).not.toHaveBeenCalled()
  })
})
