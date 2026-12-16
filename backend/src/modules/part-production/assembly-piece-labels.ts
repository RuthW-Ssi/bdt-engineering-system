import type { PrismaService } from '../../prisma/prisma.service'
import { markKey } from '../cutting-plan-plate-test/nc-plate'
import { effectiveQty } from '../projects/progress-shared'
import { KIT_DISPATCH_SOURCES } from './kit.service'
import { markQtyTotal } from './assembly-piece-rules'
import { buPieceCode, kitIssueCode } from './kit-issue-rules'
import { pieceScanUrl, tagQrDataUrl } from './tag-label'

// Printable assembly piece labels + the per-mark numbers (qty total / active) shared by the piece service and
// KitIssueService.get. Plan: assembly-qr-dev-plan.md §4 (labels).
const num = (v: unknown) => (v == null ? null : Number(v))

export type BomRow = { id: number; assembly_mark: string; name: string | null; qty: unknown; weight_kg: unknown; length_mm: unknown; dispatch: { zone_id: number } }

/** ACTIVE BOM assemblies of a project that take part in kits (same scope as the kit allocation). */
export function projectBom(db: Pick<PrismaService, 'bom_assembly'>, projectId: number): Promise<BomRow[]> {
  return db.bom_assembly.findMany({
    where: { status: 'ACTIVE', dispatch: { project_id: projectId, source: { in: KIT_DISPATCH_SOURCES } } },
    select: { id: true, assembly_mark: true, name: true, qty: true, weight_kg: true, length_mm: true, dispatch: { select: { zone_id: true } } },
  })
}

/** Σ effective qty of the mark over the project's ACTIVE BOM rows (same value the Kit-FIT issue uses). */
export function qtyTotalOf(bom: BomRow[], key: string): number {
  return markQtyTotal(bom.map(b => ({ mark: b.assembly_mark, qty: effectiveQty(b.qty) })), key)
}

type PieceRow = { id: number; code: string; serial_no: number; assembly_mark: string; mark_key: string; zone_id: number; project_id: number; print_count: number; kit_issue_id: number | null; bu_piece_id: number | null }

/** One label per piece (any status is the caller's choice). QR = PNG data URL of the scan page URL. */
export async function buildPieceLabels(db: Pick<PrismaService, 'bom_assembly' | 'project' | 'project_zone'>, pieces: PieceRow[]) {
  const projectIds = [...new Set(pieces.map(p => p.project_id))]
  const [projects, zones, boms] = await Promise.all([
    db.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, project_code: true } }),
    db.project_zone.findMany({ where: { id: { in: [...new Set(pieces.map(p => p.zone_id))] } }, select: { id: true, code: true } }),
    Promise.all(projectIds.map(async id => [id, await projectBom(db, id)] as const)),
  ])
  const pc = new Map(projects.map(p => [p.id, p.project_code]))
  const zc = new Map(zones.map(z => [z.id, z.code]))
  const bomOf = new Map(boms)
  return Promise.all(pieces.map(async p => {
    const rows = bomOf.get(p.project_id) ?? []
    const cur = rows.find(b => b.dispatch.zone_id === p.zone_id && markKey(b.assembly_mark) === p.mark_key) ?? null
    const url = pieceScanUrl(pc.get(p.project_id) ?? '', p.assembly_mark, p.serial_no)
    return {
      piece_id: p.id, code: p.code, project_code: pc.get(p.project_id) ?? null, zone: zc.get(p.zone_id) ?? null,
      assembly_mark: p.assembly_mark, serial_no: p.serial_no, qty_total: qtyTotalOf(rows, p.mark_key), name: cur?.name ?? null,
      weight_kg_each: cur?.weight_kg != null ? Math.round((Number(cur.weight_kg) / effectiveQty(cur.qty)) * 1000) / 1000 : null,
      length_mm: num(cur?.length_mm),
      kit_issue_code: p.kit_issue_id ? kitIssueCode(p.kit_issue_id) : null, bu_piece_code: p.bu_piece_id ? buPieceCode(p.bu_piece_id) : null,
      print_count: p.print_count, url, qr: await tagQrDataUrl(url),
    }
  }))
}
