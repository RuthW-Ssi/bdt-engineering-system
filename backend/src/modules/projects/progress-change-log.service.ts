import { Injectable } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { clampPct } from './progress-shared'
import { FIXED_FIELDS, isStageField } from './progress-store'

// The fixed fields a user can change — fabrication stages are dynamic
// (`stage:<id>`, 2026-12-08) and are auditable whenever they appear in a
// write's field map. One rule for every write path (manual, bulk, import,
// rollback, rename), so none of them can diverge on what gets logged.
export const AUDITABLE_FIELDS = FIXED_FIELDS
export type AuditableField = string

export interface DiffEntry { field: AuditableField; old: string | number | null; new: string | number | null }

const DATE_FIELDS = new Set([
  'fab_plan_finish_date', 'fab_actual_finish_date',
  'plan_load_date', 'actual_load_date',
  'erection_plan_finish_date', 'erection_actual_finish_date',
])

// "No row" defaults — mirrors bom_assembly_progress's own column defaults,
// so diffing against a not-yet-created row compares against the same
// baseline computeStatus()/mapAssemblyRow already treat as "not started".
function defaultFor(field: AuditableField): unknown {
  if (field === 'payment_status') return 'Not Disbursed'
  if (DATE_FIELDS.has(field)) return null
  return 0 // stage %, loaded_pcs, erected_pcs
}

// Normalizes any of the mixed runtime shapes a field can arrive in (Prisma
// Decimal, Date, plain number/string, null/undefined) to one comparable
// primitive — this is the ONLY place old-vs-new equality is decided, so
// computeDiff and the stored old_value/new_value always agree on what
// "changed" means.
function normalize(field: AuditableField, value: unknown): string | number | null {
  if (value === undefined || value === null) return null
  if (DATE_FIELDS.has(field)) {
    const d = value instanceof Date ? value : new Date(value as string)
    return d.toISOString().slice(0, 10)
  }
  if (field === 'payment_status') return String(value)
  return Number(value)
}

@Injectable()
export class ProgressChangeLogService {
  constructor(private readonly prisma: PrismaService) {}

  // `current` is the pre-write bom_assembly_progress row (or null — no row
  // yet). `fields` is the exact partial-update object a write path already
  // builds for its Prisma upsert (omitted = undefined = no-op, explicit
  // null = a real clearing change). Only keys present and non-undefined in
  // `fields` are considered; a value equal to its current one produces no
  // entry — this is what keeps an unchanged import row invisible in the diff.
  computeDiff(
    current: Record<string, unknown> | null,
    fields: Record<string, unknown>,
  ): DiffEntry[] {
    const entries: DiffEntry[] = []
    const keys = [...Object.keys(fields).filter(isStageField), ...AUDITABLE_FIELDS]
    for (const field of keys) {
      const incoming = fields[field]
      if (incoming === undefined) continue
      // A field the view doesn't hold (a stage with no row yet, or the fixed
      // fields of a mark that only has stage rows) is at its default.
      const oldRaw = current && field in current ? current[field] : defaultFor(field)
      const oldNorm = normalize(field, oldRaw)
      const newNorm = normalize(field, incoming)
      if (oldNorm === newNorm) continue
      entries.push({ field, old: oldNorm, new: newNorm })
    }
    return entries
  }

  // Must run inside an existing transaction — same idiom as
  // WorkOrderAutoCreateService.createForMo(tx, ...): the caller writes
  // bom_assembly_progress itself via the same `tx`, this only persists the
  // batch + entries. Skips creating a batch entirely if every row's diff is
  // empty (e.g. an import round-tripping its own unmodified export) — UNLESS
  // alwaysCreateBatch is set, which rollback always passes: rollback's batch
  // row IS the "this was rolled back" record itself (rolled_back_batch_id
  // points at the original), independent of whether the resulting write
  // happened to be a no-op (e.g. someone else already reverted those exact
  // fields manually in the meantime) — without this, a no-op rollback would
  // leave no trace, so "already rolled back" could never be answered and the
  // same conflict warning would resurface forever on retry.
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

  // Parses a stored old_value/new_value string back to the typed value for
  // a rollback write — type coercion only, no domain clamping (callers
  // apply the same clampPct/clampPcs any other write path uses, since pcs
  // clamping needs the assembly's current qty which this function has no
  // access to).
  coerceForWrite(field: AuditableField, stringValue: string | null): unknown {
    if (stringValue == null) return null
    if (DATE_FIELDS.has(field)) return new Date(stringValue)
    if (field === 'payment_status') return stringValue
    if (field === 'loaded_pcs' || field === 'erected_pcs') return Math.max(0, Math.round(Number(stringValue)))
    return clampPct(Number(stringValue))
  }
}
