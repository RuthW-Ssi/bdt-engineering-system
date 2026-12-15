import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { ProgressStagesService, canEditConfig, planApply, planSummary, presetToDesired, validateConfig, type NormPhase } from './progress-stages.service'
import { ProgressPresetsService } from './progress-presets.service'
import { phase, phaseRows, stage, standardConfig } from './progress-test-fixtures'

/* eslint-disable @typescript-eslint/no-explicit-any */
const np = (name: string, stages: NormPhase['stages'], over: Partial<NormPhase> = {}): NormPhase =>
  ({ name, has_dates: false, departments: [], legacy_key: null, color: '#8E8E8E', stages, ...over })
const ns = (name: string, input_type: any = 'pct', weight = 100, over: any = {}) => ({ name, input_type, weight, status_values: [], status_done: null, ...over })

describe('canEditConfig', () => {
  it('admin (exact) and BCD only', () => {
    expect(canEditConfig('admin')).toBe(true)
    expect(canEditConfig(' bcd ')).toBe(true)
    expect(canEditConfig('Admin')).toBe(false)
    expect(canEditConfig('BDP')).toBe(false)
    expect(canEditConfig(null)).toBe(false)
  })
})

describe('planApply — match a preset to a project', () => {
  const existing = standardConfig()

  it('matches a phase by name, then its stage by name + same input type', () => {
    const plan = planApply(existing, [np('Fabrication', [ns('Cut', 'pct', 60), ns('Weld', 'pct', 40)], { legacy_key: 'fabrication' })])
    expect(plan.phases[0].match?.id).toBe(1)
    expect(plan.phases[0].stages.map(s => s.match?.id)).toEqual([1, 2])
    expect(plan.removedPhases.map(p => p.name)).toEqual(['Material Payment', 'Transportation', 'Erection'])
  })

  it('matching is case- and space-insensitive', () => {
    const plan = planApply(existing, [np(' fabrication ', [ns(' CUT ', 'pct')])])
    expect(plan.phases[0].match?.id).toBe(1)
    expect(plan.phases[0].stages[0].match?.id).toBe(1)
  })

  it('same stage name with another input type is a new stage; the old one is hidden (its values stay)', () => {
    const plan = planApply(existing, [np('Fabrication', [ns('Cut', 'pcs', 100)])])
    expect(plan.phases[0].stages[0].match).toBeNull()
    expect(plan.phases[0].removedStages.map(s => s.id)).toEqual([1, 2])
  })

  it('"from" maps a rename onto the same phase / stage', () => {
    const plan = planApply(existing, [np('Fab shop', [ns('Cutting', 'pct', 100, { from: 'Cut' })], { from: 'Fabrication' })])
    expect(plan.phases[0].match?.id).toBe(1)
    expect(plan.phases[0].stages[0].match?.id).toBe(1)
  })

  it('legacy_key is the fallback so a renamed Fabrication keeps its data', () => {
    const plan = planApply(existing, [np('Production', [ns('X')], { legacy_key: 'fabrication' })])
    expect(plan.phases[0].match?.id).toBe(1)
  })

  it('a hidden phase is restored when a desired phase has its name', () => {
    const cfg = standardConfig()
    cfg[3].active = false
    const plan = planApply(cfg, [np('Erection', [ns('Erected', 'pcs')])])
    expect(plan.phases[0].match?.id).toBe(4)
    expect(plan.removedPhases.some(p => p.id === 4)).toBe(false)
  })

  it('a brand-new phase / stage has no match and shows up in the summary', () => {
    const plan = planApply(existing, [
      np('Fabrication', [ns('Cut', 'pct', 50), ns('Weld', 'pct', 40), ns('Paint', 'pct', 10)]),
      np('Painting', [ns('Coat')]),
    ])
    const sum = planSummary(plan)
    expect(sum.phases_added).toEqual(['Painting'])
    expect(sum.stages_added).toEqual(['Fabrication › Paint', 'Painting › Coat'])
    expect(sum.phases_removed).toEqual(['Material Payment', 'Transportation', 'Erection'])
  })

  it('two desired phases never take the same project phase', () => {
    const plan = planApply(existing, [np('Fabrication', [ns('Cut')]), np('Fabrication 2', [ns('Cut')], { from: 'Fabrication' })])
    expect(plan.phases[0].match?.id).toBe(1)
    expect(plan.phases[1].match).toBeNull()
  })
})

describe('validateConfig', () => {
  const ok = [{ name: 'A', stages: [{ name: 'S', weight: 100 }] }]

  it('accepts a valid config, trims names, defaults colour and type', () => {
    expect(validateConfig([{ name: ' A ', color: '#abcdef', departments: ['bdp', 'BCD'], stages: [{ name: ' S ', weight: 100 }] }])).toEqual([
      { name: 'A', has_dates: false, departments: ['BDP'], legacy_key: null, color: '#ABCDEF', stages: [{ name: 'S', input_type: 'pct', weight: 100, status_values: [], status_done: null }] },
    ])
  })

  it.each([
    ['no phases', []],
    ['duplicate phase', [...ok, ...ok]],
    ['weights not 100', [{ name: 'A', stages: [{ name: 'S', weight: 90 }] }]],
    ['fractional weight', [{ name: 'A', stages: [{ name: 'S', weight: 99.5 }, { name: 'T', weight: 0.5 }] }]],
    ['duplicate stage', [{ name: 'A', stages: [{ name: 'S', weight: 50 }, { name: 's', weight: 50 }] }]],
    ['bad colour', [{ name: 'A', color: 'red', stages: [{ name: 'S', weight: 100 }] }]],
    ['unknown type', [{ name: 'A', stages: [{ name: 'S', weight: 100, input_type: 'liters' }] }]],
    ['status without done', [{ name: 'A', stages: [{ name: 'S', weight: 100, input_type: 'status', status_values: ['a', 'b'] }] }]],
    ['status with one value', [{ name: 'A', stages: [{ name: 'S', weight: 100, input_type: 'status', status_values: ['a'], status_done: 'a' }] }]],
    ['phase with no stage', [{ name: 'A', stages: [] }]],
  ])('rejects %s', (_n, input) => {
    expect(() => validateConfig(input)).toThrow(BadRequestException)
  })
})

describe('validateConfig — size caps (20 phases, 20 stages per phase, 20 departments per phase)', () => {
  const phaseOf = (i: number, over: any = {}) => ({ name: `P${i}`, stages: [{ name: 'S', weight: 100 }], ...over })
  it('20 of each is fine; 21 → 400 naming the limit', () => {
    expect(validateConfig(Array.from({ length: 20 }, (_, i) => phaseOf(i)))).toHaveLength(20)
    expect(() => validateConfig(Array.from({ length: 21 }, (_, i) => phaseOf(i)))).toThrow(/at most 20 phases/)
    const stages = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `S${i}`, weight: i === 0 ? 100 - (n - 1) : 1 }))
    expect(validateConfig([phaseOf(1, { stages: stages(20) })])[0].stages).toHaveLength(20)
    expect(() => validateConfig([phaseOf(1, { stages: stages(21) })])).toThrow(/at most 20 stages/)
    const depts = (n: number) => Array.from({ length: n }, (_, i) => `D${i}`)
    expect(validateConfig([phaseOf(1, { departments: depts(20) })])[0].departments).toHaveLength(20)
    expect(() => validateConfig([phaseOf(1, { departments: depts(21) })])).toThrow(/at most 20 departments/)
  })
})

describe('applyPreset', () => {
  function makePrisma() {
    const preset = {
      id: 3, name: 'Standard',
      phases: [{ id: 30, name: 'Fabrication', seq: 1, has_dates: true, departments: ['BDP'], legacy_key: 'fabrication', color: '#D48A0F' }],
      items: [
        { phase_id: 30, name: 'Cut', weight: 60, seq: 1, input_type: 'pct', status_values: [], status_done: null },
        { phase_id: 30, name: 'Weld', weight: 40, seq: 2, input_type: 'pct', status_values: [], status_done: null },
      ],
    }
    // The project already has Fabrication (Cut, Weld) and an Erection phase the preset does not have.
    const cfg = standardConfig()
    const prisma: any = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: 1, project_code: '0X220', fab_stage_preset_id: null, fab_preset_applied_at: null }), update: jest.fn() },
      fab_stage_preset: { findUnique: jest.fn().mockResolvedValue(preset) },
      project_progress_phase: { findMany: jest.fn().mockResolvedValue(phaseRows(cfg)), create: jest.fn().mockResolvedValue({ id: 99 }), update: jest.fn() },
      project_fab_stage: { create: jest.fn().mockResolvedValue({ id: 98 }), update: jest.fn(), updateMany: jest.fn() },
      project_fab_stage_change: { createMany: jest.fn() },
      $queryRaw: jest.fn(),
    }
    prisma.$transaction = jest.fn((fn: any) => fn(prisma))
    return { prisma, preset }
  }

  it('only admin / BCD may apply', async () => {
    const { prisma } = makePrisma()
    await expect(new ProgressStagesService(prisma).applyPreset('0X220', { preset_id: 3 }, 1, 'BDP')).rejects.toThrow(ForbiddenException)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('keeps matched phases / stages (no new rows), hides the ones the preset lacks (rows and values are kept), links the project', async () => {
    const { prisma } = makePrisma()
    const out = await new ProgressStagesService(prisma).applyPreset('0X220', { preset_id: 3 }, 1, 'BCD')
    expect(prisma.project_progress_phase.create).not.toHaveBeenCalled()
    expect(prisma.project_fab_stage.create).not.toHaveBeenCalled()
    // Payment / Transportation / Erection are hidden, never deleted
    const hidden = prisma.project_progress_phase.update.mock.calls.filter((c: any) => c[0].data.active === false).map((c: any) => c[0].where.id)
    expect(hidden.sort()).toEqual([2, 3, 4])
    expect(prisma.project_fab_stage.updateMany).toHaveBeenCalledTimes(3)
    expect(prisma.project.update).toHaveBeenCalledWith({ where: { id: 1 }, data: expect.objectContaining({ fab_stage_preset_id: 3 }) })
    const actions = prisma.project_fab_stage_change.createMany.mock.calls[0][0].data.map((c: any) => c.action)
    expect(actions[0]).toBe('apply_preset')
    expect(actions.filter((a: string) => a === 'phase_remove')).toHaveLength(3)
    expect(out.can_edit_config).toBe(true)
  })

  it('presetToDesired orders by seq and carries the phase fields', () => {
    const d = presetToDesired({
      phases: [{ id: 2, name: 'B', seq: 2, has_dates: false, departments: [], legacy_key: null, color: '#111111' }, { id: 1, name: 'A', seq: 1, has_dates: true, departments: ['BSC'], legacy_key: null, color: '#222222' }],
      items: [{ phase_id: 1, name: 'S', weight: 100, seq: 1, input_type: 'status', status_values: ['a', 'b'], status_done: 'b' }],
    })
    expect(d.map(p => p.name)).toEqual(['A', 'B'])
    expect(d[0]).toMatchObject({ has_dates: true, departments: ['BSC'], color: '#222222', stages: [{ input_type: 'status', status_done: 'b' }] })
  })
})

describe('dropsFor — marks at 100% that a plan would drop', () => {
  it('lists a mark whose phase is complete now and would fall below 100 after a weight change', async () => {
    const cfg = [phase(1, [stage(1, { weight: 100 })], { name: 'Fabrication' })]
    const prisma: any = {
      bom_assembly: { findMany: jest.fn().mockResolvedValue([
        { assembly_mark: 'M1', weight_kg: 10, qty: 1, stage_progress: [{ stage_id: 1, pct: 100, pcs: null, kg: null, status_value: null, stage: { input_type: 'pct' } }], dispatch: { zone: { label: 'Z1' } } },
      ]) },
      project_progress_phase: { findMany: jest.fn().mockResolvedValue(phaseRows(cfg)) },
    }
    const plan = planApply(cfg, [np('Fabrication', [ns('S1', 'pct', 50, { from: 'S1' }), ns('New', 'pct', 50)], {})])
    // 'S1' matched by name → 50% weight; the new stage has no value → 50
    const drops = await new ProgressStagesService(prisma).dropsFor(prisma, 1, plan)
    expect(drops).toEqual([{ phase: 'Fabrication', mark: 'M1', zone: 'Z1', from: 100, to: 50 }])
  })
})

describe('ProgressPresetsService — edit rights', () => {
  it('create / update / remove refuse anyone but admin / BCD', async () => {
    const svc = new ProgressPresetsService({} as any, {} as any)
    const dto = { name: 'X', phases: [{ name: 'A', stages: [{ name: 'S', weight: 100 }] }] }
    await expect(svc.create(dto, 1, 'BDP')).rejects.toThrow(ForbiddenException)
    await expect(svc.update(1, dto, 1, 'Admin')).rejects.toThrow(ForbiddenException)
    await expect(svc.remove(1, null)).rejects.toThrow(ForbiddenException)
  })
})
