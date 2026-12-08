// A mark's progress as one flat field map (2026-12-08, wiki project-fab-stages-plan):
// the fixed bom_assembly_progress fields plus one `stage:<id>` key per
// fabrication stage value (bom_assembly_stage_progress). Every write path
// (manual, bulk, import, rollback, rename, carry-forward) diffs and logs this
// map, so a stage value is just another field to them.
import { Prisma } from '@prisma/client'
import { buildProgressCreateDefaults, clampPct } from './progress-shared'

type Db = Prisma.TransactionClient | Pick<Prisma.TransactionClient, 'bom_assembly_progress' | 'bom_assembly_stage_progress'>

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

// Every non-stage field a user can change.
export const FIXED_FIELDS = [
  'fab_plan_finish_date', 'fab_actual_finish_date',
  'plan_load_date', 'actual_load_date', 'loaded_pcs', 'erected_pcs',
  'erection_plan_finish_date', 'erection_actual_finish_date', 'payment_status',
] as const

export type ProgressView = Record<string, unknown>

export interface StageDef { id: number; name: string; weight: number; seq: number; active: boolean; legacy_key: string | null }

export const NO_STAGES_MESSAGE = 'ยังไม่ได้ตั้งค่าขั้นตอนการผลิตของโครงการ — ให้ admin / BCD ตั้งค่าที่ปุ่ม Fab stages ก่อน'

export async function loadProjectStages(db: Pick<Prisma.TransactionClient, 'project_fab_stage'>, projectId: number): Promise<StageDef[]> {
  return db.project_fab_stage.findMany({
    where: { project_id: projectId },
    orderBy: [{ seq: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, weight: true, seq: true, active: true, legacy_key: true },
  })
}

export function toView(row: Record<string, unknown> | null, stageRows: { stage_id: number; pct: number }[]): ProgressView | null {
  if (!row && !stageRows.length) return null
  const view: ProgressView = { ...(row ?? {}) }
  for (const s of stageRows) view[stageKey(s.stage_id)] = s.pct
  return view
}

export async function readViews(db: Db, assemblyIds: number[]): Promise<Map<number, ProgressView | null>> {
  const ids = [...new Set(assemblyIds)]
  const [rows, stageRows] = ids.length
    ? await Promise.all([
        db.bom_assembly_progress.findMany({ where: { assembly_id: { in: ids } } }),
        db.bom_assembly_stage_progress.findMany({ where: { assembly_id: { in: ids } }, select: { assembly_id: true, stage_id: true, pct: true } }),
      ])
    : [[], []]
  const out = new Map<number, ProgressView | null>()
  for (const id of ids) {
    const row = (rows as { assembly_id: number }[]).find(r => r.assembly_id === id) ?? null
    out.set(id, toView(row as Record<string, unknown> | null, (stageRows as { assembly_id: number; stage_id: number; pct: number }[]).filter(s => s.assembly_id === id)))
  }
  return out
}

// Writes a field map: fixed keys → bom_assembly_progress (only when one is
// present, so a stage-only edit never creates an empty fixed row), stage keys
// → one stage row each. `undefined` = leave as is.
export async function writeView(tx: Db, assemblyId: number, fields: Record<string, unknown>, userId: number): Promise<void> {
  const fixed: Record<string, unknown> = {}
  const now = new Date()
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue
    const stageId = stageIdOf(key)
    if (stageId != null) {
      const pct = clampPct(Number(value) || 0)
      await tx.bom_assembly_stage_progress.upsert({
        where: { assembly_id_stage_id: { assembly_id: assemblyId, stage_id: stageId } },
        create: { assembly_id: assemblyId, stage_id: stageId, pct, write_uid: userId },
        update: { pct, write_uid: userId, write_date: now },
      })
    } else if ((FIXED_FIELDS as readonly string[]).includes(key)) {
      fixed[key] = value
    }
  }
  if (!Object.keys(fixed).length) return
  await tx.bom_assembly_progress.upsert({
    where: { assembly_id: assemblyId },
    create: { assembly_id: assemblyId, ...buildProgressCreateDefaults(fixed, userId) },
    update: { ...fixed, write_uid: userId, write_date: now },
  })
}

// Σ(stage % × weight) / 100 over the project's ACTIVE stages, 2dp.
export function computeFabPct(view: ProgressView | null, stages: StageDef[]): number {
  if (!view) return 0
  let sum = 0
  for (const s of stages) if (s.active) sum += clampPct(Number(view[stageKey(s.id)] ?? 0)) * s.weight
  return Math.round(sum) / 100
}

// Old column names (pre-migration rename snapshots, the fixed-column Excel)
// → the migrated stage that came from that column. Unknown ones are dropped.
const LEGACY_KEYS = new Set(['cut', 'buildup', 'weld1', 'fitup_drill', 'weld2', 'qc_inspection', 'primer', 'fireproof', 'top_coat', 'qc_final'])
export function translateLegacyKeys(fields: Record<string, unknown>, stages: StageDef[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (!LEGACY_KEYS.has(key)) { out[key] = value; continue }
    const s = stages.find(st => st.legacy_key === key)
    if (s) out[stageKey(s.id)] = value
  }
  return out
}

// ── Fixed-column Excel bridge (until the per-project Excel ships) ──
// The 35-column file still names stages by their old columns, so it only
// works for a project on exactly the 10 migrated stages, in their order.
const LEGACY_ORDER = ['cut', 'buildup', 'weld1', 'fitup_drill', 'weld2', 'qc_inspection', 'primer', 'fireproof', 'top_coat', 'qc_final']
// The file's own Fab % columns use these weights — a changed weight would disagree with the app.
const LEGACY_WEIGHTS = [10, 10, 15, 10, 15, 10, 10, 5, 10, 5]
export const EXCEL_CUSTOM_STAGES_MESSAGE = 'โครงการนี้ใช้ขั้นตอนการผลิตที่ปรับเอง — Excel ยังไม่รองรับ'

export function isLegacyDefault(stages: StageDef[]): boolean {
  const active = stages.filter(s => s.active).sort((a, b) => a.seq - b.seq || a.id - b.id)
  return active.length === LEGACY_ORDER.length && active.every((s, i) => s.legacy_key === LEGACY_ORDER[i] && s.weight === LEGACY_WEIGHTS[i])
}

// A view with each migrated stage's value also under its old column name
// (missing = 0); null stays null.
export function legacyViewOf(view: ProgressView | null, stages: StageDef[]): ProgressView | null {
  if (!view) return null
  const out: ProgressView = { ...view }
  for (const s of stages) if (s.legacy_key) out[s.legacy_key] = Number(view[stageKey(s.id)] ?? 0)
  return out
}
