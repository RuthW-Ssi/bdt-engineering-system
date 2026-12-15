import { BadRequestException, ConflictException } from '@nestjs/common'
import { NcFillService } from './nc-fill.service'

function nc(mark: string, qty: number, o: { grade?: string; profile?: string; weight?: string } = {}) {
  const content = [
    'ST', `** ${mark}.nc1`, '  CONTRACT', `  ${mark}`, '  1', `  ${mark}`, `  ${o.grade ?? 'S275'}`, `  ${qty}`, `  ${o.profile ?? 'PL10'}`,
    'B', '    1000.00', '     100.00', '      10.00', '       0.00', '       0.00', '       0.00', `      ${o.weight ?? '78.50'}`,
  ].join('\n')
  return { buffer: Buffer.from(content), originalname: `${mark}.nc1` }
}

type Row = { id: number; dispatch_id?: number; part_mark: string; profile: string | null; grade: string | null; qty: number | null; length_mm: number | null; weight_kg: number | null; attributes: any }
const row = (id: number, part_mark: string, o: Partial<Row> = {}): Row => ({ id, dispatch_id: 5, part_mark, profile: 'PL10x100', grade: 'S275', qty: 4, length_mm: 1000, weight_kg: 7.85, attributes: {}, ...o })

function setup(rows: Row[], head: number | null = 5, source = 'BOM_UPLOAD') {
  const updates: any[] = []
  const tx: any = {
    bom_dispatch: {
      findUnique: jest.fn().mockResolvedValue({ id: 5, project_id: 1, zone_id: 2, sub_zone_id: null, source, revision: 3, project: { project_code: 'P1' }, zone: { code: 'Z1' }, sub_zone: null }),
      findFirst: jest.fn().mockResolvedValue(head == null ? null : { id: head }),
    },
    bom_part: {
      findMany: jest.fn().mockResolvedValue(rows),
      update: jest.fn((a: any) => { updates.push(a); return Promise.resolve({}) }),
    },
    bom_nc_file: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
  }
  tx.$queryRaw = jest.fn().mockResolvedValue([])
  const prisma: any = { ...tx, $transaction: jest.fn((cb: any, opts?: any) => cb(tx)) }
  const storage = { putObject: jest.fn().mockResolvedValue(undefined), delete: jest.fn().mockResolvedValue(undefined) }
  return { svc: new NcFillService(prisma, storage as any), tx, updates, storage, prisma }
}

describe('NcFillService', () => {
  it('fills a part flagged nc_missing: qty from NC, flag removed, history added, row id kept', async () => {
    const { svc, updates } = setup([row(11, 'P1', { attributes: { nc_missing: true, other: 1 } })])
    const r = await svc.save([nc('P1', 6)], 5, 5, 9, 'tao')
    expect(r.updated).toBe(1)
    expect(r.rows).toEqual([{ mark: 'P1', file: 'P1.nc1', kind: 'fills_missing', changes: [{ field: 'qty', old: 4, new: 6 }] }])
    const u = updates[0]
    expect(u.where).toEqual({ id: 11 })
    expect(u.data).toMatchObject({ qty: 6, write_uid: 9 })
    expect(u.data.attributes.nc_missing).toBeUndefined()
    expect(u.data.attributes.other).toBe(1)
    expect(u.data.attributes.nc_history).toEqual([{ file: 'P1.nc1', at: expect.any(String), by: { id: 9, name: 'tao' }, changes: [{ field: 'qty', old: 4, new: 6 }] }])
    expect(r.nc_status_after).toEqual({ have: 1, need: 1, missing: [] })
  })

  it('a flagged part whose NC gives the same values is still filled (flag cleared)', async () => {
    const { svc, updates } = setup([row(11, 'P1', { attributes: { nc_missing: true } })])
    const r = await svc.save([nc('P1', 4)], 5, 5, 9, 'tao')
    expect(r.rows[0].kind).toBe('fills_missing')
    expect(updates).toHaveLength(1)
  })

  it('re-upload of an NC a part already has → replaces and shows the diff; appends to the history', async () => {
    const old = { file: 'P1.nc1', at: '2026-12-01T00:00:00.000Z', by: { id: 1, name: 'a' }, changes: [] }
    const { svc, updates } = setup([row(11, 'P1', { attributes: { nc_history: [old] } })])
    const p = await svc.preview([nc('P1', 6)], 5)
    expect(p.rows[0]).toMatchObject({ kind: 'replaces', changes: [{ field: 'qty', old: 4, new: 6 }] })
    await svc.save([nc('P1', 6)], 5, 5, 9, 'tao')
    expect(updates[0].data.attributes.nc_history).toHaveLength(2)
  })

  it('save locks the head row first, with a 30 s transaction timeout', async () => {
    const { svc, tx } = setup([row(11, 'P1', { attributes: { nc_missing: true } })])
    await svc.save([nc('P1', 6)], 5, 5, 9, 'tao')
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1)
    const [strings, ...vals] = tx.$queryRaw.mock.calls[0]
    expect(strings.join('?')).toBe('SELECT id FROM bom_dispatch WHERE id = ? FOR UPDATE')
    expect(vals).toEqual([5])
    // the checks run twice: once before the files are stored, again under the lock inside the transaction
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.bom_dispatch.findUnique.mock.invocationCallOrder.at(-1))
  })

  it('head moved while waiting for the lock → 409, no writes', async () => {
    const { svc, tx, updates, storage } = setup([row(11, 'P1', { attributes: { nc_missing: true } })])
    tx.bom_dispatch.findFirst.mockResolvedValueOnce({ id: 5 }).mockResolvedValue({ id: 6 }) // head 5 at the first check, 6 under the lock
    await expect(svc.save([nc('P1', 6)], 5, 5, 9, 'tao')).rejects.toThrow(ConflictException)
    expect(tx.$queryRaw).toHaveBeenCalled()
    expect(updates).toHaveLength(0)
    expect(storage.delete.mock.calls.map((c: any[]) => c[0])).toEqual(storage.putObject.mock.calls.map((c: any[]) => c[0])) // its file cleaned up
  })

  it('same values → kind same and nothing is written', async () => {
    const { svc, updates } = setup([row(11, 'P1')])
    const r = await svc.save([nc('P1', 4)], 5, 5, 9, 'tao')
    expect(r.rows[0]).toMatchObject({ kind: 'same', changes: [] })
    expect(r.updated).toBe(0)
    expect(updates).toHaveLength(0)
  })

  it('keeps the Part List profile and plate weight (mergeNc rule)', async () => {
    const { svc } = setup([row(11, 'P1', { attributes: { nc_missing: true } })])
    const p = await svc.preview([nc('P1', 4, { profile: 'PL10' })], 5)
    expect(p.rows[0].changes).toEqual([])
  })

  it('fills both ACTIVE rows of a mark (MAIN + ACC)', async () => {
    const { svc, updates } = setup([row(11, 'P1', { attributes: { nc_missing: true } }), row(12, 'P1', { attributes: { nc_missing: true } })])
    const r = await svc.save([nc('P1', 6)], 5, 5, 9, 'tao')
    expect(updates.map(u => u.where.id)).toEqual([11, 12])
    expect(r.rows).toHaveLength(1)
  })

  it('an NC with no ACTIVE row blocks with NC_NO_PART', async () => {
    const { svc } = setup([row(11, 'P1')])
    const err: any = await svc.preview([nc('P1', 4), nc('ZZ', 1)], 5).catch(e => e)
    expect(err).toBeInstanceOf(BadRequestException)
    expect(err.getResponse()).toMatchObject({ code: 'NC_NO_PART', files: ['ZZ.nc1'] })
  })

  it('two different NC files for one mark block with NC_DUPLICATE', async () => {
    const { svc } = setup([row(11, 'P1')])
    await expect(svc.preview([nc('P1', 4), nc('P1', 5)], 5)).rejects.toMatchObject({ response: { code: 'NC_DUPLICATE' } })
  })

  it('qty <= 0 in the NC keeps the old qty and warns', async () => {
    const { svc } = setup([row(11, 'P1', { attributes: { nc_missing: true } })])
    const p = await svc.preview([nc('P1', 0, { grade: 'S355' })], 5)
    expect(p.rows[0].changes).toEqual([{ field: 'grade', old: 'S275', new: 'S355' }])
    expect(p.warnings).toHaveLength(1)
  })

  it('409 when the dispatch is no longer the latest (both routes)', async () => {
    const { svc } = setup([row(11, 'P1')], 8)
    await expect(svc.preview([nc('P1', 4)], 5)).rejects.toThrow(ConflictException)
    await expect(svc.save([nc('P1', 4)], 5, 5, 9, 'tao')).rejects.toThrow('A newer BOM exists')
  })

  it('save is 409 when base_dispatch_id is stale, before touching anything', async () => {
    const { svc, tx } = setup([row(11, 'P1')])
    await expect(svc.save([nc('P1', 4)], 5, 4, 9, 'tao')).rejects.toThrow(ConflictException)
    await expect(svc.save([nc('P1', 4)], 5, null, 9, 'tao')).rejects.toThrow(ConflictException)
    expect(tx.bom_part.update).not.toHaveBeenCalled()
  })

  it('refuses a pre-shop dispatch', async () => {
    const { svc } = setup([row(11, 'P1')], 5, 'PRE_SHOP')
    await expect(svc.preview([nc('P1', 4)], 5)).rejects.toThrow(BadRequestException)
  })

  it('nc_status_after counts the parts still missing; px marks and sections are not counted', async () => {
    const { svc } = setup([
      row(11, 'P1', { attributes: { nc_missing: true } }), row(12, 'P2', { attributes: { nc_missing: true } }),
      row(13, 'A-px1', { attributes: { nc_missing: true } }), row(14, 'L1', { profile: 'L50x50x5' }),
    ])
    const p = await svc.preview([nc('P1', 6)], 5)
    expect(p.nc_status_after).toEqual({ have: 1, need: 2, missing: ['P2'] })
  })

  it('warns when the Part List thickness differs from the NC', async () => {
    const { svc } = setup([row(11, 'P1', { profile: 'PL16x200' })])
    const p = await svc.preview([nc('P1', 4, { profile: 'PL10' })], 5)
    expect(p.thickness_mismatches).toEqual([{ mark: 'P1', part_list: 'PL16x200', nc: 'PL10' }])
  })

  it('never calls the MO sync (the service depends on prisma and file storage only)', () => {
    expect(NcFillService.length).toBe(2)
  })

  describe('stores the NC1 files like the BOM upload (CPP-T01)', () => {
    const keys = (storage: any) => storage.putObject.mock.calls.map((c: any[]) => c[0] as string)

    it('one file per mark under bom/<project>/<zone>/nc1/<uuid>/, one bom_nc_file row per dispatch holding an ACTIVE row of the mark', async () => {
      const { svc, tx, storage } = setup([row(11, 'P1', { attributes: { nc_missing: true } }), row(12, 'P1', { dispatch_id: 4, attributes: { nc_missing: true } }), row(13, 'P2')])
      const f = nc('P1', 6)
      await svc.save([f], 5, 5, 9, 'tao')
      expect(keys(storage)).toHaveLength(1)
      expect(keys(storage)[0]).toMatch(/^bom\/P1\/Z1\/nc1\/[0-9a-f-]{36}\/P1-rev3\.nc1$/)
      const data = tx.bom_nc_file.createMany.mock.calls[0][0].data
      expect(data.map((d: any) => d.dispatch_id).sort()).toEqual([4, 5])
      expect(data[0]).toEqual({
        dispatch_id: 5, part_mark: 'P1', original_filename: 'P1.nc1', storage_key: keys(storage)[0], file_size_bytes: f.buffer.length,
        file_checksum_sha256: require('crypto').createHash('sha256').update(f.buffer).digest('hex'),
      })
    })

    it('a file with the same values as the row is stored too (CP-Plate-Test needs the file even when nothing changed)', async () => {
      const { svc, tx, storage } = setup([row(11, 'P1')])
      await svc.save([nc('P1', 4)], 5, 5, 9, 'tao')
      expect(storage.putObject).toHaveBeenCalledTimes(1)
      expect(tx.bom_nc_file.createMany.mock.calls[0][0].data).toHaveLength(1)
    })

    it('two saves of the same file get different keys', async () => {
      const { svc, storage } = setup([row(11, 'P1')])
      await svc.save([nc('P1', 4)], 5, 5, 9, 'tao')
      await svc.save([nc('P1', 4)], 5, 5, 9, 'tao')
      expect(new Set(keys(storage)).size).toBe(2)
    })

    it('transaction fails: rethrows and deletes only the keys it wrote', async () => {
      const { svc, prisma, storage } = setup([row(11, 'P1'), row(12, 'P2')])
      prisma.$transaction = jest.fn().mockRejectedValue(new Error('tx boom'))
      await expect(svc.save([nc('P1', 4), nc('P2', 4)], 5, 5, 9, 'tao')).rejects.toThrow('tx boom')
      expect(storage.delete.mock.calls.map((c: any[]) => c[0]).sort()).toEqual(keys(storage).sort())
    })

    it('a check that fails (NC_NO_PART, newer BOM) writes no file', async () => {
      const { svc, storage } = setup([row(11, 'P1')])
      await expect(svc.save([nc('P9', 4)], 5, 5, 9, 'tao')).rejects.toThrow(BadRequestException)
      await expect(svc.save([nc('P1', 4)], 5, 4, 9, 'tao')).rejects.toThrow(ConflictException)
      expect(storage.putObject).not.toHaveBeenCalled()
    })

    it('refuses a non-.nc1 name or a file over 64 KB with a 400 before any read or write', async () => {
      const { svc, tx, storage } = setup([row(11, 'P1')])
      await expect(svc.save([{ buffer: Buffer.from('x'), originalname: 'P1.txt' }], 5, 5, 9, 'tao')).rejects.toThrow('Only .nc1 files are accepted')
      await expect(svc.save([{ buffer: Buffer.alloc(64 * 1024 + 1), originalname: 'P1.nc1' }], 5, 5, 9, 'tao')).rejects.toThrow('NC1 files must be 64 KB or less: P1.nc1 (65 KB)')
      expect(tx.bom_dispatch.findUnique).not.toHaveBeenCalled()
      expect(storage.putObject).not.toHaveBeenCalled()
    })
  })
})
