import { markKey, PLATE_PROFILE } from '../cutting-plan-plate-test/nc-plate'
import { effectiveQty } from '../projects/progress-shared'

// Kit completeness per assembly (plan §3), plate parts only. Pure: no I/O, same input → same output.
//
// demand(assembly, mark) = bom_assembly_part.qty (pieces per ONE assembly) × effectiveQty(bom_assembly.qty)
//   Q2 evidence: Tekla's Assembly Part List writes the count per set (0X225 IP1-1 ×35 lists IP1-p5 ×4, the Part List
//   total is 140 = 4 × 35); BomUploadService stores it as is; MO pre-shop and WO part budgets use it the same way.
// supply(mark) = part tags matched by markKey(drawing_part_no_version_no) = markKey(bom_part.part_mark):
//   cut = Σ tag.qty on CUT Cutting Orders, sorted = Σ tag.qty_sorted (always ≤ cut).
// Allocation is project-wide (a mark shared by several assemblies / zones takes from one pool) in erection order:
// project_zone.erection_sequence (nulls last), assembly mark (natural), id. Greedy: each assembly in turn takes sorted
// pieces first, then cut-not-sorted, then — only to say where the missing pieces stand — pieces still on ISSUED,
// RESERVED and DRAFT (waiting for a plate) Cutting Orders; whatever is left is not nested on any Cutting Order.
// Zone / status filters are applied by the caller AFTER allocation, so filtering never changes a kit's numbers.

export const KIT_STATUSES = ['NO_PLATE_PARTS', 'NOT_STARTED', 'PARTIAL', 'CUT', 'COMPLETE'] as const
export type KitStatus = (typeof KIT_STATUSES)[number]
export type CoStatus = 'DRAFT' | 'RESERVED' | 'ISSUED' | 'CUT'
export const UNMATCHED_REASONS = ['NO_MARK', 'NOT_IN_BOM', 'NOT_PLATE', 'NO_ASSEMBLY'] as const
export type UnmatchedReason = (typeof UNMATCHED_REASONS)[number]
export const UNMATCHED_TEXT: Record<UnmatchedReason, string> = {
  NO_MARK: 'The cutting plan row has no drawing / part mark',
  NOT_IN_BOM: 'No ACTIVE BOM part of this project has this mark',
  NOT_PLATE: 'The BOM part with this mark is not a plate (profile not PL / PLT)',
  NO_ASSEMBLY: 'The plate part is in the BOM but no ACTIVE assembly uses it',
}

export interface KitZone { id: number; code: string; label: string; erection_sequence: number | null }
export interface KitAssemblyInput {
  id: number
  mark: string
  name: string | null
  qty: unknown // bom_assembly.qty (Decimal | number | null)
  zone: KitZone
  parts: { part_mark: string; profile: string | null; qty: unknown }[] // bom_assembly_part.qty per set
}
export interface KitTagInput {
  tag_id: number
  co_id: number
  co_status: CoStatus
  mark: string | null // cutting_plan_order_part.drawing_part_no_version_no
  qty: number
  qty_sorted: number
}
export interface KitBomPart { part_mark: string; profile: string | null } // every ACTIVE BOM part of the project

export interface KitLine {
  key: string
  mark: string
  profile: string | null
  qty_per_set: number
  demand: number
  sorted: number
  cut: number // includes sorted
  issued: number
  reserved: number
  waiting_plate: number // on DRAFT Cutting Orders (no plate reserved yet)
  not_nested: number
}
export interface KitAssembly {
  id: number
  mark: string
  name: string | null
  qty: number
  zone: KitZone
  status: KitStatus
  demand: number
  cut: number
  sorted: number
  lines_total: number
  lines_cut: number
  lines_sorted: number
  lines: KitLine[]
}
export interface UnmatchedTag extends KitTagInput { reason: UnmatchedReason }
export interface MarkSurplus { key: string; mark: string; demand: number; cut: number; sorted: number; surplus: number }
export interface KitResult { assemblies: KitAssembly[]; unmatched: UnmatchedTag[]; surplus: MarkSurplus[] }

const natural = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })
const isPlate = (profile: string | null) => PLATE_PROFILE.test((profile ?? '').trim())
const qtyNum = (v: unknown) => {
  const n = Number(v ?? 0)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** Erection order: zone erection_sequence (nulls last), assembly mark natural, id. */
export function erectionOrder(a: Pick<KitAssemblyInput, 'id' | 'mark' | 'zone'>, b: Pick<KitAssemblyInput, 'id' | 'mark' | 'zone'>) {
  const sa = a.zone.erection_sequence, sb = b.zone.erection_sequence
  if (sa !== sb) {
    if (sa == null) return 1
    if (sb == null) return -1
    return sa - sb
  }
  return natural(a.mark, b.mark) || a.id - b.id
}

export function kitStatus(lines: Pick<KitLine, 'demand' | 'cut' | 'sorted'>[]): KitStatus {
  const need = lines.filter(l => l.demand > 0)
  if (!need.length) return 'NO_PLATE_PARTS'
  if (need.every(l => l.sorted >= l.demand)) return 'COMPLETE'
  if (need.every(l => l.cut >= l.demand)) return 'CUT'
  if (need.every(l => l.cut === 0)) return 'NOT_STARTED'
  return 'PARTIAL'
}

interface Pool { mark: string; sorted: number; cutUnsorted: number; issued: number; reserved: number; draft: number; cut: number; sortedTotal: number }

export function allocateKits(assemblies: KitAssemblyInput[], tags: KitTagInput[], bomParts: KitBomPart[]): KitResult {
  // Plate demand lines per assembly (same key twice in one assembly → one line, per-set qty added up).
  const prepared = [...assemblies].sort(erectionOrder).map(a => {
    const qty = effectiveQty(a.qty)
    const byKey = new Map<string, { key: string; mark: string; profile: string | null; qty_per_set: number }>()
    for (const p of a.parts) {
      if (!isPlate(p.profile)) continue
      const mark = p.part_mark.trim()
      const key = markKey(mark)
      if (!key) continue
      const had = byKey.get(key)
      if (had) had.qty_per_set += qtyNum(p.qty)
      else byKey.set(key, { key, mark, profile: p.profile?.trim() || null, qty_per_set: qtyNum(p.qty) })
    }
    return { a, qty, lines: [...byKey.values()] }
  })
  const demandKeys = new Set(prepared.flatMap(p => p.lines.map(l => l.key)))

  // BOM marks of the project (for the unmatched reasons): key → is any row a plate
  const bomPlate = new Map<string, boolean>()
  for (const p of bomParts) {
    const key = markKey(p.part_mark)
    if (key) bomPlate.set(key, (bomPlate.get(key) ?? false) || isPlate(p.profile))
  }

  // Supply pools per mark; tags of marks no assembly needs go to the unmatched bucket with a reason.
  const pools = new Map<string, Pool>()
  const unmatched: UnmatchedTag[] = []
  for (const t of [...tags].sort((x, y) => x.tag_id - y.tag_id)) {
    const mark = (t.mark ?? '').trim()
    const key = markKey(mark)
    if (!key || !demandKeys.has(key)) {
      const reason: UnmatchedReason = !key ? 'NO_MARK' : !bomPlate.has(key) ? 'NOT_IN_BOM' : !bomPlate.get(key) ? 'NOT_PLATE' : 'NO_ASSEMBLY'
      unmatched.push({ ...t, reason })
      continue
    }
    const pool = pools.get(key) ?? { mark, sorted: 0, cutUnsorted: 0, issued: 0, reserved: 0, draft: 0, cut: 0, sortedTotal: 0 }
    const qty = Math.max(0, t.qty)
    if (t.co_status === 'CUT') {
      const sorted = Math.min(qty, Math.max(0, t.qty_sorted))
      pool.sorted += sorted
      pool.cutUnsorted += qty - sorted
      pool.cut += qty
      pool.sortedTotal += sorted
    } else if (t.co_status === 'ISSUED') pool.issued += qty
    else if (t.co_status === 'RESERVED') pool.reserved += qty
    else pool.draft += qty
    pools.set(key, pool)
  }

  const take = (pool: Pool | undefined, field: 'sorted' | 'cutUnsorted' | 'issued' | 'reserved' | 'draft', want: number) => {
    if (!pool || want <= 0) return 0
    const n = Math.min(want, pool[field])
    pool[field] -= n
    return n
  }

  const demandByKey = new Map<string, number>()
  const out: KitAssembly[] = prepared.map(({ a, qty, lines }) => {
    const kitLines: KitLine[] = lines.map(l => {
      const demand = l.qty_per_set * qty
      demandByKey.set(l.key, (demandByKey.get(l.key) ?? 0) + demand)
      const pool = pools.get(l.key)
      let left = demand
      const sorted = take(pool, 'sorted', left); left -= sorted
      const unsorted = take(pool, 'cutUnsorted', left); left -= unsorted
      const issued = take(pool, 'issued', left); left -= issued
      const reserved = take(pool, 'reserved', left); left -= reserved
      const waiting = take(pool, 'draft', left); left -= waiting
      return {
        key: l.key, mark: l.mark, profile: l.profile, qty_per_set: l.qty_per_set, demand,
        sorted, cut: sorted + unsorted, issued, reserved, waiting_plate: waiting, not_nested: left,
      }
    })
    kitLines.sort((x, y) => natural(x.mark, y.mark))
    const sum = (f: (l: KitLine) => number) => kitLines.reduce((s, l) => s + f(l), 0)
    return {
      id: a.id, mark: a.mark, name: a.name, qty, zone: a.zone,
      status: kitStatus(kitLines),
      demand: sum(l => l.demand), cut: sum(l => l.cut), sorted: sum(l => l.sorted),
      lines_total: kitLines.filter(l => l.demand > 0).length,
      lines_cut: kitLines.filter(l => l.demand > 0 && l.cut >= l.demand).length,
      lines_sorted: kitLines.filter(l => l.demand > 0 && l.sorted >= l.demand).length,
      lines: kitLines,
    }
  })

  // Cut pieces beyond the project's whole demand for the mark (over-nested, or BOM qty reduced after cutting).
  const surplus: MarkSurplus[] = []
  for (const [key, pool] of pools) {
    const demand = demandByKey.get(key) ?? 0
    if (pool.cut > demand) surplus.push({ key, mark: pool.mark, demand, cut: pool.cut, sorted: pool.sortedTotal, surplus: pool.cut - demand })
  }
  surplus.sort((x, y) => natural(x.mark, y.mark))
  return { assemblies: out, unmatched, surplus }
}

/** Project of a cutting-plan order row: the curated project_code, else the parsed order number without its "-n" suffix
 *  (real reports write the order as "0X225-1" for project 0X225). Upper case, trimmed; null when neither is set. */
export function orderProjectCode(o: { project_code: string | null; order_number: string | null }): string | null {
  const curated = o.project_code?.trim()
  if (curated) return curated.toUpperCase()
  const parsed = o.order_number?.trim().replace(/-\d+$/, '')
  return parsed ? parsed.toUpperCase() : null
}
