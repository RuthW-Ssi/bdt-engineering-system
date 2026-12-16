import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { createHash } from 'crypto'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { zoneTotalWeightKg } from '../projects/progress-excel'
import { buildCostTemplate, CostLookups, parseCostWorkbook, ParsedCostRow } from './cost-import-parser'
import { BatchInfo, CostKind, emptyTotals, KindTotals, LineGroup, rollup, round2 } from './cost-rollup'
import { OutputRow, parseProductionReport } from './production-report-parser'
import { allocateByOutput, OutputLine } from './output-allocation'
import { parseMaterialUsage, UsageRow, usageLabel } from './material-usage-parser'
import { PlateLine, summarizePlateUsage } from './plate-usage'

interface StagedOutputRow extends OutputRow { project_id: number }
interface StagedUsageRow extends UsageRow { project_id: number }

/** Cost sheet allowance for plate (0X225 cost sheet: yield 0.92 → loss 8 %). Decided at UAT. */
export const DEFAULT_PLATE_LOSS_PCT = 8
const PLATE_ELEMENT = 'MAT-PLT'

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
    await this.prisma.$transaction(async tx => {
      // Guard against a double click: only the call that flips STAGED → POSTED writes lines.
      const flipped = await tx.cost_import_batch.updateMany({
        where: { id, status: 'STAGED' },
        data: { status: 'POSTED', posted_uid: uid, posted_at: new Date() },
      })
      if (flipped.count !== 1) throw new ConflictException(`batch ${id} ถูก post ไปแล้ว`)
      if (b.kind === 'OUTPUT') {
        const out = b.rows as unknown as StagedOutputRow[]
        await tx.production_output.createMany({
          data: out.map(r => ({
            batch_id: id, project_id: r.project_id, period: r.period,
            lot: r.lot.slice(0, 120), process: r.process.slice(0, 160), pcs: r.pcs, kg: r.kg,
          })),
        })
        return
      }
      if (b.kind === 'USAGE') {
        const usage = b.rows as unknown as StagedUsageRow[]
        await tx.material_usage.createMany({
          data: usage.map(r => ({
            batch_id: id, project_id: r.project_id, label: r.label.slice(0, 255), period: r.period, lot: r.lot?.slice(0, 40) ?? null,
            cutting_plan: r.cutting_plan.slice(0, 100), plate_id: r.plate_id.slice(0, 40), source_ref: r.source_ref?.slice(0, 60) ?? null, nc_file: r.nc_file?.slice(0, 60) ?? null,
            quality: r.quality?.slice(0, 40) ?? null, thickness_mm: r.thickness_mm, width_mm: r.width_mm, length_mm: r.length_mm,
            plate_kg: r.plate_kg, gross_kg: r.gross_kg, net_kg: r.net_kg, scrap_kg: r.scrap_kg, loss_kg: r.loss_kg, offcut_m: r.offcut_m,
          })),
        })
        return
      }
      const rows = b.rows as unknown as ParsedCostRow[]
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

  // ── Production output (level 2 draft) ───────────────────────────────

  /** alias (lower) / project_code (upper→lower) / exact project name (lower) → project id */
  private async projectMatcher(): Promise<(name: string) => number | undefined> {
    const [aliases, projects] = await Promise.all([
      this.prisma.project_alias.findMany({ select: { alias: true, project_id: true } }),
      this.prisma.project.findMany({ select: { id: true, project_code: true, name: true } }),
    ])
    const m = new Map<string, number>()
    for (const p of projects) {
      m.set(p.name.trim().toLowerCase(), p.id)
      m.set(p.project_code.toLowerCase(), p.id)
    }
    for (const a of aliases) m.set(a.alias, a.project_id) // an alias wins over a same-named project
    return name => m.get(name.trim().toLowerCase())
  }

  /** Production Report → STAGED OUTPUT batch. Unknown project names are skipped with a warning (not an error). */
  async stageOutput(file: { originalname: string; buffer: Buffer }, uid: number) {
    let parsed: ReturnType<typeof parseProductionReport>
    try {
      parsed = parseProductionReport(file.buffer)
    } catch {
      throw new BadRequestException('อ่านไฟล์ไม่ได้ — ต้องเป็น Production Report (.xlsx)')
    }
    const match = await this.projectMatcher()
    const rows: StagedOutputRow[] = []
    const unknown = new Map<string, { rows: number; kg: number }>()
    for (const r of parsed.rows) {
      const projectId = match(r.project_name)
      if (projectId === undefined) {
        const u = unknown.get(r.project_name) ?? { rows: 0, kg: 0 }
        u.rows++
        u.kg += r.kg
        unknown.set(r.project_name, u)
        continue
      }
      rows.push({ ...r, project_id: projectId, kg: Math.round(r.kg * 1000) / 1000, pcs: Math.round(r.pcs * 1000) / 1000 })
    }
    const warnings = [
      ...parsed.warnings.map(message => ({ row: 0, message, level: 'warn' })),
      ...[...unknown].map(([name, u]) => ({
        row: 0, level: 'warn',
        message: `ไม่รู้จักโครงการ "${name}" (${u.rows} แถว, ${Math.round(u.kg).toLocaleString('en-US')} กก.) — ข้ามไว้ · เพิ่มชื่อนี้ในตารางจับคู่แล้วอัปโหลดใหม่ถ้าต้องการ`,
      })),
    ]
    const checksum = createHash('sha256').update(file.buffer).digest('hex')
    const duplicate = await this.prisma.cost_import_batch.findFirst({
      where: { checksum, status: { in: ['STAGED', 'POSTED'] } }, select: { id: true, status: true },
    })
    const totalKg = round2(rows.reduce((s, r) => s + r.kg, 0))
    const batch = await this.prisma.cost_import_batch.create({
      data: {
        kind: 'OUTPUT', file_name: file.originalname.slice(0, 255), checksum,
        row_count: rows.length, error_count: rows.length ? 0 : 1, total_amount: totalKg,
        rows: rows as unknown as Prisma.InputJsonValue,
        errors: (rows.length ? warnings : [{ row: 0, message: 'ไม่มีแถวที่จับคู่โครงการได้' }, ...warnings]) as unknown as Prisma.InputJsonValue,
        create_uid: uid,
      },
      select: BATCH_LIST_SELECT,
    })
    const errors = batch.error_count ? [{ row: 0, message: 'ไม่มีแถวที่จับคู่โครงการได้' }, ...warnings] : warnings
    return { ...batch, total_amount: Number(batch.total_amount), duplicate_of: duplicate, errors: errors.slice(0, 200) }
  }

  listAliases() {
    return this.prisma.project_alias.findMany({
      orderBy: { alias: 'asc' },
      select: { id: true, alias: true, project: { select: { project_code: true, name: true } } },
    })
  }

  async addAlias(alias: string, projectCode: string, uid: number) {
    const project = await this.prisma.project.findUnique({ where: { project_code: projectCode }, select: { id: true } })
    if (!project) throw new NotFoundException(`ไม่พบโครงการ ${projectCode}`)
    const key = alias.trim().toLowerCase()
    if (!key) throw new BadRequestException('ชื่อว่าง')
    const exists = await this.prisma.project_alias.findUnique({ where: { alias: key } })
    if (exists) throw new ConflictException(`"${alias}" ผูกกับโครงการอื่นอยู่แล้ว`)
    return this.prisma.project_alias.create({
      data: { alias: key, project_id: project.id, create_uid: uid },
      select: { id: true, alias: true, project: { select: { project_code: true, name: true } } },
    })
  }

  async removeAlias(id: number) {
    const r = await this.prisma.project_alias.deleteMany({ where: { id } })
    if (!r.count) throw new NotFoundException(`ไม่พบ alias ${id}`)
    return { id }
  }

  // ── Steel plate usage from nesting "Material usage" workbooks ─────────

  /** Several Material usage files → one STAGED USAGE batch. Unknown project codes are skipped with a warning. */
  async stageUsage(files: { originalname: string; buffer: Buffer }[], uid: number) {
    const projects = await this.prisma.project.findMany({ select: { id: true, project_code: true } })
    const byCode = new Map(projects.map(p => [p.project_code.toUpperCase(), p.id]))
    const rows: StagedUsageRow[] = []
    const warnings: { row: number; message: string; level: 'warn' }[] = []
    const seen = new Set<string>()
    const unknown = new Map<string, number>()
    for (const f of files) {
      let parsed: ReturnType<typeof parseMaterialUsage>
      try {
        parsed = parseMaterialUsage(f.originalname, f.buffer)
      } catch {
        warnings.push({ row: 0, level: 'warn', message: `${f.originalname}: อ่านไฟล์ไม่ได้ — ข้าม` })
        continue
      }
      warnings.push(...parsed.warnings.map(message => ({ row: 0, message, level: 'warn' as const })))
      for (const r of parsed.rows) {
        const projectId = byCode.get(r.project_code)
        if (projectId === undefined) { unknown.set(r.project_code, (unknown.get(r.project_code) ?? 0) + 1); continue }
        if (seen.has(r.plate_id)) {
          warnings.push({ row: 0, level: 'warn', message: `${f.originalname}: แผ่น ${r.plate_id} ซ้ำกับไฟล์ก่อนหน้าในชุดนี้ — ใช้ของไฟล์แรก` })
          continue
        }
        seen.add(r.plate_id)
        rows.push({ ...r, project_id: projectId })
      }
    }
    for (const [code, n] of unknown) {
      warnings.push({ row: 0, level: 'warn', message: `ไม่มีโครงการ ${code} ในระบบ (${n} แผ่น) — ข้ามไว้ · สร้างโครงการแล้วอัปโหลดใหม่` })
    }
    const fileName = files.length === 1 ? files[0].originalname : `${files.length} ไฟล์ Material usage: ${files.map(f => usageLabel(f.originalname).slice(0, 40)).join(', ')}`
    const checksum = createHash('sha256')
    for (const f of [...files].sort((a, b) => a.originalname.localeCompare(b.originalname))) checksum.update(f.buffer)
    const digest = checksum.digest('hex')
    const duplicate = await this.prisma.cost_import_batch.findFirst({
      where: { checksum: digest, status: { in: ['STAGED', 'POSTED'] } }, select: { id: true, status: true },
    })
    const errors = rows.length ? warnings : [{ row: 0, message: 'ไม่มีแผ่นเหล็กที่จับคู่โครงการได้' }, ...warnings]
    const batch = await this.prisma.cost_import_batch.create({
      data: {
        kind: 'USAGE', file_name: fileName.slice(0, 255), checksum: digest,
        row_count: rows.length, error_count: rows.length ? 0 : 1, total_amount: round2(rows.reduce((s, r) => s + r.gross_kg, 0)),
        rows: rows as unknown as Prisma.InputJsonValue, errors: errors as unknown as Prisma.InputJsonValue, create_uid: uid,
      },
      select: BATCH_LIST_SELECT,
    })
    return { ...batch, total_amount: Number(batch.total_amount), duplicate_of: duplicate, errors: errors.slice(0, 200) }
  }

  /** Plates that count: per plate_id, the latest POSTED USAGE batch. */
  private async projectPlates(projectId: number): Promise<PlateLine[]> {
    const rows = await this.prisma.material_usage.findMany({
      where: { project_id: projectId, batch: { status: 'POSTED' } },
      orderBy: { batch_id: 'desc' },
    })
    const seen = new Set<string>()
    const out: PlateLine[] = []
    for (const r of rows) {
      if (seen.has(r.plate_id)) continue
      seen.add(r.plate_id)
      out.push({
        label: r.label, lot: r.lot, period: r.period, quality: r.quality,
        thickness_mm: r.thickness_mm == null ? null : Number(r.thickness_mm),
        plate_kg: Number(r.plate_kg), gross_kg: Number(r.gross_kg), net_kg: Number(r.net_kg),
        scrap_kg: Number(r.scrap_kg), loss_kg: Number(r.loss_kg),
      })
    }
    return out
  }

  /** THB/kg of plate in the project's latest posted budget (MAT-PLT lines that carry kg). */
  // ponytail: one average price for every grade (stainless 304 is far dearer), upgrade = price per grade/thickness from cost_rate or the cost sheet
  private async budgetPlatePrice(projectId: number, batches: { id: number; kind: string; posted_at: Date | null }[]): Promise<number | null> {
    const budget = batches.filter(b => b.kind === 'BUDGET').map(b => b.id)
    if (!budget.length) return null
    const lines = await this.prisma.cost_line.findMany({
      where: { project_id: projectId, batch_id: { in: budget }, element: { code: PLATE_ELEMENT } },
      select: { batch_id: true, qty: true, uom: true, amount: true },
    })
    const latest = Math.max(...lines.map(l => l.batch_id))
    let kg = 0
    let thb = 0
    for (const l of lines) {
      if (l.batch_id !== latest || !l.qty || !/^(kg|กก)/i.test(l.uom ?? '')) continue
      kg += Number(l.qty)
      thb += Number(l.amount)
    }
    return kg > 0 ? thb / kg : null
  }

  /** Output rows that count: per period, the latest POSTED OUTPUT batch that has rows for the project. */
  private async projectOutput(projectId: number): Promise<OutputLine[]> {
    const rows = await this.prisma.production_output.findMany({
      where: { project_id: projectId, batch: { status: 'POSTED' } },
      select: { period: true, lot: true, process: true, pcs: true, kg: true, batch: { select: { id: true, posted_at: true } } },
    })
    const latest = new Map<string, { id: number; t: number }>()
    for (const r of rows) {
      const t = r.batch.posted_at?.getTime() ?? 0
      const cur = latest.get(r.period)
      if (!cur || t > cur.t || (t === cur.t && r.batch.id > cur.id)) latest.set(r.period, { id: r.batch.id, t })
    }
    return rows
      .filter(r => latest.get(r.period)?.id === r.batch.id)
      .map(r => ({ period: r.period, lot: r.lot, process: r.process, pcs: Number(r.pcs), kg: Number(r.kg) }))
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

  async projectDetail(code: string, basis?: string, planLossPct = DEFAULT_PLATE_LOSS_PCT) {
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
    const usageBatches = await this.prisma.material_usage.findMany({
      where: { project_id: project.id, batch: { status: 'POSTED' } }, distinct: ['batch_id'], select: { batch_id: true },
    })
    for (const u of usageBatches) touching.add(u.batch_id)
    const projectBatches = await this.prisma.cost_import_batch.findMany({
      where: { id: { in: [...touching] } }, orderBy: { id: 'desc' }, select: BATCH_LIST_SELECT,
    })

    const actualByPeriod = periodGroups.map(g => ({ period: g.period, actual: round2(Number(g._sum.amount ?? 0)) }))
    const output = allocateByOutput(await this.projectOutput(project.id), actualByPeriod, basis)
    const [plates, platePrice] = await Promise.all([
      this.projectPlates(project.id),
      this.budgetPlatePrice(project.id, batches.filter(b => touching.has(b.id))),
    ])

    return {
      project,
      summary: CostsService.summarize(perEl, revenueIds, kg),
      output,
      plate_usage: summarizePlateUsage(plates, planLossPct, platePrice),
      by_element: byElement,
      actual_by_zone: zoneGroups.map(g => ({
        zone_id: g.zone_id,
        code: g.zone_id ? zoneById.get(g.zone_id)?.code ?? null : null,
        label: g.zone_id ? zoneById.get(g.zone_id)?.label ?? null : 'ไม่ระบุโซน (ระดับโครงการ)',
        actual: round2(Number(g._sum.amount ?? 0)),
      })),
      actual_by_period: actualByPeriod,
      batches: projectBatches.map(b => ({ ...b, total_amount: Number(b.total_amount) })),
    }
  }
}
