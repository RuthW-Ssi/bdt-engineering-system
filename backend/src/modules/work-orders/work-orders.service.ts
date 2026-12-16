import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common'
import { Prisma, WoEventType, WoStatus } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { MailMessageService } from '../mail/mail-message.service'
import { actualsTracking, parseActualDates, parseMarkFinish } from '../../common/actual-dates'
import { WorkOrderAutoCreateService } from './wo-auto-create.service'
import { MarkAliasService, formerMarksOf, type FormerMarksAssembly } from '../mark-rename/mark-alias.service'
import { followRenames, partRenameChain } from '../mark-rename/mark-alias'
import { planPartRepoint } from '../mark-rename/part-repoint'
import { BomLineageService } from '../mark-rename/bom-lineage.service'
import { isUnchanged, markDiff, partLine, snapshot } from '../bom-upload/mark-rev'
import { AcceptVersionDto } from './dto/accept-version.dto'
import { CancelWoDto, WoActualsDto, WoDoneDto } from './dto/wo-transition.dto'
import { RemoveMarkDto } from './dto/remove-mark.dto'
import { UpdateConsumeDto } from './dto/update-consume.dto'
import { UpdatePartsDto } from './dto/update-parts.dto'
import { UpdateMarkProgressDto } from './dto/update-mark-progress.dto'
import { fmtBkk } from '../../common/history-format'
import { KitGateService, type ReleaseGateOutcome } from '../part-production/kit-gate.service'
import type { JwtPayload } from '../auth/auth.service'
import { diffProgress, toNum, EDITABLE_PROGRESS_FIELDS, FIELD_LABEL, type EditableProgressField, type BomRevChange, type FinishChange, type MarkNameChange, type ProgressChange } from './progress-changes'

/**
 * WO list default sort tiebreak (T-WO.09): active work first, terminal last.
 * Primary sort is plan_start asc (nulls last); this is the secondary key.
 */
export const WO_STATUS_PRIORITY: Record<WoStatus, number> = {
  ON_HOLD: 0,
  IN_PROGRESS: 1,
  PAUSED: 2,
  RELEASED: 3,
  NOT_STARTED: 4,
  DONE: 5,
  CANCELLED: 6,
}

/**
 * Every status-machine action, including 'done'/'cancel' — kept here (not just in
 * TransitionAction) so WO_ACTIONS / allowedActionsFrom() remain the single source
 * of truth for "what statuses can reach what" across ALL actions, even though
 * 'done'/'cancel' are executed by their own dedicated methods below (their bodies
 * are per-mark arrays, not the simple {reason}/{notes} shape transition() takes).
 */
export type WoAction = 'release' | 'start' | 'pause' | 'resume' | 'done' | 'cancel' | 'hold'

/** The subset transition() itself actually executes — see WoAction's doc comment. */
export type TransitionAction = Exclude<WoAction, 'done' | 'cancel'>

interface WoActionSpec {
  from: WoStatus[]
  to: WoStatus
  event?: WoEventType // release has no event (sets released_at/by only)
}

/**
 * T-WO.05 status state machine. `from` lists the statuses the action is valid in.
 * 'hold' (multi-mark redesign, 2026-09-17): manual only now — factory admin/manager
 * action, no longer auto-triggered by BOM uploads (see the deleted
 * applyBomChangeHolds()). 'resume' FROM ON_HOLD (restoring pre_hold_status) is
 * handled by resume()'s own branch, not by this table — its target status is
 * dynamic (whatever pre_hold_status was), unlike every other action's fixed `to`.
 */
export const WO_ACTIONS: Record<WoAction, WoActionSpec> = {
  release: { from: ['NOT_STARTED'], to: 'RELEASED' },
  start: { from: ['RELEASED'], to: 'IN_PROGRESS', event: 'START' },
  pause: { from: ['IN_PROGRESS'], to: 'PAUSED', event: 'PAUSE' },
  resume: { from: ['PAUSED'], to: 'IN_PROGRESS', event: 'RESUME' },
  done: { from: ['IN_PROGRESS', 'PAUSED'], to: 'DONE', event: 'DONE' },
  cancel: { from: ['NOT_STARTED', 'RELEASED', 'IN_PROGRESS', 'PAUSED', 'ON_HOLD'], to: 'CANCELLED', event: 'CANCEL' },
  hold: { from: ['NOT_STARTED', 'RELEASED', 'IN_PROGRESS', 'PAUSED'], to: 'ON_HOLD', event: 'HOLD' },
}

/** Action names valid from a given status — surfaced in the 409 body as allowed_next. */
export function allowedActionsFrom(status: WoStatus): WoAction[] {
  const base = (Object.keys(WO_ACTIONS) as WoAction[]).filter((a) => WO_ACTIONS[a].from.includes(status))
  // resume-from-ON_HOLD isn't in WO_ACTIONS (see its doc comment above) — add it
  // back in here so a 409 on some OTHER action from ON_HOLD still truthfully
  // reports that 'resume' (the unhold path) is available.
  if (status === 'ON_HOLD' && !base.includes('resume')) return [...base, 'resume']
  return base
}

// List view: current (non-removed) marks only — is_outdated / assembly_marks /
// qty rollups all reflect "what's actually still being produced on this WO".
const WO_LIST_INCLUDE = {
  manufacturing_order: {
    select: {
      id: true,
      mo_code: true,
      status: true,
      primary_mark_prefix_code: true,
      primary_mark_prefix: true,
    },
  },
  mrp_workcenter: { select: { id: true, code: true, name: true, machine: true } },
  subcontractor: { select: { id: true, code: true, name: true } },
  marks: {
    where: { removed_at: null },
    include: { bom_assembly: { include: { dispatch: { include: { project: true, zone: true, sub_zone: true } } } } },
  },
} satisfies Prisma.work_orderInclude

/**
 * Structural shape shared by `compareAssemblyToLatest()` / `classifyAssemblyDelta()` /
 * `specOf()` — anything with these fields can be compared, whether it's a mark's own
 * snapshotted `bom_assembly` or a candidate "currently ACTIVE row" fetched separately
 * (single lookup or batched).
 */
type BomAssemblyLike = {
  id: number
  dispatch_id: number
  assembly_mark: string
  qty: Prisma.Decimal | number | null
  name?: string | null
  weight_kg: Prisma.Decimal | null
  surface_area_m2: Prisma.Decimal | null
  length_mm: Prisma.Decimal | null
  width_mm: Prisma.Decimal | null
  height_mm: Prisma.Decimal | null
  attributes: Prisma.JsonValue
  // Per-mark BOM rev (2026-10-26). Rows from before the feature: rev 0, rev_source null.
  rev?: number
  rev_source?: string | null
}

export interface EnrichedActivity {
  name: string; measure: string | null; per_minute: number | null; formula_code: string | null
  tools: { id: number; code: string; name: string; qty: number }[]
  consumables: { resource_id: number; code: string; name: string; formula_id?: number | null; formula_name?: string | null; formula_unit?: string | null; consume_rate?: number | null; consume_unit?: string | null }[] | null
  labors: { skill: string; qty: number; level?: string | null }[] | null
}

export interface DurationBreakdownRow {
  name: string; kind: string; formula_code: string | null
  dimension_label: string; dimension_value: number | null
  per_minute: number | null; minutes: number; is_setup: boolean
}

// Operation-level — no duration_breakdown here any more (multi-mark redesign):
// "how many minutes did this activity contribute" now depends on WHICH mark
// (each has its own bom dimensions), so it moved onto each mark entry in
// findOne()'s `marks[]` instead of living once at the WO level.
export interface SourceRoutingOp {
  id: number; op_code: string; name: string; time_mode: string
  time_cycle: unknown; time_cycle_manual: unknown; formula_expr: string | null
  op_type: { id: number; key: string; label: string; color: string } | null
  activities: EnrichedActivity[]
}

/**
 * Status change only if the WO is still in the status the caller checked
 * (2026-11-04): two people pressing Done and Cancel at the same moment would
 * both pass the from-status check — the second now gets a 409 instead of
 * silently overwriting the first and adding a second event.
 */
async function claimStatus(tx: Prisma.TransactionClient, id: number, from: WoStatus, data: Prisma.work_orderUpdateManyMutationInput) {
  const { count } = await tx.work_order.updateMany({ where: { id, status: from }, data })
  if (count === 0) {
    throw new ConflictException({ message: 'สถานะ WO นี้เพิ่งถูกเปลี่ยนโดยคนอื่น — เปิดหน้าใหม่แล้วลองอีกครั้ง', code: 'STALE_STATUS' })
  }
}

@Injectable()
export class WorkOrdersService {
  private readonly logger = new Logger(WorkOrdersService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly woAutoCreate: WorkOrderAutoCreateService,
    private readonly mail: MailMessageService,
    // mark/part renamed in the BOM (2026-10-21) — leaf module, no cycle
    private readonly alias: MarkAliasService = new MarkAliasService(prisma),
    // MO follows the BOM (2026-11-26): the row that replaced a superseded row — leaf, no cycle
    private readonly lineage: BomLineageService = new BomLineageService(),
    // Part Production P2 WO release kit gate (PartProductionModule, no cycle). Absent → no gate (unit specs).
    @Optional() private readonly kitGate?: KitGateService,
  ) {}

  // ── List (filter status | mo_id | work_center_id | mark_prefix_code · search wo_code) ──
  async findAll(opts: {
    status?: WoStatus
    mo_id?: number
    work_center_id?: number
    mark_prefix_code?: string
    search?: string
    assembly_mark?: string
    project_id?: number
    zone_id?: number
  }) {
    // Sprint 24 (progress page WO panel): the assembly filter goes through
    // mark + dispatch scope, NOT raw bom_assembly_id — accept-new-version
    // re-points that FK per mark, so an id filter would silently miss WOs
    // already advanced to a newer bom_assembly row for the same physical mark
    // (same reasoning as loadCancelSiblings).
    const assemblyScope: Prisma.bom_assemblyWhereInput | null =
      opts.assembly_mark || opts.project_id || opts.zone_id
        ? {
            ...(opts.assembly_mark ? { assembly_mark: opts.assembly_mark } : {}),
            ...(opts.project_id || opts.zone_id
              ? {
                  dispatch: {
                    ...(opts.project_id ? { project_id: opts.project_id } : {}),
                    ...(opts.zone_id ? { zone_id: opts.zone_id } : {}),
                  },
                }
              : {}),
          }
        : null

    const where: Prisma.work_orderWhereInput = {
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.mo_id ? { mo_id: opts.mo_id } : {}),
      ...(opts.work_center_id ? { work_center_id: opts.work_center_id } : {}),
      ...(opts.mark_prefix_code
        ? { manufacturing_order: { primary_mark_prefix_code: opts.mark_prefix_code } }
        : {}),
      ...(opts.search ? { wo_code: { contains: opts.search, mode: 'insensitive' } } : {}),
      ...(assemblyScope ? { marks: { some: { removed_at: null, bom_assembly: assemblyScope } } } : {}),
    }

    const rows = await this.prisma.work_order.findMany({
      where,
      include: WO_LIST_INCLUDE,
    })

    const outdatedWoIds = await this.computeOutdatedWoIds(rows)
    const mapped = rows.map((r) => this.toListRow(r, outdatedWoIds.has(r.id)))
    // Default sort: plan_start asc (nulls last), then status priority (T-WO.09).
    return mapped.sort((a, b) => {
      const ax = a.plan_start ? a.plan_start.getTime() : Number.POSITIVE_INFINITY
      const bx = b.plan_start ? b.plan_start.getTime() : Number.POSITIVE_INFINITY
      if (ax !== bx) return ax - bx
      return WO_STATUS_PRIORITY[a.status] - WO_STATUS_PRIORITY[b.status]
    })
  }

  /** Older names of each mark (2026-10-21) — shown under the mark and used by
   *  the WO Visual tab to fall back to their Drawings. See formerMarksOf. */
  async formerMarks(assemblies: FormerMarksAssembly[]): Promise<Map<number, string[]>> {
    return formerMarksOf(this.alias, assemblies)
  }


  // ── Detail (+ per-mark snapshot dispatch/bom-version status + routing op activities) ──
  async findOne(id: number) {
    const wo = await this.prisma.work_order.findUnique({
      where: { id },
      include: {
        manufacturing_order: {
          select: { id: true, mo_code: true, revision: true, status: true, primary_mark_prefix_code: true, primary_mark_prefix: true },
        },
        mrp_workcenter: { select: { id: true, code: true, name: true, machine: true } },
        subcontractor: { select: { id: true, code: true, name: true } },
        marks: {
          orderBy: { id: 'asc' },
          include: { bom_assembly: { include: { dispatch: { include: { project: true, zone: true, sub_zone: true } } } } },
        },
      },
    })
    if (!wo) throw new NotFoundException(`WO ${id} not found`)

    // Per-mark: snapshot dispatch (soft ref) + BOM-version status (multi-mark
    // redesign — a WO no longer has ONE snapshot dispatch, each mark has its
    // own). Removed marks keep their snapshot_dispatch (history) but skip the
    // version-status comparison (nothing actionable once removed).
    const former = await this.formerMarks(wo.marks.map((m) => m.bom_assembly))
    const marks = await Promise.all(
      wo.marks.map(async (m) => {
        const snapshotDispatch = await this.prisma.bom_dispatch.findUnique({
          where: { id: m.bom_dispatch_id_snapshot },
          include: { project: true, zone: true, sub_zone: true },
        })
        const bom_version_status = m.removed_at ? null : await this.markVersionStatus(m)
        return {
          id: m.id,
          bom_assembly_id: m.bom_assembly_id,
          bom_assembly: m.bom_assembly,
          former_marks: former.get(m.bom_assembly_id) ?? [],
          bom_dispatch_id_snapshot: m.bom_dispatch_id_snapshot,
          snapshot_dispatch: snapshotDispatch,
          qty_planned: m.qty_planned,
          qty_not_started: m.qty_not_started,
          qty_in_progress: m.qty_in_progress,
          qty_done: m.qty_done,
          qty_qc_passed: m.qty_qc_passed,
          qty_rework: m.qty_rework,
          qty_renew: m.qty_renew,
          removed_at: m.removed_at,
          removed_by: m.removed_by,
          removed_reason: m.removed_reason,
          actual_finish: m.actual_finish, // per-mark finish date (2026-10-14)
          created_at: m.created_at,
          created_by: m.created_by,
          bom_version_status,
          duration_breakdown: [] as DurationBreakdownRow[], // filled in below once activities are resolved
        }
      }),
    )
    const marksById = new Map(marks.map((m) => [m.id, m]))

    // source_routing_op_id is a soft ref — fetch activities_snapshot + resolve machine/tool names.
    let source_routing_op: SourceRoutingOp | null = null
    if (wo.source_routing_op_id) {
      const op = await this.prisma.mrp_routing_workcenter.findUnique({
        where: { id: wo.source_routing_op_id },
        select: {
          id: true, op_code: true, name: true,
          time_mode: true, time_cycle: true, time_cycle_manual: true, formula_expr: true,
          activities_snapshot: true,
          op_type: { select: { id: true, key: true, label: true, color: true } },
          operation_template: {
            select: {
              activities: {
                select: {
                  id: true, name: true, measure: true, per_minute: true,
                  source_activity_id: true,
                  tools: { select: { resource_id: true, qty: true } },
                  skills: { select: { skill: true, qty: true, level: true } },
                },
              },
            },
          },
        },
      })
      if (op) {
        type RawTool = { id: number; qty: number } | number
        type RawAct = {
          name: string; measure: string | null; per_minute: number | null
          formula_code: string | null; source_activity_id?: number | null
          tool_ids: RawTool[] | null
          labors: { skill: string; qty: number; level?: string | null }[] | null
          consumables: { resource_id: number; code: string; name: string }[] | null
        }

        // Priority: 1) per-WO snapshot in op_attributes  2) live operation_template.activities  3) stale activities_snapshot
        const woAttr = wo.op_attributes as any
        const woSnap: RawAct[] | null = Array.isArray(woAttr?.activities) && woAttr.activities.length > 0 ? woAttr.activities : null

        const liveActivities = op.operation_template?.activities ?? []
        const acts: RawAct[] = woSnap
          ? woSnap
          : liveActivities.length > 0
          ? liveActivities.map(a => ({
              name: a.name,
              measure: a.measure ?? null,
              per_minute: a.per_minute != null ? Number(a.per_minute) : null,
              formula_code: null,
              source_activity_id: a.source_activity_id ?? null,
              tool_ids: a.tools.map(t => ({ id: t.resource_id, qty: t.qty })),
              labors: a.skills.map(s => ({ skill: s.skill, qty: s.qty, level: s.level ?? null })),
              consumables: [],
            }))
          : (Array.isArray(op.activities_snapshot) ? (op.activities_snapshot as RawAct[]) : [])

        const toolIdOf = (t: RawTool): number | null => typeof t === 'number' ? t : (t.id ?? null)
        const toolQtyOf = (t: RawTool): number => typeof t === 'number' ? 1 : (t.qty ?? 1)

        const toolIds = [...new Set(acts.flatMap(a => (a.tool_ids ?? []).map(toolIdOf).filter((x): x is number => x != null)))]
        const resources = toolIds.length > 0
          ? await this.prisma.equipment_resource.findMany({
              where: { id: { in: toolIds } },
              select: { id: true, code: true, name: true },
            })
          : []
        const resMap = new Map(resources.map(r => [r.id, r]))

        // Fetch activity time data for duration breakdown
        const sourceActivityIds = [...new Set(acts.map(a => a.source_activity_id).filter((x): x is number => x != null))]
        const activityRows = sourceActivityIds.length > 0
          ? await this.prisma.activity.findMany({
              where: { id: { in: sourceActivityIds } },
              select: { id: true, formula_code: true, per_minute: true, duration_min: true, kind: true },
            })
          : []
        const actMap = new Map(activityRows.map(a => [a.id, a]))

        // Fetch live consumables from activity_consume (snapshot may have been saved with empty consumables)
        const consumeRows = sourceActivityIds.length > 0
          ? await this.prisma.activity_consume.findMany({
              where: { activity_id: { in: sourceActivityIds } },
              include: {
                material: { select: { id: true, default_code: true, name: true } },
                formula: { select: { id: true, name: true, expr: true, result_unit: true } },
              },
            })
          : []
        const consumeMap = new Map<number, { resource_id: number; code: string; name: string; formula_id: number | null; formula_name: string | null; formula_expr: string | null; result_unit: string | null }[]>()
        for (const row of consumeRows) {
          const list = consumeMap.get(row.activity_id) ?? []
          list.push({
            resource_id: row.material_id,
            code: row.material.default_code,
            name: row.material.name,
            formula_id: row.formula?.id ?? null,
            formula_name: row.formula?.name ?? null,
            formula_expr: row.formula?.expr ?? null,
            result_unit: row.formula?.result_unit ?? null,
          })
          consumeMap.set(row.activity_id, list)
        }

        const activities = acts.map(a => ({
          name: a.name, measure: a.measure, per_minute: a.per_minute, formula_code: a.formula_code,
          tools: (a.tool_ids ?? []).flatMap(t => {
            const id = toolIdOf(t)
            if (id == null) return []
            return [{ ...(resMap.get(id) ?? { id, code: '', name: '' }), qty: toolQtyOf(t) }]
          }),
          consumables: a.source_activity_id ? (consumeMap.get(a.source_activity_id) ?? []) : (a.consumables ?? []),
          labors: a.labors ?? null,
        }))

        // Duration breakdown — one array PER MARK now (each mark has its own bom
        // dimensions), same per-activity formula-code branching as before.
        const buildBreakdown = (bom: { length_mm: unknown; surface_area_m2: unknown; width_mm: unknown }): DurationBreakdownRow[] => {
          const lengthMm = Number(bom.length_mm ?? 0)
          const areaSqM = Number(bom.surface_area_m2 ?? 0)
          const widthMm = Number(bom.width_mm ?? 0)

          return acts.map(a => {
            const srcId = a.source_activity_id
            const act = srcId ? actMap.get(srcId) : null
            const formulaCode = act?.formula_code ?? null
            const rate = Number(act?.per_minute ?? 0)
            const fixedMin = Number(act?.duration_min ?? 0)
            const kind = act?.kind ?? 'run'

            if (kind === 'setup') {
              return { name: a.name, kind, formula_code: formulaCode, dimension_label: 'fixed', dimension_value: null, per_minute: rate, minutes: fixedMin, is_setup: true }
            }

            switch (formulaCode) {
              case 'weld_length_mm': case 'cut_length_mm': case 'edge_length_mm': case 'bevel_length_mm':
                return { name: a.name, kind, formula_code: formulaCode, dimension_label: `length = ${lengthMm} mm`, dimension_value: lengthMm, per_minute: rate, minutes: rate > 0 ? Math.round(lengthMm / rate * 10) / 10 : fixedMin, is_setup: false }
              case 'product_area': case 'sumNet_surface_area':
                return { name: a.name, kind, formula_code: formulaCode, dimension_label: `area = ${areaSqM} m²`, dimension_value: areaSqM, per_minute: rate, minutes: rate > 0 ? Math.round(areaSqM / rate * 10) / 10 : fixedMin, is_setup: false }
              case 'product_perimeter': {
                const perimM = (2 * lengthMm + 2 * widthMm) / 1000
                return { name: a.name, kind, formula_code: formulaCode, dimension_label: `perimeter = ${Math.round(perimM * 10) / 10} m`, dimension_value: perimM, per_minute: rate, minutes: rate > 0 ? Math.round(perimM / rate * 10) / 10 : fixedMin, is_setup: false }
              }
              default:
                return { name: a.name, kind, formula_code: formulaCode, dimension_label: 'fixed', dimension_value: null, per_minute: rate, minutes: fixedMin, is_setup: false }
            }
          })
        }

        for (const m of wo.marks) {
          const entry = marksById.get(m.id)
          if (entry) entry.duration_breakdown = buildBreakdown(m.bom_assembly)
        }

        source_routing_op = {
          id: op.id, op_code: op.op_code, name: op.name,
          time_mode: op.time_mode,
          time_cycle: op.time_cycle,
          time_cycle_manual: op.time_cycle_manual,
          formula_expr: op.formula_expr,
          op_type: op.op_type ?? null,
          activities,
        }
      }
    }

    const consumes = await this.prisma.work_order_consume.findMany({
      where: { work_order_id: id },
      orderBy: { id: 'asc' },
      include: { material: { select: { id: true, default_code: true, name: true } } },
    })

    const parts = await this.prisma.work_order_part.findMany({
      where: { work_order_id: id },
      orderBy: { id: 'asc' },
      include: {
        bom_assembly_part: {
          include: {
            part: { select: { id: true, part_mark: true, profile: true, grade: true, weight_kg: true } },
            assembly: { select: { id: true, assembly_mark: true } }, // which mark this part belongs to — grouping in the UI
          },
        },
      },
    })

    return {
      ...wo,
      marks,
      mark_prefix: wo.manufacturing_order.primary_mark_prefix,
      source_routing_op,
      consumes,
      parts,
    }
  }

  // ── Event log (newest first) ────────────────────────────────────────────────
  async getEvents(id: number) {
    await this.requireWo(id)
    return this.prisma.work_order_event.findMany({
      where: { work_order_id: id },
      orderBy: { recorded_at: 'desc' },
    })
  }

  // ── Status transitions (T-WO.05) — release / start / pause / hold / resume(-from-pause) ──
  async transition(
    id: number,
    action: TransitionAction,
    body: { reason?: string; notes?: string; kit_override_reason?: string },
    userName: string,
    actor?: Pick<JwtPayload, 'sub' | 'role'>,
  ) {
    const wo = await this.requireWo(id)
    const spec = WO_ACTIONS[action]

    if (!spec.from.includes(wo.status)) {
      // 409 with the actions actually available from the current status.
      throw new ConflictException({
        message: `Cannot ${action} a work order in status ${wo.status}`,
        current_status: wo.status,
        allowed_next: allowedActionsFrom(wo.status),
      })
    }

    const data: Prisma.work_orderUpdateManyMutationInput = { status: spec.to, updated_by: userName }
    const now = new Date()
    // 'start' no longer stamps actual_start (2026-10-01) — actuals are user-typed at Done.
    if (action === 'release') {
      data.released_at = now
      data.released_by = userName
    } else if (action === 'hold') {
      // Manual hold (multi-mark redesign, 2026-09-17) — factory admin/manager
      // action only, never auto-triggered by BOM uploads any more. Captures the
      // WO's current status so resume() can restore it.
      data.pre_hold_status = wo.status
    }

    let kitGate: ReleaseGateOutcome | null = null
    await this.prisma.$transaction(async (tx) => {
      // Part Production kit gate (P2): runs before the status claim; OFF → null and nothing written; BLOCK → 409/403.
      if (action === 'release' && this.kitGate) {
        kitGate = await this.kitGate.checkRelease(tx, id, { override_reason: body.kit_override_reason, user: actor, userName })
      }
      await claimStatus(tx, id, wo.status, data)
      if (spec.event) {
        await tx.work_order_event.create({
          data: {
            work_order_id: id,
            event_type: spec.event,
            notes: body.reason ?? body.notes ?? null,
            recorded_by: userName,
          },
        })
      }
      // Seed qty_not_started = qty_planned on every non-removed mark (2026-09-23,
      // user: "หลังจากกด start ที่ wo not start ทั้งหมดจะต้องมีค่าเท่ากับ
      // quantity เพื่อเป็นค่าตั้งต้น" — once the WO actually starts, the whole
      // planned qty is "not started" until the user edits it down via the Marks
      // table). Safe to do unconditionally: 'start' only fires from RELEASED,
      // reachable only from NOT_STARTED — a WO can never re-enter RELEASED once
      // IN_PROGRESS, so this always runs exactly once per WO, before any
      // qty_not_started could have been written by done().
      // Audited (2026-10-05) as one PROGRESS_UPDATE per mark whose seed changed a value.
      if (action === 'start') {
        const marks = await tx.work_order_mark.findMany({
          where: { work_order_id: id, removed_at: null },
          select: { id: true, qty_planned: true, qty_not_started: true },
        })
        for (const m of marks) {
          const changes = diffProgress(m, { qty_not_started: m.qty_planned })
          await tx.work_order_mark.update({ where: { id: m.id }, data: { qty_not_started: m.qty_planned } })
          if (changes.length) {
            await tx.work_order_event.create({
              data: {
                work_order_id: id,
                work_order_mark_id: m.id,
                event_type: 'PROGRESS_UPDATE',
                changes: changes as unknown as Prisma.InputJsonValue,
                notes: 'Start', // tells the seed apart from a manual save in the mark's history
                recorded_by: userName,
              },
            })
          }
        }
      }
    })

    // kit_gate only when the gate ran (project mode WARN / BLOCK): OFF keeps the response exactly as before.
    if (!kitGate) return this.findOne(id)
    const g: ReleaseGateOutcome = kitGate
    return { ...(await this.findOne(id)), kit_gate: { mode: g.mode, stage: g.stage, result: g.result, shortages: g.shortages, overridden: g.overridden, override_reason: g.override_reason } }
  }

  // ── Resume (T-WO.05 + manual hold/resume) ───────────────────────────────────
  /**
   * POST /wo/:id/resume covers TWO distinct transitions depending on the WO's
   * current status:
   *   - ON_HOLD  → restores `status` from `pre_hold_status` (cleared to null),
   *     writes an UNHOLD event. Target status is dynamic (whatever the WO was
   *     doing before the manual hold), unlike every fixed-target action in
   *     WO_ACTIONS, so this can't go through transition()'s generic dispatch.
   *   - anything else (PAUSED, in practice) → delegates to the existing
   *     transition('resume', …) machinery (PAUSED → IN_PROGRESS, RESUME event) —
   *     completely unchanged operator-level pause/resume behavior.
   */
  async resume(id: number, body: { notes?: string }, userName: string) {
    const wo = await this.requireWo(id)
    if (wo.status !== 'ON_HOLD') {
      return this.transition(id, 'resume', body, userName)
    }
    if (wo.pre_hold_status == null) {
      throw new ConflictException('Work order has no prior status recorded to resume to')
    }
    const target = wo.pre_hold_status

    await this.prisma.$transaction(async (tx) => {
      await claimStatus(tx, id, 'ON_HOLD', { status: target, pre_hold_status: null, updated_by: userName })
      await tx.work_order_event.create({
        data: { work_order_id: id, event_type: 'UNHOLD', notes: body.notes ?? null, recorded_by: userName },
      })
    })

    return this.findOne(id)
  }

  /**
   * Sum of a mark's QC breakdown (qc_passed + rework + renew), treating
   * omitted fields as 0 (2026-09-23, replaces the old single qty_reusable
   * scalar). Shared by done()/cancel()/removeMark()/acceptNewVersion() — the
   * sum must never exceed the qty_done it's a breakdown of.
   */
  private qcBreakdownSum(input: { qty_qc_passed?: number | null; qty_rework?: number | null; qty_renew?: number | null }): number {
    return (input.qty_qc_passed ?? 0) + (input.qty_rework ?? 0) + (input.qty_renew ?? 0)
  }

  /**
   * The values a PROVIDED QC breakdown writes (fix wave 2026-10-05): all three
   * fields, blank = 0 — never "keep the saved value". Progress is saved per mark
   * before Done now, so QC fields can already hold values; keeping e.g. a saved
   * Rework 2 beside a new QC Passed 5 would leave the QC sum above qty_done for
   * good. Used by cancel()/removeMark()/acceptNewVersion().
   */
  private qcBreakdownWrite(input: { qty_qc_passed?: number | null; qty_rework?: number | null; qty_renew?: number | null }) {
    return { qty_qc_passed: input.qty_qc_passed ?? 0, qty_rework: input.qty_rework ?? 0, qty_renew: input.qty_renew ?? 0 }
  }

  // ── Done — per-mark array (multi-mark redesign, 2026-09-17) ─────────────────
  /**
   * `dto.marks` omitted (2026-10-05, the current frontend): no mark writes — every
   * non-removed mark's SAVED qty_qc_passed must equal qty_planned (400 otherwise).
   * `dto.marks` sent (older clients): must cover every non-removed
   * work_order_mark on the WO (400 listing whichever
   * are missing/unknown otherwise). Writes each mark's qty_done + QC breakdown
   * (qty_qc_passed/qty_rework/qty_renew, 2026-09-23), sets the WO status=DONE +
   * the user-typed actuals/timeliness (2026-10-01, see resolveActuals()), and
   * writes ONE whole-WO DONE event (work_order_mark_id null). Each mark whose
   * written values changed also gets a PROGRESS_UPDATE event with `changes`
   * (fix wave 2026-10-05), same as every other qty writer.
   */
  async done(id: number, dto: WoDoneDto, userName: string) {
    const wo = await this.prisma.work_order.findUnique({
      where: { id },
      include: { marks: { where: { removed_at: null }, include: { bom_assembly: { select: { assembly_mark: true } } } } },
    })
    if (!wo) throw new NotFoundException(`WO ${id} not found`)

    if (!WO_ACTIONS.done.from.includes(wo.status)) {
      throw new ConflictException({
        message: `Cannot done a work order in status ${wo.status}`,
        current_status: wo.status,
        allowed_next: allowedActionsFrom(wo.status),
      })
    }

    if (!dto.marks) {
      // 2026-10-05: progress is saved per mark as it's entered, so Complete
      // carries no quantities — validate what's stored instead (spec §4): the
      // same rules the per-mark PATCH enforces, then the QC gate. Saved values
      // can still break them — acceptNewVersion may lower qty_planned below an
      // existing qty_done, and skips its QC bound when qty_done is null.
      const saved = wo.marks.map((m) => ({
        m,
        planned: Number(m.qty_planned),
        v: Object.fromEntries(EDITABLE_PROGRESS_FIELDS.map((f) => [f, toNum(m[f]) ?? 0])) as Record<EditableProgressField, number>,
      }))
      // messages name the mark (users don't know row ids); fall back to the id if not loaded
      const markName = (m: { bom_assembly_id: number; bom_assembly?: { assembly_mark: string } | null }) => m.bom_assembly?.assembly_mark ?? String(m.bom_assembly_id)
      const ids = (rows: typeof saved) => rows.map((r) => markName(r.m)).join(', ')
      const overField = saved.filter(({ v, planned }) => EDITABLE_PROGRESS_FIELDS.some((f) => v[f] > planned))
      if (overField.length > 0) {
        throw new BadRequestException(`Values cannot exceed Quantity for mark(s): ${ids(overField)}`)
      }
      const overPlanned = saved.filter(({ v, planned }) => v.qty_not_started + v.qty_in_progress + v.qty_done > planned)
      if (overPlanned.length > 0) {
        throw new BadRequestException(`Not Started + In Progress + Done exceeds Quantity for mark(s): ${ids(overPlanned)}`)
      }
      const overQc = saved.filter(({ v }) => v.qty_qc_passed + v.qty_rework + v.qty_renew > v.qty_done)
      if (overQc.length > 0) {
        throw new BadRequestException(`QC Passed + Rework + Renew exceeds Done for mark(s): ${ids(overQc)}`)
      }
      const notPassed = wo.marks.filter((m) => toNum(m.qty_qc_passed) !== Number(m.qty_planned))
      if (notPassed.length > 0) {
        throw new BadRequestException(`Every mark needs QC Passed = Quantity before completing: ${notPassed.map(markName).join(', ')}`)
      }
      // Finish date per mark (2026-10-14, QA F-2) — required once QC is full.
      const noFinish = wo.marks.filter((m) => m.actual_finish == null)
      if (noFinish.length > 0) {
        throw new BadRequestException(`Every mark needs a Finish Date before completing: ${noFinish.map(markName).join(', ')}`)
      }
      const actuals = this.resolveActuals(dto, wo.plan_finish)
      await this.prisma.$transaction(async (tx) => {
        await claimStatus(tx, id, wo.status, { status: 'DONE', ...actuals, pre_hold_status: null, updated_by: userName })
        await tx.work_order_event.create({ data: { work_order_id: id, event_type: 'DONE', notes: dto.notes ?? null, recorded_by: userName } })
      })
      return this.findOne(id)
    }

    const byAssembly = new Map(dto.marks.map((m) => [m.bom_assembly_id, m]))
    const missing = wo.marks.filter((m) => !byAssembly.has(m.bom_assembly_id))
    if (missing.length > 0) {
      throw new BadRequestException(
        `Missing completion input for mark(s): ${missing.map((m) => m.bom_assembly_id).join(', ')}`,
      )
    }
    const activeAssemblyIds = new Set(wo.marks.map((m) => m.bom_assembly_id))
    const unknown = dto.marks.filter((m) => !activeAssemblyIds.has(m.bom_assembly_id))
    if (unknown.length > 0) {
      throw new BadRequestException(
        `Unknown or removed mark(s) for this WO: ${unknown.map((m) => m.bom_assembly_id).join(', ')}`,
      )
    }
    // QC breakdown (2026-09-23) can never exceed the qty_done it's a breakdown of.
    const overQc = dto.marks.filter((m) => this.qcBreakdownSum(m) > m.qty_done)
    if (overQc.length > 0) {
      throw new BadRequestException(
        `QC breakdown (qc_passed + rework + renew) exceeds qty_done for mark(s): ${overQc.map((m) => m.bom_assembly_id).join(', ')}`,
      )
    }
    // Not Started + In Progress + Done (2026-09-23) can never exceed the mark's
    // planned qty — same "sum of buckets ≤ total" shape as the QC check above,
    // one level up.
    const plannedByAssembly = new Map(wo.marks.map((m) => [m.bom_assembly_id, Number(m.qty_planned)]))
    const overPlanned = dto.marks.filter((m) => {
      const total = (m.qty_not_started ?? 0) + (m.qty_in_progress ?? 0) + m.qty_done
      return total > (plannedByAssembly.get(m.bom_assembly_id) ?? 0)
    })
    if (overPlanned.length > 0) {
      throw new BadRequestException(
        `Not Started + In Progress + Done exceeds planned qty for mark(s): ${overPlanned.map((m) => m.bom_assembly_id).join(', ')}`,
      )
    }
    const actuals = this.resolveActuals(dto, wo.plan_finish)

    await this.prisma.$transaction(async (tx) => {
      for (const m of wo.marks) {
        const input = byAssembly.get(m.bom_assembly_id)!
        // Omitted fields stay untouched (undefined); qty_done is always written.
        const written = {
          qty_not_started: input.qty_not_started ?? undefined,
          qty_in_progress: input.qty_in_progress ?? undefined,
          qty_done: input.qty_done,
          qty_qc_passed: input.qty_qc_passed ?? undefined,
          qty_rework: input.qty_rework ?? undefined,
          qty_renew: input.qty_renew ?? undefined,
        }
        await tx.work_order_mark.update({
          where: { id: m.id },
          data: Object.fromEntries(
            EDITABLE_PROGRESS_FIELDS.map((f) => [f, written[f] != null ? new Prisma.Decimal(written[f]!) : undefined]),
          ),
        })
        // Audited (fix wave 2026-10-05) like every other qty writer.
        const changes = diffProgress(m, written)
        if (changes.length) {
          await tx.work_order_event.create({
            data: {
              work_order_id: id,
              work_order_mark_id: m.id,
              event_type: 'PROGRESS_UPDATE',
              changes: changes as unknown as Prisma.InputJsonValue,
              recorded_by: userName,
            },
          })
        }
      }
      await claimStatus(tx, id, wo.status, { status: 'DONE', ...actuals, pre_hold_status: null, updated_by: userName })
      await tx.work_order_event.create({
        data: { work_order_id: id, event_type: 'DONE', notes: dto.notes ?? null, recorded_by: userName },
      })
    })

    return this.findOne(id)
  }

  // ── Per-mark progress save (2026-10-05) ─────────────────────────────────────
  /**
   * Absolute new totals for ONE mark, saved immediately (replaces the old
   * draft-until-Done flow). `dto.expected` is what the client loaded — if the
   * row changed since, 409 STALE_PROGRESS so the client reloads instead of
   * silently overwriting someone else's entry. The check is atomic (fix wave
   * 2026-10-05): one conditional UPDATE whose WHERE carries every expected
   * value, so a save landing between our read and our write can't be
   * overwritten. Audited as a PROGRESS_UPDATE event carrying only the changed
   * fields; a no-op writes nothing.
   */
  async updateMarkProgress(id: number, markId: number, dto: UpdateMarkProgressDto, userName: string) {
    const wo = await this.prisma.work_order.findUnique({ where: { id }, include: { marks: { where: { id: markId } } } })
    if (!wo) throw new NotFoundException(`WO ${id} not found`)
    if (wo.status !== 'IN_PROGRESS' && wo.status !== 'PAUSED') {
      throw new ConflictException(`Progress can only be recorded while the work order is in progress or paused (status ${wo.status})`)
    }
    const mark = wo.marks[0]
    if (!mark || mark.removed_at) throw new NotFoundException(`Active mark ${markId} not found on WO ${id}`)

    const planned = Number(mark.qty_planned)
    const over = EDITABLE_PROGRESS_FIELDS.filter((f) => dto[f] > planned)
    if (over.length > 0) {
      throw new BadRequestException(`Values cannot exceed Quantity (${planned}): ${over.map((f) => FIELD_LABEL[f]).join(', ')}`)
    }
    // Every piece is in exactly one of the three (user feedback 2026-10-14) —
    // the UI derives Not Started, so a mismatch means a bad client, not a typo.
    if (dto.qty_not_started + dto.qty_in_progress + dto.qty_done !== planned) {
      throw new BadRequestException(`Not Started + In Progress + Done must equal Quantity (${planned})`)
    }
    if (dto.qty_qc_passed + dto.qty_rework + dto.qty_renew > dto.qty_done) {
      throw new BadRequestException('QC Passed + Rework + Renew exceeds Done')
    }
    // Finish date (2026-10-14): only once every piece passed QC — required then.
    const finish = dto.qty_qc_passed === planned ? parseMarkFinish(dto.actual_finish) : null

    await this.prisma.$transaction(async (tx) => {
      // Read first only to compute the audit diff — the stale check itself is
      // the conditional updateMany below.
      const current = await tx.work_order_mark.findUnique({ where: { id: markId } })
      if (!current) throw new NotFoundException(`Active mark ${markId} not found on WO ${id}`)
      const next = Object.fromEntries(EDITABLE_PROGRESS_FIELDS.map((f) => [f, dto[f]])) as Record<EditableProgressField, number>
      const changes: (ProgressChange | FinishChange)[] = diffProgress(current, next)
      const oldFinish = current.actual_finish?.toISOString() ?? null
      if (oldFinish !== (finish?.toISOString() ?? null)) {
        changes.push({ field: 'actual_finish', old: oldFinish, new: finish?.toISOString() ?? null })
      }
      if (changes.length === 0) return
      // WHERE = every expected value (null → IS NULL): matches no row if anyone
      // saved this mark since the client loaded it, even after our read above.
      const { count } = await tx.work_order_mark.updateMany({
        where: {
          id: markId,
          work_order_id: id,
          removed_at: null,
          ...Object.fromEntries(EDITABLE_PROGRESS_FIELDS.map((f) => [f, dto.expected[f] ?? null])),
        },
        data: { ...Object.fromEntries(EDITABLE_PROGRESS_FIELDS.map((f) => [f, new Prisma.Decimal(next[f])])), actual_finish: finish },
      })
      if (count === 0) {
        throw new ConflictException({ message: 'This mark was updated by someone else — latest values reloaded', code: 'STALE_PROGRESS' })
      }
      await tx.work_order_event.create({
        data: {
          work_order_id: id,
          work_order_mark_id: markId,
          event_type: 'PROGRESS_UPDATE',
          changes: changes as unknown as Prisma.InputJsonValue,
          recorded_by: userName,
        },
      })
    })
    return this.findOne(id)
  }

  // ── Edit actuals — DONE only (2026-10-01) ───────────────────────────────────
  async updateActuals(id: number, dto: WoActualsDto, userName: string, userId: number) {
    const wo = await this.requireWo(id)
    if (wo.status !== 'DONE') {
      throw new ConflictException('Actual dates can only be edited after the work order is DONE')
    }
    const actuals = this.resolveActuals(dto, wo.plan_finish)
    const tracking = actualsTracking(wo, actuals)
    if (tracking.length > 0) {
      await this.prisma.work_order.update({ where: { id }, data: { ...actuals, updated_by: userName } })
      const dates = (['actual_start', 'actual_finish'] as const).filter(f => tracking.some(t => t.field === f))
        .map(f => `${f === 'actual_start' ? 'เริ่ม' : 'เสร็จ'} ${fmtBkk(wo[f])} → ${fmtBkk(actuals[f])}`)
      const other = tracking.filter(t => t.field === 'timeliness' || t.field === 'delay_note').map(t => `${t.field === 'timeliness' ? 'สถานะเวลา' : 'เหตุผลล่าช้า'} ${t.old_value ?? '—'} → ${t.new_value ?? '—'}`)
      await this.prisma.work_order_event.create({ data: { work_order_id: id, event_type: 'EDIT', recorded_by: userName, notes: `แก้วันที่จริง: ${[...dates, ...other].join(' · ')}` } })
      await this.mail.log({
        model: 'work_order',
        res_id: id,
        author_id: userId,
        message_type: 'audit',
        subject: `WO ${wo.wo_code} actual dates edited`,
        tracking,
      })
    }
    return this.findOne(id)
  }

  /** Actuals are user-typed, never system-stamped (2026-10-01): delay_note is
   *  required (trimmed) when DELAYED and always stored null when ON_PLAN. */
  private resolveActuals(dto: WoActualsDto, planFinish: Date | null) {
    const dates = parseActualDates(dto.actual_start, dto.actual_finish)
    // Result must agree with the dates (user 2026-10-14) — Actual vs Plan Finish.
    if (planFinish) {
      const late = dates.actual_finish.getTime() > planFinish.getTime()
      if (dto.timeliness === 'ON_PLAN' && late) throw new BadRequestException('Finished after the plan — choose Delayed')
      if (dto.timeliness === 'DELAYED' && !late) throw new BadRequestException('Finished within the plan — choose On Plan')
    }
    let delay_note: string | null = null
    if (dto.timeliness === 'DELAYED') {
      delay_note = dto.delay_note?.trim() || null
      if (!delay_note) throw new BadRequestException('A delay reason is required when the work order is Delayed')
    }
    return { ...dates, timeliness: dto.timeliness, delay_note }
  }

  // ── Cancel — whole WO (multi-mark redesign, 2026-09-17) ──────────────────────
  /**
   * Needs a reason + per-mark QC breakdown (dto.mark_disposition, 2026-09-23)
   * for every non-removed mark with qty_done > 0 — array, not a single scalar
   * like the pre-redesign WO.
   * Cascades to sibling WOs of the same mo_id sharing >=1 mark with this WO that have
   * NO output at all (see loadCancelSiblings) — those auto-cancel too, same as before.
   */
  async cancel(id: number, dto: CancelWoDto, userName: string) {
    const wo = await this.prisma.work_order.findUnique({ where: { id }, include: { marks: true } })
    if (!wo) throw new NotFoundException(`WO ${id} not found`)

    if (!WO_ACTIONS.cancel.from.includes(wo.status)) {
      throw new ConflictException({
        message: `Cannot cancel a work order in status ${wo.status}`,
        current_status: wo.status,
        allowed_next: allowedActionsFrom(wo.status),
      })
    }

    const nonRemoved = wo.marks.filter((m) => !m.removed_at)
    const withOutput = nonRemoved.filter((m) => m.qty_done != null && Number(m.qty_done) > 0)
    const dispositionByAssembly = new Map((dto.mark_disposition ?? []).map((r) => [r.bom_assembly_id, r]))

    const missing = withOutput.filter((m) => !dispositionByAssembly.has(m.bom_assembly_id))
    if (missing.length > 0) {
      throw new BadRequestException(
        `QC breakdown (qty_qc_passed/qty_rework/qty_renew) is required for mark(s) with output: ${missing.map((m) => m.bom_assembly_id).join(', ')}`,
      )
    }
    for (const m of withOutput) {
      const disposition = dispositionByAssembly.get(m.bom_assembly_id)!
      const qcSum = this.qcBreakdownSum(disposition)
      if (qcSum > Number(m.qty_done)) {
        throw new BadRequestException(`QC breakdown exceeds qty_done for mark ${m.bom_assembly_id}`)
      }
    }

    await this.prisma.$transaction(async (tx) => {
      for (const m of withOutput) {
        const qc = this.qcBreakdownWrite(dispositionByAssembly.get(m.bom_assembly_id)!)
        const changes = diffProgress(m, qc)
        await tx.work_order_mark.update({
          where: { id: m.id },
          data: {
            qty_qc_passed: new Prisma.Decimal(qc.qty_qc_passed),
            qty_rework: new Prisma.Decimal(qc.qty_rework),
            qty_renew: new Prisma.Decimal(qc.qty_renew),
          },
        })
        // Audited (2026-10-05) per mark whose QC fields actually changed.
        if (changes.length) {
          await tx.work_order_event.create({
            data: {
              work_order_id: id,
              work_order_mark_id: m.id,
              event_type: 'PROGRESS_UPDATE',
              changes: changes as unknown as Prisma.InputJsonValue,
              notes: 'Cancel disposition',
              recorded_by: userName,
            },
          })
        }
      }
      await claimStatus(tx, id, wo.status, { status: 'CANCELLED', pre_hold_status: null, updated_by: userName })
      await tx.work_order_event.create({
        data: { work_order_id: id, event_type: 'CANCEL', notes: dto.reason, recorded_by: userName },
      })

      // Cascade-cancel (Task 10, Sprint 20 — now per-mark): one mark → many WOs
      // (one per routing op). Cancelling one abandons every shared mark's
      // production, so sibling WOs sharing >=1 mark with zero output anywhere
      // are meaningless — auto-cancel them in the same transaction. Siblings
      // with real output are left untouched — see loadCancelSiblings().
      //
      // Computed BEFORE the mark-release loop below (not just after the DB
      // writes above) even though `wo.marks` is a plain pre-fetched snapshot
      // that a later work_order_mark.update() can't retroactively mutate in
      // real Prisma — deliberately not relying on that: keep every read that
      // depends on marks' pre-cancel state ahead of any write that changes it.
      const { to_cancel } = await this.loadCancelSiblings(tx, wo.mo_id, wo.marks, id)

      // Release every non-removed mark's budget back to the operation, same
      // as removeMark() below — otherwise a cancelled WO's marks stay
      // "committed" forever and computeMarkBudget() never frees them for a
      // replacement WO (2026-09-25 — found via UX audit, user: "ปลด mark
      // คืนงบด้วย").
      const cancelNow = new Date()
      for (const m of nonRemoved) {
        await tx.work_order_mark.update({
          where: { id: m.id },
          data: { removed_at: cancelNow, removed_by: userName, removed_reason: dto.reason },
        })
      }

      for (const sibling of to_cancel) {
        // Defensive: to_cancel is filtered to status !== 'CANCELLED' with no
        // output, and cancel.from covers every non-DONE/non-CANCELLED status —
        // structurally unreachable. Fail loudly (rolls back the cascade) rather
        // than silently skip a sibling.
        if (!WO_ACTIONS.cancel.from.includes(sibling.status as WoStatus)) {
          throw new Error(
            `Cascade-cancel: sibling WO ${sibling.id} (${sibling.wo_code}) has status ${sibling.status}, not a valid 'cancel' source status`,
          )
        }
        // Same stale guard as the primary (QA F-1 2026-11-04): a sibling someone
        // else just cancelled or moved on → 409, whole cancel rolls back.
        await claimStatus(tx, sibling.id, sibling.status as WoStatus, { status: 'CANCELLED', pre_hold_status: null, updated_by: userName })
        await tx.work_order_event.create({
          data: {
            work_order_id: sibling.id,
            event_type: 'CANCEL',
            notes: `Cascade-cancelled: sibling of ${wo.wo_code}`,
            recorded_by: userName,
          },
        })
        // Same budget-release as the primary WO above — these siblings have
        // zero output (that's why to_cancel included them), so every mark
        // frees cleanly.
        // Only while the mark still has no output: a progress save that landed
        // after loadCancelSiblings() read it makes this sibling one to keep, so
        // stop (409) instead of removing real work (QA F-1 2026-11-04).
        for (const m of sibling.marks) {
          const { count } = await tx.work_order_mark.updateMany({
            where: { id: m.id, removed_at: null, OR: [{ qty_done: null }, { qty_done: 0 }] },
            data: { removed_at: cancelNow, removed_by: userName, removed_reason: `Cascade-cancelled: sibling of ${wo.wo_code}` },
          })
          if (count === 0) {
            throw new ConflictException({ message: `${sibling.wo_code} เพิ่งมีการบันทึกงาน — เปิดหน้าใหม่แล้วลองอีกครั้ง`, code: 'STALE_STATUS' })
          }
        }
      }
    })

    return this.findOne(id)
  }

  // ── Remove ONE mark (multi-mark redesign, 2026-09-17) ────────────────────────
  /**
   * Soft-removes a single work_order_mark (removed_at/by/reason — row kept, not
   * deleted). The WO's last non-removed mark cannot be removed this way (400 —
   * cancel the whole WO instead). Cascades: the same physical mark is
   * soft-removed from any OTHER WO of the same MO where it has no output yet —
   * but never cascades into stripping a sibling's OWN last mark (that sibling
   * must be cancelled outright by its own action, not silently gutted here).
   */
  async removeMark(id: number, dto: RemoveMarkDto, userName: string) {
    const wo = await this.prisma.work_order.findUnique({ where: { id }, include: { marks: true } })
    if (!wo) throw new NotFoundException(`WO ${id} not found`)
    if (wo.status === 'DONE' || wo.status === 'CANCELLED') {
      throw new ConflictException(`Cannot remove a mark from a work order in status ${wo.status}`)
    }

    const target = wo.marks.find((m) => m.bom_assembly_id === dto.bom_assembly_id && !m.removed_at)
    if (!target) throw new NotFoundException(`Active mark ${dto.bom_assembly_id} not found on WO ${id}`)

    const nonRemovedCount = wo.marks.filter((m) => !m.removed_at).length
    if (nonRemovedCount <= 1) {
      throw new BadRequestException('Cannot remove the last mark on a work order — cancel the whole work order instead')
    }

    // 2026-09-23: qty_reusable → QC breakdown (qty_qc_passed/qty_rework/
    // qty_renew). "provided" distinguishes "field(s) sent, even as 0" from
    // "omitted entirely" — a deliberate all-zero breakdown (everything
    // produced so far is worthless) is valid input, not a missing one.
    const provided = dto.qty_qc_passed != null || dto.qty_rework != null || dto.qty_renew != null
    if (target.qty_done != null && Number(target.qty_done) > 0 && !provided) {
      throw new BadRequestException('QC breakdown (qty_qc_passed/qty_rework/qty_renew) is required when removing a mark with qty_done > 0')
    }
    const qcSum = this.qcBreakdownSum(dto)
    if (provided && target.qty_done != null && qcSum > Number(target.qty_done)) {
      throw new BadRequestException('QC breakdown cannot exceed qty_done')
    }

    // A provided breakdown replaces all three QC fields (blank = 0); none
    // provided leaves them untouched. Audited (2026-10-05) on the MARK_REMOVED
    // event itself.
    const qc = provided ? this.qcBreakdownWrite(dto) : null
    const changes = qc ? diffProgress(target, qc) : []

    await this.prisma.$transaction(async (tx) => {
      const now = new Date()
      await tx.work_order_mark.update({
        where: { id: target.id },
        data: {
          removed_at: now,
          removed_by: userName,
          removed_reason: dto.reason,
          qty_qc_passed: qc ? new Prisma.Decimal(qc.qty_qc_passed) : undefined,
          qty_rework: qc ? new Prisma.Decimal(qc.qty_rework) : undefined,
          qty_renew: qc ? new Prisma.Decimal(qc.qty_renew) : undefined,
        },
      })
      await tx.work_order_event.create({
        data: {
          work_order_id: id,
          work_order_mark_id: target.id,
          event_type: 'MARK_REMOVED',
          notes: dto.reason,
          changes: changes.length ? (changes as unknown as Prisma.InputJsonValue) : undefined,
          recorded_by: userName,
        },
      })
      await this.woAutoCreate.recomputeDuration(tx, id)
      await this.woAutoCreate.recomputeConsume(tx, id, userName)
      await this.woAutoCreate.recomputeParts(tx, wo.mo_id, id, userName)

      // cascade: false → this WO only (BOM update on the MO page, decision 9 — QA 2026-11-27)
      const { siblings } = dto.cascade === false ? { siblings: [] as { woId: number; markId: number }[] } : await this.loadRemoveMarkCascadeCandidates(tx, wo.mo_id, target.bom_assembly_id, id)
      for (const sib of siblings) {
        await tx.work_order_mark.update({
          where: { id: sib.markId },
          data: {
            removed_at: now,
            removed_by: userName,
            removed_reason: `Cascade: removed alongside WO ${wo.wo_code} (${dto.reason})`,
          },
        })
        await tx.work_order_event.create({
          data: {
            work_order_id: sib.woId,
            work_order_mark_id: sib.markId,
            event_type: 'MARK_REMOVED',
            notes: `Cascade-removed: sibling of ${wo.wo_code}`,
            recorded_by: userName,
          },
        })
        await this.woAutoCreate.recomputeDuration(tx, sib.woId)
        await this.woAutoCreate.recomputeConsume(tx, sib.woId, userName)
        await this.woAutoCreate.recomputeParts(tx, wo.mo_id, sib.woId, userName)
      }
    })

    return this.findOne(id)
  }

  /**
   * PATCH /wo/:id/consume (2026-09-17) — records real material usage against
   * the WO's already-computed planned consume. No upper-bound check on
   * `qty_actual` (real usage can exceed the plan). 400s if any `material_id`
   * doesn't already have a `work_order_consume` row on this WO — actuals are
   * recorded against materials the system already knows this WO consumes, not
   * arbitrary ones (the picker doesn't offer material selection, per the
   * approved design).
   */
  async updateConsumeActuals(id: number, dto: UpdateConsumeDto, userName: string) {
    await this.requireWo(id)
    const existing = await this.prisma.work_order_consume.findMany({
      where: { work_order_id: id },
      select: { material_id: true, qty_actual: true, material: { select: { default_code: true } } },
    })
    const existingIds = new Set(existing.map((r) => r.material_id))
    const unknown = dto.consume.filter((c) => !existingIds.has(c.material_id))
    if (unknown.length > 0) {
      throw new BadRequestException(
        `Material(s) not planned on this WO: ${unknown.map((c) => c.material_id).join(', ')}`,
      )
    }

    await this.prisma.$transaction(
      dto.consume.map((c) =>
        this.prisma.work_order_consume.update({
          where: { work_order_id_material_id: { work_order_id: id, material_id: c.material_id } },
          data: { qty_actual: c.qty_actual, updated_by: userName },
        }),
      ),
    )
    // History (2026-10-08): old → new per material that changed.
    const before = new Map(existing.map(r => [r.material_id, r]))
    const changed = dto.consume.filter(c => Number(before.get(c.material_id)?.qty_actual ?? 0) !== c.qty_actual)
      .map(c => `${before.get(c.material_id)?.material?.default_code ?? c.material_id} ${Number(before.get(c.material_id)?.qty_actual ?? 0)} → ${c.qty_actual}`)
    if (changed.length) await this.prisma.work_order_event.create({ data: { work_order_id: id, event_type: 'EDIT', recorded_by: userName, notes: `แก้ consume: ${changed.join(' · ')}` } })

    return this.findOne(id)
  }

  /**
   * PATCH /wo/:id/parts (2026-09-17) — sets weight_kg directly (no plan to
   * compare against, unlike /consume — see work_order_part's own doc comment
   * for why). Capped by computePartBudget() below (the MO-wide total minus
   * what other WOs already committed). 400s on a bom_assembly_part_id that
   * doesn't already have a work_order_part row on this WO.
   */
  async updatePartActuals(id: number, dto: UpdatePartsDto, userName: string) {
    const wo = await this.requireWo(id)
    const existing = await this.prisma.work_order_part.findMany({
      where: { work_order_id: id },
      select: { bom_assembly_part_id: true, qty: true, bom_assembly_part: { select: { part: { select: { part_mark: true } } } } },
    })
    const existingIds = new Set(existing.map((r) => r.bom_assembly_part_id))
    const unknown = dto.parts.filter((p) => !existingIds.has(p.bom_assembly_part_id))
    if (unknown.length > 0) {
      throw new BadRequestException(
        `Part(s) not planned on this WO: ${unknown.map((p) => p.bom_assembly_part_id).join(', ')}`,
      )
    }

    // Real physical cap (2026-09-18, qty-based 2026-09-21): every operation
    // may enter a withdrawal for the same part, but the sum across the MO's
    // WOs must never exceed the mark's true total (in pieces) — unlike
    // consume, which may legitimately exceed its plan. Exclude THIS WO's own
    // current row from "already committed" since we're replacing its value,
    // not adding to it.
    for (const p of dto.parts) {
      const { total, committed } = await this.woAutoCreate.computePartBudget(this.prisma, wo.mo_id, p.bom_assembly_part_id, id)
      if (p.qty > total - committed) {
        throw new BadRequestException(
          `qty ${p.qty} for part ${p.bom_assembly_part_id} exceeds the remaining budget (${Math.max(0, total - committed).toFixed(3)} pcs left of ${total.toFixed(3)} pcs total for this MO)`,
        )
      }
    }

    const baps = await this.prisma.bom_assembly_part.findMany({
      where: { id: { in: dto.parts.map((p) => p.bom_assembly_part_id) } },
      select: { id: true, part: { select: { weight_kg: true } } },
    })
    const unitWeightById = new Map(baps.map((b) => [b.id, Number(b.part.weight_kg ?? 0)]))

    await this.prisma.$transaction(
      dto.parts.map((p) =>
        this.prisma.work_order_part.update({
          where: { work_order_id_bom_assembly_part_id: { work_order_id: id, bom_assembly_part_id: p.bom_assembly_part_id } },
          data: {
            qty: new Prisma.Decimal(p.qty),
            weight_kg: new Prisma.Decimal(p.qty * (unitWeightById.get(p.bom_assembly_part_id) ?? 0)),
            updated_by: userName,
          },
        }),
      ),
    )

    // History (2026-10-08): old → new pieces per part that changed.
    const before = new Map(existing.map(r => [r.bom_assembly_part_id, r]))
    const changed = dto.parts.filter(p => Number(before.get(p.bom_assembly_part_id)?.qty ?? 0) !== p.qty)
      .map(p => `${before.get(p.bom_assembly_part_id)?.bom_assembly_part?.part?.part_mark ?? p.bom_assembly_part_id} ${Number(before.get(p.bom_assembly_part_id)?.qty ?? 0)} → ${p.qty}`)
    if (changed.length) await this.prisma.work_order_event.create({ data: { work_order_id: id, event_type: 'EDIT', recorded_by: userName, notes: `แก้ยอดเบิก part: ${changed.join(' · ')}` } })

    return this.findOne(id)
  }

  /**
   * Sibling WOs of the same MO carrying the SAME physical mark as `bom_assembly_id`
   * (resolved by assembly_mark + dispatch group, not the raw FK — same
   * re-pointing-drift reasoning as loadCancelSiblings) that have that mark with no
   * output yet. Skips a sibling entirely when the matching mark is that sibling's
   * OWN last non-removed mark — removing it there would violate the same
   * last-mark invariant this method's caller already enforces for the primary WO,
   * and this cascade has no reason/actor context to auto-cancel that sibling WO
   * outright instead.
   */
  private async loadRemoveMarkCascadeCandidates(
    client: Prisma.TransactionClient,
    mo_id: number,
    bom_assembly_id: number,
    excludeWoId: number,
  ): Promise<{ siblings: { woId: number; markId: number }[] }> {
    const target = await client.bom_assembly.findUnique({
      where: { id: bom_assembly_id },
      select: { assembly_mark: true, dispatch: { select: { project_id: true, zone_id: true, sub_zone_id: true } } },
    })
    if (!target) return { siblings: [] }

    const siblingWos = await client.work_order.findMany({
      where: {
        mo_id,
        id: { not: excludeWoId },
        status: { notIn: ['DONE', 'CANCELLED'] },
        marks: {
          some: {
            removed_at: null,
            bom_assembly: {
              assembly_mark: target.assembly_mark,
              dispatch: {
                project_id: target.dispatch.project_id,
                zone_id: target.dispatch.zone_id,
                sub_zone_id: target.dispatch.sub_zone_id,
              },
            },
          },
        },
      },
      select: {
        id: true,
        marks: {
          where: { removed_at: null },
          select: {
            id: true,
            qty_done: true,
            bom_assembly: {
              select: { assembly_mark: true, dispatch: { select: { project_id: true, zone_id: true, sub_zone_id: true } } },
            },
          },
        },
      },
    })

    const siblings: { woId: number; markId: number }[] = []
    for (const sw of siblingWos) {
      if (sw.marks.length <= 1) continue // would strip the sibling's LAST mark — leave it
      for (const m of sw.marks) {
        const d = m.bom_assembly.dispatch
        const sameMark =
          m.bom_assembly.assembly_mark === target.assembly_mark &&
          d.project_id === target.dispatch.project_id &&
          d.zone_id === target.dispatch.zone_id &&
          d.sub_zone_id === target.dispatch.sub_zone_id
        if (!sameMark) continue
        if (m.qty_done != null && Number(m.qty_done) > 0) continue // has output — leave it
        siblings.push({ woId: sw.id, markId: m.id })
      }
    }
    return { siblings }
  }

  // ── Cancel preview (Task 10, Sprint 20 · cascade-cancel siblings) ────────────
  /**
   * Preview for the cancel confirmation UI: splits non-CANCELLED sibling WOs of
   * the same mo_id sharing >=1 non-removed mark with this WO into `to_cancel`
   * (no output anywhere — will be auto-cascade-cancelled alongside the primary
   * WO by `cancel()`) and `needs_disposition` (DONE, or some mark's qty_done > 0
   * — real output exists, left untouched).
   */
  async cancelSiblings(id: number) {
    const wo = await this.prisma.work_order.findUnique({ where: { id }, include: { marks: true } })
    if (!wo) throw new NotFoundException(`WO ${id} not found`)
    return this.loadCancelSiblings(this.prisma, wo.mo_id, wo.marks, id)
  }

  /**
   * Shared by `cancelSiblings()` (preview, reads via `this.prisma`) and
   * `cancel()`'s cascade (reads inside the same `tx` as the writes, so the split
   * is computed against the same snapshot it acts on). Already-CANCELLED
   * siblings are excluded entirely — terminal, nothing to do with them either
   * way. `hasOutput` is evaluated at the WHOLE-sibling level (its status, or ANY
   * of its non-removed marks having qty_done > 0) because a to_cancel sibling
   * gets its ENTIRE WO cancelled, not just the shared mark — cancelling a
   * sibling that has real output on some OTHER, unrelated mark would destroy it.
   */
  private async loadCancelSiblings(
    client: PrismaService | Prisma.TransactionClient,
    mo_id: number,
    marks: { bom_assembly_id: number; removed_at: Date | null }[],
    excludeWoId: number,
  ) {
    const nonRemoved = marks.filter((m) => !m.removed_at)
    if (nonRemoved.length === 0) return { to_cancel: [], needs_disposition: [] }

    // Resolve by (assembly_mark, project_id, zone_id, sub_zone_id) — not the raw
    // bom_assembly_id FK. acceptNewVersion() re-points a mark's bom_assembly_id
    // to the newest active row for it once accepted, so a mark that already
    // resolved its BOM-version alert can end up with a different bom_assembly_id
    // than a sibling's still-outdated mark of the exact same physical mark. Same
    // pattern as MoAllocationService.allocatedFor().
    const targets = (
      await Promise.all(
        nonRemoved.map((m) =>
          client.bom_assembly.findUnique({
            where: { id: m.bom_assembly_id },
            select: { assembly_mark: true, dispatch: { select: { project_id: true, zone_id: true, sub_zone_id: true } } },
          }),
        ),
      )
    ).filter((a): a is NonNullable<typeof a> => a != null)
    if (targets.length === 0) return { to_cancel: [], needs_disposition: [] }

    const siblingWos = await client.work_order.findMany({
      where: {
        mo_id,
        id: { not: excludeWoId },
        status: { not: 'CANCELLED' },
        marks: {
          some: {
            removed_at: null,
            bom_assembly: {
              OR: targets.map((t) => ({
                assembly_mark: t.assembly_mark,
                dispatch: { project_id: t.dispatch.project_id, zone_id: t.dispatch.zone_id, sub_zone_id: t.dispatch.sub_zone_id },
              })),
            },
          },
        },
      },
      select: {
        id: true,
        wo_code: true,
        sequence: true,
        status: true,
        source_routing_op_id: true,
        marks: { where: { removed_at: null }, select: { id: true, qty_done: true } },
      },
    })

    const hasOutput = (s: (typeof siblingWos)[number]) =>
      s.status === 'DONE' || s.marks.some((m) => m.qty_done != null && Number(m.qty_done) > 0)

    return {
      to_cancel: siblingWos.filter((s) => !hasOutput(s)),
      needs_disposition: siblingWos.filter(hasOutput),
    }
  }

  // ── Helpers ─────────────────────────────────────────────────────────────────
  async requireWo(id: number) {
    const wo = await this.prisma.work_order.findUnique({ where: { id } })
    if (!wo) throw new NotFoundException(`WO ${id} not found`)
    return wo
  }

  private toListRow(
    r: Prisma.work_orderGetPayload<{ include: typeof WO_LIST_INCLUDE }>,
    isOutdated: boolean,
  ) {
    return {
      id: r.id,
      wo_code: r.wo_code,
      status: r.status,
      sequence: r.sequence,
      mo: { id: r.manufacturing_order.id, mo_code: r.manufacturing_order.mo_code },
      mark_prefix: r.manufacturing_order.primary_mark_prefix,
      work_center: r.mrp_workcenter,
      // Multi-mark redesign (2026-09-17): a WO can carry many marks now — this
      // replaces the old singular `assembly_mark` field (frontend contract
      // change, WoList.tsx needs updating to read this instead).
      assembly_marks: r.marks.map((m) => m.bom_assembly.assembly_mark),
      mark_count: r.marks.length,
      qty_planned_total: r.marks.reduce((s, m) => s + Number(m.qty_planned), 0),
      qty_done_total: r.marks.reduce((s, m) => s + (m.qty_done != null ? Number(m.qty_done) : 0), 0),
      plan_start: r.plan_start,
      plan_finish: r.plan_finish,
      actual_start: r.actual_start,
      actual_finish: r.actual_finish,
      assigned_to: r.assigned_to,
      subcontractor: r.subcontractor,
      // T-WO.09 · WO list "Newer BOM version available" badge — true when ANY of
      // the WO's non-removed marks has a significant delta. Mirrors
      // bomVersionStatus()'s per-mark is_outdated && isSignificantDelta(...)
      // semantics, computed in a batch by computeOutdatedWoIds(), not one query
      // per row. Field name/shape is a frontend contract (WoList.tsx reads
      // `w.is_outdated` directly) — do not rename.
      is_outdated: isOutdated,
    }
  }

  // ── BOM Version Alert (T-WO.04) — now per-mark ───────────────────────────────
  /**
   * Per-mark BOM-version comparison: given an already-loaded mark (its own
   * snapshotted assembly + snapshot dispatch id), classify the delta against
   * whatever's currently ACTIVE for the same mark+group. Shared by the public
   * `bomVersionStatus()` (one call per non-removed mark) and `acceptNewVersion()`.
   */
  private async markVersionStatus(mark: {
    id: number
    bom_assembly_id: number
    bom_dispatch_id_snapshot: number
    bom_assembly: BomAssemblyLike
  }) {
    const base = {
      work_order_mark_id: mark.id,
      bom_assembly_id: mark.bom_assembly_id,
      assembly_mark: mark.bom_assembly.assembly_mark,
      snapshot_dispatch_id: mark.bom_dispatch_id_snapshot,
    }

    const snap = await this.prisma.bom_dispatch.findUnique({ where: { id: mark.bom_dispatch_id_snapshot } })
    // Snapshot dispatch row no longer exists → nothing to compare against.
    if (!snap) {
      return {
        is_outdated: false,
        delta_types: [] as string[],
        delta_details: null,
        latest_dispatch_id: mark.bom_dispatch_id_snapshot,
        latest_assembly_id: null as number | null,
        ...base,
      }
    }

    // `legacy` is internal (an isSignificantDelta input) — not part of the API
    // response (bomVersionStatus / findOne marks[].bom_version_status).
    const { legacy: _legacy, ...cmp } = await this.compareAssemblyToLatest(mark.bom_assembly, snap)
    return { ...cmp, ...base }
  }

  /**
   * GET /wo/:id/bom-version-status — one entry per non-removed mark on the WO
   * (multi-mark redesign: a single WO-level is_outdated boolean no longer makes
   * sense once a WO can carry marks in unrelated BOM-version states).
   */
  async bomVersionStatus(id: number) {
    const wo = await this.prisma.work_order.findUnique({
      where: { id },
      include: { marks: { where: { removed_at: null }, include: { bom_assembly: true } } },
    })
    if (!wo) throw new NotFoundException(`WO ${id} not found`)
    const statuses = await Promise.all(wo.marks.map((m) => this.markVersionStatus(m)))
    const same = await this.dataSameByPair(statuses)
    return statuses.map((st) => ({ ...st, data_same: same(st) }))
  }

  /**
   * `data_same` (final review fix 2): the mark's BOM data — assembly fields AND
   * parts, the mark-rev `markDiff` set — is identical between the WO's own row and
   * the latest row. delta_types cover assembly qty/spec only, so a rev rise caused
   * by a part change alone would otherwise read as "ข้อมูล BOM ไม่เปลี่ยน".
   * One batched query for the rows that need comparing.
   */
  private async dataSameByPair(statuses: { bom_assembly_id: number; latest_assembly_id: number | null }[]) {
    const pairs = statuses.filter((s) => s.latest_assembly_id != null && s.latest_assembly_id !== s.bom_assembly_id)
    const ids = [...new Set(pairs.flatMap((s) => [s.bom_assembly_id, s.latest_assembly_id!]))]
    const rows = ids.length
      ? await this.prisma.bom_assembly.findMany({
          where: { id: { in: ids } },
          select: {
            id: true, assembly_mark: true, name: true, qty: true, length_mm: true, width_mm: true, height_mm: true, weight_kg: true, surface_area_m2: true,
            assembly_parts: { select: { qty: true, part: { select: { part_mark: true, description: true, profile: true, grade: true, length_mm: true, weight_kg: true } } } },
          },
        })
      : []
    // the mark name is not BOM data (a rename is its own delta) — compare under one name
    const snap = new Map(rows.map((r) => [r.id, snapshot({ ...r, assembly_mark: '' }, r.assembly_parts.map((ap) => partLine(ap.part, ap.qty)))]))
    return (s: { bom_assembly_id: number; latest_assembly_id: number | null }): boolean => {
      if (s.latest_assembly_id == null) return false // REMOVED
      if (s.latest_assembly_id === s.bom_assembly_id) return true
      const a = snap.get(s.bom_assembly_id)
      const b = snap.get(s.latest_assembly_id)
      return !!a && !!b && isUnchanged(markDiff(a, b))
    }
  }

  /**
   * Accept a newer BOM version for ONE mark (WO BOM-Version Hold, Sprint 20 —
   * now per-mark, multi-mark redesign 2026-09-17). Re-points that ONE
   * work_order_mark's bom_assembly_id/bom_dispatch_id_snapshot/qty_planned to the
   * latest version — same re-pointing logic the old whole-WO acceptNewVersion
   * had, just scoped to one mark. Preserves the existing
   * qty-reusable-required-when-exceeds-target validation (now unconditional,
   * not gated on the WO being ON_HOLD — there's no more auto-hold tying accept
   * to a hold-resolution flow). `note` is always optional now, for the same
   * reason. If `apply_to_other_wos`, re-points every OTHER WO's matching mark
   * (same original bom_assembly_id) in the same MO too.
   * MO follows the BOM (2026-11-26, decision 14): each WO keeps its own
   * qty_planned unless `qty_by_wo` sets it, and the MO+operation total must stay
   * ≤ the new BOM qty. `target_assembly_id` names the successor row directly.
   */
  async acceptNewVersion(id: number, userName: string, dto: AcceptVersionDto) {
    const wo = await this.prisma.work_order.findUnique({ where: { id }, select: { id: true, mo_id: true, source_routing_op_id: true, status: true } })
    if (!wo) throw new NotFoundException(`WO ${id} not found`)
    // a finished or cancelled WO is a closed record (decision 15) — same guard as removeMark
    if (wo.status === 'DONE' || wo.status === 'CANCELLED') {
      throw new ConflictException(`Cannot accept a BOM change on a work order in status ${wo.status}`)
    }

    const mark = await this.prisma.work_order_mark.findFirst({
      where: { work_order_id: id, bom_assembly_id: dto.bom_assembly_id, removed_at: null },
      include: { bom_assembly: true },
    })
    if (!mark) throw new NotFoundException(`Active mark ${dto.bom_assembly_id} not found on WO ${id}`)

    const target = dto.target_assembly_id != null
      ? await this.acceptTarget(mark, dto.target_assembly_id)
      : await this.acceptLatest(mark)
    const { latestAsm, latestDispatchId, deltaTypes, renamedTo } = target

    const originalBomAssemblyId = dto.bom_assembly_id
    // a DONE WO is information only (decision 15, ruling 15) — never moved by an accept
    const others = dto.apply_to_other_wos
      ? await this.prisma.work_order_mark.findMany({ where: { bom_assembly_id: originalBomAssemblyId, removed_at: null, work_order_id: { not: id }, work_order: { mo_id: wo.mo_id, status: { notIn: ['DONE', 'CANCELLED'] } } } })
      : []
    // Decision 14 (MO follows the BOM, 2026-11-26): every WO keeps its own qty
    // unless qty_by_wo gives a new one — the BOM qty is never copied onto a WO.
    const qtyByWo = new Map((dto.qty_by_wo ?? []).map(e => [e.work_order_id, Number(e.qty)]))
    // a WO that no longer makes this mark is Remove from WO, never a 0-qty mark (QA dry run 2026-11-27)
    if ([...qtyByWo.values()].some(q => !(q > 0))) throw new BadRequestException('จำนวนต้องมากกว่า 0 — ถ้าไม่ทำ mark นี้ใน WO นั้นแล้ว ให้กด Remove from WO')
    const inAccept = new Set([id, ...others.map(o => o.work_order_id)])
    // Ruling 21: a WO of the same MO + operation whose mark is already on the
    // target row shares the new BOM qty — qty_by_wo may set it too
    const onTarget = [...qtyByWo.keys()].some(w => !inAccept.has(w)) ? await this.targetRowMarks(wo.mo_id, latestAsm.id, inAccept) : []
    const adjusted = onTarget.filter(m => qtyByWo.has(m.work_order_id))
    const stray = [...qtyByWo.keys()].filter(w => !inAccept.has(w) && !onTarget.some(m => m.work_order_id === w))
    if (stray.length) throw new BadRequestException(`qty_by_wo: WO ${stray.join(', ')} is not part of this accept`)
    const qtyFor = (woId: number, current: Prisma.Decimal | number) => qtyByWo.get(woId) ?? Number(current)
    // T6: only this WO has the QC breakdown path — a sibling can't drop below what it already did
    for (const m of [...others, ...adjusted]) {
      const done = m.qty_done == null ? 0 : Number(m.qty_done)
      if (qtyByWo.has(m.work_order_id) && qtyByWo.get(m.work_order_id)! < done) throw new BadRequestException(`จำนวนต่ำกว่าที่ทำแล้ว (${done}) — แก้จาก WO นั้นก่อน`)
    }
    const newQtyPlanned = qtyFor(id, mark.qty_planned)
    const newBomQty = latestAsm.qty == null ? null : Number(latestAsm.qty)

    // 2026-09-23: qty_reusable → QC breakdown, same "provided" distinction as
    // removeMark() (a deliberate all-zero breakdown is valid, not missing).
    // The newly-adopted qty is this WO's own qty after the accept (decision 14).
    const provided = dto.qty_qc_passed != null || dto.qty_rework != null || dto.qty_renew != null
    if (mark.qty_done != null && Number(mark.qty_done) > newQtyPlanned) {
      if (!provided) {
        throw new BadRequestException(
          'QC breakdown (qty_qc_passed/qty_rework/qty_renew) is required when qty_done already exceeds the newly-adopted qty',
        )
      }
    }
    // Server-side upper bound: the frontend caps the breakdown at qty_done, but a
    // direct API caller bypasses that — reject here too, regardless of whether
    // it was required above.
    const qcSum = this.qcBreakdownSum(dto)
    if (provided && mark.qty_done != null && qcSum > Number(mark.qty_done)) {
      throw new BadRequestException('QC breakdown cannot exceed qty_done')
    }

    // A provided breakdown replaces all three QC fields (blank = 0); none
    // provided leaves them untouched. Audited (2026-10-05) on the
    // ACCEPT_VERSION event itself.
    const qc = provided ? this.qcBreakdownWrite(dto) : null
    const changes: (ProgressChange | FinishChange | MarkNameChange | BomRevChange)[] = diffProgress(mark, { qty_planned: newQtyPlanned, ...qc })
    // A finish date only stands while QC Passed = Quantity (2026-10-14, QA F-2).
    const qcAfter = toNum(qc ? qc.qty_qc_passed : mark.qty_qc_passed)
    const clearFinish = mark.actual_finish != null && qcAfter !== Number(newQtyPlanned)
    if (clearFinish) changes.push({ field: 'actual_finish', old: mark.actual_finish!.toISOString(), new: null })
    // History standard: a rename is a field-level change too (final review)
    if (renamedTo) changes.push({ field: 'assembly_mark', old: renamedTo.from, new: renamedTo.to })
    const revChange: BomRevChange | null = (latestAsm.rev ?? 0) !== (mark.bom_assembly.rev ?? 0)
      ? { field: 'bom_rev', old: mark.bom_assembly.rev ?? 0, new: latestAsm.rev ?? 0 }
      : null
    if (revChange) changes.push(revChange)

    // WO part rows follow the mark (2026-10-21 fix — they used to stay on the old
    // version's rows and recomputeParts then added duplicates): by part mark,
    // through confirmed part renames; withdrawals (qty/weight) move with them.
    const scope = await this.prisma.bom_dispatch.findUnique({ where: { id: mark.bom_assembly.dispatch_id }, select: { project_id: true, zone_id: true, sub_zone_id: true } })
    // Part chain bound (fix round 1): a pair confirmed for a LATER version than the
    // one being accepted into belongs to a version not reached yet — never chase it.
    const renames = (scope ? await this.alias.renamesFor(scope) : []).filter(r => r.dispatch_id <= latestAsm.dispatch_id)
    const partsOf = async (assemblyId: number) => (await this.prisma.bom_assembly_part.findMany({ where: { assembly_id: assemblyId }, select: { id: true, part: { select: { part_mark: true } } } }))
      .map(p => ({ id: p.id, part_mark: p.part.part_mark }))
    const oldParts = await partsOf(mark.bom_assembly_id)
    const newParts = await partsOf(latestAsm.id)
    const newPartMarks = new Set(newParts.map(p => p.part_mark))
    const woParts = await this.prisma.work_order_part.findMany({
      where: { work_order_id: { in: [id, ...others.map(o => o.work_order_id)] }, bom_assembly_part_id: { in: [...oldParts, ...newParts].map(p => p.id) } },
      select: { id: true, work_order_id: true, bom_assembly_part_id: true, updated_by: true, work_order: { select: { wo_code: true } } },
    })
    const woCodeById = new Map(woParts.map(w => [w.work_order_id, (w as unknown as { work_order?: { wo_code: string } }).work_order?.wo_code]))
    const plan = planPartRepoint(oldParts, newParts, woParts, m => {
      // Same rule as MO switch (final review): the FURTHEST hop of the chain that
      // this version actually has; none → the part's own name.
      const chain = partRenameChain(renames, m, mark.bom_assembly.dispatch_id)
      for (let i = chain.length - 1; i > 0; i--) if (newPartMarks.has(chain[i].mark)) return chain[i]
      return { mark: m, renameIds: [] }
    })
    if (plan.stuck.length) {
      // A stuck row on a sibling WO (apply_to_other_wos) names that WO's code —
      // the user accepting here isn't necessarily looking at that WO (like MO switch).
      const woOf = (woId: number) => (woId === id ? 'WO' : woCodeById.get(woId) ?? 'WO')
      throw new ConflictException(
        plan.stuck.map(s => `${mark.bom_assembly.assembly_mark}: ${s.part_mark} ไม่มีใน BOM ใหม่ แต่มียอดเบิกใน ${woOf(s.work_order_id)} แล้ว`).join(' · ') + ' — แก้ยอดเบิกใน WO ก่อน',
      )
    }
    // History (per-WO): which of its OWN part rows moved (old mark → new mark) or
    // were dropped — folded into that WO's own ACCEPT_VERSION note. Computed NOW,
    // from the plan — not re-derived later from `woParts` inside the transaction,
    // which the re-point updates below are about to mutate the FK of.
    const partLinesByWoId = new Map<number, string[]>()
    const addPartLine = (woId: number, line: string) => partLinesByWoId.set(woId, [...(partLinesByWoId.get(woId) ?? []), line])
    for (const m of plan.moves) {
      const wp = woParts.find(w => w.id === m.id)
      if (!wp) continue
      const fromMark = oldParts.find(p => p.id === wp.bom_assembly_part_id)?.part_mark
      const toMark = newParts.find(p => p.id === m.to)?.part_mark
      if (fromMark && toMark && fromMark !== toMark) addPartLine(wp.work_order_id, `${fromMark} → ${toMark}`)
    }
    for (const dropId of plan.drops) {
      const wp = woParts.find(w => w.id === dropId)
      if (!wp) continue
      const partMark = oldParts.find(p => p.id === wp.bom_assembly_part_id)?.part_mark
      if (partMark) addPartLine(wp.work_order_id, `ลบ ${partMark}`)
    }
    const partNoteFor = (woId: number) => {
      const lines = partLinesByWoId.get(woId)
      return lines?.length ? ` — ยอดเบิก ${lines.join(', ')}` : ''
    }

    await this.prisma.$transaction(async (tx) => {
      // Read + checked inside the tx, rows locked (fix round 1): a concurrent
      // accept / WO create can't slip a qty past the total.
      if (newBomQty != null) await this.assertWithinBomQty(tx, wo, mark.id, originalBomAssemblyId, latestAsm.id, newQtyPlanned, [...others, ...adjusted], qtyFor, newBomQty)
      await tx.work_order_mark.update({
        where: { id: mark.id },
        data: {
          bom_assembly_id: latestAsm.id,
          bom_dispatch_id_snapshot: latestDispatchId,
          qty_planned: newQtyPlanned,
          qty_qc_passed: qc?.qty_qc_passed,
          qty_rework: qc?.qty_rework,
          qty_renew: qc?.qty_renew,
          ...(clearFinish ? { actual_finish: null } : {}),
        },
      })
      await tx.work_order_event.create({
        data: {
          work_order_id: id,
          work_order_mark_id: mark.id,
          event_type: 'ACCEPT_VERSION',
          notes: `Accepted BOM version → dispatch ${latestDispatchId}${deltaTypes.length ? ` (${deltaTypes.join(', ')})` : ''}${dto.note ? ` — ${dto.note}` : ''}${renamedTo ? ` — ชื่อ mark ${renamedTo.from} → ${renamedTo.to}` : ''}${partNoteFor(id)}`,
          changes: changes.length ? (changes as unknown as Prisma.InputJsonValue) : undefined,
          recorded_by: userName,
        },
      })

      // Re-point withdrawals to the new version's rows BEFORE recomputeParts runs,
      // so it sees them as already-existing (not missing → duplicate-creating).
      for (const m of plan.moves) await tx.work_order_part.update({ where: { id: m.id }, data: { bom_assembly_part_id: m.to } })
      if (plan.drops.length) await tx.work_order_part.deleteMany({ where: { id: { in: plan.drops }, updated_by: null } })
      await this.alias.markUsed(tx, [...(renamedTo?.rename_ids ?? []), ...plan.usedRenameIds])

      await this.woAutoCreate.recomputeDuration(tx, id)
      await this.woAutoCreate.recomputeConsume(tx, id, userName)
      await this.woAutoCreate.recomputeParts(tx, wo.mo_id, id, userName)

      if (dto.apply_to_other_wos) {
        // `others` was already loaded above (needed to scope the part-repoint
        // query) — their part rows were already moved by the same `plan`.
        for (const other of others) {
          const otherQty = qtyFor(other.work_order_id, other.qty_planned)
          const otherChanges: (ProgressChange | BomRevChange)[] = diffProgress(other, { qty_planned: otherQty })
          if (revChange) otherChanges.push(revChange) // same original row → same rev move
          await tx.work_order_mark.update({
            where: { id: other.id },
            data: {
              bom_assembly_id: latestAsm.id,
              bom_dispatch_id_snapshot: latestDispatchId,
              qty_planned: otherQty,
            },
          })
          await tx.work_order_event.create({
            data: {
              work_order_id: other.work_order_id,
              work_order_mark_id: other.id,
              event_type: 'ACCEPT_VERSION',
              notes: `Accepted BOM version → dispatch ${latestDispatchId}${deltaTypes.length ? ` (${deltaTypes.join(', ')})` : ''} (applied from WO ${id})${renamedTo ? ` — ชื่อ mark ${renamedTo.from} → ${renamedTo.to}` : ''}${partNoteFor(other.work_order_id)}`,
              changes: otherChanges.length ? (otherChanges as unknown as Prisma.InputJsonValue) : undefined,
              recorded_by: userName,
            },
          })
          await this.woAutoCreate.recomputeDuration(tx, other.work_order_id)
          await this.woAutoCreate.recomputeConsume(tx, other.work_order_id, userName)
          await this.woAutoCreate.recomputeParts(tx, wo.mo_id, other.work_order_id, userName)
        }
      }

      // WOs already on the target row whose qty this accept sets (ruling 21)
      for (const m of adjusted) {
        const q = qtyFor(m.work_order_id, m.qty_planned)
        if (q === Number(m.qty_planned)) continue
        await tx.work_order_mark.update({ where: { id: m.id }, data: { qty_planned: q } })
        await tx.work_order_event.create({
          data: {
            work_order_id: m.work_order_id, work_order_mark_id: m.id, event_type: 'EDIT', recorded_by: userName,
            notes: `จำนวนตาม BOM update (accept จาก WO ${id})`,
            changes: diffProgress(m, { qty_planned: q }) as unknown as Prisma.InputJsonValue,
          },
        })
        await this.woAutoCreate.recomputeDuration(tx, m.work_order_id)
        await this.woAutoCreate.recomputeConsume(tx, m.work_order_id, userName)
        await this.woAutoCreate.recomputeParts(tx, wo.mo_id, m.work_order_id, userName)
      }
    })
    return this.findOne(id)
  }

  /** Non-removed marks on the target row of open WOs (not DONE / CANCELLED) of
   *  the same MO, on an operation of a WO in the accept, outside the accept. */
  private async targetRowMarks(moId: number, targetId: number, inAccept: Set<number>) {
    const ops = (await this.prisma.work_order.findMany({ where: { id: { in: [...inAccept] } }, select: { source_routing_op_id: true } })).map(w => w.source_routing_op_id)
    return this.prisma.work_order_mark.findMany({
      where: { bom_assembly_id: targetId, removed_at: null, work_order_id: { notIn: [...inAccept] },
        work_order: { mo_id: moId, status: { notIn: ['DONE', 'CANCELLED'] }, source_routing_op_id: { in: ops.filter((o): o is number => o != null) } } },
    })
  }

  /** The version an accept moves to when the caller names none: the mark's
   *  latest per markVersionStatus (409 when REMOVED or already latest). */
  private async acceptLatest(mark: Parameters<WorkOrdersService['markVersionStatus']>[0]) {
    const status = await this.markVersionStatus(mark)
    // REMOVED is checked first (Task 6, preserved): compareAssemblyToLatest()'s
    // mark-scoped ACTIVE lookup has no "latest dispatch for the group" left to
    // report for a genuinely-removed mark, so latest_dispatch_id falls back to
    // the mark's own snapshot dispatch id — which would otherwise equal
    // snapshot_dispatch_id and trip the "already on latest version" guard below,
    // masking the more specific REMOVED error.
    if (status.delta_types.includes('REMOVED')) {
      throw new ConflictException({
        message: 'Assembly was REMOVED in the new version — remove the mark instead of accepting',
        delta_types: status.delta_types,
      })
    }
    if (!status.is_outdated || status.latest_dispatch_id === status.snapshot_dispatch_id) {
      throw new ConflictException('This mark is already on the latest BOM version')
    }
    const latestAsm = status.latest_assembly_id == null ? null : await this.prisma.bom_assembly.findFirst({ where: { id: status.latest_assembly_id } })
    if (!latestAsm) throw new ConflictException('Matching assembly not found in latest version')
    const renamedTo = (status.delta_details as { renamed?: { from: string; to: string; rename_ids: number[] } } | null)?.renamed ?? null
    return { latestAsm, latestDispatchId: status.latest_dispatch_id, deltaTypes: status.delta_types, renamedTo }
  }

  /** MO follows the BOM (2026-11-26): the caller (MO page BOM update) names the
   *  successor row it showed. It must still be the row's successor — the BOM may
   *  have moved on since the page loaded. No "outdated" gate: the MO page offers
   *  every superseded row, whatever its rev significance. */
  private async acceptTarget(mark: { bom_assembly_id: number; bom_assembly: BomAssemblyLike }, targetId: number) {
    const stale = () => new ConflictException('BOM เปลี่ยนอีกแล้ว — เปิด BOM update ใหม่')
    const succ = await this.lineage.successorOf(this.prisma, mark.bom_assembly_id)
    if (succ.kind !== 'replaced' || succ.row.id !== targetId) throw stale()
    const latestAsm = await this.prisma.bom_assembly.findFirst({ where: { id: targetId } })
    if (!latestAsm) throw stale()
    const cmp = this.classifyAssemblyDelta(mark.bom_assembly, latestAsm)
    const renamedTo = succ.renamedFrom ? { from: succ.renamedFrom, to: succ.row.assembly_mark, rename_ids: succ.renameIds } : null
    return { latestAsm, latestDispatchId: latestAsm.dispatch_id, deltaTypes: renamedTo ? ['RENAMED', ...cmp.delta_types] : cmp.delta_types, renamedTo }
  }

  /** Decision 14: per operation, Σ qty_planned of this mark across the MO's WOs
   *  (non-removed marks on non-CANCELLED WOs, on the original or the new row), as
   *  it will be after the accept, must not exceed the new BOM qty. Checked for
   *  this WO's operation and every operation a moved sibling is on (fix round 1).
   *  The MO row is locked like WO create (wo-auto-create.service.ts), then the
   *  counted mark rows, so the total can't change under the check. */
  private async assertWithinBomQty(
    tx: Prisma.TransactionClient,
    wo: { mo_id: number; source_routing_op_id: number | null },
    markId: number,
    originalId: number,
    newId: number,
    newQty: number,
    moved: { id: number }[],
    qtyFor: (woId: number, current: Prisma.Decimal | number) => number,
    bomQty: number,
  ) {
    await tx.$queryRaw`SELECT id FROM manufacturing_order WHERE id = ${wo.mo_id} FOR UPDATE`
    await tx.$queryRaw`SELECT wm.id FROM work_order_mark wm JOIN work_order w ON w.id = wm.work_order_id
      WHERE w.mo_id = ${wo.mo_id} AND wm.bom_assembly_id IN (${originalId}, ${newId}) AND wm.removed_at IS NULL AND w.status NOT IN ('CANCELLED', 'DONE')
      FOR UPDATE OF wm`
    const pool = await tx.work_order_mark.findMany({
      // DONE WOs are not counted (ruling 15): they are never moved by an accept
      where: { removed_at: null, bom_assembly_id: { in: [originalId, newId] }, work_order: { mo_id: wo.mo_id, status: { notIn: ['DONE', 'CANCELLED'] } } },
      select: { id: true, work_order_id: true, qty_planned: true, work_order: { select: { source_routing_op_id: true } } },
    })
    const movedIds = new Set(moved.map(m => m.id))
    const checked = new Set<number | null>([wo.source_routing_op_id])
    const totals = new Map<number | null, number>([[wo.source_routing_op_id, newQty]])
    for (const m of pool) {
      if (m.id === markId) continue
      const op = m.work_order.source_routing_op_id
      if (movedIds.has(m.id)) checked.add(op)
      totals.set(op, (totals.get(op) ?? 0) + (movedIds.has(m.id) ? qtyFor(m.work_order_id, m.qty_planned) : Number(m.qty_planned)))
    }
    for (const op of checked) {
      if ((totals.get(op) ?? 0) > bomQty + 1e-9) throw new BadRequestException(`จำนวนรวมเกิน BOM ใหม่ (${bomQty}) — ระบุจำนวนแต่ละ WO`)
    }
  }

  /**
   * Shared significance filter: a newer dispatch existing for the group
   * (`is_outdated: true`) is NOT by itself grounds to warn on a mark or a DRAFT
   * MO line — e.g. a re-upload can reintroduce an assembly with byte-identical
   * qty/weight/dims, in which case `delta_types` is genuinely empty.
   *
   * Ruling (Tao, 2026-10-26): only REV_UP, RENAMED or REMOVED is "significant" —
   * a QTY/SPEC change without a rev rise no longer alerts. Legacy exception: when
   * the mark's OWN snapshotted row predates per-mark revs (`legacy`, rev_source
   * null — a missing flag counts as legacy), the old rule stands: RENAMED / REMOVED /
   * SPEC_CHANGED / qty decrease (a qty increase alone is informational). Shared by
   * `computeOutdatedWoIds()`'s list-badge loop and
   * `ManufacturingOrdersService.findOne()`'s stale-line-warning check.
   */
  isSignificantDelta(cmp: { delta_types: string[]; delta_details: Record<string, unknown> | null; legacy?: boolean }): boolean {
    const t = cmp.delta_types
    if (t.includes('REV_UP') || t.includes('RENAMED') || t.includes('REMOVED')) return true
    if (cmp.legacy === false) return false
    const qtyDelta = cmp.delta_details?.qty as { from: number; to: number } | undefined
    const isQtyDecrease = t.includes('QTY_CHANGED') && !!qtyDelta && qtyDelta.to < qtyDelta.from
    return t.includes('SPEC_CHANGED') || isQtyDecrease
  }

  // ── BOM-version helpers ─────────────────────────────────────────────────────
  /**
   * Given an already-loaded assembly and the (project, zone, sub_zone) group it
   * belongs to, find the currently ACTIVE assembly row for the same
   * assembly_mark anywhere in the group and classify the delta (REMOVED /
   * QTY_CHANGED / SPEC_CHANGED) against it.
   *
   * Task 6 (Sprint 20 WO BOM-Version Hold false-positive bugfix): the lookup is a
   * direct `status: 'ACTIVE'` query scoped to the mark + group, NOT to "the single
   * most-recently-uploaded dispatch in the group". Main and Acc slots — and, more
   * generally, any two dispatches in the same group — are uploaded independently,
   * so the newest dispatch overall is not necessarily the dispatch that owns this
   * mark's current active row.
   *
   * Deliberately not `private` — `ManufacturingOrdersService` (Task 5) calls it
   * directly for stale-assembly warnings.
   */
  async compareAssemblyToLatest(
    assembly: BomAssemblyLike,
    group: { project_id: number; zone_id: number; sub_zone_id: number | null },
  ) {
    // A pre-shop mark is compared with the real BOM on its MO, where the user
    // decides every value (2026-10-08) — never a WO-level "newer version".
    // Only the MO page's pre-shop (revision 0) is that; a BOM-page pre-shop
    // (revision ≥ 1, MO follows the BOM 2026-11-26) is a BOM version — its latest
    // is the row that replaced it (BomLineageService.successorOf).
    const own = await this.prisma.bom_dispatch.findUnique({ where: { id: assembly.dispatch_id }, select: { source: true, revision: true } })
    if (own?.source === 'PRE_SHOP') {
      if (!own.revision) return this.classifyAssemblyDelta(assembly, assembly)
      const succ = await this.lineage.successorOf(this.prisma, assembly.id)
      if (succ.kind === 'current' || succ.kind === 'mo_owned') return this.classifyAssemblyDelta(assembly, assembly)
      const row = succ.kind === 'replaced' ? await this.prisma.bom_assembly.findFirst({ where: { id: succ.row.id } }) : null
      if (succ.kind !== 'replaced' || !row) return this.classifyAssemblyDelta(assembly, null)
      const cmp = this.classifyAssemblyDelta(assembly, row)
      if (!succ.renamedFrom) return cmp
      return { ...cmp, is_outdated: true, delta_types: ['RENAMED', ...cmp.delta_types],
        delta_details: { ...(cmp.delta_details ?? {}), renamed: { from: succ.renamedFrom, to: succ.row.assembly_mark, rename_ids: succ.renameIds } } }
    }

    // Name reuse (fix round 1, 2026-10-21 — controller ruling: the spec's name-reuse
    // rule beats an own-name-first lookup): resolve a forward rename pair from THIS
    // row's OWN dispatch first. A confirmed pair always wins over a same-named ACTIVE
    // row that appeared later and reused the name for an unrelated piece — an
    // own-name lookup done first would otherwise silently match that unrelated row.
    const next = followRenames(await this.alias.renamesFor(group), 'ASSEMBLY', assembly.assembly_mark, assembly.dispatch_id)
    if (next.name !== assembly.assembly_mark) {
      const renamed = await this.prisma.bom_assembly.findFirst({
        where: { assembly_mark: next.name, status: 'ACTIVE', dispatch: { project_id: group.project_id, zone_id: group.zone_id, sub_zone_id: group.sub_zone_id, source: { not: 'PRE_SHOP' } } },
      })
      if (!renamed) return this.classifyAssemblyDelta(assembly, null)
      const cmp = this.classifyAssemblyDelta(assembly, renamed)
      return { ...cmp, is_outdated: true, delta_types: ['RENAMED', ...cmp.delta_types],
        delta_details: { ...(cmp.delta_details ?? {}), renamed: { from: assembly.assembly_mark, to: next.name, rename_ids: next.ids } } }
    }

    // No forward pair from this row's own dispatch — own-name lookup, as before.
    const latestAsm = await this.prisma.bom_assembly.findFirst({
      where: {
        assembly_mark: assembly.assembly_mark,
        status: 'ACTIVE',
        dispatch: { project_id: group.project_id, zone_id: group.zone_id, sub_zone_id: group.sub_zone_id, source: { not: 'PRE_SHOP' } },
      },
    })
    return this.classifyAssemblyDelta(assembly, latestAsm)
  }

  /**
   * Pure delta classifier extracted from `compareAssemblyToLatest()` (Task 8, Sprint 20 WO
   * BOM-Version Hold): given a mark's own snapshotted assembly and the assembly currently
   * ACTIVE for the same mark+group (or `null` if none exists), classifies is_outdated /
   * delta_types / delta_details. No DB access — this is the ONE place "what counts as a
   * meaningful BOM change" is defined. Shared by `compareAssemblyToLatest()` (single-mark
   * path: one `findFirst` per call — `markVersionStatus()`, `ManufacturingOrdersService.findOne()`)
   * and `computeOutdatedWoIds()` (list path: one batched query for every WO/mark on the page,
   * no per-row lookups).
   */
  private classifyAssemblyDelta(
    assembly: BomAssemblyLike,
    latestAsm: BomAssemblyLike | null,
  ): { is_outdated: boolean; delta_types: string[]; delta_details: Record<string, unknown> | null; latest_dispatch_id: number; latest_assembly_id: number | null; legacy: boolean } {
    // No ACTIVE row anywhere in the group for this mark → genuinely removed.
    // (No "latest dispatch for the group" concept survives this fix to report here —
    // fall back to the mark's own dispatch, mirroring the pre-Task-6 fallback shape.)
    if (!latestAsm) {
      return {
        is_outdated: true,
        delta_types: ['REMOVED'],
        delta_details: null,
        latest_dispatch_id: assembly.dispatch_id,
        latest_assembly_id: null,
        legacy: false, // REMOVED alerts either way
      }
    }

    // The currently ACTIVE row for this mark IS this mark's own snapshotted row →
    // already on the latest version for this group, nothing to alert.
    if (latestAsm.id === assembly.id) {
      return {
        is_outdated: false,
        delta_types: [],
        delta_details: null,
        latest_dispatch_id: latestAsm.dispatch_id,
        latest_assembly_id: latestAsm.id,
        legacy: assembly.rev_source == null,
      }
    }

    const delta_types: string[] = []
    const delta_details: Record<string, unknown> = {}
    const fromQty = Number(assembly.qty ?? 0)
    const toQty = Number(latestAsm.qty ?? 0)
    if (fromQty !== toQty) {
      delta_types.push('QTY_CHANGED')
      delta_details.qty = { from: fromQty, to: toQty }
    }
    const fromSpec = this.specOf(assembly)
    const toSpec = this.specOf(latestAsm)
    if (JSON.stringify(fromSpec) !== JSON.stringify(toSpec)) {
      delta_types.push('SPEC_CHANGED')
      delta_details.spec = { from: fromSpec, to: toSpec }
    }
    // Per-mark BOM rev (2026-10-26): the alert fires on every rev rise, even a
    // hand-raised one with no data change ("แบบเปลี่ยน detail การผลิตก็อาจส่งผลกระทบ").
    const fromRev = assembly.rev ?? 0
    const toRev = latestAsm.rev ?? 0
    if (toRev > fromRev) {
      delta_types.push('REV_UP')
      delta_details.rev = { from: fromRev, to: toRev }
    }

    // Ruling (Tao, 2026-10-26): a newer row alerts only when its rev went up
    // (RENAMED is added by compareAssemblyToLatest, REMOVED above). Legacy
    // exception, decided from the mark's OWN snapshotted row (rev_source null =
    // it predates per-mark revs): today's rule — any different ACTIVE row is
    // "outdated" (accept can re-point parts-only changes) and isSignificantDelta()
    // keeps the old alert rule. Deciding it from the latest row would drop the
    // alert of a WO on a legacy row the moment an unchanged upload writes
    // CARRIED rev 0 rows.
    const legacy = assembly.rev_source == null
    return {
      is_outdated: legacy || delta_types.includes('REV_UP'),
      delta_types,
      delta_details: Object.keys(delta_details).length ? delta_details : null,
      latest_dispatch_id: latestAsm.dispatch_id,
      latest_assembly_id: latestAsm.id,
      legacy,
    }
  }

  private specOf(a: {
    name?: string | null
    weight_kg: Prisma.Decimal | null
    surface_area_m2: Prisma.Decimal | null
    length_mm: Prisma.Decimal | null
    width_mm: Prisma.Decimal | null
    height_mm: Prisma.Decimal | null
    attributes: Prisma.JsonValue
  }) {
    return {
      name: a.name?.trim() || null, // every value (2026-10-09)
      weight_kg: a.weight_kg ? Number(a.weight_kg) : null,
      surface_area_m2: a.surface_area_m2 ? Number(a.surface_area_m2) : null,
      length_mm: a.length_mm ? Number(a.length_mm) : null,
      width_mm: a.width_mm ? Number(a.width_mm) : null,
      height_mm: a.height_mm ? Number(a.height_mm) : null,
      attributes: a.attributes ?? {},
    }
  }

  /**
   * Set of WO ids where ANY non-removed mark's snapshotted assembly is
   * significantly behind the currently ACTIVE row for its mark — i.e.
   * `is_outdated: true` badge on the list (T-WO.09). Multi-mark redesign: a WO
   * can carry several marks in unrelated BOM-version states, so this rolls them
   * up to one boolean per WO (any-significant-mark, not "the WO's one mark").
   *
   * Batched, mark-level equivalent of `bomVersionStatus()` /
   * `compareAssemblyToLatest()`: does NOT issue one `bom_assembly` query per
   * mark (`findAll()` is unpaginated — dozens-to-hundreds of WOs per call,
   * each with potentially several marks). Instead:
   *   1. Collect every row's marks' distinct (assembly_mark, project_id,
   *      zone_id, sub_zone_id) tuples from the already-loaded
   *      `marks[].bom_assembly.dispatch` (WO_LIST_INCLUDE already carries
   *      everything this needs — no extra fields required).
   *   2. ONE query fetches the currently-ACTIVE bom_assembly row for every such tuple.
   *   3. Each mark is classified in-memory via `classifyAssemblyDelta()` — the same pure
   *      comparison `compareAssemblyToLatest()` uses — and gated through
   *      `isSignificantDelta(); a WO is flagged the moment any one of its marks qualifies.
   */
  private async computeOutdatedWoIds(
    rows: Prisma.work_orderGetPayload<{ include: typeof WO_LIST_INCLUDE }>[],
  ): Promise<Set<number>> {
    const keyOf = (mark: string, projectId: number, zoneId: number, subZoneId: number | null) =>
      `${mark}::${projectId}/${zoneId}/${subZoneId ?? 'null'}`

    const tuples = new Map<
      string,
      { assembly_mark: string; project_id: number; zone_id: number; sub_zone_id: number | null }
    >()
    for (const r of rows) {
      for (const m of r.marks) {
        const d = m.bom_assembly.dispatch
        const key = keyOf(m.bom_assembly.assembly_mark, d.project_id, d.zone_id, d.sub_zone_id)
        if (!tuples.has(key)) {
          tuples.set(key, {
            assembly_mark: m.bom_assembly.assembly_mark,
            project_id: d.project_id,
            zone_id: d.zone_id,
            sub_zone_id: d.sub_zone_id,
          })
        }
      }
    }
    if (tuples.size === 0) return new Set()

    // Single batched query — NOT one per mark. `dispatch` is included (not just
    // dispatch_id) because the currently-ACTIVE row for a tuple may live on a dispatch
    // none of `rows` reference at all (e.g. a brand-new upload nobody has snapshotted yet).
    const activeRows = await this.prisma.bom_assembly.findMany({
      where: {
        status: 'ACTIVE',
        OR: [...tuples.values()].map((t) => ({
          assembly_mark: t.assembly_mark,
          dispatch: { project_id: t.project_id, zone_id: t.zone_id, sub_zone_id: t.sub_zone_id, source: { not: 'PRE_SHOP' } },
        })),
      },
      include: { dispatch: { select: { project_id: true, zone_id: true, sub_zone_id: true } } },
    })

    // At most one ACTIVE row is expected per (mark, group) by design (supersession stamps
    // the old row INACTIVE on re-upload) — same assumption compareAssemblyToLatest()'s
    // findFirst() already makes. Last-wins here is no worse than that arbitrary pick.
    const activeByKey = new Map<string, (typeof activeRows)[number]>()
    for (const a of activeRows) {
      activeByKey.set(keyOf(a.assembly_mark, a.dispatch.project_id, a.dispatch.zone_id, a.dispatch.sub_zone_id), a)
    }

    // Ruling 12 (MO follows the BOM): only MO-page pre-shop (revision 0) is
    // "decided on the MO"; a BOM-page pre-shop row (revision ≥ 1) resolves its
    // latest through successorOf, same as compareAssemblyToLatest (renames too).
    // One lookup per such row, cached — these rows are few.
    const bomPreshop = new Map<number, ReturnType<WorkOrdersService['compareAssemblyToLatest']>>()
    const outdated = new Set<number>()
    for (const r of rows) {
      for (const m of r.marks) {
        const d = m.bom_assembly.dispatch
        const key = keyOf(m.bom_assembly.assembly_mark, d.project_id, d.zone_id, d.sub_zone_id)
        let cmp
        if (d.source === 'PRE_SHOP' && d.revision >= 1) {
          if (!bomPreshop.has(m.bom_assembly.id)) bomPreshop.set(m.bom_assembly.id, this.compareAssemblyToLatest(m.bom_assembly, d))
          cmp = await bomPreshop.get(m.bom_assembly.id)!
        } else {
          const latest = d.source === 'PRE_SHOP' ? m.bom_assembly : activeByKey.get(key) ?? null // MO pre-shop: decided on the MO
          cmp = this.classifyAssemblyDelta(m.bom_assembly, latest)
        }
        if (cmp.is_outdated && this.isSignificantDelta(cmp)) {
          outdated.add(r.id)
          break
        }
      }
    }
    return outdated
  }
}
