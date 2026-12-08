import { render, fireEvent, screen } from '@testing-library/react'
import { FabStagesModal } from './FabStagesModal'

const save = { mutate: vi.fn(), isPending: false }
const preview = { mutate: vi.fn(), reset: vi.fn(), data: undefined as unknown }
let fabStages: unknown

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../../hooks/useProjectProgress', () => ({
  useFabStages: () => ({ data: fabStages, isLoading: false }),
  usePreviewFabStages: () => preview,
  useSaveFabStages: () => save,
}))

const STAGES = [
  { id: 1, name: 'Cut', weight: 40, seq: 1, active: true, legacy_key: null },
  { id: 2, name: 'Weld', weight: 60, seq: 2, active: true, legacy_key: null },
]
const saveButton = () => screen.getByRole('button', { name: 'Save stages' }) as HTMLButtonElement
const weights = () => screen.getAllByLabelText('Weight') as HTMLInputElement[]

afterEach(() => vi.clearAllMocks())

describe('FabStagesModal', () => {
  it('Save stays disabled until something changes and the weights total 100', () => {
    fabStages = { stages: STAGES, can_edit: true }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    expect(saveButton().disabled).toBe(true) // nothing changed yet

    fireEvent.change(weights()[0], { target: { value: '30' } })
    expect(screen.getByText('Total 90%')).toBeTruthy()
    expect(saveButton().disabled).toBe(true)

    fireEvent.change(weights()[1], { target: { value: '70' } })
    expect(saveButton().disabled).toBe(false)
    fireEvent.click(saveButton())
    expect(save.mutate.mock.calls[0][0]).toEqual([{ id: 1, name: 'Cut', weight: 30 }, { id: 2, name: 'Weld', weight: 70 }])
  })

  it('a new stage is sent without an id; duplicate names block saving', () => {
    fabStages = { stages: STAGES, can_edit: true }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /Add stage/ }))
    const names = screen.getAllByLabelText('Stage name') as HTMLInputElement[]
    fireEvent.change(names[2], { target: { value: 'weld' } })
    fireEvent.change(weights()[0], { target: { value: '20' } })
    fireEvent.change(weights()[2], { target: { value: '20' } })
    expect(screen.getByText('Two stages have the same name.')).toBeTruthy()
    expect(saveButton().disabled).toBe(true)
    fireEvent.change(names[2], { target: { value: 'Galvanize' } })
    fireEvent.click(saveButton())
    expect(save.mutate.mock.calls[0][0][2]).toEqual({ name: 'Galvanize', weight: 20 })
  })

  it('is read-only for a user who cannot edit', () => {
    fabStages = { stages: STAGES, can_edit: false }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Save stages' })).toBeNull()
    expect(weights().every(i => i.disabled)).toBe(true)
  })
})
