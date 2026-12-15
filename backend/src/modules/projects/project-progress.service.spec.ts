import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common'
import { ProjectProgressService, computePhaseStates, effectiveQty } from './project-progress.service'
import { phaseRows, standardConfig } from './progress-test-fixtures'

/* eslint-disable @typescript-eslint/no-explicit-any */
const CONFIG = standardConfig() // stages: 1 Cut(60) 2 Weld(40) | 3 Paid kg | 4 Loaded pcs | 5 Erected pcs

// Shallow-merges each top-level module so an override like `{ bom_assembly: { findFirst } }` keeps the other default mocks.
function makePrisma(overrides: Record<string, unknown> = {}) {
  const base = {
    project: { findUnique: jest.fn().mockResolvedValue({ id: 1, project_code: '0X220' }) },
    project_zone: { findFirst: jest.fn().mockResolvedValue({ id: 10, project_id: 1 }), findMany: jest.fn().mockResolvedValue([]) },
    bom_assembly: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
    project_progress_phase: { findMany: jest.fn().mockResolvedValue(phaseRows(CONFIG)) },
    bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn().mockResolvedValue({}) },
    bom_assembly_phase_date: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn().mockResolvedValue({}) },
    progress_change_batch: { create: jest.fn().mockResolvedValue({ id: 1 }) },
    progress_change_entry: { createMany: jest.fn() },
    bom_dispatch: { findMany: jest.fn().mockResolvedValue([]) },
    bim_model: { findFirst: jest.fn().mockResolvedValue(null) },
    bim_element: { findMany: jest.fn().mockResolvedValue([]), groupBy: jest.fn().mockResolvedValue([]) },
  }
  const merged: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(overrides)) {
    const baseValue = (base as Record<string, unknown>)[key]
    merged[key] = value && typeof value === 'object' && baseValue && typeof baseValue === 'object' ? { ...baseValue, ...value } : value
  }
  const prisma = merged as unknown as any
  prisma.$transaction = jest.fn((arg: unknown) => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg as Promise<unknown>[])))
  return prisma
}

const D = new Date('2026-07-01')
const sr = (stage_id: number, input_type: string, v: number) => ({ stage_id, pct: input_type === 'pct' ? v : 0, pcs: input_type === 'pcs' ? v : null, kg: input_type === 'kg' ? v : null, status_value: null, stage: { input_type } })
const date = (phase_id: number, plan: string | null, actual: string | null = null) => ({ phase_id, plan_date: plan ? new Date(plan) : null, actual_date: actual ? new Date(actual) : null })

describe('effectiveQty', () => {
  it('null/zero/decimal qty all resolve to at least one physical piece', () => {
    expect(effectiveQty(null)).toBe(1)
    expect(effectiveQty(0)).toBe(1)
    expect(effectiveQty(4)).toBe(4)
    expect(effectiveQty('16.000')).toBe(16)
    expect(effectiveQty(2.6)).toBe(3)
  })
})

describe('computePhaseStates — per-mark % and status', () => {
  const full = { 'stage:1': 100, 'stage:2': 100, 'stage:3': 100, 'stage:4': 2, 'stage:5': 2 }
  const meta = { qty: 2, weightKg: 100 }

  it('phase % = Σ weight × fraction; passed once above 0; dark only at 100', () => {
    const s = computePhaseStates(CONFIG, { 'stage:1': 100, 'stage:2': 25, 'stage:4': 1 }, meta)
    expect(s.phase_pct).toEqual({ 1: 70, 2: 0, 3: 50, 4: 0 })
    expect(s.phases[1]).toEqual({ passed: true, shade: 'light' })
    expect(s.phases[2].passed).toBe(false)
    expect(s.status).toBe('progress')
    expect(s.status_phase_id).toBe(3) // the furthest phase with progress, in preset order
  })

  it('done = every active phase at 100%', () => {
    const s = computePhaseStates(CONFIG, full, meta)
    expect(s.status).toBe('done')
    expect(computePhaseStates(CONFIG, { ...full, 'stage:5': 1 }, meta).status).toBe('progress')
  })

  it('no values = notstart', () => {
    expect(computePhaseStates(CONFIG, null, meta).status).toBe('notstart')
  })

  it('kg over the weight is kept and counts as 100%', () => {
    expect(computePhaseStates(CONFIG, { 'stage:3': 900 }, meta).phase_pct[2]).toBe(100)
  })

  it('a kg phase on a mark with no weight is null ("waits for BOM weight"), never passed, and blocks done', () => {
    const noW = { qty: 2, weightKg: null }
    const s = computePhaseStates(CONFIG, { ...full }, noW)
    expect(s.phase_pct[2]).toBeNull()
    expect(s.phases[2].passed).toBe(false)
    expect(s.status).not.toBe('done')
  })

  it('a hidden phase or a phase with no active stage is left out', () => {
    const cfg = standardConfig()
    cfg[3].active = false
    cfg[2].stages[0].active = false
    expect(Object.keys(computePhaseStates(cfg, null, meta).phase_pct)).toEqual(['1', '2'])
    const s = computePhaseStates(cfg, { 'stage:1': 100, 'stage:2': 100, 'stage:3': 100 }, meta)
    expect(s.status).toBe('done')
  })
})

describe('getOverview — zone and project rollup', () => {
  const overview = async (rows: any[], zones = [{ id: 10, code: 'Z1', label: 'Zone-A', is_placeholder: false }], config = CONFIG) => {
    const prisma = makePrisma({
      project_zone: { findMany: jest.fn().mockResolvedValue(zones) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue(rows) },
      project_progress_phase: { findMany: jest.fn().mockResolvedValue(phaseRows(config)) },
    })
    return new ProjectProgressService(prisma).getOverview('0X220')
  }
  const mark = (over: any) => ({ dispatch: { zone_id: 10, source: 'BOM' }, phase_dates: [], stage_progress: [], ...over })
  const A = mark({ qty: 2, weight_kg: 100, stage_progress: [sr(1, 'pct', 100), sr(3, 'kg', 50), sr(4, 'pcs', 1)] }) // fab 60, pay 50, load 50
  const B = mark({ qty: 2, weight_kg: 300, stage_progress: [sr(1, 'pct', 100), sr(2, 'pct', 100), sr(3, 'kg', 600), sr(4, 'pcs', 2)] }) // fab 100, pay 100 (kg over), load 100
  const C = mark({ qty: 1, weight_kg: null, stage_progress: [sr(3, 'kg', 70)] }) // no weight: kg held

  it('weight-based phases = Σ(weight × %) / Σ weight; pcs-based phase = Σ pcs / Σ qty', async () => {
    const { total } = await overview([A, B, C])
    const pct = Object.fromEntries(total.phases.map(p => [p.phase_id, p.pct]))
    expect(pct[1]).toBe(90) // (100×60 + 300×100) / 400
    expect(pct[2]).toBe(87.5) // (100×50 + 300×100) / 400 — C has no weight and adds nothing
    expect(pct[3]).toBe(60) // (1 + 2 + 0) / 5 pcs
    expect(pct[4]).toBe(0)
    expect(total.phases.map(p => p.basis)).toEqual(['weight', 'weight', 'pcs', 'pcs'])
  })

  it('combined % = equal average of the phases with dates on (Fabrication, Transportation, Erection)', async () => {
    const { total } = await overview([A, B, C])
    expect(total.combined_pct).toBe(50) // (90 + 60 + 0) / 3 — Material Payment has no dates
  })

  it('kg over the weight: counted in kg_over_count; kg stored on a mark with no weight: held_kg + held_by_stage', async () => {
    const { total } = await overview([A, B, C])
    expect(total.kg_over_count).toBe(1)
    const pay = total.phases.find(p => p.phase_id === 2)!
    expect(pay.held_kg).toBe(70)
    expect(pay.held_by_stage).toEqual([{ stage_id: 3, kg: 70 }])
    expect(total.phases.find(p => p.phase_id === 1)!.held_kg).toBeUndefined()
  })

  it('status buckets: done / in progress / not started', async () => {
    const D = mark({ qty: 1, weight_kg: 10, stage_progress: [sr(1, 'pct', 100), sr(2, 'pct', 100), sr(3, 'kg', 10), sr(4, 'pcs', 1), sr(5, 'pcs', 1)] })
    const { total } = await overview([A, C, D])
    expect(total.buckets).toEqual({ notstart: 1, in_progress: 1, done: 1 })
  })

  it('zero rows → zeros, no division blow-ups; combined null when no phase has dates', async () => {
    const { total } = await overview([])
    expect(total.phases.every(p => p.pct === 0)).toBe(true)
    const noDates = standardConfig().map(p => ({ ...p, has_dates: false }))
    expect((await overview([A], undefined, noDates)).total.combined_pct).toBeNull()
  })

  it('a phase whose every active stage is pcs uses pieces; adding a kg stage switches it to weight', async () => {
    const cfg = standardConfig()
    cfg[2].stages.push({ ...cfg[2].stages[0], id: 8, name: 'Kg', input_type: 'kg', weight: 0 })
    const { total } = await overview([A, B], undefined, cfg)
    expect(total.phases.find(p => p.phase_id === 3)!.basis).toBe('weight')
  })

  it('a hidden stage is not counted', async () => {
    const cfg = standardConfig()
    cfg[0].stages[1].active = false
    cfg[0].stages[0].weight = 100
    const { total } = await overview([A], undefined, cfg)
    expect(total.phases.find(p => p.phase_id === 1)!.pct).toBe(100)
  })

  it('placeholder-zone marks are in the placeholder zone row but not in the project total', async () => {
    const P = mark({ qty: 1, weight_kg: 1000, stage_progress: [sr(1, 'pct', 100), sr(2, 'pct', 100)], dispatch: { zone_id: 20, source: 'BIM_PLACEHOLDER' } })
    const r = await overview([A, P], [{ id: 10, code: 'Z1', label: 'Zone-A', is_placeholder: false }, { id: 20, code: 'BIM', label: 'BIM', is_placeholder: true }])
    expect(r.zones.find(z => z.zone_id === 20)!.assembly_count).toBe(1)
    expect(r.total.assembly_count).toBe(1)
    expect(r.total.phases.find(p => p.phase_id === 1)!.pct).toBe(60)
  })

  it('plan-date breakdown per phase with dates: not started / on time / delay', async () => {
    const past = '2020-01-01'
    const rows = [
      mark({ qty: 1, weight_kg: 10, stage_progress: [sr(1, 'pct', 100), sr(2, 'pct', 100)], phase_dates: [date(1, past, '2019-12-31')] }), // done on time
      mark({ qty: 1, weight_kg: 10, stage_progress: [sr(1, 'pct', 10)], phase_dates: [date(1, past)] }), // started, plan passed → delay
      mark({ qty: 1, weight_kg: 10, stage_progress: [], phase_dates: [date(1, past)] }), // not started
    ]
    const { total } = await overview(rows)
    expect(total.phases[0].plan_breakdown).toEqual([{ date: past, total: 3, not_started: 1, on_time: 1, delay: 1 }])
    expect(total.phases[1].plan_breakdown).toBeUndefined() // Material Payment has no dates
  })
})

describe('getProjectRows — row output', () => {
  it('carries each stage value, dates, phase %, status and kg_over (kg above the weight is kept)', async () => {
    const prisma = makePrisma({
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([{
          id: 1, assembly_mark: 'M1', qty: 2, weight_kg: 100, stage_progress: [sr(3, 'kg', 150), sr(1, 'pct', 40)],
          phase_dates: [date(1, '2026-12-10')], dispatch: { zone: { id: 10, code: 'Z1', label: 'Zone-A' } },
        }]),
      },
    })
    const [row] = await new ProjectProgressService(prisma).getProjectRows('0X220') as any[]
    expect(row['stage:3']).toBe(150)
    expect(row['stage:1']).toBe(40)
    expect(row['stage:2']).toBe(0) // no row = default
    expect(row['phase:1:plan']).toEqual(new Date('2026-12-10'))
    expect(row['phase:2:plan']).toBeUndefined() // Material Payment has no dates
    expect(row.kg_over).toEqual({ 3: 50 })
    expect(row.phase_pct).toEqual({ 1: 24, 2: 100, 3: 0, 4: 0 })
    expect(row.status).toBe('progress')
  })

  it('a mark with no weight: phase % for the kg phase is null, the typed kg is returned as typed', async () => {
    const prisma = makePrisma({
      bom_assembly: { findMany: jest.fn().mockResolvedValue([{ id: 1, assembly_mark: 'M1', qty: 1, weight_kg: null, stage_progress: [sr(3, 'kg', 70)], phase_dates: [], dispatch: { zone: { id: 10, code: 'Z1', label: 'Z' } } }]) },
    })
    const [row] = await new ProjectProgressService(prisma).getProjectRows('0X220') as any[]
    expect(row.phase_pct[2]).toBeNull()
    expect(row['stage:3']).toBe(70)
    expect(row.kg_over).toEqual({})
  })
})

describe('updateAssemblyProgress', () => {
  const assembly = (over: any = {}) => ({ id: 80, qty: 4, weight_kg: 100, dispatch: { project_id: 1 }, ...over })
  const svcOf = (a: any = assembly()) => {
    const prisma = makePrisma({ bom_assembly: { findFirst: jest.fn().mockResolvedValue(a) } })
    return { prisma, svc: new ProjectProgressService(prisma) }
  }
  const upsertOf = (prisma: any, stageId: number) => prisma.bom_assembly_stage_progress.upsert.mock.calls.map((c: any) => c[0]).find((c: any) => c.where.assembly_id_stage_id.stage_id === stageId)

  it('404s when the assembly is in another project', async () => {
    const { svc } = svcOf(null as any)
    await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:1': 10 }, 1, 'BCD')).rejects.toThrow(NotFoundException)
  })

  it('clamps: pct to 0..100 (rounded), pcs to qty, kg to the weight', async () => {
    const { svc, prisma } = svcOf()
    await svc.updateAssemblyProgress('0X220', 80, { 'stage:1': 250, 'stage:2': 49.6, 'stage:3': 500, 'stage:4': 9 }, 1, 'BCD')
    expect(upsertOf(prisma, 1).update.pct).toBe(100)
    expect(upsertOf(prisma, 2).update.pct).toBe(50)
    expect(upsertOf(prisma, 3).update.kg).toBe(100)
    expect(upsertOf(prisma, 4).update.pcs).toBe(4)
  })

  it('a mark with no weight takes the typed kg raw (to 3 decimals)', async () => {
    const { svc, prisma } = svcOf(assembly({ weight_kg: null }))
    const out = await svc.updateAssemblyProgress('0X220', 80, { 'stage:3': 123.45678 }, 1, 'BCD') as any
    expect(upsertOf(prisma, 3).update.kg).toBe(123.457)
    expect(out.phase_pct[2]).toBeNull()
  })

  it('kg exactly the weight = 100% and not over; one more kg is capped at the weight', async () => {
    const { svc } = svcOf(assembly({ weight_kg: 100 }))
    const exact = await svc.updateAssemblyProgress('0X220', 80, { 'stage:3': 100 }, 1, 'BCD') as any
    expect(exact.phase_pct[2]).toBe(100)
    expect(exact.kg_over).toEqual({})
    const { svc: svc2, prisma } = svcOf(assembly({ weight_kg: 100 }))
    await svc2.updateAssemblyProgress('0X220', 80, { 'stage:3': 101 }, 1, 'BCD')
    expect(upsertOf(prisma, 3).update.kg).toBe(100)
  })

  it('kg of 1,000,000,000 or more → 400 with a clear message, with or without a weight (DECIMAL(12,3) limit)', async () => {
    for (const weight_kg of [null, 100]) {
      const { svc, prisma } = svcOf(assembly({ weight_kg }))
      await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:3': 1_000_000_000 }, 1, 'BCD')).rejects.toThrow(/less than 1,000,000,000/)
      expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
    }
    const { svc } = svcOf(assembly({ weight_kg: null }))
    await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:3': 999_999_999.5 }, 1, 'BCD')).resolves.toBeDefined()
  })

  it('response reports kg_over for a kg value above the weight stored earlier', async () => {
    const prisma = makePrisma({
      bom_assembly: { findFirst: jest.fn().mockResolvedValue(assembly({ weight_kg: 100 })) },
      bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue([{ ...sr(3, 'kg', 160), assembly_id: 80 }]) },
    })
    const out = await new ProjectProgressService(prisma).updateAssemblyProgress('0X220', 80, { 'stage:1': 10 }, 1, 'BCD') as any
    expect(out.kg_over).toEqual({ 3: 60 })
  })

  it('writes dates, clears on explicit null, rejects a bad date and a phase without dates', async () => {
    const { svc, prisma } = svcOf()
    await svc.updateAssemblyProgress('0X220', 80, { 'phase:1:plan': '2026-12-10', 'phase:1:actual': null }, 1, 'BCD')
    const call = prisma.bom_assembly_phase_date.upsert.mock.calls[0][0]
    expect(call.where.assembly_id_phase_id).toEqual({ assembly_id: 80, phase_id: 1 })
    expect(call.update.plan_date).toEqual(new Date('2026-12-10T00:00:00Z'))
    await expect(svc.updateAssemblyProgress('0X220', 80, { 'phase:1:plan': '2026-02-31' }, 1, 'BCD')).rejects.toThrow('not a valid date')
    await expect(svc.updateAssemblyProgress('0X220', 80, { 'phase:2:plan': '2026-12-10' }, 1, 'BCD')).rejects.toThrow('Unknown phase date')
  })

  it('rejects an unknown or hidden stage, a non-number and a status outside its list', async () => {
    const cfg = standardConfig()
    cfg[0].stages[1].active = false
    const prisma = makePrisma({ bom_assembly: { findFirst: jest.fn().mockResolvedValue(assembly()) }, project_progress_phase: { findMany: jest.fn().mockResolvedValue(phaseRows(cfg)) } })
    const svc = new ProjectProgressService(prisma)
    await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:2': 10 }, 1, 'BCD')).rejects.toThrow('Unknown stage')
    await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:99': 10 } as any, 1, 'BCD')).rejects.toThrow('Unknown stage')
    await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:1': 'abc' } as any, 1, 'BCD')).rejects.toThrow('enter a number')
  })

  it('a project with no phases yet takes no progress', async () => {
    const prisma = makePrisma({ bom_assembly: { findFirst: jest.fn().mockResolvedValue(assembly()) }, project_progress_phase: { findMany: jest.fn().mockResolvedValue([]) } })
    await expect(new ProjectProgressService(prisma).updateAssemblyProgress('0X220', 80, { 'stage:1': 10 }, 1, 'BCD')).rejects.toThrow(BadRequestException)
  })

  it('an old fixed key (page opened before the deploy) is refused with a reload message', async () => {
    const { svc, prisma } = svcOf()
    for (const key of ['cut', 'loaded_pcs', 'payment_status', 'plan_load_date']) {
      await expect(svc.updateAssemblyProgress('0X220', 80, { [key]: 1 } as any, 1, 'BCD')).rejects.toThrow('reload')
    }
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  it('logs one manual_edit batch with old → new per changed field only', async () => {
    const prisma = makePrisma({
      bom_assembly: { findFirst: jest.fn().mockResolvedValue(assembly()) },
      bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue([{ ...sr(1, 'pct', 30), assembly_id: 80 }]) },
    })
    await new ProjectProgressService(prisma).updateAssemblyProgress('0X220', 80, { 'stage:1': 30, 'stage:2': 20 }, 7, 'BCD')
    expect(prisma.progress_change_batch.create).toHaveBeenCalledWith({ data: expect.objectContaining({ source: 'manual_edit', create_uid: 7 }) })
    expect(prisma.progress_change_entry.createMany.mock.calls[0][0].data).toEqual([
      { batch_id: 1, assembly_id: 80, field: 'stage:2', old_value: '0', new_value: '20' },
    ])
  })

  describe('departments', () => {
    it('BDP edits Fabrication but not Erection; nothing is written on a denial', async () => {
      const { svc, prisma } = svcOf()
      await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:1': 10 }, 1, 'BDP')).resolves.toBeDefined()
      prisma.bom_assembly_stage_progress.upsert.mockClear()
      await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:5': 1 }, 1, 'BDP')).rejects.toThrow(ForbiddenException)
      expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
    })

    it('BCD edits every phase; admin edits anything; "Admin" and unknown departments edit nothing', async () => {
      const { svc } = svcOf()
      await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:3': 5, 'phase:4:plan': '2026-12-01' }, 1, 'BCD')).resolves.toBeDefined()
      await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:3': 5 }, 1, 'admin')).resolves.toBeDefined()
      await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:3': 6 }, 1, 'Admin')).rejects.toThrow(ForbiddenException)
      await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:3': 6 }, 1, 'BTE')).rejects.toThrow(ForbiddenException)
      await expect(svc.updateAssemblyProgress('0X220', 80, { 'stage:3': 6 }, 1, null)).rejects.toThrow(ForbiddenException)
    })

    it('a field resent with its current value is not an edit', async () => {
      const prisma = makePrisma({
        bom_assembly: { findFirst: jest.fn().mockResolvedValue(assembly()) },
        bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue([{ ...sr(5, 'pcs', 2), assembly_id: 80 }]) },
      })
      await expect(new ProjectProgressService(prisma).updateAssemblyProgress('0X220', 80, { 'stage:5': 2, 'stage:1': 10 }, 1, 'BDP')).resolves.toBeDefined()
    })

    it('bulk: one forbidden row rejects the whole batch', async () => {
      const prisma = makePrisma({ bom_assembly: { findMany: jest.fn().mockResolvedValue([{ id: 80, assembly_mark: 'M', qty: 4, weight_kg: 100 }]) } })
      await expect(new ProjectProgressService(prisma).bulkUpdateAssemblyProgress('0X220', { assembly_ids: [80], 'stage:5': 1 }, 1, 'BDP')).rejects.toThrow(ForbiddenException)
      expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
    })
  })
})

describe('bulkUpdateAssemblyProgress', () => {
  it('applies one payload to every owned row, clamping pcs and kg per row against its own qty / weight', async () => {
    const prisma = makePrisma({ bom_assembly: { findMany: jest.fn().mockResolvedValue([
      { id: 80, assembly_mark: 'A', qty: 2, weight_kg: 100 }, { id: 81, assembly_mark: 'B', qty: 10, weight_kg: 500 },
    ]) } })
    const r = await new ProjectProgressService(prisma).bulkUpdateAssemblyProgress('0X220', { assembly_ids: [80, 81], 'stage:4': 5, 'stage:3': 200 }, 1, 'BCD')
    expect(r).toEqual({ updated: 2 })
    const calls = prisma.bom_assembly_stage_progress.upsert.mock.calls.map((c: any) => [c[0].where.assembly_id_stage_id.assembly_id, c[0].where.assembly_id_stage_id.stage_id, c[0].update])
    const get = (a: number, s: number) => calls.find((c: any) => c[0] === a && c[1] === s)[2]
    expect(get(80, 4).pcs).toBe(2)
    expect(get(81, 4).pcs).toBe(5)
    expect(get(80, 3).kg).toBe(100)
    expect(get(81, 3).kg).toBe(200)
    expect(prisma.progress_change_batch.create).toHaveBeenCalledWith({ data: expect.objectContaining({ source: 'bulk_edit' }) })
  })

  it('no owned rows is a no-op', async () => {
    const prisma = makePrisma()
    expect(await new ProjectProgressService(prisma).bulkUpdateAssemblyProgress('0X220', { assembly_ids: [1], 'stage:1': 5 }, 1, 'BCD')).toEqual({ updated: 0 })
  })
})

describe('deletePlaceholderAssembly', () => {
  it('404s when the assembly does not exist', async () => {
    const prisma = makePrisma({ bom_assembly: { findFirst: jest.fn().mockResolvedValue(null), update: jest.fn() } })
    const svc = new ProjectProgressService(prisma)
    await expect(svc.deletePlaceholderAssembly('0X220', 999, 1)).rejects.toThrow(NotFoundException)
    expect(prisma.bom_assembly.update).not.toHaveBeenCalled()
  })

  it('404s (does not delete) when the assembly is a real BOM assembly, not a placeholder one', async () => {
    // The lookup itself is scoped to source: 'BIM_PLACEHOLDER' — a real
    // assembly never matches that where clause, so findFirst resolving
    // null covers this case identically to "doesn't exist" (no separate
    // branch needed, and the caller can't distinguish the two from the
    // 404 alone, which is the point — no probing which real ids exist).
    const prisma = makePrisma({ bom_assembly: { findFirst: jest.fn().mockResolvedValue(null), update: jest.fn() } })
    const svc = new ProjectProgressService(prisma)
    await expect(svc.deletePlaceholderAssembly('0X220', 1, 1)).rejects.toThrow(NotFoundException)
    expect(prisma.bom_assembly.update).not.toHaveBeenCalled()
  })

  it('flips a valid placeholder assembly to INACTIVE, stamped with the caller', async () => {
    const update = jest.fn().mockResolvedValue({ id: 1, status: 'INACTIVE' })
    const findFirst = jest.fn().mockResolvedValue({ id: 1 })
    const prisma = makePrisma({ bom_assembly: { findFirst, update } })
    const svc = new ProjectProgressService(prisma)

    const result = await svc.deletePlaceholderAssembly('0X220', 1, 7)

    expect(findFirst.mock.calls[0][0].where).toMatchObject({
      id: 1, status: 'ACTIVE',
      dispatch: { project: { project_code: '0X220' }, source: 'BIM_PLACEHOLDER' },
    })
    expect(update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { status: 'INACTIVE', deleted_by_user: true, write_uid: 7, write_date: expect.any(Date) },
    })
    expect(result).toEqual({ deleted: true })
  })
})

describe('listDeletedPlaceholderAssemblies', () => {
  it('only returns placeholder assemblies deleted by a user, not ones deactivated by reconciliation', async () => {
    // The mock's findMany doesn't itself apply the where filter (that's the
    // real DB's job) — this test asserts the WHERE CLAUSE SENT is correctly
    // scoped, since that's the only thing separating "user-deleted, show in
    // this list" from "reconciled, must never show here" (both share
    // status='INACTIVE'; only deleted_by_user distinguishes them).
    const findMany = jest.fn().mockResolvedValue([
      { id: 5, assembly_mark: 'WH-CO-009', write_date: D },
    ])
    const prisma = makePrisma({ bom_assembly: { findMany } })
    const svc = new ProjectProgressService(prisma)

    const result = await svc.listDeletedPlaceholderAssemblies('0X220')

    expect(findMany.mock.calls[0][0].where).toMatchObject({
      status: 'INACTIVE', deleted_by_user: true,
      dispatch: { project: { project_code: '0X220' }, source: 'BIM_PLACEHOLDER' },
    })
    expect(result).toEqual([{ assembly_id: 5, mark: 'WH-CO-009', deleted_at: D }])
  })
})

describe('restorePlaceholderAssembly', () => {
  it('404s when the assembly does not exist, is not a placeholder, or was not user-deleted (e.g. reconciled)', async () => {
    // One where clause covers all three cases identically — a reconciled
    // (deleted_by_user=false) assembly must 404 here exactly like a
    // nonexistent one, since restoring it would create a mark that
    // collides with the real BOM data it was already reconciled into.
    const prisma = makePrisma({ bom_assembly: { findFirst: jest.fn().mockResolvedValue(null), update: jest.fn() } })
    const svc = new ProjectProgressService(prisma)
    await expect(svc.restorePlaceholderAssembly('0X220', 5, 1)).rejects.toThrow(NotFoundException)
    expect(prisma.bom_assembly.update).not.toHaveBeenCalled()
  })

  it('flips a user-deleted placeholder assembly back to ACTIVE, clearing the flag', async () => {
    const update = jest.fn().mockResolvedValue({ id: 5, status: 'ACTIVE' })
    const findFirst = jest.fn().mockResolvedValue({ id: 5 })
    const prisma = makePrisma({ bom_assembly: { findFirst, update } })
    const svc = new ProjectProgressService(prisma)

    const result = await svc.restorePlaceholderAssembly('0X220', 5, 7)

    expect(findFirst.mock.calls[0][0].where).toMatchObject({
      id: 5, status: 'INACTIVE', deleted_by_user: true,
      dispatch: { project: { project_code: '0X220' }, source: 'BIM_PLACEHOLDER' },
    })
    expect(update).toHaveBeenCalledWith({
      where: { id: 5 },
      data: { status: 'ACTIVE', deleted_by_user: false, write_uid: 7, write_date: expect.any(Date) },
    })
    expect(result).toEqual({ restored: true })
  })
})


describe('getZoneBimMatch', () => {
  it('matches exact marks and contract-prefix-stripped marks; junk never matches; surfaces model version', async () => {
    const prisma = makePrisma({
      bim_model: { findFirst: jest.fn().mockResolvedValue({ id: 7, major_version: 2, minor_version: 1 }) },
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, assembly_mark: 'TC-FB1', dispatch: { id: 100, revision: 3, zone_id: 10, sub_zone_id: null } }, // exact
          { id: 2, assembly_mark: 'TC-RF2', dispatch: { id: 100, revision: 3, zone_id: 10, sub_zone_id: null } }, // via stripped prefix
          { id: 3, assembly_mark: 'TC-CO9', dispatch: { id: 100, revision: 3, zone_id: 10, sub_zone_id: null } }, // no BIM counterpart
        ]),
        findFirst: jest.fn(),
      },
      bom_dispatch: { findMany: jest.fn().mockResolvedValue([{ id: 100, revision: 3, zone_id: 10, sub_zone_id: null }]) },
      bim_element: {
        findMany: jest.fn().mockResolvedValue([
          { mark: 'TC-FB1', global_id: 'g1' },
          { mark: 'TC-FB1', global_id: 'g2' }, // repeated instance, same mark
          { mark: '00X220-2TC-RF2', global_id: 'g3' }, // raw Tekla prefix
          { mark: '0(?)', global_id: 'g4' }, // junk — must not match anything
        ]),
      },
    })
    const svc = new ProjectProgressService(prisma)
    const result = await svc.getZoneBimMatch('0X220', 10)

    expect(result.model_id).toBe(7)
    expect(result.model_version).toBe('2.1')
    expect(result.bom_version).toBe('1')
    expect(result.matches).toEqual([
      { assembly_id: 1, mark: 'TC-FB1', global_ids: ['g1', 'g2'] },
      { assembly_id: 2, mark: 'TC-RF2', global_ids: ['g3'] },
    ])
  })

  it('numbers uploads by order — two uploads read as 2', async () => {
    // Zone re-uploaded twice under the same revision (1) via "Continue
    // revision" — id 50 (first upload) then id 51 (second, now active).
    const prisma = makePrisma({
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, assembly_mark: 'TC-FB1', dispatch: { id: 51, revision: 1, zone_id: 10, sub_zone_id: null } },
        ]),
        findFirst: jest.fn(),
      },
      bom_dispatch: {
        findMany: jest.fn().mockResolvedValue([
          { id: 50, revision: 1, zone_id: 10, sub_zone_id: null }, // superseded — INACTIVE assemblies only
          { id: 51, revision: 1, zone_id: 10, sub_zone_id: null }, // current — the one with ACTIVE assemblies
        ]),
      },
    })
    const svc = new ProjectProgressService(prisma)
    const result = await svc.getZoneBimMatch('0X220', 10)
    expect(result.bom_version).toBe('2')
  })

  it('a later upload reads as 2 whatever its revision number', async () => {
    const prisma = makePrisma({
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, assembly_mark: 'TC-FB1', dispatch: { id: 60, revision: 2, zone_id: 10, sub_zone_id: null } },
        ]),
        findFirst: jest.fn(),
      },
      bom_dispatch: {
        findMany: jest.fn().mockResolvedValue([
          { id: 50, revision: 1, zone_id: 10, sub_zone_id: null },
          { id: 60, revision: 2, zone_id: 10, sub_zone_id: null },
        ]),
      },
    })
    const svc = new ProjectProgressService(prisma)
    const result = await svc.getZoneBimMatch('0X220', 10)
    expect(result.bom_version).toBe('2')
  })

  it('reports the highest upload number when ACTIVE marks span two uploads', async () => {
    // Marks NOT in the second file stay ACTIVE on dispatch 1, so the zone's
    // live assemblies span both dispatches at once. Reporting every version
    // technically in play would read as noise — just the highest matters.
    const prisma = makePrisma({
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, assembly_mark: 'TC-CO1', dispatch: { id: 1, revision: 1, zone_id: 10, sub_zone_id: null } },
          { id: 2, assembly_mark: 'TC-BR1', dispatch: { id: 2, revision: 1, zone_id: 10, sub_zone_id: null } },
        ]),
        findFirst: jest.fn(),
      },
      bom_dispatch: {
        findMany: jest.fn().mockResolvedValue([
          { id: 1, revision: 1, zone_id: 10, sub_zone_id: null },
          { id: 2, revision: 1, zone_id: 10, sub_zone_id: null },
        ]),
      },
    })
    const svc = new ProjectProgressService(prisma)
    const result = await svc.getZoneBimMatch('0X220', 10)
    expect(result.bom_version).toBe('2')
  })

  it('returns empty match set (model + versions null/empty) when the project has no complete BIM model', async () => {
    const prisma = makePrisma()
    const svc = new ProjectProgressService(prisma)
    const result = await svc.getZoneBimMatch('0X220', 10)
    expect(result).toEqual({ model_id: null, model_version: null, bom_version: null, matches: [] })
  })
})

describe('getProjectBimMatch', () => {
  it('matches across all zones — no zone_id filter on the assembly query; surfaces model version', async () => {
    const prisma = makePrisma({
      bim_model: { findFirst: jest.fn().mockResolvedValue({ id: 7, major_version: 1, minor_version: 0 }) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([{ id: 1, assembly_mark: 'TC-FB1' }]), findFirst: jest.fn() },
      bim_element: { findMany: jest.fn().mockResolvedValue([{ mark: 'TC-FB1', global_id: 'g1' }]) },
    })
    const svc = new ProjectProgressService(prisma)
    const result = await svc.getProjectBimMatch('0X220')

    expect(result.model_id).toBe(7)
    expect(result.matches).toEqual([{ assembly_id: 1, mark: 'TC-FB1', global_ids: ['g1'] }])
    const where = (prisma.bom_assembly.findMany as jest.Mock).mock.calls[0][0].where
    expect(where.dispatch.zone_id).toBeUndefined()
  })

  it('returns nulls when no complete model exists', async () => {
    const prisma = makePrisma()
    const svc = new ProjectProgressService(prisma)
    expect(await svc.getProjectBimMatch('0X220')).toEqual({ model_id: null, model_version: null, matches: [] })
  })
})


// 2026-09-29 — department is read live from res_users (security F-001),
// not the JWT role, so a department change applies immediately.
describe('departmentOf', () => {
  it('returns the live role of an active user', async () => {
    const prisma = makePrisma({ res_users: { findUnique: jest.fn().mockResolvedValue({ role: 'BSC', active: true }) } })
    expect(await new ProjectProgressService(prisma).departmentOf(5)).toBe('BSC')
  })
  it('returns null for an inactive or missing user (owns no section)', async () => {
    const inactive = makePrisma({ res_users: { findUnique: jest.fn().mockResolvedValue({ role: 'admin', active: false }) } })
    expect(await new ProjectProgressService(inactive).departmentOf(5)).toBeNull()
    const missing = makePrisma({ res_users: { findUnique: jest.fn().mockResolvedValue(null) } })
    expect(await new ProjectProgressService(missing).departmentOf(5)).toBeNull()
  })
})
