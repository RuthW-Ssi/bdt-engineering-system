import { Injectable } from '@nestjs/common'
import { MoStatus, Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { BomLineageService, changedAfterCutoff, lineRowResolver, type CurrentRow, type Scope, type Successor } from '../mark-rename/bom-lineage.service'
import { loadAsmSnapshot, partLineText, type AssemblyDiff } from '../mark-rename/assembly-diff'
import { bomVersionLabel } from './bom-version-label'
import { ASM_FIELDS, asmValues, valueText } from './preshop/asm-fields'
import { ManufacturingOrderService, ZONE_MO_LOCK } from './manufacturing-orders.service'

// MO follows the BOM (2026-11-26, wiki features/mo-bom-sync-plan.md). Runs
// right after a BOM save: lines on rows the save superseded move to the row
// that replaced them (or are soft-removed), marks new in this BOM version are
// added, the MO type follows the zone. WO marks stay on their snapshot — the
// factory decides on those (Task 5). Never writes bom_assembly / bom_part.

type Tx = Prisma.TransactionClient
type LineRow = { id: number; bom_assembly_id: number; qty: Prisma.Decimal | number; line_seq: number; removed_at: Date | null; bom_assembly: { assembly_mark: string; qty: Prisma.Decimal | number | null; slot?: string | null } }

const num = (v: unknown) => (v == null ? 0 : Number(v))
const REOPEN_TAG = 'เพิ่ม mark:' // the system reopen row: `BOM <label> เพิ่ม mark: …` (ruling 25)

/** History lines for one repointed mark, under its new name (formats src/lib/moHistory.ts parses). */
function diffLines(mark: string, d: AssemblyDiff): string[] {
  const out = d.fields.map(f => `${mark} ${f.field} ${f.from} → ${f.to}`)
  for (const p of d.parts) {
    if (p.action === 'add' && p.part) out.push(`${mark} เพิ่ม ${partLineText(p.part)}`)
    else if (p.action === 'remove') out.push(`${mark} ลบ ${p.part_mark}`)
    else for (const c of p.changes) out.push(`${mark} ${p.part_mark} ${c.field} ${c.from} → ${c.to}`)
  }
  return out
}

@Injectable()
export class MoBomSyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lineage: BomLineageService,
    private readonly mo: ManufacturingOrderService,
  ) {}

  /** Apply the zone's BOM change to its ASSEMBLY MO (DONE included). `db`: run
   *  inside the caller's transaction (the BOM save); else its own. Idempotent. */
  async syncZone(scope: Scope, actor: string, db?: Tx): Promise<{ moId: number | null; changed: boolean }> {
    return db ? this.run(db, scope, actor) : this.prisma.$transaction(tx => this.run(tx, scope, actor), { timeout: 60_000 })
  }

  private async run(tx: Tx, scope: Scope, actor: string): Promise<{ moId: number | null; changed: boolean }> {
    // 1. the zone lock MO create takes (ruling 18: a create and a BOM save can't
    //    interleave), then the scope's MO, locked like WO create (createOrAddMarks)
    await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(${ZONE_MO_LOCK}::int, ${scope.zoneId}::int)) l`
    const found = await tx.manufacturing_order.findFirst({
      where: { kind: 'ASSEMBLY', status: { not: 'CANCELLED' }, project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId },
      select: { id: true },
      orderBy: { id: 'desc' },
    })
    if (!found) return { moId: null, changed: false }
    await tx.$queryRaw`SELECT id FROM manufacturing_order WHERE id = ${found.id} FOR UPDATE`
    const mo = await tx.manufacturing_order.findUnique({ where: { id: found.id }, select: { id: true, status: true, shop_type: true, revision: true, follows_bom: true, bom_cutoff_at: true } })
    if (!mo || mo.status === 'CANCELLED') return { moId: null, changed: false }
    const moId = mo.id

    const lines: LineRow[] = await tx.mo_assembly_line.findMany({
      where: { mo_id: moId },
      select: { id: true, bom_assembly_id: true, qty: true, line_seq: true, removed_at: true, bom_assembly: { select: { assembly_mark: true, qty: true, slot: true } } },
      orderBy: { line_seq: 'asc' },
    })
    let labelCache: { kind: 'Pre-shop' | 'Full shop'; label: string } | null = null
    const label = async () => (labelCache ??= await bomVersionLabel(tx, scope))

    const items: string[] = [] // visible History items
    let wrote = false // any write at all (an identical switch is silent but still a write)
    const touched: number[] = [] // assembly ids whose open WOs may need a top-up
    const live = new Map(lines.filter(l => !l.removed_at).map(l => [l.bom_assembly_id, l])) // assembly id → non-removed line
    const deleted = new Set<number>()
    const succMemo = new Map<number, Promise<Successor>>() // the BOM doesn't change during the sync
    const successorOf = (id: number) => {
      if (!succMemo.has(id)) succMemo.set(id, this.lineage.successorOf(tx, id))
      return succMemo.get(id)!
    }
    // rulings 16 + 24: on a legacy MO a supersession older than its cutoff is
    // left alone; an MO created from the BOM has no cutoff
    const counts = (id: number, s: Successor) => changedAfterCutoff(this.lineage, tx, id, s, mo.follows_bom ? null : mo.bom_cutoff_at)

    /** Move one line onto the row that replaced its row (steps 2 and 3). */
    const repoint = async (line: LineRow, to: CurrentRow, unRemove: boolean) => {
      const other = lines.find(l => l.id !== line.id && !deleted.has(l.id) && l.bom_assembly_id === to.id)
      if (other) {
        // the successor already has a line (added by an earlier sync before the
        // rename was paired) — drop it if no WO uses it; else that line stays
        // and this one is merged into it (soft-removed, final review minor)
        const used = await tx.work_order_mark.count({ where: { bom_assembly_id: to.id, removed_at: null, work_order: { mo_id: moId } } })
        if (used) {
          if (line.removed_at) return
          await tx.mo_assembly_line.update({ where: { id: line.id }, data: { removed_at: new Date(), removed_reason: `รวมกับ ${to.assembly_mark}` } })
          live.delete(line.bom_assembly_id)
          items.push(`ลบ ${line.bom_assembly.assembly_mark} (รวมกับ ${to.assembly_mark})`)
          wrote = true
          return
        }
        await tx.mo_assembly_line.delete({ where: { id: other.id } })
        deleted.add(other.id)
        live.delete(to.id)
      }
      // ruling 2: full allocation follows the BOM; a partial line keeps its qty, capped
      const lineQty = num(line.qty)
      const qty = lineQty === num(line.bom_assembly.qty) ? to.qty : Math.min(lineQty, to.qty)
      const diff = await this.lineage.diffRows(tx, line.bom_assembly_id, to.id)
      if (diff.identical) {
        // same data, new row id → line + WO marks + WO parts move silently —
        // DONE WOs too (same piece; no recompute / EDIT on them), CANCELLED stay (live test bug 1)
        await this.mo.switchToBomVersion(tx, moId, line, { qty: num(line.bom_assembly.qty), parts: [] }, { assembly_id: to.id, parts: [] }, qty, to.dispatch_id, actor,
          undefined, undefined, undefined, undefined, { bomSync: true })
        if (unRemove) {
          await tx.mo_assembly_line.update({ where: { id: line.id }, data: { removed_at: null, removed_reason: null } })
          items.push(...(await this.newMarkLines(tx, to.id, qty)))
        }
      } else {
        // changed → only the line moves; WO marks stay for the factory to decide (Task 5)
        await tx.mo_assembly_line.update({ where: { id: line.id }, data: { bom_assembly_id: to.id, qty: new Prisma.Decimal(qty), removed_at: null, removed_reason: null } })
        items.push(...diffLines(to.assembly_mark, diff))
        touched.push(to.id)
      }
      live.delete(line.bom_assembly_id)
      live.set(to.id, { ...line, bom_assembly: { ...line.bom_assembly, assembly_mark: to.assembly_mark } })
      wrote = true
    }

    // 2. live lines whose row was superseded
    for (const line of lines) {
      if (line.removed_at || deleted.has(line.id)) continue
      const s = await successorOf(line.bom_assembly_id)
      if (!(await counts(line.bom_assembly_id, s))) continue
      if (s.kind === 'replaced') await repoint(line, s.row, false)
      else if (s.kind === 'gone') {
        const { label: l } = await label()
        await tx.mo_assembly_line.update({ where: { id: line.id }, data: { removed_at: new Date(), removed_reason: `ลบใน BOM ${l}` } })
        live.delete(line.bom_assembly_id)
        items.push(`ลบ ${line.bom_assembly.assembly_mark}`)
        wrote = true
      }
    }
    // 3. removed lines whose row now has a successor (rename paired after the upload)
    for (const line of lines) {
      if (!line.removed_at || deleted.has(line.id)) continue
      const s = await successorOf(line.bom_assembly_id)
      if (s.kind === 'replaced' && (await counts(line.bom_assembly_id, s))) await repoint(line, s.row, true)
    }

    // 4. rows to add. An MO created from the BOM follows it (ruling 17): every
    //    current row no live line covers (its own row, or the row that replaced
    //    it) — a missed sync heals on the next save. A legacy MO only takes marks
    //    new in this BOM version (ruling 1: isNewInVersion true only; null → none).
    const bom = await this.lineage.currentZoneBom(tx, scope)
    const onAnyLine = () => new Set(lines.filter(l => !deleted.has(l.id)).map(l => l.bom_assembly_id).concat([...live.keys()]))
    const covered = new Set<number>()
    if (mo.follows_bom) {
      for (const id of live.keys()) {
        covered.add(id)
        const s = await successorOf(id)
        if (s.kind === 'replaced') covered.add(s.row.id)
      }
    }
    let seq = Math.max(-1, ...lines.map(l => l.line_seq))
    for (const r of bom.rows) {
      if (mo.follows_bom ? covered.has(r.id) : onAnyLine().has(r.id)) continue
      if (!mo.follows_bom && (await this.lineage.isNewInVersion(tx, r)) !== true) continue
      await tx.mo_assembly_line.create({ data: { mo_id: moId, bom_assembly_id: r.id, qty: new Prisma.Decimal(r.qty), line_seq: ++seq } })
      live.set(r.id, { id: -1, bom_assembly_id: r.id, qty: r.qty, line_seq: seq, removed_at: null, bom_assembly: { assembly_mark: r.assembly_mark, qty: r.qty } })
      items.push(...(await this.newMarkLines(tx, r.id, r.qty)))
      touched.push(r.id)
      wrote = true
    }
    const lineChanged = items.length > 0

    // 5. MO type: Pre-shop → Full shop once the whole zone is Full shop, never
    //    back (ruling 7); has_preshop_op is never cleared. No " → " in the item:
    //    moHistory would read "MO" as a mark.
    let typeFlipped = false
    if (!bom.empty && bom.allFullShop && mo.shop_type === 'PRE_SHOP') {
      await tx.manufacturing_order.update({ where: { id: moId }, data: { shop_type: 'FULL_SHOP' } })
      items.push('ประเภท MO: Full shop (เดิม Pre-shop)')
      typeFlipped = wrote = true
    }

    // 6. printed data changed (lines, or the MO type — ruling 9) → Rev bump; open WOs on touched rows follow
    if (lineChanged || typeFlipped) await this.mo.bumpRevision(tx, mo, items)
    if (lineChanged) await this.mo.syncWos(tx, moId, touched, actor)

    // 7. ruling 25 (replaces 20), state-based so a stuck MO heals on the next
    //    save: a DONE MO with a live line no WO works on (its row or a row it
    //    replaced) goes back to IN_PROGRESS (decision 17); a reopen the system
    //    made that a rename pairing now explains (no line without work, no WO
    //    created since) goes back to DONE. Actual dates are never touched.
    let status: MoStatus = mo.status
    if (status === 'DONE' || status === 'IN_PROGRESS') {
      const bare = await this.linesWithoutWork(tx, moId, live, successorOf)
      if (status === 'DONE' && bare.length) {
        const { label: l } = await label()
        await tx.manufacturing_order.update({ where: { id: moId }, data: { status: 'IN_PROGRESS' } })
        await tx.mo_status_history.create({ data: { mo_id: moId, from_status: 'DONE', to_status: 'IN_PROGRESS', changed_by: actor, reason: `BOM ${l} ${REOPEN_TAG} ${bare.join(', ')}` } })
        status = 'IN_PROGRESS'
        wrote = true
      } else if (status === 'IN_PROGRESS' && !bare.length && (await this.revertableReopen(tx, moId))) {
        const { label: l } = await label()
        await tx.manufacturing_order.update({ where: { id: moId }, data: { status: 'DONE' } })
        await tx.mo_status_history.create({ data: { mo_id: moId, from_status: 'IN_PROGRESS', to_status: 'DONE', changed_by: actor, reason: `BOM ${l}: จับคู่ชื่อ mark แล้ว ไม่มี mark เพิ่ม — กลับเป็น DONE` } })
        status = 'DONE'
        wrote = true
      }
    }

    // 8. one History row for everything visible
    if (items.length) {
      const { kind, label: l } = await label()
      await tx.mo_status_history.create({ data: { mo_id: moId, from_status: status, to_status: status, changed_by: actor, reason: `อัปเดตตาม BOM ${kind} ${l}: ${items.join(' · ')}` } })
    }
    return { moId, changed: wrote }
  }

  /** Marks of live lines with no work at all: no live mark on a non-CANCELLED
   *  WO on the line's row or a row it replaced (ruling 25). */
  private async linesWithoutWork(tx: Tx, moId: number, live: Map<number, LineRow>, successorOf: (id: number) => Promise<Successor>): Promise<string[]> {
    if (!live.size) return []
    const marks = await tx.work_order_mark.findMany({ where: { removed_at: null, work_order: { mo_id: moId, status: { not: 'CANCELLED' } } }, select: { bom_assembly_id: true } })
    const rowOf = await lineRowResolver({ successorOf: (_db, id) => successorOf(id) }, tx, marks.map(m => m.bom_assembly_id), live.keys())
    const worked = new Set(marks.map(m => rowOf(m.bom_assembly_id)))
    return [...live.entries()].filter(([row]) => !worked.has(row)).map(([, l]) => l.bom_assembly.assembly_mark)
  }

  /** Ruling 25.2: the MO's last status change is the system reopen (step 7)
   *  and no WO of the MO was created after it. */
  private async revertableReopen(tx: Tx, moId: number): Promise<boolean> {
    const reopen = await tx.mo_status_history.findFirst({ where: { mo_id: moId, from_status: 'DONE', to_status: 'IN_PROGRESS' }, orderBy: { id: 'desc' }, select: { id: true, reason: true, changed_at: true } })
    if (!reopen || !reopen.reason.startsWith('BOM ') || !reopen.reason.includes(REOPEN_TAG)) return false
    const later = await tx.mo_status_history.findMany({ where: { mo_id: moId, id: { gt: reopen.id } }, select: { from_status: true, to_status: true } })
    if (later.some(h => h.from_status !== h.to_status)) return false
    return (await tx.work_order.count({ where: { mo_id: moId, created_at: { gt: reopen.changed_at } } })) === 0
  }

  /** Engineering undid the assembly rename `from` → `to` (live test bug 2,
   *  2026-11-27). The sync already left the line on `to` and `from` with no
   *  line; this records the undo on the MO (a "BOM update" History row, shown
   *  in the info list) when its MO has a live line on `to`. Returns whether a row was written. */
  async renameUndone(scope: Scope, pair: { from: string; to: string }, actor: string): Promise<boolean> {
    const mo = await this.prisma.manufacturing_order.findFirst({
      where: { kind: 'ASSEMBLY', status: { not: 'CANCELLED' }, project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId },
      select: { id: true, status: true },
      orderBy: { id: 'desc' },
    })
    if (!mo) return false
    const line = await this.prisma.mo_assembly_line.findFirst({ where: { mo_id: mo.id, removed_at: null, bom_assembly: { assembly_mark: pair.to } }, select: { id: true } })
    if (!line) return false
    const { kind, label } = await bomVersionLabel(this.prisma, scope)
    await this.prisma.mo_status_history.create({ data: { mo_id: mo.id, from_status: mo.status, to_status: mo.status, changed_by: actor,
      reason: `อัปเดตตาม BOM ${kind} ${label}: ยกเลิกจับคู่ชื่อ mark ${pair.from} กับ ${pair.to} · ลบ ${pair.from}` } })
    return true
  }

  /** `เพิ่ม <mark> (ชุด n, <values>)` + one part line each — the NEW_MARK format. */
  private async newMarkLines(tx: Tx, assemblyId: number, qty: number): Promise<string[]> {
    const a = await loadAsmSnapshot(tx, assemblyId)
    const v = asmValues(a)
    const values = ASM_FIELDS.filter(f => v[f.key] != null).map(f => `${f.label} ${valueText(v[f.key])}`)
    return [`เพิ่ม ${a.mark} (${[`ชุด ${qty}`, ...values].join(', ')})`, ...a.parts.map(p => `${a.mark} part ${partLineText(p)}`)]
  }
}
