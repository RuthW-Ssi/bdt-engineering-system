import { render, fireEvent, screen } from '@testing-library/react'
import { FabStagesModal } from './FabStagesModal'

const applyPreset = { mutate: vi.fn(), isPending: false }
const savePreset = { mutate: vi.fn(), isPending: false }
const deletePreset = { mutate: vi.fn(), isPending: false }
const preview = { mutate: vi.fn(), reset: vi.fn(), data: undefined as unknown, isPending: false, isSuccess: false }
const previewUpdate = { mutate: vi.fn(), reset: vi.fn(), data: undefined as unknown, isPending: false, isError: false, error: null as unknown }
let fabStages: unknown
let presets: unknown

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }))
vi.mock('../../hooks/useProjectProgress', () => ({
  useFabStages: () => ({ data: fabStages, isLoading: false }),
  useFabPresets: () => ({ data: presets, isLoading: false }),
  usePreviewFabPreset: () => preview,
  useApplyFabPreset: () => applyPreset,
  useSaveFabPreset: () => savePreset,
  useDeleteFabPreset: () => deletePreset,
  usePreviewFabPresetUpdate: () => previewUpdate,
}))

const STAGES = [
  { id: 1, name: 'Cut', weight: 40, seq: 1, active: true, legacy_key: null },
  { id: 2, name: 'Weld', weight: 60, seq: 2, active: true, legacy_key: null },
]
const GALV = { id: 9, name: 'Warehouse — galvanized', used_by: 2, projects: [] as string[], items: [{ name: 'cut', weight: 30, seq: 1 }, { name: 'Galvanize', weight: 70, seq: 2 }] }
const weights = () => screen.getAllByLabelText('Weight') as HTMLInputElement[]

beforeEach(() => { presets = { presets: [GALV], can_edit: true } })
afterEach(() => vi.clearAllMocks())

describe('FabStagesModal — project side is read-only (option ข)', () => {
  it('shows the stages and the preset they came from, with no way to edit them here', () => {
    fabStages = { stages: STAGES, can_edit: true, preset: { id: 9, name: 'Warehouse — galvanized', changed_since_applied: false } }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    expect(screen.getAllByTestId('stage-row').map(r => r.textContent)).toEqual(['1Cut40%', '2Weld60%'])
    expect(screen.queryAllByLabelText('Weight')).toHaveLength(0) // a plain list, nothing to type into
    expect(screen.queryByRole('button', { name: 'Save stages' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Add stage/ })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save as new preset' })).toBeNull()
  })
})

describe('FabStagesModal — presets', () => {
  it('a project with no stages opens on the preset picker; a card opens that preset', () => {
    fabStages = { stages: [], can_edit: true, preset: null }
    render(<FabStagesModal projectCode="0X998" onClose={() => {}} />)
    expect(screen.getByText('Start from a preset')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Start from blank' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /cut 30 · Galvanize 70/ }))
    expect((screen.getByLabelText('Preset name') as HTMLInputElement).value).toBe('Warehouse — galvanized')
  })

  it('Use for this project checks which marks drop, then applies only after the confirm', () => {
    fabStages = { stages: STAGES, can_edit: true, preset: null }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /^Warehouse — galvanized/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Use for this project' }))
    expect(preview.mutate).toHaveBeenCalledWith(9)
    expect(applyPreset.mutate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Use for 0X999' }))
    expect(applyPreset.mutate.mock.calls[0][0]).toBe(9)
  })

  it('an edited preset must be saved before it can be used for the project', () => {
    fabStages = { stages: STAGES, can_edit: true, preset: null }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /^Warehouse — galvanized/ }))
    fireEvent.change(weights()[0], { target: { value: '20' } })
    fireEvent.change(weights()[1], { target: { value: '80' } })
    expect((screen.getByRole('button', { name: 'Use for this project' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Save preset' }))
    expect(savePreset.mutate.mock.calls[0][0]).toEqual({ id: 9, body: { name: 'Warehouse — galvanized', items: [{ name: 'cut', weight: 20 }, { name: 'Galvanize', weight: 80 }] } })
  })

  it('a weight is capped at 100 as it is typed', () => {
    fabStages = { stages: STAGES, can_edit: true, preset: null }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /^Warehouse — galvanized/ }))
    fireEvent.change(weights()[0], { target: { value: '150' } })
    expect(weights()[0].value).toBe('100')
  })

  it('a new preset needs a name and a valid list before it can be saved', () => {
    fabStages = { stages: STAGES, can_edit: true, preset: null }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /New preset/ }))
    const save = screen.getByRole('button', { name: 'Save preset' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Preset name'), { target: { value: 'Plate only' } })
    fireEvent.click(screen.getByRole('button', { name: /Add stage/ }))
    fireEvent.change(screen.getByLabelText('Stage name'), { target: { value: 'Cut' } })
    fireEvent.change(screen.getByLabelText('Weight'), { target: { value: '100' } })
    fireEvent.click(save)
    expect(savePreset.mutate.mock.calls[0][0]).toEqual({ id: undefined, body: { name: 'Plate only', items: [{ name: 'Cut', weight: 100 }] } })
  })

  it('a user who cannot edit sees presets but no buttons that change anything', () => {
    fabStages = { stages: STAGES, can_edit: false, preset: null }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /^Warehouse — galvanized/ }))
    expect(screen.queryByRole('button', { name: 'Use for this project' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete preset' })).toBeNull()
    expect(screen.queryAllByLabelText('Weight')).toHaveLength(0)
  })
})

describe('FabStagesModal — the preset this project already uses', () => {
  it('unchanged since it was applied: no Use button, an "In use" label instead (also in the list)', () => {
    fabStages = { stages: STAGES, can_edit: true, preset: { id: 9, name: 'Warehouse — galvanized', changed_since_applied: false } }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    expect(screen.getAllByText('In use').length).toBeGreaterThan(0) // marked in the left list
    fireEvent.click(screen.getByRole('button', { name: /^Warehouse — galvanized/ }))
    expect(screen.queryByRole('button', { name: 'Use for this project' })).toBeNull()
    expect(screen.getByText('In use by this project')).toBeTruthy()
  })

  it('saving a preset that projects use asks first, listing each project, then saves', () => {
    presets = { presets: [{ ...GALV, projects: ['0X240', '0X999'] }], can_edit: true }
    fabStages = { stages: STAGES, can_edit: true, preset: { id: 9, name: 'Warehouse — galvanized', changed_since_applied: false } }
    previewUpdate.data = { projects: [{ code: '0X240', dropping: [] }, { code: '0X999', dropping: [{ mark: 'B1', zone: 'Zone-A', from: 100, to: 70 }] }] }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /^Warehouse — galvanized/ }))
    fireEvent.change(weights()[0], { target: { value: '20' } })
    fireEvent.change(weights()[1], { target: { value: '80' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save preset' }))
    expect(previewUpdate.mutate).toHaveBeenCalled()
    expect(savePreset.mutate).not.toHaveBeenCalled()
    expect(screen.getByText(/1 mark at 100% will drop/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Delete preset' })).toBeNull() // not while confirming a save
    fireEvent.click(screen.getByRole('button', { name: 'Save and update 2 projects' }))
    expect(savePreset.mutate.mock.calls[0][0]).toEqual({ id: 9, body: { name: 'Warehouse — galvanized', items: [{ name: 'cut', weight: 20 }, { name: 'Galvanize', weight: 80 }] } })
  })

  it('a renamed stage is sent with its old name, and the confirm says what each project gains, hides and renames', () => {
    presets = { presets: [{ ...GALV, projects: ['0X999'] }], can_edit: true }
    fabStages = { stages: STAGES, can_edit: true, preset: { id: 9, name: 'Warehouse — galvanized', changed_since_applied: false } }
    previewUpdate.data = { projects: [{ code: '0X999', dropping: [], added: ['Paint'], hidden: ['Galvanize'], renamed: [{ from: 'cut', to: 'Cutting' }] }] }
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /^Warehouse — galvanized/ }))
    fireEvent.change(screen.getAllByLabelText('Stage name')[0], { target: { value: 'Cutting' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save preset' }))
    expect(screen.getByText(/Renamed: cut → Cutting/)).toBeTruthy()
    expect(screen.getByText(/Hidden: Galvanize/)).toBeTruthy()
    expect(screen.getByText(/Added: Paint/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save and update 1 project' }))
    expect(savePreset.mutate.mock.calls[0][0].body.items).toEqual([{ name: 'Cutting', weight: 30, from: 'cut' }, { name: 'Galvanize', weight: 70 }])
  })

  // Review M5: a confirm never shows an older draft's result, and a failed check blocks the save.
  it('Back clears the previous check; a failed check shows its reason and blocks the save', () => {
    presets = { presets: [{ ...GALV, projects: ['0X999'] }], can_edit: true }
    fabStages = { stages: STAGES, can_edit: true, preset: { id: 9, name: 'Warehouse — galvanized', changed_since_applied: false } }
    previewUpdate.data = undefined
    render(<FabStagesModal projectCode="0X999" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /^Warehouse — galvanized/ }))
    previewUpdate.reset.mockClear() // opening a preset clears too; count from here
    fireEvent.change(weights()[0], { target: { value: '20' } })
    fireEvent.change(weights()[1], { target: { value: '80' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save preset' }))
    expect(previewUpdate.reset).toHaveBeenCalledTimes(1) // cleared before the new check
    fireEvent.click(screen.getByRole('button', { name: 'Back', exact: true } as never))
    expect(previewUpdate.reset).toHaveBeenCalledTimes(2)
    previewUpdate.isError = true
    previewUpdate.error = { response: { data: { message: 'Preset 9 not found' } } }
    fireEvent.click(screen.getByRole('button', { name: 'Save preset' }))
    expect(screen.getByText(/Preset 9 not found/)).toBeTruthy()
    expect((screen.getByRole('button', { name: /Save and update/ }) as HTMLButtonElement).disabled).toBe(true)
    previewUpdate.isError = false
    previewUpdate.error = null
  })
})
