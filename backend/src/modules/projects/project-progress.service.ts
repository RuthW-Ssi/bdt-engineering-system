import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { stripContractPrefix } from '../bom-upload/xlsx-parser.service'
import { ProgressChangeLogService, type DiffEntry } from './progress-change-log.service'
import { STAGE_WEIGHTS, FAB_STAGES, effectiveQty, clampPct, clampPcs, PAYMENT_STATUSES } from './progress-shared'
import type { FabStage, PaymentStatus } from './progress-shared'
import {
  computeFabPct, loadProjectStages, readViews, writeView, toView, stageKey, stageIdOf, isStageField,
  NO_STAGES_MESSAGE, type StageDef, type ProgressView,
} from './progress-store'
import { assertDepartmentCanEdit } from './progress-department'
import { uploadNumbersOf } from '../bom-upload/upload-number'

// Re-exported for backward compatibility — every other call site in this
// module (spec file, bom-upload carry-forward) still imports these from
// here. Canonical definitions live in progress-shared.ts (progress-change-log.service.ts
// needs them too, and importing them from THIS file would be circular
// since this file also imports ProgressChangeLogService above).
export { STAGE_WEIGHTS, FAB_STAGES, effectiveQty, clampPct, clampPcs, PAYMENT_STATUSES, computeFabPct }
export type { FabStage, PaymentStatus }

export type ProgressStatus = 'notstart' | 'fabrication' | 'load' | 'erection' | 'done'
// Light = phase in progress, dark = phase complete-and-waiting — drives the
// two-shade 3D coloring. Single-shade statuses always report 'light'.
export type ProgressShade = 'light' | 'dark'

interface ProgressFields {
  fab_plan_finish_date: Date | null
  fab_actual_finish_date: Date | null
  plan_load_date: Date | null
  actual_load_date: Date | null
  loaded_pcs: number
  erected_pcs: number
  erection_plan_finish_date: Date | null
  erection_actual_finish_date: Date | null
  payment_status: string
}

// Plain-interface DTO (paint-config precedent) — stage percents clamp
// server-side to 0..100 (never 400: the real sheet has "50"-for-0.5 typo
// entries, clamping is the design's own semantics), dates arrive as
// 'YYYY-MM-DD' strings with explicit null clearing, pcs clamp to the
// assembly's own qty. Omitted fields are left unchanged.
// Fabrication stages arrive as `stage:<id>` keys (per-project stages,
// 2026-12-08) — only the project's ACTIVE stage ids are accepted.
export type StageValues = Partial<Record<`stage:${number}`, number>>
export interface UpdateAssemblyProgressFixedDto {
  fab_plan_finish_date?: string | null
  fab_actual_finish_date?: string | null
  plan_load_date?: string | null
  actual_load_date?: string | null
  loaded_pcs?: number
  erected_pcs?: number
  erection_plan_finish_date?: string | null
  erection_actual_finish_date?: string | null
  payment_status?: string
}
export type UpdateAssemblyProgressDto = UpdateAssemblyProgressFixedDto & StageValues

// Bulk applies ONE payload to many rows whose qty differ — loaded_pcs/
// erected_pcs take the same raw pcs count as a single row; each row clamps
// independently to its own qty in the loop below, so one shared value is
// naturally capped per-assembly instead of needing a flat max up front.
export type BulkUpdateAssemblyProgressDto = UpdateAssemblyProgressDto & { assembly_ids: number[] }

// Fab % now depends on the project's own stage weights (2026-12-08), so
// callers compute it once (computeFabPct from progress-store) and pass it in.
type ProgressLike = Partial<ProgressFields> | ProgressView | null

// Status = furthest phase started (same principle as v1's furthest
// milestone) — out-of-order entry is legal, pcs are the phase signal for
// load/erection (an actual_load_date alone does NOT advance status; the
// migration guaranteed loaded_pcs consistency for existing rows).
export function computeStatus(
  p: ProgressLike,
  qty: unknown,
  fab: number,
): { status: ProgressStatus; shade: ProgressShade } {
  if (!p) return { status: 'notstart', shade: 'light' }
  const q = effectiveQty(qty)
  const erected = Number(p.erected_pcs ?? 0)
  const loaded = Number(p.loaded_pcs ?? 0)
  if (erected >= q) return { status: 'done', shade: 'light' }
  if (erected > 0) return { status: 'erection', shade: 'light' }
  if (loaded >= q) return { status: 'load', shade: 'dark' }
  if (loaded > 0) return { status: 'load', shade: 'light' }
  if (fab >= 100) return { status: 'fabrication', shade: 'dark' }
  if (fab > 0) return { status: 'fabrication', shade: 'light' }
  return { status: 'notstart', shade: 'light' }
}

export type PhaseKey = 'fabrication' | 'payment' | 'load' | 'erection'
export interface PhaseState { passed: boolean; shade: ProgressShade }

// Independent per-phase pass/shade — NOT a ladder, unlike computeStatus()
// above. Each phase reasons only about its own field(s): an assembly can
// legally pass Payment while still mid-fabrication, or pass Erection while
// still unpaid. Feeds the 4 filter pills — clicking one highlights every
// assembly that has passed or is passing that specific phase, regardless of
// what other phases it's also in/past. Deliberately does not reproduce
// computeStatus()'s terminal 'done' collapse: full erection here is its own
// passed+dark state, not folded into anything else.
export function computePhases(p: ProgressLike, qty: unknown, fab: number): Record<PhaseKey, PhaseState> {
  const q = effectiveQty(qty)
  const loaded = Number(p?.loaded_pcs ?? 0)
  const erected = Number(p?.erected_pcs ?? 0)
  return {
    fabrication: { passed: fab > 0, shade: fab >= 100 ? 'dark' : 'light' },
    // 3-state status, but only "Paid" counts as passed — no partial state,
    // so shade is only ever 'dark' (only read when passed === true).
    payment: { passed: p?.payment_status === 'Paid', shade: 'dark' },
    load: { passed: loaded > 0, shade: loaded >= q ? 'dark' : 'light' },
    erection: { passed: erected > 0, shade: erected >= q ? 'dark' : 'light' },
  }
}

@Injectable()
export class ProjectProgressService {
  private readonly changeLog: ProgressChangeLogService

  // changeLog is an optional param (defaulted in-body, not @Optional()) so
  // the 28+ existing `new ProjectProgressService(prisma)` call sites in
  // project-progress.service.spec.ts keep compiling unchanged — NestJS DI
  // still injects the real one at runtime once it's registered in
  // ProjectsModule (standard constructor injection, no decorator needed).
  constructor(private readonly prisma: PrismaService, changeLog?: ProgressChangeLogService) {
    this.changeLog = changeLog ?? new ProgressChangeLogService(prisma)
  }

  // The caller's department for the progress-section check, read LIVE from
  // res_users — not the JWT role, which only refreshes at login (2026-09-29,
  // security F-001: a department change must take effect immediately).
  // Inactive / missing user → null, which owns no section.
  async departmentOf(userId: number): Promise<string | null> {
    const u = await this.prisma.res_users.findUnique({ where: { id: userId }, select: { role: true, active: true } })
    return u?.active ? u.role : null
  }

  private async findProjectOrThrow(projectCode: string) {
    const project = await this.prisma.project.findUnique({ where: { project_code: projectCode } })
    if (!project) throw new NotFoundException(`Project ${projectCode} not found`)
    return project
  }

  // `role` = the caller's department (from departmentOf, i.e. live DB) — each
  // progress section is editable by one department only, see progress-department.ts.
  async updateAssemblyProgress(projectCode: string, assemblyId: number, dto: UpdateAssemblyProgressDto, userId: number, role: string | null) {
    // Scope check through the dispatch's project — a valid assembly id from a
    // DIFFERENT project must 404, not silently write across projects. qty is
    // selected here too so pcs clamping needs no extra round-trip.
    const assembly = await this.prisma.bom_assembly.findFirst({
      where: { id: assemblyId, dispatch: { project: { project_code: projectCode } } },
      select: { id: true, qty: true, dispatch: { select: { project_id: true } } },
    })
    if (!assembly) throw new NotFoundException(`Assembly ${assemblyId} not found in project ${projectCode}`)
    assertNoLegacyStageKeys(dto)
    const q = effectiveQty(assembly.qty)
    const stages = await loadProjectStages(this.prisma, assembly.dispatch.project_id)

    const fields: Record<string, unknown> = {
      ...stageFieldsOf(dto, stages),
      ...fixedFieldsOf(dto),
      loaded_pcs: dto.loaded_pcs === undefined ? undefined : clampPcs(dto.loaded_pcs, q),
      erected_pcs: dto.erected_pcs === undefined ? undefined : clampPcs(dto.erected_pcs, q),
    }

    // Transaction so the pre-write read, the write, and the change-log
    // batch it feeds are all atomic — a diff computed against a row that
    // could still change underneath it would be a lie.
    const after = await this.prisma.$transaction(async tx => {
      const current = (await readViews(tx, [assemblyId])).get(assemblyId) ?? null
      const diff = this.changeLog.computeDiff(current, fields)
      assertDepartmentCanEdit(role, diff.map(d => d.field))
      await writeView(tx, assemblyId, fields, userId)
      await this.changeLog.logBatch(tx, {
        projectId: assembly.dispatch.project_id,
        source: 'manual_edit',
        userId,
        rows: [{ assemblyId, diff }],
      })
      return mergeView(current, fields)
    })
    return { assembly_id: assemblyId, ...progressOut(after, assembly.qty, stages) }
  }

  // BIM-first progress entry (2026-09) — lets a user remove a placeholder
  // assembly they don't need (e.g. a BIM mark that turned out irrelevant,
  // or a duplicate). Soft-delete via the same status='INACTIVE' mechanism
  // every other supersession in this app already uses — every read path
  // already filters ACTIVE, so no new filtering logic is needed anywhere.
  // Scoped to source: 'BIM_PLACEHOLDER' so a real BOM assembly (managed
  // exclusively by BOM upload/re-upload) can never be deleted this way —
  // "not found" covers both "doesn't exist" and "isn't a placeholder
  // assembly" identically, so this endpoint can't be used to probe which
  // real assembly ids exist in a project.
  async deletePlaceholderAssembly(projectCode: string, assemblyId: number, userId: number) {
    const assembly = await this.prisma.bom_assembly.findFirst({
      where: {
        id: assemblyId, status: 'ACTIVE',
        dispatch: { project: { project_code: projectCode }, source: 'BIM_PLACEHOLDER' },
      },
      select: { id: true },
    })
    if (!assembly) throw new NotFoundException(`Placeholder assembly ${assemblyId} not found in project ${projectCode}`)

    await this.prisma.bom_assembly.update({
      where: { id: assemblyId },
      data: { status: 'INACTIVE', deleted_by_user: true, write_uid: userId, write_date: new Date() },
    })
    return { deleted: true }
  }

  // Placeholder assemblies a user deleted (deleted_by_user=true) — NOT ones
  // deactivated by carryForwardProgress reconciliation, which also sets
  // status='INACTIVE' but leaves deleted_by_user false. Only the former are
  // meaningfully restorable; a reconciled assembly's progress already lives
  // under a different, real assembly_id, so "restoring" it would just
  // recreate a mark that collides with the real BOM data.
  async listDeletedPlaceholderAssemblies(projectCode: string) {
    const rows = await this.prisma.bom_assembly.findMany({
      where: {
        status: 'INACTIVE', deleted_by_user: true,
        dispatch: { project: { project_code: projectCode }, source: 'BIM_PLACEHOLDER' },
      },
      orderBy: { write_date: 'desc' },
      select: { id: true, assembly_mark: true, write_date: true },
    })
    return rows.map(r => ({ assembly_id: r.id, mark: r.assembly_mark, deleted_at: r.write_date }))
  }

  // Mirrors deletePlaceholderAssembly's scoping exactly, plus deleted_by_user:
  // true — a reconciled (deleted_by_user=false) assembly 404s here just like
  // a nonexistent one, for the reason above.
  async restorePlaceholderAssembly(projectCode: string, assemblyId: number, userId: number) {
    const assembly = await this.prisma.bom_assembly.findFirst({
      where: {
        id: assemblyId, status: 'INACTIVE', deleted_by_user: true,
        dispatch: { project: { project_code: projectCode }, source: 'BIM_PLACEHOLDER' },
      },
      select: { id: true },
    })
    if (!assembly) throw new NotFoundException(`Deleted placeholder assembly ${assemblyId} not found in project ${projectCode}`)

    await this.prisma.bom_assembly.update({
      where: { id: assemblyId },
      data: { status: 'ACTIVE', deleted_by_user: false, write_uid: userId, write_date: new Date() },
    })
    return { restored: true }
  }

  // Applies the same field values to many assemblies at once (bulk-select in
  // the table) — one transaction, not N sequential PATCHes from the client.
  // Fields work exactly like the single-assembly upsert (omitted=unchanged,
  // explicit null=clear); only assembly_ids that actually belong to this
  // project are touched — a stray/foreign id is silently skipped rather than
  // 404ing the whole batch, since the caller can't attribute one bad id in a
  // batch of N without more plumbing than this is worth.
  async bulkUpdateAssemblyProgress(projectCode: string, dto: BulkUpdateAssemblyProgressDto, userId: number, role: string | null) {
    const project = await this.findProjectOrThrow(projectCode)
    assertNoLegacyStageKeys(dto)
    const owned = await this.prisma.bom_assembly.findMany({
      where: { id: { in: dto.assembly_ids }, dispatch: { project_id: project.id } },
      select: { id: true, qty: true },
    })
    if (!owned.length) return { updated: 0 }
    const stages = await loadProjectStages(this.prisma, project.id)

    // Shared across all rows; pcs clamp per row (rows differ in qty).
    const shared = { ...stageFieldsOf(dto, stages), ...fixedFieldsOf(dto) }

    // Callback-transaction form so the change-log batch and its entries land
    // in the SAME transaction as the writes.
    await this.prisma.$transaction(async tx => {
      const views = await readViews(tx, owned.map(o => o.id))
      const diffRows: { assemblyId: number; diff: DiffEntry[] }[] = []
      for (const { id, qty } of owned) {
        const q = effectiveQty(qty)
        const fields: Record<string, unknown> = {
          ...shared,
          loaded_pcs: dto.loaded_pcs === undefined ? undefined : clampPcs(dto.loaded_pcs, q),
          erected_pcs: dto.erected_pcs === undefined ? undefined : clampPcs(dto.erected_pcs, q),
        }
        const diff = this.changeLog.computeDiff(views.get(id) ?? null, fields)
        // Throwing here rolls back the whole transaction — one forbidden
        // row rejects the entire bulk apply, nothing half-written.
        assertDepartmentCanEdit(role, diff.map(d => d.field))
        diffRows.push({ assemblyId: id, diff })
        await writeView(tx, id, fields, userId)
      }
      await this.changeLog.logBatch(tx, {
        projectId: project.id,
        source: 'bulk_edit',
        userId,
        rows: diffRows,
      })
    })
    return { updated: owned.length }
  }

  async getZoneRows(projectCode: string, zoneId: number) {
    const project = await this.findProjectOrThrow(projectCode)
    const zone = await this.prisma.project_zone.findFirst({ where: { id: zoneId, project_id: project.id } })
    if (!zone) throw new NotFoundException(`Zone ${zoneId} not found in project ${projectCode}`)

    const assemblies = await this.prisma.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: project.id, zone_id: zoneId } },
      orderBy: { assembly_mark: 'asc' },
      select: {
        id: true, assembly_mark: true, weight_kg: true, qty: true,
        progress: true, stage_progress: STAGE_PROGRESS_SELECT,
      },
    })

    // BIM-first progress entry (2026-09) — only the one placeholder zone per
    // project needs this: which of its marks are still present in the
    // project's latest complete BIM model, vs. stale (removed or renamed in
    // a newer version — see the design doc's "BIM re-upload" section). A
    // normal zone's marks come from real BOM and are never "stale" this way.
    let staleMarks: Set<string> | null = null
    if (zone.is_placeholder) {
      const latestModel = await this.findLatestCompleteModel(project.id)
      const currentMarks = latestModel
        ? new Set((await this.prisma.bim_element.findMany({
            where: { model_id: latestModel.id, ifc_type: 'IfcElementAssembly', mark: { not: null } },
            select: { mark: true },
          })).map(e => e.mark as string))
        : new Set<string>()
      staleMarks = new Set(assemblies.filter(a => !currentMarks.has(a.assembly_mark)).map(a => a.assembly_mark))
    }

    // zone_id wasn't on this row shape at all until the mobile Drawing
    // sheet needed it (MobileDrawingSheet/MobileBimCard's "show drawing"
    // button) — it silently no-op'd at zone level since the frontend type
    // declares zone_id optional, while getProjectRows (which always
    // attached it) worked fine. We already fetched `zone` above; just carry
    // its id through instead of adding a query for something already known.
    const stages = await loadProjectStages(this.prisma, project.id)
    return assemblies.map(a => ({
      ...mapAssemblyRow(a, stages),
      zone_id: zone.id,
      is_placeholder: zone.is_placeholder,
      stale: staleMarks ? staleMarks.has(a.assembly_mark) : false,
    }))
  }

  // Same shape as getZoneRows, but every zone of the project at once — feeds
  // the Overview tab's project-wide isolate-by-status 3D view. Unlike
  // getZoneRows (caller already knows the zone from the URL), this also
  // carries zone_code/zone_label per row — the mobile 3D tap-to-identify
  // feature needs it since one project-wide model spans every zone.
  async getProjectRows(projectCode: string) {
    const project = await this.findProjectOrThrow(projectCode)
    const assemblies = await this.prisma.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: project.id } },
      orderBy: { assembly_mark: 'asc' },
      select: {
        id: true, assembly_mark: true, weight_kg: true, qty: true,
        progress: true, stage_progress: STAGE_PROGRESS_SELECT,
        dispatch: { select: { zone: { select: { id: true, code: true, label: true } } } },
      },
    })

    const stages = await loadProjectStages(this.prisma, project.id)
    return assemblies.map(a => ({
      ...mapAssemblyRow(a, stages),
      zone_id: a.dispatch.zone.id,
      zone_code: a.dispatch.zone.code,
      zone_label: a.dispatch.zone.label,
      is_placeholder: false,
      stale: false,
    }))
  }

  async getOverview(projectCode: string) {
    const project = await this.findProjectOrThrow(projectCode)
    const zones = await this.prisma.project_zone.findMany({
      where: { project_id: project.id, active: true },
      orderBy: [{ erection_sequence: 'asc' }, { id: 'asc' }],
      select: { id: true, code: true, label: true, is_placeholder: true },
    })

    // One query for the whole project, grouped in JS — assembly counts per
    // project are in the hundreds, not worth per-zone round-trips.
    const assemblies = await this.prisma.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: project.id } },
      select: { weight_kg: true, qty: true, progress: true, stage_progress: STAGE_PROGRESS_SELECT, dispatch: { select: { zone_id: true, source: true } } },
    })

    const stages = await loadProjectStages(this.prisma, project.id)
    const perZone = zones.map(z => {
      const rows = assemblies.filter(a => a.dispatch.zone_id === z.id)
      return { zone: z, ...rollup(rows, stages) }
    })
    // BIM-first progress entry (2026-09) — the placeholder zone's own row
    // above still reports its real (if unweighted) assembly count, but the
    // PROJECT total must never include BIM-only data the eventual real BOM
    // will supersede (weight_kg/qty are null on placeholder rows anyway,
    // which would otherwise silently understate a mixed total).
    const realAssemblies = assemblies.filter(a => a.dispatch.source !== 'BIM_PLACEHOLDER')
    const total = rollup(realAssemblies, stages)
    return {
      zones: perZone.map(({ zone, ...agg }) => ({
        zone_id: zone.id, zone_code: zone.code, zone_label: zone.label, is_placeholder: zone.is_placeholder, ...agg,
      })),
      total,
      schedule_progress: computeScheduleProgress(realAssemblies, total.fab_pct, total.erect_pct),
    }
  }

  // Latest complete BIM model of the project, matched to one zone's ACTIVE
  // assembly marks. Also surfaces the BOM/BIM version currently in view —
  // both tables were already being queried here, so this just widens the
  // existing `select`s rather than adding new queries.
  async getZoneBimMatch(projectCode: string, zoneId: number) {
    const project = await this.findProjectOrThrow(projectCode)
    const model = await this.findLatestCompleteModel(project.id)

    const assemblies = await this.prisma.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: project.id, zone_id: zoneId } },
      select: {
        id: true, assembly_mark: true,
        dispatch: { select: { id: true, revision: true, zone_id: true, sub_zone_id: true } },
      },
    })
    const bom_version = await this.computeBomVersion(project.id, assemblies)

    if (!model) return { model_id: null, model_version: null, bom_version, matches: [] }
    return {
      model_id: model.id,
      model_version: `${model.major_version}.${model.minor_version}`,
      bom_version,
      matches: await this.matchAssembliesToBim(model.id, assemblies),
    }
  }

  // Zone-level BOM indicator (2026-10-26): the highest upload number among
  // the zone's ACTIVE dispatches ("BOM v.n"). Per-mark revs live
  // on the BOM page; this only says which upload is current.
  private async computeBomVersion(
    _projectId: number,
    assemblies: { dispatch: { id: number } }[],
  ): Promise<string | null> {
    const ids = [...new Set(assemblies.map(a => a.dispatch.id))]
    if (!ids.length) return null
    const nos = [...(await uploadNumbersOf(this.prisma, ids)).values()]
    return nos.length ? String(Math.max(...nos)) : null
  }

  // Same match, all zones of the project at once — feeds the Overview tab's
  // whole-project 3D view (one model shared across zones in practice). No
  // bom_revisions here — a single number doesn't mean much once it spans
  // zones that may be on different revisions.
  async getProjectBimMatch(projectCode: string) {
    const project = await this.findProjectOrThrow(projectCode)
    const model = await this.findLatestCompleteModel(project.id)
    if (!model) return { model_id: null, model_version: null, matches: [] }

    const assemblies = await this.prisma.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: project.id } },
      select: { id: true, assembly_mark: true },
    })
    return {
      model_id: model.id,
      model_version: `${model.major_version}.${model.minor_version}`,
      matches: await this.matchAssembliesToBim(model.id, assemblies),
    }
  }

  // Alternate Overview grouping: by BIM structural position code (grid/
  // elevation, e.g. "2/A/EL.950") instead of Zone. A bay commonly holds
  // several different marks at once, AND a single mark commonly spans many
  // bays (confirmed on real data: ~half of matched marks sit at >1 position)
  // — so unlike the zone rollup this can't collapse to one row per key with
  // a weight/pct average. Weight is deliberately omitted (a mark's weight
  // would either overcount total tonnage if repeated per position, or need
  // an arbitrary /position-count split the team never agreed to) — each
  // (position, mark) pair just reports that mark's own existing progress
  // numbers, repeated wherever it physically appears.
  //
  // Driven from the BIM side (every physical instance the model knows
  // about), not just the marks that happen to have a BOM row — a piece can
  // be in the model before it's ever uploaded to BOM, and that gap is
  // exactly what this view should surface, not hide. Marks with no BOM
  // match get null progress fields (frontend renders "-"); BOM rows with
  // real progress but no BIM position anywhere are surfaced separately
  // under `unmatched`, so nothing is silently dropped in either direction.
  async getProjectPositions(projectCode: string) {
    const project = await this.findProjectOrThrow(projectCode)
    const model = await this.findLatestCompleteModel(project.id)

    const assemblies = await this.prisma.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: project.id } },
      select: { id: true, assembly_mark: true, weight_kg: true, qty: true, progress: true, stage_progress: STAGE_PROGRESS_SELECT },
    })
    const stages = await loadProjectStages(this.prisma, project.id)
    const rows = assemblies.map(a => mapAssemblyRow(a, stages))

    if (!model) {
      return { model_id: null, model_version: null, groups: [], unmatched: rows.map(r => toPositionMark(r)) }
    }

    // Every (position, mark) instance the model has — the full picture,
    // not filtered down to marks that already have a BOM row.
    const counts = await this.prisma.bim_element.groupBy({
      by: ['position', 'mark'],
      where: { model_id: model.id, ifc_type: 'IfcElementAssembly', position: { not: null }, mark: { not: null } },
      _count: { _all: true },
    })

    // BOM rows indexed by mark (array-valued — the same mark can legally
    // exist as separate bom_assembly rows in different zones).
    const rowsByMark = new Map<string, (typeof rows)[number][]>()
    for (const row of rows) {
      const list = rowsByMark.get(row.mark)
      if (list) list.push(row)
      else rowsByMark.set(row.mark, [row])
    }

    // Same fuzzy-match rule as matchAssembliesToBim: BOM marks are already
    // stripped, so a raw BIM mark matches either directly or after
    // stripping its own contract-no prefix.
    const matchedAssemblyIds = new Set<number>()
    const groups = new Map<string, PositionMarkEntry[]>()
    for (const c of counts) {
      const bimMark = c.mark as string
      const position = c.position as string
      const matches = rowsByMark.get(bimMark) ?? rowsByMark.get(stripContractPrefix(bimMark)) ?? []
      const entries = matches.length
        ? matches.map(row => {
            matchedAssemblyIds.add(row.assembly_id)
            return toPositionMark(row, c._count._all)
          })
        : [toUnmatchedBimMark(bimMark, c._count._all)]
      const list = groups.get(position)
      if (list) list.push(...entries)
      else groups.set(position, entries)
    }

    // Tracked in BOM with real progress, but never found anywhere in the
    // model — the other direction of the same "don't hide gaps" principle.
    const unmatched = rows.filter(r => !matchedAssemblyIds.has(r.assembly_id)).map(r => toPositionMark(r))

    return {
      model_id: model.id,
      model_version: `${model.major_version}.${model.minor_version}`,
      groups: [...groups.entries()]
        .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
        .map(([position, marks]) => ({ position, marks: marks.sort((a, b) => a.mark.localeCompare(b.mark)) })),
      unmatched: unmatched.sort((a, b) => a.mark.localeCompare(b.mark)),
    }
  }

  private async findLatestCompleteModel(projectId: number) {
    return this.prisma.bim_model.findFirst({
      where: { project_id: projectId, translation_status: 'complete' },
      orderBy: [{ major_version: 'desc' }, { minor_version: 'desc' }],
      select: { id: true, major_version: true, minor_version: true },
    })
  }

  // Exact match first; fallback strips the Tekla contract-no prefix off the
  // BIM-side mark (reuses the BOM upload parser's own logic — BOM marks are
  // already stored stripped, BIM marks come raw off IFC TAG). Junk BIM marks
  // ("0(?)" etc.) simply never match — no special-casing.
  private async matchAssembliesToBim(modelId: number, assemblies: { id: number; assembly_mark: string }[]) {
    const bimElements = await this.prisma.bim_element.findMany({
      where: { model_id: modelId, ifc_type: 'IfcElementAssembly', mark: { not: null }, global_id: { not: null } },
      select: { mark: true, global_id: true },
    })

    // Index BIM elements by both raw and prefix-stripped mark; marks repeat
    // across physical instances, so each key maps to MANY global_ids.
    const byBimMark = new Map<string, string[]>()
    for (const el of bimElements) {
      const raw = el.mark as string
      const keys = new Set([raw, stripContractPrefix(raw)])
      for (const key of keys) {
        const list = byBimMark.get(key)
        if (list) list.push(el.global_id as string)
        else byBimMark.set(key, [el.global_id as string])
      }
    }

    return assemblies.flatMap(a => {
      const globalIds = byBimMark.get(a.assembly_mark)
      return globalIds?.length ? [{ assembly_id: a.id, mark: a.assembly_mark, global_ids: globalIds }] : []
    })
  }
}

const STAGE_PROGRESS_SELECT = { select: { stage_id: true, pct: true } } as const

type StageRow = { stage_id: number; pct: number }
type WithProgress = { progress: ProgressFields | null; stage_progress?: StageRow[] }
const viewOf = (a: WithProgress) => toView(a.progress as unknown as Record<string, unknown> | null, a.stage_progress ?? [])

// The progress part of a row/response: every active stage as `stage:<id>`
// (missing = 0), the fixed fields, and the derived pcts/status/phases.
function progressOut(p: ProgressView | null, qtyRaw: unknown, stages: StageDef[]) {
  const q = effectiveQty(qtyRaw)
  const fab = computeFabPct(p, stages)
  const loaded = Number(p?.loaded_pcs ?? 0)
  const erected = Number(p?.erected_pcs ?? 0)
  const { status, shade } = computeStatus(p, qtyRaw, fab)
  return {
    ...Object.fromEntries(stages.filter(s => s.active).map(s => [stageKey(s.id), Number(p?.[stageKey(s.id)] ?? 0)])),
    fab_plan_finish_date: p?.fab_plan_finish_date ?? null,
    fab_actual_finish_date: p?.fab_actual_finish_date ?? null,
    plan_load_date: p?.plan_load_date ?? null,
    actual_load_date: p?.actual_load_date ?? null,
    loaded_pcs: loaded,
    erected_pcs: erected,
    erection_plan_finish_date: p?.erection_plan_finish_date ?? null,
    erection_actual_finish_date: p?.erection_actual_finish_date ?? null,
    payment_status: (p?.payment_status as string | undefined) ?? 'Not Disbursed',
    fab_pct: fab,
    load_pct: Math.round((loaded / q) * 100),
    erect_pct: Math.round((erected / q) * 100),
    payment_pct: p?.payment_status === 'Paid' ? 100 : 0,
    status,
    shade,
    phases: computePhases(p, qtyRaw, fab),
  }
}

function mapAssemblyRow(a: { id: number; assembly_mark: string; weight_kg: unknown; qty: unknown } & WithProgress, stages: StageDef[]) {
  return {
    assembly_id: a.id,
    mark: a.assembly_mark,
    weight_kg: a.weight_kg != null ? Number(a.weight_kg) : null,
    qty: a.qty != null ? Number(a.qty) : null,
    ...progressOut(viewOf(a), a.qty, stages),
  }
}

// The view after a write: what was read, with every defined written field on top.
function mergeView(current: ProgressView | null, fields: Record<string, unknown>): ProgressView {
  const out: ProgressView = { ...(current ?? {}) }
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) out[k] = v
  return out
}

// `stage:<id>` keys of a DTO → clamped percents. Only the project's ACTIVE
// stages are accepted; a project with none can't take fab progress yet.
function stageFieldsOf(dtoIn: object, stages: StageDef[]): Record<string, number> {
  const dto = dtoIn as Record<string, unknown>
  const keys = Object.keys(dto).filter(k => dto[k] !== undefined && isStageField(k))
  if (!keys.length) return {}
  const active = new Set(stages.filter(s => s.active).map(s => s.id))
  if (!active.size) throw new BadRequestException(NO_STAGES_MESSAGE)
  const out: Record<string, number> = {}
  for (const k of keys) {
    if (!active.has(stageIdOf(k) as number)) throw new BadRequestException('Unknown fabrication stage')
    out[k] = clampPct(Number(dto[k]))
  }
  return out
}

// A tab opened before per-project stages shipped still sends `cut`, `weld1`…;
// refuse loudly instead of answering 200 with nothing saved.
function assertNoLegacyStageKeys(dto: object): void {
  if (FAB_STAGES.some(k => (dto as Record<string, unknown>)[k] !== undefined)) {
    throw new BadRequestException('This page is out of date — please reload it and enter the fabrication progress again.')
  }
}

// Dates arrive as 'YYYY-MM-DD' with explicit null clearing; omitted = unchanged.
function fixedFieldsOf(dto: UpdateAssemblyProgressFixedDto): Record<string, unknown> {
  const toDate = (v: string | null | undefined) => (v === undefined ? undefined : v ? new Date(v) : null)
  return {
    fab_plan_finish_date: toDate(dto.fab_plan_finish_date),
    fab_actual_finish_date: toDate(dto.fab_actual_finish_date),
    plan_load_date: toDate(dto.plan_load_date),
    actual_load_date: toDate(dto.actual_load_date),
    erection_plan_finish_date: toDate(dto.erection_plan_finish_date),
    erection_actual_finish_date: toDate(dto.erection_actual_finish_date),
    payment_status: dto.payment_status,
  }
}

// count defaults to the mark's full effective qty — used for the
// `unmatched` bucket, where there's no BIM instance count to report instead.
function toPositionMark(row: ReturnType<typeof mapAssemblyRow>, count?: number) {
  return {
    assembly_id: row.assembly_id,
    mark: row.mark,
    count: count ?? effectiveQty(row.qty),
    fab_pct: row.fab_pct,
    load_pct: row.load_pct,
    erect_pct: row.erect_pct,
    payment_pct: row.payment_pct,
    status: row.status,
    shade: row.shade,
  }
}

// A physical piece the BIM model knows about with no matching BOM row at
// all — null progress fields (frontend renders "-") rather than omitting
// the piece, since it's real and its absence from BOM is itself useful info.
type PositionMarkEntry = ReturnType<typeof toPositionMark> | ReturnType<typeof toUnmatchedBimMark>

function toUnmatchedBimMark(mark: string, count: number) {
  return {
    assembly_id: null as number | null,
    mark,
    count,
    fab_pct: null as number | null,
    load_pct: null as number | null,
    erect_pct: null as number | null,
    payment_pct: null as number | null,
    status: null as ProgressStatus | null,
    shade: null as ProgressShade | null,
  }
}

export interface PlanDateBucket {
  date: string // YYYY-MM-DD — the shared fab_plan_finish_date/erection_plan_finish_date value for this row
  total: number
  not_started: number
  on_time: number
  delay: number
}

// Plan-vs-actual grouped by each distinct plan date, counts only (2026-09).
// Dates don't average across many assemblies/zones the way a percent does —
// a MAX or weighted-mean date across unrelated zones on different schedules
// would misrepresent the project, and a single date pair can't capture that
// each assembly plans its own. Counting into on_time/delay per plan-date
// sidesteps both problems: sums cleanly regardless of how many zones/dates
// are involved, and every distinct date gets its own honest bucket.
//
// Per assembly (only counted if its plan date is set at all):
//   not_started — no progress on this phase yet (fab_pct 0, or erected_pcs 0)
//   on_time     — started, and (done with actual date on/before plan) OR
//                 (not done and today is still on/before plan)
//   delay       — started, and (done but actual date after plan) OR
//                 (not done and today is already past plan)
// A started-but-undated completion (fab_pct 100 with no fab_actual_finish_date
// entered) falls back to comparing today against plan, same as "not done" —
// the best available signal when nobody recorded exactly when it finished.
function computePlanBreakdown(
  rows: WithProgress[],
  kind: 'fab' | 'erection',
  stages: StageDef[],
): PlanDateBucket[] {
  const today = new Date()
  const byDate = new Map<string, { total: number; not_started: number; on_time: number; delay: number }>()
  for (const r of rows) {
    const planDate = kind === 'fab' ? r.progress?.fab_plan_finish_date : r.progress?.erection_plan_finish_date
    if (!planDate) continue
    const actualDate = kind === 'fab' ? r.progress?.fab_actual_finish_date : r.progress?.erection_actual_finish_date
    const started = kind === 'fab' ? computeFabPct(viewOf(r), stages) > 0 : (r.progress?.erected_pcs ?? 0) > 0

    const key = planDate.toISOString().slice(0, 10)
    const bucket = byDate.get(key) ?? { total: 0, not_started: 0, on_time: 0, delay: 0 }
    bucket.total++
    if (!started) bucket.not_started++
    else if ((actualDate ?? today) <= planDate) bucket.on_time++
    else bucket.delay++
    byDate.set(key, bucket)
  }
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, b]) => ({ date, ...b }))
}

// Three separate rollup numbers, deliberately no combined total (spec):
// fab weighted by weight_kg (matches the Excel's own overall column),
// load/erection by pieces (Σ/Σ, not averaged per-row).
function rollup(rows: ({ weight_kg: unknown; qty: unknown } & WithProgress)[], stages: StageDef[]) {
  let totalWeight = 0
  let weightedFab = 0
  let weightedPayment = 0
  let totalQty = 0
  let loadedPcs = 0
  let erectedPcs = 0
  const buckets = { notstart: 0, in_progress: 0, done: 0 }
  for (const r of rows) {
    const w = r.weight_kg != null ? Number(r.weight_kg) : 0
    totalWeight += w
    const fab = computeFabPct(viewOf(r), stages)
    weightedFab += w * fab
    weightedPayment += w * (r.progress?.payment_status === 'Paid' ? 100 : 0)
    const q = effectiveQty(r.qty)
    totalQty += q
    loadedPcs += Math.min(q, r.progress?.loaded_pcs ?? 0)
    erectedPcs += Math.min(q, r.progress?.erected_pcs ?? 0)
    const { status } = computeStatus(r.progress, r.qty, fab)
    if (status === 'done') buckets.done++
    else if (status === 'notstart') buckets.notstart++
    else buckets.in_progress++
  }
  return {
    assembly_count: rows.length,
    total_weight_kg: totalWeight,
    fab_pct: totalWeight > 0 ? Math.round((weightedFab / totalWeight) * 100) / 100 : 0,
    payment_pct: totalWeight > 0 ? Math.round((weightedPayment / totalWeight) * 100) / 100 : 0,
    total_qty: totalQty,
    loaded_pcs: loadedPcs,
    erected_pcs: erectedPcs,
    load_pct: totalQty > 0 ? Math.round((loadedPcs / totalQty) * 100) : 0,
    erect_pct: totalQty > 0 ? Math.round((erectedPcs / totalQty) * 100) : 0,
    buckets,
    // Scoped to whatever `rows` this call received — a per-zone call gets a
    // zone-scoped breakdown, the project-wide call (getOverview's `total`)
    // gets a project-wide one, automatically, same as every field above.
    fab_plan_breakdown: computePlanBreakdown(rows, 'fab', stages),
    erection_plan_breakdown: computePlanBreakdown(rows, 'erection', stages),
  }
}

const SCHEDULE_MS_PER_DAY = 86400000

export interface PhaseSchedule {
  window_start: string | null // YYYY-MM-DD
  window_end: string | null
  // Raw day counts behind plan_pct, mirroring the client's own Excel layout
  // ("จำนวนวันในการทำงานทั้งหมด" / "จำนวนวันที่ทำงานมาแล้ว") — both null
  // together with plan_pct when there's no valid window. elapsed_days is
  // clamped to [0, total_days], same clamp as plan_pct itself.
  total_days: number | null
  elapsed_days: number | null
  // % of [window_start, window_end] elapsed as of today, clamped 0-100 —
  // null when there's no valid window (no assembly has this phase's plan
  // date set, or every set date is identical).
  plan_pct: number | null
  actual_pct: number
}

export interface ScheduleProgress {
  fab: PhaseSchedule
  erection: PhaseSchedule
  // Flat 50/50 split of the two phases' own plan_pct/actual_pct, not
  // weight_kg-proportional — mirrors the client's own "Progress Overall"
  // sheet formula: %Fab+Erection = (Fab% × 0.5) + (Erection% × 0.5). Plan
  // is null unless BOTH phases have a valid window.
  combined_plan_pct: number | null
  combined_actual_pct: number
}

// One phase's schedule window, approximated from the SPREAD of its own
// per-assembly plan-finish dates (min → max) rather than a true start date
// — neither fab_plan_finish_date nor erection_plan_finish_date has a
// matching "start" field on bom_assembly_progress, and backfilling one
// retroactively for every existing assembly isn't realistic. This mirrors
// the already-accepted approximation for computePlanBreakdown's own dates:
// good enough for a schedule-health glance, not a substitute for a real
// start-date field if the team decides they need one later.
function computePhaseSchedule(planDates: (Date | null)[], actualPct: number): PhaseSchedule {
  const valid = planDates.filter((d): d is Date => d != null)
  const windowStart = valid.length ? new Date(Math.min(...valid.map(d => d.getTime()))) : null
  const windowEnd = valid.length ? new Date(Math.max(...valid.map(d => d.getTime()))) : null

  let planPct: number | null = null
  let totalDays: number | null = null
  let elapsedDays: number | null = null
  if (windowStart && windowEnd && windowEnd.getTime() > windowStart.getTime()) {
    const today = new Date()
    const totalMs = windowEnd.getTime() - windowStart.getTime()
    const elapsedMs = Math.min(totalMs, Math.max(0, today.getTime() - windowStart.getTime()))
    totalDays = Math.round(totalMs / SCHEDULE_MS_PER_DAY)
    elapsedDays = Math.round(elapsedMs / SCHEDULE_MS_PER_DAY)
    planPct = Math.round((elapsedMs / totalMs) * 100 * 100) / 100
  }

  return {
    window_start: windowStart ? windowStart.toISOString().slice(0, 10) : null,
    window_end: windowEnd ? windowEnd.toISOString().slice(0, 10) : null,
    total_days: totalDays,
    elapsed_days: elapsedDays,
    plan_pct: planPct,
    actual_pct: actualPct,
  }
}

// Project-wide schedule position vs actual, feeding the Overview tab's
// Plan-vs-Actual card. Fab and erection each get their OWN window (see
// computePhaseSchedule) — they are not the same span in reality (erection
// starts once enough of fabrication is done), so sharing one window would
// misrepresent both. project_zone.target_start/end is a DIFFERENT, already
// whole-zone concept used only by the per-zone delay-detection badge
// (computeDelayInfo) — deliberately not reused here.
function computeScheduleProgress(
  rows: { progress: ProgressFields | null }[],
  fabActualPct: number,
  erectionActualPct: number,
): ScheduleProgress {
  const fab = computePhaseSchedule(rows.map(r => r.progress?.fab_plan_finish_date ?? null), fabActualPct)
  const erection = computePhaseSchedule(rows.map(r => r.progress?.erection_plan_finish_date ?? null), erectionActualPct)
  const combinedPlanPct = fab.plan_pct !== null && erection.plan_pct !== null
    ? Math.round((fab.plan_pct * 0.5 + erection.plan_pct * 0.5) * 100) / 100
    : null

  return {
    fab, erection,
    combined_plan_pct: combinedPlanPct,
    combined_actual_pct: Math.round((fabActualPct * 0.5 + erectionActualPct * 0.5) * 100) / 100,
  }
}
