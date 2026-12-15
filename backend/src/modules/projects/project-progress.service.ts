import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { stripContractPrefix } from '../bom-upload/xlsx-parser.service'
import { ProgressChangeLogService, type DiffEntry } from './progress-change-log.service'
import { STAGE_WEIGHTS, FAB_STAGES, effectiveQty, clampPct, clampPcs, PAYMENT_STATUSES } from './progress-shared'
import type { FabStage, PaymentStatus } from './progress-shared'
import {
  computePhasePct, phaseFraction, clampKg, MAX_KG, KG_TOO_BIG_MESSAGE, loadProjectConfig, readViews, writeView, stageTypesOf, stageKey, phaseKey, stageIdOf, phaseFieldOf,
  isStageField, isPhaseField, phaseBasisIsPcs, buildView, activeStages, LEGACY_FIXED_KEYS, NO_STAGES_MESSAGE,
  STAGE_ROWS_SELECT, PHASE_DATES_SELECT,
  type PhaseDef, type ProgressView, type StageRowIn, type PhaseDateRowIn,
} from './progress-store'
import { assertCanEditFields } from './progress-department'
import { uploadNumbersOf } from '../bom-upload/upload-number'

// Re-exported for backward compatibility — every other call site in this
// module (spec file, bom-upload carry-forward) still imports these from
// here. Canonical definitions live in progress-shared.ts (progress-change-log.service.ts
// needs them too, and importing them from THIS file would be circular
// since this file also imports ProgressChangeLogService above).
export { STAGE_WEIGHTS, FAB_STAGES, effectiveQty, clampPct, clampPcs, PAYMENT_STATUSES }
export type { FabStage, PaymentStatus }

// A row's overall state: notstart, in a phase (the furthest one with progress, in
// the project's phase order), or done (every active phase at 100%).
export type ProgressStatus = 'notstart' | 'progress' | 'done'
// Light = phase in progress, dark = phase complete-and-waiting — drives the
// two-shade 3D coloring. Done and notstart always report 'light'.
export type ProgressShade = 'light' | 'dark'

// Plain-interface DTO (paint-config precedent) — a flat map of `stage:<id>`
// values and `phase:<id>:plan|actual` dates. The server clamps: pct 0..100
// (never 400: the real sheet has "50"-for-0.5 typo entries), pcs to the mark's
// qty, kg to its weight (stored raw when the mark has no weight yet); a status
// must be one of the stage's values. Dates arrive as 'YYYY-MM-DD' strings with
// explicit null clearing. Omitted fields are left unchanged.
export type ConfigValues = Partial<Record<`stage:${number}`, number | string>> & Partial<Record<`phase:${number}:plan` | `phase:${number}:actual`, string | null>>
export type UpdateAssemblyProgressDto = ConfigValues

// Bulk applies ONE payload to many rows whose qty / weight differ — pcs and kg
// take the same raw value as a single row; each row clamps independently to its
// own qty / weight in the loop below.
export type BulkUpdateAssemblyProgressDto = UpdateAssemblyProgressDto & { assembly_ids: number[] }

export interface PhaseState { passed: boolean; shade: ProgressShade }
export interface MarkStates {
  // Each live phase's % for the mark (2dp); null = a kg stage on a mark with no weight yet (waits for the BOM weight).
  phase_pct: Record<number, number | null>
  // Independent per-phase pass/shade — feeds the filter pills. A phase is passed once its % is above 0.
  phases: Record<number, PhaseState>
  status: ProgressStatus
  status_phase_id: number | null
  shade: ProgressShade
}

// Every live phase (active, with an active stage) in the project's order: its %,
// whether the mark has passed it, and the mark's overall status. Status = the
// furthest passed phase in preset order (out-of-order entry is legal); done =
// every live phase at 100%. A phase with no weight-dependent % (kg, no BOM
// weight) is neither passed nor 100%.
export function computePhaseStates(config: PhaseDef[], view: ProgressView | null, meta: { qty: unknown; weightKg: unknown }): MarkStates {
  const noWeight = !(meta.weightKg != null && Number(meta.weightKg) > 0)
  const live = config.filter(p => p.active && activeStages(p).length)
  const phase_pct: Record<number, number | null> = {}
  const phases: Record<number, PhaseState> = {}
  let furthest: PhaseDef | null = null
  let allDone = live.length > 0
  for (const p of live) {
    const pct = noWeight && activeStages(p).some(s => s.input_type === 'kg') ? null : computePhasePct(p.stages, view, meta)
    phase_pct[p.id] = pct
    const passed = pct != null && pct > 0
    phases[p.id] = { passed, shade: pct != null && pct >= 100 ? 'dark' : 'light' }
    if (passed) furthest = p
    if (pct == null || pct < 100) allDone = false
  }
  if (allDone) return { phase_pct, phases, status: 'done', status_phase_id: null, shade: 'light' }
  if (furthest) return { phase_pct, phases, status: 'progress', status_phase_id: furthest.id, shade: phases[furthest.id].shade }
  return { phase_pct, phases, status: 'notstart', status_phase_id: null, shade: 'light' }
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
    // DIFFERENT project must 404, not silently write across projects. qty and
    // weight are selected here too so clamping needs no extra round-trip.
    const assembly = await this.prisma.bom_assembly.findFirst({
      where: { id: assemblyId, dispatch: { project: { project_code: projectCode } } },
      select: { id: true, qty: true, weight_kg: true, dispatch: { select: { project_id: true } } },
    })
    if (!assembly) throw new NotFoundException(`Assembly ${assemblyId} not found in project ${projectCode}`)
    assertNoLegacyKeys(dto)
    const config = await loadProjectConfig(this.prisma, assembly.dispatch.project_id)
    const types = stageTypesOf(config)
    const { fields } = configFieldsOf(dto, config, { qty: assembly.qty, weightKg: assembly.weight_kg })

    // Transaction so the pre-write read, the write, and the change-log
    // batch it feeds are all atomic — a diff computed against a row that
    // could still change underneath it would be a lie.
    const after = await this.prisma.$transaction(async tx => {
      const current = (await readViews(tx, [assemblyId])).get(assemblyId) ?? null
      const diff = this.changeLog.computeDiff(current, fields, types)
      assertCanEditFields(role, diff.map(d => d.field), config)
      await writeView(tx, assemblyId, fields, userId, types)
      await this.changeLog.logBatch(tx, {
        projectId: assembly.dispatch.project_id,
        source: 'manual_edit',
        userId,
        rows: [{ assemblyId, diff }],
      })
      return mergeView(current, fields)
    })
    return { assembly_id: assemblyId, ...progressOut(after, assembly.qty, assembly.weight_kg, config) }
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
    assertNoLegacyKeys(dto)
    const owned = await this.prisma.bom_assembly.findMany({
      where: { id: { in: dto.assembly_ids }, dispatch: { project_id: project.id } },
      select: { id: true, assembly_mark: true, qty: true, weight_kg: true },
    })
    if (!owned.length) return { updated: 0 }
    const config = await loadProjectConfig(this.prisma, project.id)
    const types = stageTypesOf(config)

    // Callback-transaction form so the change-log batch and its entries land
    // in the SAME transaction as the writes.
    await this.prisma.$transaction(async tx => {
      const views = await readViews(tx, owned.map(o => o.id))
      const diffRows: { assemblyId: number; diff: DiffEntry[] }[] = []
      for (const { id, qty, weight_kg } of owned) {
        // pcs / kg clamp per row (rows differ in qty and weight); a row with no
        // weight yet takes the raw kg.
        const { fields } = configFieldsOf(dto, config, { qty, weightKg: weight_kg })
        const diff = this.changeLog.computeDiff(views.get(id) ?? null, fields, types)
        // Throwing here rolls back the whole transaction — one forbidden
        // row rejects the entire bulk apply, nothing half-written.
        assertCanEditFields(role, diff.map(d => d.field), config)
        diffRows.push({ assemblyId: id, diff })
        await writeView(tx, id, fields, userId, types)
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
        stage_progress: STAGE_ROWS_SELECT, phase_dates: PHASE_DATES_SELECT,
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
    const config = await loadProjectConfig(this.prisma, project.id)
    return assemblies.map(a => ({
      ...mapAssemblyRow(a, config),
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
        stage_progress: STAGE_ROWS_SELECT, phase_dates: PHASE_DATES_SELECT,
        dispatch: { select: { zone: { select: { id: true, code: true, label: true } } } },
      },
    })

    const config = await loadProjectConfig(this.prisma, project.id)
    return assemblies.map(a => ({
      ...mapAssemblyRow(a, config),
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
      select: { weight_kg: true, qty: true, stage_progress: STAGE_ROWS_SELECT, phase_dates: PHASE_DATES_SELECT, dispatch: { select: { zone_id: true, source: true } } },
    })

    const config = await loadProjectConfig(this.prisma, project.id)
    const prepared = assemblies.map(a => ({ ...prepare(a, config), dispatch: a.dispatch }))
    const perZone = zones.map(z => {
      const rows = prepared.filter(a => a.dispatch.zone_id === z.id)
      return { zone: z, ...rollup(rows, config) }
    })
    // BIM-first progress entry (2026-09) — the placeholder zone's own row
    // above still reports its real (if unweighted) assembly count, but the
    // PROJECT total must never include BIM-only data the eventual real BOM
    // will supersede (weight_kg/qty are null on placeholder rows anyway,
    // which would otherwise silently understate a mixed total).
    const realAssemblies = prepared.filter(a => a.dispatch.source !== 'BIM_PLACEHOLDER')
    const total = rollup(realAssemblies, config, prepared) // held kg also counts the BIM placeholder marks
    return {
      zones: perZone.map(({ zone, ...agg }) => ({
        zone_id: zone.id, zone_code: zone.code, zone_label: zone.label, is_placeholder: zone.is_placeholder, ...agg,
      })),
      total,
      schedule_progress: computeScheduleProgress(realAssemblies, config, total.phases),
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
      select: { id: true, assembly_mark: true, weight_kg: true, qty: true, stage_progress: STAGE_ROWS_SELECT, phase_dates: PHASE_DATES_SELECT },
    })
    const config = await loadProjectConfig(this.prisma, project.id)
    const rows = assemblies.map(a => mapAssemblyRow(a, config))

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

type RowProgress = { stage_progress: StageRowIn[]; phase_dates: PhaseDateRowIn[] }
// A row with its view (stage values + phase dates) and its per-phase states.
type WithProgress = { view: ProgressView | null; states: MarkStates }
type Meta = { qty: unknown; weight_kg: unknown }

function prepare<A extends Meta & RowProgress>(a: A, config: PhaseDef[]): A & WithProgress {
  const view = buildView(a.stage_progress, a.phase_dates)
  return { ...a, view, states: computePhaseStates(config, view, { qty: a.qty, weightKg: a.weight_kg }) }
}

// A stage's value when the mark has none yet: status → its first value, others 0.
const defaultValue = (s: { input_type: string; status_values: string[] }) => (s.input_type === 'status' ? s.status_values[0] ?? null : 0)

// The progress part of a row/response: every active stage as `stage:<id>`
// (missing = default), the phase dates, and the states computed from them
// (each phase's %, passed / shade per phase, the mark's status).
function progressOut(view: ProgressView | null, qtyRaw: unknown, weightRaw: unknown, config: PhaseDef[]) {
  const meta = { qty: qtyRaw, weightKg: weightRaw }
  const activeP = config.filter(p => p.active)
  const states = computePhaseStates(config, view, meta)
  // Stored kg above the mark's weight (the weight arrived or changed after entry): kept as typed, listed here for the form.
  const kgOver: Record<number, number> = {}
  if (meta.weightKg != null && Number(meta.weightKg) > 0) {
    for (const p of activeP) for (const s of activeStages(p)) {
      const kg = Number(view?.[stageKey(s.id)] ?? 0)
      if (s.input_type === 'kg' && kg > Number(meta.weightKg)) kgOver[s.id] = Math.round((kg - Number(meta.weightKg)) * 1000) / 1000
    }
  }
  const values: Record<string, unknown> = {}
  for (const p of activeP) {
    for (const s of activeStages(p)) values[stageKey(s.id)] = view?.[stageKey(s.id)] ?? defaultValue(s)
    if (p.has_dates) for (const w of ['plan', 'actual'] as const) values[phaseKey(p.id, w)] = view?.[phaseKey(p.id, w)] ?? null
  }
  return { ...values, ...states, kg_over: kgOver }
}

function mapAssemblyRow(a: { id: number; assembly_mark: string } & Meta & RowProgress, config: PhaseDef[]) {
  return {
    assembly_id: a.id,
    mark: a.assembly_mark,
    weight_kg: a.weight_kg != null ? Number(a.weight_kg) : null,
    qty: a.qty != null ? Number(a.qty) : null,
    ...progressOut(buildView(a.stage_progress, a.phase_dates), a.qty, a.weight_kg, config),
  }
}

// The view after a write: what was read, with every defined written field on top.
function mergeView(current: ProgressView | null, fields: Record<string, unknown>): ProgressView {
  const out: ProgressView = { ...(current ?? {}) }
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) out[k] = v
  return out
}

// A DTO's `stage:<id>` / `phase:<id>:plan|actual` keys → validated, clamped values.
// Only ACTIVE stages (of active phases) and the dates of phases that have them are
// accepted; a project with no phases can't take progress yet. `lenient` (bulk): a
// kg value on a mark with no weight is skipped (`noWeight`) instead of refused.
function configFieldsOf(dtoIn: object, config: PhaseDef[], meta: { qty: unknown; weightKg: unknown }): { fields: Record<string, unknown> } {
  const dto = dtoIn as Record<string, unknown>
  const keys = Object.keys(dto).filter(k => dto[k] !== undefined && (isStageField(k) || isPhaseField(k)))
  const fields: Record<string, unknown> = {}
  if (!keys.length) return { fields }
  const activeP = config.filter(p => p.active)
  if (!activeP.some(p => activeStages(p).length)) throw new BadRequestException(NO_STAGES_MESSAGE)
  const q = effectiveQty(meta.qty)
  const w = meta.weightKg != null ? Number(meta.weightKg) : 0
  for (const k of keys) {
    const v = dto[k]
    const stageId = stageIdOf(k)
    if (stageId != null) {
      const stage = activeP.flatMap(p => activeStages(p)).find(s => s.id === stageId)
      if (!stage) throw new BadRequestException('Unknown stage')
      if (stage.input_type === 'status') {
        if (typeof v !== 'string' || !stage.status_values.includes(v)) throw new BadRequestException(`${stage.name}: pick one of the listed values`)
        fields[k] = v
        continue
      }
      const n = Number(v)
      if (v === null || v === '' || !Number.isFinite(n)) throw new BadRequestException(`${stage.name}: enter a number`)
      if (stage.input_type === 'pct') fields[k] = clampPct(n)
      else if (stage.input_type === 'pcs') fields[k] = clampPcs(n, q)
      // A mark with no weight yet takes the raw kg (its % waits for the BOM weight);
      // with a weight the value is capped at it.
      else {
        if (n > MAX_KG) throw new BadRequestException(`${stage.name}: ${KG_TOO_BIG_MESSAGE}`)
        fields[k] = w > 0 ? clampKg(n, w) : Math.round(Math.max(0, n) * 1000) / 1000
      }
      continue
    }
    const ph = phaseFieldOf(k)!
    const phase = activeP.find(p => p.id === ph.phaseId)
    if (!phase || !phase.has_dates) throw new BadRequestException('Unknown phase date')
    if (v === null) { fields[k] = null; continue }
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v))
    const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null
    if (!m || !d || d.getUTCMonth() !== +m[2] - 1) throw new BadRequestException(`${phase.name}: not a valid date`)
    fields[k] = d
  }
  return { fields }
}

// A tab opened before progress stages shipped still sends `cut`, `loaded_pcs`,
// `payment_status`, `plan_load_date`…; refuse loudly instead of answering 200
// with nothing saved.
function assertNoLegacyKeys(dto: object): void {
  const d = dto as Record<string, unknown>
  if ([...FAB_STAGES, ...LEGACY_FIXED_KEYS].some(k => d[k] !== undefined)) {
    throw new BadRequestException('This page is out of date — please reload it and enter the progress again.')
  }
}

// count defaults to the mark's full effective qty — used for the
// `unmatched` bucket, where there's no BIM instance count to report instead.
function toPositionMark(row: ReturnType<typeof mapAssemblyRow>, count?: number) {
  return {
    assembly_id: row.assembly_id,
    mark: row.mark,
    count: count ?? effectiveQty(row.qty),
    phase_pct: row.phase_pct as Record<number, number | null> | null,
    status: row.status as ProgressStatus | null,
    status_phase_id: row.status_phase_id,
    shade: row.shade as ProgressShade | null,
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
    phase_pct: null as Record<number, number | null> | null,
    status: null as ProgressStatus | null,
    status_phase_id: null as number | null,
    shade: null as ProgressShade | null,
  }
}

export interface PlanDateBucket {
  date: string // YYYY-MM-DD — the shared plan-finish date value for this row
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
// Per assembly (only counted if its plan date for this phase is set at all):
//   not_started — no progress on this phase yet (its % is 0 or waits for a weight)
//   on_time     — started, and (done with actual date on/before plan) OR
//                 (not done and today is still on/before plan)
//   delay       — started, and (done but actual date after plan) OR
//                 (not done and today is already past plan)
// A started-but-undated completion (100% with no actual date entered) falls
// back to comparing today against plan, same as "not done" — the best
// available signal when nobody recorded exactly when it finished.
function computePlanBreakdown(rows: WithProgress[], phaseId: number): PlanDateBucket[] {
  const today = new Date()
  const byDate = new Map<string, { total: number; not_started: number; on_time: number; delay: number }>()
  for (const r of rows) {
    const planDate = r.view?.[phaseKey(phaseId, 'plan')]
    if (!(planDate instanceof Date)) continue
    const actualRaw = r.view?.[phaseKey(phaseId, 'actual')]
    const actualDate = actualRaw instanceof Date ? actualRaw : null
    const started = (r.states.phase_pct[phaseId] ?? 0) > 0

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

export interface PhaseRollup {
  phase_id: number
  pct: number
  // kg stored on marks with no weight yet (waiting for the BOM weight), summed over this rollup's marks
  // incl. BIM placeholder marks. Only kg-type phases, only when > 0; by_stage lets the UI name the kg stage.
  held_kg?: number
  held_by_stage?: { stage_id: number; kg: number }[]
  basis: 'pcs' | 'weight'
  plan_breakdown?: PlanDateBucket[] // only phases with dates
}

// Rollup per live phase: Σ(basis × mark %) / Σ basis, basis = pieces when every
// active stage of the phase is pcs (whole-number %, Σ pcs / Σ qty like the old
// Load / Erect %), otherwise weight_kg (2dp; null weight = 0, so a kg stage on
// a mark with no weight adds nothing). `combined_pct` = equal average of the
// phases with plan / actual dates on (null when none).
type RollupRow = { weight_kg: unknown; qty: unknown } & WithProgress
function rollup(rows: RollupRow[], config: PhaseDef[], heldRows: RollupRow[] = rows) {
  let totalWeight = 0
  let totalQty = 0
  const livePhases = config.filter(p => p.active && activeStages(p).length)
  const num = new Map<number, number>(livePhases.map(p => [p.id, 0]))
  const den = new Map<number, number>(livePhases.map(p => [p.id, 0]))
  const buckets = { notstart: 0, in_progress: 0, done: 0 }
  for (const r of rows) {
    const w = r.weight_kg != null ? Number(r.weight_kg) : 0
    totalWeight += w
    const q = effectiveQty(r.qty)
    totalQty += q
    const meta = { qty: r.qty, weightKg: r.weight_kg }
    for (const p of livePhases) {
      const byPcs = phaseBasisIsPcs(p)
      const basis = byPcs ? q : w
      // pcs: the exact share (no 2dp rounding of the mark's own %), so Σ pcs / Σ qty stays exact
      const pct = byPcs ? phaseFraction(p.stages, r.view, meta) * 100 : r.states.phase_pct[p.id] ?? 0
      num.set(p.id, num.get(p.id)! + basis * pct)
      den.set(p.id, den.get(p.id)! + basis)
    }
    if (r.states.status === 'done') buckets.done++
    else if (r.states.status === 'notstart') buckets.notstart++
    else buckets.in_progress++
  }
  // Marks whose stored kg on some kg stage is above their weight (the weight arrived / changed after entry).
  let kgOverCount = 0
  const held = new Map<number, Map<number, number>>() // phase id -> stage id -> kg
  for (const r of rows) {
    const w = r.weight_kg != null ? Number(r.weight_kg) : 0
    if (w > 0 && livePhases.some(p => activeStages(p).some(s => s.input_type === 'kg' && Number(r.view?.[stageKey(s.id)] ?? 0) > w))) kgOverCount++
  }
  for (const r of heldRows) {
    if ((r.weight_kg != null ? Number(r.weight_kg) : 0) > 0) continue
    for (const p of livePhases) for (const s of activeStages(p)) {
      if (s.input_type !== 'kg') continue
      const kg = Number(r.view?.[stageKey(s.id)] ?? 0)
      if (kg > 0) { const m = held.get(p.id) ?? new Map<number, number>(); m.set(s.id, (m.get(s.id) ?? 0) + kg); held.set(p.id, m) }
    }
  }
  const phases: PhaseRollup[] = livePhases.map(p => {
    const byPcs = phaseBasisIsPcs(p)
    const hm = held.get(p.id)
    const byStage = hm ? [...hm.entries()].map(([stage_id, kg]) => ({ stage_id, kg: Math.round(kg * 1000) / 1000 })) : []
    const raw = den.get(p.id)! > 0 ? num.get(p.id)! / den.get(p.id)! : 0
    return {
      phase_id: p.id,
      pct: byPcs ? Math.round(raw) : Math.round(raw * 100) / 100,
      basis: byPcs ? 'pcs' as const : 'weight' as const,
      ...(byStage.length ? { held_kg: Math.round(byStage.reduce((a, b) => a + b.kg, 0) * 1000) / 1000, held_by_stage: byStage } : {}),
      // Scoped to whatever `rows` this call received — a per-zone call gets a
      // zone-scoped breakdown, the project-wide call (getOverview's `total`)
      // gets a project-wide one, automatically, same as every field here.
      ...(p.has_dates ? { plan_breakdown: computePlanBreakdown(rows, p.id) } : {}),
    }
  })
  return {
    assembly_count: rows.length,
    total_weight_kg: totalWeight,
    total_qty: totalQty,
    kg_over_count: kgOverCount,
    phases,
    combined_pct: combinedOf(livePhases.filter(p => p.has_dates).map(p => phases.find(x => x.phase_id === p.id)!.pct)),
    buckets,
  }
}

const combinedOf = (pcts: number[]): number | null =>
  pcts.length ? Math.round((pcts.reduce((a, b) => a + b, 0) / pcts.length) * 100) / 100 : null

const SCHEDULE_MS_PER_DAY = 86400000

export interface PhaseSchedule {
  phase_id: number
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
  // One entry per active phase with dates, in phase order.
  phases: PhaseSchedule[]
  // Equal average of every active phase with plan / actual dates on
  // — mirrors the client's own "Progress Overall" sheet ((Fab% × 0.5) + (Erection% × 0.5)
  // for Standard). Plan is null unless EVERY one of those phases has a valid window.
  combined_plan_pct: number | null
  combined_actual_pct: number
}

// One phase's schedule window, approximated from the SPREAD of its own
// per-assembly plan-finish dates (min → max) rather than a true start date
// — a phase has no matching "start" field per assembly, and backfilling one
// retroactively for every existing assembly isn't realistic. This mirrors
// the already-accepted approximation for computePlanBreakdown's own dates:
// good enough for a schedule-health glance, not a substitute for a real
// start-date field if the team decides they need one later.
function computePhaseSchedule(phaseId: number, planDates: (Date | null)[], actualPct: number): PhaseSchedule {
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
    phase_id: phaseId,
    window_start: windowStart ? windowStart.toISOString().slice(0, 10) : null,
    window_end: windowEnd ? windowEnd.toISOString().slice(0, 10) : null,
    total_days: totalDays,
    elapsed_days: elapsedDays,
    plan_pct: planPct,
    actual_pct: actualPct,
  }
}

// Project-wide schedule position vs actual, feeding the Overview tab's
// Plan-vs-Actual card. Each dated phase gets its OWN window (see
// computePhaseSchedule) — phases are not the same span in reality (erection
// starts once enough of fabrication is done), so sharing one window would
// misrepresent them all. project_zone.target_start/end is a DIFFERENT, already
// whole-zone concept used only by the per-zone delay-detection badge
// (computeDelayInfo) — deliberately not reused here.
function computeScheduleProgress(
  rows: WithProgress[],
  config: PhaseDef[],
  rolled: PhaseRollup[],
): ScheduleProgress {
  const dated = config.filter(p => p.active && activeStages(p).length && p.has_dates)
  const phases = dated.map(p => computePhaseSchedule(
    p.id,
    rows.map(r => { const d = r.view?.[phaseKey(p.id, 'plan')]; return d instanceof Date ? d : null }),
    rolled.find(x => x.phase_id === p.id)?.pct ?? 0,
  ))
  const counted = phases // every phase with dates
  const plans = counted.map(ps => ps.plan_pct)
  const combinedPlan = counted.length && plans.every((v): v is number => v !== null) ? combinedOf(plans) : null
  return { phases, combined_plan_pct: combinedPlan, combined_actual_pct: combinedOf(counted.map(ps => ps.actual_pct)) ?? 0 }
}
