import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { KitIssueDialog } from './KitIssueDialog'
import { ppKitsApi, type StageKitSummary } from '../../api/pp-kits'

const kit = (over: Partial<StageKitSummary> = {}): StageKitSummary => ({ status: 'READY', sets_total: 10, sets_issued: 0, sets_ready: 3, lines_total: 2, ...over })

function renderDialog(k: StageKitSummary, stage: 'BU' | 'FIT' = 'BU') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}><MemoryRouter><KitIssueDialog assemblyId={7} mark="B1" stage={stage} kit={k} onClose={() => {}} /></MemoryRouter></QueryClientProvider>,
  )
}

describe('KitIssueDialog', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('issues 1 set with no tag list (auto tags) in a single click, then offers the labels', async () => {
    const issue = vi.spyOn(ppKitsApi, 'issue').mockResolvedValue({ id: 5, code: 'KI-000005', stage: 'BU', sets: 1, assembly_mark: 'B1', lines: [], bu_pieces_created: [{ id: 1, code: 'BU-000001' }], bu_pieces_issued: [] })
    renderDialog(kit())
    expect((screen.getByRole('spinbutton') as HTMLInputElement).value).toBe('1')
    fireEvent.click(screen.getByRole('button', { name: 'Issue 1 set' }))
    await waitFor(() => expect(issue).toHaveBeenCalledWith({ assembly_id: 7, stage: 'BU', sets: 1 }))
    expect(await screen.findByRole('link', { name: 'Open labels' })).toHaveAttribute('href', '/part-production/kit-issues/5')
  })

  it('blocks more sets than ready', () => {
    renderDialog(kit())
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '4' } })
    expect(screen.getByText('At most 3 set(s) can be issued now')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Issue 4 sets/ })).toBeDisabled()
  })

  it('has nothing to issue when no set is ready', () => {
    renderDialog(kit({ status: 'PARTIAL', sets_ready: 0 }))
    expect(screen.getByText('No set is ready to issue yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Issue/ })).toBeDisabled()
  })

  it('shows the backend 409 message', async () => {
    vi.spyOn(ppKitsApi, 'issue').mockRejectedValue({ response: { data: { message: 'Only 0 set(s) of Kit-BU are ready (sorted) - no partial kits' } } })
    renderDialog(kit())
    fireEvent.click(screen.getByRole('button', { name: 'Issue 1 set' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('no partial kits')
  })
})
