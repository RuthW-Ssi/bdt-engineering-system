import { Prisma } from '@prisma/client'
import { ConflictException } from '@nestjs/common'
import { markKey } from '../cutting-plan-plate-test/nc-plate'
import type { KitAssembly } from './kit-allocation'

// Assembly piece QR — one row + one printed QR label per physical assembly piece (pure rules + one tx helper).
// Plan: part-production/assembly-qr-dev-plan.md §1 D3/D4/D6, §3.

export const ASM_PIECE_STATUS = { ACTIVE: 'ACTIVE', VOID: 'VOID' } as const
export type AsmPieceStatus = (typeof ASM_PIECE_STATUS)[keyof typeof ASM_PIECE_STATUS]
export const ASM_PIECE_STATUSES: AsmPieceStatus[] = Object.values(ASM_PIECE_STATUS)

/** Printed code "Z2-B12/001" (D4): trimmed mark / serial padded to max(3, digits of max(total qty of mark, serial)).
 *  Stored at creation and never recomputed. */
export function pieceCode(mark: string, serialNo: number, qtyTotal: number): string {
  const width = Math.max(3, String(Math.max(qtyTotal, serialNo)).length)
  return `${mark.trim()}/${String(serialNo).padStart(width, '0')}`
}

/** Total qty of a mark in the project (D3: one serial run per project + mark key): Σ effective qty over the ACTIVE
 *  BOM rows of the kit result with the same mark key (duplicate rows and other zones summed). */
export function markQtyTotal(assemblies: Pick<KitAssembly, 'mark' | 'qty'>[], key: string): number {
  return assemblies.filter(a => markKey(a.mark) === key).reduce((s, a) => s + a.qty, 0)
}

/** BU piece of each set in pick order (D6); sets without a BU piece get null. */
export function pairBuPieces(sets: number, buPieceIds: number[]): (number | null)[] {
  return Array.from({ length: sets }, (_, i) => buPieceIds[i] ?? null)
}

/** Manual generate check (D2). `count` omitted = all remaining (qtyTotal − ACTIVE). null when fine. */
export function generateError(
  kitFitStatus: string,
  qtyTotal: number,
  activeCount: number,
  count?: number | null,
): { status: 400 | 409; message: string } | null {
  if (kitFitStatus !== 'NA') return { status: 409, message: 'This assembly has a Kit-FIT — its pieces are created by the Kit-FIT issue' }
  const remaining = qtyTotal - activeCount
  if (count == null) return remaining < 1 ? { status: 409, message: `All ${qtyTotal} piece(s) of this mark already have a QR` } : null
  if (!Number.isInteger(count) || count < 1) return { status: 400, message: 'count must be a whole number ≥ 1' }
  if (count > remaining) return { status: 409, message: `Only ${Math.max(0, remaining)} piece(s) of this mark are left without a QR (qty ${qtyTotal}, ${activeCount} active)` }
  return null
}

export interface NewAssemblyPieces {
  project_id: number
  zone_id: number
  assembly_mark: string
  bom_assembly_id: number | null
  kit_issue_id: number | null
  bu_piece_ids: (number | null)[] // one entry per piece to create
  qty_total: number
  uid: number
}
type AsmPieceClient = Pick<Prisma.TransactionClient, 'pp_assembly_piece'>

/** Creates one piece per `bu_piece_ids` entry with serials MAX(serial_no)+1… over all statuses (D3, never reused).
 *  Call inside the PP_KIT_LOCK transaction; a unique clash (P2002) still becomes a 409. Rows in serial order. */
export async function createAssemblyPieces(tx: AsmPieceClient, p: NewAssemblyPieces) {
  if (!p.bu_piece_ids.length) return []
  const mark = p.assembly_mark.trim()
  const key = markKey(mark)
  const max = await tx.pp_assembly_piece.aggregate({ where: { project_id: p.project_id, mark_key: key }, _max: { serial_no: true } })
  const first = (max._max.serial_no ?? 0) + 1
  try {
    const rows = await tx.pp_assembly_piece.createManyAndReturn({
      data: p.bu_piece_ids.map((bu, i) => ({
        project_id: p.project_id, zone_id: p.zone_id, assembly_mark: mark, mark_key: key, serial_no: first + i,
        code: pieceCode(mark, first + i, p.qty_total), bom_assembly_id: p.bom_assembly_id, kit_issue_id: p.kit_issue_id,
        bu_piece_id: bu, status: ASM_PIECE_STATUS.ACTIVE, create_uid: p.uid,
      })),
      select: { id: true, code: true, serial_no: true, bu_piece_id: true },
    })
    return rows.sort((a, b) => a.serial_no - b.serial_no)
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Assembly piece numbers were taken by someone else — reload and try again')
    throw e
  }
}
