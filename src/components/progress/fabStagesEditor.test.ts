import { rowsProblem, splitEvenly, type Row } from './fabStagesEditor'

const row = (name: string, weight: number, id?: number): Row => ({ key: name, id, name, weight: String(weight) })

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
