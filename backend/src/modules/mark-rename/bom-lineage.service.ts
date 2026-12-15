import { Injectable } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { diffAssemblies, loadAsmSnapshot, type AssemblyDiff } from './assembly-diff'
import { partRenameChain, renameChain, type RenameRow } from './mark-alias'

// MO follows the BOM (2026-11-26, wiki features/mo-bom-sync-plan.md): which
// rows are the zone's BOM now, and which row replaced a superseded one.
// Leaf: Prisma only. Every method takes the client so it runs inside the
// caller's transaction (the sync runs right after a BOM save).

export type Scope = { projectId: number; zoneId: number; subZoneId: number | null }
export type Slot = 'MAIN' | 'ACC' | null
export type CurrentRow = { id: number; assembly_mark: string; slot: Slot; dispatch_id: number; source: 'PRE_SHOP' | 'BOM_UPLOAD'; qty: number }
export type Successor =
  | { kind: 'mo_owned' } // row is PRE_SHOP revision 0 (MO page)
  | { kind: 'current' } // row still ACTIVE
  | { kind: 'replaced'; row: CurrentRow; renamedFrom?: string; renameIds: number[] }
  | { kind: 'gone' } // INACTIVE, no same-mark/renamed current row

type Db = Pick<Prisma.TransactionClient, 'bom_assembly' | 'bom_dispatch' | 'bom_mark_rename'>
type DispatchKind = { source: string; revision: number }
type ZoneBom = { rows: CurrentRow[]; allFullShop: boolean; empty: boolean }
/** Per-call memo (ruling 22): one read of a zone's BOM / renames, and one
 *  successor / diff per row, shared by many lookups — only for read-only
 *  callers within one request (MO list badge, BOM update, Complete gate).
 *  `succ` / `diff` are optional so a plain { bom, renames } still works. */
export type LineageCache = {
  bom: Map<string, Promise<ZoneBom>>; renames: Map<string, Promise<RenameRow[]>>
  succ?: Map<number, Promise<Successor>>; diff?: Map<string, Promise<AssemblyDiff>>
}
export const newLineageCache = (): LineageCache => ({ bom: new Map(), renames: new Map(), succ: new Map(), diff: new Map() })
const key = (s: Scope, k = '') => `${s.projectId}:${s.zoneId}:${s.subZoneId ?? '-'}:${k}`

/** A BOM version: a Full shop, or a BOM-page pre-shop (rev ≥ 1). MO pre-shop (rev 0) never is. */
export const isBomVersion = (d: DispatchKind) => d.source === 'BOM_UPLOAD' || (d.source === 'PRE_SHOP' && d.revision >= 1)
const slotOf = (s: string | null): Slot => (s === 'MAIN' || s === 'ACC' ? s : null)

/** Rulings 16 + 24: does a supersession count for a legacy MO with this
 *  cutoff? Only when the row's OWN first supersession — the next BOM version
 *  of its slot after its dispatch (supersededAt) — was uploaded after the
 *  cutoff; a later successor's upload time doesn't matter. Callers pass no
 *  cutoff for an MO created from the BOM. No cutoff, or no time → it counts. */
export async function changedAfterCutoff(
  lineage: Pick<BomLineageService, 'supersededAt'>, db: Db, assemblyId: number, s: Successor, cutoff: Date | null | undefined,
): Promise<boolean> {
  if (s.kind !== 'replaced' && s.kind !== 'gone') return false
  if (!cutoff) return true
  const at = await lineage.supersededAt(db, assemblyId)
  return !at || at.getTime() > cutoff.getTime()
}

/** Which MO line row each WO-mark row counts for (2026-11-27, live test bug
 *  1). A mark left on a row the BOM replaced — a changed mark on a DONE WO
 *  (information only, decision 15) or one still waiting for a decision —
 *  belongs to the line now on that row's successor, so QC, progress and the
 *  WO budget count it there. A row that is a line row, or whose successor is
 *  no line row (gone, a legacy line still on its old row), maps to itself.
 *  One successor lookup per distinct non-line row. */
export async function lineRowResolver(
  lineage: Pick<BomLineageService, 'successorOf'>, db: Db,
  markRowIds: Iterable<number>, lineRowIds: Iterable<number>, cache?: LineageCache,
): Promise<(markRowId: number) => number> {
  const lineRows = new Set(lineRowIds)
  const moved = new Map<number, number>()
  for (const id of new Set(markRowIds)) {
    if (lineRows.has(id)) continue
    const s = await lineage.successorOf(db, id, cache)
    if (s.kind === 'replaced' && lineRows.has(s.row.id)) moved.set(id, s.row.id)
  }
  return id => moved.get(id) ?? id
}

@Injectable()
export class BomLineageService {
  /** ACTIVE rows of the scope's BOM versions (status ≠ error). allFullShop: no
   *  pre-shop row left; a Separate zone also needs a Full shop row in BOTH MAIN
   *  and ACC (decision 11, controller ruling 4). */
  async currentZoneBom(db: Db, scope: Scope, cache?: LineageCache): Promise<ZoneBom> {
    if (cache) {
      const k = key(scope)
      if (!cache.bom.has(k)) cache.bom.set(k, this.currentZoneBom(db, scope))
      return cache.bom.get(k)!
    }
    const found = await db.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId, status: { not: 'error' } } },
      select: { id: true, assembly_mark: true, slot: true, dispatch_id: true, qty: true, dispatch: { select: { source: true, revision: true, upload_mode: true } } },
      orderBy: { id: 'asc' },
    })
    const bom = found.filter(r => isBomVersion(r.dispatch))
    const rows: CurrentRow[] = bom.map(r => ({
      id: r.id, assembly_mark: r.assembly_mark, slot: slotOf(r.slot), dispatch_id: r.dispatch_id,
      source: r.dispatch.source as CurrentRow['source'], qty: r.qty == null ? 0 : Number(r.qty),
    }))
    const separate = bom.some(r => r.slot != null || r.dispatch.upload_mode === 'separate')
    const fullIn = (slot: Slot) => rows.some(r => r.slot === slot && r.source === 'BOM_UPLOAD')
    const allFullShop = rows.length > 0 && rows.every(r => r.source !== 'PRE_SHOP') && (!separate || (fullIn('MAIN') && fullIn('ACC')))
    return { rows, allFullShop, empty: rows.length === 0 }
  }

  /** The current row that took over a row, same slot only. Order (controller
   *  ruling 6): 1) the confirmed rename chain — furthest current hop wins (like
   *  partRenameChain in WO accept) → replaced + renamedFrom; 2) else the same
   *  mark, current → replaced (no renamedFrom), also when a chain exists but
   *  none of its hops is current; 3) else gone. */
  async successorOf(db: Db, assemblyId: number, cache?: LineageCache): Promise<Successor> {
    if (cache?.succ) {
      if (!cache.succ.has(assemblyId)) cache.succ.set(assemblyId, this.successorUncached(db, assemblyId, cache))
      return cache.succ.get(assemblyId)!
    }
    return this.successorUncached(db, assemblyId, cache)
  }

  private async successorUncached(db: Db, assemblyId: number, cache?: LineageCache): Promise<Successor> {
    const row = await db.bom_assembly.findUnique({
      where: { id: assemblyId },
      select: { id: true, assembly_mark: true, slot: true, status: true, dispatch_id: true,
        dispatch: { select: { source: true, revision: true, project_id: true, zone_id: true, sub_zone_id: true } } },
    })
    if (!row) return { kind: 'gone' }
    if (row.dispatch.source === 'PRE_SHOP' && row.dispatch.revision === 0) return { kind: 'mo_owned' }
    if (row.status === 'ACTIVE') return { kind: 'current' }

    const d = row.dispatch
    const scope = { projectId: d.project_id, zoneId: d.zone_id, subZoneId: d.sub_zone_id }
    const slot = slotOf(row.slot)
    const current = (await this.currentZoneBom(db, scope, cache)).rows.filter(r => r.slot === slot)
    const byMark = new Map(current.map(r => [r.assembly_mark, r]))

    const renames = await this.renames(db, scope, 'ASSEMBLY', cache)
    const chain = renameChain(renames, 'ASSEMBLY', row.assembly_mark, row.dispatch_id)
    for (let i = chain.length - 1; i > 0; i--) {
      const hit = byMark.get(chain[i].mark)
      if (hit) return { kind: 'replaced', row: hit, renamedFrom: row.assembly_mark, renameIds: chain[i].renameIds }
    }
    const same = byMark.get(row.assembly_mark)
    return same ? { kind: 'replaced', row: same, renameIds: [] } : { kind: 'gone' }
  }

  /** When a dropped row left the BOM (ruling 16): the upload time of the first
   *  BOM version after the row's own that holds rows of its slot; null = none. */
  async supersededAt(db: Db, assemblyId: number): Promise<Date | null> {
    const row = await db.bom_assembly.findUnique({
      where: { id: assemblyId },
      select: { slot: true, dispatch_id: true, dispatch: { select: { project_id: true, zone_id: true, sub_zone_id: true } } },
    })
    if (!row) return null
    const later = await db.bom_dispatch.findMany({
      where: { project_id: row.dispatch.project_id, zone_id: row.dispatch.zone_id, sub_zone_id: row.dispatch.sub_zone_id, status: { not: 'error' },
        id: { gt: row.dispatch_id }, assemblies: { some: { slot: row.slot } } },
      select: { id: true, source: true, revision: true, uploaded_at: true },
      orderBy: { id: 'asc' },
    })
    return later.find(isBomVersion)?.uploaded_at ?? null
  }

  /** Ruling 1: is a current row's mark new in its version? null = no earlier
   *  BOM version holds rows of its slot; else true when the mark (or the name
   *  it was renamed from in this version) is absent from the version just before. */
  async isNewInVersion(db: Db, row: CurrentRow): Promise<boolean | null> {
    const own = await db.bom_dispatch.findUnique({ where: { id: row.dispatch_id }, select: { project_id: true, zone_id: true, sub_zone_id: true } })
    if (!own) return null
    const earlier = await db.bom_dispatch.findMany({
      where: { project_id: own.project_id, zone_id: own.zone_id, sub_zone_id: own.sub_zone_id, status: { not: 'error' }, id: { lt: row.dispatch_id },
        assemblies: { some: { slot: row.slot } } },
      select: { id: true, source: true, revision: true },
      orderBy: { id: 'desc' },
    })
    const prev = earlier.find(isBomVersion)
    if (!prev) return null
    const into = await db.bom_mark_rename.findMany({
      where: { dispatch_id: row.dispatch_id, kind: 'ASSEMBLY', to_mark: row.assembly_mark },
      select: { from_mark: true },
    })
    const names = [row.assembly_mark, ...into.map(r => r.from_mark)]
    const hits = await db.bom_assembly.findMany({
      where: { dispatch_id: prev.id, slot: row.slot, assembly_mark: { in: names } },
      select: { id: true },
    })
    return hits.length === 0
  }

  /** Old row vs new row, with confirmed part renames between their versions
   *  (furthest hop present in the new row, as in WO accept). */
  async diffRows(db: Db, oldAssemblyId: number, newAssemblyId: number, cache?: LineageCache): Promise<AssemblyDiff> {
    if (cache?.diff) {
      const k = `${oldAssemblyId}:${newAssemblyId}`
      if (!cache.diff.has(k)) cache.diff.set(k, this.diffUncached(db, oldAssemblyId, newAssemblyId, cache))
      return cache.diff.get(k)!
    }
    return this.diffUncached(db, oldAssemblyId, newAssemblyId, cache)
  }

  private async diffUncached(db: Db, oldAssemblyId: number, newAssemblyId: number, cache?: LineageCache): Promise<AssemblyDiff> {
    const oldRow = await loadAsmSnapshot(db, oldAssemblyId)
    const newRow = await loadAsmSnapshot(db, newAssemblyId)
    const own = await db.bom_dispatch.findUnique({ where: { id: oldRow.dispatch_id }, select: { project_id: true, zone_id: true, sub_zone_id: true } })
    const renames = own
      ? (await this.renames(db, { projectId: own.project_id, zoneId: own.zone_id, subZoneId: own.sub_zone_id }, 'PART', cache)).filter(r => r.dispatch_id <= newRow.dispatch_id)
      : []
    const newMarks = new Set(newRow.parts.map(p => p.part_mark))
    const map = new Map<string, string>()
    for (const p of oldRow.parts) {
      const chain = partRenameChain(renames, p.part_mark, oldRow.dispatch_id)
      for (let i = chain.length - 1; i > 0; i--) if (newMarks.has(chain[i].mark)) { map.set(p.part_mark, chain[i].mark); break }
    }
    return diffAssemblies(oldRow, newRow, map)
  }

  /** Confirmed pairs of the scope recorded on BOM versions (MO pre-shop pairings left out). */
  private async renames(db: Db, scope: Scope, kind: 'ASSEMBLY' | 'PART', cache?: LineageCache): Promise<RenameRow[]> {
    if (cache) {
      const k = key(scope, kind)
      if (!cache.renames.has(k)) cache.renames.set(k, this.renames(db, scope, kind))
      return cache.renames.get(k)!
    }
    const rows = await db.bom_mark_rename.findMany({
      where: { project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId, kind },
      select: { id: true, kind: true, from_mark: true, to_mark: true, dispatch_id: true, dispatch: { select: { source: true, revision: true } } },
      orderBy: [{ dispatch_id: 'asc' }, { id: 'asc' }],
    })
    return rows.filter(r => isBomVersion(r.dispatch)).map(({ dispatch: _d, ...r }) => r)
  }
}
