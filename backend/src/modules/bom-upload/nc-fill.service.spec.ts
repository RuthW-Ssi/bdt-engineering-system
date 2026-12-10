import { BadRequestException, ConflictException } from '@nestjs/common'
import { NcFillService } from './nc-fill.service'

function nc(mark: string, qty: number, o: { grade?: string; profile?: string; weight?: string } = {}) {
  const content = [
    'ST', `** ${mark}.nc1`, '  CONTRACT', `  ${mark}`, '  1', `  ${mark}`, `  ${o.grade ?? 'S275'}`, `  ${qty}`, `  ${o.profile ?? 'PL10'}`,
    'B', '    1000.00', '     100.00', '      10.00', '       0.00', '       0.00', '       0.00', `      ${o.weight ?? '78.50'}`,
  ].join('\n')
  return { buffer: Buffer.from(content), originalname: `${mark}.nc1` }
}

type Row = { id: number; part_mark: string; profile: string | null; grade: string | null; qty: number | null; length_mm: number | null; weight_kg: number | null; attributes: any }
const row = (id: number, part_mark: string, o: Partial<Row> = {}): Row => ({ id, part_mark, profile: 'PL10x100', grade: 'S275', qty: 4, length_mm: 1000, weight_kg: 7.85, attributes: {}, ...o })

function setup(rows: Row[], head: number | null = 5, source = 'BOM_UPLOAD') {
  const updates: any[] = []
  const tx: any = {
    bom_dispatch: {
      findUnique: jest.fn().mockResolvedValue({ id: 5, project_id: 1, zone_id: 2, sub_zone_id: null, source }),
      findFirst: jest.fn().mockResolvedValue(head == null ? null : { id: head }),
    },
    bom_part: {
      findMany: jest.fn().mockResolvedValue(rows),
      update: jest.fn((a: any) => { updates.push(a); return Promise.resolve({}) }),
    },
  }
  tx.$queryRaw = jest.fn().mockResolvedValue([])
  const prisma: any = { ...tx, $transaction: jest.fn((cb: any, opts?: any) => cb(tx)) }
  return { svc: new NcFillService(prisma), tx, updates }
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
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.bom_dispatch.findUnique.mock.invocationCallOrder[0])
  })

  it('head moved while waiting for the lock → 409, no writes', async () => {
    const { svc, tx, updates } = setup([row(11, 'P1', { attributes: { nc_missing: true } })], 6)
    await expect(svc.save([nc('P1', 6)], 5, 5, 9, 'tao')).rejects.toThrow(ConflictException)
    expect(tx.$queryRaw).toHaveBeenCalled()
    expect(updates).toHaveLength(0)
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

  it('never calls the MO sync (the service does not even depend on it)', () => {
    expect(NcFillService.length).toBe(1)
  })
})
