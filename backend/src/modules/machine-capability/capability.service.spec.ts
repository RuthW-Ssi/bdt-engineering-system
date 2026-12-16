import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { CapabilityService } from './capability.service'
import { bangkokDate } from './capability-rules'

// CapabilityService with a hand-rolled Prisma fake: enough rows to exercise the gate, test recording, QC and void.

type Row = Record<string, any>
const D = (v: number) => new Prisma.Decimal(v)

const CRITERIA: Row[] = [
  { id: 1, level: 'QUICK', technology: 'PLASMA', thick_min_mm: null, thick_max_mm: null, metric: 'KERF_MM', unit: 'mm', eval: 'RANGE', pass_base: null, pass_per_thk: D(0), limited_base: null, limited_per_thk: D(0), min_readings: 1, basis: 'ASSUMPTION', version: 1, active: true },
  { id: 2, level: 'QUICK', technology: 'PLASMA', thick_min_mm: null, thick_max_mm: null, metric: 'SIZE_DEV_MM', unit: 'mm', eval: 'ABS_DEV', pass_base: D(1), pass_per_thk: D(0), limited_base: D(2), limited_per_thk: D(0), min_readings: 2, basis: 'ASSUMPTION', version: 1, active: true },
  { id: 3, level: 'WEEKLY', technology: 'PLASMA', thick_min_mm: null, thick_max_mm: null, metric: 'ERR_PER_M_MM', unit: 'mm/m', eval: 'MAX', pass_base: D(0.5), pass_per_thk: D(0), limited_base: D(1), limited_per_thk: D(0), min_readings: 1, basis: 'ASSUMPTION', version: 1, active: true },
]

function build(opts: { configs?: Row[]; perms?: Row | null; photoExists?: boolean } = {}) {
  const s = {
    machines: [
      { id: 7, code: 'MC-0002', name: 'CNC Plasma 2.5m', type: 'machine', current_status: 'OPERATIONAL' },
      { id: 8, code: 'MC-0003', name: 'CNC Plasma 6.0m', type: 'machine', current_status: 'OPERATIONAL' },
    ] as Row[],
    configs: (opts.configs ?? []) as Row[],
    tests: [] as Row[],
    measurements: [] as Row[],
    logs: [] as Row[],
    seq: 100,
  }
  const cfgOf = (id: number) => s.configs.find(c => c.machine_id === id) ?? null
  const testsWhere = (w: Row) => s.tests.filter(t =>
    (w.machine_id == null || t.machine_id === w.machine_id) && (w.technology == null || t.technology === w.technology)
    && (w.level == null || t.level === w.level) && (!('void_at' in w) || t.void_at === w.void_at)
    && (!w.shift_date?.lt || t.shift_date < w.shift_date.lt) && (!w.shift_date?.gte || t.shift_date >= w.shift_date.gte))
  const prisma: Row = {
    equipment_resource: {
      findUnique: jest.fn(async ({ where }: any) => {
        const m = s.machines.find(x => x.id === where.id)
        return m ? { ...m, mcap_config: cfgOf(m.id) } : null
      }),
      update: jest.fn(async () => ({})),
    },
    repair_ticket: { findFirst: jest.fn(async () => null) },
    mcap_machine: {
      count: jest.fn(async ({ where }: any) => s.configs.filter(c => c.mode === where.mode && c.technologies.includes(where.technologies.has)).length),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const c = cfgOf(where.machine_id)
        if (c) Object.assign(c, update)
        else s.configs.push({ mode: 'OFF', technologies: [], ...create })
        return {}
      }),
    },
    mcap_criterion: {
      findMany: jest.fn(async ({ where, distinct }: any) => {
        const rows = CRITERIA.filter(c => c.active && (!where.level || c.level === where.level) && (!where.technology || c.technology === where.technology))
        return distinct ? rows.map(c => ({ level: c.level, technology: c.technology })) : rows
      }),
    },
    mcap_test: {
      findMany: jest.fn(async ({ where }: any) => testsWhere(where).sort((a, b) => b.tested_at - a.tested_at || b.id - a.id)
        .map(t => ({ ...t, measurements: s.measurements.filter(m => m.test_id === t.id && m.source === 'OPERATOR') }))),
      findUnique: jest.fn(async ({ where }: any) => {
        const t = s.tests.find(x => x.id === where.id)
        return t ? { ...t, machine: { id: t.machine_id, code: 'MC', name: 'M' }, measurements: s.measurements.filter(m => m.test_id === t.id && m.source === 'OPERATOR') } : null
      }),
      count: jest.fn(async ({ where }: any) => testsWhere(where).length),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: ++s.seq, qc_result: null, qc_uid: null, qc_at: null, void_uid: null, void_at: null, void_reason: null, ...data, thick_mm: D(data.thick_mm), max_reliable_len_mm: data.max_reliable_len_mm == null ? null : D(data.max_reliable_len_mm) }
        s.tests.push(row)
        return { id: row.id }
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = s.tests.filter(t => t.id === where.id && (!('void_at' in where) || t.void_at === where.void_at) && (!where.qc_status || where.qc_status.in.includes(t.qc_status)))
        hit.forEach(t => Object.assign(t, data))
        return { count: hit.length }
      }),
    },
    mcap_measurement: { createMany: jest.fn(async ({ data }: any) => { s.measurements.push(...data.map((d: Row) => ({ ...d, measured: D(d.measured), nominal: d.nominal == null ? null : D(d.nominal) }))); return { count: data.length } }) },
    maintenance_log: { create: jest.fn(async ({ data }: any) => { const r = { id: ++s.seq, ...data }; s.logs.push(r); return { id: r.id } }) },
    res_users: { findUnique: jest.fn(async () => ({ login: 'op1', name: 'Operator One' })) },
    user_module_permission: { findUnique: jest.fn(async () => opts.perms ?? null) },
    cutting_plan_order_part: { aggregate: jest.fn(async () => ({ _max: { length_mm: D(1500) } })) },
  }
  prisma.$transaction = jest.fn(async (cb: (t: any) => any) => cb(prisma))
  const files = { getMetadata: jest.fn(async () => (opts.photoExists === false ? null : { size: 10 })), getUploadUrl: jest.fn(async (key: string) => ({ url: `http://x/${key}`, method: 'PUT' })) }
  const svc = new CapabilityService(prisma as any, files as any)
  // getTest renders a QR — not needed here
  jest.spyOn(svc, 'getTest').mockImplementation(async (id: number) => ({ id, ...s.tests.find(t => t.id === id) }) as any)
  return { s, prisma, files, svc }
}

const ENFORCE_PLASMA = { machine_id: 7, mode: 'ENFORCE', technologies: ['PLASMA'], consumable_changed_at: null }
const quickBody = (measurements: Row[]) => ({ machine_id: 7, level: 'QUICK', technology: 'PLASMA', thick_mm: 12, trigger: 'SHIFT_START', photo_key: 'capability/2026/12/a.jpg', measurements })
const okReadings = [
  { metric: 'KERF_MM', sample_no: 1, measured: 2.4 },
  { metric: 'SIZE_DEV_MM', sample_no: 1, nominal: 200, measured: 200.3 },
  { metric: 'SIZE_DEV_MM', sample_no: 2, nominal: 100, measured: 100.2 },
]
const errOf = async (p: Promise<unknown>) => { try { await p; return null } catch (e) { return e as any } }

describe('CapabilityService', () => {
  describe('gateIssue (Cutting Order issue)', () => {
    const job = { nesting_id: 10, technology: 'Plasma [PlainCuttingUnit]', thick_mm: 12 }

    it('no mcap_machine rows (all OFF): no machine needed, no decision — P1 behaviour', async () => {
      const { svc, prisma } = build()
      await expect(svc.gateIssue({ ...job })).resolves.toEqual({ machine_id: null, decision: null, override_reason: null })
      expect(prisma.mcap_test.findMany).not.toHaveBeenCalled()
      // unknown technology never even counts machines
      await expect(svc.gateIssue({ ...job, technology: null })).resolves.toMatchObject({ machine_id: null })
    })
    it('400 MACHINE_REQUIRED only when an ENFORCE machine supports the technology', async () => {
      const e = await errOf(build({ configs: [ENFORCE_PLASMA] }).svc.gateIssue({ ...job }))
      expect(e).toBeInstanceOf(BadRequestException)
      expect(e.getResponse()).toMatchObject({ code: 'MACHINE_REQUIRED', technology: 'PLASMA' })
      await expect(build({ configs: [{ ...ENFORCE_PLASMA, mode: 'WARN' }] }).svc.gateIssue({ ...job })).resolves.toMatchObject({ machine_id: null })
      await expect(build({ configs: [{ ...ENFORCE_PLASMA, technologies: ['GAS'] }] }).svc.gateIssue({ ...job })).resolves.toMatchObject({ machine_id: null })
    })
    it('BLOCK → 409 CAPABILITY_BLOCK with reasons and can_override from the permission', async () => {
      const e = await errOf(build({ configs: [ENFORCE_PLASMA], perms: { can_delete: true } }).svc.gateIssue({ ...job, machine_id: 7, user: { sub: 2, role: 'BTE' } }))
      expect(e).toBeInstanceOf(ConflictException)
      const body = e.getResponse()
      expect(body).toMatchObject({ code: 'CAPABILITY_BLOCK', machine_id: 7, technology: 'PLASMA', can_override: true })
      expect(body.reasons.map((r: Row) => r.code)).toEqual(['NO_QUICK_TODAY', 'WEEKLY_NEVER'])
      const noPerm = await errOf(build({ configs: [ENFORCE_PLASMA] }).svc.gateIssue({ ...job, machine_id: 7 }))
      expect(noPerm.getResponse().can_override).toBe(false)
    })
    it('override: reason ≥ 10 trimmed and machine-capability:delete; otherwise 400 / 403', async () => {
      const ok = await build({ configs: [ENFORCE_PLASMA], perms: { can_delete: true } }).svc.gateIssue({ ...job, machine_id: 7, override_reason: '  urgent job, QC checks all  ', user: { sub: 2, role: 'BTE' } })
      expect(ok).toMatchObject({ machine_id: 7, override_reason: 'urgent job, QC checks all' })
      expect(ok.decision?.verdict).toBe('BLOCK')
      expect(await errOf(build({ configs: [ENFORCE_PLASMA], perms: { can_delete: true } }).svc.gateIssue({ ...job, machine_id: 7, override_reason: '   short    ', user: { sub: 2, role: 'BTE' } }))).toBeInstanceOf(BadRequestException)
      expect(await errOf(build({ configs: [ENFORCE_PLASMA], perms: { can_delete: false } }).svc.gateIssue({ ...job, machine_id: 7, override_reason: 'urgent job, QC checks all', user: { sub: 2, role: 'BTE' } }))).toBeInstanceOf(ForbiddenException)
    })
    it('mode WARN never blocks: proceeds with the warnings; mode OFF machine → skipped', async () => {
      const warn = await build({ configs: [{ ...ENFORCE_PLASMA, mode: 'WARN' }] }).svc.gateIssue({ ...job, machine_id: 7 })
      expect(warn.decision).toMatchObject({ verdict: 'WARN' })
      expect(warn.override_reason).toBeNull()
      const off = await build({ configs: [{ ...ENFORCE_PLASMA, mode: 'OFF' }] }).svc.gateIssue({ ...job, machine_id: 7 })
      expect(off.decision).toMatchObject({ verdict: 'OK', skipped: true })
    })
    it('machine without config or without the technology → 400', async () => {
      expect((await errOf(build().svc.gateIssue({ ...job, machine_id: 7 }))).getResponse().code).toBe('MACHINE_NOT_CONFIGURED')
      expect((await errOf(build({ configs: [{ ...ENFORCE_PLASMA, technologies: ['GAS'] }] }).svc.gateIssue({ ...job, machine_id: 7 }))).getResponse().code).toBe('MACHINE_TECH_MISMATCH')
    })
  })

  describe('createTest', () => {
    it('server computes verdicts + result and stores the criteria snapshot; a result in the body is ignored', async () => {
      const { svc, s } = build({ configs: [ENFORCE_PLASMA] })
      await svc.createTest(5, { ...quickBody([...okReadings.slice(0, 2), { metric: 'SIZE_DEV_MM', sample_no: 2, nominal: 100, measured: 101.5 }]), result: 'PASS' } as any)
      expect(s.tests[0]).toMatchObject({ result: 'LIMITED', operator_uid: 5, qc_status: 'PENDING', suspect: null, level: 'QUICK' })
      expect(s.tests[0].criteria_snapshot.map((c: Row) => c.metric)).toEqual(['KERF_MM', 'SIZE_DEV_MM'])
      expect(s.measurements.map(m => m.verdict)).toEqual(['INFO', 'PASS', 'LIMITED'])
      expect(bangkokDate(s.tests[0].tested_at)).toBe(s.tests[0].shift_date.toISOString().slice(0, 10))
    })
    it('missing reading → 400 MISSING_READINGS, nothing written', async () => {
      const { svc, s } = build({ configs: [ENFORCE_PLASMA] })
      const e = await errOf(svc.createTest(5, quickBody(okReadings.slice(0, 2)) as any))
      expect(e).toBeInstanceOf(BadRequestException)
      expect(e.getResponse()).toMatchObject({ code: 'MISSING_READINGS' })
      expect(s.tests).toHaveLength(0)
    })
    it('photo outside capability/ or not uploaded → 400', async () => {
      expect((await errOf(build({ configs: [ENFORCE_PLASMA] }).svc.createTest(5, { ...quickBody(okReadings), photo_key: 'drawings/x.pdf' } as any))).getResponse().code).toBe('BAD_PHOTO_KEY')
      expect((await errOf(build({ configs: [ENFORCE_PLASMA], photoExists: false }).svc.createTest(5, quickBody(okReadings) as any))).getResponse().code).toBe('PHOTO_NOT_FOUND')
    })
    it('first QUICK of the week goes to QC (PENDING), later ones do not; identical values 3 days running → suspect', async () => {
      const { svc, s } = build({ configs: [ENFORCE_PLASMA] })
      const day = (iso: string) => new Date(iso)
      // Mon/Tue/Wed same readings, then Thu
      for (const iso of ['2026-12-14T01:00:00Z', '2026-12-15T01:00:00Z', '2026-12-16T01:00:00Z', '2026-12-17T01:00:00Z']) await svc.createTest(5, quickBody(okReadings) as any, day(iso))
      expect(s.tests.map(t => t.qc_status)).toEqual(['PENDING', 'NONE', 'NONE', 'NONE'])
      expect(s.tests.map(t => t.suspect)).toEqual([null, null, null, 'IDENTICAL_VALUES'])
    })
    it('WEEKLY stores max reliable length from the QUICK size tolerance', async () => {
      const { svc, s } = build({ configs: [ENFORCE_PLASMA] })
      await svc.createTest(5, { ...quickBody([{ metric: 'ERR_PER_M_MM', sample_no: 1, measured: 0.8 }]), level: 'WEEKLY', trigger: 'SCHEDULED' } as any)
      expect(s.tests[0]).toMatchObject({ result: 'LIMITED', qc_status: 'PENDING' })
      expect(Number(s.tests[0].max_reliable_len_mm)).toBe(1250)
    })
  })

  describe('QC re-measure / void (tests are immutable)', () => {
    async function withTest() {
      const b = build({ configs: [ENFORCE_PLASMA] })
      await b.svc.createTest(5, quickBody(okReadings) as any)
      return b
    }
    it('all within 0.3 → CONFIRMED; QC readings stored as source QC', async () => {
      const { svc, s } = await withTest()
      const id = s.tests[0].id
      await svc.qc(9, id, { measurements: okReadings.map(r => ({ ...r, measured: r.measured + 0.2 })) } as any)
      expect(s.tests[0]).toMatchObject({ qc_status: 'CONFIRMED', qc_result: 'PASS', qc_uid: 9 })
      expect(s.measurements.filter(m => m.source === 'QC')).toHaveLength(3)
      expect(await errOf(svc.qc(9, id, { measurements: okReadings } as any))).toBeInstanceOf(ConflictException) // only once
    })
    it('a delta over 0.3 → MISMATCH and the QC values decide (FAIL here)', async () => {
      const { svc, s } = await withTest()
      await svc.qc(9, s.tests[0].id, { measurements: [okReadings[0], okReadings[1], { ...okReadings[2], measured: 102.6 }] } as any)
      expect(s.tests[0]).toMatchObject({ qc_status: 'MISMATCH', qc_result: 'FAIL', result: 'PASS' })
    })
    it('void once; a void test takes no QC', async () => {
      const { svc, s } = await withTest()
      const id = s.tests[0].id
      await svc.voidTest(9, id, 'wrong machine picked')
      expect(s.tests[0]).toMatchObject({ void_uid: 9, void_reason: 'wrong machine picked' })
      expect(await errOf(svc.voidTest(9, id, 'again please'))).toBeInstanceOf(ConflictException)
      expect(await errOf(svc.qc(9, id, { measurements: okReadings } as any))).toBeInstanceOf(ConflictException)
    })
  })

  it('consumable changed: sets consumable_changed_at and writes a maintenance_log row', async () => {
    const { svc, s } = build({ configs: [ENFORCE_PLASMA] })
    const r = await svc.consumableChanged(5, 7, 'nozzle + electrode')
    expect(s.configs[0].consumable_changed_at).toBeInstanceOf(Date)
    expect(s.logs).toHaveLength(1)
    expect(s.logs[0]).toMatchObject({ machine_id: 7, performed_by: 'Operator One', notes: 'nozzle + electrode' })
    expect(r.maintenance_log_id).toBe(s.logs[0].id)
  })

  it('photo upload key is generated under capability/', async () => {
    const { svc, files } = build()
    const r = await svc.photoUpload('image/jpeg')
    expect(r.key).toMatch(/^capability\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.jpg$/)
    expect(files.getUploadUrl).toHaveBeenCalledWith(r.key, 'image/jpeg')
  })
})
