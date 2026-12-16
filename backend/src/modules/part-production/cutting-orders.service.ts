import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { logPpChanges, PP_ENTITY, PpChange } from './pp-history'
import { STOCK_MOVE_REASON, STOCK_REF, StockMoveInput, writeStockMoves } from './stock-moves'
import {
  CO_STATUS, coCode, defaultRemnants, fitCheck, LOCATION, PLATE_STATUS, plateCode, plateWeightKg, remnantSizeError,
  reserveDecision, RemnantSize, tagQty, THICK_TOL_MM, transitionError,
} from './co-rules'
import { CutCuttingOrderDto, GenerateCuttingOrdersDto, IssueCuttingOrderDto, QueryCuttingOrdersDto, ReserveCuttingOrderDto } from './dto/cutting-order.dto'
import { CapabilityService } from '../machine-capability/capability.service'
import { normTechnology } from '../machine-capability/capability-rules'
import type { JwtPayload } from '../auth/auth.service'

// Cutting Orders (plan §3): one CO per physical plate of a PLATE nesting. Every state change is a conditional
// updateMany inside one transaction with its history rows; a count of 0 means someone else changed it first → 409.

const PAGE_SIZE = 50
const CANDIDATE_LIMIT = 100

const NESTING_SELECT = {
  id: true, upload_id: true, cuttingplan_number: true, nc_file: true, quality: true, thick_mm: true, width_mm: true,
  length_mm: true, count: true, weight_kg: true, nesting_percent: true, technology: true,
} satisfies Prisma.cutting_plan_nestingSelect

const PLATE_SELECT = {
  id: true, source_plate_no: true, source_type: true, grade: true, thick_mm: true, width_mm: true, length_mm: true,
  weight_kg: true, heat_no: true, coil_no: true, production_lot: true, slab_heat_no: true, grn_ref: true, mill_cert_no: true, supplier: true,
  location: true, status: true, parent_plate_id: true, source_co_id: true,
} satisfies Prisma.pp_plateSelect

const MACHINE_SELECT = { id: true, code: true, name: true } satisfies Prisma.equipment_resourceSelect

const withCode = <T extends { id: number }>(co: T) => ({ code: coCode(co.id), ...co })
const plateOut = <T extends { id: number }>(p: T) => ({ code: plateCode(p.id), ...p })
const plateOrNull = <T extends { id: number }>(p: T | null) => (p ? plateOut(p) : null)

@Injectable()
export class CuttingOrdersService {
  constructor(private readonly prisma: PrismaService, private readonly capability: CapabilityService) {}

  async list(q: QueryCuttingOrdersDto) {
    const where: Prisma.pp_cutting_orderWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.upload_id || q.project_id
        ? { nesting: { upload: { ...(q.upload_id ? { id: q.upload_id } : {}), ...(q.project_id ? { project_id: q.project_id } : {}) } } }
        : {}),
    }
    const page = q.page ?? 1
    const [total, rows] = await Promise.all([
      this.prisma.pp_cutting_order.count({ where }),
      this.prisma.pp_cutting_order.findMany({
        where,
        orderBy: [{ nesting_id: 'asc' }, { seq: 'asc' }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        include: {
          nesting: { select: { ...NESTING_SELECT, upload: { select: { id: true, project: { select: { id: true, project_code: true } }, zone: { select: { id: true, code: true } } } } } },
          plate: { select: PLATE_SELECT },
          machine: { select: MACHINE_SELECT },
          _count: { select: { tags: true } },
        },
      }),
    ])
    // capability chip: ready / total configured machines per technology on this page, computed once per technology
    const techOf = (r: (typeof rows)[number]) => normTechnology(r.nesting.technology)
    const capability_by_technology = await this.capability.readinessByTechnology(rows.flatMap(r => techOf(r) ?? []))
    return {
      total, page, page_size: PAGE_SIZE, capability_by_technology,
      items: rows.map(r => ({ ...withCode(r), plate: plateOrNull(r.plate), capability_technology: techOf(r) })),
    }
  }

  async detail(id: number) {
    const co = await this.prisma.pp_cutting_order.findUnique({
      where: { id },
      include: {
        nesting: {
          select: {
            ...NESTING_SELECT,
            upload: { select: { id: true, file_id: true, project: { select: { id: true, project_code: true } }, zone: { select: { id: true, code: true } } } },
            remnants: { select: { id: true, plate_number: true, length_mm: true, width_mm: true, count: true } },
          },
        },
        plate: { select: PLATE_SELECT },
        machine: { select: MACHINE_SELECT },
        remnants: { select: PLATE_SELECT, orderBy: { id: 'asc' } },
        tags: {
          orderBy: { id: 'asc' },
          include: { order_part: { select: { id: true, drawing_part_no_version_no: true, tag_part: true, order_number: true, project_code: true, nested: true, length_mm: true, width_mm: true, weight_kg: true } } },
        },
      },
    })
    if (!co) throw new NotFoundException(`Cutting Order ${id} not found`)
    const history = await this.prisma.cutting_plan_change.findMany({
      where: { entity: PP_ENTITY.CO, entity_id: id },
      orderBy: { id: 'asc' },
      select: { id: true, field: true, old_value: true, new_value: true, changed_at: true, changed_by: { select: { id: true, login: true, name: true } } },
    })
    // capability_plan: before issue, which machines could cut it (PLAN context — never BLOCK, would-block reasons are
    // downgraded and the machine counts as not ready). Null once issued.
    const capability_plan = co.status === CO_STATUS.DRAFT || co.status === CO_STATUS.RESERVED
      ? await this.capability.machinesForJob(
        { nesting_id: co.nesting_id, technology: co.nesting.technology, thick_mm: co.nesting.thick_mm == null ? null : Number(co.nesting.thick_mm) }, null, 'PLAN')
        .then(({ can_override: _, ...plan }) => plan)
      : null
    // planned_remnants: what Cut done creates when no body is sent (one row per physical remnant of this plate) — the cut dialog prefill.
    return {
      ...withCode(co), plate: plateOrNull(co.plate), remnants: co.remnants.map(r => plateOut(r)),
      planned_remnants: defaultRemnants(co.nesting.remnants, co.nesting.count), history, capability_plan,
    }
  }

  /** Idempotent: creates the missing COs (count ?? 1 per nesting) and their tags; existing COs are left alone. */
  async generate(uid: number, dto: GenerateCuttingOrdersDto) {
    const upload = await this.prisma.cutting_plan_upload.findUnique({ where: { id: dto.upload_id }, select: { id: true, plan_type: true } })
    if (!upload) throw new NotFoundException(`Cutting plan upload ${dto.upload_id} not found`)
    if (upload.plan_type !== 'PLATE') throw new BadRequestException('Cutting Orders are made from PLATE cutting plans only')
    const nestings = await this.prisma.cutting_plan_nesting.findMany({
      where: { upload_id: upload.id, ...(dto.nesting_ids ? { id: { in: dto.nesting_ids } } : {}) },
      select: { id: true, count: true, order_parts: { select: { id: true, nested: true } } },
      orderBy: { id: 'asc' },
    })
    if (dto.nesting_ids) {
      const found = new Set(nestings.map(n => n.id))
      const missing = dto.nesting_ids.filter(i => !found.has(i))
      if (missing.length) throw new BadRequestException(`Nesting(s) ${missing.join(', ')} are not in upload ${upload.id}`)
    }
    const wanted = nestings.flatMap(n => Array.from({ length: Math.max(1, n.count ?? 1) }, (_, i) => ({ nesting_id: n.id, seq: i + 1, create_uid: uid })))
    const partsOf = new Map(nestings.map(n => [n.id, n.order_parts]))

    return this.prisma.$transaction(async tx => {
      // skipDuplicates on (nesting_id, seq): a second or concurrent generate only creates what is missing
      const created = wanted.length
        ? await tx.pp_cutting_order.createManyAndReturn({ data: wanted, skipDuplicates: true, select: { id: true, nesting_id: true, seq: true } })
        : []
      const tags = created.flatMap(co => (partsOf.get(co.nesting_id) ?? [])
        .filter(p => tagQty(p.nested) > 0)
        .map(p => ({ co_id: co.id, order_part_id: p.id, qty: tagQty(p.nested) })))
      const tagRes = tags.length ? await tx.pp_part_tag.createMany({ data: tags, skipDuplicates: true }) : { count: 0 }
      await logPpChanges(tx, uid, created.map(co => ({ entity: PP_ENTITY.CO, entityId: co.id, field: 'created', newValue: `nesting ${co.nesting_id} seq ${co.seq}` })))
      return { created: created.length, existing: wanted.length - created.length, tags_created: tagRes.count, created_ids: created.map(c => c.id) }
    })
  }

  /** AVAILABLE plates of the nesting's thickness, each with its fit problems; fitting first, remnants before new plates, smallest first. */
  async candidates(id: number) {
    const co = await this.prisma.pp_cutting_order.findUnique({ where: { id }, include: { nesting: { select: NESTING_SELECT } } })
    if (!co) throw new NotFoundException(`Cutting Order ${id} not found`)
    const t = co.nesting.thick_mm == null ? null : Number(co.nesting.thick_mm)
    const plates = t === null ? [] : await this.prisma.pp_plate.findMany({
      where: { status: PLATE_STATUS.AVAILABLE, thick_mm: { gte: t - THICK_TOL_MM, lte: t + THICK_TOL_MM } }, // no thickness → no candidate
      select: PLATE_SELECT,
    })
    const area = (p: { width_mm: Prisma.Decimal; length_mm: Prisma.Decimal }) => Number(p.width_mm) * Number(p.length_mm)
    const items = plates
      .map(p => ({ ...plateOut(p), problems: fitCheck(p, co.nesting) }))
      .sort((a, b) => Number(a.problems.length > 0) - Number(b.problems.length > 0)
        || Number(a.source_type !== 'REMNANT') - Number(b.source_type !== 'REMNANT')
        || area(a) - area(b) || a.id - b.id)
      .slice(0, CANDIDATE_LIMIT)
    return { co_id: id, thick_mm: t, items }
  }

  async reserve(uid: number, id: number, dto: ReserveCuttingOrderDto) {
    const co = await this.prisma.pp_cutting_order.findUnique({ where: { id }, include: { nesting: { select: NESTING_SELECT } } })
    if (!co) throw new NotFoundException(`Cutting Order ${id} not found`)
    const err = transitionError('reserve', co.status)
    if (err) throw new ConflictException(err)
    const plate = await this.prisma.pp_plate.findUnique({ where: { id: dto.plate_id }, select: PLATE_SELECT })
    if (!plate) throw new NotFoundException(`Plate ${dto.plate_id} not found`)
    if (plate.status !== PLATE_STATUS.AVAILABLE) throw new ConflictException(`Plate ${plateCode(plate.id)} is ${plate.status}, not AVAILABLE`)
    const problems = fitCheck(plate, co.nesting)
    const decision = reserveDecision(problems, dto.override_reason)
    if (!decision.ok) {
      // FIT_MISMATCH = only grade/size problems: the client may retry with an override reason. Thickness never gets the code.
      const overridable = problems.every(p => p.overridable)
      throw new BadRequestException({ message: decision.message, ...(overridable ? { code: 'FIT_MISMATCH' } : {}), problems })
    }

    try {
      await this.prisma.$transaction(async tx => {
        const p = await tx.pp_plate.updateMany({ where: {
            id: plate.id, status: PLATE_STATUS.AVAILABLE, // the values the fit check used — a concurrent edit gives 409
            thick_mm: plate.thick_mm, grade: plate.grade, width_mm: plate.width_mm, length_mm: plate.length_mm,
          },
          data: { status: PLATE_STATUS.RESERVED, write_uid: uid } })
        if (p.count === 0) throw new ConflictException(`Plate ${plateCode(plate.id)} was just taken by someone else`)
        const c = await tx.pp_cutting_order.updateMany({
          where: { id, status: CO_STATUS.DRAFT, plate_id: null },
          data: { status: CO_STATUS.RESERVED, plate_id: plate.id, override_reason: decision.override, reserved_uid: uid, reserved_at: new Date() },
        })
        if (c.count === 0) throw new ConflictException(`${coCode(id)} was just changed by someone else`)
        const changes: PpChange[] = [
          { entity: PP_ENTITY.CO, entityId: id, field: 'status', oldValue: CO_STATUS.DRAFT, newValue: CO_STATUS.RESERVED },
          { entity: PP_ENTITY.CO, entityId: id, field: 'plate_id', oldValue: null, newValue: plate.id },
          { entity: PP_ENTITY.PLATE, entityId: plate.id, field: 'status', oldValue: PLATE_STATUS.AVAILABLE, newValue: PLATE_STATUS.RESERVED },
        ]
        if (decision.override) changes.push({ entity: PP_ENTITY.CO, entityId: id, field: 'override_reason', oldValue: null, newValue: decision.override })
        await logPpChanges(tx, uid, changes)
      })
    } catch (e) {
      // backstop: plate_id is UNIQUE — two COs cannot hold one plate even if both conditional updates passed
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(`Plate ${plateCode(plate.id)} is already on another Cutting Order`)
      throw e
    }
    return this.detail(id)
  }

  /** RESERVED/ISSUED → DRAFT; the plate goes back to AVAILABLE at WH/Plate. */
  async release(uid: number, id: number) {
    const co = await this.prisma.pp_cutting_order.findUnique({ where: { id }, select: { id: true, status: true, plate_id: true, machine_id: true, qc_100: true, plate: { select: { status: true, location: true } } } })
    if (!co) throw new NotFoundException(`Cutting Order ${id} not found`)
    const err = transitionError('release', co.status)
    if (err) throw new ConflictException(err)
    const plateId = co.plate_id!
    const plateFrom = co.status === CO_STATUS.ISSUED ? PLATE_STATUS.ISSUED : PLATE_STATUS.RESERVED
    await this.prisma.$transaction(async tx => {
      const c = await tx.pp_cutting_order.updateMany({
        where: { id, status: co.status, plate_id: plateId },
        data: {
          status: CO_STATUS.DRAFT, plate_id: null, override_reason: null, reserved_uid: null, reserved_at: null, issued_uid: null, issued_at: null,
          // capability: the next issue decides again (machine, override and its 100% QC go with this issue)
          machine_id: null, capability_override_reason: null, capability_override_uid: null, qc_100: false, qc_100_done_uid: null, qc_100_done_at: null,
        },
      })
      if (c.count === 0) throw new ConflictException(`${coCode(id)} was just changed by someone else`)
      const p = await tx.pp_plate.updateMany({ where: { id: plateId, status: plateFrom }, data: { status: PLATE_STATUS.AVAILABLE, location: LOCATION.WAREHOUSE, write_uid: uid } })
      if (p.count === 0) throw new ConflictException(`Plate ${plateCode(plateId)} is not ${plateFrom} any more`)
      const changes: PpChange[] = [
        { entity: PP_ENTITY.CO, entityId: id, field: 'status', oldValue: co.status, newValue: CO_STATUS.DRAFT },
        { entity: PP_ENTITY.CO, entityId: id, field: 'plate_id', oldValue: plateId, newValue: null },
        { entity: PP_ENTITY.PLATE, entityId: plateId, field: 'status', oldValue: plateFrom, newValue: PLATE_STATUS.AVAILABLE },
      ]
      if (co.machine_id != null) changes.push({ entity: PP_ENTITY.CO, entityId: id, field: 'machine_id', oldValue: co.machine_id, newValue: null })
      if (co.qc_100) changes.push({ entity: PP_ENTITY.CO, entityId: id, field: 'qc_100', oldValue: true, newValue: false })
      if (co.plate && co.plate.location !== LOCATION.WAREHOUSE) {
        changes.push({ entity: PP_ENTITY.PLATE, entityId: plateId, field: 'location', oldValue: co.plate.location, newValue: LOCATION.WAREHOUSE })
        await writeStockMoves(tx, { plate_id: plateId, from: co.plate.location, to: LOCATION.WAREHOUSE, reason: STOCK_MOVE_REASON.RELEASE, ref: { type: STOCK_REF.CO, id }, uid })
      }
      await logPpChanges(tx, uid, changes)
    })
    return this.detail(id)
  }

  /**
   * RESERVED → ISSUED; the plate moves to PP/Staging. CNC capability gate (S30-CAP): machine_id names the cutter;
   * CapabilityService.gateIssue decides (no ENFORCE machine for the technology and no machine_id = no check, as P1).
   * An overridden BLOCK stores the reason and sets qc_100. WARN/OK decisions come back as `capability`.
   */
  async issue(uid: number, id: number, dto: IssueCuttingOrderDto = {}, user?: Pick<JwtPayload, 'sub' | 'role'> | null) {
    const co = await this.prisma.pp_cutting_order.findUnique({
      where: { id },
      select: { id: true, status: true, plate_id: true, nesting_id: true, plate: { select: { location: true } }, nesting: { select: { technology: true, thick_mm: true } } },
    })
    if (!co) throw new NotFoundException(`Cutting Order ${id} not found`)
    const err = transitionError('issue', co.status)
    if (err) throw new ConflictException(err)
    const plateId = co.plate_id!
    // the gate runs inside the transaction, after the status claim: a BLOCK (or any gate error) rolls the claim back and
    // the CO stays RESERVED; a concurrent issue loses the claim before deciding (S30-CAP-AUD #6)
    const gate = await this.prisma.$transaction(async tx => {
      const c = await tx.pp_cutting_order.updateMany({
        where: { id, status: CO_STATUS.RESERVED, plate_id: plateId },
        data: { status: CO_STATUS.ISSUED, issued_uid: uid, issued_at: new Date() },
      })
      if (c.count === 0) throw new ConflictException(`${coCode(id)} was just changed by someone else`)
      const gate = await this.capability.gateIssue({
        nesting_id: co.nesting_id, technology: co.nesting?.technology ?? null, thick_mm: co.nesting?.thick_mm == null ? null : Number(co.nesting.thick_mm),
        machine_id: dto.machine_id ?? null, override_reason: dto.capability_override_reason ?? null, user: user ?? { sub: uid, role: '' },
      }, tx)
      const override = gate.override_reason
      if (gate.machine_id != null || override) {
        await tx.pp_cutting_order.updateMany({
          where: { id, status: CO_STATUS.ISSUED },
          data: {
            ...(gate.machine_id != null ? { machine_id: gate.machine_id } : {}),
            ...(override ? { capability_override_reason: override, capability_override_uid: uid, qc_100: true } : {}),
          },
        })
      }
      const p = await tx.pp_plate.updateMany({ where: { id: plateId, status: PLATE_STATUS.RESERVED }, data: { status: PLATE_STATUS.ISSUED, location: LOCATION.STAGING, write_uid: uid } })
      if (p.count === 0) throw new ConflictException(`Plate ${plateCode(plateId)} is not RESERVED any more`)
      if (co.plate?.location !== LOCATION.STAGING) {
        await writeStockMoves(tx, { plate_id: plateId, from: co.plate?.location ?? null, to: LOCATION.STAGING, reason: STOCK_MOVE_REASON.ISSUE, ref: { type: STOCK_REF.CO, id }, uid })
      }
      await logPpChanges(tx, uid, [
        { entity: PP_ENTITY.CO, entityId: id, field: 'status', oldValue: CO_STATUS.RESERVED, newValue: CO_STATUS.ISSUED },
        { entity: PP_ENTITY.PLATE, entityId: plateId, field: 'status', oldValue: PLATE_STATUS.RESERVED, newValue: PLATE_STATUS.ISSUED },
        { entity: PP_ENTITY.PLATE, entityId: plateId, field: 'location', oldValue: co.plate?.location ?? null, newValue: LOCATION.STAGING },
        ...(gate.machine_id != null ? [{ entity: PP_ENTITY.CO, entityId: id, field: 'machine_id', oldValue: null, newValue: gate.machine_id }] : []),
        ...(override ? [
          { entity: PP_ENTITY.CO, entityId: id, field: 'capability_override', oldValue: null, newValue: { reason: override, reasons: gate.decision?.reasons.filter(r => r.severity === 'BLOCK').map(r => r.code) } },
          { entity: PP_ENTITY.CO, entityId: id, field: 'qc_100', oldValue: false, newValue: true },
        ] : []),
      ])
      return gate
    }, { timeout: 15000 })
    const override = gate.override_reason
    const capability = gate.decision && { machine_id: gate.machine_id, verdict: gate.decision.verdict, mode: gate.decision.mode, reasons: gate.decision.reasons, overridden: !!override }
    return { ...(await this.detail(id)), capability }
  }

  /** GET /cutting-orders/:id/machines — machines that can cut this nesting technology, each with its RELEASE decision. */
  async machines(id: number, user?: Pick<JwtPayload, 'sub' | 'role'> | null) {
    const co = await this.prisma.pp_cutting_order.findUnique({ where: { id }, select: { id: true, nesting_id: true, nesting: { select: { technology: true, thick_mm: true } } } })
    if (!co) throw new NotFoundException(`Cutting Order ${id} not found`)
    const r = await this.capability.machinesForJob({ nesting_id: co.nesting_id, technology: co.nesting.technology, thick_mm: co.nesting.thick_mm == null ? null : Number(co.nesting.thick_mm) }, user)
    return { co_id: id, code: coCode(id), ...r }
  }

  /** 100% QC of an overridden Cutting Order done (machine-capability:update). Once only. */
  async qc100Done(uid: number, id: number) {
    const co = await this.prisma.pp_cutting_order.findUnique({ where: { id }, select: { id: true, qc_100: true, qc_100_done_at: true } })
    if (!co) throw new NotFoundException(`Cutting Order ${id} not found`)
    if (!co.qc_100) throw new ConflictException(`${coCode(id)} does not need 100% QC`)
    if (co.qc_100_done_at) throw new ConflictException(`${coCode(id)} 100% QC was already closed`)
    await this.prisma.$transaction(async tx => {
      const c = await tx.pp_cutting_order.updateMany({ where: { id, qc_100: true, qc_100_done_at: null }, data: { qc_100_done_uid: uid, qc_100_done_at: new Date() } })
      if (c.count === 0) throw new ConflictException(`${coCode(id)} was just changed by someone else`)
      await logPpChanges(tx, uid, { entity: PP_ENTITY.CO, entityId: id, field: 'qc_100_done', oldValue: null, newValue: true })
    })
    return this.detail(id)
  }

  /**
   * Cut done (ISSUED → CUT), once per plate: the plate is CONSUMED and its remnants become new AVAILABLE plates at WH/Plate
   * that copy grade, thickness and every traceability field. A second call on a CUT order changes nothing (already: true).
   */
  async cut(uid: number, id: number, dto: CutCuttingOrderDto) {
    if (dto.no_remnant && dto.remnants?.length) throw new BadRequestException('Send either remnants or no_remnant, not both')
    const co = await this.prisma.pp_cutting_order.findUnique({
      where: { id },
      include: {
        plate: true,
        nesting: { select: { count: true, remnants: { select: { length_mm: true, width_mm: true, count: true }, orderBy: { id: 'asc' } } } },
      },
    })
    if (!co) throw new NotFoundException(`Cutting Order ${id} not found`)
    if (co.status === CO_STATUS.CUT) return { already: true, ...(await this.detail(id)) }
    const err = transitionError('cut', co.status)
    if (err) throw new ConflictException(err)
    const plate = co.plate!
    const sizes: RemnantSize[] = dto.no_remnant ? [] : dto.remnants ?? defaultRemnants(co.nesting.remnants, co.nesting.count)
    const sizeErr = remnantSizeError(plate, sizes)
    if (sizeErr) throw new BadRequestException(dto.remnants ? sizeErr : `${sizeErr} (planned remnant — send the real remnants or no_remnant)`)

    const done = await this.prisma.$transaction(async tx => {
      const c = await tx.pp_cutting_order.updateMany({ where: { id, status: CO_STATUS.ISSUED, plate_id: plate.id }, data: { status: CO_STATUS.CUT, cut_uid: uid, cut_at: new Date() } })
      if (c.count === 0) return false // someone else moved it first — decided below, outside the transaction
      const p = await tx.pp_plate.updateMany({ where: { id: plate.id, status: PLATE_STATUS.ISSUED }, data: { status: PLATE_STATUS.CONSUMED, write_uid: uid } })
      if (p.count === 0) throw new ConflictException(`Plate ${plateCode(plate.id)} is not ISSUED any more`)
      const changes: PpChange[] = [
        { entity: PP_ENTITY.CO, entityId: id, field: 'status', oldValue: CO_STATUS.ISSUED, newValue: CO_STATUS.CUT },
        { entity: PP_ENTITY.PLATE, entityId: plate.id, field: 'status', oldValue: PLATE_STATUS.ISSUED, newValue: PLATE_STATUS.CONSUMED },
      ]
      const moves: StockMoveInput[] = [{ plate_id: plate.id, from: plate.location, to: null, reason: STOCK_MOVE_REASON.CUT, ref: { type: STOCK_REF.CO, id }, uid }]
      const thick = Number(plate.thick_mm)
      for (const r of sizes) {
        const rem = await tx.pp_plate.create({
          data: {
            source_type: 'REMNANT', grade: plate.grade, thick_mm: plate.thick_mm, width_mm: r.width_mm, length_mm: r.length_mm,
            weight_kg: plateWeightKg(thick, r.width_mm, r.length_mm),
            heat_no: plate.heat_no, coil_no: plate.coil_no, production_lot: plate.production_lot, slab_heat_no: plate.slab_heat_no,
            grn_ref: plate.grn_ref, mill_cert_no: plate.mill_cert_no, supplier: plate.supplier,
            location: LOCATION.WAREHOUSE, status: PLATE_STATUS.AVAILABLE,
            parent_plate_id: plate.id, source_co_id: id,
            remark: `Remnant of ${plateCode(plate.id)} from ${coCode(id)}`,
            create_uid: uid, write_uid: uid,
          },
          select: { id: true },
        })
        moves.push({ plate_id: rem.id, from: null, to: LOCATION.WAREHOUSE, reason: STOCK_MOVE_REASON.REMNANT, ref: { type: STOCK_REF.CO, id }, note: `remnant of ${plateCode(plate.id)}`, uid })
        changes.push({ entity: PP_ENTITY.PLATE, entityId: rem.id, field: 'created', newValue: `REMNANT ${r.width_mm} x ${r.length_mm} of ${plateCode(plate.id)} (${coCode(id)})` })
      }
      if (dto.remnants || dto.no_remnant) changes.push({ entity: PP_ENTITY.CO, entityId: id, field: 'remnants', newValue: dto.no_remnant ? 'none' : sizes })
      await writeStockMoves(tx, moves)
      await logPpChanges(tx, uid, changes)
      return true
    })
    if (!done) {
      const now = await this.prisma.pp_cutting_order.findUnique({ where: { id }, select: { status: true } })
      if (now?.status === CO_STATUS.CUT) return { already: true, ...(await this.detail(id)) }
      throw new ConflictException(`${coCode(id)} was just changed by someone else`)
    }
    return { already: false, ...(await this.detail(id)) }
  }

  /** DRAFT only; its tags go with it (cascade). */
  async remove(uid: number, id: number) {
    const co = await this.prisma.pp_cutting_order.findUnique({ where: { id }, select: { id: true, status: true, nesting_id: true, seq: true } })
    if (!co) throw new NotFoundException(`Cutting Order ${id} not found`)
    const err = transitionError('delete', co.status)
    if (err) throw new ConflictException(err)
    await this.prisma.$transaction(async tx => {
      const d = await tx.pp_cutting_order.deleteMany({ where: { id, status: CO_STATUS.DRAFT } })
      if (d.count === 0) throw new ConflictException(`${coCode(id)} was just changed by someone else`)
      await logPpChanges(tx, uid, { entity: PP_ENTITY.CO, entityId: id, field: 'deleted', oldValue: `nesting ${co.nesting_id} seq ${co.seq}` })
    })
    return { deleted: true, id }
  }
}
