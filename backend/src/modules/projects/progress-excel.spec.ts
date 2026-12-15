import {
  buildProgressColumns, computeColumnGroups, configSignature, responsibleLabel, sanitizeSheetNames, computedValue, phaseFractionsOf,
  zoneTotalWeightKg, isEditableColumn,
} from './progress-excel'
import { phase, stage, standardConfig } from './progress-test-fixtures'

describe('responsibleLabel — row 3 of each phase block', () => {
  const g = (departments: string[]) => ({ key: 'phase:1', label: 'P', departments, legacy: null })
  it('lists the phase departments then BCD, no person names', () => {
    expect(responsibleLabel(g(['BDP']))).toBe('Editable by: BDP, BCD')
    expect(responsibleLabel(g([]))).toBe('Editable by: BCD')
    expect(responsibleLabel(g(['BSC', 'BTC']))).toBe('Editable by: BSC, BTC, BCD')
  })
  it('never repeats BCD', () => {
    expect(responsibleLabel(g(['BCD', 'BDP']))).toBe('Editable by: BDP, BCD')
  })
})

describe('buildProgressColumns', () => {
  const cols = buildProgressColumns(standardConfig())

  it('starts with the ten fixed columns, then one block per active phase in order', () => {
    expect(cols.slice(0, 10).map(c => c.kind)).toEqual(['index', 'zone', 'readonly', 'mark', 'readonly', 'readonly', 'readonly', 'readonly', 'readonly', 'readonly'])
    expect(computeColumnGroups(cols).map(g => g.label)).toEqual(['Fabrication', 'Material Payment', 'Transportation', 'Erection'])
  })

  it('each stage is a column of its input type, keyed stage:<id>; dates are phase:<id>:plan|actual', () => {
    expect(cols.filter(c => c.stageId != null).map(c => [c.field, c.kind])).toEqual([
      ['stage:1', 'pct'], ['stage:2', 'pct'], ['stage:3', 'kg'], ['stage:4', 'pcs'], ['stage:5', 'pcs'],
    ])
    expect(cols.filter(c => c.kind === 'date').map(c => c.field)).toEqual(['phase:1:plan', 'phase:1:actual', 'phase:3:plan', 'phase:3:actual', 'phase:4:plan', 'phase:4:actual'])
  })

  it('a phase without dates has no date columns; computed and readonly columns are not editable', () => {
    expect(cols.filter(c => c.phaseId === 2 && c.kind === 'date')).toHaveLength(0)
    expect(cols.filter(isEditableColumn).every(c => ['pct', 'pcs', 'kg', 'date', 'status'].includes(c.kind))).toBe(true)
    expect(cols.find(c => c.kind === 'computed')).toBeDefined()
  })

  it('skips hidden phases and hidden stages; a status stage carries its value list', () => {
    const config = [
      phase(1, [stage(1, { weight: 100 }), stage(2, { weight: 0, active: false })]),
      phase(2, [stage(3)], { active: false }),
      phase(3, [stage(4, { input_type: 'status', status_values: ['Open', 'Done'], status_done: 'Done' })]),
    ]
    const c = buildProgressColumns(config)
    expect(c.filter(x => x.stageId != null).map(x => x.stageId)).toEqual([1, 4])
    expect(c.find(x => x.stageId === 4)).toMatchObject({ kind: 'status', statusValues: ['Open', 'Done'] })
  })

  it('configSignature changes when a phase or stage changes, not when a weight does', () => {
    const base = configSignature(standardConfig())
    const changed = standardConfig()
    changed[0].stages[0].input_type = 'pcs'
    expect(configSignature(changed)).not.toBe(base)
    const reweighted = standardConfig()
    reweighted[0].stages[0].weight = 50
    expect(configSignature(reweighted)).toBe(base)
  })
})

describe('computed columns', () => {
  const config = standardConfig()
  const cols = buildProgressColumns(config)
  const computed = (phaseId: number) => cols.find(c => c.kind === 'computed' && c.phaseId === phaseId)!

  it('Fabrication % = Σ weight × fraction, rounded to a whole number', () => {
    const fr = phaseFractionsOf(config, { 'stage:1': 100, 'stage:2': 50 }, { qty: 1, weightKg: 100 })
    expect(computedValue(computed(1), { qty: 1, weight_kg: 100 }, fr, 100)).toBe(80)
  })

  it('a kg phase on a mark with no weight is blank (waits for the BOM weight)', () => {
    const fr = phaseFractionsOf(config, { 'stage:3': 50 }, { qty: 1, weightKg: null })
    expect(fr.get(2)).toBeNull()
    expect(computedValue(computed(2), { qty: 1, weight_kg: null }, fr, 0)).toBeNull()
  })

  it('a mark with no progress at all is blank, not 0', () => {
    expect(computedValue(computed(1), { qty: 1, weight_kg: 100 }, null, 100)).toBeNull()
  })

  it('zone total weight = Σ weight × qty', () => {
    expect(zoneTotalWeightKg([{ weight_kg: 10, qty: 3 }, { weight_kg: null, qty: 2 }, { weight_kg: 5, qty: null }])).toBe(35)
  })
})

describe('sanitizeSheetNames', () => {
  it('strips forbidden characters, truncates to 31 and dedupes', () => {
    expect(sanitizeSheetNames(['A:B/C', 'Zone', 'Zone', 'x'.repeat(40)])).toEqual(['ABC', 'Zone', 'Zone~1', 'x'.repeat(31)])
  })
})
