import { fieldLabel, setStageLabels, subscribeStageLabels, stageLabelsVersion } from './fabStageLabels'
import type { ProgressPhaseDef } from '../api/projectProgress'

const phase = (over: Partial<ProgressPhaseDef> = {}): ProgressPhaseDef => ({
  id: 7, name: 'Fabrication', seq: 1, active: true, has_dates: true, departments: [], legacy_key: null, color: '#D48A0F', can_edit: true,
  stages: [{ id: 41, name: 'Galvanize', input_type: 'pct', weight: 100, seq: 1, active: true, status_values: [], status_done: null, legacy_key: null }],
  ...over,
})

// Review M8: labels are read during render, so a component drawn before the
// stages load must hear about them and re-render.
it('tells subscribers when stage names arrive, and labels use them', () => {
  const heard = vi.fn()
  const unsubscribe = subscribeStageLabels(heard)
  const before = stageLabelsVersion()
  expect(fieldLabel('stage:41')).toBe('Stage')
  setStageLabels([phase()])
  expect(heard).toHaveBeenCalledTimes(1)
  expect(stageLabelsVersion()).not.toBe(before)
  expect(fieldLabel('stage:41')).toBe('Galvanize')
  unsubscribe()
})

it('labels phase dates "<Phase> plan / actual", and marks hidden stages and phases', () => {
  setStageLabels([
    phase(),
    phase({ id: 8, name: 'Painting', active: false, stages: [{ id: 50, name: 'Coat', input_type: 'pct', weight: 100, seq: 1, active: true, status_values: [], status_done: null, legacy_key: null }] }),
  ])
  expect(fieldLabel('phase:7:plan')).toBe('Fabrication plan')
  expect(fieldLabel('phase:7:actual')).toBe('Fabrication actual')
  expect(fieldLabel('phase:8:plan')).toBe('Painting plan (hidden)')
  expect(fieldLabel('stage:50')).toBe('Coat (hidden)') // its phase is hidden
  expect(fieldLabel('phase:99:plan')).toBe('Phase date')
})
