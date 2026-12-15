import { rowsProblem, splitEvenly, rowsToInput, rollupBasis, dropsByPhase, phaseDepartmentOptions, editableByText, type PhaseRow, type StageRow } from './progressStagesEditor'

const stage = (name: string, weight: number, over: Partial<StageRow> = {}): StageRow =>
  ({ key: name, name, input_type: 'pct', weight: String(weight), status_values: [], status_done: null, ...over })
const phase = (name: string, stages: StageRow[], over: Partial<PhaseRow> = {}): PhaseRow =>
  ({ key: name, name, has_dates: false, departments: [], legacy_key: null, color: '#8E8E8E', open: true, stages, ...over })

describe('rowsProblem', () => {
  it('names what blocks a save', () => {
    expect(rowsProblem([])).toMatch(/at least one phase/)
    expect(rowsProblem([phase(' ', [stage('Cut', 100)])])).toMatch(/needs a name/)
    expect(rowsProblem([phase('A', [stage('Cut', 100)]), phase('a ', [stage('Cut', 100)])])).toMatch(/same name/)
    expect(rowsProblem([phase('A', [])])).toMatch(/at least one stage/)
    expect(rowsProblem([phase('A', [stage('Cut', 50), stage('cut ', 50)])])).toMatch(/same name/)
    expect(rowsProblem([phase('A', [stage('Cut', 90)])])).toMatch(/add up to 100/)
    expect(rowsProblem([phase('A', [stage('Cut', 100)])])).toBe('')
  })

  it('a status stage needs 2–10 different values and a done value from them', () => {
    const st = (vals: string[], done: string | null) => [phase('A', [stage('S', 100, { input_type: 'status', status_values: vals, status_done: done })])]
    expect(rowsProblem(st(['a'], 'a'))).toMatch(/2 to 10/)
    expect(rowsProblem(st(['a', 'A'], 'a'))).toMatch(/repeated/)
    expect(rowsProblem(st(['a', 'b'], null))).toMatch(/means done/)
    expect(rowsProblem(st(['a', 'b'], 'b'))).toBe('')
  })
})

it('splitEvenly spreads the remainder over the first stages', () => {
  expect(splitEvenly([stage('A', 0), stage('B', 0), stage('C', 0)]).map(r => r.weight)).toEqual(['34', '33', '33'])
})

describe('rowsToInput', () => {
  it('a renamed phase / stage carries its old name in `from`; an unchanged one does not', () => {
    const out = rowsToInput([phase(' Fab shop ', [stage(' Cutting ', 100, { orig: 'Cut' })], { orig: 'Fabrication' }), phase('Erection', [stage('Erected', 100, { orig: 'Erected' })], { orig: 'Erection' })])
    expect(out[0]).toMatchObject({ name: 'Fab shop', from: 'Fabrication' })
    expect(out[0].stages[0]).toMatchObject({ name: 'Cutting', from: 'Cut', weight: 100 })
    expect(out[1]).not.toHaveProperty('from')
    expect(out[1].stages[0]).not.toHaveProperty('from')
  })

  it('status values are sent only for a status stage', () => {
    const out = rowsToInput([phase('A', [stage('S', 50, { status_values: ['a', 'b'], status_done: 'b' }), stage('T', 50, { input_type: 'status', status_values: ['a', 'b'], status_done: 'b' })])])
    expect(out[0].stages[0]).toMatchObject({ status_values: [], status_done: null })
    expect(out[0].stages[1]).toMatchObject({ status_values: ['a', 'b'], status_done: 'b' })
  })
})

it('rollupBasis: pieces only when every stage is pcs', () => {
  expect(rollupBasis([stage('A', 50, { input_type: 'pcs' }), stage('B', 50, { input_type: 'pcs' })])).toMatch(/pieces/)
  expect(rollupBasis([stage('A', 50, { input_type: 'pcs' }), stage('B', 50, { input_type: 'kg' })])).toMatch(/weight/)
  expect(rollupBasis([])).toMatch(/weight/)
})

it('departments: BCD is never offered and always shown first', () => {
  expect(phaseDepartmentOptions(['BCD', 'BDP', 'BSC'], ['BSC'])).toEqual(['BDP'])
  expect(editableByText(['BDP'])).toBe('BCD, BDP')
})

it('dropsByPhase counts marks per phase', () => {
  expect(dropsByPhase([{ phase: 'A' }, { phase: 'B' }, { phase: 'A' }])).toEqual([['A', 2], ['B', 1]])
})
