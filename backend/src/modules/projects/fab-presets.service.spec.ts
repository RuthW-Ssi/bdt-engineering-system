import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common'
import { FabPresetsService } from './fab-presets.service'

/* eslint-disable @typescript-eslint/no-explicit-any */

const item = (name: string, weight: number, seq: number) => ({ name, weight, seq })

function makePrisma(presets: any[] = [], projectStages: any[] = [], linked: any[] = []) {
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
    fab_stage_preset_item: {
      deleteMany: jest.fn(async () => undefined),
      createMany: jest.fn(async ({ data }: any) => { const p = db.presets.find(x => x.id === data[0]?.preset_id); if (p) p.items = data.map(({ preset_id: _p, ...i }: any) => i) }),
    },
    project_fab_stage: { findMany: jest.fn(async ({ where }: any) => projectStages.filter(st => (where?.active === undefined || st.active === where.active) && (where?.project_id === undefined || st.project_id === where.project_id))) },
    project: {
      findMany: jest.fn(async ({ where }: any) => {
        const f = where?.fab_stage_preset_id
        return linked.filter(p => f === undefined || (typeof f === 'object' && f !== null ? p.fab_stage_preset_id != null : p.fab_stage_preset_id === f))
      }),
    },
  }
  prisma.$transaction = jest.fn((fn: any) => fn(prisma))
  // The project-side writer is FabStagesService's; only how it is called matters here.
  const stages: any = {
    writeList: jest.fn(async () => []),
    dropsFor: jest.fn(async (_db: any, projectId: number) => (projectId === 7 ? [{ mark: 'B1', zone: 'Zone-A', from: 100, to: 70 }] : [])),
  }
  return { prisma, db, stages, svc: new FabPresetsService(prisma, stages) }
}

const STD = { id: 1, name: 'Standard 10 stages', items: [item('Cut', 60, 1), item('Weld', 40, 2)] }
const BODY = (name: string, items: [string, number][]) => ({ name, items: items.map(([n, w]) => ({ name: n, weight: w })) })

describe('FabPresetsService.list', () => {
  it('lists presets with their items in order and how many projects use the same list', async () => {
    const { svc } = makePrisma([STD], [], [{ id: 7, project_code: '0X999', fab_stage_preset_id: 1 }, { id: 8, project_code: '0X240', fab_stage_preset_id: 1 }])
    const r = await svc.list('BDP')
    expect(r.can_edit).toBe(false)
    expect(r.presets).toEqual([{ id: 1, name: 'Standard 10 stages', items: [item('Cut', 60, 1), item('Weld', 40, 2)], used_by: 2, projects: ['0X999', '0X240'] }])
  })
})

describe('FabPresetsService create / update / delete', () => {
  it('items that are not a list are a 400, not a 500', async () => {
    const { svc } = makePrisma([])
    await expect(svc.create({ name: 'X', items: 'Cut' as any }, 5, 'BCD')).rejects.toThrow(BadRequestException)
    await expect(svc.create({ name: 'X', items: { 0: { name: 'Cut', weight: 100 } } as any }, 5, 'BCD')).rejects.toThrow(BadRequestException)
  })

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

  it('saving a preset re-applies it to every project that uses it, in the same transaction, matched by name', async () => {
    const linked = [{ id: 7, project_code: '0X999', fab_stage_preset_id: 1 }, { id: 8, project_code: '0X240', fab_stage_preset_id: 1 }]
    const projectStages = [
      { id: 71, project_id: 7, name: 'Cut', weight: 60, seq: 1, active: true }, { id: 72, project_id: 7, name: 'Weld', weight: 40, seq: 2, active: true },
      { id: 81, project_id: 8, name: 'cut', weight: 60, seq: 1, active: true },
    ]
    const { svc, stages, prisma } = makePrisma([STD], projectStages, linked)
    await svc.update(1, BODY('Standard 10 stages', [['Cut', 30], ['Galvanize', 70]]), 5, 'BCD')
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(stages.writeList).toHaveBeenCalledTimes(2)
    const [, pid7, rows7, uid, applied] = stages.writeList.mock.calls[0]
    expect([pid7, uid]).toEqual([7, 5])
    expect(rows7).toEqual([{ id: 71, name: 'Cut', weight: 30 }, { name: 'Galvanize', weight: 70 }]) // Cut keeps its id; Weld drops out
    expect(applied).toMatchObject({ id: 1, name: 'Standard 10 stages', action: 'preset_update' })
    expect(stages.writeList.mock.calls[1][2]).toEqual([{ id: 81, name: 'Cut', weight: 30 }, { name: 'Galvanize', weight: 70 }])
  })

  it('previewing a preset change lists, per project using it, the marks at 100% that would drop', async () => {
    const linked = [{ id: 7, project_code: '0X999', fab_stage_preset_id: 1 }, { id: 8, project_code: '0X240', fab_stage_preset_id: 1 }]
    const { svc } = makePrisma([STD], [], linked)
    const r = await svc.previewUpdate(1, BODY('Standard 10 stages', [['Cut', 100]]))
    expect(r.projects.map(p => ({ code: p.code, dropping: p.dropping }))).toEqual([
      { code: '0X999', dropping: [{ mark: 'B1', zone: 'Zone-A', from: 100, to: 70 }] },
      { code: '0X240', dropping: [] },
    ])
  })

  // Review I1: preset items have no ids, so a renamed stage carries its old
  // name (`from`) and the project's stage is renamed, not swapped for a new one.
  it('a stage renamed in the preset is renamed in each project (same id, progress kept)', async () => {
    const linked = [{ id: 7, project_code: '0X999', fab_stage_preset_id: 1 }]
    const projectStages = [
      { id: 71, project_id: 7, name: 'Cut', weight: 60, seq: 1, active: true }, { id: 72, project_id: 7, name: 'Weld', weight: 40, seq: 2, active: true },
    ]
    const { svc, stages } = makePrisma([STD], projectStages, linked)
    await svc.update(1, { name: 'Standard 10 stages', items: [{ name: 'Cut', weight: 60 }, { name: 'Welding', weight: 40, from: 'Weld' }] }, 5, 'BCD')
    expect(stages.writeList.mock.calls[0][2]).toEqual([{ id: 71, name: 'Cut', weight: 60 }, { id: 72, name: 'Welding', weight: 40 }])
  })

  it('the confirm lists, per project, the stages that are added, hidden and renamed', async () => {
    const linked = [{ id: 7, project_code: '0X999', fab_stage_preset_id: 1 }]
    const projectStages = [
      { id: 71, project_id: 7, name: 'Cut', weight: 60, seq: 1, active: true }, { id: 72, project_id: 7, name: 'Weld', weight: 40, seq: 2, active: true },
      { id: 73, project_id: 7, name: 'Paint', weight: 0, seq: 3, active: true },
    ]
    const { svc } = makePrisma([STD], projectStages, linked)
    const r = await svc.previewUpdate(1, { name: 'Standard 10 stages', items: [{ name: 'Cutting', weight: 50, from: 'Cut' }, { name: 'Galvanize', weight: 50 }] })
    expect(r.projects[0]).toMatchObject({ code: '0X999', added: ['Galvanize'], hidden: ['Weld', 'Paint'], renamed: [{ from: 'Cut', to: 'Cutting' }] })
  })

  // Review I3: two saves at once must not leave both item lists behind, and a
  // project linked meanwhile must not miss the re-apply.
  it('locks the preset row first, then replaces its items, then reads the linked projects — all in the transaction', async () => {
    const { svc, prisma } = makePrisma([STD], [], [{ id: 7, project_code: '0X999', fab_stage_preset_id: 1 }])
    prisma.project.findMany.mockClear()
    await svc.update(1, BODY('Standard 10 stages', [['Cut', 100]]), 5, 'BCD')
    const lock = prisma.fab_stage_preset.update.mock.invocationCallOrder[0]
    const del = prisma.fab_stage_preset_item.deleteMany.mock.invocationCallOrder[0]
    const read = prisma.project.findMany.mock.invocationCallOrder.at(-1)
    const tx = prisma.$transaction.mock.invocationCallOrder[0]
    expect(tx < lock && lock < del && del < read).toBe(true)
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
