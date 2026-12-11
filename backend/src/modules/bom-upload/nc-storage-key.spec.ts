import { ncStorageNames } from './nc-storage-key'

describe('ncStorageNames (CPP-ST-046)', () => {
  it.each([
    [['B1.nc1'], ['B1']],
    [['B 1.nc1'], ['B_1']],
    [['B1.nc1', 'b1.NC1'], ['B1', 'b1~2']],
    [['B_1.nc1', 'B 1.nc1'], ['B_1', 'B_1~2']],
    [['../x.nc1'], ['_x']],
    [['.nc1'], ['file']],
    [['A/B\\C.nc1'], ['A_B_C']],
    [['B1.nc1', 'b1.nc1', 'B1.NC1'], ['B1', 'b1~2', 'B1~3']],
  ])('%j -> %j', (input, expected) => {
    expect(ncStorageNames(input)).toEqual(expected)
  })

  it('cuts a 300-char name to 100 chars', () => {
    expect(ncStorageNames(['a'.repeat(300) + '.nc1'])[0]).toHaveLength(100)
  })
})
