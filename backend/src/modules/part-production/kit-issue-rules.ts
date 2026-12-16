import { markKey } from '../cutting-plan-plate-test/nc-plate'
import { coCode } from './co-rules'
import { LOCATION, LOCATION_KIND, LocationKind } from './locations'
import type { KitStage, StageKit } from './kit-allocation'

// Part Production P2 — kit issue / void / BU piece rules (pure, no Prisma). Plan: part-production/p2-dev-plan.md §3.

/** pg_advisory_xact_lock(PP_KIT_LOCK, project_id): every kit issue / void / role change of a project runs one at a
 *  time (same pattern as ZONE_MO_LOCK 4201 / BOM_PRESHOP_LOCK 4202). */
export const PP_KIT_LOCK = 4301

export const KIT_ISSUE_STATUS = { ISSUED: 'ISSUED', VOID: 'VOID' } as const
export const KIT_ISSUE_STATUSES = Object.values(KIT_ISSUE_STATUS)
export const BU_STATUS = { IN_PROCESS: 'IN_PROCESS', IN_STOCK: 'IN_STOCK', ISSUED: 'ISSUED', SCRAPPED: 'SCRAPPED', VOID: 'VOID' } as const
export type BuStatus = (typeof BU_STATUS)[keyof typeof BU_STATUS]
export const BU_STATUSES: BuStatus[] = Object.values(BU_STATUS)

export const kitIssueCode = (id: number) => `KI-${String(id).padStart(6, '0')}`
export const buPieceCode = (id: number) => `BU-${String(id).padStart(6, '0')}`

/** Where an issued kit goes (location kind) and its default location. */
export const STAGE_TO_KIND: Record<KitStage, LocationKind> = { BU: LOCATION_KIND.BU_WIP, FIT: LOCATION_KIND.FIT_WIP }
export const STAGE_TO_DEFAULT: Record<KitStage, string> = { BU: LOCATION.BU_LINE, FIT: LOCATION.FIT_WIP }

/** BU piece transitions: IN_PROCESS → IN_STOCK (done) → ISSUED (Kit-FIT); IN_PROCESS / IN_STOCK → SCRAPPED. */
export const BU_TRANSITIONS: Record<'done' | 'scrap', BuStatus[]> = {
  done: [BU_STATUS.IN_PROCESS],
  scrap: [BU_STATUS.IN_PROCESS, BU_STATUS.IN_STOCK],
}
export function buTransitionError(action: 'done' | 'scrap', status: string): string | null {
  const from = BU_TRANSITIONS[action]
  return (from as string[]).includes(status) ? null : `Cannot ${action} a BU piece that is ${status} (allowed from ${from.join(' / ')})`
}

/** sets must be a whole number 1..sets_ready (no partial kits). null when fine. */
export function setsError(kit: StageKit, stage: KitStage, sets: number): string | null {
  if (kit.status === 'NA') return `This assembly has no ${stage === 'BU' ? 'Kit-BU (no confirmed web / flange roles)' : 'Kit-FIT'}`
  if (!Number.isInteger(sets) || sets < 1) return 'sets must be a whole number ≥ 1'
  const left = kit.sets_total - kit.sets_issued
  if (sets > left) return `Only ${left} set(s) of Kit-${stage} are left to issue`
  if (sets > kit.sets_ready) return `Only ${kit.sets_ready} set(s) of Kit-${stage} are ready (sorted${kit.bu_in_stock != null ? ' + BU pieces in stock' : ''}) — no partial kits`
  return null
}

/** Body of the 409 { code: 'QC100_PENDING' }: the listed tags' Cutting Orders still wait for their 100% QC (S30-QC100). */
export function qc100Pending(tags: { id: number; co: { id: number } }[], what: string) {
  const cos = [...new Set(tags.map(t => coCode(t.co.id)))]
  return {
    code: 'QC100_PENDING',
    message: `Parts of ${cos.join(', ') || 'a Cutting Order'} ${what}`,
    tags: tags.map(t => ({ tag_id: t.id, co_id: t.co.id, co_code: coCode(t.co.id) })),
  }
}

export interface TagCandidate {
  tag_id: number
  mark: string | null
  free: number // qty_sorted − qty_issued
  cut_at: Date | null
}
export interface PlannedTagLine { tag_id: number; key: string; part_mark: string; qty: number }

/** Tag lines of one issue: exactly qty_per_set × sets per kit mark. `requested` = scanned tags (qty optional = take
 *  what is needed from it); without it, FIFO by cut_at (nulls last) then tag id. Returns the lines or an error. */
export function planTagLines(
  kitLines: { key: string; mark: string; qty_per_set: number; demand: number }[],
  sets: number,
  candidates: TagCandidate[],
  requested?: { tag_id: number; qty?: number }[] | null,
): { lines: PlannedTagLine[] } | { error: string } {
  const need = new Map<string, { mark: string; qty: number }>()
  for (const l of kitLines) if (l.demand > 0 && l.qty_per_set > 0) need.set(l.key, { mark: l.mark, qty: l.qty_per_set * sets })
  const byId = new Map(candidates.map(c => [c.tag_id, c]))
  const lines: PlannedTagLine[] = []
  if (requested?.length) {
    const left = new Map([...need].map(([k, v]) => [k, v.qty]))
    const seen = new Set<number>()
    for (const r of requested) {
      if (seen.has(r.tag_id)) return { error: `Tag ${r.tag_id} is listed twice` }
      seen.add(r.tag_id)
      const c = byId.get(r.tag_id)
      if (!c) return { error: `Tag ${r.tag_id} is not a sorted tag of this project` }
      const key = markKey(c.mark ?? '')
      if (!need.has(key)) return { error: `Tag ${r.tag_id} (${c.mark ?? 'no mark'}) is not a part of this kit` }
      const want = left.get(key) ?? 0
      const qty = r.qty ?? Math.min(want, c.free)
      if (!Number.isInteger(qty) || qty < 1) return { error: `Tag ${r.tag_id}: qty must be a whole number ≥ 1` }
      if (qty > c.free) return { error: `Tag ${r.tag_id} has only ${c.free} free sorted piece(s)` }
      if (qty > want) return { error: `Too many pieces of ${need.get(key)!.mark}: the kit needs ${need.get(key)!.qty}` }
      left.set(key, want - qty)
      lines.push({ tag_id: c.tag_id, key, part_mark: need.get(key)!.mark, qty })
    }
    const short = [...left].filter(([, q]) => q > 0)
    if (short.length) return { error: `Pieces missing: ${short.map(([k, q]) => `${need.get(k)!.mark} ×${q}`).join(', ')} — the kit needs exactly qty per set × sets of every mark` }
    return { lines }
  }
  const fifo = [...candidates].filter(c => c.free > 0).sort((a, b) =>
    (a.cut_at?.getTime() ?? Infinity) - (b.cut_at?.getTime() ?? Infinity) || a.tag_id - b.tag_id)
  for (const [key, n] of need) {
    let left = n.qty
    for (const c of fifo) {
      if (left === 0) break
      if (markKey(c.mark ?? '') !== key) continue
      const q = Math.min(left, c.free)
      lines.push({ tag_id: c.tag_id, key, part_mark: n.mark, qty: q })
      left -= q
    }
    if (left > 0) return { error: `Not enough free sorted pieces of ${n.mark} (short ${left})` }
  }
  return { lines }
}

/** BU pieces for a FIT issue: `sets` IN_STOCK pieces of the same assembly; scanned ids are checked, else oldest done first. */
export function pickBuPieces(
  sets: number,
  inStock: { id: number; done_at: Date | null }[],
  requested?: number[] | null,
): { ids: number[] } | { error: string } {
  if (requested?.length) {
    const own = new Set(inStock.map(p => p.id))
    if (new Set(requested).size !== requested.length) return { error: 'A BU piece is listed twice' }
    const bad = requested.filter(id => !own.has(id))
    if (bad.length) return { error: `BU piece(s) ${bad.map(buPieceCode).join(', ')} are not IN_STOCK pieces of this assembly` }
    if (requested.length !== sets) return { error: `A Kit-FIT of ${sets} set(s) takes exactly ${sets} BU piece(s) (got ${requested.length})` }
    return { ids: [...requested] }
  }
  const ids = [...inStock].sort((a, b) => (a.done_at?.getTime() ?? Infinity) - (b.done_at?.getTime() ?? Infinity) || a.id - b.id).slice(0, sets).map(p => p.id)
  if (ids.length < sets) return { error: `Only ${ids.length} BU piece(s) of this assembly are IN_STOCK` }
  return { ids }
}

/** null when the issue may be voided as far as its own pieces go (the WO-release invariant is checked separately). */
export function voidError(issue: { status: string; stage: string }, buPieces: { id: number; status: string }[]): string | null {
  if (issue.status !== KIT_ISSUE_STATUS.ISSUED) return `Kit issue is ${issue.status}`
  if (issue.stage === 'BU') {
    const moved = buPieces.filter(p => p.status !== BU_STATUS.IN_PROCESS)
    if (moved.length) return `BU piece(s) ${moved.map(p => `${buPieceCode(p.id)} ${p.status}`).join(', ')} are no longer IN_PROCESS — a Kit-BU can be voided only before its pieces are done`
  }
  return null
}
