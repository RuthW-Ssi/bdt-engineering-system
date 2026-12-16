import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { createHash } from 'crypto'
import { PrismaService } from '../../prisma/prisma.service'
import { hasPermission } from '../../common/permissions/permission-map'
import type { JwtPayload } from '../auth/auth.service'
import {
  ALL_PERIOD, BLOCKING_FLAGS, CalcCapacity, CalcDecision, CalcLine, CapRate, capacityTon, compareTotals, computeScenario, monthRange,
  presetPct, scenarioTotals,
} from './capacity-calc'
import { autoSuggest, mergeSuggestion } from './auto-suggest'
import { effectiveRates, missingRates, prefillCapacity } from './cap-rates'
import { DEFAULT_SHEET, fileThbPerTon, parseSalesPlan } from './sales-plan-parser'
import { round3, stripMoney } from './money-fields'
import {
  AutoSuggestDto, CapacityRowDto, CreateDemandLineDto, CreateScenarioDto, CreateVendorDto, PutDecisionsDto, UpdateDemandLineDto,
  UpdateScenarioDto, UpdateVendorDto,
} from './dto/capacity-planning.dto'

// Capacity Planning service (plan §4.7, §5). Rules every write follows: the scenario must be DRAFT (409, checked under a
// row lock), ids in the body must belong to the scenario in the path (404), each change writes cutting_plan_change.
// Change-log rows use entity CAP_SCN / CAP_LINE / CAP_CAP / CAP_DEC with entity_id = the SCENARIO id and field
// "<object id>.<column>", so a scenario's history stays queryable after lines / decisions are deleted.

type Tx = Prisma.TransactionClient
type Db = PrismaService | Tx
type Log = { entity: string; field: string; old_value: unknown; new_value: unknown }
const MONEY_PERMISSION = { module: 'costs', action: 'view' } as const
const n = (v: unknown): number | null => (v == null ? null : Number(v))
const today = () => new Date(new Date().toISOString().slice(0, 10))
const s = (v: unknown) => (v == null ? null : typeof v === 'object' ? JSON.stringify(v) : String(v))

@Injectable()
export class CapacityPlanningService {
  constructor(private readonly prisma: PrismaService) {}

  // ── response edge: money fields only with costs:view, rounding to 3 decimals ─────────────────
  async out<T>(user: JwtPayload, v: T): Promise<T> {
    const money = await hasPermission(this.prisma, user.sub, user.role, MONEY_PERMISSION.module, MONEY_PERMISSION.action)
    const r = round3(v)
    return money ? r : stripMoney(r)
  }

  private async log(db: Db, uid: number, scenarioId: number, rows: Log[]) {
    const data = rows
      .filter(r => s(r.old_value) !== s(r.new_value))
      .map(r => ({ entity: r.entity, entity_id: scenarioId, field: r.field.slice(0, 40), old_value: s(r.old_value), new_value: s(r.new_value), changed_by_uid: uid }))
    if (data.length) await db.cutting_plan_change.createMany({ data })
  }
  private diff(entity: string, id: number | string, before: Record<string, unknown> | null, after: Record<string, unknown>): Log[] {
    return Object.entries(after).filter(([, v]) => v !== undefined).map(([k, v]) => ({
      entity, field: `${id}.${k}`, old_value: before ? (before[k] instanceof Prisma.Decimal ? Number(before[k]) : before[k]) : null, new_value: v,
    }))
  }

  // Lock the scenario row; 404 / 409 unless DRAFT.
  private async lockDraft(tx: Tx, id: number) {
    const rows = await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM cap_scenario WHERE id = ${id} FOR UPDATE`
    if (!rows.length) throw new NotFoundException('ไม่พบ scenario')
    if (rows[0].status !== 'DRAFT') throw new ConflictException({ code: 'SCENARIO_READ_ONLY', message: `scenario เป็น ${rows[0].status} — แก้ได้เฉพาะ DRAFT (คัดลอกเป็นฉบับใหม่แทน)` })
  }
  private async scenarioOr404(id: number, db: Db = this.prisma) {
    const sc = await db.cap_scenario.findUnique({ where: { id } })
    if (!sc) throw new NotFoundException('ไม่พบ scenario')
    return sc
  }

  // ── reference data ───────────────────────────────────────────────────────────────────────────
  stages() {
    return this.prisma.cap_stage.findMany({ where: { active: true }, orderBy: { seq: 'asc' } })
  }
  private async liveRates(asOf: Date, db: Db = this.prisma): Promise<CapRate[]> {
    const rows = await db.cost_rate.findMany({
      where: { rate_code: { startsWith: 'CAP-' }, status: { in: ['APPROVED', 'RETIRED'] }, effective_from: { lte: asOf } },
    })
    return effectiveRates(rows, asOf)
  }
  async params(asOf?: string) {
    const d = asOf ? new Date(asOf) : today()
    const [rates, stages] = await Promise.all([this.liveRates(d), this.stages()])
    return { as_of: d.toISOString().slice(0, 10), rates, missing: missingRates(rates, stages.map(x => x.code)) }
  }

  async vendors() {
    const v = await this.prisma.cap_vendor.findMany({ orderBy: { code: 'asc' } })
    return v.map(x => ({ ...x, capacity_ton_month: n(x.capacity_ton_month) }))
  }
  private checkVendorCapacity(cap: number | null | undefined, basis: string | null | undefined, src: string | null | undefined) {
    if (cap != null && (!basis || !src)) throw new BadRequestException('ใส่ capacity ของผู้รับจ้างต้องระบุ basis และ source_ref')
  }
  async createVendor(dto: CreateVendorDto) {
    this.checkVendorCapacity(dto.capacity_ton_month, dto.basis, dto.source_ref)
    if (await this.prisma.cap_vendor.findUnique({ where: { code: dto.code } })) throw new ConflictException(`มีรหัสผู้รับจ้าง ${dto.code} แล้ว`)
    if (dto.partner_id && !(await this.prisma.res_partner.findUnique({ where: { id: dto.partner_id } }))) throw new NotFoundException('ไม่พบ partner')
    return this.prisma.cap_vendor.create({ data: dto })
  }
  async updateVendor(id: number, dto: UpdateVendorDto) {
    const v = await this.prisma.cap_vendor.findUnique({ where: { id } })
    if (!v) throw new NotFoundException('ไม่พบผู้รับจ้าง')
    this.checkVendorCapacity(
      dto.capacity_ton_month !== undefined ? dto.capacity_ton_month : n(v.capacity_ton_month),
      dto.basis !== undefined ? dto.basis : v.basis, dto.source_ref !== undefined ? dto.source_ref : v.source_ref,
    )
    if (dto.partner_id && !(await this.prisma.res_partner.findUnique({ where: { id: dto.partner_id } }))) throw new NotFoundException('ไม่พบ partner')
    return this.prisma.cap_vendor.update({ where: { id }, data: dto })
  }

  // ── calculation context ──────────────────────────────────────────────────────────────────────
  // A non-DRAFT scenario with a snapshot is computed with the rates frozen at approve / archive, so later rate
  // approvals never move the master plan (its lines / capacity / decisions are read-only already).
  async context(id: number, db: Db = this.prisma) {
    const sc = await this.scenarioOr404(id, db)
    const [stages, lines, capacity, decisions] = await Promise.all([
      db.cap_stage.findMany({ where: { active: true }, orderBy: { seq: 'asc' } }),
      db.cap_demand_line.findMany({ where: { scenario_id: id }, orderBy: [{ line_no: 'asc' }, { id: 'asc' }] }),
      db.cap_capacity.findMany({ where: { scenario_id: id }, orderBy: [{ stage_id: 'asc' }, { period: 'asc' }] }),
      db.cap_decision.findMany({ where: { line: { scenario_id: id } }, orderBy: [{ line_id: 'asc' }, { stage_id: 'asc' }, { period: 'asc' }] }),
    ])
    const snap = sc.result_snapshot as { rates?: CapRate[] } | null
    const frozen = sc.status !== 'DRAFT' && Array.isArray(snap?.rates)
    const rates = frozen ? (snap!.rates as CapRate[]) : await this.liveRates(sc.rate_as_of, db)
    const calcLines: CalcLine[] = lines.map(l => ({
      id: l.id, line_no: l.line_no, product_type: l.product_type, stage_profile: l.stage_profile, firmness: l.firmness,
      tons_total: n(l.tons_total), value_mb_total: n(l.value_mb_total), value_mb_plan: n(l.value_mb_plan), gp_pct: n(l.gp_pct),
      tons_plan: n(l.tons_plan), tons_basis: l.tons_basis, monthly_revenue: (l.monthly_revenue ?? {}) as Record<string, number>,
      priority_rank: l.priority_rank,
    }))
    const calcCap: CalcCapacity[] = capacity.map(c => ({
      stage_id: c.stage_id, period: c.period, method: c.method, rate_kg_h: n(c.rate_kg_h), machines: n(c.machines), shifts: n(c.shifts),
      hours_per_shift: n(c.hours_per_shift), work_days: n(c.work_days), utilization: n(c.utilization), direct_ton: n(c.direct_ton),
    }))
    const calcDec: CalcDecision[] = decisions.map(d => ({
      line_id: d.line_id, stage_id: d.stage_id, period: d.period, inhouse_pct: Number(d.inhouse_pct), vendor_id: d.vendor_id, origin: d.origin,
    }))
    const calc = computeScenario(sc, stages, calcLines, calcCap, calcDec, rates)
    return { sc, stages, lines, capacity, decisions, rates, frozen, calcLines, calcCap, calcDec, calc }
  }

  private approveCheck(ctx: Awaited<ReturnType<CapacityPlanningService['context']>>) {
    const blockers = ctx.calc.lines.flatMap(l => l.flags.filter(f => (BLOCKING_FLAGS as readonly string[]).includes(f)).map(flag => ({ line_id: l.id, line_no: l.line_no, flag })))
    for (const c of ctx.capacity) if (!c.basis || !c.source_ref?.trim()) blockers.push({ line_id: 0, line_no: 0, flag: `CAPACITY_NO_SOURCE:${c.id}` })
    const overloaded = ctx.calc.stages.map(st => ({ code: st.code, months: ctx.calc.months.filter(m => st.months[m].overload) })).filter(x => x.months.length)
    return { can_approve: !blockers.length, blockers, overloaded }
  }

  private header(ctx: Awaited<ReturnType<CapacityPlanningService['context']>>) {
    const { result_snapshot, ...sc } = ctx.sc
    return {
      ...sc, rate_as_of: sc.rate_as_of.toISOString().slice(0, 10), has_snapshot: result_snapshot != null, rates_frozen: ctx.frozen,
      months: ctx.calc.months, tail_month_incomplete: ctx.calc.tail_month_incomplete, totals: scenarioTotals(ctx.calc),
      missing_rates: missingRates(ctx.rates, ctx.stages.map(x => x.code)),
      approve_check: sc.status === 'DRAFT' ? this.approveCheck(ctx) : null,
    }
  }

  // ── scenarios ────────────────────────────────────────────────────────────────────────────────
  async listScenarios(plant?: string, year?: number) {
    const list = await this.prisma.cap_scenario.findMany({
      where: { ...(plant ? { plant } : {}), ...(year ? { year } : {}) }, orderBy: [{ plant: 'asc' }, { year: 'desc' }, { version: 'desc' }], select: { id: true },
    })
    const out: Array<Record<string, unknown>> = []
    for (const { id } of list) {
      const ctx = await this.context(id)
      const t = scenarioTotals(ctx.calc)
      const fit = t.stages.find(x => x.code === 'FIT_WELD')
      const { result_snapshot, ...sc } = ctx.sc
      out.push({
        ...sc, rate_as_of: sc.rate_as_of.toISOString().slice(0, 10), is_master: sc.status === 'APPROVED', line_count: ctx.lines.length,
        total_tons: t.total_tons, fit_inhouse: fit?.inhouse ?? null, fit_outsourced: fit?.outsourced ?? null,
        overloaded_months: Object.fromEntries(t.stages.map(x => [x.code, x.overloaded_months])), flags: t.flags,
      })
    }
    return out
  }

  async getScenario(id: number) {
    return this.header(await this.context(id))
  }

  private async nextVersion(tx: Tx, plant: string, year: number) {
    await tx.$queryRaw`SELECT id FROM cap_scenario WHERE plant = ${plant} AND year = ${year} FOR UPDATE`
    const max = await tx.cap_scenario.aggregate({ where: { plant, year }, _max: { version: true } })
    return (max._max.version ?? 0) + 1
  }
  private checkPeriod(from: string, to: string) {
    if (from > to) throw new BadRequestException('period_from ต้องไม่หลัง period_to')
    if (monthRange(from, to).length > 36) throw new BadRequestException('ช่วงแผนยาวได้ไม่เกิน 36 เดือน')
  }

  async createScenario(dto: CreateScenarioDto, uid: number) {
    const plant = dto.plant ?? 'BIF'
    const period_from = dto.period_from ?? `${dto.year - 1}-12`
    const period_to = dto.period_to ?? `${dto.year}-12`
    this.checkPeriod(period_from, period_to)
    const rate_as_of = dto.rate_as_of ? new Date(dto.rate_as_of) : today()
    const id = await this.prisma.$transaction(async tx => {
      const version = await this.nextVersion(tx, plant, dto.year)
      const sc = await tx.cap_scenario.create({
        data: {
          plant, year: dto.year, version, name: dto.name, description: dto.description ?? null, period_from, period_to,
          prod_offset_months: dto.prod_offset_months ?? 1, priority_rule: dto.priority_rule ?? 'GP_DESC', rate_as_of, create_uid: uid, write_uid: uid,
        },
      })
      if (dto.prefill_capacity) {
        const stages = await tx.cap_stage.findMany({ where: { active: true } })
        const rows = prefillCapacity(stages, await this.liveRates(rate_as_of, tx))
        if (rows.length) await tx.cap_capacity.createMany({ data: rows.map(r => ({ ...r, scenario_id: sc.id, write_uid: uid })) })
      }
      await this.log(tx, uid, sc.id, [{ entity: 'CAP_SCN', field: `${sc.id}.created`, old_value: null, new_value: `${plant} ${dto.year} v${version}` }])
      return sc.id
    })
    return this.getScenario(id)
  }

  async updateScenario(id: number, dto: UpdateScenarioDto, uid: number) {
    await this.prisma.$transaction(async tx => {
      await this.lockDraft(tx, id)
      const before = await tx.cap_scenario.findUniqueOrThrow({ where: { id } })
      const from = dto.period_from ?? before.period_from
      const to = dto.period_to ?? before.period_to
      this.checkPeriod(from, to)
      const data = { ...dto, ...(dto.rate_as_of ? { rate_as_of: new Date(dto.rate_as_of) } : {}) }
      await tx.cap_scenario.update({ where: { id }, data: { ...data, write_uid: uid } })
      await this.log(tx, uid, id, this.diff('CAP_SCN', id, { ...before, rate_as_of: before.rate_as_of.toISOString().slice(0, 10) }, { ...dto }))
    })
    return this.getScenario(id)
  }

  async deleteScenario(id: number, uid: number) {
    await this.prisma.$transaction(async tx => {
      await this.lockDraft(tx, id)
      await tx.cap_scenario.delete({ where: { id } })
      await this.log(tx, uid, id, [{ entity: 'CAP_SCN', field: `${id}.deleted`, old_value: 'DRAFT', new_value: 'DELETED' }])
    })
    return { id, deleted: true }
  }

  // Deep copy (lines, capacity, decisions) → next version, DRAFT. Any status can be copied (that is how an approved plan changes).
  async copyScenario(id: number, uid: number, name?: string) {
    const newId = await this.prisma.$transaction(async tx => {
      const src = await this.scenarioOr404(id, tx)
      const version = await this.nextVersion(tx, src.plant, src.year)
      const sc = await tx.cap_scenario.create({
        data: {
          plant: src.plant, year: src.year, version, name: name ?? `${src.name} (copy)`.slice(0, 120), description: src.description,
          period_from: src.period_from, period_to: src.period_to, prod_offset_months: src.prod_offset_months, priority_rule: src.priority_rule,
          rate_as_of: src.rate_as_of, copied_from_id: src.id, source_file: src.source_file, source_sheet: src.source_sheet,
          source_checksum: src.source_checksum, imported_at: src.imported_at, create_uid: uid, write_uid: uid,
        },
      })
      const lines = await tx.cap_demand_line.findMany({ where: { scenario_id: id }, include: { decisions: true }, orderBy: { id: 'asc' } })
      for (const { id: _old, decisions, scenario_id: _s, write_date: _w, ...l } of lines) {
        const nl = await tx.cap_demand_line.create({ data: { ...l, monthly_revenue: l.monthly_revenue as Prisma.InputJsonValue, scenario_id: sc.id, write_uid: uid } })
        if (decisions.length) {
          await tx.cap_decision.createMany({ data: decisions.map(({ id: _d, line_id: _l, write_date: _wd, ...d }) => ({ ...d, line_id: nl.id, write_uid: uid })) })
        }
      }
      const caps = await tx.cap_capacity.findMany({ where: { scenario_id: id } })
      if (caps.length) await tx.cap_capacity.createMany({ data: caps.map(({ id: _c, scenario_id: _s, write_date: _w, ...c }) => ({ ...c, scenario_id: sc.id, write_uid: uid })) })
      await this.log(tx, uid, sc.id, [{ entity: 'CAP_SCN', field: `${sc.id}.copied_from`, old_value: null, new_value: id }])
      return sc.id
    })
    return this.getScenario(newId)
  }

  // §4.7 approve: blocked by NO_TONS / NO_PHASING / NO_SHARE or a capacity row without source; overload does not block.
  // One transaction with the plant-year family locked: snapshot, previous APPROVED → SUPERSEDED, this → APPROVED.
  async approve(id: number, uid: number) {
    await this.prisma.$transaction(async tx => {
      const sc = await this.scenarioOr404(id, tx)
      await tx.$queryRaw`SELECT id FROM cap_scenario WHERE plant = ${sc.plant} AND year = ${sc.year} FOR UPDATE`
      await this.lockDraft(tx, id)
      const ctx = await this.context(id, tx)
      const check = this.approveCheck(ctx)
      if (!check.can_approve) throw new ConflictException({ code: 'APPROVE_BLOCKED', message: 'ยังอนุมัติไม่ได้', blockers: check.blockers })
      await tx.cap_scenario.updateMany({ where: { plant: sc.plant, year: sc.year, status: 'APPROVED' }, data: { status: 'SUPERSEDED', write_uid: uid } })
      await tx.cap_scenario.update({
        where: { id },
        data: { status: 'APPROVED', approved_uid: uid, approved_at: new Date(), write_uid: uid, result_snapshot: this.snapshot(ctx) },
      })
      await this.log(tx, uid, id, [{ entity: 'CAP_SCN', field: `${id}.status`, old_value: 'DRAFT', new_value: 'APPROVED' }])
    })
    return this.getScenario(id)
  }

  async archive(id: number, uid: number) {
    await this.prisma.$transaction(async tx => {
      const rows = await tx.$queryRaw<Array<{ status: string }>>`SELECT status FROM cap_scenario WHERE id = ${id} FOR UPDATE`
      if (!rows.length) throw new NotFoundException('ไม่พบ scenario')
      if (rows[0].status === 'ARCHIVED') throw new ConflictException('scenario ถูกเก็บถาวรแล้ว')
      const ctx = await this.context(id, tx)
      await tx.cap_scenario.update({
        where: { id }, data: { status: 'ARCHIVED', write_uid: uid, ...(ctx.sc.result_snapshot == null ? { result_snapshot: this.snapshot(ctx) } : {}) },
      })
      await this.log(tx, uid, id, [{ entity: 'CAP_SCN', field: `${id}.status`, old_value: rows[0].status, new_value: 'ARCHIVED' }])
    })
    return this.getScenario(id)
  }

  private snapshot(ctx: Awaited<ReturnType<CapacityPlanningService['context']>>): Prisma.InputJsonValue {
    return round3({
      taken_at: new Date().toISOString(), rate_as_of: ctx.sc.rate_as_of.toISOString().slice(0, 10), rates: ctx.rates,
      totals: scenarioTotals(ctx.calc), months: ctx.calc.months,
      load: ctx.calc.stages.map(st => ({ code: st.code, months: st.months })),
    }) as unknown as Prisma.InputJsonValue
  }

  // ── demand ───────────────────────────────────────────────────────────────────────────────────
  private lineView(ctx: Awaited<ReturnType<CapacityPlanningService['context']>>) {
    return ctx.lines.map(l => {
      const c = ctx.calc.lines.find(x => x.id === l.id)!
      return {
        id: l.id, line_no: l.line_no, origin: l.origin, project_id: l.project_id, name: l.name, customer_name: l.customer_name,
        product_type: l.product_type, stage_profile: l.stage_profile, firmness: l.firmness, tons_total: n(l.tons_total),
        value_mb_total: n(l.value_mb_total), value_mb_plan: n(l.value_mb_plan), gp_pct: n(l.gp_pct), monthly_revenue: l.monthly_revenue,
        priority_rank: l.priority_rank, note: l.note, tons_plan: c.tons_plan, tons_basis: c.tons_basis, tons_source: c.tons_source,
        thb_per_ton: c.thb_per_ton, flags: c.flags, prod: c.prod, label: c.label,
        load: Object.fromEntries(Object.entries(c.stages).map(([k, v]) => [k, v.load])),
      }
    })
  }
  async demand(id: number) {
    const ctx = await this.context(id)
    return { scenario_id: id, status: ctx.sc.status, months: ctx.calc.months, tail_month_incomplete: ctx.calc.tail_month_incomplete, lines: this.lineView(ctx) }
  }

  private checkRevenue(rev: Record<string, unknown> | undefined) {
    if (rev === undefined) return
    const bad = Object.entries(rev).filter(([k, v]) => !/^\d{4}-(0[1-9]|1[0-2])$/.test(k) || typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e9)
    if (bad.length || Object.keys(rev).length > 60) throw new BadRequestException('monthly_revenue ต้องเป็น {"YYYY-MM": MB ≥ 0}')
  }
  private async checkProject(projectId: number | null | undefined) {
    if (projectId && !(await this.prisma.project.findUnique({ where: { id: projectId }, select: { id: true } }))) throw new NotFoundException('ไม่พบโครงการ')
  }

  async createLine(scenarioId: number, dto: CreateDemandLineDto, uid: number) {
    this.checkRevenue(dto.monthly_revenue)
    await this.checkProject(dto.project_id)
    if (dto.tons_plan != null && !dto.note) throw new BadRequestException('ใส่ตันเองต้องมีหมายเหตุ (note)')
    return this.prisma.$transaction(async tx => {
      await this.lockDraft(tx, scenarioId)
      const max = await tx.cap_demand_line.aggregate({ where: { scenario_id: scenarioId }, _max: { line_no: true } })
      const { tons_plan, monthly_revenue, ...rest } = dto
      const line = await tx.cap_demand_line.create({
        data: {
          ...rest, scenario_id: scenarioId, line_no: (max._max.line_no ?? 0) + 1, origin: 'MANUAL', stage_profile: dto.stage_profile ?? dto.product_type,
          firmness: dto.firmness ?? ((dto.tons_total ?? 0) > 0 ? 'FIRM' : 'TARGET'), monthly_revenue: monthly_revenue ?? {},
          tons_plan: tons_plan ?? null, tons_basis: tons_plan != null ? 'MANUAL' : null, write_uid: uid,
        },
      })
      await this.log(tx, uid, scenarioId, [{ entity: 'CAP_LINE', field: `${line.id}.created`, old_value: null, new_value: line.name }])
      return line
    })
  }

  private async lineOr404(lineId: number, db: Db = this.prisma) {
    const l = await db.cap_demand_line.findUnique({ where: { id: lineId } })
    if (!l) throw new NotFoundException('ไม่พบรายการความต้องการ')
    return l
  }

  async updateLine(lineId: number, dto: UpdateDemandLineDto, uid: number) {
    this.checkRevenue(dto.monthly_revenue)
    await this.checkProject(dto.project_id)
    return this.prisma.$transaction(async tx => {
      const pre = await this.lineOr404(lineId, tx)
      await this.lockDraft(tx, pre.scenario_id)
      const before = await this.lineOr404(lineId, tx)
      const { tons_plan, monthly_revenue, ...rest } = dto
      const data: Prisma.cap_demand_lineUpdateInput = { ...rest, write_uid: uid }
      if (monthly_revenue !== undefined) data.monthly_revenue = monthly_revenue
      if (tons_plan !== undefined) {
        // §4.1 rule 4: a manual tonnage needs a note; null goes back to the computed basis
        if (tons_plan !== null && !(dto.note ?? before.note)) throw new BadRequestException('ใส่ตันเองต้องมีหมายเหตุ (note)')
        data.tons_plan = tons_plan
        data.tons_basis = tons_plan === null ? null : 'MANUAL'
      }
      const after = await tx.cap_demand_line.update({ where: { id: lineId }, data })
      await this.log(tx, uid, before.scenario_id, this.diff('CAP_LINE', lineId, before, { ...rest, monthly_revenue, tons_plan }))
      return after
    })
  }

  async deleteLine(lineId: number, uid: number) {
    return this.prisma.$transaction(async tx => {
      const l = await this.lineOr404(lineId, tx)
      await this.lockDraft(tx, l.scenario_id)
      await tx.cap_demand_line.delete({ where: { id: lineId } })
      await this.log(tx, uid, l.scenario_id, [{ entity: 'CAP_LINE', field: `${lineId}.deleted`, old_value: l.name, new_value: null }])
      return { id: lineId, deleted: true }
    })
  }

  // Dry-run returns parsed lines, row errors and computed tons; commit replaces origin=IMPORT lines (MANUAL lines kept),
  // re-attaching decisions and planner fields (stage profile, rank, project, note) of replaced lines by line_no.
  async importDemand(id: number, file: { originalname: string; buffer: Buffer }, sheet: string | undefined, dryRun: boolean, uid: number) {
    const sheetName = sheet ?? DEFAULT_SHEET
    const ctx = await this.context(id)
    if (ctx.sc.status !== 'DRAFT') throw new ConflictException({ code: 'SCENARIO_READ_ONLY', message: 'นำเข้าได้เฉพาะ scenario ที่เป็น DRAFT' })
    const parsed = parseSalesPlan(file.buffer, sheetName)
    const checksum = createHash('sha256').update(file.buffer).digest('hex')
    const old = new Map(ctx.lines.filter(l => l.origin === 'IMPORT').map(l => [l.line_no, l]))
    const newLines = parsed.lines.map(p => {
      const o = old.get(p.line_no)
      return { ...p, stage_profile: o?.stage_profile ?? p.product_type, priority_rank: o?.priority_rank ?? null, project_id: o?.project_id ?? null, note: o?.note ?? null }
    })
    if (dryRun) {
      const preview = computeScenario(ctx.sc, ctx.stages,
        newLines.map((l, i) => ({ ...l, id: -(i + 1), tons_plan: null, tons_basis: null })), ctx.calcCap, [], ctx.rates)
      return {
        dry_run: true, file: file.originalname, sheet: sheetName, checksum, header_row: parsed.header_row, months: parsed.months,
        errors: parsed.errors, warnings: parsed.warnings, file_thb_per_ton: fileThbPerTon(parsed.lines),
        replaces: old.size, kept_manual: ctx.lines.length - old.size,
        lines: newLines.map((l, i) => {
          const c = preview.lines[i]
          return { ...l, tons_plan: c.tons_plan, tons_basis: c.tons_basis, tons_source: c.tons_source, thb_per_ton: c.thb_per_ton, flags: c.flags }
        }),
        total_tons: preview.lines.reduce((a, l) => a + (l.tons_plan ?? 0), 0),
      }
    }
    if (parsed.errors.length) throw new BadRequestException({ code: 'IMPORT_ERRORS', message: 'ไฟล์มีข้อผิดพลาด — ไม่ได้นำเข้า', errors: parsed.errors })
    await this.prisma.$transaction(async tx => {
      await this.lockDraft(tx, id)
      const oldDec = await tx.cap_decision.findMany({ where: { line: { scenario_id: id, origin: 'IMPORT' } }, include: { line: { select: { line_no: true } } } })
      await tx.cap_demand_line.deleteMany({ where: { scenario_id: id, origin: 'IMPORT' } })
      for (const l of newLines) {
        const created = await tx.cap_demand_line.create({
          data: {
            scenario_id: id, line_no: l.line_no, origin: 'IMPORT', name: l.name, customer_name: l.customer_name, product_type: l.product_type,
            stage_profile: l.stage_profile, firmness: l.firmness, tons_total: l.tons_total, value_mb_total: l.value_mb_total,
            value_mb_plan: l.value_mb_plan, gp_pct: l.gp_pct, monthly_revenue: l.monthly_revenue, priority_rank: l.priority_rank,
            project_id: l.project_id, note: l.note, write_uid: uid,
          },
        })
        const decs = oldDec.filter(d => d.line.line_no === l.line_no)
        if (decs.length) {
          await tx.cap_decision.createMany({
            data: decs.map(d => ({ line_id: created.id, stage_id: d.stage_id, period: d.period, inhouse_pct: d.inhouse_pct, vendor_id: d.vendor_id, origin: d.origin, note: d.note, write_uid: uid })),
          })
        }
      }
      await tx.cap_scenario.update({
        where: { id },
        data: { source_file: file.originalname.slice(0, 255), source_sheet: sheetName, source_checksum: checksum, imported_at: new Date(), write_uid: uid },
      })
      await this.log(tx, uid, id, [{ entity: 'CAP_SCN', field: `${id}.demand_import`, old_value: `${old.size} lines`, new_value: `${newLines.length} lines from ${file.originalname} (${checksum.slice(0, 12)})` }])
    })
    return { dry_run: false, imported: newLines.length, warnings: parsed.warnings, ...(await this.demand(id)) }
  }

  // ── capacity ─────────────────────────────────────────────────────────────────────────────────
  async capacityRows(id: number) {
    const ctx = await this.context(id)
    const used = ctx.rates.filter(r => ['THROUGHPUT', 'UTILIZATION', 'MACHINES', 'MAX_CAPACITY', 'HOURS_PER_SHIFT', 'WORK_DAYS'].includes(r.rate_type))
    return {
      scenario_id: id, status: ctx.sc.status,
      rows: ctx.calcCap.map((c, i) => {
        const raw = ctx.capacity[i]
        const ton_month = capacityTon(c)
        const stage = ctx.stages.find(x => x.id === c.stage_id)
        return { id: raw.id, ...c, stage_code: stage?.code ?? null, basis: raw.basis, source_ref: raw.source_ref, note: raw.note, ton_month, ton_year: ton_month != null && c.period === ALL_PERIOD ? ton_month * 12 : null }
      }),
      stages_without_capacity: ctx.stages.filter(st => !ctx.capacity.some(c => c.stage_id === st.id)).map(st => st.code),
      rates_in_use: used, missing_rates: missingRates(ctx.rates, ctx.stages.map(x => x.code)),
    }
  }

  async putCapacity(id: number, rows: CapacityRowDto[], uid: number) {
    await this.prisma.$transaction(async tx => {
      await this.lockDraft(tx, id)
      const sc = await tx.cap_scenario.findUniqueOrThrow({ where: { id } })
      const stageIds = new Set((await tx.cap_stage.findMany({ select: { id: true } })).map(x => x.id))
      const logs: Log[] = []
      for (const r of rows) {
        const period = r.period ?? ALL_PERIOD
        if (!stageIds.has(r.stage_id)) throw new NotFoundException(`ไม่พบขั้นตอน ${r.stage_id}`)
        if (period !== ALL_PERIOD && (period < sc.period_from || period > sc.period_to)) throw new BadRequestException(`เดือน ${period} อยู่นอกช่วงแผน`)
        const key = { scenario_id_stage_id_period: { scenario_id: id, stage_id: r.stage_id, period } }
        const before = await tx.cap_capacity.findUnique({ where: key })
        if (r.remove) {
          if (before) { await tx.cap_capacity.delete({ where: key }); logs.push({ entity: 'CAP_CAP', field: `${before.id}.deleted`, old_value: `${r.stage_id}/${period}`, new_value: null }) }
          continue
        }
        if (!r.basis || !r.source_ref?.trim()) throw new BadRequestException('capacity ทุกแถวต้องมี basis และ source_ref')
        const rate = r.method === 'RATE'
        const data = {
          method: r.method, rate_kg_h: rate ? r.rate_kg_h! : null, machines: rate ? r.machines! : null, shifts: rate ? r.shifts! : null,
          hours_per_shift: rate ? r.hours_per_shift! : null, work_days: rate ? r.work_days! : null, utilization: rate ? r.utilization! : null,
          direct_ton: rate ? null : r.direct_ton!, basis: r.basis, source_ref: r.source_ref.trim(), note: r.note ?? null, write_uid: uid,
        }
        const saved = await tx.cap_capacity.upsert({ where: key, create: { ...data, scenario_id: id, stage_id: r.stage_id, period }, update: data })
        const { write_uid: _w, ...logged } = data
        logs.push(...this.diff('CAP_CAP', saved.id, before, logged))
      }
      await this.log(tx, uid, id, logs)
    })
    return this.capacityRows(id)
  }

  // ── load / decisions / outsource ─────────────────────────────────────────────────────────────
  async load(id: number, department?: string) {
    const ctx = await this.context(id)
    const codes = new Set(ctx.stages.filter(st => !department || st.department === department).map(st => st.code))
    const totals = scenarioTotals(ctx.calc)
    return {
      scenario_id: id, status: ctx.sc.status, months: ctx.calc.months, tail_month_incomplete: ctx.calc.tail_month_incomplete,
      stages: ctx.calc.stages.filter(st => codes.has(st.code)).map(st => ({
        ...st, ...ctx.stages.find(x => x.id === st.stage_id)!, stage_id: st.stage_id, totals: totals.stages.find(t => t.code === st.code),
      })),
      total_tons: totals.total_tons, outsourced_by_vendor: totals.outsourced_by_vendor,
      bottleneck: [...totals.stages].filter(t => t.utilization != null && codes.has(t.code)).sort((a, b) => b.utilization! - a.utilization!)[0]?.code ?? null,
    }
  }

  async decisions(id: number, withMonths = false) {
    const ctx = await this.context(id)
    return {
      scenario_id: id, status: ctx.sc.status, months: ctx.calc.months,
      stages: ctx.stages.map(st => ({ id: st.id, code: st.code, name_th: st.name_th })),
      lines: ctx.calc.lines.map(cl => {
        const l = ctx.lines.find(x => x.id === cl.id)!
        return {
          line_id: cl.id, line_no: cl.line_no, name: l.name, firmness: cl.firmness, stage_profile: cl.stage_profile, tons_plan: cl.tons_plan,
          gp_pct: n(l.gp_pct), thb_per_ton: cl.thb_per_ton, priority_rank: l.priority_rank, label: cl.label, flags: cl.flags,
          cells: ctx.stages.map(st => {
            const ls = cl.stages[st.code]
            const rows = ctx.decisions.filter(d => d.line_id === cl.id && d.stage_id === st.id)
            const all = rows.find(d => d.period === ALL_PERIOD)
            return {
              stage_id: st.id, code: st.code, load: ls.load, inhouse: ls.inhouse, outsourced: ls.outsourced, inhouse_pct: ls.inhouse_pct,
              all_pct: all ? Number(all.inhouse_pct) : null, vendor_id: all?.vendor_id ?? rows.find(d => d.vendor_id)?.vendor_id ?? null,
              origin: rows.some(d => d.origin === 'MANUAL') ? 'MANUAL' : rows.length ? 'AUTO' : null, month_rows: rows.filter(d => d.period !== ALL_PERIOD).length,
              ...(withMonths ? { months: ls.months } : {}),
            }
          }),
        }
      }),
      footer: scenarioTotals(ctx.calc).stages,
    }
  }

  async putDecisions(id: number, dto: PutDecisionsDto, uid: number) {
    await this.prisma.$transaction(async tx => {
      await this.lockDraft(tx, id)
      const sc = await tx.cap_scenario.findUniqueOrThrow({ where: { id } })
      const lineIds = new Set((await tx.cap_demand_line.findMany({ where: { scenario_id: id }, select: { id: true } })).map(x => x.id))
      const stages = await tx.cap_stage.findMany({ where: { active: true } })
      const vendorIds = new Set((await tx.cap_vendor.findMany({ select: { id: true } })).map(x => x.id))
      const own = (lineId: number) => { if (!lineIds.has(lineId)) throw new NotFoundException(`รายการ ${lineId} ไม่อยู่ใน scenario นี้`) }
      const vend = (v?: number | null) => { if (v != null && !vendorIds.has(v)) throw new NotFoundException(`ไม่พบผู้รับจ้าง ${v}`) }
      const logs: Log[] = []
      const upsert = async (line_id: number, stage_id: number, period: string, inhouse_pct: number, vendor_id: number | null | undefined, note?: string) => {
        const key = { line_id_stage_id_period: { line_id, stage_id, period } }
        const before = await tx.cap_decision.findUnique({ where: key })
        const data = { inhouse_pct, vendor_id: vendor_id ?? null, origin: 'MANUAL', note: note ?? null, write_uid: uid }
        const saved = await tx.cap_decision.upsert({ where: key, create: { ...data, line_id, stage_id, period }, update: data })
        logs.push(...this.diff('CAP_DEC', saved.id, before, { line_id, stage_id, period, inhouse_pct, vendor_id: data.vendor_id, origin: 'MANUAL' }))
      }
      for (const p of dto.presets ?? []) {
        own(p.line_id); vend(p.vendor_id)
        for (const st of stages) {
          // a preset is a plan-wide choice: month rows of the pair are dropped so the 'ALL' row applies
          await tx.cap_decision.deleteMany({ where: { line_id: p.line_id, stage_id: st.id, period: { not: ALL_PERIOD } } })
          const pct = presetPct(p.preset, st.code)
          await upsert(p.line_id, st.id, ALL_PERIOD, pct, pct < 100 ? p.vendor_id : null, `preset ${p.preset}`)
        }
      }
      for (const r of dto.rows ?? []) {
        own(r.line_id); vend(r.vendor_id)
        if (!stages.some(st => st.id === r.stage_id)) throw new NotFoundException(`ไม่พบขั้นตอน ${r.stage_id}`)
        const period = r.period ?? ALL_PERIOD
        if (period !== ALL_PERIOD && (period < sc.period_from || period > sc.period_to)) throw new BadRequestException(`เดือน ${period} อยู่นอกช่วงแผน`)
        if (r.remove) {
          const gone = await tx.cap_decision.deleteMany({ where: { line_id: r.line_id, stage_id: r.stage_id, period } })
          if (gone.count) logs.push({ entity: 'CAP_DEC', field: `${r.line_id}:${r.stage_id}:${period}.deleted`, old_value: 'row', new_value: null })
          continue
        }
        // a manual plan-wide value replaces auto-suggested month rows of the pair (month rows beat 'ALL'); manual month rows stay
        if (period === ALL_PERIOD) await tx.cap_decision.deleteMany({ where: { line_id: r.line_id, stage_id: r.stage_id, origin: 'AUTO', period: { not: ALL_PERIOD } } })
        await upsert(r.line_id, r.stage_id, period, r.inhouse_pct, r.vendor_id, r.note)
      }
      await this.log(tx, uid, id, logs)
    })
    return this.decisions(id)
  }

  async autoSuggest(id: number, dto: AutoSuggestDto, dryRun: boolean, uid: number) {
    const keep = dto.keep_manual ?? true
    const run = async (db: Db) => {
      const ctx = await this.context(id, db)
      if (dto.stage_ids?.some(sid => !ctx.stages.some(st => st.id === sid))) throw new NotFoundException('ไม่พบขั้นตอนที่เลือก')
      const res = autoSuggest(ctx.calcLines, ctx.calc, ctx.calcDec, { stage_ids: dto.stage_ids, keep_manual: keep, priority_rule: ctx.sc.priority_rule })
      const after = computeScenario(ctx.sc, ctx.stages, ctx.calcLines, ctx.calcCap, mergeSuggestion(ctx.calcDec, res, keep), ctx.rates)
      return { ctx, res, before: scenarioTotals(ctx.calc), after: scenarioTotals(after) }
    }
    if (dryRun) {
      if ((await this.scenarioOr404(id)).status !== 'DRAFT') throw new ConflictException({ code: 'SCENARIO_READ_ONLY', message: 'แก้ได้เฉพาะ DRAFT' })
      const { res, before, after } = await run(this.prisma)
      return { dry_run: true, stage_ids: res.stage_ids, rows: res.rows, row_count: res.rows.length, before, after }
    }
    return this.prisma.$transaction(async tx => {
      await this.lockDraft(tx, id)
      const { res, before, after } = await run(tx)
      await tx.cap_decision.deleteMany({
        where: { line: { scenario_id: id }, stage_id: { in: res.stage_ids }, ...(keep ? { origin: 'AUTO' } : {}) },
      })
      if (res.rows.length) await tx.cap_decision.createMany({ data: res.rows.map(r => ({ ...r, write_uid: uid })) })
      await this.log(tx, uid, id, [{ entity: 'CAP_DEC', field: `${id}.auto_suggest`, old_value: null, new_value: { stage_ids: res.stage_ids, rows: res.rows.length, keep_manual: keep } }])
      return { dry_run: false, stage_ids: res.stage_ids, row_count: res.rows.length, before, after }
    }, { timeout: 30_000 })
  }

  async outsource(id: number, vendorId?: number) {
    const ctx = await this.context(id)
    const vendors = await this.vendors()
    const keys = vendorId ? [String(vendorId)] : ['none', ...vendors.map(v => String(v.id))]
    const rows = keys.map(k => {
      const v = vendors.find(x => String(x.id) === k) ?? null
      const stages = ctx.calc.stages.map(st => ({ code: st.code, months: Object.fromEntries(ctx.calc.months.map(m => [m, st.months[m].by_vendor[k] ?? 0])) }))
      // ponytail: vendor capacity is whole-piece t/month — compared with the vendor's largest stage that month; upgrade = vendor capacity per stage (later)
      const peak = Object.fromEntries(ctx.calc.months.map(m => [m, Math.max(0, ...stages.map(x => x.months[m]))]))
      const cap = v?.capacity_ton_month ?? null
      return {
        vendor_id: v?.id ?? null, code: v?.code ?? null, name: v?.name ?? 'ยังไม่ระบุผู้รับจ้าง', capacity_ton_month: cap, stages,
        total: stages.reduce((a, x) => a + Object.values(x.months).reduce((b, y) => b + y, 0), 0),
        over_capacity_months: cap == null ? [] : ctx.calc.months.filter(m => peak[m] > cap + 1e-9),
      }
    })
    return { scenario_id: id, months: ctx.calc.months, vendors: rows }
  }

  async compare(a: number, b: number) {
    const [ca, cb] = await Promise.all([this.context(a), this.context(b)])
    const ta = scenarioTotals(ca.calc); const tb = scenarioTotals(cb.calc)
    const nos = [...new Set([...ca.calc.lines, ...cb.calc.lines].map(l => l.line_no))].sort((x, y) => x - y)
    const name = (c: typeof ca, no: number) => c.lines.find(l => l.line_no === no)?.name ?? null
    return {
      a: { id: a, name: ca.sc.name, version: ca.sc.version, status: ca.sc.status, totals: ta },
      b: { id: b, name: cb.sc.name, version: cb.sc.version, status: cb.sc.status, totals: tb },
      diff: compareTotals(ta, tb),
      lines: nos.map(no => ({
        line_no: no, name: name(ca, no) ?? name(cb, no),
        label_a: ca.calc.lines.find(l => l.line_no === no)?.label ?? null, label_b: cb.calc.lines.find(l => l.line_no === no)?.label ?? null,
      })),
    }
  }

  async history(id: number) {
    await this.scenarioOr404(id)
    return this.prisma.cutting_plan_change.findMany({
      where: { entity: { in: ['CAP_SCN', 'CAP_LINE', 'CAP_CAP', 'CAP_DEC'] }, entity_id: id },
      orderBy: [{ changed_at: 'desc' }, { id: 'desc' }], take: 500,
      select: { id: true, entity: true, field: true, old_value: true, new_value: true, changed_at: true, changed_by: { select: { id: true, name: true } } },
    })
  }
}
