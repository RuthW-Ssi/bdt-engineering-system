import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { FabStagesService } from './fab-stages.service'

/* eslint-disable @typescript-eslint/no-explicit-any */

const S = (id: number, name: string, weight: number, seq: number, active = true) => ({ id, name, weight, seq, active, legacy_key: null })

function makePrisma(stages: any[], assemblies: any[] = [], presets: any[] = [], project: any = {}) {
  const db = { stages: stages.map(s => ({ ...s })), changes: [] as any[], nextId: 100, project: { id: 1, project_code: '0X999', fab_stage_preset_id: null, fab_preset_applied_at: null, ...project } }
  const prisma: any = {
    project: {
      findUnique: jest.fn(async () => ({ ...db.project })),
      update: jest.fn(async ({ data }: any) => Object.assign(db.project, data)),
    },
    fab_stage_preset: {
      findUnique: jest.fn(async ({ where }: any) => presets.find(p => p.id === where.id) ?? null),
    },
    project_fab_stage: {
      findMany: jest.fn(async () => db.stages.map(s => ({ ...s })).sort((a, b) => a.seq - b.seq || a.id - b.id)),
      update: jest.fn(async ({ where, data }: any) => Object.assign(db.stages.find(s => s.id === where.id), data)),
      create: jest.fn(async ({ data }: any) => { const row = { id: db.nextId++, legacy_key: null, active: true, ...data }; db.stages.push(row); return row }),
      updateMany: jest.fn(async ({ where, data }: any) => { for (const st of db.stages) if (where.id.in.includes(st.id)) Object.assign(st, data) }),
    },
    project_fab_stage_change: {
      createMany: jest.fn(async ({ data }: any) => { db.changes.push(...data) }),
      findMany: jest.fn(async () => db.changes.map((c, i) => ({ id: i + 1, create_date: new Date('2026-12-08T06:00:00Z'), ...c }))), // one save: same timestamp, id order
    },
    res_users: { findMany: jest.fn().mockResolvedValue([{ id: 7, name: 'Tao' }]) },
    bom_assembly: { findMany: jest.fn().mockResolvedValue(assemblies) },
  }
  prisma.$transaction = jest.fn((fn: any) => fn(prisma))
  prisma.$queryRaw = jest.fn().mockResolvedValue([])
  return { prisma, db, svc: new FabStagesService(prisma) }
}

const BODY = (rows: [number | undefined, string, number][]) => ({ stages: rows.map(([id, name, weight]) => ({ ...(id ? { id } : {}), name, weight })) })

const GALV = { id: 9, name: 'Galvanized', write_date: new Date('2026-12-08T05:00:00Z'), items: [{ name: 'cut', weight: 30, seq: 1 }, { name: 'Galvanize', weight: 70, seq: 2 }] }

describe('FabStagesService.list', () => {
  it('returns every stage (removed ones too) and whether this user may edit', async () => {
    const { svc } = makePrisma([S(1, 'Cut', 100, 1), S(2, 'Old', 0, 2, false)])
    expect(await svc.list('0X999', 'BCD')).toEqual({ stages: [S(1, 'Cut', 100, 1), S(2, 'Old', 0, 2, false)], can_edit: true, preset: null })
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

describe('FabStagesService — stages come from a preset (option ข)', () => {
  it('list names the preset in use and flags a preset edited after it was applied', async () => {
    const applied = new Date('2026-12-08T04:00:00Z')
    const { svc } = makePrisma([S(1, 'cut', 30, 1)], [], [GALV], { fab_stage_preset_id: 9, fab_preset_applied_at: applied })
    expect((await svc.list('0X999', 'BCD')).preset).toEqual({ id: 9, name: 'Galvanized', changed_since_applied: true })
  })

  it('applying a preset keeps a same-name stage (id + data), adds the rest, removes what it lacks, and links the project', async () => {
    const { svc, db } = makePrisma([S(1, 'Cut', 50, 1), S(2, 'Paint', 50, 2)], [], [GALV])
    const saved = await svc.applyPreset('0X999', { preset_id: 9 }, 7, 'BCD')
    expect(saved.filter(s => s.active).map(s => [s.id, s.name, s.weight])).toEqual([[1, 'cut', 30], [100, 'Galvanize', 70]])
    expect(db.stages.find(s => s.id === 2)).toMatchObject({ active: false })
    expect(db.project).toMatchObject({ fab_stage_preset_id: 9 })
    expect(db.project.fab_preset_applied_at).toBeInstanceOf(Date)
    expect(db.changes.map(c => c.action)).toEqual(expect.arrayContaining(['apply_preset', 'add', 'remove']))
    expect(db.changes.find(c => c.action === 'apply_preset')).toMatchObject({ old_value: null, new_value: 'Galvanized' })
  })

  it('only admin / BCD may apply; an unknown preset is a 404', async () => {
    const { svc } = makePrisma([], [], [GALV])
    await expect(svc.applyPreset('0X999', { preset_id: 9 }, 7, 'BDP')).rejects.toThrow(ForbiddenException)
    await expect(svc.applyPreset('0X999', { preset_id: 404 }, 7, 'admin')).rejects.toThrow('Preset 404 not found')
  })

  it('preview by preset lists the marks at 100% that would drop', async () => {
    const asm = { id: 10, assembly_mark: 'B1', progress: null, stage_progress: [{ stage_id: 1, pct: 100 }], dispatch: { zone: { label: 'Zone-A' } } }
    const { svc } = makePrisma([S(1, 'Cut', 100, 1)], [asm], [GALV])
    expect((await svc.previewPreset('0X999', { preset_id: 9 })).dropping).toEqual([{ mark: 'B1', zone: 'Zone-A', from: 100, to: 30 }])
  })
})

describe('FabStagesService.history', () => {
  it('lists stage-list changes newest first, with who, the stage name and old → new', async () => {
    const { svc } = makePrisma([S(1, 'Cut', 50, 1), S(2, 'Paint', 50, 2)], [], [GALV])
    await svc.applyPreset('0X999', { preset_id: 9 }, 7, 'admin')
    const h = await svc.history('0X999')
    expect(h[0]).toMatchObject({ action: 'apply_preset', stage: null, old: null, new: 'Galvanized', by: 'Tao' }) // leads its save
    expect(h).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'remove', stage: 'Paint', old: 'Paint', new: null, by: 'Tao' })]))
  })
})

// Review I2 (2026-12-08): a preset save re-applies to every linked project
// inside one transaction — no round-trip for a stage that did not change.
describe('FabStagesService.writeList — no needless writes', () => {
  it('writes only the stages that changed; removed stages go in one updateMany', async () => {
    const { svc, prisma, db } = makePrisma([S(1, 'Cut', 50, 1), S(2, 'Weld', 30, 2), S(3, 'Paint', 20, 3)])
    await svc.writeList(prisma, 1, [{ id: 1, name: 'Cut', weight: 50 }, { id: 2, name: 'Weld', weight: 50 }], 7)
    expect(prisma.project_fab_stage.update).toHaveBeenCalledTimes(1) // only Weld's weight
    expect(prisma.project_fab_stage.updateMany).toHaveBeenCalledTimes(1)
    expect(db.stages.find((st: any) => st.id === 3).active).toBe(false)
  })
})
