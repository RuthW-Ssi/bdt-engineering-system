// A mark's progress as one flat field map (wiki project-progress-stages-plan):
//   `stage:<id>`            → the stage's value (number for pct/pcs/kg, text for status)
//   `phase:<id>:plan|actual` → the phase's plan / actual date (Date | null)
// Values live in bom_assembly_stage_progress (pct / pcs / kg / status_value by
// the stage's input type) and bom_assembly_phase_date. Every write path
// (manual, bulk, import, rollback, rename, carry-forward) diffs and logs this
// map, so a stage value or a date is just another field to them. Nothing reads
// or writes bom_assembly_progress any more (2026-12-14, slice B).
import { BadRequestException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { clampPct, effectiveQty, PAYMENT_STATUSES } from './progress-shared'

export const STAGE_KEY_PREFIX = 'stage:'
export const stageKey = (id: number) => `${STAGE_KEY_PREFIX}${id}`
// Canonical form only ('stage:12') — a look-alike ('stage:012', 'stage: 12')
// must not alias a real stage under a different key string.
const STAGE_KEY_RE = /^stage:([1-9]\d{0,9})$/
export function stageIdOf(field: string): number | null {
  const m = STAGE_KEY_RE.exec(field)
  return m ? Number(m[1]) : null
}
export const isStageField = (field: string) => stageIdOf(field) != null

export type PhaseDateWhich = 'plan' | 'actual'
export const phaseKey = (id: number, which: PhaseDateWhich) => `phase:${id}:${which}`
const PHASE_KEY_RE = /^phase:([1-9]\d{0,9}):(plan|actual)$/
export function phaseFieldOf(field: string): { phaseId: number; which: PhaseDateWhich } | null {
  const m = PHASE_KEY_RE.exec(field)
  return m ? { phaseId: Number(m[1]), which: m[2] as PhaseDateWhich } : null
}
export const isPhaseField = (field: string) => phaseFieldOf(field) != null
export const isConfigField = (field: string) => isStageField(field) || isPhaseField(field)

export type ProgressView = Record<string, unknown>

export interface StageDef { id: number; name: string; weight: number; seq: number; active: boolean; legacy_key: string | null }

export const NO_STAGES_MESSAGE = 'Progress stages not set up yet — ask admin or BCD to pick a preset under Progress stages.'

// The fabrication stages only (the phase with legacy_key 'fabrication'): the
// Excel file, its import and the Fab % columns still read this fixed list.
export async function loadProjectStages(db: Pick<Prisma.TransactionClient, 'project_fab_stage'>, projectId: number): Promise<StageDef[]> {
  return db.project_fab_stage.findMany({
    where: { project_id: projectId, phase: { legacy_key: 'fabrication' } },
    orderBy: [{ seq: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, weight: true, seq: true, active: true, legacy_key: true },
  })
}

// ── Progress stages config (2026-12-14, wiki project-progress-stages-plan) ──
export const INPUT_TYPES = ['pct', 'pcs', 'kg', 'status'] as const
export type InputType = (typeof INPUT_TYPES)[number]
export interface ConfigStage {
  id: number; name: string; input_type: InputType; weight: number; seq: number; active: boolean
  status_values: string[]; status_done: string | null; legacy_key: string | null
}
export interface PhaseDef {
  id: number; name: string; seq: number; active: boolean; has_dates: boolean
  departments: string[]; legacy_key: string | null; color: string; stages: ConfigStage[]
}

// Every phase of a project (removed ones included) with all its stages, in order.
export async function loadProjectConfig(db: Pick<Prisma.TransactionClient, 'project_progress_phase'>, projectId: number): Promise<PhaseDef[]> {
  const rows = await db.project_progress_phase.findMany({
    where: { project_id: projectId },
    orderBy: [{ seq: 'asc' }, { id: 'asc' }],
    include: { stages: { orderBy: [{ seq: 'asc' }, { id: 'asc' }] } },
  })
  return rows.map(r => ({
    id: r.id, name: r.name, seq: r.seq, active: r.active, has_dates: r.has_dates,
    departments: r.departments, legacy_key: r.legacy_key, color: r.color,
    stages: r.stages.map(s => ({
      id: s.id, name: s.name, input_type: s.input_type as InputType, weight: s.weight, seq: s.seq, active: s.active,
      status_values: s.status_values, status_done: s.status_done, legacy_key: s.legacy_key,
    })),
  }))
}

// Stage id → its type (and phase), for the diff / write / rollback paths.
export interface StageType { input_type: InputType; status_values: string[]; status_done: string | null; phase_id: number }
export type StageTypes = Map<number, StageType>
export function stageTypesOf(config: PhaseDef[]): StageTypes {
  return new Map(config.flatMap(p => p.stages.map(s => [s.id, { input_type: s.input_type, status_values: s.status_values, status_done: s.status_done, phase_id: p.id }] as const)))
}
export async function loadStageTypes(db: Pick<Prisma.TransactionClient, 'project_progress_phase'>, projectId: number): Promise<StageTypes> {
  return stageTypesOf(await loadProjectConfig(db, projectId))
}

export const activePhases = (config: PhaseDef[]) => config.filter(p => p.active && p.stages.some(s => s.active))
// A phase with no active stages has no % ("—").
export const activeStages = (p: PhaseDef) => p.stages.filter(s => s.active)
// The phase a legacy key lives on (fabrication | transport | payment | erection).
export const phaseByKey = (config: PhaseDef[], key: string) => config.find(p => p.legacy_key === key)
export const stageByLegacyKey = (config: PhaseDef[], key: string): ConfigStage | undefined =>
  config.flatMap(p => p.stages).find(s => s.legacy_key === key)

// ── Reading a mark's view ──
export const STAGE_ROWS_SELECT = {
  select: { stage_id: true, pct: true, pcs: true, kg: true, status_value: true, stage: { select: { input_type: true } } },
} as const
export const PHASE_DATES_SELECT = { select: { phase_id: true, plan_date: true, actual_date: true } } as const

export interface StageRowIn { stage_id: number; pct: number; pcs: number | null; kg: unknown; status_value: string | null; stage: { input_type: string } }
export interface PhaseDateRowIn { phase_id: number; plan_date: Date | null; actual_date: Date | null }

export function buildView(stageRows: StageRowIn[], dateRows: PhaseDateRowIn[]): ProgressView | null {
  if (!stageRows.length && !dateRows.length) return null
  const view: ProgressView = {}
  for (const r of stageRows) {
    const v = r.stage.input_type === 'pcs' ? r.pcs
      : r.stage.input_type === 'kg' ? (r.kg == null ? null : Number(r.kg))
      : r.stage.input_type === 'status' ? r.status_value
      : r.pct
    if (v != null) view[stageKey(r.stage_id)] = v
  }
  for (const d of dateRows) {
    view[phaseKey(d.phase_id, 'plan')] = d.plan_date
    view[phaseKey(d.phase_id, 'actual')] = d.actual_date
  }
  return view
}

type ReadDb = Pick<Prisma.TransactionClient, 'bom_assembly_stage_progress' | 'bom_assembly_phase_date'>

export async function readViews(db: ReadDb, assemblyIds: number[]): Promise<Map<number, ProgressView | null>> {
  const ids = [...new Set(assemblyIds)]
  const [stageRows, dateRows] = ids.length
    ? await Promise.all([
        db.bom_assembly_stage_progress.findMany({ where: { assembly_id: { in: ids } }, select: { assembly_id: true, ...STAGE_ROWS_SELECT.select } }),
        db.bom_assembly_phase_date.findMany({ where: { assembly_id: { in: ids } }, select: { assembly_id: true, ...PHASE_DATES_SELECT.select } }),
      ])
    : [[], []]
  const out = new Map<number, ProgressView | null>()
  for (const id of ids) {
    out.set(id, buildView(
      (stageRows as (StageRowIn & { assembly_id: number })[]).filter(r => r.assembly_id === id),
      (dateRows as (PhaseDateRowIn & { assembly_id: number })[]).filter(r => r.assembly_id === id),
    ))
  }
  return out
}

// ── Writing ──
const round3 = (n: number) => Math.round(n * 1000) / 1000
export const clampKg = (v: number, weightKg: number) => round3(Math.min(Math.max(0, Number(v) || 0), weightKg))

// The kg column is DECIMAL(12,3): 999,999,999.999 is the largest it holds.
export const MAX_KG = 999_999_999.999
export const KG_TOO_BIG_MESSAGE = 'kg must be less than 1,000,000,000'

// One stage value → the column that holds it for its input type.
function stageColumns(type: InputType, value: unknown): Prisma.bom_assembly_stage_progressUncheckedUpdateInput {
  switch (type) {
    case 'pcs': return { pcs: Math.max(0, Math.round(Number(value) || 0)) }
    case 'kg': {
      const kg = round3(Math.max(0, Number(value) || 0))
      if (kg > MAX_KG) throw new BadRequestException(KG_TOO_BIG_MESSAGE)
      return { kg }
    }
    case 'status': return { status_value: value == null ? null : String(value) }
    default: return { pct: clampPct(Number(value) || 0) }
  }
}

type WriteDb = Pick<Prisma.TransactionClient, 'bom_assembly_stage_progress' | 'bom_assembly_phase_date' | 'project_fab_stage'>

// Writes a field map: stage keys → one stage row each (column by input type),
// phase keys → one phase-date row per phase. `undefined` = leave as is. `types`
// saves the stage lookup when the caller already has the project's config.
export async function writeView(tx: WriteDb, assemblyId: number, fields: Record<string, unknown>, userId: number, types?: StageTypes): Promise<void> {
  const now = new Date()
  const stageEntries = Object.entries(fields).filter(([k, v]) => v !== undefined && isStageField(k))
  let typeOf = types
  if (stageEntries.length && !typeOf) {
    const rows = await tx.project_fab_stage.findMany({ where: { id: { in: stageEntries.map(([k]) => stageIdOf(k)!) } }, select: { id: true, input_type: true, status_values: true, status_done: true, phase_id: true } })
    typeOf = new Map(rows.map(r => [r.id, { input_type: r.input_type as InputType, status_values: r.status_values, status_done: r.status_done, phase_id: r.phase_id }]))
  }
  for (const [key, value] of stageEntries) {
    const stageId = stageIdOf(key)!
    const t = typeOf?.get(stageId)
    if (!t) continue
    const data = stageColumns(t.input_type, value)
    await tx.bom_assembly_stage_progress.upsert({
      where: { assembly_id_stage_id: { assembly_id: assemblyId, stage_id: stageId } },
      create: { assembly_id: assemblyId, stage_id: stageId, ...data, write_uid: userId } as Prisma.bom_assembly_stage_progressUncheckedCreateInput,
      update: { ...data, write_uid: userId, write_date: now },
    })
  }
  const dates = new Map<number, { plan_date?: Date | null; actual_date?: Date | null }>()
  for (const [key, value] of Object.entries(fields)) {
    const f = phaseFieldOf(key)
    if (!f || value === undefined) continue
    const d = value == null ? null : value instanceof Date ? value : new Date(String(value))
    const cur = dates.get(f.phaseId) ?? {}
    if (f.which === 'plan') cur.plan_date = d; else cur.actual_date = d
    dates.set(f.phaseId, cur)
  }
  for (const [phaseId, d] of dates) {
    await tx.bom_assembly_phase_date.upsert({
      where: { assembly_id_phase_id: { assembly_id: assemblyId, phase_id: phaseId } },
      create: { assembly_id: assemblyId, phase_id: phaseId, plan_date: d.plan_date ?? null, actual_date: d.actual_date ?? null, write_uid: userId },
      update: { ...d, write_uid: userId, write_date: now },
    })
  }
}

// ── Phase % ──
export interface MarkMeta { qty: unknown; weightKg: unknown }
const weightOf = (m: MarkMeta) => (m.weightKg != null && Number(m.weightKg) > 0 ? Number(m.weightKg) : 0)

// 0..1 for one stage on one mark: pct → v/100; pcs → min(v,q)/q; kg → min(v,w)/w
// (0 with no weight); status → 1 only on the "done" value.
export function stageFraction(s: { id: number; input_type: InputType; status_done: string | null }, view: ProgressView | null, meta: MarkMeta): number {
  const v = view?.[stageKey(s.id)]
  if (s.input_type === 'pct') return clampPct(Number(v ?? 0)) / 100
  if (s.input_type === 'pcs') {
    const q = effectiveQty(meta.qty)
    return Math.min(Math.max(0, Number(v ?? 0)), q) / q
  }
  if (s.input_type === 'kg') {
    const w = weightOf(meta)
    return w > 0 ? Math.min(Math.max(0, Number(v ?? 0)), w) / w : 0
  }
  return s.status_done != null && v === s.status_done ? 1 : 0
}

// Σ over the phase's ACTIVE stages of weight × fraction, 2dp (0..100).
export function computePhasePct(stages: Pick<ConfigStage, 'id' | 'input_type' | 'status_done' | 'weight' | 'active'>[], view: ProgressView | null, meta: MarkMeta): number {
  let sum = 0
  for (const s of stages) if (s.active) sum += stageFraction(s, view, meta) * s.weight
  return Math.round(sum * 100) / 100
}

// The same share as computePhasePct but 0..1 and unrounded (rollups by pieces use it).
export function phaseFraction(stages: Pick<ConfigStage, 'id' | 'input_type' | 'status_done' | 'weight' | 'active'>[], view: ProgressView | null, meta: MarkMeta): number {
  let sum = 0
  for (const s of stages) if (s.active) sum += stageFraction(s, view, meta) * s.weight
  return sum / 100
}

// Zone / project rollup basis for a phase: pieces when every active stage is pcs, otherwise weight.
export const phaseBasisIsPcs = (phase: PhaseDef) => {
  const a = activeStages(phase)
  return a.length > 0 && a.every(s => s.input_type === 'pcs')
}

// Old field names (Excel columns, old History entries, old rename snapshots)
// → this project's keys. `paid_kg` is the Excel column; `payment_status` the
// old value text (Paid → the mark's weight, anything else 0). Names with no
// stage / phase in this project are dropped.
const LEGACY_DATE_FIELDS: Record<string, { phase: string; which: PhaseDateWhich }> = {
  fab_plan_finish_date: { phase: 'fabrication', which: 'plan' }, fab_actual_finish_date: { phase: 'fabrication', which: 'actual' },
  plan_load_date: { phase: 'transport', which: 'plan' }, actual_load_date: { phase: 'transport', which: 'actual' },
  erection_plan_finish_date: { phase: 'erection', which: 'plan' }, erection_actual_finish_date: { phase: 'erection', which: 'actual' },
}
export const LEGACY_DATE_NAMES = Object.keys(LEGACY_DATE_FIELDS)
export const LEGACY_FIXED_KEYS = [...LEGACY_DATE_NAMES, 'loaded_pcs', 'erected_pcs', 'payment_status'] as const

export function legacyToConfigField(field: string, value: unknown, config: PhaseDef[], weightKg: unknown): [string, unknown] | null {
  const d = LEGACY_DATE_FIELDS[field]
  if (d) {
    const p = phaseByKey(config, d.phase)
    return p ? [phaseKey(p.id, d.which), value] : null
  }
  const pick = (key: string, v: unknown): [string, unknown] | null => {
    const s = stageByLegacyKey(config, key)
    return s ? [stageKey(s.id), v] : null
  }
  if (field === 'loaded_pcs') return pick('loaded_pcs', value)
  if (field === 'erected_pcs') return pick('erected_pcs', value)
  if (field === 'paid_kg') return pick('payment_status', value)
  if (field === 'payment_status') {
    if (value != null && !(PAYMENT_STATUSES as readonly string[]).includes(String(value))) return null
    return pick('payment_status', value === 'Paid' ? Number(weightKg ?? 0) : 0)
  }
  return null
}

// Old column names (pre-migration rename snapshots, the fixed-column Excel)
// → the migrated stage that came from that column. Unknown ones are dropped.
const LEGACY_KEYS = new Set(['cut', 'buildup', 'weld1', 'fitup_drill', 'weld2', 'qc_inspection', 'primer', 'fireproof', 'top_coat', 'qc_final'])
export function translateLegacyKeys(fields: Record<string, unknown>, stages: StageDef[], ctx?: { config: PhaseDef[]; weightKg: unknown }): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (LEGACY_KEYS.has(key)) {
      const s = stages.find(st => st.legacy_key === key)
      if (s) out[stageKey(s.id)] = value
    } else if ((LEGACY_FIXED_KEYS as readonly string[]).includes(key)) {
      const mapped = ctx ? legacyToConfigField(key, value, ctx.config, ctx.weightKg) : null
      if (mapped) out[mapped[0]] = mapped[1]
    } else out[key] = value
  }
  return out
}

// The Excel file (interim) fits only the migrated Standard layout: Fabrication +
// Transportation (Loaded pcs) + Material Payment (Paid kg) + Erection (Erected pcs).
export function isMigratedStandard(config: PhaseDef[]): boolean {
  const active = config.filter(p => p.active)
  const want: [string, string, InputType][] = [['transport', 'loaded_pcs', 'pcs'], ['payment', 'payment_status', 'kg'], ['erection', 'erected_pcs', 'pcs']]
  if (active.length !== 4 || !phaseByKey(active, 'fabrication')) return false
  if (!activeStages(phaseByKey(active, 'fabrication')!).every(s => s.input_type === 'pct')) return false
  return want.every(([key, stage, type]) => {
    const p = phaseByKey(active, key)
    const st = p ? activeStages(p) : []
    return !!p && st.length === 1 && st[0].legacy_key === stage && st[0].input_type === type && p.has_dates === (key !== 'payment')
  })
}
