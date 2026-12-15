import { makeColumnOf, HIST_HIDDEN, chipLabel, histVal, sourceNote } from './markHistory'
import type { ProgressPhaseDef } from '../../api/projectProgress'

const phase = (id: number, name: string, stageIds: number[], over: Partial<ProgressPhaseDef> = {}): ProgressPhaseDef => ({
  id, name, seq: id, active: true, has_dates: true, departments: [], legacy_key: null, color: '#8E8E8E', can_edit: true,
  stages: stageIds.map(s => ({ id: s, name: `S${s}`, input_type: 'pct' as const, weight: 100, seq: s, active: true, status_values: [], status_done: null, legacy_key: null })), ...over,
})
const change = (field: string, over: object = {}) => ({ field, label: null, unit: null, old: null, new: null, ...over })

describe('makeColumnOf — which phase a history change belongs to', () => {
  const phases = [phase(1, 'Fabrication', [10]), phase(2, 'Paid', [20], { legacy_key: 'payment' }), phase(3, 'Old', [30], { active: false })]
  const col = makeColumnOf(phases)

  it('stage and date fields go to their phase', () => {
    expect(col(change('stage:10'))).toBe(1)
    expect(col(change('phase:1:plan'))).toBe(1)
  })
  it('an old payment_status entry goes to the payment phase even when it was renamed (legacy key)', () => {
    expect(col(change('payment_status'))).toBe(2)
  })
  it('a hidden phase, an unknown field and an unknown stage are hidden', () => {
    expect(col(change('stage:30'))).toBe(HIST_HIDDEN)
    expect(col(change('phase:3:actual'))).toBe(HIST_HIDDEN)
    expect(col(change('stage:99'))).toBe(HIST_HIDDEN)
    expect(col(change('loaded_pcs'))).toBe(HIST_HIDDEN)
  })
  it('no payment phase → the old payment_status entry is hidden', () => {
    expect(makeColumnOf([phase(1, 'Fabrication', [10])])(change('payment_status'))).toBe(HIST_HIDDEN)
  })
})

describe('history labels and values', () => {
  it('dates show as Plan / Actual chips, other fields keep the server label', () => {
    expect(chipLabel(change('phase:1:plan'))).toBe('Plan')
    expect(chipLabel(change('phase:1:actual'))).toBe('Actual')
    expect(chipLabel(change('payment_status', { label: 'Material Payment (old status)' }))).toBe('Material Payment (old status)')
    expect(chipLabel(change('phase:1:plan', { label: 'Old plan (hidden)' }))).toBe('Old plan (hidden)')
  })
  it('values: dash for none, kg with its unit, dates as dd/mm', () => {
    expect(histVal({ field: 'stage:1' }, null)).toBe('–')
    expect(histVal({ field: 'stage:3', unit: 'kg' }, '500')).toBe('500 kg')
    expect(histVal({ field: 'phase:1:plan' }, '2026-12-05')).toBe('05/12')
    expect(histVal({ field: 'payment_status' }, 'Paid')).toBe('Paid')
  })
  it('source notes', () => {
    expect(sourceNote({ source: 'import', fileName: 'p.xlsx', rolledBackBatchId: null })).toBe('Import — p.xlsx')
    expect(sourceNote({ source: 'rollback', fileName: null, rolledBackBatchId: 4 })).toBe('Rollback of #4')
    expect(sourceNote({ source: 'bulk_edit', fileName: null, rolledBackBatchId: null })).toBe('Bulk edit')
    expect(sourceNote({ source: 'manual_edit', fileName: null, rolledBackBatchId: null })).toBe('')
  })
})
