import { ConflictException, NotFoundException } from '@nestjs/common'
import { CapacityPlanningService } from './capacity-planning.service'
import { CAP_S1, LINES_2027, RATES_2027, STAGES } from './testing/cap-2027.fixture'

/* eslint-disable @typescript-eslint/no-explicit-any */
// Mocked Prisma over the 2027 fixture. $transaction(fn) runs fn with the same object (the tx), so call order is visible.
const RATE_ROWS = RATES_2027.map((r, i) => ({ ...r, id: i + 1, status: 'APPROVED', effective_from: new Date('2026-12-01'), effective_to: null }))

function makeDb(o: { status?: string; snapshot?: any; lines?: any[]; decisions?: any[]; capacity?: any[]; perm?: any } = {}) {
  const sc = {
    id: 1, plant: 'BIF', year: 2027, version: 1, name: 'S1', status: o.status ?? 'DRAFT', period_from: '2026-12', period_to: '2027-12',
    prod_offset_months: 1, priority_rule: 'GP_DESC', rate_as_of: new Date('2026-12-20'), result_snapshot: o.snapshot ?? null,
    source_file: null, source_sheet: null, source_checksum: null, imported_at: null, description: null,
  }
  const lines = o.lines ?? LINES_2027.map(l => ({ ...l, scenario_id: 1, origin: 'IMPORT', name: `L${l.line_no}`, customer_name: null, project_id: null, note: null }))
  const capacity = o.capacity ?? CAP_S1.map((c, i) => ({ ...c, id: i + 1, scenario_id: 1, basis: 'ACTUAL', source_ref: 'fixture', note: null }))
  let nextId = 1000
  const db: any = {
    $queryRaw: jest.fn(async () => [{ status: sc.status }]),
    $transaction: jest.fn(async (fn: any) => fn(db)),
    cap_scenario: {
      findUnique: jest.fn(async ({ where }: any) => (where.id === 1 ? sc : where.id === 2 ? { ...sc, id: 2, status: 'DRAFT' } : null)),
      findUniqueOrThrow: jest.fn(async () => sc),
      aggregate: jest.fn(async () => ({ _max: { version: 3 } })),
      create: jest.fn(async ({ data }: any) => ({ ...sc, ...data, id: 2 })),
      update: jest.fn(async ({ data }: any) => ({ ...sc, ...data })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      delete: jest.fn(),
    },
    cap_stage: { findMany: jest.fn(async () => STAGES.map(s => ({ ...s, active: true, department: s.code === 'FIT_WELD' ? 'ASSEMBLY' : 'PART', name_th: s.code }))) },
    cap_demand_line: {
      findMany: jest.fn(async ({ where, include }: any) => {
        const ls = lines.filter(l => (where?.scenario_id ?? 1) === l.scenario_id)
        return include?.decisions ? ls.map(l => ({ ...l, decisions: (o.decisions ?? []).filter(d => d.line_id === l.id) })) : ls
      }),
      findUnique: jest.fn(async ({ where }: any) => lines.find(l => l.id === where.id) ?? null),
      create: jest.fn(async ({ data }: any) => ({ ...data, id: nextId++ })),
      update: jest.fn(async ({ data }: any) => data),
      delete: jest.fn(),
      deleteMany: jest.fn(async () => ({ count: 0 })),
      aggregate: jest.fn(async () => ({ _max: { line_no: 17 } })),
    },
    cap_capacity: { findMany: jest.fn(async () => capacity), createMany: jest.fn(), findUnique: jest.fn(), upsert: jest.fn(), delete: jest.fn() },
    cap_decision: {
      findMany: jest.fn(async ({ include }: any) => (o.decisions ?? []).map(d => (include ? { ...d, line: { line_no: lines.find(l => l.id === d.line_id)!.line_no } } : d))),
      findUnique: jest.fn(async () => null),
      upsert: jest.fn(async ({ create }: any) => ({ ...create, id: nextId++ })),
      createMany: jest.fn(), deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    cap_vendor: { findMany: jest.fn(async () => [{ id: 7, code: 'NP', name: 'NP', capacity_ton_month: null }]) },
    cost_rate: { findMany: jest.fn(async () => RATE_ROWS) },
    cutting_plan_change: { createMany: jest.fn(), findMany: jest.fn(async () => []) },
    user_module_permission: { findUnique: jest.fn(async () => o.perm ?? null) },
    project: { findUnique: jest.fn(async () => ({ id: 1 })) },
  }
  return db
}
const svc = (db: any) => new CapacityPlanningService(db)
const PLANNER = { sub: 5, login: 'p', role: 'BTE' }

describe('CapacityPlanningService — DRAFT-only writes and ownership', () => {
  it.each(['APPROVED', 'SUPERSEDED', 'ARCHIVED'])('%s scenario: every write route → 409, nothing written', async status => {
    const db = makeDb({ status })
    const s = svc(db)
    const calls = [
      () => s.updateScenario(1, { name: 'x' }, 5), () => s.deleteScenario(1, 5), () => s.createLine(1, { name: 'x', product_type: 'AirPEB' }, 5),
      () => s.updateLine(101, { note: 'x' }, 5), () => s.deleteLine(101, 5), () => s.putCapacity(1, [], 5), () => s.putDecisions(1, {}, 5),
      () => s.autoSuggest(1, {}, false, 5), () => s.autoSuggest(1, {}, true, 5), () => s.approve(1, 5),
      () => s.importDemand(1, { originalname: 'a.xlsx', buffer: Buffer.from('') }, undefined, false, 5),
    ]
    for (const c of calls) await expect(c()).rejects.toBeInstanceOf(ConflictException)
    expect(db.cap_decision.createMany).not.toHaveBeenCalled()
    expect(db.cap_demand_line.create).not.toHaveBeenCalled()
    expect(db.cap_scenario.update).not.toHaveBeenCalled()
  })
  it('unknown scenario → 404', async () => {
    const db = makeDb(); db.$queryRaw.mockResolvedValue([])
    await expect(svc(db).updateScenario(9, { name: 'x' }, 5)).rejects.toBeInstanceOf(NotFoundException)
    await expect(svc(db).getScenario(9)).rejects.toBeInstanceOf(NotFoundException)
  })
  it('decision for a line of another scenario → 404, nothing written', async () => {
    const db = makeDb()
    await expect(svc(db).putDecisions(1, { rows: [{ line_id: 999, stage_id: 4, inhouse_pct: 0 }] }, 5)).rejects.toBeInstanceOf(NotFoundException)
    await expect(svc(db).putDecisions(1, { rows: [{ line_id: 101, stage_id: 4, inhouse_pct: 0, vendor_id: 99 }] }, 5)).rejects.toBeInstanceOf(NotFoundException)
    expect(db.cap_decision.upsert).not.toHaveBeenCalled()
  })
  it('manual decisions + preset are MANUAL rows and write the change log', async () => {
    const db = makeDb()
    await svc(db).putDecisions(1, { rows: [{ line_id: 101, stage_id: 4, inhouse_pct: 40, vendor_id: 7 }], presets: [{ line_id: 102, preset: 'KIT_OUT', vendor_id: 7 }] }, 5)
    const ups = db.cap_decision.upsert.mock.calls.map((c: any) => c[0].create)
    expect(ups.find((u: any) => u.line_id === 101)).toMatchObject({ stage_id: 4, period: 'ALL', inhouse_pct: 40, vendor_id: 7, origin: 'MANUAL' })
    const kit = ups.filter((u: any) => u.line_id === 102).map((u: any) => [u.stage_id, u.inhouse_pct, u.vendor_id])
    expect(kit).toEqual([[1, 100, null], [2, 100, null], [3, 100, null], [4, 0, 7], [5, 0, 7]])
    expect(db.cap_decision.deleteMany).toHaveBeenCalledWith({ where: { line_id: 102, stage_id: 1, period: { not: 'ALL' } } })
    expect(db.cap_decision.deleteMany).toHaveBeenCalledWith({ where: { line_id: 101, stage_id: 4, origin: 'AUTO', period: { not: 'ALL' } } })
    const log = db.cutting_plan_change.createMany.mock.calls[0][0].data
    expect(log.every((r: any) => r.entity === 'CAP_DEC' && r.entity_id === 1 && r.changed_by_uid === 5)).toBe(true)
  })
  it('manual tonnage needs a note', async () => {
    await expect(svc(makeDb()).updateLine(101, { tons_plan: 10 }, 5)).rejects.toThrow('note')
  })
})

describe('approve §4.7', () => {
  it('blocked while a line has NO_TONS (no THB/t for its type)', async () => {
    const db = makeDb()
    db.cost_rate.findMany.mockResolvedValue(RATE_ROWS.filter(r => r.rate_code !== 'CAP-THBT-DSN'))
    const e = await svc(db).approve(1, 5).catch(x => x)
    expect(e).toBeInstanceOf(ConflictException)
    expect(e.getResponse().blockers.map((b: any) => [b.line_no, b.flag])).toEqual([[14, 'NO_TONS'], [15, 'NO_TONS']])
    expect(db.cap_scenario.update).not.toHaveBeenCalled()
  })
  it('overload does not block; supersedes the previous APPROVED, freezes rates + totals, logs', async () => {
    const db = makeDb()
    await svc(db).approve(1, 5)
    expect(db.cap_scenario.updateMany).toHaveBeenCalledWith({ where: { plant: 'BIF', year: 2027, status: 'APPROVED' }, data: { status: 'SUPERSEDED', write_uid: 5 } })
    const upd = db.cap_scenario.update.mock.calls[0][0]
    expect(upd.data.status).toBe('APPROVED')
    expect(upd.data.result_snapshot.rates).toHaveLength(RATES_2027.length)
    expect(upd.data.result_snapshot.totals.total_tons).toBeCloseTo(14099.81, 2)
    expect(db.cap_scenario.updateMany.mock.invocationCallOrder[0]).toBeLessThan(db.cap_scenario.update.mock.invocationCallOrder[0])
    expect(db.cutting_plan_change.createMany.mock.calls[0][0].data[0]).toMatchObject({ entity: 'CAP_SCN', field: '1.status', new_value: 'APPROVED' })
  })
  it('an APPROVED scenario is computed with its snapshot rates: a later rate change does not move it', async () => {
    const live = RATE_ROWS.map(r => (r.rate_code === 'CAP-THBT-PEB' ? { ...r, value: 50000 } : r))
    const draft = makeDb(); draft.cost_rate.findMany.mockResolvedValue(live)
    const moved = (await svc(draft).getScenario(1)).totals.total_tons
    const approved = makeDb({ status: 'APPROVED', snapshot: { rates: RATES_2027 } }); approved.cost_rate.findMany.mockResolvedValue(live)
    const frozen = await svc(approved).getScenario(1)
    expect(frozen.totals.total_tons).toBeCloseTo(14099.81, 2)
    expect(frozen.rates_frozen).toBe(true)
    expect(moved).not.toBeCloseTo(14099.81, 0)
    expect(approved.cost_rate.findMany).not.toHaveBeenCalled()
  })
})

describe('copy / import', () => {
  it('copy is deep: lines, decisions re-pointed to the new lines, capacity; next version, DRAFT, copied_from', async () => {
    const db = makeDb({ status: 'APPROVED', decisions: [{ id: 1, line_id: 101, stage_id: 4, period: 'ALL', inhouse_pct: 0, vendor_id: 7, origin: 'MANUAL', note: null, write_uid: 1, write_date: new Date() }] })
    await svc(db).copyScenario(1, 5)
    expect(db.cap_scenario.create.mock.calls[0][0].data).toMatchObject({ version: 4, copied_from_id: 1, plant: 'BIF', year: 2027 })
    expect(db.cap_scenario.create.mock.calls[0][0].data.status).toBeUndefined() // DB default DRAFT
    expect(db.cap_demand_line.create).toHaveBeenCalledTimes(17)
    expect(db.cap_demand_line.create.mock.calls[0][0].data.scenario_id).toBe(2)
    expect(db.cap_decision.createMany.mock.calls[0][0].data[0]).toMatchObject({ line_id: 1000, stage_id: 4, vendor_id: 7, origin: 'MANUAL' })
    expect(db.cap_capacity.createMany.mock.calls[0][0].data).toHaveLength(4)
  })
  it('import replaces IMPORT lines only, keeps planner fields + decisions by line_no; file errors → 400 and nothing written', async () => {
    const XLSX = await import('xlsx')
    const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2027, i, 1)))
    const sheet = (rows: unknown[][]) => {
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['No.', 'โครงการ', 'ลูกค้า', 'Type', 'ปริมาณ', 'มูลค่า (MB)', 'x', 'GP %', ...MONTHS, 'Forecast-27'], ...rows], { cellDates: true }), 'รายได้ 2027')
      return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    }
    const lines = [
      { id: 101, line_no: 6, scenario_id: 1, origin: 'IMPORT', name: 'old', product_type: 'AirBuild', stage_profile: 'BU-only', firmness: 'FIRM', tons_total: 5000, value_mb_total: 37.5, value_mb_plan: 37.5, gp_pct: 0.1, monthly_revenue: { '2027-03': 37.5 }, priority_rank: 2, project_id: null, note: 'n', tons_plan: null, tons_basis: null },
      { id: 150, line_no: 18, scenario_id: 1, origin: 'MANUAL', name: 'manual', product_type: 'AirPEB', stage_profile: 'AirPEB', firmness: 'FIRM', tons_total: 10, value_mb_total: 1, value_mb_plan: 1, gp_pct: 0.1, monthly_revenue: { '2027-03': 1 }, priority_rank: null, project_id: null, note: null, tons_plan: null, tons_basis: null },
    ]
    const decisions = [{ id: 1, line_id: 101, stage_id: 3, period: 'ALL', inhouse_pct: 0, vendor_id: 7, origin: 'MANUAL', note: null }]
    const db = makeDb({ lines, decisions })
    const file = { originalname: 'sale.xlsx', buffer: sheet([[6, 'Hirose', 'SPM', 'AirBuild', 5000, 37.5, null, 0.1, 0, 0, 3.75, ...Array(9).fill(3.75), 37.5]]) }
    const dry = await svc(db).importDemand(1, file, undefined, true, 5) as any
    expect(dry.lines[0]).toMatchObject({ line_no: 6, stage_profile: 'BU-only', priority_rank: 2, tons_plan: 5000 })
    expect(dry.replaces).toBe(1)
    expect(db.cap_demand_line.deleteMany).not.toHaveBeenCalled()

    await svc(db).importDemand(1, file, undefined, false, 5)
    expect(db.cap_demand_line.deleteMany).toHaveBeenCalledWith({ where: { scenario_id: 1, origin: 'IMPORT' } })
    expect(db.cap_demand_line.create.mock.calls[0][0].data).toMatchObject({ line_no: 6, origin: 'IMPORT', stage_profile: 'BU-only', priority_rank: 2, note: 'n' })
    expect(db.cap_decision.createMany.mock.calls[0][0].data[0]).toMatchObject({ stage_id: 3, vendor_id: 7, origin: 'MANUAL' })
    expect(db.cap_scenario.update.mock.calls[0][0].data).toMatchObject({ source_file: 'sale.xlsx', source_sheet: 'รายได้ 2027' })
    expect(db.cap_scenario.update.mock.calls[0][0].data.source_checksum).toMatch(/^[0-9a-f]{64}$/)

    const db2 = makeDb({ lines, decisions })
    const badFile = { originalname: 'bad.xlsx', buffer: sheet([[1, 'x', 'y', 'AirXYZ', 1, 1, null, 0.1, 1, ...Array(11).fill(0), 1]]) }
    await expect(svc(db2).importDemand(1, badFile, undefined, false, 5)).rejects.toThrow('ไฟล์มีข้อผิดพลาด')
    expect(db2.cap_demand_line.deleteMany).not.toHaveBeenCalled()
  })
})

describe('auto-suggest + money fields', () => {
  it('apply replaces AUTO rows of the filled stages in one transaction', async () => {
    const db = makeDb()
    const r = await svc(db).autoSuggest(1, {}, false, 5)
    expect(db.cap_decision.deleteMany).toHaveBeenCalledWith({ where: { line: { scenario_id: 1 }, stage_id: { in: [1, 2, 3, 4] }, origin: 'AUTO' } })
    expect(r.after.stages.find(s => s.code === 'FIT_WELD')!.inhouse).toBeCloseTo(1300, 1)
    expect(db.cap_decision.createMany.mock.calls[0][0].data.every((d: any) => d.origin === 'AUTO')).toBe(true)
  })
  it('dry run writes nothing', async () => {
    const db = makeDb()
    const r = await svc(db).autoSuggest(1, {}, true, 5) as any
    expect(r.row_count).toBeGreaterThan(0)
    expect(db.cap_decision.createMany).not.toHaveBeenCalled()
    expect(db.cap_decision.deleteMany).not.toHaveBeenCalled()
  })
  it('without costs:view money fields are absent; with it they are present', async () => {
    const s0 = svc(makeDb())
    const without = await s0.out(PLANNER, await s0.demand(1))
    expect(without.lines[0]).not.toHaveProperty('gp_pct')
    expect(without.lines[0]).not.toHaveProperty('monthly_revenue')
    expect(without.lines[0]).not.toHaveProperty('thb_per_ton')
    expect(without.lines[0].tons_plan).toBe(1190)
    const s1 = svc(makeDb({ perm: { can_view: true } }))
    const withMoney = await s1.out(PLANNER, await s1.demand(1))
    expect(withMoney.lines[0].gp_pct).toBe(0.08)
    const params = await s0.out(PLANNER, await s0.params('2026-12-20'))
    expect(params.rates.find((r: any) => r.rate_code === 'CAP-THBT-PEB')!.value).toBeNull()
  })
})
