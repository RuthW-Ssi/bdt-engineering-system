import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { markKey } from '../cutting-plan-plate-test/nc-plate'
import { PRESHOP_TEMPLATE_CODE } from '../manufacturing-orders/preshop/preshop-op'
import { hasPermission } from '../../common/permissions/permission-map'
import type { JwtPayload } from '../auth/auth.service'
import { KitService } from './kit.service'
import type { KitStage, KitResult } from './kit-allocation'
import { PP_KIT_LOCK } from './kit-issue-rules'
import { logPpChanges, PP_ENTITY } from './pp-history'
import {
  evaluateGate, GateEvaluation, GateMarkInput, GateMode, GateResult, gateMode, gateNote, holdsSets, needOf, voidGateError,
} from './kit-gate'

type Db = Prisma.TransactionClient

/** What KitIssueService.void() asks the gate before voiding (inside its tx, under the project's kit lock). */
export interface VoidGateQuery {
  issue_id: number
  project_id: number
  zone_id: number
  assembly_mark: string
  stage: 'BU' | 'FIT'
  sets: number // sets the void takes away
}

/** Result of the gate on one WO (merged over the WO's projects — in practice one). */
export interface WoGate extends GateEvaluation {
  wo_id: number
  wo_code: string
  op_id: number | null
}

export interface ReleaseGateOutcome extends GateEvaluation { overridden: boolean; override_reason: string | null }

/** Permission that may override the gate and set the gate mode (plan §6 Q7). */
export const GATE_OVERRIDE_PERMISSION = { module: 'part-production', action: 'delete' } as const

const MODE_RANK: Record<GateMode, number> = { OFF: 0, WARN: 1, BLOCK: 2 }
const RESULT_RANK: Record<GateResult, number> = { OFF: 0, PASS: 1, WARN: 2, BLOCK: 3 }

// Part Production P2 — WO release kit gate (exported to WorkOrdersModule). Rules: kit-gate.ts. Effective issued sets
// come from KitService.projectKits() (the same allocation the kit pages show), so the gate and the kit status agree.
@Injectable()
export class KitGateService {
  constructor(private readonly prisma: PrismaService, private readonly kits: KitService) {}

  // ── settings ──
  async modeOf(projectId: number, db: Db | PrismaService = this.prisma): Promise<GateMode> {
    const row = await db.pp_project_setting.findUnique({ where: { project_id: projectId }, select: { kit_gate_mode: true } })
    return gateMode(row?.kit_gate_mode)
  }

  async getSetting(projectId: number) {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { id: true, project_code: true, name: true } })
    if (!project) throw new NotFoundException(`Project ${projectId} not found`)
    const row = await this.prisma.pp_project_setting.findUnique({ where: { project_id: projectId }, select: { kit_gate_mode: true, write_uid: true, write_date: true } })
    return { project_id: projectId, project_code: project.project_code, kit_gate_mode: gateMode(row?.kit_gate_mode), write_uid: row?.write_uid ?? null, write_date: row?.write_date ?? null }
  }

  async putSetting(projectId: number, mode: GateMode, uid: number) {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { id: true } })
    if (!project) throw new NotFoundException(`Project ${projectId} not found`)
    await this.prisma.$transaction(async tx => {
      const old = await tx.pp_project_setting.findUnique({ where: { project_id: projectId }, select: { kit_gate_mode: true } })
      const before = gateMode(old?.kit_gate_mode)
      await tx.pp_project_setting.upsert({
        where: { project_id: projectId },
        create: { project_id: projectId, kit_gate_mode: mode, write_uid: uid },
        update: { kit_gate_mode: mode, write_uid: uid },
      })
      if (before !== mode) await logPpChanges(tx, uid, { entity: PP_ENTITY.SETTING, entityId: projectId, field: 'kit_gate_mode', oldValue: before, newValue: mode })
    })
    return this.getSetting(projectId)
  }

  // ── gate evaluation ──
  private async preshopOpIds(db: Db | PrismaService): Promise<Set<number>> {
    const ops = await db.mrp_routing_workcenter.findMany({ where: { template: { code: PRESHOP_TEMPLATE_CODE } }, select: { id: true } })
    return new Set(ops.map(o => o.id))
  }

  private static stageOf(opId: number | null, preshop: Set<number>): KitStage {
    return opId != null && preshop.has(opId) ? 'BU' : 'FIT'
  }

  /** Effective issued sets + stage kit status of (zone, mark) from the project's kit allocation. */
  private static kitOf(result: KitResult, zoneId: number, mark: string, stage: KitStage): Pick<GateMarkInput, 'issued' | 'kit_status'> {
    const key = markKey(mark)
    const hits = result.assemblies.filter(a => a.zone.id === zoneId && markKey(a.mark) === key).map(a => (stage === 'BU' ? a.kits.bu : a.kits.fit))
    if (!hits.length) return { issued: 0, kit_status: 'NO_KIT' }
    const real = hits.filter(k => k.status !== 'NA')
    if (!real.length) return { issued: 0, kit_status: 'NA' }
    const best = real.reduce((b, k) => (k.sets_issued > b.sets_issued ? k : b))
    return { issued: best.sets_issued, kit_status: best.status }
  }

  /** Gate of one WO. `onlyActive` = skip projects whose mode is OFF (release path); the preview evaluates all. */
  async evaluateWo(db: Db | PrismaService, woId: number, onlyActive: boolean, lock?: (projectIds: number[]) => Promise<void>): Promise<WoGate | null> {
    const wo = await db.work_order.findUnique({
      where: { id: woId },
      select: {
        id: true, wo_code: true, source_routing_op_id: true,
        marks: { where: { removed_at: null }, select: { qty_planned: true, bom_assembly: { select: { assembly_mark: true, dispatch: { select: { project_id: true, zone_id: true } } } } } },
      },
    })
    if (!wo) throw new NotFoundException(`Work order ${woId} not found`)
    // need per (project, zone, mark key)
    type Need = { project_id: number; zone_id: number; mark: string; key: string; need: number }
    const needs = new Map<string, Need>()
    for (const m of wo.marks) {
      const { project_id, zone_id } = m.bom_assembly.dispatch
      const key = markKey(m.bom_assembly.assembly_mark)
      const k = `${project_id}|${zone_id}|${key}`
      const had = needs.get(k)
      if (had) had.need += needOf(m.qty_planned)
      else needs.set(k, { project_id, zone_id, mark: m.bom_assembly.assembly_mark.trim(), key, need: needOf(m.qty_planned) })
    }
    const projectIds = [...new Set([...needs.values()].map(n => n.project_id))].sort((a, b) => a - b)
    const modes = new Map<number, GateMode>()
    for (const p of projectIds) modes.set(p, await this.modeOf(p, db))
    const active = projectIds.filter(p => !onlyActive || modes.get(p) !== 'OFF')
    if (!active.length) return null
    if (lock) await lock(active)

    const stage = KitGateService.stageOf(wo.source_routing_op_id, await this.preshopOpIds(db))
    // Released on OTHER WOs of the same operation, same assemblies (non-removed marks only).
    const others = await db.work_order_mark.findMany({
      where: {
        removed_at: null,
        work_order: { id: { not: wo.id }, source_routing_op_id: wo.source_routing_op_id, status: { in: ['RELEASED', 'IN_PROGRESS', 'PAUSED', 'DONE', 'ON_HOLD'] } },
        bom_assembly: { dispatch: { project_id: { in: active } } },
      },
      select: { qty_planned: true, work_order: { select: { status: true, released_at: true } }, bom_assembly: { select: { assembly_mark: true, dispatch: { select: { project_id: true, zone_id: true } } } } },
    })
    const released = new Map<string, number>()
    for (const o of others) {
      if (!holdsSets(o.work_order)) continue
      const d = o.bom_assembly.dispatch
      const k = `${d.project_id}|${d.zone_id}|${markKey(o.bom_assembly.assembly_mark)}`
      if (needs.has(k)) released.set(k, (released.get(k) ?? 0) + needOf(o.qty_planned))
    }

    let mode: GateMode = 'OFF'
    const merged: WoGate = { wo_id: wo.id, wo_code: wo.wo_code, op_id: wo.source_routing_op_id, mode, stage, result: 'OFF', marks: [], shortages: [] }
    for (const p of active) {
      const { result } = await this.kits.projectKits(p, db as Db)
      const pm = modes.get(p)!
      if (MODE_RANK[pm] > MODE_RANK[mode]) mode = pm
      const inputs: GateMarkInput[] = [...needs.entries()].filter(([, n]) => n.project_id === p).map(([k, n]) => ({
        assembly_mark: n.mark, need: n.need, released: released.get(k) ?? 0, ...KitGateService.kitOf(result, n.zone_id, n.mark, stage),
      }))
      const e = evaluateGate(pm, stage, inputs)
      merged.marks.push(...e.marks)
      if (e.result !== 'OFF') merged.shortages.push(...e.shortages)
      if (RESULT_RANK[e.result] > RESULT_RANK[merged.result]) merged.result = e.result
    }
    merged.mode = mode
    return merged
  }

  private lockProjects(tx: Db) {
    return async (projectIds: number[]) => {
      for (const p of projectIds) await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(${PP_KIT_LOCK}::int, ${p}::int)) l`
    }
  }

  canOverride(user?: Pick<JwtPayload, 'sub' | 'role'> | null): Promise<boolean> {
    if (!user) return Promise.resolve(false)
    return hasPermission(this.prisma, user.sub, user.role, GATE_OVERRIDE_PERMISSION.module, GATE_OVERRIDE_PERMISSION.action)
  }

  /** GET /gate/wo/:woId — what the gate would say now (no lock, every project, also when OFF). */
  async preview(woId: number, user?: Pick<JwtPayload, 'sub' | 'role'> | null) {
    const g = await this.evaluateWo(this.prisma, woId, false)
    const can_override = await this.canOverride(user)
    if (!g) {
      const wo = await this.prisma.work_order.findUnique({ where: { id: woId }, select: { id: true, wo_code: true, source_routing_op_id: true } })
      const stage = KitGateService.stageOf(wo!.source_routing_op_id, await this.preshopOpIds(this.prisma))
      return { wo_id: wo!.id, wo_code: wo!.wo_code, op_id: wo!.source_routing_op_id, mode: 'OFF' as GateMode, stage, result: 'OFF' as const, marks: [], shortages: [], can_override }
    }
    return { ...g, can_override }
  }

  /**
   * Called by WorkOrdersService.transition('release') inside its transaction, BEFORE claimStatus. Returns null when
   * every project of the WO is OFF (nothing read beyond the settings, nothing written). Otherwise takes the projects'
   * kit locks (same lock as kit issue / void), evaluates, and:
   *  PASS → outcome; WARN → outcome + EDIT event with the shortage note; BLOCK without override → 409 KIT_GATE;
   *  BLOCK with kit_override_reason → 403 unless part-production:delete, else outcome + event + cutting_plan_change.
   */
  async checkRelease(tx: Db, woId: number, opts: { override_reason?: string | null; user?: Pick<JwtPayload, 'sub' | 'role'> | null; userName: string }): Promise<ReleaseGateOutcome | null> {
    const g = await this.evaluateWo(tx, woId, true, this.lockProjects(tx))
    if (!g) return null
    const reason = opts.override_reason?.trim() || null
    if (g.result === 'BLOCK') {
      const can = await this.canOverride(opts.user)
      if (!reason) {
        throw new ConflictException({
          code: 'KIT_GATE',
          message: `Kit-${g.stage} not issued for ${g.shortages.map(s => s.assembly_mark).join(', ')} — issue the kit first${can ? ' or override with a reason' : ''}`,
          mode: g.mode, stage: g.stage, shortages: g.shortages, can_override: can,
        })
      }
      if (!can) throw new ForbiddenException('Overriding the kit gate needs part-production delete permission')
      const note = gateNote(g, reason)
      await tx.work_order_event.create({ data: { work_order_id: woId, event_type: 'EDIT', notes: note, recorded_by: opts.userName } })
      await logPpChanges(tx, opts.user!.sub, { entity: PP_ENTITY.WO_GATE, entityId: woId, field: 'kit_gate_override', oldValue: null, newValue: note.slice(0, 2000) })
      return { ...g, overridden: true, override_reason: reason }
    }
    if (g.result === 'WARN') {
      await tx.work_order_event.create({ data: { work_order_id: woId, event_type: 'EDIT', notes: gateNote(g), recorded_by: opts.userName } })
    }
    return { ...g, overridden: false, override_reason: null }
  }

  /** Hook called by KitIssueService.void() (inside its tx, under the project's kit lock) before anything is written:
   *  why the void would leave effective issued sets of (assembly, stage) below the sets already released to WOs on any
   *  operation of that stage, or null when it may go ahead. Runs whatever the gate mode (a void never orphans a WO). */
  async voidBlockReason(tx: Db, q: VoidGateQuery): Promise<string | null> {
    const key = markKey(q.assembly_mark)
    const preshop = await this.preshopOpIds(tx)
    const rows = await tx.work_order_mark.findMany({
      where: {
        removed_at: null,
        work_order: { status: { in: ['RELEASED', 'IN_PROGRESS', 'PAUSED', 'DONE', 'ON_HOLD'] } },
        bom_assembly: { dispatch: { project_id: q.project_id, zone_id: q.zone_id } },
      },
      select: { qty_planned: true, work_order: { select: { status: true, released_at: true, source_routing_op_id: true } }, bom_assembly: { select: { assembly_mark: true } } },
    })
    const byOp = new Map<number | null, number>()
    for (const r of rows) {
      if (markKey(r.bom_assembly.assembly_mark) !== key || !holdsSets(r.work_order)) continue
      if (KitGateService.stageOf(r.work_order.source_routing_op_id, preshop) !== q.stage) continue
      const op = r.work_order.source_routing_op_id
      byOp.set(op, (byOp.get(op) ?? 0) + needOf(r.qty_planned))
    }
    if (![...byOp.values()].some(v => v > 0)) return null
    const { result } = await this.kits.projectKits(q.project_id, tx)
    const kit = KitGateService.kitOf(result, q.zone_id, q.assembly_mark, q.stage)
    if (kit.kit_status === 'NA' || kit.kit_status === 'NO_KIT') return null
    const opIds = [...byOp.keys()].filter((o): o is number => o != null)
    const codes = new Map((opIds.length ? await tx.mrp_routing_workcenter.findMany({ where: { id: { in: opIds } }, select: { id: true, op_code: true, name: true } }) : []).map(o => [o.id, `${o.op_code} ${o.name}`]))
    return voidGateError(q.stage, q.assembly_mark, kit.issued, q.sets, [...byOp.entries()].map(([op, released]) => ({ op: op == null ? 'an operation' : codes.get(op) ?? `operation ${op}`, released })))
  }
}
