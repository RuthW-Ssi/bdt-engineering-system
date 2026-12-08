import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { FabStagesService } from './fab-stages.service'

/* eslint-disable @typescript-eslint/no-explicit-any */

const S = (id: number, name: string, weight: number, seq: number, active = true) => ({ id, name, weight, seq, active, legacy_key: null })

function makePrisma(stages: any[], assemblies: any[] = []) {
  const db = { stages: stages.map(s => ({ ...s })), changes: [] as any[], nextId: 100 }
  const prisma: any = {
    project: { findUnique: jest.fn().mockResolvedValue({ id: 1, project_code: '0X999' }) },
    project_fab_stage: {
      findMany: jest.fn(async () => db.stages.map(s => ({ ...s })).sort((a, b) => a.seq - b.seq || a.id - b.id)),
      update: jest.fn(async ({ where, data }: any) => Object.assign(db.stages.find(s => s.id === where.id), data)),
      create: jest.fn(async ({ data }: any) => { const row = { id: db.nextId++, legacy_key: null, active: true, ...data }; db.stages.push(row); return row }),
    },
    project_fab_stage_change: { createMany: jest.fn(async ({ data }: any) => { db.changes.push(...data) }) },
    bom_assembly: { findMany: jest.fn().mockResolvedValue(assemblies) },
  }
  prisma.$transaction = jest.fn((fn: any) => fn(prisma))
  return { prisma, db, svc: new FabStagesService(prisma) }
}

const BODY = (rows: [number | undefined, string, number][]) => ({ stages: rows.map(([id, name, weight]) => ({ ...(id ? { id } : {}), name, weight })) })

describe('FabStagesService.list', () => {
  it('returns every stage (removed ones too) and whether this user may edit', async () => {
    const { svc } = makePrisma([S(1, 'Cut', 100, 1), S(2, 'Old', 0, 2, false)])
    expect(await svc.list('0X999', 'BCD')).toEqual({ stages: [S(1, 'Cut', 100, 1), S(2, 'Old', 0, 2, false)], can_edit: true })
    expect((await svc.list('0X999', 'admin')).can_edit).toBe(true)
    expect((await svc.list('0X999', 'BDP')).can_edit).toBe(false)
  })
})

describe('FabStagesService.save', () => {
  it('only admin / BCD may save', async () => {
    const { svc } = makePrisma([S(1, 'Cut', 100, 1)])
    await expect(svc.save('0X999', BODY([[1, 'Cut', 100]]), 7, 'BSC')).rejects.toThrow(ForbiddenException)
  })

  it('weights must add up to 100', async () => {
    const { svc } = makePrisma([S(1, 'Cut', 100, 1)])
    await expect(svc.save('0X999', BODY([[1, 'Cut', 90]]), 7, 'admin')).rejects.toThrow('Weights must add up to 100 (now 90)')
  })

  it('names are trimmed, required, at most 60 chars and unique (case-insensitive)', async () => {
    const { svc } = makePrisma([])
    await expect(svc.save('0X999', BODY([[undefined, '  ', 100]]), 7, 'admin')).rejects.toThrow(BadRequestException)
    await expect(svc.save('0X999', BODY([[undefined, 'x'.repeat(61), 100]]), 7, 'admin')).rejects.toThrow(BadRequestException)
    await expect(svc.save('0X999', BODY([[undefined, 'Weld', 50], [undefined, ' weld ', 50]]), 7, 'admin')).rejects.toThrow(/Weld/)
  })

  it('a weight must be a whole number 0–100', async () => {
    const { svc } = makePrisma([])
    await expect(svc.save('0X999', BODY([[undefined, 'A', 100.5]]), 7, 'admin')).rejects.toThrow(BadRequestException)
    await expect(svc.save('0X999', BODY([[undefined, 'A', 150], [undefined, 'B', -50]]), 7, 'admin')).rejects.toThrow(BadRequestException)
  })

  it('the same stage id twice in one save is refused', async () => {
    const { svc } = makePrisma([S(5, 'Cut', 100, 1)])
    await expect(svc.save('0X999', BODY([[5, 'Cut', 50], [5, 'Cut again', 50]]), 7, 'admin')).rejects.toThrow('Unknown fabrication stage')
  })

  it('an id from another project is refused', async () => {
    const { svc } = makePrisma([S(1, 'Cut', 100, 1)])
    await expect(svc.save('0X999', BODY([[555, 'Cut', 100]]), 7, 'admin')).rejects.toThrow('Unknown fabrication stage')
  })

  it('renames, re-weights, reorders, adds and removes in one save, logging each change', async () => {
    const { svc, db } = makePrisma([S(1, 'Cut', 50, 1), S(2, 'Weld', 30, 2), S(3, 'Paint', 20, 3)])
    const saved = await svc.save('0X999', BODY([[2, 'Welding', 40], [1, 'Cut', 30], [undefined, 'Galvanize', 30]]), 7, 'BCD')
    expect(saved.filter(s => s.active).map(s => [s.id, s.name, s.weight, s.seq])).toEqual([[2, 'Welding', 40, 1], [1, 'Cut', 30, 2], [100, 'Galvanize', 30, 3]])
    expect(db.stages.find(s => s.id === 3)).toMatchObject({ active: false })
    expect(db.changes.map(c => [c.action, c.stage_id, c.old_value, c.new_value])).toEqual(expect.arrayContaining([
      ['rename', 2, 'Weld', 'Welding'], ['weight', 2, '30', '40'], ['reorder', 2, '2', '1'],
      ['weight', 1, '50', '30'], ['reorder', 1, '1', '2'],
      ['add', 100, null, 'Galvanize'], ['remove', 3, 'Paint', null],
    ]))
    expect(db.changes.every(c => c.create_uid === 7 && c.project_id === 1)).toBe(true)
  })

  // Review Focus 5
  it('swapping two names in one save keeps each stage id (and its data)', async () => {
    const { svc } = makePrisma([S(1, 'Weld', 50, 1), S(2, 'Weld (2)', 50, 2)])
    const saved = await svc.save('0X999', BODY([[1, 'Weld (2)', 50], [2, 'Weld', 50]]), 7, 'admin')
    expect(saved.map(s => [s.id, s.name])).toEqual([[1, 'Weld (2)'], [2, 'Weld']])
  })

  it('re-adding the name of a removed stage restores it (same id) instead of a duplicate', async () => {
    const { svc, db } = makePrisma([S(1, 'Cut', 100, 1), S(2, 'Fireproof', 0, 2, false)])
    const saved = await svc.save('0X999', BODY([[1, 'Cut', 90], [undefined, 'fireproof', 10]]), 7, 'admin')
    expect(saved.filter(s => s.active).map(s => [s.id, s.name, s.weight])).toEqual([[1, 'Cut', 90], [2, 'fireproof', 10]])
    expect(db.stages).toHaveLength(2)
    expect(db.changes.map(c => c.action)).toEqual(expect.arrayContaining(['restore']))
  })
})

describe('FabStagesService.preview', () => {
  const asm = (id: number, mark: string, stageRows: { stage_id: number; pct: number }[]) =>
    ({ id, assembly_mark: mark, progress: null, stage_progress: stageRows, dispatch: { zone: { label: 'Zone-A' } } })

  it('lists the marks at 100% today that the new list would drop below 100', async () => {
    const { svc } = makePrisma([S(1, 'Cut', 50, 1), S(2, 'Weld', 50, 2)], [
      asm(10, 'B1', [{ stage_id: 1, pct: 100 }, { stage_id: 2, pct: 100 }]),
      asm(11, 'C1', [{ stage_id: 1, pct: 100 }]),
    ])
    const r = await svc.preview('0X999', BODY([[1, 'Cut', 35], [2, 'Weld', 35], [undefined, 'Galvanize', 30]]))
    expect(r.dropping).toEqual([{ mark: 'B1', zone: 'Zone-A', from: 100, to: 70 }])
  })

  it('a restored stage brings its kept values back into the preview', async () => {
    const { svc } = makePrisma([S(1, 'Cut', 100, 1), S(2, 'Galvanize', 0, 2, false)], [
      asm(10, 'B1', [{ stage_id: 1, pct: 100 }, { stage_id: 2, pct: 100 }]),
    ])
    const r = await svc.preview('0X999', BODY([[1, 'Cut', 70], [undefined, 'Galvanize', 30]]))
    expect(r.dropping).toEqual([])
  })
})
