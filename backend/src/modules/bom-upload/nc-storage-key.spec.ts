import { ncStorageNames, ncStorageKeys, copyStoredNc } from './nc-storage-key'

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

describe('ncStorageKeys (CPP-T01 security #4)', () => {
  it('<dir>nc1/<request id>/<safe>-rev<n>.nc1', () => {
    expect(ncStorageKeys('bom/P1/Z1/', ['B1.nc1', 'b1.NC1'], 4, 'req')).toEqual(['bom/P1/Z1/nc1/req/B1-rev4.nc1', 'bom/P1/Z1/nc1/req/b1~2-rev4.nc1'])
  })
  it('two requests with the same file get different keys (a uuid each)', () => {
    const [a] = ncStorageKeys('bom/P1/Z1/', ['B1.nc1'], 1)
    const [b] = ncStorageKeys('bom/P1/Z1/', ['B1.nc1'], 1)
    expect(a).not.toBe(b)
    expect(a).toMatch(/^bom\/P1\/Z1\/nc1\/[0-9a-f-]{36}\/B1-rev1\.nc1$/)
  })
})

describe('copyStoredNc (carry / keep point at the earlier stored file)', () => {
  const row = (id: number, dispatch_id: number, part_mark: string, storage_key: string) =>
    ({ id, dispatch_id, part_mark, original_filename: `${part_mark}.nc1`, storage_key, file_size_bytes: 10, file_checksum_sha256: 'h' })
  const db = (rows: ReturnType<typeof row>[]) => ({
    bom_nc_file: {
      findMany: jest.fn(async () => rows.map(({ id: _id, ...r }) => r)),
      createMany: jest.fn(async () => ({ count: 0 })),
    },
  })

  it('copies the newest row of each mark from ITS source dispatch, same storage key, into the new dispatch', async () => {
    const d = db([row(1, 7, 'P1', 'k/old-P1'), row(2, 8, 'P1', 'k/other-dispatch-P1'), row(3, 7, 'P1', 'k/later-P1'), row(4, 8, 'P2', 'k/P2')])
    const n = await copyStoredNc(d as never, 50, new Map([['P1', 7], ['P2', 8]]))
    expect(n).toBe(2)
    expect(d.bom_nc_file.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { dispatch_id: { in: [7, 8] }, part_mark: { in: ['P1', 'P2'] } }, orderBy: { id: 'asc' } }))
    expect(d.bom_nc_file.createMany).toHaveBeenCalledWith({
      data: [
        { dispatch_id: 50, part_mark: 'P1', original_filename: 'P1.nc1', storage_key: 'k/later-P1', file_size_bytes: 10, file_checksum_sha256: 'h' },
        { dispatch_id: 50, part_mark: 'P2', original_filename: 'P2.nc1', storage_key: 'k/P2', file_size_bytes: 10, file_checksum_sha256: 'h' },
      ],
      skipDuplicates: true,
    })
  })

  it('no source file (an upload before stored NC1) → nothing written; no marks → no query', async () => {
    const d = db([])
    expect(await copyStoredNc(d as never, 50, new Map([['P1', 7]]))).toBe(0)
    expect(d.bom_nc_file.createMany).not.toHaveBeenCalled()
    expect(await copyStoredNc(d as never, 50, new Map())).toBe(0)
    expect(d.bom_nc_file.findMany).toHaveBeenCalledTimes(1)
  })
})
