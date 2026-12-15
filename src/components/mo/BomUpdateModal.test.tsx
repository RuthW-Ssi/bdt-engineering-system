import { vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BomUpdateModal } from './BomUpdateModal'
import { ackBomUpdates, getBomUpdates, type BomUpdates, type BomDecision } from '../../api/mo'
import { acceptNewVersion, getWos, removeWoMark } from '../../api/wo'
import { toast } from 'sonner'

// MO follows the BOM (2026-11-26, wiki features/mo-bom-sync-plan.md §4): the
// MO page's BOM update modal — decisions per mark, information, Accept (ack).

vi.mock('../../api/mo', async () => {
  const actual = await vi.importActual<typeof import('../../api/mo')>('../../api/mo')
  return { ...actual, getBomUpdates: vi.fn(), ackBomUpdates: vi.fn() }
})
vi.mock('../../api/wo', async () => {
  const actual = await vi.importActual<typeof import('../../api/wo')>('../../api/wo')
  return { ...actual, getWos: vi.fn(), acceptNewVersion: vi.fn(), removeWoMark: vi.fn() }
})
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

const decision = (over: Partial<BomDecision> = {}): BomDecision => ({
  work_order_id: 1, wo_code: 'WO-001', wo_status: 'IN_PROGRESS', work_order_mark_id: 11,
  bom_assembly_id: 100, target_assembly_id: 200, old_mark: 'BUH1', new_mark: 'BUH1',
  fields: [{ field: 'L', from: '6000', to: '6100' }], parts: [{ action: 'remove', part_mark: 'p9', changes: [] }],
  qty_planned: 4, qty_done: 0, new_qty: 4, is_last_mark: false, op_total_planned: 4, on_target: [], ...over,
})
const updates = (over: Partial<BomUpdates> = {}): BomUpdates => ({ decisions: [], done_wo_info: [], info: [], badge: 0, ...over })

function renderModal(data: BomUpdates, wosPending = false) {
  vi.mocked(getBomUpdates).mockResolvedValue(data)
  if (wosPending) vi.mocked(getWos).mockReturnValue(new Promise(() => {}))
  else vi.mocked(getWos).mockResolvedValue([
    { id: 1, sequence: 100, wo_code: 'WO-001' }, { id: 2, sequence: 100, wo_code: 'WO-002' },
  ] as unknown as Awaited<ReturnType<typeof getWos>>)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={qc}><BomUpdateModal moId={7} canWrite onClose={vi.fn()} /></QueryClientProvider>)
}

afterEach(() => vi.clearAllMocks())

describe('BomUpdateModal', () => {
  it('renders decision with WO-001 and Accept/Remove', async () => {
    renderModal(updates({ decisions: [decision()], badge: 1 }))
    expect(await screen.findByText('WO-001')).toBeInTheDocument()
    expect(screen.getByText('Needs a decision')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept BOM change for BUH1' })).toBeEnabled())
    expect(screen.getByRole('button', { name: 'Remove from WO' })).toBeEnabled()
    expect(screen.getByText('6000')).toBeInTheDocument()
    expect(screen.getByText('6100')).toBeInTheDocument()
    expect(screen.getByText('p9')).toBeInTheDocument()
  })

  it('Accept waits for the WO list (operations decide the qty total)', async () => {
    renderModal(updates({ decisions: [decision()], badge: 1 }), true)
    expect(await screen.findByText('WO-001')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Accept BOM change for BUH1' })).toBeDisabled()
  })

  it('removed mark shows Remove only', async () => {
    renderModal(updates({ decisions: [decision({ target_assembly_id: null, new_mark: null, new_qty: null, fields: [], parts: [] })], badge: 1 }))
    expect(await screen.findByText('WO-001')).toBeInTheDocument()
    expect(screen.getByText(/Removed from the BOM/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Accept BOM change for BUH1' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove from WO' })).toBeEnabled()
  })

  it('Remove from WO removes the mark from that WO only (cascade: false)', async () => {
    renderModal(updates({ decisions: [decision({ target_assembly_id: null, new_mark: null, new_qty: null, fields: [], parts: [], qty_done: 0 })], badge: 1 }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove from WO' }))
    fireEvent.change(await screen.findByPlaceholderText('Reason…'), { target: { value: 'dropped from BOM' } })
    vi.mocked(removeWoMark).mockResolvedValue({} as Awaited<ReturnType<typeof removeWoMark>>)
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(removeWoMark).toHaveBeenCalledWith(1, expect.objectContaining({ bom_assembly_id: 100, reason: 'dropped from BOM', cascade: false })))
  })

  it('last mark disables Remove', async () => {
    renderModal(updates({ decisions: [decision({ is_last_mark: true })], badge: 1 }))
    expect(await screen.findByText('WO-001')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove from WO' })).toBeDisabled()
    expect(screen.getByText('Last mark — cancel the WO instead')).toBeInTheDocument()
  })

  it('a quantity of 0 blocks Save and points to Remove from WO', async () => {
    renderModal(updates({
      decisions: [
        decision({ qty_planned: 1, new_qty: 1 }),
        decision({ work_order_id: 2, wo_code: 'WO-002', work_order_mark_id: 12, qty_planned: 1, new_qty: 1 }),
      ],
      badge: 2,
    }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept BOM change for BUH1' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Accept BOM change for BUH1' }))
    const dialog = await screen.findByRole('dialog', { name: /Accept BOM change/ })
    const b = within(dialog).getByLabelText('WO-002 quantity') as HTMLInputElement
    fireEvent.change(b, { target: { value: '0' } })
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(within(dialog).getByText(/use Remove from WO/)).toBeInTheDocument()
    expect(b.min).toBe('1')
  })

  it('qty inputs block total above new qty', async () => {
    renderModal(updates({
      decisions: [
        decision({ qty_planned: 4, new_qty: 5 }),
        decision({ work_order_id: 2, wo_code: 'WO-002', work_order_mark_id: 12, qty_planned: 3, new_qty: 5 }),
      ],
      badge: 2,
    }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept BOM change for BUH1' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Accept BOM change for BUH1' }))
    const dialog = await screen.findByRole('dialog', { name: /Accept BOM change/ })
    const a = within(dialog).getByLabelText('WO-001 quantity') as HTMLInputElement
    const b = within(dialog).getByLabelText('WO-002 quantity') as HTMLInputElement
    const save = within(dialog).getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled() // 4 + 3 > 5
    expect(a.max).toBe('2') // 5 − 3
    fireEvent.change(a, { target: { value: '2' } })
    expect(save).toBeEnabled()
    fireEvent.change(b, { target: { value: '4' } })
    expect(save).toBeDisabled() // 2 + 4 > 5
    fireEvent.change(b, { target: { value: '3' } })
    vi.mocked(acceptNewVersion).mockResolvedValue({} as Awaited<ReturnType<typeof acceptNewVersion>>)
    fireEvent.click(save)
    await waitFor(() => expect(acceptNewVersion).toHaveBeenCalledWith(1, expect.objectContaining({
      bom_assembly_id: 100, target_assembly_id: 200, apply_to_other_wos: true, qty_by_wo: [{ work_order_id: 1, qty: 2 }],
    })))
  })

  // Ruling 21 (I5): a WO already on the target row is part of the split
  it('asks qty from op_total_planned and lists the WO already on the target row', async () => {
    renderModal(updates({
      decisions: [decision({ qty_planned: 4, new_qty: 5, op_total_planned: 7, on_target: [{ work_order_id: 3, wo_code: 'WO-003', qty_planned: 3, qty_done: 0 }] })],
      badge: 1,
    }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept BOM change for BUH1' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Accept BOM change for BUH1' }))
    const dialog = await screen.findByRole('dialog', { name: /Accept BOM change/ })
    const t = within(dialog).getByLabelText('WO-003 quantity') as HTMLInputElement
    const save = within(dialog).getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled() // 4 + 3 > 5
    fireEvent.change(t, { target: { value: '1' } })
    expect(save).toBeEnabled()
    vi.mocked(acceptNewVersion).mockResolvedValue({} as Awaited<ReturnType<typeof acceptNewVersion>>)
    fireEvent.click(save)
    await waitFor(() => expect(acceptNewVersion).toHaveBeenCalledWith(1, expect.objectContaining({ qty_by_wo: [{ work_order_id: 3, qty: 1 }] })))
  })

  // Final review T6: only the WO the accept is sent from may go below its Done
  it('a target-row WO below its Done blocks Save', async () => {
    renderModal(updates({
      decisions: [decision({ qty_planned: 4, new_qty: 5, op_total_planned: 7, on_target: [{ work_order_id: 3, wo_code: 'WO-003', qty_planned: 3, qty_done: 2 }] })],
      badge: 1,
    }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept BOM change for BUH1' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Accept BOM change for BUH1' }))
    const dialog = await screen.findByRole('dialog', { name: /Accept BOM change/ })
    fireEvent.change(within(dialog).getByLabelText('WO-003 quantity'), { target: { value: '1' } })
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(within(dialog).getByText(/WO-003 is below its Done \(2\)/)).toBeInTheDocument()
  })

  it('accept shows the server message on 400/409', async () => {
    renderModal(updates({ decisions: [decision()], badge: 1 }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Accept BOM change for BUH1' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Accept BOM change for BUH1' }))
    const dialog = await screen.findByRole('dialog', { name: /Accept BOM change/ })
    vi.mocked(acceptNewVersion).mockRejectedValue(Object.assign(new Error('x'), {
      isAxiosError: true, response: { status: 409, data: { message: 'BOM เปลี่ยนอีกแล้ว — เปิด BOM update ใหม่' } },
    }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await within(dialog).findByText('BOM เปลี่ยนอีกแล้ว — เปิด BOM update ใหม่')).toBeInTheDocument()
  })

  it('Accept (footer) calls ackBomUpdates', async () => {
    renderModal(updates({ info: [
      { id: 31, at: '2026-11-26T03:00:00Z', by: 'eng1', text: 'อัปเดตตาม BOM Full shop upload 3: ลบ BUH7' },
      { id: 30, at: '2026-11-26T02:00:00Z', by: 'eng1', text: 'อัปเดตตาม BOM Full shop upload 2: ลบ BUH6' },
    ], badge: 2 }))
    expect(await screen.findByText('For information')).toBeInTheDocument()
    vi.mocked(ackBomUpdates).mockResolvedValue(updates())
    const footer = screen.getByRole('button', { name: 'Accept updates' })
    expect(footer).toHaveTextContent(/^Accept$/) // visible text; the aria-label tells it from a per-mark Accept
    fireEvent.click(footer)
    // the newest information row the user saw, by id (ruling 19) — a later update stays unseen
    await waitFor(() => expect(ackBomUpdates).toHaveBeenCalledWith(7, 31))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Accepted'))
  })
})
