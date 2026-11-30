import { vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MoNew } from './MoNew'
import * as moApi from '../api/mo'
import { toast } from 'sonner'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

// MO follows the zone's BOM (2026-11-26): no assembly picking, no type choice.
vi.mock('../api/mo', async (orig) => ({
  ...(await orig<typeof import('../api/mo')>()),
  getZoneBomSummary: vi.fn(),
  getZoneMo: vi.fn().mockResolvedValue(null),
  createMo: vi.fn().mockResolvedValue({ id: 7 }),
}))
vi.mock('../hooks/useMo', async (orig) => ({
  ...(await orig<typeof import('../hooks/useMo')>()),
  useMo: () => ({ data: undefined }),
}))
vi.mock('../hooks/usePermission', () => ({ usePermission: () => true }))
vi.mock('../components/mo/AssemblyFilterBar', () => ({
  DEFAULT_FILTER: { sortBy: 'project', groupBy: 'project,zone,subzone', projectId: null, projectName: null, zoneId: null, zoneLabel: null },
  AssemblyFilterBar: ({ onChange }: { onChange: (p: object) => void }) => (
    <button onClick={() => onChange({ projectId: 43, projectName: 'P', zoneId: 80, zoneLabel: 'Z' })}>pick zone</button>
  ),
}))
vi.mock('../components/mo/RoutingPicker', () => ({
  RoutingPicker: ({ onChange }: { onChange: (id: number, name: string) => void }) => (
    <button onClick={() => onChange(5, 'R')}>pick routing</button>
  ),
}))

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={qc}><MemoryRouter><MoNew /></MemoryRouter></QueryClientProvider>)
}

describe('MoNew — create from the zone BOM', () => {
  beforeEach(() => vi.clearAllMocks())

  it('no BOM → create disabled with "This zone has no BOM yet — wait for Engineering"', async () => {
    vi.mocked(moApi.getZoneBomSummary).mockResolvedValue({ assemblies: 0, shop_type: null })
    renderPage()
    fireEvent.click(screen.getByText('pick zone'))
    expect(await screen.findByText('This zone has no BOM yet — wait for Engineering')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save as Draft' })).toBeDisabled()
  })

  it('BOM with 12 assemblies → shows "12 assemblies from BOM (Pre-shop)" and no picker', async () => {
    vi.mocked(moApi.getZoneBomSummary).mockResolvedValue({ assemblies: 12, shop_type: 'PRE_SHOP' })
    renderPage()
    fireEvent.click(screen.getByText('pick zone'))
    expect(await screen.findByText('12 assemblies from BOM (Pre-shop)')).toBeInTheDocument()
    expect(screen.getByText("Assemblies come from the zone's BOM")).toBeInTheDocument()
    expect(screen.queryByText('MO Type')).toBeNull() // no type cards to choose from
    expect(screen.queryByRole('button', { name: /shop drawing/ })).toBeNull()
  })

  it('payload has no assembly_lines / shop_type', async () => {
    vi.mocked(moApi.getZoneBomSummary).mockResolvedValue({ assemblies: 12, shop_type: 'FULL_SHOP' })
    renderPage()
    fireEvent.click(screen.getByText('pick zone'))
    await screen.findByText(/12 assemblies from BOM/)
    fireEvent.click(screen.getByText('pick routing'))
    const save = screen.getByRole('button', { name: 'Save as Draft' })
    await waitFor(() => expect(save).toBeEnabled())
    fireEvent.click(save)
    await waitFor(() => expect(moApi.createMo).toHaveBeenCalled())
    const payload = vi.mocked(moApi.createMo).mock.calls[0][0] as unknown as Record<string, unknown>
    expect(payload).not.toHaveProperty('assembly_lines')
    expect(payload).not.toHaveProperty('shop_type')
    expect(payload).not.toHaveProperty('preshop_assemblies')
    expect(payload).toMatchObject({ project_id: 43, zone_id: 80, routing_template_id: 5, confirm: false })
  })

  it('summary request fails → error + Retry (not stuck on Checking), Save disabled', async () => {
    vi.mocked(moApi.getZoneBomSummary).mockRejectedValueOnce(new Error('boom'))
    renderPage()
    fireEvent.click(screen.getByText('pick zone'))
    expect(await screen.findByText(/Couldn't check the zone's BOM/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save as Draft' })).toBeDisabled()
    vi.mocked(moApi.getZoneBomSummary).mockResolvedValue({ assemblies: 3, shop_type: 'FULL_SHOP' })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('3 assemblies from BOM (Full shop)')).toBeInTheDocument()
  })

  it('no "Total qty: 0" on create', async () => {
    vi.mocked(moApi.getZoneBomSummary).mockResolvedValue({ assemblies: 3, shop_type: 'FULL_SHOP' })
    renderPage()
    expect(screen.queryByText(/Total qty/)).toBeNull()
  })

  it('create error from the server is shown via toast', async () => {
    vi.mocked(moApi.getZoneBomSummary).mockResolvedValue({ assemblies: 12, shop_type: 'FULL_SHOP' })
    vi.mocked(moApi.createMo).mockRejectedValueOnce({ response: { data: { message: 'Zone นี้ยังไม่มี BOM — รอทีม Engineer อัปโหลดก่อน' } } })
    renderPage()
    fireEvent.click(screen.getByText('pick zone'))
    await screen.findByText(/12 assemblies from BOM/)
    fireEvent.click(screen.getByText('pick routing'))
    const save = screen.getByRole('button', { name: 'Save as Draft' })
    await waitFor(() => expect(save).toBeEnabled())
    fireEvent.click(save)
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Zone นี้ยังไม่มี BOM — รอทีม Engineer อัปโหลดก่อน'))
  })
})
