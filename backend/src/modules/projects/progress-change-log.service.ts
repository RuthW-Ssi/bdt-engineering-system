import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { clampPct } from './progress-shared'
import { isConfigField, isPhaseField, stageIdOf, type StageTypes } from './progress-store'

// The fields a user can change are `stage:<id>` values and `phase:<id>:plan|actual`
// dates (wiki project-progress-stages-plan) — auditable whenever they appear in a
// write's field map. One rule for every write path (manual, bulk, import,
// rollback, rename), so none of them can diverge on what gets logged.
export type AuditableField = string

export interface DiffEntry { field: AuditableField; old: string | number | null; new: string | number | null }

type Kind = 'date' | 'pct' | 'pcs' | 'kg' | 'status' | 'other'

// A field's kind: phase keys are dates; stage keys follow the stage's input
// type. Without a type lookup (or an unknown stage) it is read off the value.
function kindOf(field: AuditableField, types?: StageTypes, value?: unknown): Kind {
  if (isPhaseField(field)) return 'date'
  const id = stageIdOf(field)
  const t = id != null ? types?.get(id) : undefined
  if (t) return t.input_type
  if (value instanceof Date) return 'date'
  if (typeof value === 'string') return 'status'
  return 'other'
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

// "No row" defaults, so diffing against a not-yet-created row compares against
// the baseline the form shows: 0 for pct / pcs / kg, the first status value,
// no date.
function defaultFor(field: AuditableField, types?: StageTypes): unknown {
  if (isPhaseField(field)) return null
  const id = stageIdOf(field)
  const t = id != null ? types?.get(id) : undefined
  if (t?.input_type === 'status') return t.status_values[0] ?? null
  return 0
}

// Normalizes any of the mixed runtime shapes a field can arrive in (Prisma
// Decimal, Date, plain number/string, null/undefined) to one comparable
// primitive — this is the ONLY place old-vs-new equality is decided, so
// computeDiff and the stored old_value/new_value always agree on what
// "changed" means.
function normalize(field: AuditableField, value: unknown, types?: StageTypes): string | number | null {
  if (value === undefined || value === null) return null
  const kind = kindOf(field, types, value)
  if (kind === 'date') {
    const d = value instanceof Date ? value : new Date(value as string)
    return d.toISOString().slice(0, 10)
  }
  if (kind === 'status') return String(value)
  return round3(Number(value)) // pct / pcs whole numbers; kg to 3 decimals
}

@Injectable()
export class ProgressChangeLogService {
  constructor(private readonly prisma: PrismaService) {}

  // `current` is the pre-write view (or null — no row yet). `fields` is the
  // exact partial-update object a write path already builds for writeView
  // (omitted = undefined = no-op, explicit null = a real clearing change).
  // Only keys present and non-undefined in `fields` are considered; a value
  // equal to its current one produces no entry — this is what keeps an
  // unchanged import row invisible in the diff. `types` = the project's stage
  // types (stageTypesOf), for status defaults and kg rounding.
  computeDiff(
    current: Record<string, unknown> | null,
    fields: Record<string, unknown>,
    types?: StageTypes,
  ): DiffEntry[] {
    const entries: DiffEntry[] = []
    for (const field of Object.keys(fields).filter(isConfigField)) {
      const incoming = fields[field]
      if (incoming === undefined) continue
      // A field the view doesn't hold (a stage with no row yet) is at its default.
      const oldRaw = current && field in current ? current[field] : defaultFor(field, types)
      const oldNorm = normalize(field, oldRaw, types)
      const newNorm = normalize(field, incoming, types)
      if (oldNorm === newNorm) continue
      entries.push({ field, old: oldNorm, new: newNorm })
    }
    return entries
  }

  // Must run inside an existing transaction — same idiom as
  // WorkOrderAutoCreateService.createForMo(tx, ...): the caller writes the
  // values itself via the same `tx`, this only persists the batch + entries.
  // Skips creating a batch entirely if every row's diff is empty (e.g. an
  // import round-tripping its own unmodified export) — UNLESS alwaysCreateBatch
  // is set, which rollback always passes: rollback's batch row IS the "this
  // was rolled back" record itself (rolled_back_batch_id points at the
  // original), independent of whether the resulting write happened to be a
  // no-op — without this, a no-op rollback would leave no trace, so "already
  // rolled back" could never be answered.
  async logBatch(
    tx: Prisma.TransactionClient,
    params: {
      projectId: number
      source: 'manual_edit' | 'bulk_edit' | 'import' | 'rollback'
      fileName?: string | null
      rolledBackBatchId?: number | null
      userId: number
      rows: { assemblyId: number; diff: DiffEntry[] }[]
      alwaysCreateBatch?: boolean
    },
  ): Promise<{ batchId: number | null }> {
    const touched = params.rows.filter(r => r.diff.length > 0)
    if (!touched.length && !params.alwaysCreateBatch) return { batchId: null }

    const batch = await tx.progress_change_batch.create({
      data: {
        project_id: params.projectId,
        source: params.source,
        file_name: params.fileName ?? null,
        rolled_back_batch_id: params.rolledBackBatchId ?? null,
        create_uid: params.userId,
      },
    })
    if (touched.length) await tx.progress_change_entry.createMany({
      data: touched.flatMap(r =>
        r.diff.map(d => ({
          batch_id: batch.id,
          assembly_id: r.assemblyId,
          field: d.field,
          old_value: d.old == null ? null : String(d.old),
          new_value: d.new == null ? null : String(d.new),
        })),
      ),
    })
    return { batchId: batch.id }
  }

  // Parses a stored old_value/new_value string back to the typed value for a
  // rollback write — type coercion by the field's kind, no domain clamping
  // beyond pct 0..100 (callers clamp pcs to qty and kg to the mark's weight,
  // which this function has no access to).
  coerceForWrite(field: AuditableField, stringValue: string | null, types?: StageTypes): unknown {
    const kind = kindOf(field, types)
    if (kind === 'date') return stringValue == null ? null : new Date(stringValue)
    if (stringValue == null) return kind === 'status' ? null : 0
    if (kind === 'status') return stringValue
    if (kind === 'pcs') return Math.max(0, Math.round(Number(stringValue)))
    if (kind === 'kg') return Math.max(0, round3(Number(stringValue)))
    return clampPct(Number(stringValue))
  }
}
