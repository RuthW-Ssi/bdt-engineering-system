import { computeFabPct, stageKey, stageIdOf, isStageField, toView, writeView, readViews, translateLegacyKeys, isLegacyDefault, legacyViewOf, type StageDef } from './progress-store'

/* eslint-disable @typescript-eslint/no-explicit-any */

const stage = (id: number, weight: number, extra: Partial<StageDef> = {}): StageDef =>
  ({ id, name: `S${id}`, weight, seq: id, active: true, legacy_key: null, ...extra })

function makeTx() {
  return {
    bom_assembly_progress: { upsert: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
    bom_assembly_stage_progress: { upsert: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
  } as any
}

describe('stage keys', () => {
  it('round-trips a stage id through its field key', () => {
    expect(stageKey(42)).toBe('stage:42')
    expect(stageIdOf('stage:42')).toBe(42)
    expect(stageIdOf('cut')).toBeNull()
    expect(stageIdOf('stage:x')).toBeNull()
    // only the canonical form — a look-alike key must not alias a real stage
    expect(stageIdOf('stage:01')).toBeNull()
    expect(stageIdOf('stage: 1')).toBeNull()
    expect(stageIdOf('stage:1.0')).toBeNull()
    expect(stageIdOf('stage:0')).toBeNull()
    expect(isStageField('stage:7')).toBe(true)
    expect(isStageField('loaded_pcs')).toBe(false)
  })
})

describe('computeFabPct', () => {
  it('weights each active stage by its own weight', () => {
    expect(computeFabPct({ 'stage:1': 100, 'stage:2': 50 }, [stage(1, 60), stage(2, 40)])).toBe(80)
  })
  it('ignores a removed stage and a missing value counts as 0', () => {
    expect(computeFabPct({ 'stage:1': 100, 'stage:2': 100 }, [stage(1, 100), stage(2, 30, { active: false })])).toBe(100)
    expect(computeFabPct({}, [stage(1, 100)])).toBe(0)
  })
  it('is 0 when the project has no stages', () => {
    expect(computeFabPct({ 'stage:1': 100 }, [])).toBe(0)
    expect(computeFabPct(null, [stage(1, 100)])).toBe(0)
  })
})

describe('toView', () => {
  it('merges the fixed row with stage keys, null when both are empty', () => {
    expect(toView(null, [])).toBeNull()
    expect(toView(null, [{ stage_id: 3, pct: 40 }])).toEqual({ 'stage:3': 40 })
    expect(toView({ loaded_pcs: 2 } as any, [{ stage_id: 3, pct: 40 }])).toEqual({ loaded_pcs: 2, 'stage:3': 40 })
  })
})

describe('readViews', () => {
  it('builds one view per assembly from both tables', async () => {
    const tx = makeTx()
    tx.bom_assembly_progress.findMany.mockResolvedValue([{ assembly_id: 1, loaded_pcs: 1 }])
    tx.bom_assembly_stage_progress.findMany.mockResolvedValue([{ assembly_id: 1, stage_id: 5, pct: 30 }, { assembly_id: 2, stage_id: 5, pct: 10 }])
    const views = await readViews(tx, [1, 2, 3])
    expect(views.get(1)).toEqual({ assembly_id: 1, loaded_pcs: 1, 'stage:5': 30 })
    expect(views.get(2)).toEqual({ 'stage:5': 10 })
    expect(views.get(3)).toBeNull()
  })
})

describe('writeView', () => {
  it('a stage value alone writes only the stage row — no fixed row is created', async () => {
    const tx = makeTx()
    await writeView(tx, 9, { 'stage:1': 40 }, 7)
    expect(tx.bom_assembly_stage_progress.upsert).toHaveBeenCalledTimes(1)
    expect(tx.bom_assembly_stage_progress.upsert.mock.calls[0][0]).toMatchObject({
      where: { assembly_id_stage_id: { assembly_id: 9, stage_id: 1 } },
      create: { assembly_id: 9, stage_id: 1, pct: 40, write_uid: 7 },
      update: { pct: 40, write_uid: 7 },
    })
    expect(tx.bom_assembly_progress.upsert).not.toHaveBeenCalled()
  })
  it('fixed and stage fields together write both tables; undefined keys are skipped', async () => {
    const tx = makeTx()
    await writeView(tx, 9, { loaded_pcs: 2, 'stage:1': 40, erected_pcs: undefined, 'stage:2': undefined }, 7)
    expect(tx.bom_assembly_progress.upsert).toHaveBeenCalledTimes(1)
    expect(tx.bom_assembly_progress.upsert.mock.calls[0][0].update).toMatchObject({ loaded_pcs: 2, write_uid: 7 })
    expect(tx.bom_assembly_progress.upsert.mock.calls[0][0].update).not.toHaveProperty('erected_pcs')
    expect(tx.bom_assembly_stage_progress.upsert).toHaveBeenCalledTimes(1)
  })
})

describe('translateLegacyKeys', () => {
  it('maps an old column name to its migrated stage and drops unknown legacy names', () => {
    const stages = [stage(11, 10, { legacy_key: 'cut' }), stage(12, 90, { legacy_key: 'weld1' })]
    expect(translateLegacyKeys({ cut: 100, loaded_pcs: 1, fireproof: 50, 'stage:12': 30 }, stages))
      .toEqual({ 'stage:11': 100, loaded_pcs: 1, 'stage:12': 30 })
  })
})

describe('legacy Excel bridge (until the per-project Excel ships)', () => {
  const LEGACY = ['cut', 'buildup', 'weld1', 'fitup_drill', 'weld2', 'qc_inspection', 'primer', 'fireproof', 'top_coat', 'qc_final']
  const W = [10, 10, 15, 10, 15, 10, 10, 5, 10, 5]
  const DEFAULTS = LEGACY.map((k, i) => stage(i + 1, W[i], { legacy_key: k, seq: i + 1 }))

  it('isLegacyDefault: exactly the 10 migrated stages, active, in their original order', () => {
    expect(isLegacyDefault(DEFAULTS)).toBe(true)
    expect(isLegacyDefault([...DEFAULTS, stage(11, 0, { active: false, seq: 11 })])).toBe(true) // a removed extra is fine
    expect(isLegacyDefault(DEFAULTS.slice(0, 9))).toBe(false)
    expect(isLegacyDefault([...DEFAULTS.slice(0, 9), { ...DEFAULTS[9], active: false }])).toBe(false)
    expect(isLegacyDefault([...DEFAULTS, stage(11, 0, { seq: 11 })])).toBe(false)
    expect(isLegacyDefault([DEFAULTS[1], DEFAULTS[0], ...DEFAULTS.slice(2)].map((s, i) => ({ ...s, seq: i + 1 })))).toBe(false)
    expect(isLegacyDefault([])).toBe(false)
    // same 10 stages but a changed weight → the file's fixed Fab % formula would disagree with the app
    expect(isLegacyDefault(DEFAULTS.map(s => (s.id === 1 ? { ...s, weight: 20 } : s.id === 2 ? { ...s, weight: 0 } : s)))).toBe(false)
  })

  it('legacyViewOf names stage values by their old column (missing = 0), null stays null', () => {
    expect(legacyViewOf(null, DEFAULTS)).toBeNull()
    expect(legacyViewOf({ loaded_pcs: 1, 'stage:3': 40 }, DEFAULTS)).toMatchObject({ loaded_pcs: 1, cut: 0, weld1: 40, qc_final: 0 })
  })
})
