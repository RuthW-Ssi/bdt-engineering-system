import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { KitGatePanel, overrideReasonError } from './KitGatePanel'
import { ppTraceApi, type KitGateConflict, type KitGateRelease } from '../../api/pp-trace'

const conflict = (over: Partial<KitGateConflict> = {}): KitGateConflict => ({
  code: 'KIT_GATE', message: 'Kit not issued for B1', mode: 'BLOCK', stage: 'FIT', can_override: true,
  shortages: [{ assembly_mark: 'B1', need: 4, issued: 1, released: 0 }], ...over,
})

function renderPanel(props: Partial<React.ComponentProps<typeof KitGatePanel>> = {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const onOverride = vi.fn()
  render(
    <QueryClientProvider client={qc}>
      <KitGatePanel woId={3} previewEnabled={false} conflict={null} released={null} onOverride={onOverride} {...props} />
    </QueryClientProvider>,
  )
  return { onOverride }
}

describe('KitGatePanel', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('renders the shortages of a 409 KIT_GATE', () => {
    renderPanel({ conflict: conflict() })
    expect(screen.getByRole('alert')).toHaveTextContent('Kit not issued for B1')
    expect(screen.getByText('B1')).toBeInTheDocument()
    expect(screen.getByText('4')).toBeInTheDocument()
  })

  it('hides the override form when the user cannot override', () => {
    renderPanel({ conflict: conflict({ can_override: false }) })
    expect(screen.queryByRole('form', { name: 'Override kit gate' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Release anyway' })).toBeNull()
  })

  it('enforces the 10-500 character reason rule and submits the trimmed reason', () => {
    const { onOverride } = renderPanel({ conflict: conflict() })
    const btn = screen.getByRole('button', { name: 'Release anyway' })
    const box = screen.getByRole('textbox')
    expect(btn).toBeDisabled()
    fireEvent.change(box, { target: { value: 'too short' } })
    expect(screen.getByText(/at least 10 characters/)).toBeInTheDocument()
    expect(btn).toBeDisabled()
    fireEvent.change(box, { target: { value: '  customer waiting, kit due Monday  ' } })
    expect(btn).toBeEnabled()
    fireEvent.click(btn)
    expect(onOverride).toHaveBeenCalledWith('customer waiting, kit due Monday')
  })

  it('shows the WARN result after release', () => {
    const released: KitGateRelease = { mode: 'WARN', stage: 'BU', result: 'WARN', shortages: [{ assembly_mark: 'C2', need: 2, issued: 0, released: 0 }], overridden: false, override_reason: null }
    renderPanel({ released })
    expect(screen.getByRole('status')).toHaveTextContent('Released with a kit warning')
    expect(screen.getByText('C2')).toBeInTheDocument()
  })

  it('shows an overridden BLOCK release with its reason', () => {
    const released: KitGateRelease = { mode: 'BLOCK', stage: 'FIT', result: 'BLOCK', shortages: [{ assembly_mark: 'E5', need: 3, issued: 1, released: 0 }], overridden: true, override_reason: 'customer waiting, kit due Monday' }
    renderPanel({ released })
    const panel = screen.getByRole('status')
    expect(panel).toHaveTextContent('Released with kit gate override')
    expect(panel).toHaveTextContent('Reason: customer waiting, kit due Monday')
    expect(screen.getByText('E5')).toBeInTheDocument()
  })

  it('shows the preview and renders nothing when the gate is OFF', async () => {
    vi.spyOn(ppTraceApi, 'gatePreview').mockResolvedValue({ wo_id: 3, wo_code: 'WO-3', op_id: 1, mode: 'WARN', stage: 'BU', result: 'WARN', marks: [], shortages: [{ assembly_mark: 'D3', need: 1, issued: 0, released: 0 }], can_override: false })
    renderPanel({ previewEnabled: true })
    expect(await screen.findByText(/kit missing, release will warn/)).toBeInTheDocument()
  })

  it('renders nothing for mode OFF', async () => {
    const spy = vi.spyOn(ppTraceApi, 'gatePreview').mockResolvedValue({ wo_id: 3, wo_code: 'WO-3', op_id: null, mode: 'OFF', stage: null, result: 'OFF', marks: [], shortages: [], can_override: false })
    const { } = renderPanel({ previewEnabled: true })
    await vi.waitFor(() => expect(spy).toHaveBeenCalled())
    expect(screen.queryByRole('status')).toBeNull()
  })
})

describe('overrideReasonError', () => {
  it('accepts 10..500 trimmed characters only', () => {
    expect(overrideReasonError('123456789')).not.toBeNull()
    expect(overrideReasonError(' 123456789 ')).not.toBeNull()
    expect(overrideReasonError('1234567890')).toBeNull()
    expect(overrideReasonError('x'.repeat(500))).toBeNull()
    expect(overrideReasonError('x'.repeat(501))).not.toBeNull()
  })
})
