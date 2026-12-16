import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { markKey } from '../cutting-plan-plate-test/nc-plate'
import { logPpChanges, PP_ENTITY } from './pp-history'
import { coCode, fitCheck, plateCode } from './co-rules'
import { allocateKits, CoStatus, KitResult, KitStatus, KitTagInput, orderProjectCode, UNMATCHED_TEXT } from './kit-allocation'
import { tagQrDataUrl, tagScanUrl } from './tag-label'
import { KitListQueryDto } from './dto/kit.dto'

const num = (v: unknown) => (v == null ? null : Number(v))

const TAG_SELECT = {
  id: true, qty: true, qty_sorted: true,
  co: { select: { id: true, status: true } },
  order_part: { select: { drawing_part_no_version_no: true, project_code: true, order_number: true } },
} as const

interface ProjectKits { project: { id: number; project_code: string; name: string }; result: KitResult; tags: Map<number, TagRow> }
type TagRow = { id: number; qty: number; qty_sorted: number; co: { id: number; status: string }; order_part: { drawing_part_no_version_no: string | null; project_code: string | null; order_number: string | null } }

// Kit status (computed on read, never stored), part tags (scan, sort, labels) and the plate shortage list.
@Injectable()
export class KitService {
  constructor(private readonly prisma: PrismaService) {}

  /** Everything the allocation needs for one project, read straight from the BOM and Part Production tables. */
  private async projectKits(projectId: number): Promise<ProjectKits> {
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { id: true, project_code: true, name: true } })
    if (!project) throw new NotFoundException(`Project ${projectId} not found`)
    const code = project.project_code.trim().toUpperCase()
    const bomScope = { status: 'ACTIVE', dispatch: { project_id: projectId, source: 'BOM_UPLOAD' } }
    const [assemblies, bomParts, tagRows] = await Promise.all([
      this.prisma.bom_assembly.findMany({
        where: bomScope,
        select: {
          id: true, assembly_mark: true, name: true, qty: true,
          dispatch: { select: { zone: { select: { id: true, code: true, label: true, erection_sequence: true } } } },
          assembly_parts: { where: { part: { status: 'ACTIVE' } }, select: { qty: true, part: { select: { part_mark: true, profile: true } } } },
        },
      }),
      this.prisma.bom_part.findMany({ where: bomScope, select: { part_mark: true, profile: true } }),
      // Candidates by project code; the exact rule (curated code, else order number without "-n") is applied below.
      this.prisma.pp_part_tag.findMany({
        where: {
          order_part: {
            OR: [
              { project_code: { equals: project.project_code, mode: 'insensitive' } },
              { project_code: null, order_number: { startsWith: project.project_code, mode: 'insensitive' } },
            ],
          },
        },
        select: TAG_SELECT,
      }),
    ])
    const tags = new Map<number, TagRow>()
    for (const t of tagRows) if (orderProjectCode(t.order_part) === code) tags.set(t.id, t)
    const result = allocateKits(
      assemblies.map(a => ({
        id: a.id, mark: a.assembly_mark, name: a.name, qty: a.qty, zone: a.dispatch.zone,
        parts: a.assembly_parts.map(ap => ({ part_mark: ap.part.part_mark, profile: ap.part.profile, qty: ap.qty })),
      })),
      [...tags.values()].map(toTagInput),
      bomParts,
    )
    return { project, result, tags }
  }

  async listKits(q: KitListQueryDto) {
    const { project, result } = await this.projectKits(q.project_id)
    const inZone = q.zone_id ? result.assemblies.filter(a => a.zone.id === q.zone_id) : result.assemblies
    const counts = Object.fromEntries(['NO_PLATE_PARTS', 'NOT_STARTED', 'PARTIAL', 'CUT', 'COMPLETE'].map(s => [s, 0])) as Record<KitStatus, number>
    for (const a of inZone) counts[a.status]++
    const shown = q.status ? inZone.filter(a => a.status === q.status) : inZone
    return {
      project,
      counts,
      assemblies: shown.map(({ lines, ...a }) => a),
      unmatched: result.unmatched.map(u => ({ ...u, co_code: coCode(u.co_id), reason_text: UNMATCHED_TEXT[u.reason] })),
      surplus: result.surplus,
    }
  }

  async getKit(assemblyId: number) {
    const asm = await this.prisma.bom_assembly.findFirst({
      where: { id: assemblyId, status: 'ACTIVE', dispatch: { source: 'BOM_UPLOAD' } },
      select: { dispatch: { select: { project_id: true } } },
    })
    if (!asm) throw new NotFoundException(`Assembly ${assemblyId} not found or not ACTIVE`)
    const { project, result, tags } = await this.projectKits(asm.dispatch.project_id)
    const kit = result.assemblies.find(a => a.id === assemblyId)
    if (!kit) throw new NotFoundException(`Assembly ${assemblyId} not found or not ACTIVE`)
    // Where each mark sits on the shop floor: its tags on every Cutting Order of the project (not split per assembly).
    const keys = new Set(kit.lines.map(l => l.key))
    const tagIds = [...tags.values()].filter(t => keys.has(markKey(t.order_part.drawing_part_no_version_no ?? ''))).map(t => t.id)
    const sources = tagIds.length
      ? await this.prisma.pp_part_tag.findMany({
          where: { id: { in: tagIds } },
          select: { id: true, qty: true, qty_sorted: true, order_part: { select: { drawing_part_no_version_no: true } }, co: { select: { id: true, status: true, seq: true, nesting: { select: { cuttingplan_number: true } } } } },
          orderBy: { id: 'asc' },
        })
      : []
    return {
      project,
      ...kit,
      lines: kit.lines.map(l => ({
        ...l,
        tags: sources.filter(s => markKey(s.order_part.drawing_part_no_version_no ?? '') === l.key).map(s => ({
          tag_id: s.id, qty: s.qty, qty_sorted: s.qty_sorted, co_id: s.co.id, co_code: coCode(s.co.id), co_status: s.co.status,
          cuttingplan_number: s.co.nesting.cuttingplan_number, seq: s.co.seq,
        })),
      })),
    }
  }

  async getTag(id: number) {
    const t = await this.prisma.pp_part_tag.findUnique({
      where: { id },
      select: {
        id: true, qty: true, qty_sorted: true, sorted_uid: true, sorted_at: true,
        order_part: { select: { id: true, drawing_part_no_version_no: true, project_code: true, order_number: true, length_mm: true, width_mm: true, weight_kg: true } },
        co: {
          select: {
            id: true, status: true, seq: true, cut_at: true,
            nesting: { select: { id: true, cuttingplan_number: true, quality: true, thick_mm: true, upload_id: true } },
            plate: { select: { id: true, grade: true, thick_mm: true, heat_no: true, production_lot: true } },
          },
        },
      },
    })
    if (!t) throw new NotFoundException(`Part tag ${id} not found`)
    const code = orderProjectCode(t.order_part)
    const project = code ? await this.prisma.project.findFirst({ where: { project_code: { equals: code, mode: 'insensitive' } }, select: { id: true } }) : null
    // Which kits this mark goes to (project-wide allocation), so the sorter knows where to put the pieces.
    let kit: { matched: boolean; reason: string | null; reason_text: string | null; assemblies: unknown[] } = { matched: false, reason: 'NO_PROJECT', reason_text: 'The cutting plan row belongs to no known project', assemblies: [] }
    if (project) {
      const { result } = await this.projectKits(project.id)
      const un = result.unmatched.find(u => u.tag_id === id)
      const key = markKey(t.order_part.drawing_part_no_version_no ?? '')
      kit = un
        ? { matched: false, reason: un.reason, reason_text: UNMATCHED_TEXT[un.reason], assemblies: [] }
        : {
            matched: true, reason: null, reason_text: null,
            assemblies: result.assemblies.flatMap(a => a.lines.filter(l => l.key === key && l.demand > 0).map(l => ({
              assembly_id: a.id, mark: a.mark, zone: a.zone, status: a.status, demand: l.demand, cut: l.cut, sorted: l.sorted,
            }))),
          }
    }
    const op = t.order_part
    return {
      id: t.id, qty: t.qty, qty_sorted: t.qty_sorted, sorted_uid: t.sorted_uid, sorted_at: t.sorted_at,
      can_sort: t.co.status === 'CUT',
      mark: op.drawing_part_no_version_no, project_code: code, order_part_id: op.id,
      length_mm: num(op.length_mm), width_mm: num(op.width_mm), weight_kg: num(op.weight_kg),
      co: {
        id: t.co.id, code: coCode(t.co.id), status: t.co.status, seq: t.co.seq, cut_at: t.co.cut_at,
        nesting_id: t.co.nesting.id, cuttingplan_number: t.co.nesting.cuttingplan_number, upload_id: t.co.nesting.upload_id,
        grade: t.co.nesting.quality, thick_mm: num(t.co.nesting.thick_mm),
      },
      plate: t.co.plate && { ...t.co.plate, code: plateCode(t.co.plate.id), thick_mm: num(t.co.plate.thick_mm) },
      kit,
    }
  }

  /** Absolute count of pieces sorted into kits, 0..qty, only once the Cutting Order is CUT. History row in the same transaction. */
  async sortTag(id: number, qtySorted: number, uid: number) {
    return this.prisma.$transaction(async tx => {
      const t = await tx.pp_part_tag.findUnique({ where: { id }, select: { id: true, qty: true, qty_sorted: true, co: { select: { status: true } } } })
      if (!t) throw new NotFoundException(`Part tag ${id} not found`)
      if (t.co.status !== 'CUT') throw new ConflictException(`Cutting Order is ${t.co.status}: parts can be sorted only after the plate is cut`)
      if (!Number.isInteger(qtySorted) || qtySorted < 0 || qtySorted > t.qty) throw new BadRequestException(`qty_sorted must be 0..${t.qty}`)
      if (qtySorted === t.qty_sorted) return { id, qty: t.qty, qty_sorted: t.qty_sorted, changed: false }
      // Conditional on the value just read: a concurrent sort of the same tag gets 409 instead of a lost update.
      const now = new Date()
      const res = await tx.pp_part_tag.updateMany({ where: { id, qty_sorted: t.qty_sorted }, data: { qty_sorted: qtySorted, sorted_uid: uid, sorted_at: now } })
      if (res.count === 0) throw new ConflictException('The tag was changed by someone else — reload and try again')
      await logPpChanges(tx, uid, { entity: PP_ENTITY.TAG, entityId: id, field: 'qty_sorted', oldValue: t.qty_sorted, newValue: qtySorted })
      return { id, qty: t.qty, qty_sorted: qtySorted, sorted_uid: uid, sorted_at: now, changed: true }
    })
  }

  /** DRAFT Cutting Orders (no plate yet) grouped by grade / thickness / sheet size, with the AVAILABLE plates that fit
   *  without an override (co-rules fitCheck). A plate fitting several groups is counted in each. */
  async shortage(projectId?: number) {
    const cos = await this.prisma.pp_cutting_order.findMany({
      where: { status: 'DRAFT', ...(projectId && { nesting: { upload: { project_id: projectId } } }) },
      select: {
        id: true,
        nesting: { select: { quality: true, thick_mm: true, width_mm: true, length_mm: true, cuttingplan_number: true, upload: { select: { project: { select: { id: true, project_code: true } } } } } },
      },
      orderBy: { id: 'asc' },
    })
    type Group = { grade: string | null; thick_mm: number | null; width_mm: number | null; length_mm: number | null; nesting: (typeof cos)[number]['nesting']; cos: { id: number; code: string; cuttingplan_number: string }[]; projects: Set<string> }
    const groups = new Map<string, Group>()
    for (const co of cos) {
      const n = co.nesting
      const w = num(n.width_mm), l = num(n.length_mm)
      const short = w == null || l == null ? null : Math.min(w, l), long = w == null || l == null ? null : Math.max(w, l)
      const key = [(n.quality ?? '').trim().toUpperCase(), num(n.thick_mm), short, long].join('|')
      const g = groups.get(key) ?? { grade: n.quality, thick_mm: num(n.thick_mm), width_mm: short, length_mm: long, nesting: n, cos: [], projects: new Set<string>() }
      g.cos.push({ id: co.id, code: coCode(co.id), cuttingplan_number: n.cuttingplan_number })
      if (n.upload.project) g.projects.add(n.upload.project.project_code)
      groups.set(key, g)
    }
    const thicks = [...new Set([...groups.values()].map(g => g.thick_mm).filter((t): t is number => t != null))]
    const plates = thicks.length
      ? await this.prisma.pp_plate.findMany({ where: { status: 'AVAILABLE', thick_mm: { in: thicks } }, select: { grade: true, thick_mm: true, width_mm: true, length_mm: true } })
      : []
    const rows = [...groups.values()].map(g => {
      const available = plates.filter(p => fitCheck(p, g.nesting).length === 0).length
      return {
        grade: g.grade, thick_mm: g.thick_mm, width_mm: g.width_mm, length_mm: g.length_mm,
        co_count: g.cos.length, available_plates: available, short: Math.max(0, g.cos.length - available),
        projects: [...g.projects].sort(), cutting_orders: g.cos,
      }
    })
    rows.sort((a, b) => b.short - a.short || (a.grade ?? '').localeCompare(b.grade ?? '') || (a.thick_mm ?? 0) - (b.thick_mm ?? 0) || (a.length_mm ?? 0) - (b.length_mm ?? 0))
    return { groups: rows, total_cos: cos.length, total_short: rows.reduce((s, r) => s + r.short, 0) }
  }

  /** One printable label per tag of a Cutting Order; the QR is a PNG data URL of the tag's scan page URL. */
  async labels(coId: number) {
    const co = await this.prisma.pp_cutting_order.findUnique({
      where: { id: coId },
      select: {
        id: true, status: true, seq: true,
        nesting: { select: { cuttingplan_number: true, quality: true, thick_mm: true, count: true } },
        plate: { select: { id: true, heat_no: true, production_lot: true } },
        tags: {
          select: { id: true, qty: true, order_part: { select: { drawing_part_no_version_no: true, project_code: true, order_number: true, tag_part: true, length_mm: true, width_mm: true, weight_kg: true } } },
          orderBy: { id: 'asc' },
        },
      },
    })
    if (!co) throw new NotFoundException(`Cutting Order ${coId} not found`)
    const tags = [...co.tags].sort((a, b) => (a.order_part.tag_part ?? Infinity) - (b.order_part.tag_part ?? Infinity) || a.id - b.id)
    const labels = await Promise.all(tags.map(async t => {
      const url = tagScanUrl(t.id)
      return {
        tag_id: t.id, url, qr: await tagQrDataUrl(url),
        mark: t.order_part.drawing_part_no_version_no, tag_part: t.order_part.tag_part, qty: t.qty, project_code: orderProjectCode(t.order_part),
        length_mm: num(t.order_part.length_mm), width_mm: num(t.order_part.width_mm), weight_kg: num(t.order_part.weight_kg),
      }
    }))
    return {
      co: {
        id: co.id, code: coCode(co.id), status: co.status, seq: co.seq, count: co.nesting.count ?? 1,
        cuttingplan_number: co.nesting.cuttingplan_number, grade: co.nesting.quality, thick_mm: num(co.nesting.thick_mm),
        plate_code: co.plate ? plateCode(co.plate.id) : null, heat_no: co.plate?.heat_no ?? null, production_lot: co.plate?.production_lot ?? null,
      },
      labels,
    }
  }
}

function toTagInput(t: TagRow): KitTagInput {
  return { tag_id: t.id, co_id: t.co.id, co_status: t.co.status as CoStatus, mark: t.order_part.drawing_part_no_version_no, qty: t.qty, qty_sorted: t.qty_sorted }
}
