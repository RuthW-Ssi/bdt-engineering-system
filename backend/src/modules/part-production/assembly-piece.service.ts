import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { markKey } from '../cutting-plan-plate-test/nc-plate'
import { coCode, plateCode } from './co-rules'
import { KitService, KIT_DISPATCH_SOURCES } from './kit.service'
import { PP_KIT_LOCK, buPieceCode, kitIssueCode } from './kit-issue-rules'
import { ASM_PIECE_STATUS, createAssemblyPieces, generateError, markQtyTotal } from './assembly-piece-rules'
import { buildPieceLabels, projectBom, qtyTotalOf } from './assembly-piece-labels'
import { logPpChanges, PP_ENTITY } from './pp-history'
import { pieceScanUrl, tagQrDataUrl } from './tag-label'
import type { AsmPieceListQueryDto, GeneratePiecesDto, PieceLabelsQueryDto, ResolvePieceQueryDto } from './dto/assembly-piece.dto'

type Tx = Prisma.TransactionClient

// Assembly piece QR (plan assembly-qr-dev-plan.md §4): list, manual generate (Kit-FIT NA only), labels, printed
// counter, resolve (scan page), detail, manual void. Kit-FIT pieces are created / voided by KitIssueService.
@Injectable()
export class AssemblyPieceService {
  constructor(private readonly prisma: PrismaService, private readonly kits: KitService) {}

  private lock(tx: Tx, projectId: number) {
    return tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(${PP_KIT_LOCK}::int, ${projectId}::int)) l`
  }

  private async asmOf(id: number) {
    const a = await this.prisma.bom_assembly.findFirst({
      where: { id, status: 'ACTIVE', dispatch: { source: { in: KIT_DISPATCH_SOURCES } } },
      select: { id: true, assembly_mark: true, dispatch: { select: { project_id: true, zone_id: true } } },
    })
    if (!a) throw new NotFoundException(`Assembly ${id} not found or not ACTIVE`)
    return { id: a.id, mark: a.assembly_mark, key: markKey(a.assembly_mark), project_id: a.dispatch.project_id, zone_id: a.dispatch.zone_id }
  }

  async list(q: AsmPieceListQueryDto) {
    const asm = q.assembly_id ? await this.asmOf(q.assembly_id) : null
    if (asm && asm.project_id !== q.project_id) throw new BadRequestException(`Assembly ${q.assembly_id} is not in project ${q.project_id}`)
    const rows = await this.prisma.pp_assembly_piece.findMany({
      where: {
        project_id: q.project_id,
        ...((q.zone_id || asm) && { zone_id: asm?.zone_id ?? q.zone_id }),
        ...(asm && { mark_key: asm.key }),
        ...(q.kit_issue_id && { kit_issue_id: q.kit_issue_id }),
        ...(q.status && { status: q.status }),
      },
      select: {
        id: true, code: true, project_id: true, zone: { select: { id: true, code: true } }, assembly_mark: true, serial_no: true, bom_assembly_id: true,
        kit_issue_id: true, bu_piece_id: true, status: true, print_count: true, last_print_at: true, void_at: true, void_reason: true, create_date: true,
      },
      orderBy: { id: 'desc' },
      take: 1000, // ponytail: newest 1000, add paging when a project passes that
    })
    const pieces = rows.map(r => ({
      ...r, kit_issue_code: r.kit_issue_id ? kitIssueCode(r.kit_issue_id) : null, bu_piece_code: r.bu_piece_id ? buPieceCode(r.bu_piece_id) : null,
    }))
    if (!asm) return { pieces }
    const [bom, active] = await Promise.all([
      projectBom(this.prisma, q.project_id),
      this.prisma.pp_assembly_piece.count({ where: { project_id: q.project_id, mark_key: asm.key, status: ASM_PIECE_STATUS.ACTIVE } }),
    ])
    const qtyTotal = qtyTotalOf(bom, asm.key)
    return { pieces, qty_total: qtyTotal, active, remaining: Math.max(0, qtyTotal - active), over_qty: Math.max(0, active - qtyTotal) }
  }

  /** Manual generate for an assembly without a Kit-FIT (section-only marks): pieces with no kit issue / BU piece. */
  async generate(dto: GeneratePiecesDto, uid: number) {
    const asm = await this.asmOf(dto.assembly_id)
    return this.prisma.$transaction(async tx => {
      await this.lock(tx, asm.project_id)
      const { result } = await this.kits.projectKits(asm.project_id, tx)
      const kitAsm = result.assemblies.find(a => a.id === asm.id)
      if (!kitAsm) throw new NotFoundException(`Assembly ${dto.assembly_id} not found or not ACTIVE`)
      const qtyTotal = markQtyTotal(result.assemblies, asm.key)
      // Active count over the whole project + mark: one serial run and one qty total per mark (D3).
      const active = await tx.pp_assembly_piece.count({ where: { project_id: asm.project_id, mark_key: asm.key, status: ASM_PIECE_STATUS.ACTIVE } })
      const err = generateError(kitAsm.kits.fit.status, qtyTotal, active, dto.count)
      if (err) throw err.status === 400 ? new BadRequestException(err.message) : new ConflictException(err.message)
      const n = dto.count ?? qtyTotal - active
      const pieces = await createAssemblyPieces(tx, {
        project_id: asm.project_id, zone_id: asm.zone_id, assembly_mark: asm.mark, bom_assembly_id: asm.id, kit_issue_id: null,
        bu_piece_ids: Array.from({ length: n }, () => null), qty_total: qtyTotal, uid,
      })
      await logPpChanges(tx, uid, pieces.map(p => ({ entity: PP_ENTITY.ASM_PIECE, entityId: p.id, field: 'status', oldValue: null, newValue: ASM_PIECE_STATUS.ACTIVE })))
      return { assembly_id: asm.id, qty_total: qtyTotal, active: active + pieces.length, assembly_pieces: pieces }
    })
  }

  /** Printable labels of ACTIVE pieces; exactly one selector (kit issue / assembly / explicit ids), max 500. */
  async labels(q: PieceLabelsQueryDto) {
    const given = [q.kit_issue_id, q.assembly_id, q.ids].filter(v => v != null).length
    if (given !== 1) throw new BadRequestException('Give exactly one of kit_issue_id, assembly_id, ids')
    const asm = q.assembly_id ? await this.asmOf(q.assembly_id) : null
    const rows = await this.prisma.pp_assembly_piece.findMany({
      where: {
        status: ASM_PIECE_STATUS.ACTIVE,
        ...(q.kit_issue_id && { kit_issue_id: q.kit_issue_id }),
        ...(asm && { project_id: asm.project_id, zone_id: asm.zone_id, mark_key: asm.key }),
        ...(q.ids && { id: { in: q.ids } }),
      },
      select: { id: true, code: true, serial_no: true, assembly_mark: true, mark_key: true, zone_id: true, project_id: true, print_count: true, kit_issue_id: true, bu_piece_id: true },
      orderBy: [{ project_id: 'asc' }, { mark_key: 'asc' }, { serial_no: 'asc' }],
      take: 500,
    })
    return { labels: await buildPieceLabels(this.prisma, rows) }
  }

  async printed(ids: number[], uid: number) {
    const unique = [...new Set(ids)]
    const found = await this.prisma.pp_assembly_piece.findMany({ where: { id: { in: unique } }, select: { id: true } })
    if (found.length !== unique.length) throw new NotFoundException(`Assembly piece(s) not found: ${unique.filter(i => !found.some(f => f.id === i)).join(', ')}`)
    const res = await this.prisma.pp_assembly_piece.updateMany({
      where: { id: { in: unique }, status: ASM_PIECE_STATUS.ACTIVE },
      data: { print_count: { increment: 1 }, last_print_at: new Date() },
    })
    void uid // ponytail: no per-print history row, print_count + last_print_at are the record; add when reprint audit is asked
    return { updated: res.count }
  }

  /** Scan page lookup: printed project code + mark + serial → the piece detail, or 404. */
  async resolve(q: ResolvePieceQueryDto) {
    const project = await this.prisma.project.findFirst({ where: { project_code: { equals: q.project_code.trim(), mode: 'insensitive' } }, select: { id: true } })
    const piece = project
      ? await this.prisma.pp_assembly_piece.findUnique({
          where: { project_id_mark_key_serial_no: { project_id: project.id, mark_key: markKey(q.mark), serial_no: q.serial } },
          select: { id: true },
        })
      : null
    if (!piece) throw new NotFoundException(`Assembly piece ${q.project_code} ${q.mark}/${q.serial} not found`)
    return this.get(piece.id)
  }

  async get(id: number) {
    const p = await this.prisma.pp_assembly_piece.findUnique({
      where: { id },
      select: {
        id: true, code: true, serial_no: true, assembly_mark: true, mark_key: true, bom_assembly_id: true, status: true, print_count: true, last_print_at: true,
        void_at: true, void_reason: true, void_uid: true, create_date: true, create_uid: true, kit_issue_id: true, bu_piece_id: true,
        project: { select: { id: true, project_code: true, name: true } }, zone: { select: { id: true, code: true, label: true } },
      },
    })
    if (!p) throw new NotFoundException(`Assembly piece ${id} not found`)
    const linesSelect = {
      id: true, part_mark: true, qty: true, tag_id: true,
      tag: { select: { co: { select: { id: true, plate: { select: { id: true, heat_no: true, production_lot: true } } } } } },
    } satisfies Prisma.pp_kit_issue_lineSelect
    const [bom, active, issue, bu, sameMark] = await Promise.all([
      projectBom(this.prisma, p.project.id),
      this.prisma.pp_assembly_piece.count({ where: { project_id: p.project.id, mark_key: p.mark_key, status: ASM_PIECE_STATUS.ACTIVE } }),
      p.kit_issue_id
        ? this.prisma.pp_kit_issue.findUnique({
            where: { id: p.kit_issue_id },
            select: { id: true, status: true, stage: true, sets: true, issued_at: true, to_location: true, lines: { select: linesSelect, orderBy: { id: 'asc' } } },
          })
        : null,
      p.bu_piece_id
        ? this.prisma.pp_bu_piece.findUnique({
            where: { id: p.bu_piece_id },
            select: { id: true, status: true, location: true, done_at: true, kit_issue: { select: { id: true, status: true, issued_at: true, sets: true, lines: { select: linesSelect, orderBy: { id: 'asc' } } } } },
          })
        : null,
      this.prisma.bom_assembly.findMany({ where: { dispatch: { project_id: p.project.id, zone_id: p.zone.id } }, select: { id: true, assembly_mark: true } }),
    ])
    type Line = { part_mark: string; qty: number; tag_id: number | null; tag: { co: { id: number; plate: { id: number; heat_no: string | null; production_lot: string | null } | null } } | null }
    const lineOut = (l: Line) => ({
      part_mark: l.part_mark, qty: l.qty, tag_id: l.tag_id,
      co_code: l.tag ? coCode(l.tag.co.id) : null, plate_code: l.tag?.co.plate ? plateCode(l.tag.co.plate.id) : null,
      heat_no: l.tag?.co.plate?.heat_no ?? null, production_lot: l.tag?.co.plate?.production_lot ?? null,
    })
    const cur = bom.find(b => b.dispatch.zone_id === p.zone.id && markKey(b.assembly_mark) === p.mark_key) ?? null
    const qtyTotal = qtyTotalOf(bom, p.mark_key)

    // D7: work orders whose non-removed marks match this zone + mark (any BOM version of the mark).
    const asmIds = sameMark.filter(b => markKey(b.assembly_mark) === p.mark_key).map(b => b.id)
    const wom = asmIds.length
      ? await this.prisma.work_order_mark.findMany({
          where: { bom_assembly_id: { in: asmIds }, removed_at: null },
          select: { work_order: { select: { id: true, wo_code: true, status: true, source_routing_op_id: true } } },
        })
      : []
    const wos = [...new Map(wom.map(m => [m.work_order.id, m.work_order])).values()].sort((a, b) => a.id - b.id)
    const opIds = [...new Set(wos.map(w => w.source_routing_op_id).filter((v): v is number => v != null))]
    const ops = opIds.length ? await this.prisma.mrp_routing_workcenter.findMany({ where: { id: { in: opIds } }, select: { id: true, name: true } }) : []

    const url = pieceScanUrl(p.project.project_code, p.assembly_mark, p.serial_no)
    return {
      piece: {
        id: p.id, code: p.code, serial_no: p.serial_no, assembly_mark: p.assembly_mark, status: p.status, print_count: p.print_count, last_print_at: p.last_print_at,
        void_at: p.void_at, void_reason: p.void_reason, void_uid: p.void_uid, create_date: p.create_date, create_uid: p.create_uid,
        manual: p.kit_issue_id == null, bom_assembly_id: p.bom_assembly_id,
      },
      project: p.project, zone: p.zone,
      bom: cur ? { id: cur.id, assembly_mark: cur.assembly_mark, name: cur.name, qty: cur.qty == null ? null : Number(cur.qty), weight_kg: cur.weight_kg == null ? null : Number(cur.weight_kg), length_mm: cur.length_mm == null ? null : Number(cur.length_mm) } : null,
      bom_active: cur != null,
      qty_total: qtyTotal, active, over_qty: Math.max(0, active - qtyTotal),
      kit_issue: issue && { id: issue.id, code: kitIssueCode(issue.id), status: issue.status, stage: issue.stage, issued_at: issue.issued_at, to_location: issue.to_location, lines: issue.lines.filter(l => l.tag_id != null).map(lineOut) },
      bu_piece: bu && {
        id: bu.id, code: buPieceCode(bu.id), status: bu.status, location: bu.location, done_at: bu.done_at,
        kit_issue: { id: bu.kit_issue.id, code: kitIssueCode(bu.kit_issue.id), status: bu.kit_issue.status, issued_at: bu.kit_issue.issued_at, lines: bu.kit_issue.lines.filter(l => l.tag_id != null).map(lineOut) },
      },
      work_orders: wos.map(w => ({ id: w.id, wo_code: w.wo_code, status: w.status, operation: ops.find(o => o.id === w.source_routing_op_id)?.name ?? null })),
      label: { url, qr: await tagQrDataUrl(url) },
      trace_precision: !issue ? 'NONE' : issue.sets > 1 ? 'ISSUE' : 'PIECE',
    }
  }

  /** Void a manual piece (no kit issue). Kit-FIT pieces go with their kit issue void. */
  async void(id: number, reason: string, uid: number) {
    const head = await this.prisma.pp_assembly_piece.findUnique({ where: { id }, select: { project_id: true } })
    if (!head) throw new NotFoundException(`Assembly piece ${id} not found`)
    return this.prisma.$transaction(async tx => {
      await this.lock(tx, head.project_id)
      const p = await tx.pp_assembly_piece.findUnique({ where: { id }, select: { id: true, code: true, status: true, kit_issue_id: true, print_count: true } })
      if (!p) throw new NotFoundException(`Assembly piece ${id} not found`)
      if (p.kit_issue_id != null) throw new ConflictException(`This piece belongs to a Kit-FIT issue — void kit issue ${kitIssueCode(p.kit_issue_id)} instead`)
      const now = new Date()
      const res = await tx.pp_assembly_piece.updateMany({ where: { id, status: ASM_PIECE_STATUS.ACTIVE }, data: { status: ASM_PIECE_STATUS.VOID, void_uid: uid, void_at: now, void_reason: reason } })
      if (res.count === 0) throw new ConflictException(`Assembly piece ${p.code} is already ${p.status}`)
      await logPpChanges(tx, uid, { entity: PP_ENTITY.ASM_PIECE, entityId: id, field: 'status', oldValue: ASM_PIECE_STATUS.ACTIVE, newValue: `${ASM_PIECE_STATUS.VOID}: ${reason}` })
      return { id, code: p.code, status: ASM_PIECE_STATUS.VOID, void_uid: uid, void_at: now, void_reason: reason, print_count: p.print_count }
    })
  }
}
