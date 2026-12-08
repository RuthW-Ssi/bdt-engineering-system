import { render, fireEvent, screen } from '@testing-library/react'
import { FabStagesModal } from './FabStagesModal'

const saveStages = { mutate: vi.fn(), isPending: false }
const savePreset = { mutate: vi.fn(), isPending: false }
const deletePreset = { mutate: vi.fn(), isPending: false }
const preview = { mutate: vi.fn(), reset: vi.fn(), data: undefined as unknown }
let fabStages: unknown
let presets: unknown

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }))
vi.mock('../../hooks/useProjectProgress', () => ({
  useFabStages: () => ({ data: fabStages, isLoading: false }),
  useFabPresets: () => ({ data: presets, isLoading: false }),
  usePreviewFabStages: () => preview,
  useSaveFabStages: () => saveStages,
  useSaveFabPreset: () => savePreset,
  useDeleteFabPreset: () => deletePreset,
}))

const STAGES = [
  { id: 1, name: 'Cut', weight: 40, seq: 1, active: true, legacy_key: null },
  { id: 2, name: 'Weld', weight: 60, seq: 2, active: true, legacy_key: null },
]
const GALV = { id: 9, name: 'Warehouse — galvanized', used_by: 2, items: [{ name: 'cut', weight: 30, seq: 1 }, { name: 'Galvanize', weight: 70, seq: 2 }] }
const saveButton = () => screen.getByRole('button', { name: 'Save stages' }) as HTMLButtonElement
const weights = () => screen.getAllByLabelText('Weight') as HTMLInputElement[]

beforeEach(() => { presets = { presets: [GALV], can_edit: true } })
afterEach(() => vi.clearAllMocks())

describe('FabStagesModal — project stages', () => {
  it('Save stays disabled until something changes and the weights total 100', () => {
    fabStages = { stages: STAGES, can_edit: true }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    expect(saveButton().disabled).toBe(true)
    fireEvent.change(weights()[0], { target: { value: '30' } })
    expect(screen.getByText('Total 90%')).toBeTruthy()
    expect(saveButton().disabled).toBe(true)
    fireEvent.change(weights()[1], { target: { value: '70' } })
    fireEvent.click(saveButton())
    expect(saveStages.mutate.mock.calls[0][0]).toEqual([{ id: 1, name: 'Cut', weight: 30 }, { id: 2, name: 'Weld', weight: 70 }])
  })

  it('duplicate names block saving', () => {
    fabStages = { stages: STAGES, can_edit: true }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.change((screen.getAllByLabelText('Stage name') as HTMLInputElement[])[1], { target: { value: 'cut' } })
    expect(screen.getByText('Two stages have the same name.')).toBeTruthy()
    expect(saveButton().disabled).toBe(true)
  })

  it('is read-only for a user who cannot edit', () => {
    fabStages = { stages: STAGES, can_edit: false }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    expect(screen.queryByRole('button', { name: 'Save stages' })).toBeNull()
    expect(weights().every(i => i.disabled)).toBe(true)
  })
})

describe('FabStagesModal — presets first', () => {
  it('a project with no stages opens on the preset picker; picking one fills the editor to save', () => {
    fabStages = { stages: [], can_edit: true }
    render(<FabStagesModal projectCode="0X998" onClose={() => {}} />)
    expect(screen.getByText('Start from a preset')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save stages' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /cut 30 · Galvanize 70/ }))
    fireEvent.click(saveButton())
    expect(saveStages.mutate.mock.calls[0][0]).toEqual([{ name: 'cut', weight: 30 }, { name: 'Galvanize', weight: 70 }])
  })

  it('Use for this project keeps the id (and progress) of a same-name stage', () => {
    fabStages = { stages: STAGES, can_edit: true }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /Warehouse — galvanized/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Use for this project' }))
    fireEvent.click(saveButton())
    expect(saveStages.mutate.mock.calls[0][0]).toEqual([{ id: 1, name: 'cut', weight: 30 }, { name: 'Galvanize', weight: 70 }])
  })

  it('Save as new preset sends the project list under a free name', () => {
    fabStages = { stages: STAGES, can_edit: true }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Save as new preset' }))
    expect(savePreset.mutate.mock.calls[0][0]).toEqual({ body: { name: '0X999 stages', items: [{ name: 'Cut', weight: 40 }, { name: 'Weld', weight: 60 }] } })
  })

  it('a new preset needs a name and a valid list before it can be saved', () => {
    fabStages = { stages: STAGES, can_edit: true }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /New preset/ }))
    const save = screen.getByRole('button', { name: 'Save preset' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Preset name'), { target: { value: 'Plate only' } })
    fireEvent.click(screen.getByRole('button', { name: /Add stage/ }))
    fireEvent.change(screen.getByLabelText('Stage name'), { target: { value: 'Cut' } })
    fireEvent.change(screen.getByLabelText('Weight'), { target: { value: '100' } })
    expect(save.disabled).toBe(false)
    fireEvent.click(save)
    expect(savePreset.mutate.mock.calls[0][0]).toEqual({ id: undefined, body: { name: 'Plate only', items: [{ name: 'Cut', weight: 100 }] } })
  })
})
