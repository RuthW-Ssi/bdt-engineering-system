import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { markKey } from '../cutting-plan-plate-test/nc-plate'
import { coCode, plateCode } from './co-rules'
import { buPieceCode, kitIssueCode } from './kit-issue-rules'

const num = (v: unknown) => (v == null ? null : Number(v))
const MAX_DEPTH = 50 // remnant generations followed (a remnant of a remnant of …)

const PLATE_SELECT = { id: true, heat_no: true, production_lot: true, grade: true, thick_mm: true, source_type: true, status: true, parent_plate_id: true, source_co_id: true } as const
const ISSUE_SELECT = {
  id: true, stage: true, sets: true, status: true, project_id: true, zone_id: true, assembly_mark: true, bom_assembly_id: true, issued_at: true,
  zone: { select: { code: true } },
  lines: { select: { tag_id: true, bu_piece_id: true, part_mark: true, qty: true }, orderBy: { id: 'asc' as const } },
} as const

type PlateRow = { id: number; heat_no: string | null; production_lot: string | null; grade: string; thick_mm: unknown; source_type: string; status: string; parent_plate_id: number | null; source_co_id: number | null }
type IssueRow = { id: number; stage: string; sets: number; status: string; project_id: number; zone_id: number; assembly_mark: string; bom_assembly_id: number | null; issued_at: Date; zone: { code: string }; lines: { tag_id: number | null; bu_piece_id: number | null; part_mark: string; qty: number }[] }

// Part Production P2 — two-way traceability (plan p2-dev-plan.md §2 Links):
//   pp_plate (+ remnants via parent_plate_id) → pp_cutting_order.plate_id → pp_part_tag → pp_kit_issue_line.tag_id
//   → pp_kit_issue → pp_bu_piece.kit_issue_id (Kit-BU) → pp_kit_issue_line.bu_piece_id (Kit-FIT) → assembly.
// Both directions return the same flat graph (ids link the lists); void issues are included with their status.
@Injectable()
export class TraceService {
  constructor(private readonly prisma: PrismaService) {}

  /** Forward: every plate of a heat / production lot, its remnants (any generation), and what was made from them. */
  async byHeat(q: { heat_no?: string; production_lot?: string }) {
    const heat = q.heat_no?.trim(), lot = q.production_lot?.trim()
    if (!heat && !lot) throw new BadRequestException('heat_no or production_lot is required')
    const roots = await this.prisma.pp_plate.findMany({
      where: heat ? { heat_no: { equals: heat, mode: 'insensitive' } } : { production_lot: { equals: lot!, mode: 'insensitive' } },
      select: PLATE_SELECT,
    })
    const plates = new Map<number, PlateRow>(roots.map(p => [p.id, p]))
    let frontier = roots.map(p => p.id)
    for (let d = 0; d < MAX_DEPTH && frontier.length; d++) {
      const kids = await this.prisma.pp_plate.findMany({ where: { parent_plate_id: { in: frontier } }, select: PLATE_SELECT })
      frontier = kids.filter(k => !plates.has(k.id)).map(k => k.id)
      for (const k of kids) plates.set(k.id, k)
    }
    const cos = plates.size
      ? await this.prisma.pp_cutting_order.findMany({ where: { plate_id: { in: [...plates.keys()] } }, select: { id: true } })
      : []
    const tags = cos.length ? await this.prisma.pp_part_tag.findMany({ where: { co_id: { in: cos.map(c => c.id) } }, select: { id: true } }) : []
    const tagLines = tags.length
      ? await this.prisma.pp_kit_issue_line.findMany({ where: { tag_id: { in: tags.map(t => t.id) } }, select: { issue_id: true } })
      : []
    const issues = await this.issuesById([...new Set(tagLines.map(l => l.issue_id))])
    // Kit-BU issues → their BU pieces → Kit-FIT issues that took them.
    const buIssueIds = issues.filter(i => i.stage === 'BU').map(i => i.id)
    const pieces = buIssueIds.length ? await this.prisma.pp_bu_piece.findMany({ where: { kit_issue_id: { in: buIssueIds } }, select: { id: true } }) : []
    const fitLines = pieces.length
      ? await this.prisma.pp_kit_issue_line.findMany({ where: { bu_piece_id: { in: pieces.map(p => p.id) } }, select: { issue_id: true } })
      : []
    const known = new Set(issues.map(i => i.id))
    issues.push(...(await this.issuesById([...new Set(fitLines.map(l => l.issue_id))].filter(id => !known.has(id)))))
    const graph = await this.graph([...plates.values()], cos.map(c => c.id), tags.map(t => t.id), issues, pieces.map(p => p.id))
    return { query: { heat_no: heat ?? null, production_lot: heat ? null : lot ?? null }, ...graph }
  }

  /** Reverse: the kit issues of an assembly (zone + mark, both stages), BU pieces, tags, Cutting Orders and plates
   *  up the remnant chain to the original mill plate. */
  async byAssembly(assemblyId: number) {
    const asm = await this.prisma.bom_assembly.findUnique({
      where: { id: assemblyId },
      select: { id: true, assembly_mark: true, status: true, dispatch: { select: { project_id: true, zone_id: true, zone: { select: { code: true } } } } },
    })
    if (!asm) throw new NotFoundException(`Assembly ${assemblyId} not found`)
    const { project_id, zone_id } = asm.dispatch
    const key = markKey(asm.assembly_mark)
    const issues = (await this.prisma.pp_kit_issue.findMany({ where: { project_id, zone_id }, select: ISSUE_SELECT, orderBy: { id: 'asc' } }))
      .filter(i => markKey(i.assembly_mark) === key) as IssueRow[]
    // Kit-FIT lines name BU pieces; their Kit-BU issues carry the web / flange tags (normally the same assembly).
    const pieceIds = new Set<number>(issues.flatMap(i => i.lines.map(l => l.bu_piece_id).filter((x): x is number => x != null)))
    const ownPieces = await this.prisma.pp_bu_piece.findMany({ where: { project_id, zone_id }, select: { id: true, assembly_mark: true, kit_issue_id: true } })
    for (const p of ownPieces) if (markKey(p.assembly_mark) === key) pieceIds.add(p.id)
    const graph = await this.walkBack(issues, pieceIds)
    return {
      assembly: { id: asm.id, assembly_mark: asm.assembly_mark, status: asm.status, project_id, zone_id, zone_code: asm.dispatch.zone.code },
      ...graph,
    }
  }

  /** Reverse, scoped to one assembly piece (QR): its Kit-FIT issue + its paired BU piece + that BU piece's Kit-BU issue.
   *  trace_precision is 'ISSUE' when the Kit-FIT issue covered several sets (BU pairing is by pick order), else 'PIECE'; 'NONE' for a manual piece (no kit issue, nothing to trace). */
  async byAssemblyPiece(id: number) {
    const piece = await this.prisma.pp_assembly_piece.findUnique({
      where: { id },
      select: { id: true, code: true, serial_no: true, status: true, kit_issue_id: true, bu_piece_id: true, zone_id: true, assembly_mark: true, project_id: true },
    })
    if (!piece) throw new NotFoundException(`Assembly piece ${id} not found`)
    const issues = piece.kit_issue_id != null ? await this.issuesById([piece.kit_issue_id]) : []
    const graph = await this.walkBack(issues, new Set(piece.bu_piece_id != null ? [piece.bu_piece_id] : []))
    return {
      assembly_piece: piece,
      trace_precision: !issues.length ? ('NONE' as const) : issues[0].sets > 1 ? ('ISSUE' as const) : ('PIECE' as const),
      ...graph,
    }
  }

  /** Shared reverse walk: given kit issues (mutated: the Kit-BU issues of `pieceIds` are appended) and BU piece ids →
   *  tags → Cutting Orders → plates up the remnant chain → flat graph. */
  private async walkBack(issues: IssueRow[], pieceIds: Set<number>) {
    const pieceRows = pieceIds.size ? await this.prisma.pp_bu_piece.findMany({ where: { id: { in: [...pieceIds] } }, select: { kit_issue_id: true } }) : []
    const known = new Set(issues.map(i => i.id))
    issues.push(...(await this.issuesById([...new Set(pieceRows.map(p => p.kit_issue_id))].filter(id => !known.has(id)))))
    const tagIds = [...new Set(issues.flatMap(i => i.lines.map(l => l.tag_id).filter((x): x is number => x != null)))]
    const tags = tagIds.length ? await this.prisma.pp_part_tag.findMany({ where: { id: { in: tagIds } }, select: { co_id: true } }) : []
    const coIds = new Set(tags.map(t => t.co_id))
    const cos = coIds.size ? await this.prisma.pp_cutting_order.findMany({ where: { id: { in: [...coIds] } }, select: { plate_id: true } }) : []
    // Plates up the remnant chain; the Cutting Order whose cut made a remnant is part of the trail too.
    const plates = new Map<number, PlateRow>()
    let frontier = [...new Set(cos.map(c => c.plate_id).filter((x): x is number => x != null))]
    for (let d = 0; d < MAX_DEPTH && frontier.length; d++) {
      const rows = await this.prisma.pp_plate.findMany({ where: { id: { in: frontier } }, select: PLATE_SELECT })
      for (const r of rows) plates.set(r.id, r)
      for (const r of rows) if (r.source_co_id != null) coIds.add(r.source_co_id)
      frontier = rows.map(r => r.parent_plate_id).filter((x): x is number => x != null && !plates.has(x))
    }
    return this.graph([...plates.values()], [...coIds], tagIds, issues, [...pieceIds])
  }

  private async issuesById(ids: number[]): Promise<IssueRow[]> {
    if (!ids.length) return []
    return (await this.prisma.pp_kit_issue.findMany({ where: { id: { in: ids } }, select: ISSUE_SELECT, orderBy: { id: 'asc' } })) as IssueRow[]
  }

  /** Flat graph. Lists are sorted by id; ids link them (tag.co_id, co.plate_id, plate.parent_plate_id, issue.lines[],
   *  bu_piece.kit_issue_id, assembly.kit_issue_ids). */
  private async graph(plateRows: PlateRow[], coIds: number[], tagIds: number[], issueRows: IssueRow[], pieceIds: number[]) {
    const [cos, tags, pieces, asmPieces] = await Promise.all([
      coIds.length
        ? this.prisma.pp_cutting_order.findMany({ where: { id: { in: coIds } }, select: { id: true, status: true, plate_id: true, cut_at: true, nesting: { select: { cuttingplan_number: true } } }, orderBy: { id: 'asc' } })
        : [],
      tagIds.length
        ? this.prisma.pp_part_tag.findMany({ where: { id: { in: tagIds } }, select: { id: true, co_id: true, qty: true, qty_sorted: true, qty_issued: true, order_part: { select: { drawing_part_no_version_no: true } } }, orderBy: { id: 'asc' } })
        : [],
      pieceIds.length
        ? this.prisma.pp_bu_piece.findMany({ where: { id: { in: pieceIds } }, select: { id: true, status: true, assembly_mark: true, zone_id: true, kit_issue_id: true, location: true, done_at: true }, orderBy: { id: 'asc' } })
        : [],
      issueRows.length
        ? this.prisma.pp_assembly_piece.findMany({ where: { kit_issue_id: { in: issueRows.map(i => i.id) } }, select: { id: true, code: true, serial_no: true, status: true, kit_issue_id: true, bu_piece_id: true, zone_id: true, assembly_mark: true }, orderBy: { id: 'asc' } })
        : [],
    ])
    const issues = [...new Map(issueRows.map(i => [i.id, i])).values()].sort((a, b) => a.id - b.id)
    // Assemblies reached: zone + mark of every issue; id = the ACTIVE BOM row now (marks are re-created per upload), else the snapshot.
    const asmMap = new Map<string, { project_id: number; zone_id: number; zone_code: string; assembly_mark: string; bom_assembly_id: number | null; kit_issue_ids: number[] }>()
    for (const i of issues) {
      const k = `${i.zone_id}|${markKey(i.assembly_mark)}`
      const a = asmMap.get(k) ?? { project_id: i.project_id, zone_id: i.zone_id, zone_code: i.zone.code, assembly_mark: i.assembly_mark, bom_assembly_id: i.bom_assembly_id, kit_issue_ids: [] }
      a.kit_issue_ids.push(i.id)
      asmMap.set(k, a)
    }
    if (asmMap.size) {
      const zones = [...new Set([...asmMap.values()].map(a => a.zone_id))]
      const active = await this.prisma.bom_assembly.findMany({ where: { status: 'ACTIVE', dispatch: { zone_id: { in: zones } } }, select: { id: true, assembly_mark: true, dispatch: { select: { zone_id: true } } } })
      for (const r of active) {
        const a = asmMap.get(`${r.dispatch.zone_id}|${markKey(r.assembly_mark)}`)
        if (a) a.bom_assembly_id = r.id
      }
    }
    return {
      plates: plateRows.sort((a, b) => a.id - b.id).map(p => ({
        id: p.id, code: plateCode(p.id), heat_no: p.heat_no, production_lot: p.production_lot, grade: p.grade, thick_mm: num(p.thick_mm),
        source_type: p.source_type, status: p.status, parent_plate_id: p.parent_plate_id, source_co_id: p.source_co_id,
      })),
      cutting_orders: cos.map(c => ({ id: c.id, code: coCode(c.id), status: c.status, plate_id: c.plate_id, cut_at: c.cut_at, cuttingplan_number: c.nesting.cuttingplan_number })),
      tags: tags.map(t => ({ id: t.id, co_id: t.co_id, mark: t.order_part.drawing_part_no_version_no, qty: t.qty, qty_sorted: t.qty_sorted, qty_issued: t.qty_issued })),
      kit_issues: issues.map(i => ({
        id: i.id, code: kitIssueCode(i.id), stage: i.stage, sets: i.sets, status: i.status, project_id: i.project_id, zone_id: i.zone_id, zone_code: i.zone.code,
        assembly_mark: i.assembly_mark, bom_assembly_id: i.bom_assembly_id, issued_at: i.issued_at,
        lines: i.lines.map(l => ({ tag_id: l.tag_id, bu_piece_id: l.bu_piece_id, part_mark: l.part_mark, qty: l.qty })),
      })),
      bu_pieces: pieces.map(p => ({ id: p.id, code: buPieceCode(p.id), status: p.status, assembly_mark: p.assembly_mark, zone_id: p.zone_id, kit_issue_id: p.kit_issue_id, location: p.location, done_at: p.done_at })),
      assemblies: [...asmMap.values()],
      assembly_pieces: asmPieces.map(p => ({ id: p.id, code: p.code, serial_no: p.serial_no, status: p.status, kit_issue_id: p.kit_issue_id, bu_piece_id: p.bu_piece_id, zone_id: p.zone_id, assembly_mark: p.assembly_mark })),
    }
  }
}
