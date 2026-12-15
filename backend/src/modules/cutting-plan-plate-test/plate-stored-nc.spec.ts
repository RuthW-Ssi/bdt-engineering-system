import { BadRequestException, NotFoundException } from '@nestjs/common'
import { createHash } from 'crypto'
import { setText } from './__fixtures__/synthetic-plates'
import { CuttingPlanPlateTestService } from './cutting-plan-plate-test.service'
import { PlateStoredNcService } from './plate-stored-nc'

// Prisma and storage are mocked (CPP-D-12: made-up marks only). Storage bytes are looked up by key.
type Part = { part_mark: string; profile: string | null; dispatch_id: number }
type Nc = { dispatch_id: number; part_mark: string; original_filename: string; storage_key: string; file_size_bytes: number; file_checksum_sha256: string }
const sha = (t: string) => createHash('sha256').update(Buffer.from(t)).digest('hex')
const part = (mark: string, dispatch_id: number, profile: string | null = 'PL10'): Part => ({ part_mark: mark, profile, dispatch_id })
/** A stored row for a synthetic plate; `text` is the stored bytes (default: the plate's own NC1 text). */
const nc = (mark: string, dispatch_id: number, over: Partial<Nc> & { text?: string } = {}) => {
  const text = over.text ?? setText(mark)
  const { text: _t, ...rest } = over
  return { dispatch_id, part_mark: mark, original_filename: `${mark}.nc1`, storage_key: `bom-nc/d${dispatch_id}/${mark}`, file_size_bytes: Buffer.byteLength(text), file_checksum_sha256: sha(text), ...rest, _text: text }
}

function build(parts: Part[], ncs: ReturnType<typeof nc>[], zone: { id: number } | null = { id: 70 }, getObject?: (key: string) => Promise<Buffer>) {
  const prisma = {
    project_zone: { findFirst: jest.fn(async () => zone) },
    bom_part: { findMany: jest.fn(async () => parts) },
    bom_dispatch: { findMany: jest.fn(async () => [{ zone_id: 71 }, { zone_id: 70 }, { zone_id: 71 }]) },
    bom_nc_file: { findMany: jest.fn(async () => ncs.map(({ _text, ...r }) => r)) },
  }
  const bytes = new Map(ncs.map(n => [n.storage_key, Buffer.from(n._text)]))
  const storage = { getObject: jest.fn(getObject ?? (async (k: string) => bytes.get(k) as Buffer)) }
  const parser = new CuttingPlanPlateTestService()
  return { prisma, storage, svc: new PlateStoredNcService(prisma as never, storage as never, parser) }
}

describe('PlateStoredNcService.read', () => {
  it('combined zone: an old and a newer dispatch both store SP-2 -> only the ACTIVE row\'s dispatch is read; parts equal parse() of the same file', async () => {
    const { svc, storage, prisma } = build([part('SP-2', 2)], [nc('SP-2', 1), nc('SP-2', 2)])
    const r = await svc.read(7, 70)
    expect(storage.getObject.mock.calls).toEqual([['bom-nc/d2/SP-2']])
    expect(r.parts).toEqual(new CuttingPlanPlateTestService().parse([{ originalname: 'SP-2.nc1', buffer: Buffer.from(setText('SP-2')) }]).parts)
    expect(r.stored).toEqual({ files: 1, missing: [] })
    expect(prisma.bom_part.findMany.mock.calls[0]).toEqual([expect.objectContaining({ where: { status: 'ACTIVE', dispatch: { project_id: 7, zone_id: 70, source: 'BOM_UPLOAD' } } })])
    expect(prisma.bom_nc_file.findMany.mock.calls[0]).toEqual([expect.objectContaining({ where: { dispatch_id: { in: [2] } } })])
  })

  it('separate mode: Main marks from dispatch 1, Acc from dispatch 2 -> each read from its own dispatch; dispatch 2\'s copy of a Main mark is not read', async () => {
    const { svc, storage } = build([part('SP-1', 1), part('SP-3', 2)], [nc('SP-1', 1), nc('SP-3', 2), nc('SP-1', 2)])
    const r = await svc.read(7, 70)
    expect(storage.getObject.mock.calls.map(c => c[0]).sort()).toEqual(['bom-nc/d1/SP-1', 'bom-nc/d2/SP-3'])
    expect(r.parts.map(p => p.mark).sort()).toEqual(['SP-1', 'SP-3'])
  })

  it('the same mark in two sub-zones: one file, the higher dispatch_id', async () => {
    const { svc, storage } = build([part('SP-2', 4), part('SP-2', 9)], [nc('SP-2', 4), nc('SP-2', 9)])
    const r = await svc.read(7, 70)
    expect(storage.getObject.mock.calls).toEqual([['bom-nc/d9/SP-2']])
    expect(r.stored.files).toBe(1)
  })

  it('two files for one row (an NC upload later after the upload): ordered by id, the newest is read', async () => {
    const { svc, storage, prisma } = build([part('SP-2', 2)], [nc('SP-2', 2), nc('SP-2', 2, { storage_key: 'bom-nc/d2/later/SP-2' })])
    await svc.read(7, 70)
    expect(prisma.bom_nc_file.findMany.mock.calls[0]).toEqual([expect.objectContaining({ orderBy: { id: 'asc' } })])
    expect(storage.getObject.mock.calls).toEqual([['bom-nc/d2/later/SP-2']])
  })

  it('a carried row points at the earlier upload\'s key (copied bom_nc_file row): read from that key, not missing', async () => {
    const { svc, storage } = build([part('SP-2', 3)], [nc('SP-2', 3, { storage_key: 'bom-nc/d1/SP-2' })])
    const r = await svc.read(7, 70)
    expect(storage.getObject.mock.calls).toEqual([['bom-nc/d1/SP-2']])
    expect(r.stored).toEqual({ files: 1, missing: [] })
  })

  it('the file matches the row by the exact mark, like the BOM upload (sp-2.nc1 is not SP-2)', async () => {
    const { svc, storage } = build([part('SP-2', 2)], [nc('SP-2', 2, { part_mark: 'sp-2', original_filename: 'sp-2.nc1' })])
    const r = await svc.read(7, 70)
    expect(storage.getObject).not.toHaveBeenCalled()
    expect(r.stored).toEqual({ files: 0, missing: ['SP-2'] })
  })

  it('no bom_nc_file rows: stored.files 0, missing = the plate marks in natural order, nothing downloaded', async () => {
    const { svc, storage } = build([part('SP-10', 1), part('SP-2', 1), part('sp-2', 1), part(' SP-3 ', 1)], [])
    expect(await svc.read(7, 70)).toEqual({ files: 0, nonPlate: 0, parts: [], groups: [], warnings: [], stored: { files: 0, missing: ['SP-2', 'SP-3', 'SP-10'] } })
    expect(storage.getObject).not.toHaveBeenCalled()
  })

  it.each([[{ code: 'ENOENT' }], [{ code: 404 }]])('a missing stored file (%j): warning, the rest parsed, files counts it', async err => {
    const { svc } = build([part('SP-1', 1), part('SP-2', 1)], [nc('SP-1', 1), nc('SP-2', 1)], { id: 70 }, async k => { if (k.endsWith('SP-1')) throw err; return Buffer.from(setText('SP-2')) })
    const r = await svc.read(7, 70)
    expect(r.warnings).toEqual([{ file: 'SP-1.nc1', reason: 'Stored file is missing' }])
    expect(r.parts.map(p => p.mark)).toEqual(['SP-2'])
    expect(r.files).toBe(2)
    expect(r.stored).toEqual({ files: 2, missing: [] })
  })

  it('any other read error: a plain reason, no bytes in it', async () => {
    const { svc } = build([part('SP-1', 1)], [nc('SP-1', 1)], { id: 70 }, async () => { throw new Error('boom') })
    const r = await svc.read(7, 70)
    expect(r.warnings).toEqual([{ file: 'SP-1.nc1', reason: 'Could not read the stored file' }])
  })

  it('checksum differs: "Stored file changed since the BOM upload", not parsed', async () => {
    const { svc } = build([part('SP-1', 1), part('SP-2', 1)], [nc('SP-1', 1, { file_checksum_sha256: sha('other') }), nc('SP-2', 1)])
    const r = await svc.read(7, 70)
    expect(r.warnings).toEqual([{ file: 'SP-1.nc1', reason: 'Stored file changed since the BOM upload' }])
    expect(r.parts.map(p => p.mark)).toEqual(['SP-2'])
  })

  it('file_size_bytes 20,000: "File exceeds 16 KB (20 KB)", not downloaded', async () => {
    const { svc, storage } = build([part('SP-1', 1)], [nc('SP-1', 1, { file_size_bytes: 20000 })])
    const r = await svc.read(7, 70)
    expect(r.warnings).toEqual([{ file: 'SP-1.nc1', reason: 'File exceeds 16 KB (20 KB)' }])
    expect(storage.getObject).not.toHaveBeenCalled()
    expect(r.files).toBe(1)
  })

  it('every file unreadable: parse is skipped (it throws on empty), warnings only', async () => {
    const { svc } = build([part('SP-1', 1)], [nc('SP-1', 1)], { id: 70 }, async () => { throw { code: 'ENOENT' } })
    const r = await svc.read(7, 70)
    expect(r).toEqual({ files: 1, nonPlate: 0, parts: [], groups: [], warnings: [{ file: 'SP-1.nc1', reason: 'Stored file is missing' }], stored: { files: 1, missing: [] } })
  })

  it('501 chosen files: 400 with the count, nothing downloaded', async () => {
    const marks = Array.from({ length: 501 }, (_, i) => `T-${i + 1}`)
    const { svc, storage } = build(marks.map(m => part(m, 1)), marks.map(m => nc('SP-2', 1, { part_mark: m, storage_key: `k/${m}`, text: 'x' })))
    const e = await svc.read(7, 70).catch(x => x)
    expect(e).toBeInstanceOf(BadRequestException)
    expect(e.message).toBe("This zone's BOM has 501 stored NC1 plate files; up to 500 can be read at once. Drop up to 500 NC1 files by hand.")
    expect(storage.getObject).not.toHaveBeenCalled()
  })

  it('a non-plate ACTIVE part (L50*5) with a stored file: not read, not in missing', async () => {
    const { svc, storage } = build([part('SP-1', 1), part('SP-2', 1, 'L50*5')], [nc('SP-1', 1), nc('SP-2', 1)])
    const r = await svc.read(7, 70)
    expect(storage.getObject.mock.calls).toEqual([['bom-nc/d1/SP-1']])
    expect(r.stored).toEqual({ files: 1, missing: [] })
  })

  it('a stored file whose mark is not an ACTIVE plate row is not read', async () => {
    const { svc, storage } = build([part('SP-1', 1)], [nc('SP-1', 1), nc('SP-3', 1)])
    await svc.read(7, 70)
    expect(storage.getObject.mock.calls).toEqual([['bom-nc/d1/SP-1']])
  })

  it('a zone of another project (or inactive): 404, the BOM is not read', async () => {
    const { svc, prisma } = build([part('SP-1', 1)], [], null)
    await expect(svc.read(7, 99)).rejects.toThrow(new NotFoundException('Zone 99 not found in project 7'))
    expect(prisma.bom_part.findMany).not.toHaveBeenCalled()
  })

  it('read only: prisma gets findFirst / findMany only, storage getObject only', async () => {
    const { svc, prisma, storage } = build([part('SP-1', 1)], [nc('SP-1', 1)])
    await svc.read(7, 70)
    expect(Object.keys(prisma.project_zone)).toEqual(['findFirst'])
    expect(Object.keys(prisma.bom_part)).toEqual(['findMany'])
    expect(Object.keys(prisma.bom_nc_file)).toEqual(['findMany'])
    expect(Object.keys(storage)).toEqual(['getObject'])
  })
})

describe('PlateStoredNcService.zonesWithStored', () => {
  it('distinct sorted zone ids of dispatches with stored files and ACTIVE rows; read only, select only', async () => {
    const { svc, prisma } = build([], [])
    expect(await svc.zonesWithStored(7)).toEqual({ zone_ids: [70, 71] })
    expect(prisma.bom_dispatch.findMany.mock.calls[0]).toEqual([{ where: { project_id: 7, source: 'BOM_UPLOAD', nc_files: { some: {} }, parts: { some: { status: 'ACTIVE' } } }, select: { zone_id: true } }])
  })
})
