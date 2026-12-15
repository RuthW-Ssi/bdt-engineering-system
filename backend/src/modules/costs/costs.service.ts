import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { createHash } from 'crypto'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { zoneTotalWeightKg } from '../projects/progress-excel'
import { buildCostTemplate, CostLookups, parseCostWorkbook, ParsedCostRow } from './cost-import-parser'
import { BatchInfo, CostKind, emptyTotals, KindTotals, LineGroup, rollup, round2 } from './cost-rollup'

const REVENUE = 'REVENUE'
const BATCH_LIST_SELECT = {
  id: true, kind: true, file_name: true, status: true, row_count: true, error_count: true,
  total_amount: true, create_uid: true, create_date: true, posted_uid: true, posted_at: true,
  reverted_uid: true, reverted_at: true,
} as const

@Injectable()
export class CostsService {
  constructor(private readonly prisma: PrismaService) {}

  listElements() {
    return this.prisma.cost_element.findMany({ where: { active: true }, orderBy: [{ seq: 'asc' }, { code: 'asc' }] })
  }

  async template(): Promise<Buffer> {
    return buildCostTemplate(await this.listElements())
  }

  private async lookups(): Promise<CostLookups> {
    const [projects, zones, elements] = await Promise.all([
      this.prisma.project.findMany({ select: { id: true, project_code: true } }),
      this.prisma.project_zone.findMany({ where: { active: true }, select: { id: true, project_id: true, code: true } }),
      this.prisma.cost_element.findMany({ where: { active: true }, select: { id: true, code: true } }),
    ])
    return {
      projects: new Map(projects.map(p => [p.project_code.toUpperCase(), p.id])),
      zones: new Map(zones.map(z => [`${z.project_id}|${z.code.toUpperCase()}`, z.id])),
      elements: new Map(elements.map(e => [e.code.toUpperCase(), e.id])),
    }
  }

  /** Parse + validate the file and keep it as a STAGED batch (nothing counts until post). */
  async stage(kind: CostKind, file: { originalname: string; buffer: Buffer }, uid: number) {
    const { rows, errors } = parseCostWorkbook(file.buffer, await this.lookups())
    const checksum = createHash('sha256').update(file.buffer).digest('hex')
    const duplicate = await this.prisma.cost_import_batch.findFirst({
      where: { checksum, status: { in: ['STAGED', 'POSTED'] } },
      select: { id: true, status: true },
    })
    const total = round2(rows.reduce((s, r) => s + r.amount, 0))
    const batch = await this.prisma.cost_import_batch.create({
      data: {
        kind, file_name: file.originalname.slice(0, 255), checksum,
        row_count: rows.length, error_count: errors.length, total_amount: total,
        rows: rows as unknown as Prisma.InputJsonValue, errors: errors as unknown as Prisma.InputJsonValue,
        create_uid: uid,
      },
      select: BATCH_LIST_SELECT,
    })
    return { ...batch, total_amount: Number(batch.total_amount), duplicate_of: duplicate, errors: errors.slice(0, 200) }
  }

  async listBatches() {
    const rows = await this.prisma.cost_import_batch.findMany({ orderBy: { id: 'desc' }, take: 100, select: BATCH_LIST_SELECT })
    return rows.map(b => ({ ...b, total_amount: Number(b.total_amount) }))
  }

  async getBatch(id: number) {
    const b = await this.prisma.cost_import_batch.findUnique({ where: { id } })
    if (!b) throw new NotFoundException(`ไม่พบ batch ${id}`)
    const { checksum: _c, ...rest } = b
    return { ...rest, total_amount: Number(b.total_amount), rows: (b.rows as unknown as ParsedCostRow[]).slice(0, 500) }
  }

  async post(id: number, uid: number) {
    const b = await this.prisma.cost_import_batch.findUnique({ where: { id } })
    if (!b) throw new NotFoundException(`ไม่พบ batch ${id}`)
    if (b.status !== 'STAGED') throw new ConflictException(`batch ${id} อยู่สถานะ ${b.status} — post ได้เฉพาะ STAGED`)
    if (b.error_count > 0) throw new BadRequestException(`batch ${id} มี ${b.error_count} แถวผิด — แก้ไฟล์แล้วอัปโหลดใหม่`)
    const rows = b.rows as unknown as ParsedCostRow[]
    await this.prisma.$transaction(async tx => {
      // Guard against a double click: only the call that flips STAGED → POSTED writes lines.
      const flipped = await tx.cost_import_batch.updateMany({
        where: { id, status: 'STAGED' },
        data: { status: 'POSTED', posted_uid: uid, posted_at: new Date() },
      })
      if (flipped.count !== 1) throw new ConflictException(`batch ${id} ถูก post ไปแล้ว`)
      await tx.cost_line.createMany({
        data: rows.map(r => ({
          batch_id: id, project_id: r.project_id, zone_id: r.zone_id, element_id: r.element_id, period: r.period,
          description: r.description, qty: r.qty, uom: r.uom, amount: r.amount,
          gl_account: r.gl_account, source_doc: r.source_doc, remark: r.remark,
        })),
      })
    })
    return this.getBatch(id)
  }

  /** STAGED → discarded, POSTED → taken out of every report. Lines stay for audit. */
  async revert(id: number, uid: number) {
    const flipped = await this.prisma.cost_import_batch.updateMany({
      where: { id, status: { in: ['STAGED', 'POSTED'] } },
      data: { status: 'REVERTED', reverted_uid: uid, reverted_at: new Date() },
    })
    if (flipped.count !== 1) {
      const exists = await this.prisma.cost_import_batch.count({ where: { id } })
      if (!exists) throw new NotFoundException(`ไม่พบ batch ${id}`)
      throw new ConflictException(`batch ${id} ถูกย้อนไปแล้ว`)
    }
    return this.getBatch(id)
  }

  // ── Reports ────────────────────────────────────────────────────────────

  private async postedRollup(projectId?: number) {
    const where: Prisma.cost_lineWhereInput = { batch: { status: 'POSTED' }, ...(projectId ? { project_id: projectId } : {}) }
    const [groups, batches, elements] = await Promise.all([
      this.prisma.cost_line.groupBy({ by: ['batch_id', 'project_id', 'element_id'], where, _sum: { amount: true } }),
      this.prisma.cost_import_batch.findMany({ where: { status: 'POSTED' }, select: { id: true, kind: true, posted_at: true } }),
      this.prisma.cost_element.findMany({ orderBy: [{ seq: 'asc' }, { code: 'asc' }] }),
    ])
    const lineGroups: LineGroup[] = groups.map(g => ({
      batch_id: g.batch_id, project_id: g.project_id, element_id: g.element_id, amount: Number(g._sum.amount ?? 0),
    }))
    return { tree: rollup(lineGroups, batches as BatchInfo[]), lineGroups, batches: batches as BatchInfo[], elements }
  }

  private async weightKg(projectIds: number[]): Promise<Map<number, number>> {
    if (!projectIds.length) return new Map()
    const rows = await this.prisma.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: { in: projectIds } } },
      select: { qty: true, weight_kg: true, dispatch: { select: { project_id: true } } },
    })
    const by = new Map<number, { qty: unknown; weight_kg: unknown }[]>()
    for (const r of rows) {
      const k = r.dispatch.project_id
      if (!by.has(k)) by.set(k, [])
      by.get(k)!.push(r)
    }
    return new Map([...by].map(([k, v]) => [k, zoneTotalWeightKg(v)]))
  }

  private static summarize(perEl: Map<number, KindTotals> | undefined, revenueIds: Set<number>, kg: number) {
    const cost = emptyTotals()
    const revenue = emptyTotals()
    for (const [elId, t] of perEl ?? []) {
      const target = revenueIds.has(elId) ? revenue : cost
      for (const k of Object.keys(t) as CostKind[]) target[k] += t[k]
    }
    const contract = revenue.BUDGET || revenue.ESTIMATE || revenue.ACTUAL || 0
    const margin = contract ? contract - cost.ACTUAL : null
    return {
      estimate_cost: round2(cost.ESTIMATE),
      budget_cost: round2(cost.BUDGET),
      actual_cost: round2(cost.ACTUAL),
      variance: round2(cost.ACTUAL - cost.BUDGET), // + = over budget
      budget_used_pct: cost.BUDGET ? round2((cost.ACTUAL / cost.BUDGET) * 100) : null,
      contract_value: round2(contract),
      margin: margin === null ? null : round2(margin),
      margin_pct: margin === null ? null : round2((margin / contract) * 100),
      weight_kg: round2(kg),
      actual_thb_per_kg: kg > 0 ? round2(cost.ACTUAL / kg) : null,
      budget_thb_per_kg: kg > 0 && cost.BUDGET ? round2(cost.BUDGET / kg) : null,
    }
  }

  /** One row per project that has any posted cost. */
  async projects() {
    const { tree, elements } = await this.postedRollup()
    const ids = [...tree.keys()]
    const [projects, kg] = await Promise.all([
      this.prisma.project.findMany({ where: { id: { in: ids } }, select: { id: true, project_code: true, name: true, state: true } }),
      this.weightKg(ids),
    ])
    const revenueIds = new Set(elements.filter(e => e.category === REVENUE).map(e => e.id))
    return projects
      .map(p => ({ ...p, ...CostsService.summarize(tree.get(p.id), revenueIds, kg.get(p.id) ?? 0) }))
      .sort((a, b) => a.project_code.localeCompare(b.project_code))
  }

  async projectDetail(code: string) {
    const project = await this.prisma.project.findUnique({ where: { project_code: code }, select: { id: true, project_code: true, name: true, state: true } })
    if (!project) throw new NotFoundException(`ไม่พบโครงการ ${code}`)
    const { tree, batches, lineGroups, elements } = await this.postedRollup(project.id)
    const perEl = tree.get(project.id)
    const kg = (await this.weightKg([project.id])).get(project.id) ?? 0
    const revenueIds = new Set(elements.filter(e => e.category === REVENUE).map(e => e.id))

    const byElement = elements
      .filter(e => perEl?.has(e.id))
      .map(e => {
        const t = perEl!.get(e.id)!
        return {
          element_id: e.id, code: e.code, name: e.name, category: e.category, is_erection: e.is_erection,
          estimate: round2(t.ESTIMATE), budget: round2(t.BUDGET), actual: round2(t.ACTUAL),
          variance: round2(t.ACTUAL - t.BUDGET),
        }
      })

    // Actual by zone and by month (ACTUAL batches only; revenue left out).
    const actualBatchIds = batches.filter(b => b.kind === 'ACTUAL').map(b => b.id)
    const costWhere: Prisma.cost_lineWhereInput = {
      project_id: project.id, batch_id: { in: actualBatchIds }, element_id: { notIn: [...revenueIds] },
    }
    const [zoneGroups, periodGroups, zones] = await Promise.all([
      this.prisma.cost_line.groupBy({ by: ['zone_id'], where: costWhere, _sum: { amount: true } }),
      this.prisma.cost_line.groupBy({ by: ['period'], where: costWhere, _sum: { amount: true }, orderBy: { period: 'asc' } }),
      this.prisma.project_zone.findMany({ where: { project_id: project.id }, select: { id: true, code: true, label: true } }),
    ])
    const zoneById = new Map(zones.map(z => [z.id, z]))
    const touching = new Set(lineGroups.map(g => g.batch_id))
    const projectBatches = await this.prisma.cost_import_batch.findMany({
      where: { id: { in: [...touching] } }, orderBy: { id: 'desc' }, select: BATCH_LIST_SELECT,
    })

    return {
      project,
      summary: CostsService.summarize(perEl, revenueIds, kg),
      by_element: byElement,
      actual_by_zone: zoneGroups.map(g => ({
        zone_id: g.zone_id,
        code: g.zone_id ? zoneById.get(g.zone_id)?.code ?? null : null,
        label: g.zone_id ? zoneById.get(g.zone_id)?.label ?? null : 'ไม่ระบุโซน (ระดับโครงการ)',
        actual: round2(Number(g._sum.amount ?? 0)),
      })),
      actual_by_period: periodGroups.map(g => ({ period: g.period, actual: round2(Number(g._sum.amount ?? 0)) })),
      batches: projectBatches.map(b => ({ ...b, total_amount: Number(b.total_amount) })),
    }
  }
}
