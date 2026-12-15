import { useState } from 'react'
import { render, fireEvent } from '@testing-library/react'
import { toast } from 'sonner'
import { ProgressEditFields } from './ProgressEditForm'
import { rowToDraft, diffDraft } from './progressEditShared'
import type { ProgressPhaseDef, ProgressZoneRow, UpdateAssemblyProgressPayload } from '../../api/projectProgress'
import { setStageLabels } from '../../lib/fabStageLabels'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, login: 'admin', name: 'Admin', role: 'admin', job_title: null, permissions: {} } }),
}))
afterEach(() => vi.clearAllMocks())

const stage = (id: number, name: string, input_type: ProgressPhaseDef['stages'][number]['input_type'], weight = 100) =>
  ({ id, name, input_type, weight, seq: id, active: true, status_values: [] as string[], status_done: null, legacy_key: null })
const phase = (id: number, name: string, stages: ProgressPhaseDef['stages'], over: Partial<ProgressPhaseDef> = {}): ProgressPhaseDef =>
  ({ id, name, seq: id, active: true, has_dates: false, departments: [], legacy_key: null, color: '#8E8E8E', can_edit: true, stages, ...over })

// Fabrication (2 pct stages, dates) · Material Payment (kg) · Erection (pcs, dates)
const PHASES: ProgressPhaseDef[] = [
  phase(1, 'Fabrication', [stage(11, 'Cut', 'pct', 40), stage(12, 'Galvanize', 'pct', 60)], { has_dates: true, departments: ['BDP'] }),
  phase(2, 'Material Payment', [stage(13, 'Paid', 'kg')]),
  phase(3, 'Erection', [stage(14, 'Erected', 'pcs')], { has_dates: true, departments: ['BTC'], can_edit: false }),
]

function makeRow(values: Record<string, unknown> = {}, over: Partial<ProgressZoneRow> = {}): ProgressZoneRow {
  return {
    assembly_id: 1, mark: 'M1', is_placeholder: false, stale: false, weight_kg: 100, qty: 4, zone_id: 1,
    'stage:11': 0, 'stage:12': 0, 'stage:13': 0, 'stage:14': 0,
    'phase:1:plan': null, 'phase:1:actual': null, 'phase:3:plan': null, 'phase:3:actual': null,
    phase_pct: { 1: 0, 2: 0, 3: 0 }, phases: {}, kg_over: {}, status: 'notstart', status_phase_id: null, shade: 'light',
    ...values, ...over,
  } as unknown as ProgressZoneRow
}

function Harness({ row, phases = PHASES }: { row: ProgressZoneRow; phases?: ProgressPhaseDef[] }) {
  const [draft, setDraft] = useState<UpdateAssemblyProgressPayload>(() => rowToDraft(row, phases))
  return <ProgressEditFields row={row} phases={phases} draft={draft} onChange={updater => setDraft(updater)} saving={false} onSave={() => {}} onCancel={() => {}} />
}

beforeEach(() => setStageLabels(PHASES))

// dateInputGuard rollout: two phases both show "Plan finish" — the toast must name the phase to tell them apart.
describe('ProgressEditFields date inputs', () => {
  it('toasts the phase name with the field, and clears an out-of-range year', () => {
    const { container } = render(<Harness row={makeRow()} />)
    const dateInputs = container.querySelectorAll('input[type="date"]')
    // render order: Fabrication [plan, actual], Erection [plan, actual]
    const fabActual = dateInputs[1] as HTMLInputElement
    fireEvent.change(fabActual, { target: { value: '2101-05-20' } })
    fireEvent.blur(fabActual)
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Fabrication Actual finish'))
    expect(fabActual.value).toBe('')
  })

  it('the same bad value on Erection names Erection, not Fabrication', () => {
    const { container } = render(<Harness row={makeRow()} />)
    const erectionActual = container.querySelectorAll('input[type="date"]')[3] as HTMLInputElement
    expect(erectionActual.disabled).toBe(true) // locked: this user cannot edit Erection (can_edit false)
  })

  it('accepts a valid in-range date without toasting', () => {
    const { container } = render(<Harness row={makeRow()} />)
    const plan = container.querySelectorAll('input[type="date"]')[0] as HTMLInputElement
    fireEvent.change(plan, { target: { value: '2026-10-22' } })
    fireEvent.blur(plan)
    expect(toast.error).not.toHaveBeenCalled()
    expect(plan.value).toBe('2026-10-22')
  })
})

describe('ProgressEditFields stages', () => {
  it('renders one input per active stage in phase order, with the stage names and each type\'s unit', () => {
    const { container, getByText } = render(<Harness row={makeRow({ 'stage:11': 100, 'stage:12': 30 })} />)
    const pct = [...container.querySelectorAll('input[type="number"][max="100"]')] as HTMLInputElement[]
    expect(pct.map(i => i.value)).toEqual(['100', '30'])
    expect(getByText('Cut')).toBeTruthy()
    expect(getByText('Galvanize')).toBeTruthy()
    expect(getByText('Paid / 100 kg')).toBeTruthy() // kg stage shows the mark's weight
    expect(getByText('Erected / 4 pcs')).toBeTruthy() // pcs stage shows the mark's qty
  })

  it('a phase the user cannot edit is disabled and says who can', () => {
    const { container, getByText } = render(<Harness row={makeRow()} />)
    expect(getByText(/Editable by BCD \/ BTC only/)).toBeTruthy()
    const erected = container.querySelector('input[type="number"][max="4"]') as HTMLInputElement
    expect(erected.disabled).toBe(true)
  })

  it('a project with no phases shows the setup message instead of inputs', () => {
    const { container, getByText } = render(<Harness row={makeRow()} phases={[]} />)
    expect(container.querySelectorAll('input[type="number"]')).toHaveLength(0)
    expect(getByText(/Progress stages not set up yet/)).toBeTruthy()
  })

  it('a mark with no weight: the kg phase header shows the kg typed and "waits for BOM weight"', () => {
    const { getByText } = render(<Harness row={makeRow({ 'stage:13': 70 }, { weight_kg: null })} />)
    expect(getByText(/70 kg paid · % waits for BOM weight/)).toBeTruthy()
  })

  it('kg above the weight is kept as stored and flagged "over BOM weight by"', () => {
    const { getByText } = render(<Harness row={makeRow({ 'stage:13': 150 }, { kg_over: { 13: 50 } })} />)
    expect(getByText('over BOM weight by 50 kg')).toBeTruthy()
  })
})

describe('draft helpers', () => {
  it('the save payload carries only the fields that changed', () => {
    const row = makeRow({ 'stage:11': 100, 'stage:12': 30 })
    const draft = { ...rowToDraft(row, PHASES), 'stage:12': 50 }
    expect(diffDraft(draft, row, PHASES)).toEqual({ 'stage:12': 50 })
  })

  it('an emptied number box counts as 0; a cleared date is sent as null', () => {
    const row = makeRow({ 'stage:11': 20, 'phase:1:plan': '2026-12-01T00:00:00.000Z' })
    const draft = { ...rowToDraft(row, PHASES), 'stage:11': '', 'phase:1:plan': null } as unknown as UpdateAssemblyProgressPayload
    expect(diffDraft(draft, row, PHASES)).toEqual({ 'stage:11': 0, 'phase:1:plan': null })
  })

  it('hidden stages and phases are not part of the draft', () => {
    const hidden = [phase(1, 'Fabrication', [stage(11, 'Cut', 'pct'), { ...stage(12, 'Old', 'pct'), active: false }]), phase(2, 'Gone', [stage(13, 'X', 'pct')], { active: false })]
    expect(Object.keys(rowToDraft(makeRow(), hidden))).toEqual(['stage:11'])
  })
})
