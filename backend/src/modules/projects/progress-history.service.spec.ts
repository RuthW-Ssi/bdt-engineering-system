import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { ProgressHistoryService } from './progress-history.service'
import { ProgressChangeLogService } from './progress-change-log.service'

/* eslint-disable @typescript-eslint/no-explicit-any */
import { phaseRows, standardConfig, stage } from './progress-test-fixtures'

// Standard layout + a hidden stage (id 9) on Fabrication.
const CONFIG = standardConfig()
CONFIG[0].stages.push(stage(9, { name: 'Galvanize', weight: 0, active: false }))

function makePrisma(overrides: Record<string, unknown> = {}) {
  const base = {
    project: { findUnique: jest.fn().mockResolvedValue({ id: 1, project_code: '0X220' }) },
    progress_change_batch: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 99 }),
    },
    progress_change_entry: {
      findMany: jest.fn().mockResolvedValue([]),
      createMany: jest.fn(),
    },
    bom_assembly: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue({ id: 80 }) },
    bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn().mockResolvedValue({}) },
    bom_assembly_phase_date: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn().mockResolvedValue({}) },
    project_progress_phase: { findMany: jest.fn().mockResolvedValue(phaseRows(CONFIG)) },
    project_zone: { findMany: jest.fn().mockResolvedValue([]) },
  }
  // Shallow-merge each top-level module so e.g. overriding
  // `progress_change_batch: { findFirst }` doesn't clobber the base's `create` mock.
  const merged: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(overrides)) {
    const baseValue = (base as Record<string, unknown>)[key]
    merged[key] = value && typeof value === 'object' && baseValue && typeof baseValue === 'object' ? { ...baseValue, ...value } : value
  }
  const prisma = merged as unknown as any
  prisma.$transaction = jest.fn((fn: unknown) => (typeof fn === 'function' ? (fn as any)(prisma) : Promise.all(fn as any)))
  return prisma
}

function makeService(prisma: any) {
  return new ProgressHistoryService(prisma, new ProgressChangeLogService(prisma))
}

const D1 = new Date('2026-08-01T00:00:00.000Z')
const D2 = new Date('2026-08-02T00:00:00.000Z')

describe('ProgressHistoryService.listBatches', () => {
  it('marks a batch rolled back only when some OTHER batch targets it via rolled_back_batch_id', async () => {
    const prisma = makePrisma({
      progress_change_batch: {
        findMany: jest.fn().mockResolvedValue([
          { id: 2, source: 'rollback', rolled_back_batch_id: 1, file_name: null, create_date: D2, create_user: { name: 'Tao' }, entries: [] },
          { id: 1, source: 'manual_edit', rolled_back_batch_id: null, file_name: null, create_date: D1, create_user: { name: 'Tao' }, entries: [{ assembly_id: 80 }] },
        ]),
      },
    })
    const svc = makeService(prisma)
    const result = await svc.listBatches('0X220')

    expect(result.find(b => b.id === 1)?.rolledBack).toBe(true)
    expect(result.find(b => b.id === 2)?.rolledBack).toBe(false)
  })

  it('affectedAssemblyCount counts DISTINCT assemblies, not entry rows', async () => {
    const prisma = makePrisma({
      progress_change_batch: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 1, source: 'bulk_edit', rolled_back_batch_id: null, file_name: null, create_date: D1, create_user: { name: 'Tao' },
            entries: [{ assembly_id: 80 }, { assembly_id: 80 }, { assembly_id: 81 }], // 2 fields on 80, 1 on 81
          },
        ]),
      },
    })
    const svc = makeService(prisma)
    const result = await svc.listBatches('0X220')
    expect(result[0].affectedAssemblyCount).toBe(2)
  })
})

describe('ProgressHistoryService.getBatchDetail', () => {
  it('maps entries to zone/mark via the assembly + zone lookup', async () => {
    const prisma = makePrisma({
      progress_change_batch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 1, source: 'manual_edit', file_name: null, rolled_back_batch_id: null, create_date: D1,
          create_user: { name: 'Tao' },
          entries: [{ assembly_id: 80, field: 'stage:1', old_value: '3', new_value: '80' }],
        }),
      },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([{ id: 80, assembly_mark: 'TC-CO1', dispatch: { zone_id: 10 } }]) },
      project_zone: { findMany: jest.fn().mockResolvedValue([{ id: 10, label: 'Zone-A' }]) },
    })
    const svc = makeService(prisma)
    const detail = await svc.getBatchDetail('0X220', 1)
    expect(detail.changes).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', field: 'stage:1', label: 'Cut', unit: null, old: '3', new: '80' }])
  })

  it('throws NotFoundException for a batch that does not belong to this project', async () => {
    const prisma = makePrisma({ progress_change_batch: { findFirst: jest.fn().mockResolvedValue(null) } })
    const svc = makeService(prisma)
    await expect(svc.getBatchDetail('0X220', 999)).rejects.toThrow('Batch 999 not found')
  })
})

describe('ProgressHistoryService.rollback', () => {
  const targetBatch = {
    id: 1, create_date: D1,
    entries: [{ assembly_id: 80, field: 'stage:1', old_value: '3', new_value: '80' }],
  }

  it('rejects rolling back a batch that was already rolled back', async () => {
    const prisma = makePrisma({
      progress_change_batch: {
        findFirst: jest.fn()
          .mockResolvedValueOnce(targetBatch) // the batch lookup
          .mockResolvedValueOnce({ id: 5 }), // the "already rolled back?" lookup finds a rollback row
      },
    })
    const svc = makeService(prisma)
    await expect(svc.rollback('0X220', 1, 7, false, 'admin')).rejects.toThrow(BadRequestException)
  })

  it('reports conflicts and writes nothing when a field was touched again by a later batch', async () => {
    const prisma = makePrisma({
      progress_change_batch: { findFirst: jest.fn().mockResolvedValueOnce(targetBatch).mockResolvedValueOnce(null) },
      progress_change_entry: {
        findMany: jest.fn().mockResolvedValue([
          { assembly_id: 80, field: 'stage:1', batch: { create_date: D2, create_user: { name: 'Someone Else' } } },
        ]),
        createMany: jest.fn(),
      },
    })
    const svc = makeService(prisma)
    const result = await svc.rollback('0X220', 1, 7, false, 'admin')

    expect(result.conflicts).toEqual([{ mark: '#80', field: 'stage:1', changedBy: 'Someone Else', changedAt: D2 }])
    expect(result.newBatchId).toBeNull()
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  it('rejects up front (before the conflict prompt) when the batch touches a phase the department does not own', async () => {
    const findMany = jest.fn()
    const prisma = makePrisma({
      progress_change_batch: { findFirst: jest.fn().mockResolvedValueOnce(targetBatch).mockResolvedValueOnce(null) },
      progress_change_entry: { findMany, createMany: jest.fn() },
    })
    const svc = makeService(prisma)
    await expect(svc.rollback('0X220', 1, 7, false, 'BSC')).rejects.toThrow(ForbiddenException)
    expect(findMany).not.toHaveBeenCalled() // conflict detection never ran
  })

  // 2026-09-29 — a rollback is an edit too: it must respect department sections.
  it('rejects a rollback that would revert a section the user\'s department does not own', async () => {
    const prisma = makePrisma({
      progress_change_batch: { findFirst: jest.fn().mockResolvedValueOnce(targetBatch).mockResolvedValueOnce(null) },
      progress_change_entry: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([{ id: 80, qty: 4, weight_kg: 100 }]) },
      bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue([{ assembly_id: 80, stage_id: 1, pct: 80, pcs: null, kg: null, status_value: null, stage: { input_type: 'pct' } }]), upsert: jest.fn().mockResolvedValue({}) },
    })
    const svc = makeService(prisma)
    await expect(svc.rollback('0X220', 1, 7, true, 'BSC')).rejects.toThrow(ForbiddenException)
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  it('force=true applies despite conflicts, writing the old value back', async () => {
    const prisma = makePrisma({
      progress_change_batch: { findFirst: jest.fn().mockResolvedValueOnce(targetBatch).mockResolvedValueOnce(null) },
      progress_change_entry: {
        findMany: jest.fn().mockResolvedValue([{ assembly_id: 80, field: 'stage:1', batch: { create_date: D2, create_user: { name: 'X' } } }]),
        createMany: jest.fn(),
      },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([{ id: 80, qty: 4, weight_kg: 100 }]) },
      bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue([{ assembly_id: 80, stage_id: 1, pct: 80, pcs: null, kg: null, status_value: null, stage: { input_type: 'pct' } }]), upsert: jest.fn().mockResolvedValue({}) },
    })
    const svc = makeService(prisma)
    const result = await svc.rollback('0X220', 1, 7, true, 'admin')

    expect(result.conflicts).toEqual([])
    expect(prisma.bom_assembly_stage_progress.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { assembly_id_stage_id: { assembly_id: 80, stage_id: 1 } }, update: expect.objectContaining({ pct: 3 }) }),
    )
    expect(prisma.progress_change_batch.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ source: 'rollback', rolled_back_batch_id: 1 }) }),
    )
    expect(result.newBatchId).toBe(99)
  })

  it('a no-conflict rollback needs no force flag and still produces a new batch', async () => {
    const prisma = makePrisma({
      progress_change_batch: { findFirst: jest.fn().mockResolvedValueOnce(targetBatch).mockResolvedValueOnce(null) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([{ id: 80, qty: 4, weight_kg: 100 }]) },
      bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue([{ assembly_id: 80, stage_id: 1, pct: 80, pcs: null, kg: null, status_value: null, stage: { input_type: 'pct' } }]), upsert: jest.fn().mockResolvedValue({}) },
    })
    const svc = makeService(prisma)
    const result = await svc.rollback('0X220', 1, 7, false, 'admin')
    expect(result.conflicts).toEqual([])
    expect(result.newBatchId).toBe(99)
  })

  // The alwaysCreateBatch wiring (progress-change-log.service.spec.ts covers
  // logBatch itself) — here we confirm rollback's OWN no-op case (writing a
  // value that already matches current state) still produces a batch id,
  // not null, so "already rolled back" stays answerable on retry.
  it('still returns a real batch id even when the write ends up being a no-op', async () => {
    const prisma = makePrisma({
      progress_change_batch: { findFirst: jest.fn().mockResolvedValueOnce(targetBatch).mockResolvedValueOnce(null) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([{ id: 80, qty: 4, weight_kg: 100 }]) },
      // Current value already equals what rollback is about to write (3) —
      // zero-diff write, but the batch must still be created.
      bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue([{ assembly_id: 80, stage_id: 1, pct: 3, pcs: null, kg: null, status_value: null, stage: { input_type: 'pct' } }]), upsert: jest.fn().mockResolvedValue({}) },
    })
    const svc = makeService(prisma)
    const result = await svc.rollback('0X220', 1, 7, false, 'admin')
    expect(result.newBatchId).toBe(99)
    expect(prisma.progress_change_entry.createMany).not.toHaveBeenCalled() // no entries, but...
    expect(prisma.progress_change_batch.create).toHaveBeenCalled() // ...the batch itself still exists
  })

  it('an empty batch (no entries at all) is a no-op — nothing to roll back', async () => {
    const prisma = makePrisma({
      progress_change_batch: { findFirst: jest.fn().mockResolvedValueOnce({ ...targetBatch, entries: [] }).mockResolvedValueOnce(null) },
    })
    const svc = makeService(prisma)
    const result = await svc.rollback('0X220', 1, 7, false, 'admin')
    expect(result).toEqual({ conflicts: [], newBatchId: null })
  })
})

describe('ProgressHistoryService — labels', () => {
  it('labels a hidden stage "(hidden)", a date "<Phase> plan", and an old payment_status entry "Material Payment (old status)"', async () => {
    const prisma = makePrisma({
      progress_change_batch: {
        findFirst: jest.fn().mockResolvedValue({
          id: 5, source: 'manual_edit', file_name: null, rolled_back_batch_id: null, create_date: D1, create_user: { name: 'Tao' },
          entries: [
            { assembly_id: 80, field: 'stage:9', old_value: '0', new_value: '50' },
            { assembly_id: 80, field: 'phase:3:plan', old_value: null, new_value: '2026-12-01' },
            { assembly_id: 80, field: 'payment_status', old_value: 'Not Disbursed', new_value: 'Paid' },
            { assembly_id: 80, field: 'stage:3', old_value: '0', new_value: '500' },
          ],
        }),
      },
    })
    const detail = await makeService(prisma).getBatchDetail('0X220', 5)
    expect(detail.changes.map((c: any) => c.label)).toEqual(['Galvanize (hidden)', 'Transportation plan', 'Material Payment (old status)', 'Paid (kg)'])
    expect(detail.changes.map((c: any) => c.unit)).toEqual([null, null, null, 'kg'])
  })
})

describe('ProgressHistoryService.rollback — values', () => {
  const rollbackOf = (entries: any[], assembly: any, current: any[] = []) => makePrisma({
    progress_change_batch: { findFirst: jest.fn().mockResolvedValueOnce({ id: 5, create_date: D1, entries }).mockResolvedValueOnce(null) },
    bom_assembly: { findMany: jest.fn().mockResolvedValue([{ id: 80, ...assembly }]) },
    bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue(current), upsert: jest.fn().mockResolvedValue({}) },
  })
  const kgRow = (kg: number) => ({ assembly_id: 80, stage_id: 3, pct: 0, pcs: null, kg, status_value: null, stage: { input_type: 'kg' } })

  it('rolling back an entry of a hidden stage still writes that stage row, all-or-nothing', async () => {
    const prisma = rollbackOf([{ assembly_id: 80, field: 'stage:9', old_value: '0', new_value: '50' }], { qty: 1, weight_kg: 100 },
      [{ assembly_id: 80, stage_id: 9, pct: 50, pcs: null, kg: null, status_value: null, stage: { input_type: 'pct' } }])
    const result = await makeService(prisma).rollback('0X220', 5, 1, false, 'admin')
    expect(result.newBatchId).toBe(99)
    expect(prisma.bom_assembly_stage_progress.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { assembly_id_stage_id: { assembly_id: 80, stage_id: 9 } }, update: expect.objectContaining({ pct: 0 }) }),
    )
  })

  it('an old payment_status "Paid" entry rolls back to the mark\'s CURRENT weight in kg', async () => {
    const prisma = rollbackOf([{ assembly_id: 80, field: 'payment_status', old_value: 'Paid', new_value: 'Not Disbursed' }], { qty: 1, weight_kg: 420 })
    await makeService(prisma).rollback('0X220', 5, 1, false, 'admin')
    expect(prisma.bom_assembly_stage_progress.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { assembly_id_stage_id: { assembly_id: 80, stage_id: 3 } }, update: expect.objectContaining({ kg: 420 }) }),
    )
  })

  it('an old payment_status other than Paid rolls back to 0 kg', async () => {
    const prisma = rollbackOf([{ assembly_id: 80, field: 'payment_status', old_value: 'Disbursed', new_value: 'Paid' }], { qty: 1, weight_kg: 420 }, [kgRow(420)])
    await makeService(prisma).rollback('0X220', 5, 1, false, 'admin')
    expect(prisma.bom_assembly_stage_progress.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ kg: 0 }) }))
  })

  it('a kg value is clamped to the mark\'s current weight (the weight dropped since)', async () => {
    const prisma = rollbackOf([{ assembly_id: 80, field: 'stage:3', old_value: '500', new_value: '0' }], { qty: 1, weight_kg: 300 })
    await makeService(prisma).rollback('0X220', 5, 1, false, 'admin')
    expect(prisma.bom_assembly_stage_progress.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ kg: 300 }) }))
  })

  it('a pcs value is clamped to the mark\'s qty', async () => {
    const prisma = rollbackOf([{ assembly_id: 80, field: 'stage:4', old_value: '9', new_value: '0' }], { qty: 4, weight_kg: 1 })
    await makeService(prisma).rollback('0X220', 5, 1, false, 'admin')
    expect(prisma.bom_assembly_stage_progress.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ pcs: 4 }) }))
  })

  it('a date entry rolls back to the old date (or clears it)', async () => {
    const prisma = rollbackOf([{ assembly_id: 80, field: 'phase:3:plan', old_value: null, new_value: '2026-12-01' }], { qty: 1, weight_kg: 1 },
      [])
    prisma.bom_assembly_phase_date.findMany = jest.fn().mockResolvedValue([{ assembly_id: 80, phase_id: 3, plan_date: new Date('2026-12-01'), actual_date: null }])
    await makeService(prisma).rollback('0X220', 5, 1, false, 'admin')
    expect(prisma.bom_assembly_phase_date.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ plan_date: null }) }))
  })
})

describe('ProgressHistoryService — filters', () => {
  const call = (q: any, prisma = makePrisma()) => makeService(prisma).listBatches('0X220', q).then(() => prisma.progress_change_batch.findMany.mock.calls[0][0].where)

  it('phase_ids narrows to the entries of that phase\'s stages and dates (plus the old payment_status for the payment phase)', async () => {
    const where = await call({ phase_ids: '2,3' })
    expect(where.project_id).toBe(1)
    expect(where.entries.some.field.in.sort()).toEqual(['payment_status', 'phase:2:actual', 'phase:2:plan', 'phase:3:actual', 'phase:3:plan', 'stage:3', 'stage:4'].sort())
  })

  it('user_id filters by the batch creator', async () => {
    expect((await call({ user_id: '7' })).create_uid).toBe(7)
  })

  it('from / to are inclusive days (to = start of the next day, exclusive)', async () => {
    const where = await call({ from: '2026-12-01', to: '2026-12-03' })
    expect(where.create_date).toEqual({ gte: new Date('2026-12-01T00:00:00.000Z'), lt: new Date('2026-12-04T00:00:00.000Z') })
  })

  it('rejects malformed input and phases of another project', async () => {
    await expect(call({ phase_ids: 'abc' })).rejects.toThrow(BadRequestException)
    await expect(call({ phase_ids: '99' })).rejects.toThrow('not in this project')
    await expect(call({ user_id: 'x' })).rejects.toThrow(BadRequestException)
    await expect(call({ from: '2026-13-45' })).rejects.toThrow(BadRequestException)
    await expect(call({ from: '2026-12-05', to: '2026-12-01' })).rejects.toThrow('from must not be after to')
  })

  it('a mark\'s own history applies the phase filter to its entries', async () => {
    const prisma = makePrisma()
    await makeService(prisma).getAssemblyHistory('0X220', 80, { phase_ids: '1' })
    const where = prisma.progress_change_entry.findMany.mock.calls[0][0].where
    expect(where.assembly_id).toBe(80)
    expect(where.field.in).toEqual(expect.arrayContaining(['stage:1', 'stage:2', 'stage:9', 'phase:1:plan', 'phase:1:actual']))
    expect(where.batch.entries).toBeUndefined()
  })
})
