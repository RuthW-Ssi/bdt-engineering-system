import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common'
import { FabPresetsService } from './fab-presets.service'

/* eslint-disable @typescript-eslint/no-explicit-any */

const item = (name: string, weight: number, seq: number) => ({ name, weight, seq })

function makePrisma(presets: any[] = [], projectStages: any[] = []) {
  const db = { presets: presets.map(p => ({ ...p, items: p.items.map((i: any) => ({ ...i })) })), nextId: 50 }
  const prisma: any = {
    fab_stage_preset: {
      findMany: jest.fn(async () => db.presets.map(p => ({ ...p, items: [...p.items].sort((a: any, b: any) => a.seq - b.seq) })).sort((a, b) => a.name.localeCompare(b.name))),
      findUnique: jest.fn(async ({ where }: any) => db.presets.find(p => p.id === where.id) ?? null),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: db.nextId++, name: data.name, items: data.items.create.map((i: any) => ({ ...i })) }
        db.presets.push(row)
        return row
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const p = db.presets.find(x => x.id === where.id)
        p.name = data.name
        if (data.items) p.items = data.items.create.map((i: any) => ({ ...i }))
        return p
      }),
      delete: jest.fn(async ({ where }: any) => { db.presets = db.presets.filter(p => p.id !== where.id) }),
    },
    fab_stage_preset_item: { deleteMany: jest.fn(async () => undefined) },
    project_fab_stage: { findMany: jest.fn(async ({ where }: any) => projectStages.filter(st => where?.active === undefined || st.active === where.active)) },
  }
  prisma.$transaction = jest.fn((fn: any) => fn(prisma))
  return { prisma, db, svc: new FabPresetsService(prisma) }
}

const STD = { id: 1, name: 'Standard 10 stages', items: [item('Cut', 60, 1), item('Weld', 40, 2)] }
const BODY = (name: string, items: [string, number][]) => ({ name, items: items.map(([n, w]) => ({ name: n, weight: w })) })

describe('FabPresetsService.list', () => {
  it('lists presets with their items in order and how many projects use the same list', async () => {
    const { svc } = makePrisma([STD], [
      // project 7 uses exactly Cut 60 / Weld 40 (case-insensitive name); project 8 differs in weight; removed stages ignored
      { project_id: 7, name: 'cut', weight: 60, seq: 1, active: true }, { project_id: 7, name: 'Weld', weight: 40, seq: 2, active: true },
      { project_id: 7, name: 'Old', weight: 0, seq: 3, active: false },
      { project_id: 8, name: 'Cut', weight: 50, seq: 1, active: true }, { project_id: 8, name: 'Weld', weight: 50, seq: 2, active: true },
    ])
    const r = await svc.list('BDP')
    expect(r.can_edit).toBe(false)
    expect(r.presets).toEqual([{ id: 1, name: 'Standard 10 stages', items: [item('Cut', 60, 1), item('Weld', 40, 2)], used_by: 1 }])
  })
})

describe('FabPresetsService create / update / delete', () => {
  it('only admin / BCD may change presets', async () => {
    const { svc } = makePrisma([STD])
    await expect(svc.create(BODY('Plate', [['Cut', 100]]), 7, 'BSC')).rejects.toThrow(ForbiddenException)
    await expect(svc.update(1, BODY('X', [['Cut', 100]]), 7, 'BDP')).rejects.toThrow(ForbiddenException)
    await expect(svc.remove(1, 'BTC')).rejects.toThrow(ForbiddenException)
  })

  it('creates a preset with its items numbered in order', async () => {
    const { svc, db } = makePrisma([])
    const created = await svc.create(BODY('  Plate only ', [['Cut', 30], ['Weld', 70]]), 7, 'BCD')
    expect(created).toMatchObject({ name: 'Plate only', items: [item('Cut', 30, 1), item('Weld', 70, 2)] })
    expect(db.presets).toHaveLength(1)
  })

  it('a preset needs a name (max 80) that no other preset has, case-insensitive', async () => {
    const { svc } = makePrisma([STD])
    await expect(svc.create(BODY(' ', [['Cut', 100]]), 7, 'admin')).rejects.toThrow(BadRequestException)
    await expect(svc.create(BODY('x'.repeat(81), [['Cut', 100]]), 7, 'admin')).rejects.toThrow(BadRequestException)
    await expect(svc.create(BODY('standard 10 STAGES', [['Cut', 100]]), 7, 'admin')).rejects.toThrow(ConflictException)
    await expect(svc.create(BODY('standard 10 STAGES', [['Cut', 100]]), 7, 'admin')).rejects.toThrow('A preset with this name already exists')
  })

  it('its stages follow the same rules as a project list (total 100, unique names)', async () => {
    const { svc } = makePrisma([])
    await expect(svc.create(BODY('P', [['Cut', 90]]), 7, 'admin')).rejects.toThrow('Weights must add up to 100 (now 90)')
    await expect(svc.create(BODY('P', [['Cut', 50], ['cut', 50]]), 7, 'admin')).rejects.toThrow(/Duplicate stage name/)
    await expect(svc.create(BODY('P', []), 7, 'admin')).rejects.toThrow(BadRequestException)
  })

  it('renames and replaces the items; keeping its own name is not a conflict', async () => {
    const { svc } = makePrisma([STD])
    const updated = await svc.update(1, BODY('Standard 10 stages', [['Cut', 100]]), 7, 'admin')
    expect(updated.items).toEqual([item('Cut', 100, 1)])
    const renamed = await svc.update(1, BODY('Standard', [['Cut', 100]]), 7, 'admin')
    expect(renamed.name).toBe('Standard')
  })

  it('update / delete of a missing preset is a 404', async () => {
    const { svc } = makePrisma([])
    await expect(svc.update(9, BODY('A', [['Cut', 100]]), 7, 'admin')).rejects.toThrow(NotFoundException)
    await expect(svc.remove(9, 'admin')).rejects.toThrow(NotFoundException)
  })

  it('deleting a preset never touches projects', async () => {
    const { svc, prisma, db } = makePrisma([STD])
    await svc.remove(1, 'admin')
    expect(db.presets).toHaveLength(0)
    expect(prisma.project_fab_stage.findMany).not.toHaveBeenCalled()
  })
})
