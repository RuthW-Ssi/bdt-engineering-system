import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { MobileProgressFormFields } from './MobileProgressFormFields'
import type { ProgressPhaseDef, ProgressZoneRow } from '../../api/projectProgress'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('../ui/ConfirmDialog', () => ({ useConfirm: () => vi.fn() }))
vi.mock('../../hooks/usePermission', () => ({ usePermission: () => true }))
vi.mock('./MobileDateWheelPicker', () => ({ MobileDateWheelPicker: () => null }))

const PAY: ProgressPhaseDef = {
  id: 2, name: 'Material Payment', seq: 1, active: true, has_dates: false, departments: [], legacy_key: null, color: '#2E9E5F', can_edit: true,
  stages: [{ id: 13, name: 'Paid', input_type: 'kg', weight: 100, seq: 1, active: true, status_values: [], status_done: null, legacy_key: null }],
}
vi.mock('../../hooks/useProjectProgress', () => ({
  useUpdateAssemblyProgress: () => ({ mutate: vi.fn() }),
  useDeletePlaceholderAssembly: () => ({ mutate: vi.fn() }),
  useProgressStages: () => ({ data: { phases: [PAY] } }),
}))

const row = (kg: number, over: Partial<ProgressZoneRow> = {}) =>
  ({ assembly_id: 1, mark: 'M1', is_placeholder: false, weight_kg: 100, qty: 1, 'stage:13': kg, phase_pct: { 2: 100 }, phases: {}, kg_over: {}, ...over }) as unknown as ProgressZoneRow
const show = (r: ProgressZoneRow) => render(<MemoryRouter><MobileProgressFormFields code="0X220" row={r} variant="page" /></MemoryRouter>)

describe('MobileProgressFormFields — kg over the BOM weight', () => {
  it('stored kg above the weight: "over BOM weight by N kg" in red under the box', () => {
    const { getByText } = show(row(150, { kg_over: { 13: 50 } }))
    const msg = getByText('over BOM weight by 50 kg')
    expect(msg.className).toContain('text-ssi-600')
  })

  it('kg exactly equal to the weight: no over message', () => {
    const { queryByText } = show(row(100))
    expect(queryByText(/over BOM weight/)).toBeNull()
  })
})
