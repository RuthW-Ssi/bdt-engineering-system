import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { effectiveQty, clampPcs } from './progress-shared'
import {
  loadProjectConfig, readViews, writeView, stageIdOf, phaseFieldOf, stageKey, stageByLegacyKey, stageTypesOf, clampKg, legacyToConfigField, LEGACY_FIXED_KEYS,
  type PhaseDef, type StageTypes,
} from './progress-store'
import { ProgressChangeLogService, type AuditableField } from './progress-change-log.service'
import { assertCanEditFields } from './progress-department'

export interface HistoryBatchSummary {
  id: number
  source: string
  fileName: string | null
  rolledBackBatchId: number | null
  createdBy: string
  createdAt: Date
  affectedAssemblyCount: number
  rolledBack: boolean
}

// Optional history filters (query params, already parsed by the controller as raw strings).
export interface HistoryFilterQuery { phase_ids?: string; user_id?: string; from?: string; to?: string }

export interface HistoryConflict { mark: string; field: string; changedBy: string; changedAt: Date }

@Injectable()
export class ProgressHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly changeLog: ProgressChangeLogService,
  ) {}

  // Validates the filter params and turns them into a where-clause on batches (+ the entry fields a
  // phase filter allows). 400 on anything malformed; phase ids must belong to this project.
  private async buildFilters(projectId: number, q: HistoryFilterQuery) {
    const where: Record<string, unknown> = {}
    let fields: string[] | null = null
    if (q.phase_ids) {
      const ids = q.phase_ids.split(',').map(x => x.trim()).filter(Boolean)
      if (!ids.length || ids.some(x => !/^[1-9]\d{0,9}$/.test(x))) throw new BadRequestException('phase_ids must be a comma list of ids')
      const config = await loadProjectConfig(this.prisma, projectId)
      const picked = ids.map(Number)
      const unknown = picked.filter(id => !config.some(ph => ph.id === id))
      if (unknown.length) throw new BadRequestException(`Phase ${unknown.join(', ')} is not in this project`)
      const paid = stageByLegacyKey(config, 'payment_status')
      fields = []
      for (const ph of config.filter(x => picked.includes(x.id))) {
        for (const st of ph.stages) {
          fields.push(stageKey(st.id))
          if (paid && paid.id === st.id) fields.push('payment_status')
        }
        fields.push(`phase:${ph.id}:plan`, `phase:${ph.id}:actual`)
      }
    }
    if (q.user_id != null && q.user_id !== '') {
      if (!/^[1-9]\d{0,9}$/.test(q.user_id)) throw new BadRequestException('user_id must be an integer')
      where.create_uid = Number(q.user_id)
    }
    const day = (v: string, name: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new BadRequestException(`${name} must be YYYY-MM-DD`)
      return new Date(`${v}T00:00:00.000Z`)
    }
    const range: Record<string, Date> = {}
    if (q.from) range.gte = day(q.from, 'from')
    if (q.to) { const t = day(q.to, 'to'); t.setUTCDate(t.getUTCDate() + 1); range.lt = t } // inclusive end day
    if (Object.keys(range).length) where.create_date = range
    if (range.gte && range.lt && range.gte >= range.lt) throw new BadRequestException('from must not be after to')
    if (fields) where.entries = { some: { field: { in: fields } } }
    return { where, fields }
  }

  // Users that appear in this project's history (for the History page's user filter).
  async listUsers(projectCode: string) {
    const project = await this.findProjectOrThrow(projectCode)
    const rows = await this.prisma.progress_change_batch.findMany({
      where: { project_id: project.id }, distinct: ['create_uid'],
      select: { create_uid: true, create_user: { select: { name: true } } },
    })
    return rows.map(r => ({ id: r.create_uid, name: r.create_user.name })).sort((a, b) => a.name.localeCompare(b.name))
  }

  async listBatches(projectCode: string, filters: HistoryFilterQuery = {}): Promise<HistoryBatchSummary[]> {
    const project = await this.findProjectOrThrow(projectCode)
    const { where } = await this.buildFilters(project.id, filters)
    const batches = await this.prisma.progress_change_batch.findMany({
      where: { project_id: project.id, ...where },
      orderBy: { create_date: 'desc' },
      include: { create_user: { select: { name: true } }, entries: { select: { assembly_id: true } } },
    })
    // A batch is "rolled back" iff some OTHER batch's rolled_back_batch_id
    // points at it — not a status column of its own, so it can't drift
    // from reality (see progress-change-log.service.ts's logBatch comment).
    const rollbackTargets = new Set(
      batches.filter(b => b.source === 'rollback' && b.rolled_back_batch_id != null).map(b => b.rolled_back_batch_id),
    )
    return batches.map(b => ({
      id: b.id,
      source: b.source,
      fileName: b.file_name,
      rolledBackBatchId: b.rolled_back_batch_id,
      createdBy: b.create_user.name,
      createdAt: b.create_date,
      affectedAssemblyCount: new Set(b.entries.map(e => e.assembly_id)).size,
      rolledBack: rollbackTargets.has(b.id),
    }))
  }

  async getBatchDetail(projectCode: string, batchId: number) {
    const project = await this.findProjectOrThrow(projectCode)
    const batch = await this.prisma.progress_change_batch.findFirst({
      where: { id: batchId, project_id: project.id },
      include: { entries: true, create_user: { select: { name: true } } },
    })
    if (!batch) throw new NotFoundException(`Batch ${batchId} not found in project ${projectCode}`)

    const { markOf, zoneOf } = await this.buildAssemblyLookup(batch.entries.map(e => e.assembly_id))
    const config = await loadProjectConfig(this.prisma, project.id)
    return {
      id: batch.id,
      source: batch.source,
      fileName: batch.file_name,
      createdBy: batch.create_user.name,
      createdAt: batch.create_date,
      rolledBackBatchId: batch.rolled_back_batch_id,
      changes: batch.entries.map(e => ({
        zone: zoneOf.get(e.assembly_id) ?? '',
        mark: markOf.get(e.assembly_id) ?? `#${e.assembly_id}`,
        field: e.field,
        label: fieldLabelOf(e.field, config),
        // History shows kg amounts with their unit ("Paid 0 → 500 kg").
        unit: stageIdOf(e.field) != null && stageTypesOf(config).get(stageIdOf(e.field)!)?.input_type === 'kg' ? 'kg' : null,
        old: e.old_value,
        new: e.new_value,
      })),
    }
  }

  // One mark's own history: every logged entry for the assembly, newest
  // batch first, grouped per batch — labelled like the project history.
  async getAssemblyHistory(projectCode: string, assemblyId: number, filters: HistoryFilterQuery = {}) {
    const project = await this.findProjectOrThrow(projectCode)
    const assembly = await this.prisma.bom_assembly.findFirst({
      where: { id: assemblyId, dispatch: { project_id: project.id } },
      select: { id: true },
    })
    if (!assembly) throw new NotFoundException(`Assembly ${assemblyId} not found in project ${projectCode}`)

    const { where: batchWhere, fields } = await this.buildFilters(project.id, filters)
    delete batchWhere.entries // the phase filter narrows this mark's entries directly (below)
    const entries = await this.prisma.progress_change_entry.findMany({
      where: { assembly_id: assemblyId, ...(fields ? { field: { in: fields } } : {}), batch: { project_id: project.id, ...batchWhere } },
      include: { batch: { include: { create_user: { select: { name: true } } } } },
      orderBy: [{ batch: { create_date: 'desc' } }, { batch_id: 'desc' }, { id: 'asc' }],
    })
    const config = await loadProjectConfig(this.prisma, project.id)
    const types = stageTypesOf(config)
    const batches = new Map<number, {
      batchId: number; source: string; fileName: string | null; rolledBackBatchId: number | null
      createdBy: string; createdAt: Date
      changes: { field: string; label: string | null; unit: string | null; old: string | null; new: string | null }[]
    }>()
    for (const e of entries) {
      let b = batches.get(e.batch_id)
      if (!b) {
        b = {
          batchId: e.batch_id, source: e.batch.source, fileName: e.batch.file_name, rolledBackBatchId: e.batch.rolled_back_batch_id,
          createdBy: e.batch.create_user.name, createdAt: e.batch.create_date, changes: [],
        }
        batches.set(e.batch_id, b)
      }
      const sid = stageIdOf(e.field)
      b.changes.push({
        field: e.field,
        label: fieldLabelOf(e.field, config),
        unit: sid != null && types.get(sid)?.input_type === 'kg' ? 'kg' : null,
        old: e.old_value,
        new: e.new_value,
      })
    }
    return [...batches.values()]
  }

  // Two-step: no force → detect + report conflicts (a field touched again
  // by a LATER batch than this one) without writing anything. force=true →
  // apply the old values back, creating a new "rollback" batch (itself
  // subject to the exact same logic — rolling back a rollback needs no
  // special-cased "undo of undo" path).
  async rollback(projectCode: string, batchId: number, userId: number, force: boolean, role: string | null): Promise<{ conflicts: HistoryConflict[]; newBatchId: number | null }> {
    const project = await this.findProjectOrThrow(projectCode)
    const batch = await this.prisma.progress_change_batch.findFirst({
      where: { id: batchId, project_id: project.id },
      include: { entries: true },
    })
    if (!batch) throw new NotFoundException(`Batch ${batchId} not found in project ${projectCode}`)

    const alreadyRolledBack = await this.prisma.progress_change_batch.findFirst({ where: { rolled_back_batch_id: batchId } })
    if (alreadyRolledBack) throw new BadRequestException('This batch has already been rolled back.')
    if (!batch.entries.length) return { conflicts: [], newBatchId: null }

    // Department check up front too (QA 2026-09-29): otherwise a user is
    // shown the "force?" conflict prompt only to get a 403 after confirming.
    // The authoritative diff-based check still runs per assembly below.
    const config = await loadProjectConfig(this.prisma, project.id)
    const types = stageTypesOf(config)
    assertCanEditFields(role, batch.entries.map(e => e.field), config)

    if (!force) {
      const conflicts = await this.detectConflicts(batch.id, batch.create_date, batch.entries, config)
      if (conflicts.length) return { conflicts, newBatchId: null }
    }

    const assemblyIds = [...new Set(batch.entries.map(e => e.assembly_id))]
    const assemblies = await this.prisma.bom_assembly.findMany({ where: { id: { in: assemblyIds } }, select: { id: true, qty: true, weight_kg: true } })
    const qtyOf = new Map(assemblies.map(a => [a.id, effectiveQty(a.qty)]))
    const weightOf = new Map(assemblies.map(a => [a.id, a.weight_kg != null ? Number(a.weight_kg) : 0]))

    // Group entries by assembly — a batch can touch the same assembly on
    // several fields, all revert in one write per assembly. An old
    // `payment_status` entry (kept as written) reverts into the Paid stage:
    // Paid → the mark's current weight, anything else → 0 kg.
    const byAssembly = new Map<number, Record<string, unknown>>()
    for (const entry of batch.entries) {
      const fields = byAssembly.get(entry.assembly_id) ?? {}
      if ((LEGACY_FIXED_KEYS as readonly string[]).includes(entry.field)) {
        const mapped = legacyToConfigField(entry.field, entry.old_value, config, weightOf.get(entry.assembly_id) ?? 0)
        if (mapped) {
          const [key, value] = mapped
          fields[key] = key.startsWith('phase:') ? (entry.old_value == null ? null : new Date(entry.old_value)) : entry.field === 'payment_status' ? value : Number(value ?? 0)
        }
      } else {
        fields[entry.field] = this.changeLog.coerceForWrite(entry.field as AuditableField, entry.old_value, types)
      }
      byAssembly.set(entry.assembly_id, fields)
    }

    const newBatchId = await this.prisma.$transaction(async tx => {
      const rows: { assemblyId: number; diff: ReturnType<ProgressChangeLogService['computeDiff']> }[] = []
      for (const [assemblyId, rawFields] of byAssembly) {
        const q = qtyOf.get(assemblyId) ?? 1
        const w = weightOf.get(assemblyId) ?? 0
        // Same domain clamp any other write path applies — coerceForWrite
        // only does type parsing, pcs / kg clamping needs the live qty / weight.
        const fields: Record<string, unknown> = { ...rawFields }
        for (const [k, v] of Object.entries(fields)) {
          const t = stageIdOf(k) != null ? types.get(stageIdOf(k)!) : undefined
          if (v == null || !t) continue
          if (t.input_type === 'pcs') fields[k] = clampPcs(Number(v), q)
          else if (t.input_type === 'kg' && w > 0) fields[k] = clampKg(Number(v), w)
        }

        // A removed stage's entry still writes its row — its values are
        // kept, so the rollback stays all-or-nothing (2026-12-08).
        const current = (await readViews(tx, [assemblyId])).get(assemblyId) ?? null
        const diff = this.changeLog.computeDiff(current, fields, types)
        // A rollback is an edit too — same department sections apply; a
        // throw rolls back the whole transaction.
        assertCanEditFields(role, diff.map(d => d.field), config)
        await writeView(tx, assemblyId, fields, userId, types)
        rows.push({ assemblyId, diff })
      }
      // alwaysCreateBatch: the rollback record's existence IS the "already
      // rolled back" signal (see logBatch's own comment) — must persist
      // even if the resulting write was a no-op (e.g. someone already
      // manually reverted those exact fields in the meantime).
      const { batchId: id } = await this.changeLog.logBatch(tx, {
        projectId: project.id,
        source: 'rollback',
        rolledBackBatchId: batch.id,
        userId,
        rows,
        alwaysCreateBatch: true,
      })
      return id
    })

    return { conflicts: [], newBatchId }
  }

  private async detectConflicts(
    batchId: number,
    batchCreateDate: Date,
    entries: { assembly_id: number; field: string }[],
    config: PhaseDef[],
  ): Promise<HistoryConflict[]> {
    // `payment_status` (old entries) and the Paid stage are the same field.
    const paid = stageByLegacyKey(config, 'payment_status')
    const paidKey = paid ? stageKey(paid.id) : null
    const alias = (f: string) => (f === 'payment_status' && paidKey ? [f, paidKey] : f === paidKey ? [f, 'payment_status'] : [f])
    const laterEntries = await this.prisma.progress_change_entry.findMany({
      where: {
        OR: entries.flatMap(e => alias(e.field).map(field => ({ assembly_id: e.assembly_id, field }))),
        batch: { create_date: { gt: batchCreateDate }, id: { not: batchId } },
      },
      include: { batch: { include: { create_user: { select: { name: true } } } } },
      orderBy: { batch: { create_date: 'desc' } },
    })
    // Most-recent-first ordering + first-write-wins per (assembly, field)
    // key gives the single latest conflicting change to report per field.
    const seen = new Map<string, (typeof laterEntries)[number]>()
    for (const e of laterEntries) {
      const key = `${e.assembly_id}:${e.field}`
      if (!seen.has(key)) seen.set(key, e)
    }
    if (!seen.size) return []

    const { markOf } = await this.buildAssemblyLookup([...seen.values()].map(e => e.assembly_id))
    return [...seen.values()].map(e => ({
      mark: markOf.get(e.assembly_id) ?? `#${e.assembly_id}`,
      field: e.field,
      changedBy: e.batch.create_user.name,
      changedAt: e.batch.create_date,
    }))
  }

  private async buildAssemblyLookup(assemblyIds: number[]): Promise<{ markOf: Map<number, string>; zoneOf: Map<number, string> }> {
    const ids = [...new Set(assemblyIds)]
    if (!ids.length) return { markOf: new Map(), zoneOf: new Map() }
    const assemblies = await this.prisma.bom_assembly.findMany({
      where: { id: { in: ids } },
      select: { id: true, assembly_mark: true, dispatch: { select: { zone_id: true } } },
    })
    const zoneIds = [...new Set(assemblies.map(a => a.dispatch.zone_id))]
    const zones = await this.prisma.project_zone.findMany({ where: { id: { in: zoneIds } }, select: { id: true, label: true } })
    const zoneLabel = new Map(zones.map(z => [z.id, z.label]))
    return {
      markOf: new Map(assemblies.map(a => [a.id, a.assembly_mark])),
      zoneOf: new Map(assemblies.map(a => [a.id, zoneLabel.get(a.dispatch.zone_id) ?? ''])),
    }
  }

  private async findProjectOrThrow(projectCode: string) {
    const project = await this.prisma.project.findUnique({ where: { project_code: projectCode } })
    if (!project) throw new NotFoundException(`Project ${projectCode} not found`)
    return project
  }
}

// History shows a stage by its name (a removed one marked so), a date as
// "<Phase> plan" / "<Phase> actual", and an old payment status entry as such.
function fieldLabelOf(field: string, config: PhaseDef[]): string | null {
  if (field === 'payment_status') return 'Material Payment (old status)'
  const id = stageIdOf(field)
  if (id != null) {
    const s = config.flatMap(p => p.stages).find(st => st.id === id)
    return s ? (s.active ? s.name : `${s.name} (hidden)`) : null
  }
  const ph = phaseFieldOf(field)
  if (ph) {
    const p = config.find(x => x.id === ph.phaseId)
    return p ? `${p.name} ${ph.which}${p.active ? '' : ' (hidden)'}` : null
  }
  return null
}
