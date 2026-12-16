import { Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { ProjectProgressService } from '../projects/project-progress.service'
import { CostsService, DEFAULT_PLATE_LOSS_PCT } from './costs.service'
import { REVENUE } from './cost-versions'
import { summarize } from './cost-summary'
import {
  ActualGroup, completeness, DashProject, ImportBatch, overBudgetElements, portfolio, production, purchases,
} from './cost-dashboards'
import { PlateLine } from './plate-usage'

/** Today's date in the plant's time zone, 'YYYY-MM-DD'. */
export const bangkokToday = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

// Read-only dashboards over the counting cost data (plan: costing/plan/dashboards-plan.md §4).
// Counting rules come from CostsService (postedRollup / projectOutput / projectPlates) — not re-implemented here.
@Injectable()
export class CostDashboardsService {
  constructor(
    private readonly costs: CostsService,
    private readonly prisma: PrismaService,
    private readonly progress: ProjectProgressService,
  ) {}

  /** Counting data shared by every board. */
  private async load() {
    const { tree, counting, batches, elements } = await this.costs.postedRollup()
    const revenueIds = elements.filter(e => e.category === REVENUE).map(e => e.id)
    const [actual, output, plates] = await Promise.all([
      this.costs.actualPeriodGroups(batches, revenueIds) as Promise<ActualGroup[]>,
      this.costs.projectOutput(),
      this.costs.projectPlates(),
    ])
    const ids = [...new Set([...tree.keys(), ...output.map(o => o.project_id), ...plates.map(p => p.project_id)])]
    const projects: DashProject[] = ids.length
      ? await this.prisma.project.findMany({ where: { id: { in: ids } }, select: { id: true, project_code: true, name: true }, orderBy: { project_code: 'asc' } })
      : []
    const platesBy = new Map<number, PlateLine[]>()
    for (const p of plates) {
      if (!platesBy.has(p.project_id)) platesBy.set(p.project_id, [])
      platesBy.get(p.project_id)!.push(p)
    }
    return { tree, counting, batches, elements, actual, output, plates, platesBy, projects }
  }

  private async productionOf(base: Awaited<ReturnType<CostDashboardsService['load']>>, month?: string) {
    // ponytail: one plate-price query per project with plates, fine <10 projects; upgrade = one grouped query
    const platePrice = new Map<number, number | null>()
    await Promise.all([...base.platesBy.keys()].map(async pid => {
      platePrice.set(pid, await this.costs.budgetPlatePrice(pid, CostsService.budgetBatchOf(base.counting.get(pid), base.batches)))
    }))
    return production({
      month, projects: base.projects, elements: base.elements, actual: base.actual, output: base.output,
      plates: base.platesBy, platePrice, planLossPct: DEFAULT_PLATE_LOSS_PCT,
    })
  }

  private async completenessOf(base: Awaited<ReturnType<CostDashboardsService['load']>>, month?: string) {
    const kindOf = new Map(base.batches.map(b => [b.id, b.kind]))
    const countingIds = new Set<number>([
      ...[...base.counting.values()].flatMap(s => [...s]), ...base.output.map(o => o.batch_id), ...base.plates.map(p => p.batch_id),
    ])
    // ponytail: one BOM query per project, fine <10 projects; upgrade = grouped BOM plate query
    const [batchRows, v1, rates, bom] = await Promise.all([
      countingIds.size
        ? this.prisma.cost_import_batch.findMany({ where: { id: { in: [...countingIds] }, status: 'POSTED' }, select: { id: true, kind: true, file_name: true, errors: true }, orderBy: { id: 'asc' } })
        : Promise.resolve([] as ImportBatch[]),
      this.costs.currentV1(),
      this.prisma.cost_rate.findMany({ select: { rate_code: true, version: true, status: true } }),
      Promise.all(base.projects.map(async p => [p.id, await this.costs.bomPlate(p.id)] as const)),
    ])
    const byId = new Map<number, ImportBatch>(batchRows.map(b => [b.id, b] as const))
    const purchaseBatch = new Map<number, ImportBatch>()
    for (const [pid, ids] of base.counting) {
      const id = [...ids].find(i => kindOf.get(i) === 'PURCHASE')
      const b = id != null ? byId.get(id) : undefined
      if (b) purchaseBatch.set(pid, b)
    }
    return completeness({
      month, projects: base.projects, elements: base.elements, tree: base.tree,
      v1Status: new Map([...v1].map(([pid, row]) => [pid, row.status])),
      actual: base.actual, output: base.output, purchaseBatch, countingBatches: batchRows,
      plates: base.platesBy, bomPlate: new Map(bom.map(([pid, b]) => [pid, { parts: b.parts, net_kg: b.net_kg }])), rates,
    })
  }

  async completeness(month?: string) {
    return this.completenessOf(await this.load(), month)
  }

  async production(month?: string) {
    return this.productionOf(await this.load(), month)
  }

  async portfolio(month?: string) {
    const base = await this.load()
    const [prod, compl, kg] = await Promise.all([
      this.productionOf(base, month), this.completenessOf(base, month), this.costs.weightKg(base.projects.map(p => p.id)),
    ])
    // ponytail: one progress overview per project, fine <10 projects; upgrade = batched overview
    const work = await Promise.all(base.projects.map(p => this.workPct(p.project_code)))
    const projects = base.projects.map((p, i) => {
      const perEl = base.tree.get(p.id)
      return {
        project_code: p.project_code, name: p.name,
        summary: summarize(perEl, base.elements, kg.get(p.id) ?? 0, base.actual.filter(a => a.project_id === p.id)),
        over_budget: overBudgetElements(perEl, base.elements),
        work_pct: work[i],
        yield: prod.projects.find(x => x.project_code === p.project_code)?.yield ?? null,
        data_score_pct: compl.projects.find(x => x.project_code === p.project_code)?.score_pct ?? null,
      }
    })
    return portfolio({ month: prod.month, months: prod.months, projects, plant: prod.plant })
  }

  /** % work done from Project Progress; null when nothing is keyed in or the overview fails. */
  private async workPct(code: string): Promise<number | null> {
    try {
      const { total } = await this.progress.getOverview(code)
      return total.buckets.in_progress + total.buckets.done > 0 ? total.combined_pct : null
    } catch {
      return null
    }
  }

  async purchases(code: string, today = bangkokToday()) {
    const project = await this.prisma.project.findUnique({ where: { project_code: code }, select: { id: true, project_code: true, name: true } })
    if (!project) throw new NotFoundException(`ไม่พบโครงการ ${code}`)
    const { counting, batches } = await this.costs.postedRollup(project.id)
    const mine = counting.get(project.id)
    const batchId = batches.find(b => b.kind === 'PURCHASE' && mine?.has(b.id))?.id
    const batch = batchId == null ? null : await this.prisma.cost_import_batch.findUnique({
      where: { id: batchId }, select: { id: true, file_name: true, posted_at: true, rows: true },
    })
    const rows = Array.isArray(batch?.rows) ? (batch!.rows as unknown[]) : []
    return {
      project,
      batch: batch ? { id: batch.id, file_name: batch.file_name, posted_at: batch.posted_at } : null,
      ...purchases(rows, today),
    }
  }
}
