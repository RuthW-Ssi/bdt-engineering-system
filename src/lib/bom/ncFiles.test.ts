import { describe, it, expect } from 'vitest'
import { addNcFiles, ncNoPartOf } from './ncFiles'

const f = (name: string, body = 'x') => new File([body], name)

describe('addNcFiles', () => {
  it('keeps one file per name; the later same-name file replaces the earlier', () => {
    const first = f('P1.nc1', 'a')
    const again = f('P1.nc1', 'b')
    const out = addNcFiles([first, f('P2.nc1')], [again, f('P3.nc1')])
    expect(out.map(x => x.name)).toEqual(['P1.nc1', 'P2.nc1', 'P3.nc1'])
    expect(out[0]).toBe(again)
  })
})

describe('ncNoPartOf', () => {
  it('reads the NC_NO_PART answer', () => {
    expect(ncNoPartOf({ response: { data: { code: 'NC_NO_PART', message: 'm', files: ['a.nc1'] } } })).toEqual({ message: 'm', files: ['a.nc1'] })
  })
  it('ignores other errors', () => {
    expect(ncNoPartOf({ response: { data: { code: 'X' } } })).toBeNull()
    expect(ncNoPartOf(new Error('x'))).toBeNull()
  })
})
