import type { Prisma } from '@prisma/client'
import { changedAfterCutoff, newLineageCache, type BomLineageService, type LineageCache } from '../mark-rename/bom-lineage.service'
import type { FieldChange, PartChange } from '../mark-rename/assembly-diff'

// MO follows the BOM (2026-11-26, wiki features/mo-bom-sync-plan.md §4): what
// the MO page's BOM update button lists. Read only. A WO mark keeps its own
// row when the sync moves the MO line (Task 3) — when that row was replaced
// by changed data, or dropped, the factory decides (decisions 8/12); on a
// DONE WO it is information only (decision 15). Ruling 3: a successor with
// identical data is no decision (the sync already moved those marks).

export type DecisionItem = {
  work_order_id: number; wo_code: string; wo_status: string; work_order_mark_id: number
  bom_assembly_id: number // the WO mark's current row
  target_assembly_id: number | null // null = removed from the BOM
  old_mark: string; new_mark: string | null; fields: FieldChange[]; parts: PartChange[]
  qty_planned: number; qty_done: number; new_qty: number | null; is_last_mark: boolean
  // ruling 21: the accept's pool — Σ qty_planned of non-removed marks on open
  // (not DONE / CANCELLED) WOs of this MO + this WO's operation, on the old or
  // the target row; on_target = those WOs already on the target row
  op_total_planned: number
  on_target: { work_order_id: number; wo_code: string; qty_planned: number; qty_done: number }[]
}
export type InfoItem = { id: number; at: string; by: string; text: string } // id: the History row (ack by id, ruling 19)
export type BomUpdates = { decisions: DecisionItem[]; done_wo_info: DecisionItem[]; info: InfoItem[]; badge: number }

/** History reasons the info list shows (sync rows, create row) and the ack row. */
export const BOM_UPDATE_PREFIX = 'อัปเดตตาม BOM '
export const BOM_CREATE_PREFIX = 'สร้าง MO จาก BOM'
export const BOM_ACK_REASON = 'รับทราบ BOM update'

type Db = Pick<Prisma.TransactionClient, 'work_order_mark' | 'mo_status_history' | 'bom_assembly' | 'bom_dispatch' | 'bom_mark_rename'>
type Lineage = Pick<BomLineageService, 'successorOf' | 'diffRows' | 'supersededAt'>
type Change = Pick<DecisionItem, 'target_assembly_id' | 'new_mark' | 'new_qty' | 'fields' | 'parts'>

const num = (v: unknown) => (v == null ? 0 : Number(v))

/** WO marks of the MO whose row needs the factory: [open WOs, DONE WOs]. */
async function woMarkItems(db: Db, lineage: Lineage, moId: number, cutoff: Date | null | undefined, openOnly: boolean, cache?: LineageCache): Promise<{ open: DecisionItem[]; done: DecisionItem[] }> {
  const marks = await db.work_order_mark.findMany({
    where: { removed_at: null, work_order: { mo_id: moId, status: openOnly ? { notIn: ['CANCELLED', 'DONE'] } : { not: 'CANCELLED' } } },
    select: {
      id: true, work_order_id: true, bom_assembly_id: true, qty_planned: true, qty_done: true,
      bom_assembly: { select: { assembly_mark: true, status: true, dispatch: { select: { source: true, revision: true } } } },
      work_order: { select: { wo_code: true, status: true, source_routing_op_id: true } },
    },
    orderBy: [{ work_order_id: 'asc' }, { id: 'asc' }],
  })
  const liveOnWo = new Map<number, number>()
  for (const m of marks) liveOnWo.set(m.work_order_id, (liveOnWo.get(m.work_order_id) ?? 0) + 1)

  // one row may sit on several WOs — resolve it once
  const changes = new Map<number, Promise<Change | null>>()
  const changeOf = (assemblyId: number) => {
    let p = changes.get(assemblyId)
    if (!p) {
      p = (async (): Promise<Change | null> => {
        const s = await lineage.successorOf(db, assemblyId, cache)
        // ruling 16: a supersession from before the MO's cutoff is no decision
        if (!(await changedAfterCutoff(lineage, db, assemblyId, s, cutoff))) return null
        if (s.kind === 'gone') return { target_assembly_id: null, new_mark: null, new_qty: null, fields: [], parts: [] }
        if (s.kind !== 'replaced' || s.row.id === assemblyId) return null // mo_owned / current
        const d = await lineage.diffRows(db, assemblyId, s.row.id, cache)
        if (d.identical) return null
        return { target_assembly_id: s.row.id, new_mark: s.row.assembly_mark, new_qty: s.row.qty, fields: d.fields, parts: d.parts }
      })()
      changes.set(assemblyId, p)
    }
    return p
  }

  const isOpen = (status: string) => status !== 'DONE' && status !== 'CANCELLED'
  const poolOf = (op: number | null, rows: number[]) => marks.filter(x => isOpen(x.work_order.status) && x.work_order.source_routing_op_id === op && rows.includes(x.bom_assembly_id))

  const open: DecisionItem[] = []
  const done: DecisionItem[] = []
  for (const m of marks) {
    // cheap skips before any lineage lookup: a row still ACTIVE is current, an
    // MO-page pre-shop row (rev 0) is MO-owned — neither is ever a decision
    const a = m.bom_assembly
    if (a.status === 'ACTIVE' || (a.dispatch.source === 'PRE_SHOP' && a.dispatch.revision === 0)) continue
    const c = await changeOf(m.bom_assembly_id)
    if (!c) continue
    const item: DecisionItem = {
      work_order_id: m.work_order_id, wo_code: m.work_order.wo_code, wo_status: m.work_order.status, work_order_mark_id: m.id,
      bom_assembly_id: m.bom_assembly_id, target_assembly_id: c.target_assembly_id,
      old_mark: m.bom_assembly.assembly_mark, new_mark: c.new_mark, fields: c.fields, parts: c.parts,
      qty_planned: num(m.qty_planned), qty_done: num(m.qty_done), new_qty: c.new_qty, is_last_mark: liveOnWo.get(m.work_order_id) === 1,
      op_total_planned: poolOf(m.work_order.source_routing_op_id, [m.bom_assembly_id, ...(c.target_assembly_id != null ? [c.target_assembly_id] : [])])
        .reduce((t, x) => t + num(x.qty_planned), 0),
      on_target: c.target_assembly_id == null ? [] : poolOf(m.work_order.source_routing_op_id, [c.target_assembly_id])
        .map(x => ({ work_order_id: x.work_order_id, wo_code: x.work_order.wo_code, qty_planned: num(x.qty_planned), qty_done: num(x.qty_done) })),
    }
    ;(m.work_order.status === 'DONE' ? done : open).push(item)
  }
  return { open, done }
}

type MoRef = { id: number; bom_ack_at: Date | null; bom_ack_history_id?: number | null; follows_bom?: boolean; bom_cutoff_at?: Date | null }
/** Rulings 16 + 24: the cutoff applies to legacy MOs only. */
export const cutoffOf = (mo: { follows_bom?: boolean; bom_cutoff_at?: Date | null }) => (mo.follows_bom ? null : mo.bom_cutoff_at ?? null)

/** The MO's BOM updates: decisions, DONE-WO information, unacknowledged
 *  History rows of kind BOM update (see infoItems). */
export async function bomUpdates(db: Db, lineage: Lineage, mo: MoRef): Promise<BomUpdates> {
  const { open, done } = await woMarkItems(db, lineage, mo.id, cutoffOf(mo), false, newLineageCache())
  const info = await infoItems(db, mo)
  return { decisions: open, done_wo_info: done, info, badge: open.length + info.length }
}

/** The MO list badge (ruling 22): open decisions + information — DONE WOs are
 *  never looked up. `cache`: one zone BOM / rename read shared by the list. */
export async function bomBadge(db: Db, lineage: Lineage, mo: MoRef, cache?: LineageCache): Promise<number> {
  const { open } = await woMarkItems(db, lineage, mo.id, cutoffOf(mo), true, cache)
  return open.length + (await infoItems(db, mo)).length
}

/** The MO list badges in a few queries (security review 2026-11-30 F-1): one
 *  read of every MO's BOM update History rows, one read of open-WO marks whose
 *  row is no longer ACTIVE; only MOs with such a mark get the per-mark lineage
 *  walk, sharing one cache. Same numbers as bomBadge per MO. */
export async function bomBadges(db: Db, lineage: Lineage, mos: MoRef[]): Promise<Map<number, number>> {
  const out = new Map(mos.map(m => [m.id, 0]))
  if (mos.length === 0) return out
  const ids = mos.map(m => m.id)
  const byId = new Map(mos.map(m => [m.id, m]))

  const hist = await db.mo_status_history.findMany({
    where: { mo_id: { in: ids }, OR: [{ reason: { startsWith: BOM_UPDATE_PREFIX } }, { reason: { startsWith: BOM_CREATE_PREFIX } }] },
    select: { id: true, mo_id: true, from_status: true, to_status: true, changed_at: true },
  })
  for (const h of hist) {
    const mo = byId.get(h.mo_id)
    if (mo && h.from_status === h.to_status && isUnacked(mo, h)) out.set(mo.id, out.get(mo.id)! + 1)
  }

  const superseded = await db.work_order_mark.findMany({
    where: { removed_at: null, bom_assembly: { status: { not: 'ACTIVE' } }, work_order: { mo_id: { in: ids }, status: { notIn: ['CANCELLED', 'DONE'] } } },
    select: { work_order: { select: { mo_id: true } } },
  })
  const withMarks = [...new Set(superseded.map(m => m.work_order.mo_id))]
  const cache = newLineageCache()
  for (let i = 0; i < withMarks.length; i += 5) {
    await Promise.all(withMarks.slice(i, i + 5).map(async id => {
      const mo = byId.get(id)!
      const { open } = await woMarkItems(db, lineage, id, cutoffOf(mo), true, cache)
      out.set(id, out.get(id)! + open.length)
    }))
  }
  return out
}

/** Same rule as infoItems' query: above the acked row id; else after bom_ack_at; else never acked. */
const isUnacked = (mo: MoRef, h: { id: number; changed_at: Date }) =>
  mo.bom_ack_history_id != null ? h.id > mo.bom_ack_history_id : mo.bom_ack_at ? h.changed_at > mo.bom_ack_at : true

/** Unacknowledged History rows of kind BOM update: id above the acked row
 *  (bom_ack_at only for an ack without one); all when never acked. */
async function infoItems(db: Db, mo: MoRef): Promise<InfoItem[]> {
  const rows = await db.mo_status_history.findMany({
    where: {
      mo_id: mo.id,
      OR: [{ reason: { startsWith: BOM_UPDATE_PREFIX } }, { reason: { startsWith: BOM_CREATE_PREFIX } }],
      ...(mo.bom_ack_history_id != null ? { id: { gt: mo.bom_ack_history_id } } : mo.bom_ack_at ? { changed_at: { gt: mo.bom_ack_at } } : {}),
    },
    select: { id: true, from_status: true, to_status: true, reason: true, changed_by: true, changed_at: true },
    orderBy: [{ changed_at: 'asc' }, { id: 'asc' }],
  })
  // edits only (from = to); a status row (e.g. the auto-reopen) is not an update entry
  return rows.filter(r => r.from_status === r.to_status).map(r => ({ id: r.id, at: r.changed_at.toISOString(), by: r.changed_by, text: r.reason }))
}

/** Open WO decisions — MO Complete waits for 0 (decision 10). `cutoff`: cutoffOf(mo). */
export async function openDecisionCount(db: Db, lineage: Lineage, moId: number, cutoff?: Date | null): Promise<number> {
  return (await woMarkItems(db, lineage, moId, cutoff, true, newLineageCache())).open.length
}
