import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { createHash } from 'crypto'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { zoneTotalWeightKg } from '../projects/progress-excel'
import { buildCostTemplate, CostLookups, parseCostWorkbook, ParsedCostRow } from './cost-import-parser'
import { BatchInfo, CostKind, countingBatches, LineGroup, rollup, round2 } from './cost-rollup'
import { actualPeriods, groupTotals, labourGroups, PeriodGroup, summarize } from './cost-summary'
import { bomPlateNet, computeVersions, PLATE_ELEMENT, REVENUE, VersionLine } from './cost-versions'
import { effectiveQty } from '../projects/progress-shared'
import { OutputRow, parseProductionReport } from './production-report-parser'
import { allocateByOutput, OutputLine } from './output-allocation'
import { parseMaterialUsage, UsageRow, usageLabel } from './material-usage-parser'
import { PlateLine, summarizePlateUsage } from './plate-usage'
import { parseRateRegister, RateRow } from './rate-register-parser'
import { parseMaterialProgress } from './material-progress-parser'
import { parseOracleBudget, type OracleSummary } from './oracle-budget-parser'
import { CostCenterRow, CostCenterSummary, parseOracleCostCenter } from './oracle-cost-center-parser'

interface StagedOutputRow extends OutputRow { project_id: number }
interface StagedUsageRow extends UsageRow { project_id: number }
export interface StagedCostCenterRow extends CostCenterRow { element_id: number | null; project_id: number | null }
/** Counting rows carry their project and batch (the dashboards read every project at once). */
export interface CountingOutputLine extends OutputLine { project_id: number; batch_id: number }
export interface CountingPlate extends PlateLine { project_id: number; batch_id: number }

/** Cost sheet allowance for plate (0X225 cost sheet: yield 0.92 → loss 8 %). Decided at UAT. */
export const DEFAULT_PLATE_LOSS_PCT = 8
const BATCH_LIST_SELECT = {
  id: true, kind: true, file_name: true, status: true, row_count: true, error_count: true,
  total_amount: true, create_uid: true, create_date: true, posted_uid: true, posted_at: true,
  reverted_uid: true, reverted_at: true,
} as const

@Injectable()
export class CostsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Active elements (accounts + pending placeholders) with their group and sub-codes. */
  listElements() {
    return this.prisma.cost_element.findMany({
      where: { active: true }, orderBy: [{ seq: 'asc' }, { code: 'asc' }],
      include: { subs: { orderBy: [{ seq: 'asc' }, { code: 'asc' }], select: { code: true, name: true, group_code: true } } },
    })
  }

  async template(): Promise<Buffer> {
    return buildCostTemplate(await this.listElements())
  }

  private async lookups(): Promise<CostLookups> {
    const [projects, zones, elements] = await Promise.all([
      this.prisma.project.findMany({ select: { id: true, project_code: true } }),
      this.prisma.project_zone.findMany({ where: { active: true }, select: { id: true, project_id: true, code: true } }),
      this.prisma.cost_element.findMany({ select: { id: true, code: true, active: true, pending: true, subs: { select: { code: true } } } }),
    ])
    const active = elements.filter(e => e.active)
    return {
      projects: new Map(projects.map(p => [p.project_code.toUpperCase(), p.id])),
      zones: new Map(zones.map(z => [`${z.project_id}|${z.code.toUpperCase()}`, z.id])),
      elements: new Map(active.map(e => [e.code.toUpperCase(), e.id])),
      pending: new Set(active.filter(e => e.pending).map(e => e.code.toUpperCase())),
      retired: new Set(elements.filter(e => !e.active).map(e => e.code.toUpperCase())),
      subs: new Map(active.map(e => [e.code.toUpperCase(), new Set(e.subs.map(x => x.code.toUpperCase()))])),
    }
  }

  /** Parse + validate the file and keep it as a STAGED batch (nothing counts until post). */
  async stage(kind: CostKind, file: { originalname: string; buffer: Buffer }, uid: number) {
    const { rows, errors, warnings } = parseCostWorkbook(file.buffer, await this.lookups())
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
        rows: rows as unknown as Prisma.InputJsonValue,
        errors: [...errors, ...warnings.map(w => ({ ...w, level: 'warn' }))] as unknown as Prisma.InputJsonValue,
        create_uid: uid,
      },
      select: BATCH_LIST_SELECT,
    })
    return {
      ...batch, total_amount: Number(batch.total_amount), duplicate_of: duplicate,
      errors: errors.slice(0, 200), warnings: warnings.map(w => w.message).slice(0, 200),
    }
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
      if (b.kind === 'CCENTER') {
        const cc = b.rows as unknown as StagedCostCenterRow[]
        await tx.cost_center_line.createMany({
          data: cc.map(r => ({
            batch_id: id, cost_center: r.cost_center, period: r.period, source: r.source, account_code: r.account_code,
            element_id: r.element_id, activity_code: r.activity_code, project_id: r.project_id, work_center: r.work_center,
            amount: r.amount, line_count: r.line_count,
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
      // A batch staged before the account-code migration may still point at a retired element.
      const ids = [...new Set(rows.map(r => r.element_id))]
      const retired = ids.length ? await tx.cost_element.findMany({ where: { id: { in: ids }, active: false }, select: { code: true } }) : []
      if (retired.length) {
        throw new BadRequestException(`batch ${id} ใช้ cost element ที่เลิกใช้แล้ว (${retired.map(e => e.code).join(', ')}) — อัปโหลดไฟล์ใหม่`)
      }
      // Staged before the account migration: gl_account still 'ACC.56521' → posting would break the gl = element code rule.
      if (rows.some(r => /^\s*ACC\./i.test(r.gl_account ?? ''))) {
        throw new BadRequestException(`batch ${id} ถูก stage ก่อนปรับระบบเป็นรหัสบัญชี (gl_account ยังเป็น "ACC.…") — กรุณา stage ไฟล์ใหม่อีกครั้งแล้วค่อย post`)
      }
      await tx.cost_line.createMany({
        data: rows.map(r => ({
          batch_id: id, project_id: r.project_id, zone_id: r.zone_id, element_id: r.element_id, period: r.period,
          description: r.description, qty: r.qty, uom: r.uom, amount: r.amount,
          gl_account: r.gl_account, sub_code: r.sub_code ?? null, source_doc: r.source_doc, remark: r.remark,
        })),
      })
    })
    return this.getBatch(id)
  }

  /** STAGED → discarded, POSTED → taken out of every report. Lines stay for audit. */
  async revert(id: number, uid: number) {
    // A batch pinned by a project's current FROZEN V1 can't be reverted (unfreeze first).
    // ponytail: check-then-flip, a freeze landing in between is not locked out, upgrade = SELECT … FOR UPDATE in one tx
    const pinnedBy = [...(await this.currentV1({ batch_id: id })).values()].filter(v => v.status === 'FROZEN' && v.batch_id === id)
    if (pinnedBy.length) throw new ConflictException(`batch ${id} เป็นงบ V1 ที่ตรึงไว้ — ยกเลิกการตรึงก่อนย้อน batch`)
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

  /** Supply-chain "Material Progress" workbook → STAGED PURCHASE batch for the chosen project. */
  async stageMaterialProgress(file: { originalname: string; buffer: Buffer }, projectCode: string, uid: number) {
    const accounts = new Set((await this.prisma.cost_element.findMany({ where: { active: true, pending: false }, select: { code: true } })).map(e => e.code))
    return this.stagePurchase(file, projectCode, uid, code => parseMaterialProgress(file.buffer, file.originalname, code, accounts))
  }

  /** Oracle budget-control export (PR + PO) → STAGED PURCHASE batch for the chosen project; the summary rides on the response. */
  async stageOracleBudget(file: { originalname: string; buffer: Buffer }, projectCode: string, uid: number) {
    let summary: OracleSummary | undefined
    const out = await this.stagePurchase(file, projectCode, uid, code => {
      const p = parseOracleBudget(file.buffer, code)
      summary = p.summary
      return p
    })
    return { ...out, summary }
  }

  /**
   * Shared PURCHASE staging: resolve project + cost elements, build the batch, flag duplicates.
   * Blocking parser errors still create the batch (visible to the user) but post() refuses it.
   */
  private async stagePurchase(
    file: { originalname: string; buffer: Buffer },
    projectCode: string,
    uid: number,
    parse: (code: string) => { rows: (Omit<ParsedCostRow, 'project_id' | 'element_id' | 'zone_id' | 'zone_code'>)[]; errors: { row: number; message: string }[]; warnings: string[] },
  ) {
    const code = projectCode.trim().toUpperCase()
    const project = await this.prisma.project.findFirst({
      where: { project_code: { equals: code, mode: 'insensitive' } }, select: { id: true, project_code: true },
    })
    if (!project) throw new NotFoundException(`ไม่พบโครงการ ${code}`)
    const parsed = parse(project.project_code)
    const errors = [...parsed.errors]
    const elements = new Map(
      (await this.prisma.cost_element.findMany({ where: { active: true }, select: { id: true, code: true } }))
        .map(e => [e.code.toUpperCase(), e.id]),
    )
    const rows: ParsedCostRow[] = []
    const unknown = new Map<string, { row: number; n: number }>()
    for (const r of parsed.rows) {
      const elementId = elements.get(r.element_code.toUpperCase())
      if (elementId === undefined) {
        const u = unknown.get(r.element_code) ?? { row: r.row, n: 0 }
        u.n++
        unknown.set(r.element_code, u)
        continue
      }
      rows.push({ ...r, project_id: project.id, element_id: elementId, zone_id: null, zone_code: null })
    }
    for (const [acct, u] of unknown) {
      errors.push({ row: u.row, message: `เพิ่มบัญชี ${acct || '(ว่าง)'} ใน cost element ก่อนนำเข้า (${u.n} รายการ)` })
    }
    const warnings = parsed.warnings.map(message => ({ row: 0, message, level: 'warn' }))
    const checksum = createHash('sha256').update(file.buffer).digest('hex')
    const duplicate = await this.prisma.cost_import_batch.findFirst({
      where: { checksum, status: { in: ['STAGED', 'POSTED'] } }, select: { id: true, status: true },
    })
    const stagedRows = errors.length ? [] : rows
    const batch = await this.prisma.cost_import_batch.create({
      data: {
        kind: 'PURCHASE', file_name: file.originalname.slice(0, 255), checksum,
        row_count: stagedRows.length, error_count: errors.length,
        total_amount: round2(stagedRows.reduce((s, r) => s + r.amount, 0)),
        rows: stagedRows as unknown as Prisma.InputJsonValue,
        errors: [...errors, ...warnings] as unknown as Prisma.InputJsonValue,
        create_uid: uid,
      },
      select: BATCH_LIST_SELECT,
    })
    return {
      ...batch, total_amount: Number(batch.total_amount), duplicate_of: duplicate,
      errors: errors.slice(0, 200), warnings: parsed.warnings.slice(0, 200),
    }
  }

  /**
   * Oracle cost-center export (e.g. CC811) → STAGED CCENTER batch of aggregated rows (cost_center_line on post).
   * Accounts that are not cost elements still load (element_id null) with one warning; an Activity Code that is a
   * project code gets project_id. Bad date / amount rows block (no rows staged); zero rows → unpostable.
   */
  async stageCostCenter(file: { originalname: string; buffer: Buffer }, costCenter: string, uid: number) {
    const parsed = parseOracleCostCenter(file.buffer, costCenter)
    const [elements, projects] = await Promise.all([
      this.prisma.cost_element.findMany({ where: { active: true }, select: { id: true, code: true } }),
      this.prisma.project.findMany({ select: { id: true, project_code: true } }),
    ])
    const elementOf = new Map(elements.map(e => [e.code, e.id]))
    const projectOf = new Map(projects.map(p => [p.project_code.toUpperCase(), p.id]))
    const rows: StagedCostCenterRow[] = parsed.rows.map(r => ({
      ...r, element_id: elementOf.get(r.account_code) ?? null,
      project_id: r.activity_code ? projectOf.get(r.activity_code.toUpperCase()) ?? null : null,
    }))
    const unknown = [...new Set(rows.filter(r => r.element_id == null).map(r => r.account_code))].sort()
    const warnings = [...parsed.warnings]
    if (unknown.length) {
      warnings.unshift(`บัญชีที่ยังไม่มีใน cost element ${unknown.length} บัญชี: ${unknown.join(', ')} — นำเข้าได้ แสดงตามเลขบัญชี`)
    }
    const errors = parsed.errors
    const stagedRows = errors.length ? [] : rows
    const checksum = createHash('sha256').update(file.buffer).digest('hex')
    const duplicate = await this.prisma.cost_import_batch.findFirst({
      where: { checksum, status: { in: ['STAGED', 'POSTED'] } }, select: { id: true, status: true },
    })
    const batch = await this.prisma.cost_import_batch.create({
      data: {
        kind: 'CCENTER', file_name: file.originalname.slice(0, 255), checksum,
        row_count: stagedRows.length, error_count: errors.length,
        total_amount: round2(stagedRows.filter(r => r.source === 'BUDGET').reduce((t, r) => t + r.amount, 0)),
        rows: stagedRows as unknown as Prisma.InputJsonValue,
        errors: [...errors, ...warnings.map(message => ({ row: 0, message, level: 'warn' }))] as unknown as Prisma.InputJsonValue,
        create_uid: uid,
      },
      select: BATCH_LIST_SELECT,
    })
    const summary: CostCenterSummary = parsed.summary
    return {
      ...batch, total_amount: Number(batch.total_amount), duplicate_of: duplicate,
      errors: errors.slice(0, 200), warnings: warnings.slice(0, 200), summary,
    }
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

  /** Plates that count: per (project, plate_id), the latest POSTED USAGE batch. No projectId = every project. */
  async projectPlates(projectId?: number): Promise<CountingPlate[]> {
    const rows = await this.prisma.material_usage.findMany({
      where: { ...(projectId != null ? { project_id: projectId } : {}), batch: { status: 'POSTED' } },
      orderBy: { batch_id: 'desc' },
    })
    const seen = new Set<string>()
    const out: CountingPlate[] = []
    for (const r of rows) {
      const key = `${r.project_id}|${r.plate_id}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({
        project_id: r.project_id, batch_id: r.batch_id,
        label: r.label, lot: r.lot, period: r.period, quality: r.quality,
        thickness_mm: r.thickness_mm == null ? null : Number(r.thickness_mm),
        plate_kg: Number(r.plate_kg), gross_kg: Number(r.gross_kg), net_kg: Number(r.net_kg),
        scrap_kg: Number(r.scrap_kg), loss_kg: Number(r.loss_kg),
      })
    }
    return out
  }

  /** THB/kg of plate in the project's counting BUDGET batch — the same one the rollup counts (MAT-PLT lines that carry kg). */
  // ponytail: one average price for every grade (stainless 304 is far dearer), upgrade = price per grade/thickness from cost_rate or the cost sheet
  async budgetPlatePrice(projectId: number, budgetBatchId: number | null): Promise<number | null> {
    if (budgetBatchId == null) return null
    const lines = await this.prisma.cost_line.findMany({
      where: { project_id: projectId, batch_id: budgetBatchId, element: { code: PLATE_ELEMENT } },
      select: { qty: true, uom: true, amount: true },
    })
    let kg = 0
    let thb = 0
    for (const l of lines) {
      if (!l.qty || !/^(kg|กก)/i.test(l.uom ?? '')) continue
      kg += Number(l.qty)
      thb += Number(l.amount)
    }
    return kg > 0 ? thb / kg : null
  }

  /** Output rows that count: per (project, period), the latest POSTED OUTPUT batch that has rows for it. No projectId = every project. */
  async projectOutput(projectId?: number): Promise<CountingOutputLine[]> {
    const rows = await this.prisma.production_output.findMany({
      where: { ...(projectId != null ? { project_id: projectId } : {}), batch: { status: 'POSTED' } },
      select: { project_id: true, period: true, lot: true, process: true, pcs: true, kg: true, batch: { select: { id: true, posted_at: true } } },
    })
    const latest = new Map<string, { id: number; t: number }>()
    const key = (r: { project_id: number; period: string }) => `${r.project_id}|${r.period}`
    for (const r of rows) {
      const t = r.batch.posted_at?.getTime() ?? 0
      const cur = latest.get(key(r))
      if (!cur || t > cur.t || (t === cur.t && r.batch.id > cur.id)) latest.set(key(r), { id: r.batch.id, t })
    }
    return rows
      .filter(r => latest.get(key(r))?.id === r.batch.id)
      .map(r => ({
        project_id: r.project_id, batch_id: r.batch.id,
        period: r.period, lot: r.lot, process: r.process, pcs: Number(r.pcs), kg: Number(r.kg),
      }))
  }

  // ── Reports ────────────────────────────────────────────────────────────

  /** Current V1 row per project (append-only table: highest id wins), for projects matching `where`. */
  async currentV1(where: Prisma.cost_versionWhereInput = {}) {
    const rows = await this.prisma.cost_version.findMany({ where: { code: 'V1', ...where }, orderBy: { id: 'desc' } })
    const ids = [...new Set(rows.map(r => r.project_id))]
    // Rows matching `where` may not be the latest of their project — re-read the latest per project.
    const latest = where.batch_id === undefined ? rows : await this.prisma.cost_version.findMany({
      where: { code: 'V1', project_id: { in: ids } }, orderBy: { id: 'desc' },
    })
    const out = new Map<number, (typeof rows)[number]>()
    for (const r of latest) if (!out.has(r.project_id)) out.set(r.project_id, r)
    return out
  }

  /** project_id → BUDGET batch pinned by its current FROZEN V1. */
  private async pins(projectId?: number): Promise<Map<number, number>> {
    const cur = await this.currentV1(projectId ? { project_id: projectId } : {})
    return new Map([...cur].filter(([, v]) => v.status === 'FROZEN' && v.batch_id != null).map(([p, v]) => [p, v.batch_id!]))
  }

  async postedRollup(projectId?: number) {
    const where: Prisma.cost_lineWhereInput = { batch: { status: 'POSTED' }, ...(projectId ? { project_id: projectId } : {}) }
    const [groups, batches, elements, pinned] = await Promise.all([
      this.prisma.cost_line.groupBy({ by: ['batch_id', 'project_id', 'element_id'], where, _sum: { amount: true } }),
      this.prisma.cost_import_batch.findMany({ where: { status: 'POSTED' }, select: { id: true, kind: true, posted_at: true } }),
      this.prisma.cost_element.findMany({ orderBy: [{ seq: 'asc' }, { code: 'asc' }] }),
      this.pins(projectId),
    ])
    const lineGroups: LineGroup[] = groups.map(g => ({
      batch_id: g.batch_id, project_id: g.project_id, element_id: g.element_id, amount: Number(g._sum.amount ?? 0),
    }))
    return {
      tree: rollup(lineGroups, batches as BatchInfo[], pinned), counting: countingBatches(lineGroups, batches as BatchInfo[], pinned),
      lineGroups, batches: batches as BatchInfo[], elements, pinned,
    }
  }

  async weightKg(projectIds: number[]): Promise<Map<number, number>> {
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

  /** Σ ACTUAL per project / element / period over the posted ACTUAL batches (revenue left out). */
  async actualPeriodGroups(batches: BatchInfo[], revenueIds: number[], projectId?: number) {
    const ids = batches.filter(b => b.kind === 'ACTUAL').map(b => b.id)
    if (!ids.length) return []
    const groups = await this.prisma.cost_line.groupBy({
      by: ['project_id', 'element_id', 'period'], _sum: { amount: true },
      where: { batch_id: { in: ids }, element_id: { notIn: revenueIds }, ...(projectId ? { project_id: projectId } : {}) },
    })
    return groups.map(g => ({ project_id: g.project_id, element_id: g.element_id, period: g.period, amount: Number(g._sum.amount ?? 0) }))
  }

  /** One row per project that has any posted cost. */
  async projects() {
    const { tree, elements, batches } = await this.postedRollup()
    const ids = [...tree.keys()]
    const revenueIds = elements.filter(e => e.category === REVENUE).map(e => e.id)
    const [projects, kg, periods] = await Promise.all([
      this.prisma.project.findMany({ where: { id: { in: ids } }, select: { id: true, project_code: true, name: true, state: true } }),
      this.weightKg(ids),
      this.actualPeriodGroups(batches, revenueIds),
    ])
    const periodsOf = new Map<number, PeriodGroup[]>()
    for (const g of periods) {
      if (!periodsOf.has(g.project_id)) periodsOf.set(g.project_id, [])
      periodsOf.get(g.project_id)!.push(g)
    }
    return projects
      .map(p => ({ ...p, ...summarize(tree.get(p.id), elements, kg.get(p.id) ?? 0, periodsOf.get(p.id)) }))
      .sort((a, b) => a.project_code.localeCompare(b.project_code))
  }

  async projectDetail(code: string, basis?: string, planLossPct = DEFAULT_PLATE_LOSS_PCT) {
    const project = await this.prisma.project.findUnique({ where: { project_code: code }, select: { id: true, project_code: true, name: true, state: true } })
    if (!project) throw new NotFoundException(`ไม่พบโครงการ ${code}`)
    const { tree, batches, lineGroups, elements, counting } = await this.postedRollup(project.id)
    const perEl = tree.get(project.id)
    const kg = (await this.weightKg([project.id])).get(project.id) ?? 0
    const revenueIds = elements.filter(e => e.category === REVENUE).map(e => e.id)
    const mine = counting.get(project.id)
    const [periods, subGroups, groups, subs] = await Promise.all([
      this.actualPeriodGroups(batches, revenueIds, project.id),
      mine?.size
        ? this.prisma.cost_line.groupBy({ by: ['batch_id', 'element_id', 'sub_code'], where: { project_id: project.id, batch_id: { in: [...mine] } }, _sum: { amount: true } })
        : Promise.resolve([]),
      this.prisma.cost_group.findMany({ orderBy: [{ seq: 'asc' }, { code: 'asc' }] }),
      this.prisma.cost_element_sub.findMany({ orderBy: [{ seq: 'asc' }, { code: 'asc' }], select: { element_id: true, code: true, name: true, group_code: true } }),
    ])
    const grouped = groupTotals({
      lines: subGroups.map(g => ({ batch_id: g.batch_id, element_id: g.element_id, sub_code: g.sub_code ?? null, amount: Number(g._sum.amount ?? 0) })),
      kindOf: new Map(batches.map(b => [b.id, b.kind])), counting: mine, elements, groups, subs,
    })
    const groupRef = new Map(groups.map(g => [g.code, g]))

    const byElement = elements
      .filter(e => perEl?.has(e.id))
      .map(e => {
        const t = perEl!.get(e.id)!
        const g = e.group_code ? groupRef.get(e.group_code) : undefined
        return {
          element_id: e.id, code: e.code, name: e.name, category: e.category, is_erection: e.is_erection,
          group_code: e.group_code ?? null, group_name: g?.name ?? null, rollup: g?.rollup ?? null, pending: e.pending ?? false,
          estimate: round2(t.ESTIMATE), budget: round2(t.BUDGET), actual: round2(t.ACTUAL), purchase: round2(t.PURCHASE),
          variance: round2(t.ACTUAL - t.BUDGET), actual_periods: actualPeriods(periods, e.id),
          subs: grouped.subsOf(e.id),
        }
      })

    // Actual by zone and by month (ACTUAL batches only — never PURCHASE; revenue left out).
    const actualBatchIds = batches.filter(b => b.kind === 'ACTUAL').map(b => b.id)
    const costWhere: Prisma.cost_lineWhereInput = {
      project_id: project.id, batch_id: { in: actualBatchIds }, element_id: { notIn: revenueIds },
    }
    const [zoneGroups, zones] = await Promise.all([
      this.prisma.cost_line.groupBy({ by: ['zone_id'], where: costWhere, _sum: { amount: true } }),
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

    const byPeriod = new Map<string, number>()
    for (const g of periods) byPeriod.set(g.period, (byPeriod.get(g.period) ?? 0) + g.amount)
    const actualByPeriod = [...byPeriod].sort(([a], [b]) => a.localeCompare(b)).map(([period, actual]) => ({ period, actual: round2(actual) }))
    const output = allocateByOutput(await this.projectOutput(project.id), actualByPeriod, basis)
    const [plates, platePrice] = await Promise.all([
      this.projectPlates(project.id),
      this.budgetPlatePrice(project.id, CostsService.budgetBatchOf(counting.get(project.id), batches)),
    ])

    return {
      project,
      summary: summarize(perEl, elements, kg, periods),
      labour: labourGroups(perEl, elements),
      output,
      plate_usage: summarizePlateUsage(plates, planLossPct, platePrice),
      by_element: byElement,
      by_group: grouped.byGroup,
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

  // ── Cost versions: V1 freeze, V3 (BOM plate), V4 vs V1 / V3 ─────────────

  static budgetBatchOf(counting: Set<number> | undefined, batches: BatchInfo[]): number | null {
    return batches.find(b => b.kind === 'BUDGET' && counting?.has(b.id))?.id ?? null
  }

  private async projectByCode(code: string) {
    const project = await this.prisma.project.findUnique({ where: { project_code: code }, select: { id: true, project_code: true, name: true, state: true } })
    if (!project) throw new NotFoundException(`ไม่พบโครงการ ${code}`)
    return project
  }

  /** ACTIVE plate links of real BOM uploads (placeholder / pre-shop dispatches left out). */
  async bomPlate(projectId: number) {
    const links = await this.prisma.bom_assembly_part.findMany({
      where: {
        assembly: { status: 'ACTIVE', dispatch: { project_id: projectId, source: 'BOM_UPLOAD' } },
        part: { status: 'ACTIVE', profile: { startsWith: 'PL', mode: 'insensitive' } },
      },
      select: {
        qty: true,
        assembly: { select: { qty: true, dispatch: { select: { zone_id: true } } } },
        part: { select: { id: true, part_mark: true, profile: true, weight_kg: true } },
      },
    })
    return bomPlateNet(links.map(l => ({
      part_id: l.part.id, part_mark: l.part.part_mark, profile: l.part.profile,
      weight_kg: l.part.weight_kg == null ? null : Number(l.part.weight_kg),
      link_qty: Number(l.qty), asm_qty: l.assembly.qty as unknown as number, zone_id: l.assembly.dispatch.zone_id,
    })), effectiveQty)
  }

  async versions(code: string, planLossPct = DEFAULT_PLATE_LOSS_PCT) {
    const project = await this.projectByCode(code)
    const { batches, elements, counting } = await this.postedRollup(project.id)
    const mine = counting.get(project.id) ?? new Set<number>()
    const budgetId = CostsService.budgetBatchOf(mine, batches)
    const kindOf = new Map(batches.map(b => [b.id, b.kind]))
    const revenueIds = elements.filter(e => e.category === REVENUE).map(e => e.id)
    const [lines, zoneGroups, zones, bom, plates, cur, history] = await Promise.all([
      this.prisma.cost_line.findMany({
        where: { project_id: project.id, batch_id: { in: [...mine] } },
        select: { batch_id: true, element_id: true, qty: true, uom: true, amount: true },
      }),
      this.prisma.cost_line.groupBy({
        by: ['zone_id'], _sum: { amount: true },
        where: { project_id: project.id, batch_id: { in: [...mine].filter(id => kindOf.get(id) === 'ACTUAL') }, element_id: { notIn: revenueIds } },
      }),
      this.prisma.project_zone.findMany({ where: { project_id: project.id }, select: { id: true, code: true, label: true } }),
      this.bomPlate(project.id),
      this.projectPlates(project.id),
      this.currentV1({ project_id: project.id }).then(m => m.get(project.id) ?? null),
      this.prisma.cost_version.findMany({ where: { project_id: project.id, code: 'V1' }, orderBy: { id: 'desc' } }),
    ])
    const vLines: VersionLine[] = lines
      .filter(l => kindOf.get(l.batch_id) === 'BUDGET' || kindOf.get(l.batch_id) === 'ACTUAL')
      .map(l => ({
        kind: kindOf.get(l.batch_id) as 'BUDGET' | 'ACTUAL', element_id: l.element_id,
        qty: l.qty == null ? null : Number(l.qty), uom: l.uom, amount: Number(l.amount),
      }))
    const nested = plates.reduce((t, p) => ({ net_kg: t.net_kg + p.net_kg, gross_kg: t.gross_kg + p.gross_kg, plates: t.plates + 1 }), { net_kg: 0, gross_kg: 0, plates: 0 })
    const calc = computeVersions({
      elements, lines: vLines, hasBudget: budgetId != null, planLossPct, bom, nested,
      actualByZone: zoneGroups.map(g => ({ zone_id: g.zone_id, amount: Number(g._sum.amount ?? 0) })), zones,
    })
    const frozen = cur?.status === 'FROZEN' ? cur : null
    return {
      project,
      v1: {
        status: frozen ? 'FROZEN' : budgetId == null ? 'NONE' : 'OPEN',
        batch_id: frozen ? frozen.batch_id : budgetId,
        pin_lost: frozen != null && frozen.batch_id !== budgetId, // the pinned batch no longer counts (e.g. reverted)
        total_amount: frozen?.total_amount != null ? Number(frozen.total_amount) : calc.totals.v1,
        frozen_at: frozen?.create_date ?? null,
        frozen_by: frozen?.create_uid ?? null,
        note: cur?.note ?? null,
        history: history.map(h => ({
          status: h.status, batch_id: h.batch_id, total_amount: h.total_amount == null ? null : Number(h.total_amount),
          note: h.note, create_uid: h.create_uid, create_date: h.create_date,
        })),
      },
      ...calc,
    }
  }

  /** Pin the project's current counting BUDGET batch as V1. */
  // ponytail: no lock between two concurrent freezes (both would pin the same batch), upgrade = advisory lock per project
  async freezeV1(code: string, note: string | undefined, uid: number) {
    const project = await this.projectByCode(code)
    const cur = (await this.currentV1({ project_id: project.id })).get(project.id)
    if (cur?.status === 'FROZEN') throw new ConflictException(`V1 ของ ${code} ตรึงไว้แล้ว (batch ${cur.batch_id})`)
    const { tree, batches, elements, counting } = await this.postedRollup(project.id)
    const batchId = CostsService.budgetBatchOf(counting.get(project.id), batches)
    if (batchId == null) throw new BadRequestException(`${code} ยังไม่มีงบ (BUDGET) ที่ post แล้ว`)
    const total = summarize(tree.get(project.id), elements, 0).budget_cost
    const row = await this.prisma.cost_version.create({
      data: { project_id: project.id, code: 'V1', status: 'FROZEN', batch_id: batchId, total_amount: total, note: note?.trim() || null, create_uid: uid },
    })
    return { ...row, total_amount: Number(row.total_amount) }
  }

  async unfreezeV1(code: string, note: string, uid: number) {
    const project = await this.projectByCode(code)
    if (!note?.trim()) throw new BadRequestException('ต้องระบุเหตุผลที่ยกเลิกการตรึง')
    const cur = (await this.currentV1({ project_id: project.id })).get(project.id)
    if (cur?.status !== 'FROZEN') throw new ConflictException(`V1 ของ ${code} ไม่ได้ตรึงอยู่`)
    const row = await this.prisma.cost_version.create({
      data: { project_id: project.id, code: 'V1', status: 'OPEN', batch_id: null, total_amount: null, note: note.trim(), create_uid: uid },
    })
    return { ...row, total_amount: null }
  }

  // ═══ Standard-rate register (cost_rate) — self-contained block ═══════════════════════════
  // One row per rate version. value/uom/basis of an existing row are never updated: a change is
  // a new version (DRAFT) and only approve() moves a row forward. Rates feed no cost number yet.

  listRates() {
    return this.prisma.cost_rate.findMany({ orderBy: [{ rate_code: 'asc' }, { version: 'desc' }] })
      .then(rows => rows.map(r => ({ ...r, value: Number(r.value) })))
  }

  /** Insert version n+1 (DRAFT) for every rate whose content changed; nothing is inserted if any row is bad. */
  async importRates(file: { originalname: string; buffer: Buffer }, uid: number) {
    const { rows, errors } = parseRateRegister(file.buffer)
    if (errors.length) return { inserted: 0, unchanged: 0, errors }
    // ponytail: no stage/post step for the ~56 rows, upgrade = route through cost_import_batch
    return this.prisma.$transaction(async tx => {
      const latest = new Map<string, { version: number } & Record<string, unknown>>()
      for (const r of await tx.cost_rate.findMany({ where: { rate_code: { in: rows.map(x => x.rate_code) } }, orderBy: { version: 'asc' } })) {
        latest.set(r.rate_code, r as never) // ascending → last write is the highest version
      }
      let inserted = 0
      for (const r of rows) {
        const cur = latest.get(r.rate_code)
        if (cur && !CostsService.rateChanged(cur, r)) continue
        await tx.cost_rate.create({
          data: {
            rate_code: r.rate_code, version: (cur?.version ?? 0) + 1, product_type: r.product_type, process: r.process,
            workcenter: r.workcenter, rate_type: r.rate_type, uom: r.uom, value: r.value.toFixed(6), basis: r.basis,
            source_period: r.source_period, source_ref: r.source_ref, sample_size: r.sample_size, file_version: r.file_version,
            effective_from: new Date(`${r.effective_from}T00:00:00Z`), status: 'DRAFT', change_note: r.change_note, changed_uid: uid,
          },
        })
        inserted++
      }
      return { inserted, unchanged: rows.length - inserted, errors: [] }
    }).catch((e: unknown) => {
      // Two imports racing on the same rate_code + version hit the unique key — report it, not a 500.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException('มีการนำเข้าอัตราพร้อมกัน — ลองนำเข้าใหม่อีกครั้ง')
      }
      throw e
    })
  }

  private static rateChanged(cur: Record<string, unknown>, r: RateRow): boolean {
    const n = (v: unknown) => (v == null ? null : String(v))
    return Number(cur.value).toFixed(6) !== r.value.toFixed(6)
      || cur.uom !== r.uom || cur.basis !== r.basis || cur.rate_type !== r.rate_type
      || cur.product_type !== r.product_type || cur.process !== r.process
      || n(cur.workcenter) !== r.workcenter || n(cur.source_period) !== r.source_period || n(cur.source_ref) !== r.source_ref
      || (cur.effective_from instanceof Date ? cur.effective_from.toISOString().slice(0, 10) : n(cur.effective_from)) !== r.effective_from
  }

  /**
   * DRAFT → APPROVED in one transaction: retire the previously approved version (effective_to = day before the new
   * effective_from) and any older DRAFTs of the same rate. Only the highest version may be approved, and its
   * effective_from must be after the approved one's. The rate_code rows are locked first so two approvals serialise.
   */
  async approveRate(id: number, uid: number) {
    return this.prisma.$transaction(async tx => {
      const row = await tx.cost_rate.findUnique({ where: { id } })
      if (!row) throw new NotFoundException('ไม่พบอัตรานี้')
      await tx.$queryRaw`SELECT id FROM cost_rate WHERE rate_code = ${row.rate_code} FOR UPDATE`
      const family = await tx.cost_rate.findMany({ where: { rate_code: row.rate_code } })
      const self = family.find(r => r.id === id) ?? row
      if (self.status !== 'DRAFT') throw new ConflictException('อนุมัติได้เฉพาะอัตราที่เป็น DRAFT')
      if (family.some(r => r.version > self.version)) {
        throw new ConflictException(`${self.rate_code} v${self.version} ไม่ใช่ฉบับล่าสุด — อนุมัติได้เฉพาะฉบับล่าสุด`)
      }
      const approved = family.find(r => r.status === 'APPROVED')
      if (approved && self.effective_from.getTime() <= approved.effective_from.getTime()) {
        throw new ConflictException(`วันที่มีผลของ v${self.version} ต้องหลังวันที่มีผลของ v${approved.version} ที่อนุมัติอยู่`)
      }
      const flipped = await tx.cost_rate.updateMany({
        where: { id, status: 'DRAFT' },
        data: { status: 'APPROVED', approved_uid: uid, approved_at: new Date() },
      })
      if (flipped.count === 0) throw new ConflictException('อนุมัติได้เฉพาะอัตราที่เป็น DRAFT')
      await tx.cost_rate.updateMany({
        where: { rate_code: self.rate_code, status: 'APPROVED', id: { not: id } },
        data: { status: 'RETIRED', effective_to: new Date(self.effective_from.getTime() - 86_400_000) },
      })
      // Older drafts never took effect — retire them without an end date.
      await tx.cost_rate.updateMany({
        where: { rate_code: self.rate_code, status: 'DRAFT', id: { not: id } },
        data: { status: 'RETIRED', effective_to: null },
      })
      const out = await tx.cost_rate.findUniqueOrThrow({ where: { id } })
      return { ...out, value: Number(out.value) }
    })
  }
  // ═══ end rate register block ═════════════════════════════════════════════════════════════
}
