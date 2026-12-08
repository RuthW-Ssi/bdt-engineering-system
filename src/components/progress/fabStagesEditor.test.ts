import { matchPresetIntoProject, rowsProblem, splitEvenly, rowsToInput, type Row } from './fabStagesEditor'

const row = (name: string, weight: number, id?: number): Row => ({ key: name, id, name, weight: String(weight) })
const preset = (items: [string, number][]) => ({ id: 1, name: 'P', used_by: 0, items: items.map(([name, weight], i) => ({ name, weight, seq: i + 1 })) })

describe('matchPresetIntoProject', () => {
  it('keeps the id of a same-name stage (any case), adds the rest without an id, drops what the preset lacks', () => {
    const current = [row('Cut', 50, 11), row('Paint', 50, 12)]
    const out = matchPresetIntoProject(preset([['cut', 40], ['Galvanize', 60]]), current)
    expect(rowsToInput(out)).toEqual([{ id: 11, name: 'cut', weight: 40 }, { name: 'Galvanize', weight: 60 }])
  })

  it('into an empty project every stage is new', () => {
    expect(rowsToInput(matchPresetIntoProject(preset([['Cut', 100]]), []))).toEqual([{ name: 'Cut', weight: 100 }])
  })
})

describe('rowsProblem', () => {
  it('names what blocks a save', () => {
    expect(rowsProblem([])).toBe('empty')
    expect(rowsProblem([row(' ', 100)])).toBe('name')
    expect(rowsProblem([row('Cut', 50), row('cut ', 50)])).toBe('duplicate')
    expect(rowsProblem([row('Cut', 90)])).toBe('total')
    expect(rowsProblem([row('Cut', 100)])).toBe('')
  })
})

it('splitEvenly spreads the remainder over the first stages', () => {
  expect(splitEvenly([row('A', 0), row('B', 0), row('C', 0)]).map(r => r.weight)).toEqual(['34', '33', '33'])
})
