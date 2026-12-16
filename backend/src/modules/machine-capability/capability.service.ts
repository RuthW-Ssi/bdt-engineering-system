import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { randomUUID } from 'crypto'
import { PrismaService } from '../../prisma/prisma.service'
import { hasPermission } from '../../common/permissions/permission-map'
import type { JwtPayload } from '../auth/auth.service'
import { FileStorageService } from '../file-storage/file-storage.service'
import { tagQrDataUrl } from '../part-production/tag-label'
import {
  bangkokDate, buildSnapshot, CAPABILITY_PERMISSION, CapabilityInputError, CriterionInput, decide, Decision, DecideContext,
  DecideJob, DEFAULT_SIZE_TOL_MM, effectiveResult, evaluateReadings, identicalValues, IDENTICAL_LOOKBACK, Level, LEVELS,
  MachineState, maxReliableLenMm, normTechnology, OVERRIDE_REASON_MIN, PHOTO_PREFIX, photoKeyError, qcCompare, Reading, Reason,
  SIZE_METRIC, SnapshotCriterion, TestLite, testCode, Verdict, weekStart,
} from './capability-rules'
import { buildProfile, ProfileTest } from './capability-profile'
import {
  CheckQueryDto, CreateCriterionDto, CreateTestDto, FormQueryDto, MachineConfigDto, QcTestDto, QueryCriteriaDto, QueryTestsDto,
} from './dto/capability.dto'

// CNC capability check (plan part-production/p2-dev-plan.md §3–4). Rules live in capability-rules.ts (pure); this
// service loads rows, calls them and writes. Exported: decide() / gateIssue() / machinesForJob() for Cutting Orders.

const PAGE_SIZE = 50
// ponytail: decide() reads the newest 200 non-void tests per machine × technology; enough for a year of daily checks.
const DECIDE_TEST_WINDOW = 200
const PROFILE_TEST_WINDOW = 500
const DEFAULT_BASE_URL = 'http://localhost:5173'
const PHOTO_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024
// ponytail: the size cap is checked after upload (object metadata); a signed-URL content-length cap would refuse it at
// upload time — add it to the GCS driver's getUploadUrl when a size condition is needed there.

type Db = PrismaService | Prisma.TransactionClient
type User = Pick<JwtPayload, 'sub' | 'role'>

const num = (v: Prisma.Decimal | number | null | undefined): number | null => (v == null ? null : Number(v))
const dayOf = (d: Date) => d.toISOString().slice(0, 10)
const bad = (code: string, message: string, extra: Record<string, unknown> = {}) => new BadRequestException({ code, message, ...extra })

export function capabilityTestUrl(testId: number, base = process.env.FRONTEND_BASE_URL || DEFAULT_BASE_URL): string {
  return `${base.replace(/\/+$/, '')}/machine-capability/tests/${testId}`
}

type TestRow = {
  id: number; level: string; tested_at: Date; shift_date: Date; result: string; qc_status: string; qc_result: string | null
  suspect: string | null; max_reliable_len_mm: Prisma.Decimal | null
}
const toLite = (t: TestRow): TestLite => ({
  id: t.id, level: t.level, tested_at: t.tested_at, shift_date: dayOf(t.shift_date), result: t.result as Verdict,
  qc_status: t.qc_status, qc_result: (t.qc_result as Verdict | null) ?? null, suspect: t.suspect, max_reliable_len_mm: num(t.max_reliable_len_mm),
})
const LITE_SELECT = {
  id: true, level: true, technology: true, thick_mm: true, tested_at: true, shift_date: true, result: true, qc_status: true, qc_result: true,
  suspect: true, max_reliable_len_mm: true,
} satisfies Prisma.mcap_testSelect

type CriterionRow = Prisma.mcap_criterionGetPayload<object>
const criterionOut = (c: CriterionRow) => ({
  ...c, thick_min_mm: num(c.thick_min_mm), thick_max_mm: num(c.thick_max_mm), pass_base: num(c.pass_base), pass_per_thk: Number(c.pass_per_thk),
  limited_base: num(c.limited_base), limited_per_thk: Number(c.limited_per_thk),
})
const toCriterionInput = (c: CriterionRow): CriterionInput => criterionOut(c)
/** Ready = nothing that would BLOCK a release under ENFORCE (a PLAN / mode WARN downgrade still counts as not ready). */
const isReady = (reasons: Reason[]) => !reasons.some(r => r.severity === 'BLOCK' || r.downgraded)

@Injectable()
export class CapabilityService {
  constructor(private readonly prisma: PrismaService, private readonly files: FileStorageService) {}

  // ── loading ──
  private async machineOr404(id: number, db: Db = this.prisma) {
    const m = await db.equipment_resource.findUnique({
      where: { id },
      select: { id: true, code: true, name: true, type: true, current_status: true, mcap_config: true },
    })
    if (!m) throw new NotFoundException(`Machine ${id} not found`)
    return m
  }

  private async machineState(machineId: number, db: Db = this.prisma): Promise<MachineState | null> {
    const m = await db.equipment_resource.findUnique({ where: { id: machineId }, select: { current_status: true, mcap_config: true } })
    if (!m?.mcap_config) return null
    const repair = await db.repair_ticket.findFirst({
      where: { machine_id: machineId, closed_at: { not: null } }, orderBy: { closed_at: 'desc' }, select: { closed_at: true },
    })
    return {
      mode: m.mcap_config.mode, technologies: m.mcap_config.technologies, current_status: m.current_status,
      consumable_changed_at: m.mcap_config.consumable_changed_at, last_repair_closed_at: repair?.closed_at ?? null,
    }
  }

  private async levelsByTech(db: Db = this.prisma): Promise<Record<string, Level[]>> {
    const rows = await db.mcap_criterion.findMany({ where: { active: true }, select: { level: true, technology: true }, distinct: ['level', 'technology'] })
    const out: Record<string, Level[]> = {}
    for (const r of rows) (out[r.technology] ??= []).push(r.level as Level)
    for (const k of Object.keys(out)) out[k].sort((a, b) => LEVELS.indexOf(a) - LEVELS.indexOf(b))
    return out
  }

  private async liteTests(machineId: number, technology: string, db: Db = this.prisma): Promise<TestLite[]> {
    const rows = await db.mcap_test.findMany({
      where: { machine_id: machineId, technology, void_at: null },
      orderBy: [{ tested_at: 'desc' }, { id: 'desc' }], take: DECIDE_TEST_WINDOW, select: LITE_SELECT,
    })
    return rows.map(toLite)
  }

  /** Capability decision for one machine and job. No mcap_machine row = mode OFF = skipped. */
  async decide(machineId: number, job: DecideJob, context: DecideContext, now = new Date(), db: Db = this.prisma): Promise<Decision> {
    const state = await this.machineState(machineId, db)
    if (!state) return decide({ machine: { mode: 'OFF', technologies: [], current_status: 'OPERATIONAL', consumable_changed_at: null, last_repair_closed_at: null }, tests: [], job, context, now, levels_required: [] })
    const [tests, levels] = await Promise.all([this.liteTests(machineId, job.technology, db), this.levelsByTech(db)])
    return decide({ machine: state, tests, job, context, now, levels_required: levels[job.technology] ?? [] })
  }

  // ── board / config / profile ──
  async board(now = new Date()) {
    const machines = await this.prisma.equipment_resource.findMany({
      where: { type: 'machine', active: true },
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true, current_status: true, mcap_config: { include: { workcenter: { select: { id: true, code: true, name: true } } } } },
    })
    const items = await Promise.all(machines.map(async m => {
      const cfg = m.mcap_config
      const techs = await Promise.all((cfg?.technologies ?? []).map(async t => {
        const d = await this.decide(m.id, { technology: t }, 'PLAN', now)
        return {
          technology: t, verdict: d.verdict, status: d.status, reasons: d.reasons,
          quick: d.quick && { valid: d.quick.valid, valid_until: d.quick.valid_until, test_id: d.quick.test_id },
          weekly: d.weekly && { due_date: d.weekly.due_date, overdue_days: d.weekly.overdue_days, state: d.weekly.state, pending_qc_id: d.weekly.pending_qc_id },
          monthly: d.monthly && { due_date: d.monthly.due_date, overdue_days: d.monthly.overdue_days, state: d.monthly.state, pending_qc_id: d.monthly.pending_qc_id },
          max_reliable_len_mm: d.max_reliable_len_mm,
        }
      }))
      return {
        machine_id: m.id, code: m.code, name: m.name, current_status: m.current_status, configured: !!cfg,
        mode: cfg?.mode ?? 'OFF', technologies: cfg?.technologies ?? [], workcenter: cfg?.workcenter ?? null,
        consumable_changed_at: cfg?.consumable_changed_at ?? null, techs,
      }
    }))
    const qc_pending = await this.prisma.mcap_test.count({ where: { qc_status: 'PENDING', void_at: null } })
    return { today: bangkokDate(now), qc_pending, items }
  }

  async getConfig(machineId: number) {
    const m = await this.machineOr404(machineId)
    return {
      machine: { id: m.id, code: m.code, name: m.name, type: m.type, current_status: m.current_status },
      configured: !!m.mcap_config,
      config: m.mcap_config ?? { machine_id: m.id, mode: 'OFF', technologies: [], workcenter_id: null, consumable_changed_at: null, write_uid: null, write_date: null },
    }
  }

  async putConfig(uid: number, machineId: number, dto: MachineConfigDto) {
    await this.machineOr404(machineId)
    if (dto.workcenter_id != null && !(await this.prisma.mrp_workcenter.findUnique({ where: { id: dto.workcenter_id }, select: { id: true } }))) {
      throw new NotFoundException(`Work center ${dto.workcenter_id} not found`)
    }
    if (dto.mode !== 'OFF' && !dto.technologies.length) throw bad('NO_TECHNOLOGY', 'Pick at least one technology before turning the check on')
    const data = { mode: dto.mode, technologies: dto.technologies, workcenter_id: dto.workcenter_id ?? null, write_uid: uid }
    await this.prisma.mcap_machine.upsert({ where: { machine_id: machineId }, create: { machine_id: machineId, ...data }, update: data })
    return this.getConfig(machineId)
  }

  async profile(machineId: number, now = new Date()) {
    const m = await this.machineOr404(machineId)
    const state = await this.machineState(machineId)
    if (!state) return { machine: { id: m.id, code: m.code, name: m.name, current_status: m.current_status }, configured: false, today: bangkokDate(now), technologies: [] }
    const [rows, levels] = await Promise.all([
      this.prisma.mcap_test.findMany({
        where: { machine_id: machineId, void_at: null }, orderBy: [{ tested_at: 'desc' }, { id: 'desc' }], take: PROFILE_TEST_WINDOW,
        select: { ...LITE_SELECT, measurements: { select: { source: true, metric: true, measured: true } } },
      }),
      this.levelsByTech(),
    ])
    const tests: ProfileTest[] = rows.map(r => ({
      ...toLite(r), technology: r.technology, thick_mm: Number(r.thick_mm),
      readings: r.measurements.map(x => ({ source: x.source, metric: x.metric, measured: Number(x.measured) })),
    }))
    return {
      machine: { id: m.id, code: m.code, name: m.name, current_status: m.current_status },
      configured: true, mode: state.mode, today: bangkokDate(now),
      technologies: buildProfile(state, tests, levels, now),
    }
  }

  /** Consumable changed: today's QUICK checks stop counting; a maintenance_log row records it for the Machine Tracker. */
  async consumableChanged(uid: number, machineId: number, note?: string) {
    await this.machineOr404(machineId)
    const user = await this.prisma.res_users.findUnique({ where: { id: uid }, select: { login: true, name: true } })
    const at = new Date()
    return this.prisma.$transaction(async tx => {
      await tx.mcap_machine.upsert({
        where: { machine_id: machineId },
        create: { machine_id: machineId, consumable_changed_at: at, write_uid: uid },
        update: { consumable_changed_at: at, write_uid: uid },
      })
      const log = await tx.maintenance_log.create({
        data: {
          machine_id: machineId, performed_at: at, performed_by: (user?.name || user?.login || `user ${uid}`).slice(0, 120),
          description: 'Consumable changed (capability check) — a new quick check is needed before the next cut',
          notes: note || null, photo_urls: [],
        },
        select: { id: true },
      })
      await tx.equipment_resource.update({ where: { id: machineId }, data: { last_maintenance_at: at } })
      return { machine_id: machineId, consumable_changed_at: at, maintenance_log_id: log.id }
    })
  }

  // ── criteria ──
  async listCriteria(q: QueryCriteriaDto) {
    const rows = await this.prisma.mcap_criterion.findMany({
      where: { ...(q.include_inactive ? {} : { active: true }), ...(q.level ? { level: q.level } : {}), ...(q.technology ? { technology: q.technology } : {}) },
      orderBy: [{ technology: 'asc' }, { level: 'asc' }, { metric: 'asc' }, { version: 'desc' }],
    })
    return { items: rows.map(criterionOut) }
  }

  /** New criterion, or a new version of an active one (replaces_id): the old row is deactivated in the same transaction. */
  async createCriterion(uid: number, dto: CreateCriterionDto) {
    if ((dto.pass_base == null) !== (dto.limited_base == null)) throw bad('LIMITS', 'Give both pass_base and limited_base, or neither (recorded only)')
    if (dto.thick_min_mm != null && dto.thick_max_mm != null && dto.thick_min_mm > dto.thick_max_mm) throw bad('BAND', 'thick_min_mm is above thick_max_mm')
    if (dto.eval === 'RANGE' && dto.pass_base != null && dto.pass_base > dto.limited_base!) throw bad('LIMITS', 'RANGE: pass_base is the lower and limited_base the upper bound')
    const lo = dto.thick_min_mm ?? -Infinity
    const hi = dto.thick_max_mm ?? Infinity
    return this.prisma.$transaction(async tx => {
      let version = 1
      if (dto.replaces_id) {
        const old = await tx.mcap_criterion.findUnique({ where: { id: dto.replaces_id } })
        if (!old) throw new NotFoundException(`Criterion ${dto.replaces_id} not found`)
        if (old.level !== dto.level || old.technology !== dto.technology || old.metric !== dto.metric) {
          throw bad('NOT_SAME_CRITERION', 'A new version keeps level, technology and metric')
        }
        const off = await tx.mcap_criterion.updateMany({ where: { id: old.id, active: true }, data: { active: false } })
        if (off.count === 0) throw new ConflictException(`Criterion ${old.id} is not active any more — reload`)
        version = old.version + 1
      }
      const clash = await tx.mcap_criterion.findMany({
        where: { active: true, level: dto.level, technology: dto.technology, metric: dto.metric },
        select: { id: true, thick_min_mm: true, thick_max_mm: true },
      })
      const overlap = clash.find(c => (num(c.thick_min_mm) ?? -Infinity) <= hi && (num(c.thick_max_mm) ?? Infinity) >= lo)
      if (overlap) throw new ConflictException({ code: 'CRITERION_EXISTS', message: `Active criterion ${overlap.id} already covers this thickness — send replaces_id to make a new version` })
      const row = await tx.mcap_criterion.create({
        data: {
          level: dto.level, technology: dto.technology, thick_min_mm: dto.thick_min_mm ?? null, thick_max_mm: dto.thick_max_mm ?? null,
          metric: dto.metric, unit: dto.unit, eval: dto.eval, pass_base: dto.pass_base ?? null, pass_per_thk: dto.pass_per_thk ?? 0,
          limited_base: dto.limited_base ?? null, limited_per_thk: dto.limited_per_thk ?? 0, min_readings: dto.min_readings,
          basis: dto.basis, source_ref: dto.source_ref ?? null, version, create_uid: uid,
        },
      })
      return criterionOut(row)
    })
  }

  private async snapshotFor(level: string, technology: string, thick: number, db: Db = this.prisma): Promise<SnapshotCriterion[]> {
    const rows = await db.mcap_criterion.findMany({ where: { active: true, level, technology } })
    return buildSnapshot(rows.map(toCriterionInput), thick)
  }

  private async assertMachineTech(machineId: number, technology: string) {
    const m = await this.machineOr404(machineId)
    if (!m.mcap_config) throw bad('MACHINE_NOT_CONFIGURED', `${m.code} has no capability config — set its technologies first`)
    if (!m.mcap_config.technologies.includes(technology)) throw bad('MACHINE_TECH_MISMATCH', `${m.code} is not set up for ${technology}`)
    return m
  }

  /** What the phone form shows: one input group per criterion, with the limits at this thickness. No verdict input. */
  async form(q: FormQueryDto) {
    const m = await this.assertMachineTech(q.machine_id, q.technology)
    const snapshot = await this.snapshotFor(q.level, q.technology, q.thick_mm)
    if (!snapshot.length) throw bad('NO_CRITERIA', `No active ${q.level} criteria for ${q.technology} at ${q.thick_mm} mm`)
    return {
      machine: { id: m.id, code: m.code, name: m.name, current_status: m.current_status },
      level: q.level, technology: q.technology, thick_mm: q.thick_mm, photo_required: true,
      criteria: snapshot.map(c => ({ ...c, needs_nominal: c.eval === 'ABS_DEV', judged: c.pass_limit != null })),
    }
  }

  // ── photos ──
  /** Presigned upload for the test photo; the key is made here, always under capability/. */
  async photoUpload(contentType: string) {
    const now = new Date()
    const key = `${PHOTO_PREFIX}${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}/${randomUUID()}.${PHOTO_EXT[contentType]}`
    const res = await this.files.getUploadUrl(key, contentType)
    return { key, ...res, content_type: contentType, expires_at: new Date(Date.now() + 15 * 60 * 1000).toISOString() }
  }

  // ── tests ──
  async createTest(uid: number, dto: CreateTestDto, now = new Date()) {
    const keyErr = photoKeyError(dto.photo_key)
    if (keyErr) throw bad('BAD_PHOTO_KEY', keyErr)
    await this.assertMachineTech(dto.machine_id, dto.technology)
    await this.assertPhoto(dto.photo_key)
    const snapshot = await this.snapshotFor(dto.level, dto.technology, dto.thick_mm)
    const readings: Reading[] = dto.measurements.map(m => ({ metric: m.metric, sample_no: m.sample_no, nominal: m.nominal ?? null, measured: m.measured }))
    const evaluated = this.evaluateOr400(snapshot, readings)
    const today = bangkokDate(now)

    let maxLen: number | null = null
    if (dto.level === 'WEEKLY') {
      const sizeTol = (await this.snapshotFor('QUICK', dto.technology, dto.thick_mm)).find(c => c.metric === SIZE_METRIC)?.pass_limit ?? DEFAULT_SIZE_TOL_MM
      maxLen = maxReliableLenMm(readings, sizeTol)
    }

    let suspect: string | null = null
    let qcStatus = 'PENDING' // WEEKLY / MONTHLY are always re-measured by QC
    if (dto.level === 'QUICK') {
      const prev = await this.prisma.mcap_test.findMany({
        where: { machine_id: dto.machine_id, technology: dto.technology, level: 'QUICK', void_at: null, shift_date: { lt: new Date(`${today}T00:00:00Z`) } },
        orderBy: [{ tested_at: 'desc' }, { id: 'desc' }], take: 30,
        select: { shift_date: true, measurements: { where: { source: 'OPERATOR' }, select: { metric: true, sample_no: true, measured: true } } },
      })
      const perDay: Reading[][] = []
      const days = new Set<string>()
      for (const p of prev) {
        const d = dayOf(p.shift_date)
        if (days.has(d)) continue
        days.add(d)
        perDay.push(p.measurements.map(x => ({ metric: x.metric, sample_no: x.sample_no, measured: Number(x.measured) })))
        if (perDay.length === IDENTICAL_LOOKBACK) break
      }
      if (identicalValues(readings, perDay)) suspect = 'IDENTICAL_VALUES'
      // the first QUICK of a machine in a Bangkok week is picked for QC re-measure
      const sameWeek = await this.prisma.mcap_test.count({
        where: { machine_id: dto.machine_id, level: 'QUICK', void_at: null, shift_date: { gte: new Date(`${weekStart(today)}T00:00:00Z`) } },
      })
      qcStatus = sameWeek === 0 ? 'PENDING' : 'NONE'
    }

    const test = await this.prisma.$transaction(async tx => {
      const t = await tx.mcap_test.create({
        data: {
          machine_id: dto.machine_id, level: dto.level, technology: dto.technology, thick_mm: dto.thick_mm, trigger: dto.trigger,
          tested_at: now, shift_date: new Date(`${today}T00:00:00Z`), operator_uid: uid, photo_key: dto.photo_key,
          result: evaluated.result, max_reliable_len_mm: maxLen, criteria_snapshot: snapshot as unknown as Prisma.InputJsonValue,
          suspect, qc_status: qcStatus,
        },
        select: { id: true },
      })
      await tx.mcap_measurement.createMany({
        data: evaluated.readings.map(r => ({ test_id: t.id, source: 'OPERATOR', metric: r.metric, sample_no: r.sample_no, nominal: r.nominal ?? null, measured: r.measured, verdict: r.verdict })),
      })
      return t
    }).catch(e => {
      // photo_key is UNIQUE: one photo proves one test
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException({ code: 'PHOTO_REUSED', message: 'This photo is already on another test — take a new photo of this test piece' })
      throw e
    })
    return this.getTest(test.id)
  }

  /** The uploaded photo must exist, be 1 byte … 8 MB and be an image (the local driver only knows octet-stream). */
  private async assertPhoto(key: string) {
    const meta = await this.files.getMetadata(key)
    if (!meta) throw bad('PHOTO_NOT_FOUND', 'The photo was not uploaded — upload it first, then submit')
    if (!(meta.size > 0)) throw bad('PHOTO_EMPTY', 'The uploaded photo is empty — take the photo again')
    if (meta.size > PHOTO_MAX_BYTES) throw bad('PHOTO_TOO_LARGE', `The photo is over ${PHOTO_MAX_BYTES / 1024 / 1024} MB — take it at a lower resolution`, { max_bytes: PHOTO_MAX_BYTES, size: meta.size })
    const type = (meta.contentType || '').split(';')[0].trim().toLowerCase()
    const octetFromLocal = type === 'application/octet-stream' && this.files.driverType() === 'local'
    if (!PHOTO_EXT[type] && !octetFromLocal) throw bad('PHOTO_TYPE', `The photo must be JPEG, PNG or WebP (got ${type || 'no type'})`, { content_type: type || null })
  }

  private evaluateOr400(snapshot: SnapshotCriterion[], readings: Reading[]) {
    try {
      return evaluateReadings(snapshot, readings)
    } catch (e) {
      if (e instanceof CapabilityInputError) throw bad(e.code, e.message, e.detail ? { detail: e.detail } : {})
      throw e
    }
  }

  async listTests(q: QueryTestsDto) {
    const where: Prisma.mcap_testWhereInput = {
      ...(q.machine_id ? { machine_id: q.machine_id } : {}), ...(q.technology ? { technology: q.technology } : {}),
      ...(q.level ? { level: q.level } : {}), ...(q.qc_status ? { qc_status: q.qc_status } : {}), ...(q.include_void ? {} : { void_at: null }),
    }
    const page = q.page ?? 1
    const [total, rows] = await Promise.all([
      this.prisma.mcap_test.count({ where }),
      this.prisma.mcap_test.findMany({
        where, orderBy: [{ tested_at: 'desc' }, { id: 'desc' }], skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE,
        include: { machine: { select: { id: true, code: true, name: true } } },
      }),
    ])
    return { total, page, page_size: PAGE_SIZE, items: rows.map(r => this.testOut(r)) }
  }

  private testOut<T extends TestRow & { thick_mm: Prisma.Decimal; void_at: Date | null }>(t: T) {
    return {
      ...t, code: testCode(t.id), thick_mm: Number(t.thick_mm), shift_date: dayOf(t.shift_date), max_reliable_len_mm: num(t.max_reliable_len_mm),
      effective_result: effectiveResult(toLite(t)), voided: t.void_at != null,
    }
  }

  async getTest(id: number) {
    const t = await this.prisma.mcap_test.findUnique({
      where: { id },
      include: {
        machine: { select: { id: true, code: true, name: true } },
        measurements: { orderBy: [{ source: 'asc' }, { metric: 'asc' }, { sample_no: 'asc' }] },
      },
    })
    if (!t) throw new NotFoundException(`Capability test ${id} not found`)
    const url = capabilityTestUrl(t.id)
    return {
      ...this.testOut(t),
      measurements: t.measurements.map(m => ({ ...m, nominal: num(m.nominal), measured: Number(m.measured) })),
      label: { url, qr: await tagQrDataUrl(url) },
    }
  }

  /** QC re-measure: same readings again; all within 0.3 mm → CONFIRMED, else MISMATCH (status then uses the QC values). */
  async qc(uid: number, id: number, dto: QcTestDto) {
    const t = await this.prisma.mcap_test.findUnique({ where: { id }, include: { measurements: { where: { source: 'OPERATOR' } } } })
    if (!t) throw new NotFoundException(`Capability test ${id} not found`)
    if (t.void_at) throw new ConflictException(`${testCode(id)} is void`)
    if (t.qc_status === 'CONFIRMED' || t.qc_status === 'MISMATCH') throw new ConflictException(`${testCode(id)} was already re-measured by QC (${t.qc_status})`)
    if (t.operator_uid === uid) throw new ForbiddenException({ code: 'QC_SAME_PERSON', message: `${testCode(id)} was recorded by you — QC must be re-measured by someone else` })
    const operator: Reading[] = t.measurements.map(m => ({ metric: m.metric, sample_no: m.sample_no, nominal: num(m.nominal), measured: Number(m.measured) }))
    // QC measures the same piece: the nominal is the operator's when QC leaves it out
    const opNominal = new Map(operator.map(r => [`${r.metric}#${r.sample_no}`, r.nominal]))
    const qcReadings: Reading[] = dto.measurements.map(m => ({ metric: m.metric, sample_no: m.sample_no, nominal: m.nominal ?? opNominal.get(`${m.metric}#${m.sample_no}`) ?? null, measured: m.measured }))
    let compared: ReturnType<typeof qcCompare>
    try {
      compared = qcCompare(operator, qcReadings)
    } catch (e) {
      if (e instanceof CapabilityInputError) throw bad(e.code, e.message, e.detail ? { detail: e.detail } : {})
      throw e
    }
    const evaluated = this.evaluateOr400(t.criteria_snapshot as unknown as SnapshotCriterion[], qcReadings)
    await this.prisma.$transaction(async tx => {
      const u = await tx.mcap_test.updateMany({
        where: { id, void_at: null, qc_status: { in: ['NONE', 'PENDING'] }, operator_uid: { not: uid } },
        data: { qc_status: compared.status, qc_result: evaluated.result, qc_uid: uid, qc_at: new Date() },
      })
      if (u.count === 0) throw new ConflictException(`${testCode(id)} was just changed by someone else`)
      await tx.mcap_measurement.createMany({
        data: evaluated.readings.map(r => ({ test_id: id, source: 'QC', metric: r.metric, sample_no: r.sample_no, nominal: r.nominal ?? null, measured: r.measured, verdict: r.verdict })),
      })
    })
    return { ...(await this.getTest(id)), deltas: compared.deltas }
  }

  /** Void a wrong test. A FAIL (effective) can only be voided once a newer live test of the same machine, technology
   *  and level exists — voiding must not be a way to clear a failed check (S30-CAP-AUD #8). */
  async voidTest(uid: number, id: number, reason: string) {
    const t = await this.prisma.mcap_test.findUnique({
      where: { id }, select: { id: true, machine_id: true, technology: true, level: true, tested_at: true, result: true, qc_status: true, qc_result: true, void_at: true },
    })
    if (!t) throw new NotFoundException(`Capability test ${id} not found`)
    if (t.void_at) throw new ConflictException(`${testCode(id)} is already void`)
    const failed = effectiveResult({ result: t.result as Verdict, qc_status: t.qc_status, qc_result: (t.qc_result as Verdict | null) ?? null }) === 'FAIL'
    if (failed) {
      const newer = await this.prisma.mcap_test.count({ where: {
        machine_id: t.machine_id, technology: t.technology, level: t.level, void_at: null,
        OR: [{ tested_at: { gt: t.tested_at } }, { tested_at: t.tested_at, id: { gt: t.id } }],
      } })
      if (!newer) throw new ConflictException({ code: 'VOID_FAIL_NEEDS_RETEST', message: `${testCode(id)} failed — record a new ${t.level.toLowerCase()} test on this machine first, then void this one` })
    }
    // Re-audit L3: voiding must not bring back an older PASS from behind an earlier voided FAIL. Refuse when this test
    // is the only live test of its machine/technology/level that is newer than the latest voided FAIL before it.
    const voidedBefore = await this.prisma.mcap_test.findMany({
      where: { machine_id: t.machine_id, technology: t.technology, level: t.level, void_at: { not: null }, tested_at: { lte: t.tested_at }, id: { not: t.id } },
      select: { id: true, tested_at: true, result: true, qc_status: true, qc_result: true },
      orderBy: [{ tested_at: 'desc' }, { id: 'desc' }],
    })
    const lastVoidedFail = voidedBefore.find(v => effectiveResult({ result: v.result as Verdict, qc_status: v.qc_status, qc_result: (v.qc_result as Verdict | null) ?? null }) === 'FAIL')
    if (lastVoidedFail) {
      const others = await this.prisma.mcap_test.count({ where: {
        machine_id: t.machine_id, technology: t.technology, level: t.level, void_at: null, id: { not: t.id },
        OR: [{ tested_at: { gt: lastVoidedFail.tested_at } }, { tested_at: lastVoidedFail.tested_at, id: { gt: lastVoidedFail.id } }],
      } })
      if (!others) throw new ConflictException({ code: 'VOID_FAIL_NEEDS_RETEST', message: `${testCode(id)} is the only test after a voided failed ${t.level.toLowerCase()} test — record a new test first, then void this one` })
    }
    // ponytail: the newer test could be voided between the count and this update; two simultaneous voids only.
    const u = await this.prisma.mcap_test.updateMany({ where: { id, void_at: null }, data: { void_uid: uid, void_at: new Date(), void_reason: reason } })
    if (u.count === 0) throw new ConflictException(`${testCode(id)} is already void`)
    return this.getTest(id)
  }

  async check(q: CheckQueryDto, now = new Date()) {
    const m = await this.machineOr404(q.machine_id)
    const d = await this.decide(m.id, { technology: q.technology, thick_mm: q.thick_mm ?? null, max_part_length_mm: q.max_len ?? null }, (q.context ?? 'PLAN') as DecideContext, now)
    return { machine: { id: m.id, code: m.code, name: m.name }, technology: q.technology, ...d }
  }

  // ── Cutting Order hook (part-production) ──
  private async maxPartLength(nestingId: number, db: Db = this.prisma): Promise<number | null> {
    const agg = await db.cutting_plan_order_part.aggregate({ where: { nesting_id: nestingId }, _max: { length_mm: true } })
    return num(agg._max.length_mm)
  }

  private enforcingMachines(technology: string, db: Db = this.prisma) {
    return db.mcap_machine.count({ where: { mode: 'ENFORCE', technologies: { has: technology } } })
  }

  /** GET /part-production/cutting-orders/:id/machines — configured machines for the nesting technology, each with its RELEASE decision. */
  async machinesForJob(job: { nesting_id: number; technology: string | null; thick_mm: number | null }, user?: User | null, context: DecideContext = 'RELEASE') {
    const technology = normTechnology(job.technology)
    const can_override = await this.canOverride(user)
    if (!technology) return { technology: null, technology_raw: job.technology, context, machine_required: false, max_part_length_mm: null, can_override, ready: 0, total: 0, items: [] }
    const [configs, maxLen] = await Promise.all([
      this.prisma.mcap_machine.findMany({
        where: { technologies: { has: technology }, machine: { active: true } },
        include: { machine: { select: { id: true, code: true, name: true, current_status: true } } },
        orderBy: { machine: { code: 'asc' } },
      }),
      this.maxPartLength(job.nesting_id),
    ])
    const items = await Promise.all(configs.map(async c => {
      const d = await this.decide(c.machine_id, { technology, thick_mm: job.thick_mm, max_part_length_mm: maxLen }, context)
      return { machine_id: c.machine_id, code: c.machine.code, name: c.machine.name, current_status: c.machine.current_status, mode: c.mode, verdict: d.verdict, ready: isReady(d.reasons), reasons: d.reasons, status: d.status }
    }))
    return {
      technology, technology_raw: job.technology, context, machine_required: configs.some(c => c.mode === 'ENFORCE'), max_part_length_mm: maxLen, can_override,
      ready: items.filter(i => i.ready).length, total: items.length, items,
    }
  }

  /**
   * Cutting Order list chip: per capability technology, how many configured machines are ready (no reason that would
   * BLOCK under ENFORCE) for a job of that technology, PLAN context, no part length known. One pass per technology.
   */
  async readinessByTechnology(technologies: string[], now = new Date()): Promise<Record<string, { ready: number; total: number }>> {
    const out: Record<string, { ready: number; total: number }> = {}
    for (const technology of [...new Set(technologies)]) {
      const configs = await this.prisma.mcap_machine.findMany({ where: { technologies: { has: technology }, machine: { active: true } }, select: { machine_id: true } })
      const ready = await Promise.all(configs.map(async c => isReady((await this.decide(c.machine_id, { technology }, 'PLAN', now)).reasons)))
      out[technology] = { ready: ready.filter(Boolean).length, total: configs.length }
    }
    return out
  }

  canOverride(user?: User | null): Promise<boolean> {
    if (!user) return Promise.resolve(false)
    return hasPermission(this.prisma, user.sub, user.role, CAPABILITY_PERMISSION, 'delete')
  }

  /**
   * Gate at Cutting Order issue (plan §3 "CO issue"). Without machine_id: 400 MACHINE_REQUIRED only when an ENFORCE
   * machine supports the nesting technology, else no check (P1 behaviour). With machine_id: RELEASE decision;
   * BLOCK → 409 CAPABILITY_BLOCK, or with an override reason (≥10, trimmed) and machine-capability:delete → allowed
   * and the CO gets qc_100. WARN / OK → allowed; the decision goes back in the response.
   */
  async gateIssue(args: {
    nesting_id: number; technology: string | null; thick_mm: number | null
    machine_id?: number | null; override_reason?: string | null; user?: User | null
  }, db: Db = this.prisma): Promise<{ machine_id: number | null; decision: Decision | null; override_reason: string | null }> {
    const technology = normTechnology(args.technology)
    if (args.machine_id == null) {
      if (technology && (await this.enforcingMachines(technology, db)) > 0) {
        throw bad('MACHINE_REQUIRED', `Pick the machine that cuts this plate — ${technology} machines are under capability check`, { technology })
      }
      return { machine_id: null, decision: null, override_reason: null }
    }
    const m = await this.machineOr404(args.machine_id, db)
    if (!m.mcap_config) throw bad('MACHINE_NOT_CONFIGURED', `${m.code} has no capability config`)
    if (!technology) return { machine_id: m.id, decision: null, override_reason: null } // ponytail: unknown nesting technology — machine recorded, no check
    if (!m.mcap_config.technologies.includes(technology)) throw bad('MACHINE_TECH_MISMATCH', `${m.code} is not set up for ${technology}`)
    const decision = await this.decide(m.id, { technology, thick_mm: args.thick_mm, max_part_length_mm: await this.maxPartLength(args.nesting_id, db) }, 'RELEASE', new Date(), db)
    if (decision.verdict !== 'BLOCK') return { machine_id: m.id, decision, override_reason: null }
    const reason = args.override_reason?.trim() || null
    const can = await this.canOverride(args.user)
    if (!reason) {
      throw new ConflictException({
        code: 'CAPABILITY_BLOCK', message: `${m.code} may not cut this plate: ${decision.reasons.filter(r => r.severity === 'BLOCK').map(r => r.message).join('; ')}`,
        machine_id: m.id, technology, reasons: decision.reasons, can_override: can,
      })
    }
    if (reason.length < OVERRIDE_REASON_MIN) throw bad('OVERRIDE_REASON', `capability_override_reason must be at least ${OVERRIDE_REASON_MIN} characters`)
    if (!can) throw new ForbiddenException('Overriding the capability check needs machine-capability delete permission')
    return { machine_id: m.id, decision, override_reason: reason }
  }
}
