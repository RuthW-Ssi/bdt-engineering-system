// Shared fixtures for the progress specs (tests only — nothing in the app imports this).
import type { ConfigStage, InputType, PhaseDef } from './progress-store'

export function stage(id: number, over: Partial<ConfigStage> = {}): ConfigStage {
  return { id, name: `S${id}`, input_type: 'pct' as InputType, weight: 100, seq: id, active: true, status_values: [], status_done: null, legacy_key: null, ...over }
}

export function phase(id: number, stages: ConfigStage[], over: Partial<PhaseDef> = {}): PhaseDef {
  return { id, name: `P${id}`, seq: id, active: true, has_dates: false, departments: [], legacy_key: null, color: '#8E8E8E', stages, ...over }
}

// The migrated Standard layout: Fabrication (2 pct stages), Material Payment (kg), Transportation (pcs), Erection (pcs).
export function standardConfig(): PhaseDef[] {
  return [
    phase(1, [stage(1, { name: 'Cut', weight: 60 }), stage(2, { name: 'Weld', weight: 40 })], { name: 'Fabrication', has_dates: true, departments: ['BDP'], legacy_key: 'fabrication', seq: 1 }),
    phase(2, [stage(3, { name: 'Paid (kg)', input_type: 'kg', legacy_key: 'payment_status' })], { name: 'Material Payment', departments: [], legacy_key: 'payment', seq: 2 }),
    phase(3, [stage(4, { name: 'Loaded', input_type: 'pcs', legacy_key: 'loaded_pcs' })], { name: 'Transportation', has_dates: true, departments: ['BSC'], legacy_key: 'transport', seq: 3 }),
    phase(4, [stage(5, { name: 'Erected', input_type: 'pcs', legacy_key: 'erected_pcs' })], { name: 'Erection', has_dates: true, departments: ['BTC'], legacy_key: 'erection', seq: 4 }),
  ]
}

// What loadProjectConfig's findMany returns for the same config (prisma row shape).
export function phaseRows(config: PhaseDef[]) {
  return config.map(p => ({ ...p, project_id: 1, stages: p.stages.map(s => ({ ...s })) }))
}
