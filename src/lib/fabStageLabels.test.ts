import { fieldLabel, setStageLabels, subscribeStageLabels, stageLabelsVersion } from './fabStageLabels'

// Review M8: labels are read during render, so a component drawn before the
// stages load must hear about them and re-render.
it('tells subscribers when stage names arrive, and labels use them', () => {
  const heard = vi.fn()
  const unsubscribe = subscribeStageLabels(heard)
  const before = stageLabelsVersion()
  expect(fieldLabel('stage:41')).toBe('Fab stage')
  setStageLabels([{ id: 41, name: 'Galvanize', weight: 100, seq: 1, active: true, legacy_key: null }])
  expect(heard).toHaveBeenCalledTimes(1)
  expect(stageLabelsVersion()).not.toBe(before)
  expect(fieldLabel('stage:41')).toBe('Galvanize')
  unsubscribe()
})
