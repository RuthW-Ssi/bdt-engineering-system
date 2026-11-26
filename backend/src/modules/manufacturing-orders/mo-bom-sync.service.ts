import { Injectable } from '@nestjs/common'
import { MoStatus, Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { BomLineageService, isBomVersion, type CurrentRow, type Scope } from '../mark-rename/bom-lineage.service'
import { loadAsmSnapshot, partLineText, type AssemblyDiff } from '../mark-rename/assembly-diff'
import { uploadNumbersOf } from '../bom-upload/upload-number'
import { ASM_FIELDS, asmValues, valueText } from './preshop/asm-fields'
import { ManufacturingOrderService } from './manufacturing-orders.service'

// MO follows the BOM (2026-11-26, wiki features/mo-bom-sync-plan.md). Runs
// right after a BOM save: lines on rows the save superseded move to the row
// that replaced them (or are soft-removed), marks new in this BOM version are
// added, the MO type follows the zone. WO marks stay on their snapshot — the
// factory decides on those (Task 5). Never writes bom_assembly / bom_part.

type Tx = Prisma.TransactionClient
type LineRow = { id: number; bom_assembly_id: number; qty: Prisma.Decimal | number; line_seq: number; removed_at: Date | null; bom_assembly: { assembly_mark: string; qty: Prisma.Decimal | number | null } }

const num = (v: unknown) => (v == null ? 0 : Number(v))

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
    return db ? this.run(db, scope, actor) : this.prisma.$transaction(tx => this.run(tx, scope, actor))
  }

  private async run(tx: Tx, scope: Scope, actor: string): Promise<{ moId: number | null; changed: boolean }> {
    // 1. the scope's MO, locked like WO create (wo-auto-create createOrAddMarks)
    const found = await tx.manufacturing_order.findFirst({
      where: { kind: 'ASSEMBLY', status: { not: 'CANCELLED' }, project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId },
      select: { id: true },
    })
    if (!found) return { moId: null, changed: false }
    await tx.$queryRaw`SELECT id FROM manufacturing_order WHERE id = ${found.id} FOR UPDATE`
    const mo = await tx.manufacturing_order.findUnique({ where: { id: found.id }, select: { id: true, status: true, shop_type: true, revision: true } })
    if (!mo || mo.status === 'CANCELLED') return { moId: null, changed: false }
    const moId = mo.id

    const lines: LineRow[] = await tx.mo_assembly_line.findMany({
      where: { mo_id: moId },
      select: { id: true, bom_assembly_id: true, qty: true, line_seq: true, removed_at: true, bom_assembly: { select: { assembly_mark: true, qty: true } } },
      orderBy: { line_seq: 'asc' },
    })
    let labelCache: { kind: 'Pre-shop' | 'Full shop'; label: string } | null = null
    const label = async () => (labelCache ??= await this.versionLabel(tx, scope))

    const items: string[] = [] // visible History items
    let wrote = false // any write at all (an identical switch is silent but still a write)
    const touched: number[] = [] // assembly ids whose open WOs may need a top-up
    const usedRenames: number[] = []
    const live = new Map(lines.filter(l => !l.removed_at).map(l => [l.bom_assembly_id, l])) // assembly id → non-removed line
    const deleted = new Set<number>()

    /** Move one line onto the row that replaced its row (steps 2 and 3). */
    const repoint = async (line: LineRow, to: CurrentRow, renameIds: number[], unRemove: boolean) => {
      const other = lines.find(l => l.id !== line.id && !deleted.has(l.id) && l.bom_assembly_id === to.id)
      if (other) {
        // the successor already has a line (added by an earlier sync before the
        // rename was paired) — drop it if no WO uses it; else leave this line be
        const used = await tx.work_order_mark.count({ where: { bom_assembly_id: to.id, removed_at: null, work_order: { mo_id: moId } } })
        if (used) return
        await tx.mo_assembly_line.delete({ where: { id: other.id } })
        deleted.add(other.id)
        live.delete(to.id)
      }
      // ruling 2: full allocation follows the BOM; a partial line keeps its qty, capped
      const lineQty = num(line.qty)
      const qty = lineQty === num(line.bom_assembly.qty) ? to.qty : Math.min(lineQty, to.qty)
      const diff = await this.lineage.diffRows(tx, line.bom_assembly_id, to.id)
      if (diff.identical) {
        // same data, new row id → line + WO marks + WO parts move silently
        await this.mo.switchToBomVersion(tx, moId, line, { qty: num(line.bom_assembly.qty), parts: [] }, { assembly_id: to.id, parts: [] }, qty, to.dispatch_id, actor)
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
      live.set(to.id, line)
      usedRenames.push(...renameIds)
      wrote = true
    }

    // 2. live lines whose row was superseded
    for (const line of lines) {
      if (line.removed_at || deleted.has(line.id)) continue
      const s = await this.lineage.successorOf(tx, line.bom_assembly_id)
      if (s.kind === 'replaced') await repoint(line, s.row, s.renameIds, false)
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
      const s = await this.lineage.successorOf(tx, line.bom_assembly_id)
      if (s.kind === 'replaced') await repoint(line, s.row, s.renameIds, true)
    }

    // 4. marks new in this BOM version (ruling 1: isNewInVersion true only; null = no earlier version → none)
    const bom = await this.lineage.currentZoneBom(tx, scope)
    const onAnyLine = () => new Set(lines.filter(l => !deleted.has(l.id)).map(l => l.bom_assembly_id).concat([...live.keys()]))
    const added: string[] = []
    let seq = Math.max(-1, ...lines.map(l => l.line_seq))
    for (const r of bom.rows) {
      if (onAnyLine().has(r.id)) continue
      if ((await this.lineage.isNewInVersion(tx, r)) !== true) continue
      await tx.mo_assembly_line.create({ data: { mo_id: moId, bom_assembly_id: r.id, qty: new Prisma.Decimal(r.qty), line_seq: ++seq } })
      live.set(r.id, { id: -1, bom_assembly_id: r.id, qty: r.qty, line_seq: seq, removed_at: null, bom_assembly: { assembly_mark: r.assembly_mark, qty: r.qty } })
      items.push(...(await this.newMarkLines(tx, r.id, r.qty)))
      added.push(r.assembly_mark)
      touched.push(r.id)
      wrote = true
    }
    const lineChanged = items.length > 0

    // 5. MO type follows the zone; has_preshop_op is never cleared
    if (!bom.empty) {
      const type = bom.allFullShop ? 'FULL_SHOP' : 'PRE_SHOP'
      if (type !== mo.shop_type) {
        await tx.manufacturing_order.update({ where: { id: moId }, data: { shop_type: type } })
        items.push(`MO type ${mo.shop_type === 'PRE_SHOP' ? 'Pre-shop' : 'Full shop'} → ${type === 'PRE_SHOP' ? 'Pre-shop' : 'Full shop'}`)
        wrote = true
      }
    }

    // 6. printed data changed → Rev bump; open WOs on touched rows follow
    if (lineChanged) {
      await this.mo.bumpRevision(tx, mo, items)
      await this.mo.syncWos(tx, moId, touched, actor)
    }
    if (usedRenames.length) await tx.bom_mark_rename.updateMany({ where: { id: { in: [...new Set(usedRenames)] }, used_at: null }, data: { used_at: new Date() } })

    // 7. DONE MO got new marks → back to IN_PROGRESS (decision 17, automatic by design)
    let status: MoStatus = mo.status
    if (status === 'DONE' && added.length) {
      const { label: l } = await label()
      await tx.manufacturing_order.update({ where: { id: moId }, data: { status: 'IN_PROGRESS' } })
      await tx.mo_status_history.create({ data: { mo_id: moId, from_status: 'DONE', to_status: 'IN_PROGRESS', changed_by: actor, reason: `BOM ${l} เพิ่ม mark: ${added.join(', ')}` } })
      status = 'IN_PROGRESS'
    }

    // 8. one History row for everything visible
    if (items.length) {
      const { kind, label: l } = await label()
      await tx.mo_status_history.create({ data: { mo_id: moId, from_status: status, to_status: status, changed_by: actor, reason: `อัปเดตตาม BOM ${kind} ${l}: ${items.join(' · ')}` } })
    }
    return { moId, changed: wrote }
  }

  /** `เพิ่ม <mark> (ชุด n, <values>)` + one part line each — the NEW_MARK format. */
  private async newMarkLines(tx: Tx, assemblyId: number, qty: number): Promise<string[]> {
    const a = await loadAsmSnapshot(tx, assemblyId)
    const v = asmValues(a)
    const values = ASM_FIELDS.filter(f => v[f.key] != null).map(f => `${f.label} ${valueText(v[f.key])}`)
    return [`เพิ่ม ${a.mark} (${[`ชุด ${qty}`, ...values].join(', ')})`, ...a.parts.map(p => `${a.mark} part ${partLineText(p)}`)]
  }

  /** The zone's newest BOM version: Full shop → "upload <n>" (same upload number
   *  as BomDiffService.computeVersionLabels, via the pure helper — the MO module
   *  must not import bom-upload's Nest module), pre-shop → "rev <N>". */
  private async versionLabel(tx: Tx, scope: Scope): Promise<{ kind: 'Pre-shop' | 'Full shop'; label: string }> {
    const ds = await tx.bom_dispatch.findMany({
      where: { project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId, status: { not: 'error' }, source: { in: ['BOM_UPLOAD', 'PRE_SHOP'] } },
      select: { id: true, source: true, revision: true },
      orderBy: { id: 'desc' },
    })
    const d = ds.find(isBomVersion)
    if (!d) return { kind: 'Full shop', label: '' }
    if (d.source !== 'BOM_UPLOAD') return { kind: 'Pre-shop', label: `rev ${d.revision}` }
    const n = (await uploadNumbersOf(tx, [d.id])).get(d.id)
    return { kind: 'Full shop', label: n != null ? `upload ${n}` : `rev ${d.revision}` }
  }
}
