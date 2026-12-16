import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { markKey } from '../cutting-plan-plate-test/nc-plate'
import { coCode, plateCode } from './co-rules'
import { KitService, KIT_DISPATCH_SOURCES, qcHold } from './kit.service'
import { KitGateService } from './kit-gate.service'
import {
  BU_STATUS, buPieceCode, KIT_ISSUE_STATUS, kitIssueCode, pickBuPieces, planTagLines, PP_KIT_LOCK, setsError,
  qc100Pending, STAGE_TO_DEFAULT, STAGE_TO_KIND, TagCandidate, voidError,
} from './kit-issue-rules'
import { LOCATION } from './locations'
import { ASM_PIECE_STATUS, createAssemblyPieces, markQtyTotal, pairBuPieces } from './assembly-piece-rules'
import { logPpChanges, PP_ENTITY, PpChange } from './pp-history'
import { STOCK_REF, StockMoveInput, writeStockMoves } from './stock-moves'
import { buildPieceLabels } from './assembly-piece-labels'
import { buScanUrl, kitIssueScanUrl, tagQrDataUrl } from './tag-label'
import type { IssueKitDto, KitIssueListQueryDto } from './dto/kit-issue.dto'

type Tx = Prisma.TransactionClient

// Part Production P2 — Kit-BU / Kit-FIT issue and void (plan p2-dev-plan.md §3 Kit issue, Void).
// Every issue / void of a project runs in one transaction under pg_advisory_xact_lock(PP_KIT_LOCK, project_id), reads
// the kit numbers inside that transaction, and updates tags / BU pieces conditionally on the values it read, so two
// concurrent issues of the last ready set give exactly one success and one 409. Moves + history in the same tx.
@Injectable()
export class KitIssueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly kits: KitService,
    private readonly gate: KitGateService,
  ) {}

  private lock(tx: Tx, projectId: number) {
    return tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(${PP_KIT_LOCK}::int, ${projectId}::int)) l`
  }

  async issue(dto: IssueKitDto, uid: number) {
    const asm = await this.prisma.bom_assembly.findFirst({
      where: { id: dto.assembly_id, status: 'ACTIVE', dispatch: { source: { in: KIT_DISPATCH_SOURCES } } },
      select: { id: true, assembly_mark: true, dispatch: { select: { project_id: true, zone_id: true } } },
    })
    if (!asm) throw new NotFoundException(`Assembly ${dto.assembly_id} not found or not ACTIVE`)
    const { project_id: projectId, zone_id: zoneId } = asm.dispatch
    const stage = dto.stage
    const asmMarkKey = markKey(asm.assembly_mark)

    return this.prisma.$transaction(async tx => {
      await this.lock(tx, projectId)
      const toCode = dto.to_location?.trim() || STAGE_TO_DEFAULT[stage]
      const loc = await tx.pp_location.findUnique({ where: { code: toCode }, select: { code: true, kind: true, active: true } })
      if (!loc || !loc.active || loc.kind !== STAGE_TO_KIND[stage]) throw new BadRequestException(`Location ${toCode} is not an active ${STAGE_TO_KIND[stage]} location`)

      // Kit numbers inside the lock: what earlier issues left is what this one can take.
      const { result, tags } = await this.kits.projectKits(projectId, tx)
      const kitAsm = result.assemblies.find(a => a.id === asm.id)
      if (!kitAsm) throw new NotFoundException(`Assembly ${dto.assembly_id} not found or not ACTIVE`)
      const kit = stage === 'BU' ? kitAsm.kits.bu : kitAsm.kits.fit
      const keys = new Set(kit.lines.map(l => l.key))
      // QC 100% hold: pieces of a Cutting Order cut under a capability override wait for its 100% QC (S30-QC100).
      const scannedHeld = (dto.lines ?? []).map(l => tags.get(l.tag_id)).filter((t): t is NonNullable<typeof t> => t != null && qcHold(t.co))
      if (scannedHeld.length) throw new ConflictException(qc100Pending(scannedHeld, 'cannot be issued to a kit until QC presses 100% QC done'))
      const setsErr = setsError(kit, stage, dto.sets)
      if (setsErr && kit.status !== 'NA' && kit.sets_qc_hold > 0) {
        const held = [...tags.values()].filter(t => t.co.status === 'CUT' && qcHold(t.co) && t.qty_sorted - (t.qty_issued ?? 0) > 0 && keys.has(markKey(t.order_part.drawing_part_no_version_no ?? '')))
        throw new ConflictException(qc100Pending(held, `are waiting for 100% QC: ${kit.sets_qc_hold} more set(s) of Kit-${stage} can be issued once QC is done. ${setsErr}`))
      }
      if (setsErr) throw kit.status === 'NA' ? new BadRequestException(setsErr) : new ConflictException(setsErr)

      // Tags of the kit marks on CUT Cutting Orders, fresh from the DB (cut time for FIFO, counters for the update).
      // QC-held tags are left out, so FIFO never picks them.
      const ids = [...tags.values()].filter(t => t.co.status === 'CUT' && !qcHold(t.co) && keys.has(markKey(t.order_part.drawing_part_no_version_no ?? ''))).map(t => t.id)
      const fresh = ids.length
        ? await tx.pp_part_tag.findMany({ where: { id: { in: ids } }, select: { id: true, qty_sorted: true, qty_issued: true, kit_location: true, order_part: { select: { drawing_part_no_version_no: true } }, co: { select: { cut_at: true } } } })
        : []
      const freshOf = new Map(fresh.map(t => [t.id, t]))
      const candidates: TagCandidate[] = fresh.map(t => ({ tag_id: t.id, mark: t.order_part.drawing_part_no_version_no, free: t.qty_sorted - t.qty_issued, cut_at: t.co.cut_at }))
      const plan = planTagLines(kit.lines, dto.sets, candidates, dto.lines)
      if ('error' in plan) throw dto.lines?.length ? new BadRequestException(plan.error) : new ConflictException(plan.error)

      // FIT of an assembly with a BU kit: one IN_STOCK BU piece of THIS assembly per set.
      let buPieces: { id: number; location: string }[] = []
      if (stage === 'FIT' && kit.bu_in_stock != null) {
        const inStock = (await tx.pp_bu_piece.findMany({
          where: { project_id: projectId, zone_id: zoneId, status: BU_STATUS.IN_STOCK },
          select: { id: true, assembly_mark: true, done_at: true, location: true },
        })).filter(p => markKey(p.assembly_mark) === asmMarkKey)
        const pick = pickBuPieces(dto.sets, inStock, dto.bu_piece_ids)
        if ('error' in pick) throw dto.bu_piece_ids?.length ? new BadRequestException(pick.error) : new ConflictException(pick.error)
        const byId = new Map(inStock.map(p => [p.id, p]))
        buPieces = pick.ids.map(id => ({ id, location: byId.get(id)!.location }))
      } else if (dto.bu_piece_ids?.length) {
        throw new BadRequestException(`A Kit-${stage} of this assembly takes no BU piece`)
      }

      const now = new Date()
      const issue = await tx.pp_kit_issue.create({
        data: { project_id: projectId, zone_id: zoneId, assembly_mark: asm.assembly_mark, bom_assembly_id: asm.id, stage, sets: dto.sets, to_location: loc.code, issued_uid: uid, issued_at: now },
        select: { id: true },
      })
      const ref = { type: STOCK_REF.KIT_ISSUE, id: issue.id }
      const history: PpChange[] = [{ entity: PP_ENTITY.KIT_ISSUE, entityId: issue.id, field: 'status', oldValue: null, newValue: `ISSUED ${stage} ×${dto.sets} ${asm.assembly_mark}` }]
      const moves: StockMoveInput[] = []

      // Tag counters: conditional on the value read, and never past qty_sorted (DB CHECK too).
      for (const l of plan.lines) {
        const t = freshOf.get(l.tag_id)!
        const res = await tx.pp_part_tag.updateMany({
          where: { id: l.tag_id, qty_issued: t.qty_issued, qty_sorted: { gte: t.qty_issued + l.qty } },
          data: { qty_issued: t.qty_issued + l.qty },
        })
        if (res.count === 0) throw new ConflictException(`Tag ${l.tag_id} was changed by someone else — reload and try again`)
        history.push({ entity: PP_ENTITY.TAG, entityId: l.tag_id, field: 'qty_issued', oldValue: t.qty_issued, newValue: t.qty_issued + l.qty })
        moves.push({ tag_id: l.tag_id, qty: l.qty, from: t.kit_location, to: loc.code, reason: 'KIT_ISSUE', ref, uid, at: now })
      }
      await tx.pp_kit_issue_line.createMany({
        data: [
          ...plan.lines.map(l => ({ issue_id: issue.id, tag_id: l.tag_id, part_mark: l.part_mark, qty: l.qty })),
          ...buPieces.map(p => ({ issue_id: issue.id, bu_piece_id: p.id, part_mark: asm.assembly_mark, qty: 1 })),
        ],
      })

      let created: { id: number }[] = []
      if (stage === 'BU') {
        // n sets → n BU pieces, IN_PROCESS on the BU line.
        created = await tx.pp_bu_piece.createManyAndReturn({
          data: Array.from({ length: dto.sets }, () => ({
            project_id: projectId, zone_id: zoneId, assembly_mark: asm.assembly_mark, bom_assembly_id: asm.id,
            kit_issue_id: issue.id, status: BU_STATUS.IN_PROCESS, location: loc.code, create_uid: uid,
          })),
          select: { id: true },
        })
        for (const p of created) {
          history.push({ entity: PP_ENTITY.BU, entityId: p.id, field: 'status', oldValue: null, newValue: BU_STATUS.IN_PROCESS })
          moves.push({ bu_piece_id: p.id, from: null, to: loc.code, reason: 'KIT_ISSUE', ref, uid, at: now })
        }
      } else if (buPieces.length) {
        const res = await tx.pp_bu_piece.updateMany({ where: { id: { in: buPieces.map(p => p.id) }, status: BU_STATUS.IN_STOCK }, data: { status: BU_STATUS.ISSUED, location: loc.code } })
        if (res.count !== buPieces.length) throw new ConflictException('A BU piece was changed by someone else — reload and try again')
        for (const p of buPieces) {
          history.push({ entity: PP_ENTITY.BU, entityId: p.id, field: 'status', oldValue: BU_STATUS.IN_STOCK, newValue: BU_STATUS.ISSUED })
          moves.push({ bu_piece_id: p.id, from: p.location, to: loc.code, reason: 'KIT_ISSUE', ref, uid, at: now })
        }
      }
      // Kit-FIT: n sets = n physical assemblies start fit-up → n assembly pieces (QR), BU piece paired in pick order.
      let asmPieces: { id: number; code: string; serial_no: number; bu_piece_id: number | null }[] = []
      if (stage === 'FIT') {
        asmPieces = await createAssemblyPieces(tx, {
          project_id: projectId, zone_id: zoneId, assembly_mark: asm.assembly_mark, bom_assembly_id: asm.id, kit_issue_id: issue.id,
          bu_piece_ids: pairBuPieces(dto.sets, buPieces.map(p => p.id)), qty_total: markQtyTotal(result.assemblies, asmMarkKey), uid,
        })
        for (const p of asmPieces) history.push({ entity: PP_ENTITY.ASM_PIECE, entityId: p.id, field: 'status', oldValue: null, newValue: ASM_PIECE_STATUS.ACTIVE })
      }
      await writeStockMoves(tx, moves)
      await logPpChanges(tx, uid, history)
      return {
        id: issue.id, code: kitIssueCode(issue.id), stage, sets: dto.sets, status: KIT_ISSUE_STATUS.ISSUED, to_location: loc.code,
        assembly_id: asm.id, assembly_mark: asm.assembly_mark, project_id: projectId, zone_id: zoneId,
        lines: plan.lines.map(l => ({ tag_id: l.tag_id, part_mark: l.part_mark, qty: l.qty })),
        bu_pieces_created: created.map(p => ({ id: p.id, code: buPieceCode(p.id) })),
        bu_pieces_issued: buPieces.map(p => ({ id: p.id, code: buPieceCode(p.id) })),
        assembly_pieces: asmPieces.map(p => ({ id: p.id, code: p.code, serial_no: p.serial_no, bu_piece_id: p.bu_piece_id })),
      }
    })
  }

  /** ISSUED → VOID. A Kit-FIT void also voids its ACTIVE assembly pieces (never refused because of them). Refused when the issue's own pieces moved on (Kit-BU pieces no longer IN_PROCESS) or when the WO
   *  gate says the void would leave issued sets below released ones (KitGateService.voidBlockReason, WP-A4). */
  async void(id: number, reason: string, uid: number) {
    const head = await this.prisma.pp_kit_issue.findUnique({ where: { id }, select: { project_id: true } })
    if (!head) throw new NotFoundException(`Kit issue ${id} not found`)
    return this.prisma.$transaction(async tx => {
      await this.lock(tx, head.project_id)
      const issue = await tx.pp_kit_issue.findUnique({
        where: { id },
        select: {
          id: true, project_id: true, zone_id: true, assembly_mark: true, stage: true, sets: true, status: true, to_location: true,
          lines: { select: { tag_id: true, bu_piece_id: true, qty: true, tag: { select: { kit_location: true, qty_issued: true } }, bu_piece: { select: { id: true, status: true } } } },
          bu_pieces: { select: { id: true, status: true, location: true } },
        },
      })
      if (!issue) throw new NotFoundException(`Kit issue ${id} not found`)
      const err = voidError(issue, issue.bu_pieces)
      if (err) throw new ConflictException(err)
      const gateErr = await this.gate.voidBlockReason(tx, {
        issue_id: id, project_id: issue.project_id, zone_id: issue.zone_id, assembly_mark: issue.assembly_mark, stage: issue.stage as 'BU' | 'FIT', sets: issue.sets,
      })
      if (gateErr) throw new ConflictException(gateErr)

      const now = new Date()
      const flip = await tx.pp_kit_issue.updateMany({ where: { id, status: KIT_ISSUE_STATUS.ISSUED }, data: { status: KIT_ISSUE_STATUS.VOID, void_uid: uid, void_at: now, void_reason: reason } })
      if (flip.count === 0) throw new ConflictException('The kit issue was changed by someone else — reload and try again')
      const ref = { type: STOCK_REF.KIT_ISSUE, id }
      const history: PpChange[] = [{ entity: PP_ENTITY.KIT_ISSUE, entityId: id, field: 'status', oldValue: KIT_ISSUE_STATUS.ISSUED, newValue: `${KIT_ISSUE_STATUS.VOID}: ${reason}` }]
      const moves: StockMoveInput[] = []

      if (issue.stage === 'BU' && issue.bu_pieces.length) {
        const res = await tx.pp_bu_piece.updateMany({ where: { kit_issue_id: id, status: BU_STATUS.IN_PROCESS }, data: { status: BU_STATUS.VOID } })
        if (res.count !== issue.bu_pieces.length) throw new ConflictException('A BU piece of this issue was changed by someone else — reload and try again')
        for (const p of issue.bu_pieces) {
          history.push({ entity: PP_ENTITY.BU, entityId: p.id, field: 'status', oldValue: BU_STATUS.IN_PROCESS, newValue: BU_STATUS.VOID })
          moves.push({ bu_piece_id: p.id, from: p.location, to: null, reason: 'KIT_VOID', ref, uid, at: now })
        }
      }
      const fitPieces = issue.lines.filter(l => l.bu_piece != null).map(l => l.bu_piece!)
      if (fitPieces.length) {
        const res = await tx.pp_bu_piece.updateMany({ where: { id: { in: fitPieces.map(p => p.id) }, status: BU_STATUS.ISSUED }, data: { status: BU_STATUS.IN_STOCK, location: LOCATION.BU_STOCK } })
        if (res.count !== fitPieces.length) throw new ConflictException('A BU piece of this issue is no longer ISSUED — reload and try again')
        for (const p of fitPieces) {
          history.push({ entity: PP_ENTITY.BU, entityId: p.id, field: 'status', oldValue: BU_STATUS.ISSUED, newValue: BU_STATUS.IN_STOCK })
          moves.push({ bu_piece_id: p.id, from: issue.to_location, to: LOCATION.BU_STOCK, reason: 'KIT_VOID', ref, uid, at: now })
        }
      }
      // Kit-FIT: its assembly pieces go VOID (serials are never reused; printed labels are listed for scrapping).
      let voidedPieces: { id: number; code: string; print_count: number }[] = []
      if (issue.stage === 'FIT') {
        voidedPieces = await tx.pp_assembly_piece.findMany({ where: { kit_issue_id: id, status: ASM_PIECE_STATUS.ACTIVE }, select: { id: true, code: true, print_count: true }, orderBy: { serial_no: 'asc' } })
        if (voidedPieces.length) {
          const res = await tx.pp_assembly_piece.updateMany({ where: { kit_issue_id: id, status: ASM_PIECE_STATUS.ACTIVE }, data: { status: ASM_PIECE_STATUS.VOID, void_uid: uid, void_at: now, void_reason: reason } })
          if (res.count !== voidedPieces.length) throw new ConflictException('An assembly piece of this issue was changed by someone else — reload and try again')
          for (const p of voidedPieces) history.push({ entity: PP_ENTITY.ASM_PIECE, entityId: p.id, field: 'status', oldValue: ASM_PIECE_STATUS.ACTIVE, newValue: ASM_PIECE_STATUS.VOID })
        }
      }
      for (const l of issue.lines) {
        if (l.tag_id == null) continue
        const res = await tx.pp_part_tag.updateMany({ where: { id: l.tag_id, qty_issued: { gte: l.qty } }, data: { qty_issued: { decrement: l.qty } } })
        if (res.count === 0) throw new ConflictException(`Tag ${l.tag_id} has fewer issued pieces than this issue took — data changed, reload`)
        const before = l.tag?.qty_issued ?? l.qty
        history.push({ entity: PP_ENTITY.TAG, entityId: l.tag_id, field: 'qty_issued', oldValue: before, newValue: before - l.qty })
        moves.push({ tag_id: l.tag_id, qty: l.qty, from: issue.to_location, to: l.tag?.kit_location ?? LOCATION.KIT, reason: 'KIT_VOID', ref, uid, at: now })
      }
      await writeStockMoves(tx, moves)
      await logPpChanges(tx, uid, history)
      return { id, code: kitIssueCode(id), status: KIT_ISSUE_STATUS.VOID, void_uid: uid, void_at: now, void_reason: reason, voided_pieces: voidedPieces }
    })
  }

  async list(q: KitIssueListQueryDto) {
    let asmFilter: { project_id: number; zone_id: number; key: string } | null = null
    if (q.assembly_id) {
      const a = await this.prisma.bom_assembly.findUnique({ where: { id: q.assembly_id }, select: { assembly_mark: true, dispatch: { select: { project_id: true, zone_id: true } } } })
      if (!a) throw new NotFoundException(`Assembly ${q.assembly_id} not found`)
      asmFilter = { project_id: a.dispatch.project_id, zone_id: a.dispatch.zone_id, key: markKey(a.assembly_mark) }
    }
    const rows = await this.prisma.pp_kit_issue.findMany({
      where: {
        ...(q.project_id && { project_id: q.project_id }),
        ...(asmFilter && { project_id: asmFilter.project_id, zone_id: asmFilter.zone_id }),
        ...(q.stage && { stage: q.stage }),
        ...(q.status && { status: q.status }),
      },
      select: {
        id: true, project_id: true, zone: { select: { id: true, code: true, label: true } }, assembly_mark: true, bom_assembly_id: true,
        stage: true, sets: true, status: true, to_location: true, issued_at: true, issued_user: { select: { id: true, name: true } },
        void_at: true, void_reason: true, _count: { select: { lines: true, bu_pieces: true } },
      },
      orderBy: { id: 'desc' },
      take: 500, // ponytail: newest 500, add paging when a project passes that
    })
    return rows
      .filter(r => !asmFilter || markKey(r.assembly_mark) === asmFilter.key)
      .map(({ _count, ...r }) => ({ ...r, code: kitIssueCode(r.id), lines: _count.lines, bu_pieces: _count.bu_pieces }))
  }

  /** One issue: lines (tag → Cutting Order → plate heat), BU pieces, printable labels (BU: one per piece; FIT: one). */
  async get(id: number) {
    const r = await this.prisma.pp_kit_issue.findUnique({
      where: { id },
      select: {
        id: true, project: { select: { id: true, project_code: true, name: true } }, zone: { select: { id: true, code: true, label: true } },
        assembly_mark: true, bom_assembly_id: true, stage: true, sets: true, status: true, to_location: true,
        issued_at: true, issued_user: { select: { id: true, name: true } }, void_at: true, void_reason: true, void_uid: true,
        lines: {
          select: {
            id: true, tag_id: true, bu_piece_id: true, part_mark: true, qty: true,
            tag: { select: { id: true, co: { select: { id: true, plate: { select: { id: true, heat_no: true, production_lot: true } } } } } },
          },
          orderBy: { id: 'asc' },
        },
        bu_pieces: { select: { id: true, status: true, location: true, done_at: true }, orderBy: { id: 'asc' } },
      },
    })
    if (!r) throw new NotFoundException(`Kit issue ${id} not found`)
    const lines = r.lines.map(l => ({
      id: l.id, part_mark: l.part_mark, qty: l.qty,
      tag_id: l.tag_id, bu_piece_id: l.bu_piece_id, bu_piece_code: l.bu_piece_id ? buPieceCode(l.bu_piece_id) : null,
      co_id: l.tag?.co.id ?? null, co_code: l.tag ? coCode(l.tag.co.id) : null,
      plate_code: l.tag?.co.plate ? plateCode(l.tag.co.plate.id) : null, heat_no: l.tag?.co.plate?.heat_no ?? null, production_lot: l.tag?.co.plate?.production_lot ?? null,
    }))
    const base = { project_code: r.project.project_code, zone: r.zone.code, assembly_mark: r.assembly_mark, stage: r.stage, issue_code: kitIssueCode(r.id) }
    const labels = r.stage === 'BU'
      ? await Promise.all(r.bu_pieces.map(async (p, i) => {
          const url = buScanUrl(p.id)
          return { ...base, kind: 'BU' as const, bu_piece_id: p.id, code: buPieceCode(p.id), set_no: i + 1, sets: r.sets, url, qr: await tagQrDataUrl(url) }
        }))
      : [await (async () => {
          const url = kitIssueScanUrl(r.id)
          return { ...base, kind: 'KIT' as const, code: kitIssueCode(r.id), sets: r.sets, url, qr: await tagQrDataUrl(url) }
        })()]
    // Kit-FIT: the physical assembly pieces (all statuses) and a QR label per ACTIVE one.
    const pieces = r.stage === 'FIT'
      ? await this.prisma.pp_assembly_piece.findMany({
          where: { kit_issue_id: id },
          select: { id: true, code: true, serial_no: true, assembly_mark: true, mark_key: true, zone_id: true, project_id: true, status: true, print_count: true, kit_issue_id: true, bu_piece_id: true },
          orderBy: { serial_no: 'asc' },
        })
      : []
    const piece_labels = await buildPieceLabels(this.prisma, pieces.filter(p => p.status === ASM_PIECE_STATUS.ACTIVE))
    return {
      ...r, code: kitIssueCode(r.id), lines,
      bu_pieces: r.bu_pieces.map(p => ({ ...p, code: buPieceCode(p.id) })),
      labels,
      assembly_pieces: pieces.map(p => ({ id: p.id, code: p.code, serial_no: p.serial_no, status: p.status, bu_piece_id: p.bu_piece_id, print_count: p.print_count })),
      piece_labels,
    }
  }
}
