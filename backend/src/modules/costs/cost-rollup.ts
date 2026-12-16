// Pure rollup for project costing level 1 — kept apart from Prisma so the
// "which batch counts" rule is unit-tested.
//   ESTIMATE / BUDGET: per project, only the latest POSTED batch of that kind
//                      that has lines for the project counts (re-upload = new revision).
//   ACTUAL:            every POSTED batch adds up (monthly loads).
//   PURCHASE:          commitments from Supply Chain's Material Progress file OR the Oracle PR/PO export
//                      (same kind) — latest posted batch per project wins like BUDGET, so an Oracle import
//                      replaces Material Progress and vice versa, never summed (revert restores the previous).
//                      Never part of actual cost, V4, variance, by-period or output allocation.
//   pinned (optional): project_id → BUDGET batch id of the project's current FROZEN V1. It counts
//                      instead of the latest BUDGET when it is posted and has lines for the
//                      project; otherwise the latest-BUDGET rule applies (never a zero budget).

/** Kinds the generic cost upload accepts (PURCHASE has its own importer). */
export const COST_KINDS = ['ESTIMATE', 'BUDGET', 'ACTUAL'] as const
export type CostKind = (typeof COST_KINDS)[number]
/** Kinds the rollup totals. */
export const ROLLUP_KINDS = [...COST_KINDS, 'PURCHASE'] as const
export type RollupKind = (typeof ROLLUP_KINDS)[number]

export interface LineGroup { batch_id: number; project_id: number; element_id: number; amount: number }
export interface BatchInfo { id: number; kind: string; posted_at: Date | null }
export type KindTotals = Record<RollupKind, number>

export const emptyTotals = (): KindTotals => ({ ESTIMATE: 0, BUDGET: 0, ACTUAL: 0, PURCHASE: 0 })

/** Batch ids that count for each project: project_id → set of batch ids. */
export function countingBatches(groups: LineGroup[], batches: BatchInfo[], pinned?: Map<number, number>): Map<number, Set<number>> {
  const byId = new Map(batches.map(b => [b.id, b]))
  const latest = new Map<string, BatchInfo>() // `${project}|${kind}` → batch
  const out = new Map<number, Set<number>>()
  const pinnedHit = new Set<string>() // keys whose pinned batch was seen — the latest rule no longer applies
  for (const g of groups) {
    const b = byId.get(g.batch_id)
    if (!b) continue
    if (b.kind === 'ACTUAL') {
      if (!out.has(g.project_id)) out.set(g.project_id, new Set())
      out.get(g.project_id)!.add(b.id)
      continue
    }
    const key = `${g.project_id}|${b.kind}`
    const cur = latest.get(key)
    if (b.kind === 'BUDGET' && pinned?.get(g.project_id) === b.id) { latest.set(key, b); pinnedHit.add(key); continue }
    if (pinnedHit.has(key)) continue
    const t = (x: BatchInfo) => x.posted_at?.getTime() ?? 0
    if (!cur || t(b) > t(cur) || (t(b) === t(cur) && b.id > cur.id)) latest.set(key, b)
  }
  for (const [key, b] of latest) {
    const projectId = Number(key.split('|')[0])
    if (!out.has(projectId)) out.set(projectId, new Set())
    out.get(projectId)!.add(b.id)
  }
  return out
}

/** project_id → element_id → totals per kind. */
export function rollup(groups: LineGroup[], batches: BatchInfo[], pinned?: Map<number, number>): Map<number, Map<number, KindTotals>> {
  const kindOf = new Map(batches.filter(b => (ROLLUP_KINDS as readonly string[]).includes(b.kind)).map(b => [b.id, b.kind as RollupKind]))
  const counting = countingBatches(groups, batches, pinned)
  const out = new Map<number, Map<number, KindTotals>>()
  for (const g of groups) {
    const kind = kindOf.get(g.batch_id)
    if (!kind || !counting.get(g.project_id)?.has(g.batch_id)) continue
    if (!out.has(g.project_id)) out.set(g.project_id, new Map())
    const perEl = out.get(g.project_id)!
    if (!perEl.has(g.element_id)) perEl.set(g.element_id, emptyTotals())
    perEl.get(g.element_id)![kind] += g.amount
  }
  return out
}

export const round2 = (n: number) => Math.round(n * 100) / 100
