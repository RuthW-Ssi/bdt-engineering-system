import { generateError, markQtyTotal, pairBuPieces, pieceCode } from './assembly-piece-rules'

describe('assembly-piece-rules', () => {
  it('pieceCode: 3-digit minimum, 4 digits when the mark qty passes 999, serial wider than qty wins, mark trimmed', () => {
    expect(pieceCode('Z2-B12', 1, 5)).toBe('Z2-B12/001')
    expect(pieceCode('B12', 42, 999)).toBe('B12/042')
    expect(pieceCode('B12', 7, 1200)).toBe('B12/0007')
    expect(pieceCode('B12', 1000, 4)).toBe('B12/1000')
    expect(pieceCode('  B 12 ', 3, 1)).toBe('B 12/003')
  })

  it('markQtyTotal sums every row of the mark key (duplicate rows, other zones)', () => {
    expect(markQtyTotal([{ mark: 'B12', qty: 2 }, { mark: 'b 12', qty: 3 }, { mark: 'B13', qty: 9 }], 'B12')).toBe(5)
    expect(markQtyTotal([], 'B12')).toBe(0)
  })

  it('pairBuPieces: one entry per set in pick order, null when there is no BU piece', () => {
    expect(pairBuPieces(2, [7, 5])).toEqual([7, 5])
    expect(pairBuPieces(3, [])).toEqual([null, null, null])
    expect(pairBuPieces(2, [4])).toEqual([4, null])
  })

  it('generateError: only Kit-FIT NA, count defaults to remaining, 400 for bad count, 409 over remaining', () => {
    expect(generateError('READY', 5, 0, 1)).toMatchObject({ status: 409 })
    expect(generateError('NA', 5, 2)).toBeNull()
    expect(generateError('NA', 5, 5)).toMatchObject({ status: 409 })
    expect(generateError('NA', 5, 2, 3)).toBeNull()
    expect(generateError('NA', 5, 2, 4)).toMatchObject({ status: 409, message: expect.stringMatching(/Only 3 piece/) })
    expect(generateError('NA', 5, 2, 0)).toMatchObject({ status: 400 })
    expect(generateError('NA', 5, 2, 1.5)).toMatchObject({ status: 400 })
  })
})
