import { markKey, PLATE_PROFILE } from '../cutting-plan-plate-test/nc-plate'

// Part Production P2 — web / flange suggestion for a built-up (BU) assembly. Pure: no I/O.
// Same geometry idea as deriveHShape (libs/products/assembly-derivation.ts): the long plates (length ≥ 85 % of the
// assembly's longest part) are the BU plates; the web is the widest of them with one piece per set, the flanges are
// the next long plates whose pieces per set add up to 2. Confidence is high only for exactly 1 web + 2 flange pieces
// with an unambiguous web (the only 1-per-set long plate, or strictly wider than every other 1-per-set long plate).
// Suggestions are never stored by themselves: the planner confirms (bulk accept high, or set by hand).
// Plan: part-production/p2-dev-plan.md §3 Roles.

export const PART_ROLES = ['WEB', 'FLANGE', 'FIT'] as const
export type PartRole = (typeof PART_ROLES)[number]
export const BU_ROLES: PartRole[] = ['WEB', 'FLANGE']
export const isBuRole = (r: string | null | undefined) => r === 'WEB' || r === 'FLANGE'
export const ROLE_SOURCES = ['AUTO', 'MANUAL'] as const
export type RoleSource = (typeof ROLE_SOURCES)[number]

export const LONG_PLATE_RATIO = 0.85

export interface RolePartInput {
  part_mark: string
  profile: string | null
  length_mm: number | null
  qty_per_set: number // bom_assembly_part.qty (pieces per ONE assembly)
}
export interface RoleSuggestion {
  confidence: 'high' | 'low' | 'none'
  reason: string | null // why not high
  /** One entry per plate mark (merged by markKey), in input order of first appearance. */
  parts: { key: string; part_mark: string; role: PartRole; width_mm: number | null; length_mm: number | null; qty_per_set: number; long: boolean }[]
}

const isPlate = (profile: string | null) => PLATE_PROFILE.test((profile ?? '').trim())

/** Plate width from a Tekla plate profile ("PL12*200", "PL 12x200", "PLT10*400"): the larger of the two numbers. */
export function plateWidth(profile: string | null): number | null {
  const nums = (profile ?? '').replace(/^\s*PLT?/i, '').match(/\d+(?:\.\d+)?/g)?.map(Number).filter(n => n > 0) ?? []
  return nums.length >= 2 ? Math.max(nums[0], nums[1]) : null
}

export function suggestRoles(parts: RolePartInput[]): RoleSuggestion {
  // Merge rows of the same mark (same rule as the kit lines).
  const byKey = new Map<string, RoleSuggestion['parts'][number]>()
  let longest = 0
  for (const p of parts) {
    const len = Number(p.length_mm ?? 0)
    if (Number.isFinite(len) && len > longest) longest = len
    if (!isPlate(p.profile)) continue
    const mark = p.part_mark.trim()
    const key = markKey(mark)
    if (!key) continue
    const qty = Number(p.qty_per_set) > 0 ? Number(p.qty_per_set) : 0
    const had = byKey.get(key)
    if (had) had.qty_per_set += qty
    else byKey.set(key, { key, part_mark: mark, role: 'FIT', width_mm: plateWidth(p.profile), length_mm: len > 0 ? len : null, qty_per_set: qty, long: false })
  }
  const out = [...byKey.values()]
  if (!out.length) return { confidence: 'none', reason: 'No plate parts', parts: out }
  if (longest <= 0) return { confidence: 'none', reason: 'No part lengths', parts: out }

  for (const p of out) p.long = (p.length_mm ?? 0) >= LONG_PLATE_RATIO * longest
  const width = (p: { width_mm: number | null }) => p.width_mm ?? 0
  const byWidth = (a: RoleSuggestion['parts'][number], b: RoleSuggestion['parts'][number]) =>
    width(b) - width(a) || a.part_mark.localeCompare(b.part_mark, 'en', { numeric: true })
  const long = out.filter(p => p.long).sort(byWidth)
  const singles = long.filter(p => p.qty_per_set === 1)
  if (!singles.length) return { confidence: 'none', reason: 'No long plate with one piece per set (web)', parts: out }

  const web = singles[0]
  const flanges: typeof long = []
  let pieces = 0
  for (const p of long) {
    if (p === web || pieces >= 2) continue
    if (pieces + p.qty_per_set > 2) break
    flanges.push(p)
    pieces += p.qty_per_set
  }
  if (pieces !== 2) return { confidence: 'none', reason: 'Long plates do not give 2 flange pieces per set', parts: out }

  web.role = 'WEB'
  for (const f of flanges) f.role = 'FLANGE'
  const longPieces = long.reduce((s, p) => s + p.qty_per_set, 0)
  const webUnique = singles.length === 1 || singles.slice(1).every(s => width(s) < width(web))
  const reason = longPieces !== 3 ? `${longPieces} long plate pieces per set (expected 3)` : !webUnique ? 'Web not wider than the other single long plates' : null
  return { confidence: reason ? 'low' : 'high', reason, parts: out }
}
