import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import * as mcap from '../../api/machine-capability'
import * as co from '../../api/pp-cutting-orders'
import { CapabilityTestForm } from '../../pages/CapabilityTestForm'
import { TechChip } from '../../pages/CapabilityBoard'
import { CuttingOrderIssueDialog } from '../partProduction/CuttingOrderIssueDialog'
import { buildMeasurements, dueLabel, isValidCapabilityReason, techChipLabel } from './capabilityRules'

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={qc}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>)
}

const board: mcap.Board = {
  today: '2026-12-19', qc_pending: 0,
  items: [{ machine_id: 3, code: 'CNC-1', name: 'Plasma 1', current_status: 'RUNNING', configured: true, mode: 'ENFORCE', technologies: ['PLASMA'], workcenter: null, consumable_changed_at: null, techs: [] }],
}
const formData: mcap.CapabilityForm = {
  machine: { id: 3, code: 'CNC-1', name: 'Plasma 1', current_status: 'RUNNING' }, level: 'QUICK', technology: 'PLASMA', thick_mm: 12, photo_required: true,
  criteria: [{ criterion_id: 9, metric: 'KERF', unit: 'mm', eval: 'MAX', pass_limit: 2, limited_limit: 3, min_readings: 2, needs_nominal: false, judged: true }],
}

describe('CapabilityTestForm', () => {
  beforeEach(() => vi.restoreAllMocks())

  async function loadForm() {
    vi.spyOn(mcap.mcapApi, 'board').mockResolvedValue(board)
    vi.spyOn(mcap.mcapApi, 'form').mockResolvedValue(formData)
    wrap(<CapabilityTestForm />)
    await screen.findByRole('option', { name: 'CNC-1 Plasma 1' })
    fireEvent.change(screen.getByLabelText('Machine'), { target: { value: '3' } })
    fireEvent.change(screen.getByLabelText('Technology'), { target: { value: 'PLASMA' } })
    fireEvent.change(screen.getByLabelText('Thickness'), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Load form' }))
    await screen.findByLabelText('KERF #1 measured')
  }

  it('has no pass/fail result input, only measured numbers and a photo', async () => {
    await loadForm()
    expect(screen.queryByLabelText(/result|verdict|pass|fail/i)).toBeNull()
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.getByLabelText('Photo')).toBeInTheDocument()
  })

  it('refuses to submit without a photo, and without all readings', async () => {
    const create = vi.spyOn(mcap.mcapApi, 'createTest')
    await loadForm()
    const submit = screen.getByRole('button', { name: 'Submit test' })
    expect(submit).toBeDisabled()
    expect(screen.getByText('Take a photo of the test piece')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Photo'), { target: { files: [new File(['x'], 'p.jpg', { type: 'image/jpeg' })] } })
    expect(screen.getByText(/KERF: 2 reading\(s\) needed, 0 filled/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('KERF #1 measured'), { target: { value: '1.8' } })
    expect(submit).toBeDisabled()
    expect(screen.getByText(/2 reading\(s\) needed, 1 filled/)).toBeInTheDocument()
    expect(create).not.toHaveBeenCalled()
  })

  it('submits readings + photo key and shows the system verdict and QR label', async () => {
    vi.spyOn(mcap, 'uploadTestPhoto').mockResolvedValue('capability/2026/12/a.jpg')
    const create = vi.spyOn(mcap.mcapApi, 'createTest').mockResolvedValue({
      id: 5, code: 'CT-000005', machine: { id: 3, code: 'CNC-1', name: 'Plasma 1' }, level: 'QUICK', technology: 'PLASMA', thick_mm: 12, shift_date: '2026-12-19', tested_at: '',
      result: 'LIMITED', effective_result: 'LIMITED', qc_status: 'NONE', suspect: null, max_reliable_len_mm: null, voided: false, label: { url: 'u', qr: 'data:image/png;base64,AA' },
    })
    await loadForm()
    fireEvent.change(screen.getByLabelText('Photo'), { target: { files: [new File(['x'], 'p.jpg', { type: 'image/jpeg' })] } })
    fireEvent.change(screen.getByLabelText('KERF #1 measured'), { target: { value: '1.8' } })
    fireEvent.change(screen.getByLabelText('KERF #2 measured'), { target: { value: '2.4' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit test' }))
    await waitFor(() => expect(create).toHaveBeenCalled())
    const body = create.mock.calls[0][0] as unknown as Record<string, unknown>
    expect(body.photo_key).toBe('capability/2026/12/a.jpg')
    expect(body.measurements).toEqual([{ metric: 'KERF', sample_no: 1, measured: 1.8 }, { metric: 'KERF', sample_no: 2, measured: 2.4 }])
    expect(body).not.toHaveProperty('result')
    expect(await screen.findByText('CT-000005 saved')).toBeInTheDocument()
    expect(screen.getByText('LIMITED')).toBeInTheDocument()
    expect(screen.getByAltText('QR CT-000005')).toBeInTheDocument()
  })
})

describe('capability rules', () => {
  it('needs nominal and measured for ABS_DEV criteria', () => {
    const c = { ...formData.criteria[0], eval: 'ABS_DEV' as const, needs_nominal: true, min_readings: 1 }
    expect(buildMeasurements([c], { 9: [{ nominal: '', measured: '100.2' }] }).error).toMatch(/nominal and measured/)
    expect(buildMeasurements([c], { 9: [{ nominal: '100', measured: '100.2' }] }).measurements).toEqual([{ metric: 'KERF', sample_no: 1, measured: 100.2, nominal: 100 }])
  })
  it('override reason is at least 10 characters trimmed', () => {
    expect(isValidCapabilityReason('   short    ')).toBe(false)
    expect(isValidCapabilityReason('  ten chars!  ')).toBe(true)
  })
  it('labels the board chips', () => {
    expect(techChipLabel({ technology: 'PLASMA', status: 'PASS' })).toBe('PLASMA PASS')
    expect(techChipLabel({ technology: 'GAS', status: null })).toBe('GAS No test')
    expect(dueLabel('Weekly', { due_date: '2026-12-10', overdue_days: 3, state: 'OVERDUE', pending_qc_id: null })).toBe('Weekly overdue 3d')
    expect(dueLabel('Weekly', null)).toBeNull()
  })
  it('board chip shows status text and overdue note', () => {
    wrap(<TechChip t={{ technology: 'PLASMA', verdict: 'WARN', status: 'LIMITED', reasons: [], quick: { valid: true, valid_until: null, test_id: 1 }, monthly: null, max_reliable_len_mm: null, weekly: { due_date: '2026-12-10', overdue_days: 3, state: 'OVERDUE', pending_qc_id: null } }} />)
    expect(screen.getByText('PLASMA LIMITED')).toBeInTheDocument()
    expect(screen.getByText('Weekly overdue 3d')).toBeInTheDocument()
  })
})

describe('CuttingOrderIssueDialog', () => {
  beforeEach(() => vi.restoreAllMocks())
  const machines = (over: Partial<mcap.CoMachines> = {}): mcap.CoMachines => ({
    co_id: 1, code: 'CO-000001', technology: 'PLASMA', machine_required: true, max_part_length_mm: null, can_override: true,
    items: [{ machine_id: 3, code: 'CNC-1', name: 'Plasma 1', current_status: 'RUNNING', mode: 'ENFORCE', verdict: 'BLOCK', reasons: [{ code: 'NO_QUICK', severity: 'BLOCK', message: 'No valid quick check today' }], status: null }], ...over,
  })
  const block = (can_override: boolean) => ({ response: { status: 409, data: { code: 'CAPABILITY_BLOCK', message: 'blocked', machine_id: 3, technology: 'PLASMA', reasons: [{ code: 'NO_QUICK', severity: 'BLOCK', message: 'No valid quick check today' }], can_override } } })
  // axios checks isAxiosError via the flag
  const axiosErr = (o: object) => Object.assign(new Error('409'), { isAxiosError: true }, o)

  async function pick() {
    wrap(<CuttingOrderIssueDialog coId={1} onClose={() => {}} onIssued={() => {}} />)
    await screen.findByRole('option', { name: /CNC-1 Plasma 1 - Blocked/ })
    fireEvent.change(screen.getByLabelText('Cutting machine'), { target: { value: '3' } })
  }

  it('shows no override form until the server answers 409, then only when can_override', async () => {
    vi.spyOn(co, 'getCuttingOrderMachines').mockResolvedValue(machines())
    const issue = vi.spyOn(co, 'issueCuttingOrder').mockRejectedValueOnce(axiosErr(block(true))).mockResolvedValueOnce({} as never)
    await pick()
    expect(screen.queryByLabelText('Override reason')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Issue plate' }))
    expect(await screen.findByLabelText('Override reason')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('No valid quick check today')
    const go = screen.getByRole('button', { name: 'Issue with override' })
    fireEvent.change(screen.getByLabelText('Override reason'), { target: { value: '   too short ' } })
    expect(go).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Override reason'), { target: { value: '  Plant manager approved the cut  ' } })
    fireEvent.click(go)
    await waitFor(() => expect(issue).toHaveBeenLastCalledWith(1, { machine_id: 3, capability_override_reason: 'Plant manager approved the cut' }))
  })

  it('hides the override form when the user cannot override', async () => {
    vi.spyOn(co, 'getCuttingOrderMachines').mockResolvedValue(machines({ can_override: false }))
    vi.spyOn(co, 'issueCuttingOrder').mockRejectedValue(axiosErr(block(false)))
    await pick()
    fireEvent.click(screen.getByRole('button', { name: 'Issue plate' }))
    expect(await screen.findByText(/ask someone with override permission/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Override reason')).toBeNull()
    expect(screen.getByRole('button', { name: 'Issue plate' })).toBeDisabled()
  })

  it('requires a machine when the server says machine_required', async () => {
    vi.spyOn(co, 'getCuttingOrderMachines').mockResolvedValue(machines())
    wrap(<CuttingOrderIssueDialog coId={1} onClose={() => {}} onIssued={() => {}} />)
    await screen.findByRole('option', { name: /CNC-1/ })
    expect(screen.getByRole('button', { name: 'Issue plate' })).toBeDisabled()
  })
})
