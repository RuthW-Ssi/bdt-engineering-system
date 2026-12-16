import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { coCode, plateCode } from './co-rules'
import { KitService, asmKey, stageSummary } from './kit.service'
import { KitGateService } from './kit-gate.service'
import { BU_STATUS, buPieceCode, buTransitionError, kitIssueCode, PP_KIT_LOCK } from './kit-issue-rules'
import { LOCATION, LOCATION_KIND } from './locations'
import { logPpChanges, PP_ENTITY } from './pp-history'
import { STOCK_REF, writeStockMoves } from './stock-moves'
import { buScanUrl, tagQrDataUrl } from './tag-label'
import type { BuPieceListQueryDto } from './dto/buildup.dto'

// Part Production P2 — BU pieces (IN_PROCESS → IN_STOCK → ISSUED; IN_PROCESS / IN_STOCK → SCRAPPED) and the
// build-up board (plan p2-dev-plan.md §3 BU piece). Kit issue / void live in KitIssueService.
@Injectable()
export class BuildupService {
  constructor(private readonly prisma: PrismaService, private readonly kits: KitService, private readonly gate: KitGateService) {}

  async list(q: BuPieceListQueryDto) {
    const rows = await this.prisma.pp_bu_piece.findMany({
      where: { ...(q.project_id && { project_id: q.project_id }), ...(q.status && { status: q.status }) },
      select: {
        id: true, project_id: true, zone: { select: { id: true, code: true, label: true } }, assembly_mark: true, bom_assembly_id: true,
        kit_issue_id: true, status: true, location: true, done_at: true, scrap_reason: true, create_date: true,
      },
      orderBy: { id: 'desc' },
      take: 1000, // ponytail: newest 1000, add paging when a project passes that
    })
    return rows.map(r => ({ ...r, code: buPieceCode(r.id), kit_issue_code: kitIssueCode(r.kit_issue_id) }))
  }

  /** One BU piece (QR scan page): its Kit-BU with the heat of every plate it was cut from, and the Kit-FIT that took it. */
  async get(id: number) {
    const p = await this.prisma.pp_bu_piece.findUnique({
      where: { id },
      select: {
        id: true, project: { select: { id: true, project_code: true, name: true } }, zone: { select: { id: true, code: true, label: true } },
        assembly_mark: true, bom_assembly_id: true, status: true, location: true, done_at: true, done_uid: true, scrap_reason: true, create_date: true,
        kit_issue: {
          select: {
            id: true, stage: true, sets: true, status: true, issued_at: true,
            lines: {
              select: { part_mark: true, qty: true, tag: { select: { id: true, co: { select: { id: true, plate: { select: { id: true, heat_no: true, production_lot: true, grade: true, thick_mm: true } } } } } } },
              orderBy: { id: 'asc' },
            },
          },
        },
        fit_lines: { select: { issue: { select: { id: true, status: true, issued_at: true, to_location: true } } } },
      },
    })
    if (!p) throw new NotFoundException(`BU piece ${id} not found`)
    const url = buScanUrl(p.id)
    return {
      ...p,
      code: buPieceCode(p.id),
      can_done: !buTransitionError('done', p.status),
      can_scrap: !buTransitionError('scrap', p.status),
      kit_issue: {
        id: p.kit_issue.id, code: kitIssueCode(p.kit_issue.id), stage: p.kit_issue.stage, sets: p.kit_issue.sets, status: p.kit_issue.status, issued_at: p.kit_issue.issued_at,
        // Heat trace: every part of the Kit-BU (all sets of the issue share these tags).
        lines: p.kit_issue.lines.map(l => ({
          part_mark: l.part_mark, qty: l.qty, tag_id: l.tag?.id ?? null,
          co_code: l.tag ? coCode(l.tag.co.id) : null,
          plate_code: l.tag?.co.plate ? plateCode(l.tag.co.plate.id) : null,
          heat_no: l.tag?.co.plate?.heat_no ?? null, production_lot: l.tag?.co.plate?.production_lot ?? null,
          grade: l.tag?.co.plate?.grade ?? null, thick_mm: l.tag?.co.plate?.thick_mm == null ? null : Number(l.tag.co.plate.thick_mm),
        })),
      },
      fit_issues: p.fit_lines.map(f => ({ ...f.issue, code: kitIssueCode(f.issue.id) })),
      label: { url, qr: await tagQrDataUrl(url) },
    }
  }

  /** "BU done" scan: IN_PROCESS → IN_STOCK at an active BU_STOCK location (default BU/Stock). */
  async done(id: number, location: string | undefined, uid: number) {
    const head = await this.prisma.pp_bu_piece.findUnique({ where: { id }, select: { project_id: true } })
    if (!head) throw new NotFoundException(`BU piece ${id} not found`)
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(${PP_KIT_LOCK}::int, ${head.project_id}::int)) l`
      const p = await tx.pp_bu_piece.findUnique({ where: { id }, select: { id: true, status: true, location: true } })
      if (!p) throw new NotFoundException(`BU piece ${id} not found`)
      const err = buTransitionError('done', p.status)
      if (err) throw new ConflictException(err)
      const code = location?.trim() || LOCATION.BU_STOCK
      const loc = await tx.pp_location.findUnique({ where: { code }, select: { code: true, kind: true, active: true } })
      if (!loc || !loc.active || loc.kind !== LOCATION_KIND.BU_STOCK) throw new BadRequestException(`Location ${code} is not an active BU_STOCK location`)
      const now = new Date()
      const res = await tx.pp_bu_piece.updateMany({ where: { id, status: BU_STATUS.IN_PROCESS }, data: { status: BU_STATUS.IN_STOCK, location: loc.code, done_uid: uid, done_at: now } })
      if (res.count === 0) throw new ConflictException('The BU piece was changed by someone else — reload and try again')
      await writeStockMoves(tx, { bu_piece_id: id, from: p.location, to: loc.code, reason: 'BU_DONE', ref: { type: STOCK_REF.BU, id }, uid, at: now })
      await logPpChanges(tx, uid, { entity: PP_ENTITY.BU, entityId: id, field: 'status', oldValue: p.status, newValue: BU_STATUS.IN_STOCK })
      return { id, code: buPieceCode(id), status: BU_STATUS.IN_STOCK, location: loc.code, done_uid: uid, done_at: now }
    })
  }

  /** IN_PROCESS / IN_STOCK → SCRAPPED (final). The assembly's effective Kit-BU sets drop by one, so its plates show
   *  as needed again. Under the kit lock so a concurrent Kit-FIT cannot take the piece meanwhile. A scrap is a physical
   *  fact, so it is never refused: when it leaves Kit-BU below the sets already released to BU work orders, the gate's
   *  reason comes back as `gate_warning` and is written to the piece's history. */
  async scrap(id: number, reason: string, uid: number) {
    const head = await this.prisma.pp_bu_piece.findUnique({ where: { id }, select: { project_id: true } })
    if (!head) throw new NotFoundException(`BU piece ${id} not found`)
    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(${PP_KIT_LOCK}::int, ${head.project_id}::int)) l`
      const p = await tx.pp_bu_piece.findUnique({ where: { id }, select: { id: true, status: true, location: true, project_id: true, zone_id: true, assembly_mark: true, kit_issue_id: true } })
      if (!p) throw new NotFoundException(`BU piece ${id} not found`)
      const err = buTransitionError('scrap', p.status)
      if (err) throw new ConflictException(err)
      // Before the update: the gate must see the sets as they are now (issued − scrapped), minus this one piece.
      const gateWarning = await this.gate.voidBlockReason(tx, {
        issue_id: p.kit_issue_id, project_id: p.project_id, zone_id: p.zone_id, assembly_mark: p.assembly_mark, stage: 'BU', sets: 1, action: 'scrap',
      })
      const now = new Date()
      const res = await tx.pp_bu_piece.updateMany({ where: { id, status: p.status }, data: { status: BU_STATUS.SCRAPPED, scrap_reason: reason } })
      if (res.count === 0) throw new ConflictException('The BU piece was changed by someone else — reload and try again')
      await writeStockMoves(tx, { bu_piece_id: id, from: p.location, to: null, reason: 'SCRAP', ref: { type: STOCK_REF.BU, id }, note: reason, uid, at: now })
      await logPpChanges(tx, uid, [
        { entity: PP_ENTITY.BU, entityId: id, field: 'status', oldValue: p.status, newValue: `${BU_STATUS.SCRAPPED}: ${reason}` },
        ...(gateWarning ? [{ entity: PP_ENTITY.BU, entityId: id, field: 'kit_gate_warning', newValue: gateWarning }] : []),
      ])
      return { id, code: buPieceCode(id), status: BU_STATUS.SCRAPPED, scrap_reason: reason, gate_warning: gateWarning }
    })
  }

  /** Build-up board: assemblies with a Kit-BU (kit numbers from the project-wide allocation) and the live BU pieces. */
  async board(projectId: number) {
    const { project, result } = await this.kits.projectKits(projectId)
    const pieces = await this.prisma.pp_bu_piece.findMany({
      where: { project_id: projectId, status: { in: [BU_STATUS.IN_PROCESS, BU_STATUS.IN_STOCK] } },
      select: { id: true, zone_id: true, assembly_mark: true, status: true, location: true, create_date: true, done_at: true, kit_issue_id: true },
      orderBy: { id: 'asc' },
    })
    const idOf = new Map(result.assemblies.map(a => [asmKey(a.zone.id, a.mark), a.id]))
    const assemblies = result.assemblies
      .filter(a => a.kits.bu.status !== 'NA')
      .map(a => ({ id: a.id, mark: a.mark, name: a.name, qty: a.qty, zone: a.zone, kits: { bu: stageSummary(a.kits.bu), fit: stageSummary(a.kits.fit) } }))
    const count = (s: string) => assemblies.filter(a => a.kits.bu.status === s).length
    return {
      project,
      counts: {
        assemblies: assemblies.length,
        bu_ready: assemblies.filter(a => a.kits.bu.sets_ready > 0).length,
        bu_issued: count('ISSUED') + count('ISSUED_PARTIAL'),
        in_process: pieces.filter(p => p.status === BU_STATUS.IN_PROCESS).length,
        in_stock: pieces.filter(p => p.status === BU_STATUS.IN_STOCK).length,
        fit_ready: assemblies.filter(a => a.kits.fit.sets_ready > 0).length,
      },
      assemblies,
      pieces: pieces.map(p => ({ ...p, code: buPieceCode(p.id), kit_issue_code: kitIssueCode(p.kit_issue_id), assembly_id: idOf.get(asmKey(p.zone_id, p.assembly_mark)) ?? null })),
    }
  }
}
