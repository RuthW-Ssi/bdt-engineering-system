import {
  stageKey, phaseKey, stageIdOf, phaseFieldOf, stageFraction, computePhasePct, phaseBasisIsPcs, clampKg, buildView, legacyToConfigField, writeView,
} from './progress-store'
import { BadRequestException } from '@nestjs/common'
import { phase, stage, standardConfig } from './progress-test-fixtures'

describe('field keys', () => {
  it('round-trips and rejects look-alikes', () => {
    expect(stageIdOf(stageKey(12))).toBe(12)
    expect(stageIdOf('stage:012')).toBeNull()
    expect(stageIdOf('stage: 12')).toBeNull()
    expect(phaseFieldOf(phaseKey(3, 'plan'))).toEqual({ phaseId: 3, which: 'plan' })
    expect(phaseFieldOf('phase:3:done')).toBeNull()
  })
})

describe('stageFraction — one stage on one mark', () => {
  const meta = { qty: 4, weightKg: 200 }
  it('pct: value / 100, clamped to 0..100', () => {
    const s = stage(1)
    expect(stageFraction(s, { 'stage:1': 40 }, meta)).toBeCloseTo(0.4)
    expect(stageFraction(s, { 'stage:1': 250 }, meta)).toBe(1)
    expect(stageFraction(s, { 'stage:1': -5 }, meta)).toBe(0)
    expect(stageFraction(s, null, meta)).toBe(0)
  })
  it('pcs: min(v, qty) / qty', () => {
    const s = stage(1, { input_type: 'pcs' })
    expect(stageFraction(s, { 'stage:1': 1 }, meta)).toBe(0.25)
    expect(stageFraction(s, { 'stage:1': 9 }, meta)).toBe(1)
    expect(stageFraction(s, { 'stage:1': 3 }, { qty: null, weightKg: 1 })).toBe(1) // null qty = 1 piece
  })
  it('kg: min(v, weight) / weight when the mark has a weight', () => {
    const s = stage(1, { input_type: 'kg' })
    expect(stageFraction(s, { 'stage:1': 50 }, meta)).toBe(0.25)
    expect(stageFraction(s, { 'stage:1': 500 }, meta)).toBe(1) // over the weight: kept, 100%
  })
  it('kg: no weight → 0, not counted', () => {
    const s = stage(1, { input_type: 'kg' })
    expect(stageFraction(s, { 'stage:1': 50 }, { qty: 1, weightKg: null })).toBe(0)
    expect(stageFraction(s, { 'stage:1': 50 }, { qty: 1, weightKg: 0 })).toBe(0)
  })
  it('status: 1 only on the done value', () => {
    const s = stage(1, { input_type: 'status', status_values: ['Open', 'Done'], status_done: 'Done' })
    expect(stageFraction(s, { 'stage:1': 'Done' }, meta)).toBe(1)
    expect(stageFraction(s, { 'stage:1': 'Open' }, meta)).toBe(0)
    expect(stageFraction(s, null, meta)).toBe(0)
  })
})

describe('computePhasePct — Σ weight × fraction over ACTIVE stages', () => {
  it('weights the stages and rounds to 2dp', () => {
    const p = phase(1, [stage(1, { weight: 60 }), stage(2, { weight: 40 })])
    expect(computePhasePct(p.stages, { 'stage:1': 50, 'stage:2': 25 }, { qty: 1, weightKg: 1 })).toBe(40)
    expect(computePhasePct(p.stages, { 'stage:1': 100, 'stage:2': 100 }, { qty: 1, weightKg: 1 })).toBe(100)
    expect(computePhasePct(p.stages, { 'stage:1': 33.4 }, { qty: 1, weightKg: 1 })).toBe(19.8) // pct rounds to a whole number first
  })
  it('mixes input types', () => {
    const p = phase(1, [stage(1, { weight: 50, input_type: 'pcs' }), stage(2, { weight: 50, input_type: 'kg' })])
    expect(computePhasePct(p.stages, { 'stage:1': 1, 'stage:2': 100 }, { qty: 2, weightKg: 100 })).toBe(75)
  })
  it('a hidden stage adds nothing', () => {
    const p = phase(1, [stage(1, { weight: 100 }), stage(2, { weight: 0, active: false })])
    expect(computePhasePct(p.stages, { 'stage:1': 100, 'stage:2': 100 }, { qty: 1, weightKg: 1 })).toBe(100)
  })
})

describe('phaseBasisIsPcs', () => {
  it('pcs when every active stage is pcs, weight otherwise', () => {
    const [fab, pay, load] = standardConfig()
    expect(phaseBasisIsPcs(load)).toBe(true)
    expect(phaseBasisIsPcs(fab)).toBe(false)
    expect(phaseBasisIsPcs(pay)).toBe(false)
    expect(phaseBasisIsPcs(phase(9, [stage(1, { input_type: 'pcs' }), stage(2, { input_type: 'kg' })]))).toBe(false)
    expect(phaseBasisIsPcs(phase(9, [stage(1, { input_type: 'pcs' }), stage(2, { input_type: 'kg', active: false })]))).toBe(true)
    expect(phaseBasisIsPcs(phase(9, []))).toBe(false)
  })
})

describe('clampKg / buildView / legacy mapping', () => {
  it('clampKg caps at the weight and rounds to 3dp', () => {
    expect(clampKg(120.12345, 200)).toBe(120.123)
    expect(clampKg(999, 200)).toBe(200)
    expect(clampKg(-4, 200)).toBe(0)
  })
  it('buildView reads the column of each input type and keeps phase dates', () => {
    const d = new Date('2026-12-01')
    const view = buildView(
      [
        { stage_id: 1, pct: 40, pcs: null, kg: null, status_value: null, stage: { input_type: 'pct' } },
        { stage_id: 2, pct: 0, pcs: 3, kg: null, status_value: null, stage: { input_type: 'pcs' } },
        { stage_id: 3, pct: 0, pcs: null, kg: '12.5', status_value: null, stage: { input_type: 'kg' } },
        { stage_id: 4, pct: 0, pcs: null, kg: null, status_value: 'Done', stage: { input_type: 'status' } },
      ],
      [{ phase_id: 1, plan_date: d, actual_date: null }],
    )
    expect(view).toEqual({ 'stage:1': 40, 'stage:2': 3, 'stage:3': 12.5, 'stage:4': 'Done', 'phase:1:plan': d, 'phase:1:actual': null })
    expect(buildView([], [])).toBeNull()
  })
  it('old payment_status: Paid → the weight in kg, anything else 0; unknown text dropped', () => {
    const config = standardConfig()
    expect(legacyToConfigField('payment_status', 'Paid', config, 200)).toEqual(['stage:3', 200])
    expect(legacyToConfigField('payment_status', 'Disbursed', config, 200)).toEqual(['stage:3', 0])
    expect(legacyToConfigField('payment_status', 'Nonsense', config, 200)).toBeNull()
    expect(legacyToConfigField('plan_load_date', '2026-01-01', config, 1)).toEqual(['phase:3:plan', '2026-01-01'])
  })
})

describe('kg cap (DECIMAL(12,3))', () => {
  const tx = () => ({ bom_assembly_stage_progress: { upsert: jest.fn() }, bom_assembly_phase_date: { upsert: jest.fn() }, project_fab_stage: { findMany: jest.fn() } }) as any
  const types = new Map([[3, { input_type: 'kg' }]]) as any
  it('writeView rejects kg of 1,000,000,000 with 400 and writes nothing', async () => {
    const t = tx()
    await expect(writeView(t, 80, { 'stage:3': 1_000_000_000 }, 7, types)).rejects.toBeInstanceOf(BadRequestException)
    expect(t.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })
  it('writeView accepts the largest value, 999,999,999.999', async () => {
    const t = tx()
    await writeView(t, 80, { 'stage:3': 999_999_999.999 }, 7, types)
    expect(t.bom_assembly_stage_progress.upsert).toHaveBeenCalled()
  })
})
