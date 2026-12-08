import { useState } from 'react'
import { render, fireEvent } from '@testing-library/react'
import { toast } from 'sonner'
import { ProgressEditFields } from './ProgressEditForm'
import { rowToDraft, diffDraft } from './progressEditShared'
import type { ProgressZoneRow, UpdateAssemblyProgressPayload } from '../../api/projectProgress'
import { setStageLabels } from '../../lib/fabStageLabels'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 1, login: 'admin', name: 'Admin', role: 'admin', job_title: null, permissions: {} } }),
}))
afterEach(() => vi.clearAllMocks())

// 2026-10-22 (dateInputGuard rollout): ProgressEditFields renders three
// date-pair sections (Fab / Transport / Erection). Fab and Erection both
// show the SAME on-screen column header ("Plan Finish" / "Actual Finish")
// — DATE_GUARD_LABEL in progressEditShared.ts exists specifically to keep
// their guard toasts distinguishable. This covers that disambiguation,
// not just "the guard fires somewhere".
function makeRow(stages: Record<string, number> = { 'stage:1': 0, 'stage:2': 0 }): ProgressZoneRow {
  return {
    assembly_id: 1,
    mark: 'M1',
    is_placeholder: false,
    stale: false,
    weight_kg: 100,
    qty: 1,
    fab_plan_finish_date: null,
    fab_actual_finish_date: null,
    plan_load_date: null,
    actual_load_date: null,
    loaded_pcs: 0,
    erected_pcs: 0,
    erection_plan_finish_date: null,
    erection_actual_finish_date: null,
    payment_status: 'Not Disbursed',
    fab_pct: 0,
    load_pct: 0,
    erect_pct: 0,
    ...stages,
  } as ProgressZoneRow
}

function Harness({ row }: { row: ProgressZoneRow }) {
  const [draft, setDraft] = useState<UpdateAssemblyProgressPayload>(() => rowToDraft(row))
  return (
    <ProgressEditFields row={row} draft={draft} onChange={updater => setDraft(updater)} saving={false} onSave={() => {}} onCancel={() => {}} />
  )
}

describe('ProgressEditFields date inputs', () => {
  it('toasts "Fab Actual Finish" (not the ambiguous bare label) and clears it on an out-of-range year', () => {
    const row = makeRow()
    const { container } = render(<Harness row={row} />)
    const dateInputs = container.querySelectorAll('input[type="date"]')
    // Render order: Fab [plan, actual], Transport [plan, actual], Erection [plan, actual]
    const fabActual = dateInputs[1] as HTMLInputElement

    fireEvent.change(fabActual, { target: { value: '2101-05-20' } })
    fireEvent.blur(fabActual)

    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Fab Actual Finish'))
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('วันที่ไม่ถูกต้อง'))
    expect(fabActual.value).toBe('')
  })

  it('toasts "Erection Actual Finish" for the same out-of-range value on the Erection field — distinct from Fab', () => {
    const row = makeRow()
    const { container } = render(<Harness row={row} />)
    const dateInputs = container.querySelectorAll('input[type="date"]')
    const erectionActual = dateInputs[5] as HTMLInputElement

    fireEvent.change(erectionActual, { target: { value: '1999-01-01' } })
    fireEvent.blur(erectionActual)

    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Erection Actual Finish'))
    expect(erectionActual.value).toBe('')
  })

  it('accepts a valid in-range date without toasting', () => {
    const row = makeRow()
    const { container } = render(<Harness row={row} />)
    const dateInputs = container.querySelectorAll('input[type="date"]')
    const planLoad = dateInputs[2] as HTMLInputElement

    fireEvent.change(planLoad, { target: { value: '2026-10-22' } })
    fireEvent.blur(planLoad)

    expect(toast.error).not.toHaveBeenCalled()
    expect(planLoad.value).toBe('2026-10-22')
  })
})

// Per-project fabrication stages (2026-12-08): the form shows exactly the
// stages the row carries, named from the project's stage list.
describe('ProgressEditFields fabrication stages', () => {
  beforeEach(() => setStageLabels([
    { id: 11, name: 'Cut', weight: 40, seq: 1, active: true, legacy_key: null },
    { id: 12, name: 'Galvanize', weight: 60, seq: 2, active: true, legacy_key: null },
  ]))

  it('renders one % input per project stage, in order, with the stage names', () => {
    const { container, getByText } = render(<Harness row={makeRow({ 'stage:11': 100, 'stage:12': 30 })} />)
    const pct = [...container.querySelectorAll('input[type="number"][max="100"]')] as HTMLInputElement[]
    expect(pct.map(i => i.value)).toEqual(['100', '30'])
    expect(getByText('Cut')).toBeTruthy()
    expect(getByText('Galvanize')).toBeTruthy()
  })

  it('a project with no stages yet shows the setup message instead of % inputs', () => {
    const { container, getByText } = render(<Harness row={makeRow({})} />)
    expect(container.querySelectorAll('input[type="number"][max="100"]')).toHaveLength(0)
    expect(getByText(/ยังไม่ได้ตั้งค่าขั้นตอนการผลิตของโครงการ/)).toBeTruthy()
  })

  it('the save payload carries only the stage keys that changed', () => {
    const row = makeRow({ 'stage:11': 100, 'stage:12': 30 })
    const draft = { ...rowToDraft(row), 'stage:12': 50 }
    expect(diffDraft(draft, row)).toEqual({ 'stage:12': 50 })
  })
})
