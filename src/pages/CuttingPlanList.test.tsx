import { TABS, tabFromParam } from './CuttingPlanList'

describe('Cutting Plan tabs', () => {
  // 2026-11-26 user report: the remnant register is its own tab (Plate + Shape remnants); the test benches come last,
  // CP-Plate-Test (CPP-ST-001) after CP-Shape-Test
  it('has Remnants after Plate and Shape, then CP-Shape-Test and CP-Plate-Test', () => {
    expect(TABS.map(t => t.label)).toEqual(['Plate', 'Shape', 'Remnants', 'CP-Shape-Test', 'CP-Plate-Test'])
  })
  it('reads the tab from ?tab=, Plate by default', () => {
    expect(tabFromParam(null)).toBe('plate')
    expect(tabFromParam('shape')).toBe('shape')
    expect(tabFromParam('shape-test')).toBe('shape-test')
    expect(tabFromParam('plate-test')).toBe('plate-test')
    expect(tabFromParam('remnants')).toBe('remnants')
    expect(tabFromParam('nope')).toBe('plate')
  })
})
