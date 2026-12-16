import type { Prisma } from '@prisma/client'

// Part Production P2 — stock-move ledger rows (pure build + validate, one createMany write in the caller's tx).
// pp_stock_move is immutable: one row per location change of a plate, of part pieces on a tag, or of a BU piece.
// On-hand is read from the items' own state columns (pp_plate.location, pp_part_tag.kit_location, pp_bu_piece.location).
// The CHECKs in migration 20261218100000_part_production_p2 mirror stockMoveError(); this fails earlier with a message.
// Plan: part-production/p2-dev-plan.md §2 pp_stock_move.

export const STOCK_ITEM_TYPE = { PLATE: 'PLATE', TAG: 'TAG', BU: 'BU' } as const
export type StockItemType = (typeof STOCK_ITEM_TYPE)[keyof typeof STOCK_ITEM_TYPE]
export const STOCK_ITEM_TYPES: StockItemType[] = Object.values(STOCK_ITEM_TYPE)

export const STOCK_MOVE_REASON = {
  ISSUE: 'ISSUE', // CO issue: plate warehouse → staging
  RELEASE: 'RELEASE', // CO release: plate back to the warehouse
  CUT: 'CUT', // CO cut: plate consumed (to = null)
  REMNANT: 'REMNANT', // CO cut: new remnant plate (from = null)
  SORT: 'SORT', // tag pieces sorted into a kit location (from = null or the previous kit location)
  KIT_ISSUE: 'KIT_ISSUE', // tag pieces / BU piece handed out with a kit
  KIT_VOID: 'KIT_VOID', // kit issue voided: back where they came from
  BU_DONE: 'BU_DONE', // BU piece finished: BU line → BU stock
  SCRAP: 'SCRAP', // BU piece scrapped (to = null)
  TRANSFER: 'TRANSFER', // manual move between locations of the same kind
} as const
export type StockMoveReason = (typeof STOCK_MOVE_REASON)[keyof typeof STOCK_MOVE_REASON]
export const STOCK_MOVE_REASONS: StockMoveReason[] = Object.values(STOCK_MOVE_REASON)

/** ref_type values (≤ 12 chars): the document that caused the move. */
export const STOCK_REF = { CO: 'PP_CO', KIT_ISSUE: 'PP_KIT_ISSUE', BU: 'PP_BU', IMPORT: 'PP_IMPORT' } as const
export type StockRefType = (typeof STOCK_REF)[keyof typeof STOCK_REF]

const NOTE_MAX = 200
const REF_TYPE_MAX = 12
const LOCATION_MAX = 40

export interface StockMoveInput {
  /** Exactly one of the three item ids. */
  plate_id?: number | null
  tag_id?: number | null
  bu_piece_id?: number | null
  /** Pieces moved; default 1. Plates and BU pieces always move as 1. */
  qty?: number
  /** null = from outside (import, cut, first sort). */
  from: string | null
  /** null = consumed / scrapped. */
  to: string | null
  reason: StockMoveReason
  ref?: { type: StockRefType | string; id: number } | null
  note?: string | null
  uid: number
  /** Defaults to the DB clock. Pass the tx's `now` when several rows must share one timestamp. */
  at?: Date
}

function itemOf(m: StockMoveInput): { type: StockItemType; field: 'plate_id' | 'tag_id' | 'bu_piece_id'; id: number }[] {
  const out: { type: StockItemType; field: 'plate_id' | 'tag_id' | 'bu_piece_id'; id: number }[] = []
  if (m.plate_id != null) out.push({ type: 'PLATE', field: 'plate_id', id: m.plate_id })
  if (m.tag_id != null) out.push({ type: 'TAG', field: 'tag_id', id: m.tag_id })
  if (m.bu_piece_id != null) out.push({ type: 'BU', field: 'bu_piece_id', id: m.bu_piece_id })
  return out
}

/** null when the move is valid, else why not. */
export function stockMoveError(m: StockMoveInput): string | null {
  const items = itemOf(m)
  if (items.length !== 1) return `A stock move needs exactly one of plate_id / tag_id / bu_piece_id (got ${items.length})`
  const item = items[0]
  if (!Number.isInteger(item.id) || item.id <= 0) return `Invalid ${item.field} ${item.id}`
  const qty = m.qty ?? 1
  if (!Number.isInteger(qty) || qty <= 0) return `Stock move qty must be a whole number > 0 (got ${qty})`
  if (item.type !== 'TAG' && qty !== 1) return `A ${item.type} move is always qty 1 (got ${qty})`
  if (!(STOCK_MOVE_REASONS as string[]).includes(m.reason)) return `Unknown stock move reason ${m.reason}`
  if (m.from == null && m.to == null) return 'A stock move needs a from or a to location'
  for (const [k, v] of [['from', m.from], ['to', m.to]] as const) {
    if (v != null && (!v.trim() || v.length > LOCATION_MAX)) return `Invalid ${k} location "${v}"`
  }
  if (m.from != null && m.from === m.to) return `From and to are the same location (${m.from})`
  if (m.ref && (!m.ref.type || m.ref.type.length > REF_TYPE_MAX || !Number.isInteger(m.ref.id))) return `Invalid ref ${m.ref.type}:${m.ref.id}`
  if (m.note != null && m.note.length > NOTE_MAX) return `Note longer than ${NOTE_MAX} characters`
  if (!Number.isInteger(m.uid) || m.uid <= 0) return 'A stock move needs the user id'
  return null
}

/** pp_stock_move create payload; throws on an invalid move (a bug in the caller, not user input). */
export function stockMoveData(m: StockMoveInput): Prisma.pp_stock_moveCreateManyInput {
  const err = stockMoveError(m)
  if (err) throw new Error(err)
  const item = itemOf(m)[0]
  return {
    item_type: item.type,
    plate_id: m.plate_id ?? null,
    tag_id: m.tag_id ?? null,
    bu_piece_id: m.bu_piece_id ?? null,
    qty: m.qty ?? 1,
    from_location: m.from,
    to_location: m.to,
    reason: m.reason,
    ref_type: m.ref?.type ?? null,
    ref_id: m.ref?.id ?? null,
    note: m.note ?? null,
    move_uid: m.uid,
    ...(m.at ? { move_at: m.at } : {}),
  }
}

type MoveClient = Pick<Prisma.TransactionClient, 'pp_stock_move'>

/** Writes the moves inside `tx` (same transaction as the state change). All are validated before anything is written. */
export async function writeStockMoves(tx: MoveClient, moves: StockMoveInput | StockMoveInput[]): Promise<number> {
  const list = Array.isArray(moves) ? moves : [moves]
  if (!list.length) return 0
  const data = list.map(stockMoveData)
  const res = await tx.pp_stock_move.createMany({ data })
  return res.count
}
