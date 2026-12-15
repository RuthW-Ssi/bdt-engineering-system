import { PreshopService } from './preshop/preshop.service'
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import { ManufacturingOrderService } from './manufacturing-orders.service'

// Scoped to findOne()'s stale_assembly_warnings (WO BOM-Version Hold, Sprint 20 · Task 5).
//
// A DRAFT MO's assembly_line has no WO yet (WO auto-create only runs on confirm), so if the
// referenced bom_assembly drifted from a later dispatch revision of the same (project, zone,
// sub_zone) group, there is no WO to hold — the drift is surfaced directly on the MO instead.
// Once CONFIRMED, WOs exist and the WO-level ON_HOLD banner is the correct surface (design
// Q22), so stale_assembly_warnings must stay [] there even if the underlying line IS stale —
// this test file does not re-implement REMOVED/QTY_CHANGED/SPEC_CHANGED classification, it
// only asserts findOne() wires the shared WorkOrdersService.compareAssemblyToLatest() helper
// correctly and gates it on mo.status === 'DRAFT'.

function makeLine(overrides: Partial<{ id: number; bom_assembly: Record<string, unknown> }> = {}) {
  return {
    id: 1,
    line_seq: 0,
    bom_assembly: {
      id: 100,
      dispatch_id: 10,
      assembly_mark: 'WH-CO-001',
      qty: 2,
      weight_kg: 100,
      surface_area_m2: 5,
      length_mm: 1000,
      width_mm: 200,
      height_mm: 50,
      attributes: {},
      dispatch: {
        id: 10,
        project_id: 1,
        zone_id: 1,
        sub_zone_id: null,
        project: { id: 1, project_code: 'P1', name: 'Project One' },
        zone: { id: 1, label: 'Zone A' },
        sub_zone: null,
      },
    },
    ...overrides,
  }
}

function makeMo(status: string, lines: ReturnType<typeof makeLine>[]) {
  return {
    id: 1,
    mo_code: 'MO-0001',
    status,
    primary_mark_prefix: { code: 'X01', name: 'Prefix X' },
    routing_template: { id: 1, code: 'RT-1', name: 'Routing 1', operations: [] },
    assembly_lines: lines,
  }
}

// Mirrors WorkOrdersService.isSignificantDelta() — a newer dispatch existing for
// the group (is_outdated: true) is not by itself grounds to warn. Ruling
// 2026-10-26: REV_UP / RENAMED / REMOVED always count; QTY/SPEC alone only on a
// legacy own row (the line's own rev_source null — a missing flag counts as legacy):
// SPEC_CHANGED or a qty decrease. Computed from delta_types so individual tests
// don't need to hard-code the expected significance.
function computeSignificant(cmp: { delta_types: string[]; delta_details: Record<string, unknown> | null; legacy?: boolean }) {
  const t = cmp.delta_types
  if (t.includes('REV_UP') || t.includes('RENAMED') || t.includes('REMOVED')) return true
  if (cmp.legacy === false) return false
  const qtyDelta = cmp.delta_details?.qty as { from: number; to: number } | undefined
  const isQtyDecrease = t.includes('QTY_CHANGED') && !!qtyDelta && qtyDelta.to < qtyDelta.from
  return t.includes('SPEC_CHANGED') || isQtyDecrease
}

function makeService(mo: unknown, cmpResult: { is_outdated: boolean; delta_types: string[] }) {
  const prisma = {
    manufacturing_order: { findUnique: jest.fn().mockResolvedValue(mo) },
    activity_consume: { findMany: jest.fn().mockResolvedValue([]) },
  }
  const fullCmp = { ...cmpResult, delta_details: null, latest_dispatch_id: 20 }
  const workOrders = {
    compareAssemblyToLatest: jest.fn().mockResolvedValue(fullCmp),
    isSignificantDelta: jest.fn().mockImplementation((cmp: any) => computeSignificant(cmp)),
  }
  const svc = new ManufacturingOrderService(
    prisma as any, // prisma
    {} as any, // mail
    {} as any, // codeGen
    {} as any, // alloc
    {} as any, // woAutoCreate
    workOrders as any, // workOrders
  )
  return { svc, prisma, workOrders }
}

describe('ManufacturingOrderService.findOne — stale_assembly_warnings', () => {
  it('DRAFT MO with an assembly line whose mark was changed/removed in a later dispatch revision → 1 matching entry', async () => {
    const mo = makeMo('DRAFT', [makeLine()])
    const { svc, workOrders } = makeService(mo, { is_outdated: true, delta_types: ['REMOVED'] })

    const result = await svc.findOne(1)

    expect(workOrders.compareAssemblyToLatest).toHaveBeenCalledWith(
      mo.assembly_lines[0].bom_assembly,
      { project_id: 1, zone_id: 1, sub_zone_id: null },
    )
    expect((result as any).stale_assembly_warnings).toEqual([
      { mo_assembly_line_id: 1, assembly_mark: 'WH-CO-001', delta_types: ['REMOVED'] },
    ])
  })

  it('CONFIRMED MO with the identical stale setup → stale_assembly_warnings is [] (WO-level ON_HOLD handles it instead)', async () => {
    const mo = makeMo('CONFIRMED', [makeLine()])
    const { svc, workOrders } = makeService(mo, { is_outdated: true, delta_types: ['REMOVED'] })

    const result = await svc.findOne(1)

    expect((result as any).stale_assembly_warnings).toEqual([])
    expect(workOrders.compareAssemblyToLatest).not.toHaveBeenCalled()
  })

  it('DRAFT MO where nothing changed → []', async () => {
    const mo = makeMo('DRAFT', [makeLine()])
    const { svc, workOrders } = makeService(mo, { is_outdated: false, delta_types: [] })

    const result = await svc.findOne(1)

    expect(workOrders.compareAssemblyToLatest).toHaveBeenCalled()
    expect((result as any).stale_assembly_warnings).toEqual([])
  })

  // Bugfix regression test: is_outdated is true (a newer dispatch exists for the
  // group) but the matching assembly in the latest dispatch is byte-identical
  // (same qty/weight/dims) — a real, reachable case (e.g. a re-upload that
  // reintroduces an assembly with unchanged specs), confirmed via live manual
  // verification. delta_types is genuinely empty in that case, so no warning
  // should be shown — this previously false-positived because findOne() only
  // checked cmp.is_outdated with no significance filter.
  it('DRAFT MO with an assembly line that is_outdated: true but delta_types is empty (byte-identical re-upload) → no warning', async () => {
    const mo = makeMo('DRAFT', [makeLine()])
    const { svc, workOrders } = makeService(mo, { is_outdated: true, delta_types: [] })

    const result = await svc.findOne(1)

    expect(workOrders.isSignificantDelta).toHaveBeenCalled()
    expect((result as any).stale_assembly_warnings).toEqual([])
  })
})

// getConsumeSummaryByWorkOrder (2026-09-16, for the print packet's per-WO
// traveler "Consume" table) shares a private computeConsumeByWorkOrder
// helper with getConsumeSummary (MO-wide total) — these tests lock in that
// both the per-WO breakdown and the merged MO total come out correct.
//
// Reads work_order_consume directly (2026-09-22 fix) rather than
// recomputing from activity_consume formulas at read-time — the old
// recompute silently dropped any material with no formula to evaluate, so
// a WO whose only consumable had none (no_formula_id set) printed a
// completely empty Consume table even though the WO's own real record had
// it (user report: "consume ไม่แสดง" on a printed WO traveler). Reading the
// already-computed-at-creation qty_planned directly fixes this for free —
// nothing here needs to know or care whether a material had a formula.
describe('ManufacturingOrderService — Consume Summary (per-WO and MO-wide)', () => {
  function makeConsumeService() {
    const rows = [
      { work_order_id: 10, material_id: 1, qty_planned: 40, unit: 'kg', material: { default_code: 'MAT1', name: 'Welding Wire' } },
      { work_order_id: 20, material_id: 1, qty_planned: 20, unit: 'kg', material: { default_code: 'MAT1', name: 'Welding Wire' } },
      // No formula (upsert fix, 2026-09-22) — qty_planned defaults to 0, but
      // the row (and material name) must still surface, not disappear.
      { work_order_id: 20, material_id: 2, qty_planned: 0, unit: null, material: { default_code: 'MAT2', name: 'Welding Electrode' } },
    ]
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 1, mo_code: 'MO-0001' }) },
      work_order_consume: { findMany: jest.fn().mockResolvedValue(rows) },
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any)
    return { svc, prisma }
  }

  it('getConsumeSummaryByWorkOrder groups work_order_consume rows by work_order_id, no-formula rows included', async () => {
    const { svc } = makeConsumeService()

    const byWo = await svc.getConsumeSummaryByWorkOrder(1)

    expect(byWo.get(10)).toEqual([{ material_id: 1, code: 'MAT1', name: 'Welding Wire', qty: 40, unit: 'kg' }])
    expect(byWo.get(20)).toEqual([
      { material_id: 1, code: 'MAT1', name: 'Welding Wire', qty: 20, unit: 'kg' },
      { material_id: 2, code: 'MAT2', name: 'Welding Electrode', qty: 0, unit: null },
    ])
  })

  it('getConsumeSummary merges the same two WOs into one MO-wide total (40kg + 20kg = 60kg)', async () => {
    const { svc } = makeConsumeService()

    const summary = await svc.getConsumeSummary(1)

    expect(summary).toEqual(expect.arrayContaining([
      { material_id: 1, code: 'MAT1', name: 'Welding Wire', qty: 60, unit: 'kg' },
      { material_id: 2, code: 'MAT2', name: 'Welding Electrode', qty: 0, unit: null },
    ]))
  })

  it('a WO with no work_order_consume rows contributes nothing (empty consume, not a crash)', async () => {
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 1, mo_code: 'MO-0001' }) },
      work_order_consume: { findMany: jest.fn().mockResolvedValue([]) },
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any)

    const byWo = await svc.getConsumeSummaryByWorkOrder(1)

    expect(byWo.get(30)).toBeUndefined()
  })
})

// createWorkOrder()'s consume-override loop (2026-09-22 regression) — user
// hit "Internal server error" typing an actual qty for a no-formula material
// in the Consume picker (see previewMarksImpact's qty: null materials).
// recomputeConsume() (called inside createOrAddMarks(), mocked away here via
// woAutoCreate) only ever creates a work_order_consume row for materials
// with a positive COMPUTED qty — a no-formula material never gets one, so
// the old unconditional `.update()` 404'd (Prisma P2025) the moment a user
// entered an actual for it. Fixed to upsert.
describe('ManufacturingOrderService.createWorkOrder — consume override', () => {
  function makeService(overrides: { upsert?: jest.Mock } = {}) {
    const tx = {
      work_order_consume: { upsert: overrides.upsert ?? jest.fn().mockResolvedValue({}) },
    }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 1, mo_code: 'MO-0001' }) },
      // No team_id in these DTOs — team lookup must resolve null (skips the
      // internal-team headcount cap check) rather than crash (2026-09-25).
      team: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(tx)),
    }
    const woAutoCreate = {
      createOrAddMarks: jest.fn().mockResolvedValue({ work_order_id: 900, wo_code: 'WO-00000900', created: true, marks_added: 1, marks_skipped: 0 }),
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, woAutoCreate as any, {} as any)
    return { svc, tx, woAutoCreate }
  }

  it('upserts (not just updates) a consume override for a material with no existing work_order_consume row', async () => {
    const { svc, tx } = makeService()
    const dto = { operation_id: 1, marks: [{ assembly_line_id: 1, qty: 1 }], consume: [{ material_id: 200, qty_actual: 30 }] } as any

    await svc.createWorkOrder(1, dto, 'tester', 1)

    expect(tx.work_order_consume.upsert).toHaveBeenCalledWith({
      where: { work_order_id_material_id: { work_order_id: 900, material_id: 200 } },
      create: expect.objectContaining({ work_order_id: 900, material_id: 200, qty_planned: 0, qty_actual: 30, unit: null, created_by: 'tester' }),
      update: { qty_actual: 30, updated_by: 'tester' },
    })
  })

  it('passes team_id and team_headcount through to createOrAddMarks', async () => {
    const { svc, woAutoCreate } = makeService()
    const dto = { operation_id: 1, marks: [{ assembly_line_id: 1, qty: 1 }], team_id: 7, team_headcount: 5 } as any

    await svc.createWorkOrder(1, dto, 'tester', 1)

    expect(woAutoCreate.createOrAddMarks).toHaveBeenCalledWith(
      expect.anything(), 1, 1, [{ assembly_line_id: 1, qty: 1 }], 'tester', undefined, undefined, undefined, 7, 5,
    )
  })
})

// Internal-team headcount cap (2026-09-25) — the frontend auto-fills and
// clamps team_headcount to the team's active-operator count for internal
// teams, but this is server-side enforcement of the same rule, not just UX.
// External teams have no operator roster to check against, so no cap.
describe('ManufacturingOrderService.createWorkOrder — internal team headcount cap', () => {
  function makeService(team: { team_type: string } | null, activeOperatorCount: number) {
    const tx = { work_order_consume: { upsert: jest.fn().mockResolvedValue({}) } }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 1, mo_code: 'MO-0001', status: 'IN_PROGRESS' }) },
      team: { findUnique: jest.fn().mockResolvedValue(team) },
      operator: { count: jest.fn().mockResolvedValue(activeOperatorCount) },
      $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(tx)),
    }
    const woAutoCreate = {
      createOrAddMarks: jest.fn().mockResolvedValue({ work_order_id: 900, wo_code: 'WO-00000900', created: true, marks_added: 1, marks_skipped: 0 }),
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, woAutoCreate as any, {} as any)
    return { svc, prisma, woAutoCreate }
  }

  it('rejects a headcount above the internal team\'s active operator count', async () => {
    const { svc } = makeService({ team_type: 'internal' }, 3)
    const dto = { operation_id: 1, marks: [{ assembly_line_id: 1, qty: 1 }], team_id: 7, team_headcount: 4 } as any

    await expect(svc.createWorkOrder(1, dto, 'tester', 1)).rejects.toThrow(BadRequestException)
  })

  it('allows a headcount at or under the internal team\'s active operator count', async () => {
    const { svc, woAutoCreate } = makeService({ team_type: 'internal' }, 3)
    const dto = { operation_id: 1, marks: [{ assembly_line_id: 1, qty: 1 }], team_id: 7, team_headcount: 3 } as any

    await svc.createWorkOrder(1, dto, 'tester', 1)

    expect(woAutoCreate.createOrAddMarks).toHaveBeenCalled()
  })

  it('does not cap an external team, even above its (irrelevant) operator count', async () => {
    const { svc, prisma, woAutoCreate } = makeService({ team_type: 'external' }, 0)
    const dto = { operation_id: 1, marks: [{ assembly_line_id: 1, qty: 1 }], team_id: 7, team_headcount: 20 } as any

    await svc.createWorkOrder(1, dto, 'tester', 1)

    expect(prisma.operator.count).not.toHaveBeenCalled()
    expect(woAutoCreate.createOrAddMarks).toHaveBeenCalled()
  })
})

// 2026-09-25 — reverted the 2026-09-23 auto-start behavior: user asked for
// starting the MO to go back to manual-only (Start button), so creating a WO
// must never touch the MO's own status/actual_start, regardless of the MO's
// status at create time.
describe('ManufacturingOrderService.createWorkOrder — never auto-starts the MO', () => {
  function makeService(moStatus: string) {
    const tx = {
      work_order_consume: { upsert: jest.fn().mockResolvedValue({}) },
      manufacturing_order: { update: jest.fn().mockResolvedValue({}) },
      mo_status_history: { create: jest.fn().mockResolvedValue({}) },
    }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 1, mo_code: 'MO-0001', status: moStatus }) },
      team: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(tx)),
    }
    const woAutoCreate = {
      createOrAddMarks: jest.fn().mockResolvedValue({ work_order_id: 900, wo_code: 'WO-00000900', created: true, marks_added: 1, marks_skipped: 0 }),
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, woAutoCreate as any, {} as any)
    return { svc, tx }
  }

  it.each(['CONFIRMED', 'IN_PROGRESS', 'DRAFT'])('%s MO: creating a WO leaves MO status/actual_start untouched — only the Start button does that', async (moStatus) => {
    const { svc, tx } = makeService(moStatus)
    const dto = { operation_id: 1, marks: [{ assembly_line_id: 1, qty: 1 }] } as any

    await svc.createWorkOrder(1, dto, 'tester', 42)

    expect(tx.manufacturing_order.update).not.toHaveBeenCalled()
    expect(tx.mo_status_history.create).not.toHaveBeenCalled()
  })
})

// 2026-10-01 — actual_start/actual_finish are user-typed at Complete, never
// system-stamped (replaces the 2026-09-23 Start / 2026-09-29 Complete stamps).
const ACTUALS = { actual_start: '2026-09-30T01:00:00.000Z', actual_finish: '2026-09-30T10:00:00.000Z' }

describe('ManufacturingOrderService.changeStatus — actual dates', () => {
  function makeService(fromStatus: string) {
    const tx = { manufacturing_order: { update: jest.fn().mockResolvedValue({}) }, mo_status_history: { create: jest.fn().mockResolvedValue({}) } }
    const prisma = {
      // changeStatus() ends with `return this.findOne(id)`, which needs a
      // full DETAIL_INCLUDE-shaped MO (routing_template.operations, etc.) —
      // reuse the same fixture shape the findOne() describe block above
      // already proved sufficient, rather than rediscovering every field.
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ ...makeMo(fromStatus, []), activity_consume: [] }) },
      activity_consume: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((cb: (tx: unknown) => unknown) => cb(tx)),
    }
    const mail = { log: jest.fn().mockResolvedValue({}) }
    const svc = new ManufacturingOrderService(prisma as any, mail as any, {} as any, {} as any, {} as any, {} as any)
    return { svc, tx, mail }
  }

  // Confirm needs no reason (2026-10-09, user: "ตอน confirm mo ไม่ต้องใส่เหตุผล"); other moves still do
  it('CONFIRMED → IN_PROGRESS (Start) without a reason too', async () => {
    const { svc, tx } = makeService('CONFIRMED')
    ;(svc as any).prisma.mo_assembly_line = { count: jest.fn().mockResolvedValue(1) }
    await svc.changeStatus(1, { to_status: 'IN_PROGRESS' } as any, 42, 'tester')
    expect(tx.mo_status_history.create.mock.calls[0][0].data).toMatchObject({ to_status: 'IN_PROGRESS', reason: '' })
  })

  it('DRAFT → CONFIRMED without a reason; Cancel still needs one', async () => {
    const { svc, tx } = makeService('DRAFT')
    ;(svc as any).prisma.mo_assembly_line = { count: jest.fn().mockResolvedValue(1) }
    await svc.changeStatus(1, { to_status: 'CONFIRMED' } as any, 42, 'tester')
    expect(tx.mo_status_history.create.mock.calls[0][0].data).toMatchObject({ from_status: 'DRAFT', to_status: 'CONFIRMED', reason: '' })
    await expect(makeService('DRAFT').svc.changeStatus(1, { to_status: 'CANCELLED' } as any, 42, 'tester')).rejects.toThrow('ต้องใส่เหตุผล')
  })

  it('CONFIRMED → IN_PROGRESS (Start button): status only, no actual_start', async () => {
    const { svc, tx } = makeService('CONFIRMED')

    await svc.changeStatus(1, { to_status: 'IN_PROGRESS', reason: 'Manual start' } as any, 42, 'tester')

    expect(tx.manufacturing_order.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { status: 'IN_PROGRESS', write_uid: 42 },
    })
  })

  it('IN_PROGRESS → DONE (Complete button): writes the user-typed dates and tracks them in the audit log', async () => {
    const { svc, tx, mail } = makeService('IN_PROGRESS')

    await svc.changeStatus(1, { to_status: 'DONE', reason: 'Manual complete', ...ACTUALS } as any, 42, 'tester')

    expect(tx.manufacturing_order.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: {
        status: 'DONE',
        write_uid: 42,
        actual_start: new Date(ACTUALS.actual_start),
        actual_finish: new Date(ACTUALS.actual_finish),
      },
    })
    expect(mail.log).toHaveBeenCalledWith(expect.objectContaining({
      tracking: [
        { field: 'actual_start', old_value: null, new_value: ACTUALS.actual_start },
        { field: 'actual_finish', old_value: null, new_value: ACTUALS.actual_finish },
      ],
    }))
  })

  it.each([
    [{}, 'Actual Start and Actual Finish are required'],
    [{ ...ACTUALS, actual_finish: '2026-09-30T00:59:00.000Z' }, 'Actual Finish must not be before Actual Start'],
    [{ ...ACTUALS, actual_finish: new Date(Date.now() + 60 * 60 * 1000).toISOString() }, 'Actual Start and Actual Finish must not be in the future'],
  ])('IN_PROGRESS → DONE with bad dates %j → 400 "%s", nothing written', async (dates, message) => {
    const { svc, tx } = makeService('IN_PROGRESS')

    await expect(
      svc.changeStatus(1, { to_status: 'DONE', reason: 'Manual complete', ...dates } as any, 42, 'tester'),
    ).rejects.toThrow(new BadRequestException(message))
    expect(tx.manufacturing_order.update).not.toHaveBeenCalled()
  })

  it('actual dates sent with a non-DONE transition → 400', async () => {
    const { svc, tx } = makeService('CONFIRMED')

    await expect(
      svc.changeStatus(1, { to_status: 'IN_PROGRESS', reason: 'Manual start', actual_start: ACTUALS.actual_start } as any, 42, 'tester'),
    ).rejects.toThrow(new BadRequestException('Actual dates can only be set when completing the MO'))
    expect(tx.manufacturing_order.update).not.toHaveBeenCalled()
  })

  it('IN_PROGRESS → CANCELLED: records no finish date (cancelled is not finished)', async () => {
    const { svc, tx } = makeService('IN_PROGRESS')

    await svc.changeStatus(1, { to_status: 'CANCELLED', reason: 'Manual cancel' } as any, 42, 'tester')

    expect(tx.manufacturing_order.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.not.objectContaining({ actual_finish: expect.anything() }),
    }))
  })

  // 2026-09-23 — user: "mo ต้องมี ปุ่ม complete แล้วก็ cancel ด้วย" (an
  // in-progress MO needs both Complete and Cancel, not Complete-only).
  it('IN_PROGRESS → CANCELLED (Cancel button): now allowed (previously only DONE was reachable from IN_PROGRESS), does not set actual_start', async () => {
    const { svc, tx } = makeService('IN_PROGRESS')

    await svc.changeStatus(1, { to_status: 'CANCELLED', reason: 'Order scrapped' } as any, 42, 'tester')

    expect(tx.manufacturing_order.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { status: 'CANCELLED', write_uid: 42 },
    })
  })

  it('DONE → CANCELLED: still rejected — cancel is only for DRAFT/CONFIRMED/IN_PROGRESS, not a completed MO', async () => {
    const { svc } = makeService('DONE')

    await expect(
      svc.changeStatus(1, { to_status: 'CANCELLED', reason: 'too late' } as any, 42, 'tester'),
    ).rejects.toThrow(ConflictException)
  })
})

describe('ManufacturingOrderService.updateActualDates', () => {
  function makeService(mo: Record<string, unknown> | null) {
    const prisma = {
      manufacturing_order: {
        findUnique: jest.fn().mockResolvedValue(mo && { ...makeMo(mo.status as string, []), activity_consume: [], ...mo }),
        update: jest.fn().mockResolvedValue({}),
      },
      activity_consume: { findMany: jest.fn().mockResolvedValue([]) },
      mo_status_history: { create: jest.fn() },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(prisma)),
    }
    const mail = { log: jest.fn().mockResolvedValue({}) }
    const svc = new ManufacturingOrderService(prisma as any, mail as any, {} as any, {} as any, {} as any, {} as any)
    return { svc, prisma, mail }
  }
  const OLD = { actual_start: new Date('2026-09-29T01:00:00.000Z'), actual_finish: new Date('2026-09-30T10:00:00.000Z') }

  it('404s when the MO does not exist', async () => {
    const { svc } = makeService(null)
    await expect(svc.updateActualDates(999, ACTUALS, 42)).rejects.toThrow(NotFoundException)
  })

  it('409s unless the MO is DONE', async () => {
    const { svc, prisma } = makeService({ status: 'IN_PROGRESS', ...OLD })
    await expect(svc.updateActualDates(1, ACTUALS, 42)).rejects.toThrow(
      new ConflictException('Actual dates can only be edited after the MO is DONE'),
    )
    expect(prisma.manufacturing_order.update).not.toHaveBeenCalled()
  })

  it('writes the new dates and logs an audit row tracking only the changed field', async () => {
    const { svc, prisma, mail } = makeService({ status: 'DONE', ...OLD })

    await svc.updateActualDates(1, ACTUALS, 42)

    expect(prisma.manufacturing_order.update).toHaveBeenCalledWith({
      where: { id: 1 },
      data: { actual_start: new Date(ACTUALS.actual_start), actual_finish: new Date(ACTUALS.actual_finish), write_uid: 42 },
    })
    expect(mail.log).toHaveBeenCalledWith(expect.objectContaining({
      model: 'manufacturing_order',
      res_id: 1,
      author_id: 42,
      message_type: 'audit',
      tracking: [{ field: 'actual_start', old_value: '2026-09-29T01:00:00.000Z', new_value: ACTUALS.actual_start }],
    }))
  })

  it('400s on invalid dates (finish before start), nothing written', async () => {
    const { svc, prisma } = makeService({ status: 'DONE', ...OLD })
    await expect(
      svc.updateActualDates(1, { ...ACTUALS, actual_finish: '2026-09-30T00:00:00.000Z' }, 42),
    ).rejects.toThrow(new BadRequestException('Actual Finish must not be before Actual Start'))
    expect(prisma.manufacturing_order.update).not.toHaveBeenCalled()
  })
})
describe('ManufacturingOrderService — PART MO guards', () => {
  function svcWith(mo: unknown) {
    const prisma = { manufacturing_order: { findUnique: jest.fn().mockResolvedValue(mo) } }
    return new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any)
  }
  it('refuses to create a WO on a PART MO', async () => {
    await expect(svcWith({ id: 1, status: 'CONFIRMED', kind: 'PART' }).createWorkOrder(1, { team_id: 1 } as any, 'tao', 1))
      .rejects.toThrow(new ConflictException('Work orders for MO Part are not supported yet'))
  })
  it('refuses to preview a WO on a PART MO', async () => {
    await expect(svcWith({ id: 1, status: 'CONFIRMED', kind: 'PART' }).previewWorkOrder(1, { operation_id: 1, marks: [] } as any))
      .rejects.toThrow(new ConflictException('Work orders for MO Part are not supported yet'))
  })
  it('refuses to edit a PART MO through the assembly edit route', async () => {
    await expect(svcWith({ id: 1, status: 'DRAFT', kind: 'PART' }).update(1, {} as any, 1))
      .rejects.toThrow(new ConflictException('MO 1 is an MO Part — edit it with PATCH /mo/part/1'))
  })
})

describe('ManufacturingOrderService.findAll — MO Part', () => {
  const row = (over: Record<string, unknown>) => ({
    id: 1, mo_code: 'MO-1', status: 'DRAFT', kind: 'ASSEMBLY', plan_start: null, plan_finish: null, create_date: new Date(0),
    primary_mark_prefix: { code: 'CO' }, routing_template: { id: 1, code: 'RT', name: 'R', _count: { operations: 3 } },
    _count: { assembly_lines: 2, part_lines: 0 }, ...over,
  })
  function svcWith(rows: unknown[]) {
    const prisma = { manufacturing_order: { findMany: jest.fn().mockResolvedValue(rows) } }
    return { svc: new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any), prisma }
  }
  it('returns the zone of a PART MO', async () => {
    const { svc } = svcWith([row({ id: 3, kind: 'PART', zone: { id: 4, code: 'Z1', label: 'Zone 1' }, _count: { assembly_lines: 0, part_lines: 2 } })])
    const [r] = await svc.findAll({})
    expect(r.zone).toEqual({ id: 4, code: 'Z1', label: 'Zone 1' })
  })
  it('returns kind and part_line_count', async () => {
    const { svc } = svcWith([row({ id: 2, kind: 'PART', _count: { assembly_lines: 0, part_lines: 8 } })])
    const [r] = await svc.findAll({})
    expect(r).toMatchObject({ kind: 'PART', assembly_count: 0, part_line_count: 8 })
  })
  it('project filter also matches PART MOs by their own project_id', async () => {
    const { svc, prisma } = svcWith([])
    await svc.findAll({ project_id: 5 })
    expect(prisma.manufacturing_order.findMany.mock.calls[0][0].where.OR).toEqual([
      { assembly_lines: { some: { bom_assembly: { dispatch: { project_id: 5 } } } } },
      { project_id: 5 },
    ])
  })
})

// MO follows the BOM (2026-11-26, wiki features/mo-bom-sync-plan.md §2): the
// MO takes every current assembly of its zone at full qty — no picking, no
// type choice. One live MO per zone stays, checked under a per-zone lock.
describe('ManufacturingOrderService.create — from the zone\'s BOM', () => {
  const ROW = (id: number, mark: string, qty: number, source: 'PRE_SHOP' | 'BOM_UPLOAD' = 'BOM_UPLOAD') => ({ id, assembly_mark: mark, slot: null, dispatch_id: 30, source, qty })
  function make(bom: { rows: ReturnType<typeof ROW>[]; allFullShop: boolean; empty: boolean }, existing: { id: number; mo_code: string } | null = null) {
    const tx: any = {
      manufacturing_order: { create: jest.fn().mockResolvedValue({ id: 50, mo_code: 'MO-F50' }), findFirst: jest.fn().mockResolvedValue(existing), update: jest.fn() },
      mo_assembly_line: { createMany: jest.fn() },
      mo_status_history: { create: jest.fn() },
      bom_dispatch: { findMany: jest.fn().mockResolvedValue([{ id: 30, source: bom.allFullShop ? 'BOM_UPLOAD' : 'PRE_SHOP', revision: bom.allFullShop ? 0 : 2 }]) },
      $queryRaw: jest.fn(),
    }
    const prisma = {
      routing_template: { findUnique: jest.fn().mockResolvedValue({ id: 7 }) },
      mark_prefix_master: { findUnique: jest.fn() },
      project_zone: { findFirst: jest.fn().mockResolvedValue({ id: 33 }) },
      sub_zone: { findFirst: jest.fn().mockResolvedValue({ id: 8 }) },
      manufacturing_order: { findFirst: tx.manufacturing_order.findFirst },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    }
    const lineage = { currentZoneBom: jest.fn().mockResolvedValue(bom) }
    const codeGen = { generate: jest.fn().mockResolvedValue('MO-F50') }
    const svc = new ManufacturingOrderService(prisma as any, { log: jest.fn() } as any, codeGen as any, {} as any, {} as any, {} as any, {} as any, {} as any, lineage as any)
    jest.spyOn(svc, 'findOne').mockResolvedValue({ id: 50 } as any)
    return { svc, tx, prisma, lineage, codeGen }
  }
  const FULL = { rows: [ROW(301, 'RF5', 2), ROW(302, 'RF10', 4)], allFullShop: true, empty: false }
  const DTO = { routing_template_id: 7, project_id: 16, zone_id: 33 }

  it('create takes every current BOM row at full qty, ignores assembly_lines/shop_type', async () => {
    const { svc, tx, lineage, codeGen } = make(FULL)
    await svc.create({ ...DTO, shop_type: 'PRE_SHOP', assembly_lines: [{ bom_assembly_id: 999, qty: 1 }], preshop_assemblies: [{ assembly_mark: 'X', qty: 1, parts: [] }] } as any, 1, 'tao')
    expect(lineage.currentZoneBom).toHaveBeenCalledWith(tx, { projectId: 16, zoneId: 33, subZoneId: null })
    expect(tx.manufacturing_order.create.mock.calls[0][0].data).toMatchObject({ shop_type: 'FULL_SHOP', has_preshop_op: false, project_id: 16, zone_id: 33, sub_zone_id: null, routing_template_id: 7, status: 'DRAFT' })
    expect(tx.mo_assembly_line.createMany.mock.calls[0][0].data.map((l: any) => [l.mo_id, l.bom_assembly_id, Number(l.qty), l.line_seq])).toEqual([[50, 301, 2, 0], [50, 302, 4, 1]])
    expect(codeGen.generate).toHaveBeenCalledWith(tx, 'FULL_SHOP')
  })

  it('a created MO follows the BOM from its create time (rulings 16-17)', async () => {
    const { svc, tx } = make(FULL)
    const before = Date.now()
    await svc.create(DTO as any, 1, 'tao')
    const data = tx.manufacturing_order.create.mock.calls[0][0].data
    expect(data.follows_bom).toBe(true)
    expect(data.bom_cutoff_at).toBeInstanceOf(Date)
    expect(data.bom_cutoff_at.getTime()).toBeGreaterThanOrEqual(before)
  })

  it('a new MO starts acknowledged: bom_ack_at = the create row\'s changed_at, bom_ack_history_id = its id (ruling 19)', async () => {
    const { svc, tx } = make(FULL)
    tx.mo_status_history.create.mockResolvedValueOnce({ id: 501 })
    await svc.create(DTO as any, 1, 'tao')
    const ack = tx.manufacturing_order.create.mock.calls[0][0].data.bom_ack_at
    expect(ack).toBeInstanceOf(Date)
    expect(tx.mo_status_history.create.mock.calls[0][0].data.changed_at).toBe(ack)
    expect(tx.manufacturing_order.update).toHaveBeenCalledWith({ where: { id: 50 }, data: { bom_ack_history_id: 501 } })
  })

  it('zone with no current BOM → 400 "Zone นี้ยังไม่มี BOM — รอทีม Engineer อัปโหลดก่อน"', async () => {
    const { svc, tx } = make({ rows: [], allFullShop: false, empty: true })
    await expect(svc.create(DTO as any, 1, 'tao')).rejects.toThrow(new BadRequestException('Zone นี้ยังไม่มี BOM — รอทีม Engineer อัปโหลดก่อน'))
    expect(tx.manufacturing_order.create).not.toHaveBeenCalled()
  })

  it('only pre-shop rows → shop_type PRE_SHOP, has_preshop_op true', async () => {
    const { svc, tx, codeGen } = make({ rows: [ROW(401, 'RF5', 2, 'PRE_SHOP')], allFullShop: false, empty: false })
    await svc.create(DTO as any, 1, 'tao')
    expect(tx.manufacturing_order.create.mock.calls[0][0].data).toMatchObject({ shop_type: 'PRE_SHOP', has_preshop_op: true })
    expect(codeGen.generate).toHaveBeenCalledWith(tx, 'PRE_SHOP')
  })

  it('history row "สร้าง MO จาก BOM <label>: เพิ่ม …"', async () => {
    const pre = make({ rows: [ROW(401, 'RF5', 2, 'PRE_SHOP'), ROW(402, 'RF10', 1, 'PRE_SHOP')], allFullShop: false, empty: false })
    await pre.svc.create(DTO as any, 1, 'tao')
    expect(pre.tx.mo_status_history.create).toHaveBeenCalledWith({ data: { mo_id: 50, from_status: 'DRAFT', to_status: 'DRAFT', changed_by: 'tao', changed_at: expect.any(Date),
      reason: 'สร้าง MO จาก BOM Pre-shop rev 2: เพิ่ม RF5 (ชุด 2) · เพิ่ม RF10 (ชุด 1)' } })
    // Full shop: the upload number (same helper as the BOM page)
    const full = make(FULL)
    full.tx.bom_dispatch.findMany.mockImplementation(({ where }: any) => Promise.resolve(where.id ? [{ id: 30, project_id: 16, zone_id: 33, sub_zone_id: null }] : [{ id: 29, source: 'BOM_UPLOAD', revision: 0, project_id: 16, zone_id: 33, sub_zone_id: null }, { id: 30, source: 'BOM_UPLOAD', revision: 0, project_id: 16, zone_id: 33, sub_zone_id: null }].sort((a, b) => where.source === 'BOM_UPLOAD' ? a.id - b.id : b.id - a.id)))
    await full.svc.create(DTO as any, 1, 'tao')
    expect(full.tx.mo_status_history.create.mock.calls[0][0].data.reason).toBe('สร้าง MO จาก BOM Full shop upload 2: เพิ่ม RF5 (ชุด 2) · เพิ่ม RF10 (ชุด 4)')
  })

  it('409s when the zone already has a live MO, checked under a per-zone advisory lock', async () => {
    const { svc, tx, prisma } = make(FULL, { id: 36, mo_code: 'MO-26000013' })
    await expect(svc.create(DTO as any, 1, 'tao')).rejects.toThrow('Zone นี้มี MO-26000013 อยู่แล้ว (1 zone ได้ 1 MO)')
    expect(prisma.manufacturing_order.findFirst.mock.calls[0][0].where).toEqual({
      kind: 'ASSEMBLY', status: { not: 'CANCELLED' },
      OR: [{ zone_id: 33 }, { assembly_lines: { some: { bom_assembly: { dispatch: { zone_id: 33 } } } } }],
    })
    const lock = tx.$queryRaw.mock
    expect(lock.calls[0][0].join('?')).toContain('pg_advisory_xact_lock')
    expect(lock.calls[0].slice(1)).toEqual([4201, 33])
    expect(lock.invocationCallOrder[0]).toBeLessThan(prisma.manufacturing_order.findFirst.mock.invocationCallOrder[0])
  })

  it('needs a routing, a project and a zone', async () => {
    const { svc } = make(FULL)
    await expect(svc.create({ project_id: 16, zone_id: 33 } as any, 1, 'tao')).rejects.toThrow('routing_template_id is required')
    await expect(svc.create({ routing_template_id: 7 } as any, 1, 'tao')).rejects.toThrow('project_id and zone_id')
  })

  it('an MO cannot be confirmed or started without assemblies (removed lines do not count) and a routing', async () => {
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 60, mo_code: 'MO-60', status: 'DRAFT', kind: 'ASSEMBLY', shop_type: 'PRE_SHOP', has_preshop_op: true, routing_template_id: null }) },
      mo_assembly_line: { count: jest.fn().mockResolvedValue(0) },
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any)
    await expect(svc.changeStatus(60, { to_status: 'CONFIRMED', reason: 'x' } as any, 1, 'tao')).rejects.toThrow('ยังไม่มี assembly')
    expect(prisma.mo_assembly_line.count).toHaveBeenCalledWith({ where: { mo_id: 60, removed_at: null } })
    prisma.mo_assembly_line.count.mockResolvedValue(4)
    await expect(svc.changeStatus(60, { to_status: 'CONFIRMED', reason: 'x' } as any, 1, 'tao')).rejects.toThrow('ยังไม่ได้เลือก routing')
  })
})

// Decision 4 + spec §8 (updated): the MO-page pre-shop upload is closed for every MO.
describe('ManufacturingOrderService.mergePreshop', () => {
  it('mergePreshop → 400 "อัปโหลด pre-shop ที่หน้า BOM"', async () => {
    const prisma = { manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 36, mo_code: 'MO-1', status: 'DRAFT', kind: 'ASSEMBLY', shop_type: 'PRE_SHOP' }) } }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any)
    for (const dto of [{ source: 'DISPATCH_NOTE', dry_run: true }, { source: 'PRESHOP_PDF', preshop_assemblies: [] }, { source: 'BOM', assembly_lines: [] }]) {
      await expect(svc.mergePreshop(36, dto as any, 1, 'tao')).rejects.toThrow(new BadRequestException('อัปโหลด pre-shop ที่หน้า BOM'))
    }
  })
})

// MO page BOM update button (spec §4): the read model comes from
// mo-bom-updates.ts; the service adds the MO lookup, the ack and the list badge.
describe('ManufacturingOrderService — BOM updates', () => {
  function make(mo: Record<string, unknown>) {
    const ackAt = { value: (mo.bom_ack_at as Date | null) ?? null }
    const ackId = { value: (mo.bom_ack_history_id as number | null) ?? null }
    const history = [{ id: 40, from_status: 'IN_PROGRESS', to_status: 'IN_PROGRESS', reason: 'อัปเดตตาม BOM Full shop upload 2: ลบ RF7', changed_by: 'eng', changed_at: new Date(Date.now() - 60_000) }]
    // the raw ack UPDATE moves the acked row id up to the MO's newest row (here 40)
    const tx = { manufacturing_order: { update: jest.fn() }, mo_status_history: { create: jest.fn() }, $executeRaw: jest.fn().mockImplementation(() => { ackId.value = 40; return Promise.resolve(1) }) }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockImplementation(() => Promise.resolve({ ...mo, bom_ack_at: ackAt.value, bom_ack_history_id: ackId.value })) },
      // the list's batched read (where.work_order.mo_id.in) gets one superseded mark per MO
      work_order_mark: { findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.work_order.mo_id?.in
        ? where.work_order.mo_id.in.map((mo_id: number) => ({ work_order: { mo_id } }))
        : [{ id: 1, work_order_id: 10, bom_assembly_id: 100, qty_planned: '2', qty_done: null, bom_assembly: { assembly_mark: 'RF7', status: 'INACTIVE', dispatch: { source: 'BOM_UPLOAD', revision: 0 } }, work_order: { wo_code: 'WO-10', status: 'IN_PROGRESS' } }])) },
      mo_status_history: { findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.mo_id?.in
        ? where.mo_id.in.flatMap((mo_id: number) => history.map(h => ({ ...h, mo_id })))
        : history.filter(h => (!where.changed_at || h.changed_at > where.changed_at.gt) && (!where.id || h.id > where.id.gt)))) },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    }
    Object.assign(prisma.manufacturing_order, { findMany: jest.fn().mockResolvedValue([
      { ...mo, id: 7, status: 'IN_PROGRESS', kind: 'ASSEMBLY', _count: { assembly_lines: 1, part_lines: 0 } },
      { ...mo, id: 8, status: 'CANCELLED', kind: 'ASSEMBLY', _count: { assembly_lines: 1, part_lines: 0 } },
      { ...mo, id: 9, status: 'DRAFT', kind: 'PART', _count: { assembly_lines: 0, part_lines: 3 } },
    ]) })
    Object.assign(prisma, { project_zone: { findFirst: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.project_id === 16 && where.id === 33 ? { id: 33 } : null)) } })
    const lineage = { successorOf: jest.fn().mockResolvedValue({ kind: 'gone' }), diffRows: jest.fn(), currentZoneBom: jest.fn() }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, lineage as any)
    return { svc, prisma, tx, lineage }
  }
  const MO = { id: 7, mo_code: 'MO-F7', status: 'IN_PROGRESS', kind: 'ASSEMBLY', bom_ack_at: null }

  it('ack without a row id acks every row so far, never moving back; badge drops to decisions only', async () => {
    const { svc, tx } = make(MO)
    expect((await svc.getBomUpdates(7)).badge).toBe(2) // 1 decision + 1 info
    const r = await svc.ackBomUpdates(7, 'tao')
    const [sql, ...vals] = tx.$executeRaw.mock.calls[0]
    expect(sql.join('?')).toContain('bom_ack_history_id = GREATEST(bom_ack_history_id, (SELECT max(id) FROM mo_status_history WHERE mo_id = ?))')
    expect(sql.join('?')).toContain('bom_ack_at = GREATEST(bom_ack_at, now())')
    expect(vals).toEqual([7, 7])
    expect(tx.manufacturing_order.update).not.toHaveBeenCalled()
    expect(tx.mo_status_history.create).toHaveBeenCalledWith({ data: { mo_id: 7, from_status: 'IN_PROGRESS', to_status: 'IN_PROGRESS', changed_by: 'tao', reason: 'รับทราบ BOM update' } })
    expect(r.info).toEqual([])
    expect(r.decisions).toHaveLength(1)
    expect(r.badge).toBe(1)
  })

  // Ruling 19 (C2): ack by history row id — bom_ack_at = that row's changed_at,
  // copied in SQL so the microseconds survive (a JS Date would truncate them)
  // Final re-review C/D: the acked row id is stored (info filters on id > it);
  // neither column ever moves backwards
  it('ack with seen_history_id stores that id and its changed_at, both via GREATEST; the row must belong to the MO', async () => {
    const { svc, tx, prisma } = make(MO)
    ;(prisma.mo_status_history as any).findFirst = jest.fn().mockResolvedValue({ id: 91 })
    await svc.ackBomUpdates(7, 'tao', 91)
    expect((prisma.mo_status_history as any).findFirst).toHaveBeenCalledWith({ where: { id: 91, mo_id: 7 }, select: { id: true } })
    const [sql, ...vals] = tx.$executeRaw.mock.calls[0]
    expect(sql.join('?')).toContain('SET bom_ack_history_id = GREATEST(bom_ack_history_id, ?)')
    expect(sql.join('?')).toContain('bom_ack_at = GREATEST(bom_ack_at, (SELECT changed_at FROM mo_status_history WHERE id = ? AND mo_id = ?))')
    expect(vals).toEqual([91, 91, 7, 7])
    expect(tx.manufacturing_order.update).not.toHaveBeenCalled()

    ;(prisma.mo_status_history as any).findFirst.mockResolvedValue(null)
    await expect(svc.ackBomUpdates(7, 'tao', 999)).rejects.toThrow(BadRequestException)
  })

  it('MO list rows gain bom_update_badge (non-CANCELLED ASSEMBLY MOs only); line count leaves removed lines out', async () => {
    const { svc, prisma } = make(MO)
    const rows = await svc.findAll({})
    expect(rows.map(r => [r.id, r.bom_update_badge])).toEqual([[7, 2], [8, 0], [9, 0]])
    expect((prisma.manufacturing_order as any).findMany.mock.calls[0][0].include._count).toEqual({ select: { assembly_lines: { where: { removed_at: null } }, part_lines: true } })
    // F-1: one batched read of superseded marks, then the lineage walk only for MO 7
    expect(prisma.work_order_mark.findMany).toHaveBeenCalledTimes(2)
    expect(prisma.mo_status_history.findMany).toHaveBeenCalledTimes(1)
  })

  // Security review 2026-11-30 F-1: an MO with no superseded mark on an open WO never gets the per-mark walk
  it('MO list badge: only MOs with a superseded open-WO mark are walked; acked info rows drop out', async () => {
    const { svc, prisma, lineage } = make(MO)
    ;(prisma.manufacturing_order as any).findMany.mockResolvedValue([
      { ...MO, id: 7, _count: { assembly_lines: 1, part_lines: 0 } },
      { ...MO, id: 6, bom_ack_history_id: 40, _count: { assembly_lines: 1, part_lines: 0 } },
    ])
    prisma.work_order_mark.findMany.mockImplementation(({ where }: any) => Promise.resolve(where.work_order.mo_id?.in
      ? [{ work_order: { mo_id: 7 } }]
      : [{ id: 1, work_order_id: 10, bom_assembly_id: 100, qty_planned: '2', qty_done: null, bom_assembly: { assembly_mark: 'RF7', status: 'INACTIVE', dispatch: { source: 'BOM_UPLOAD', revision: 0 } }, work_order: { wo_code: 'WO-10', status: 'IN_PROGRESS' } }]))
    const rows = await svc.findAll({})
    expect(rows.map(r => [r.id, r.bom_update_badge])).toEqual([[7, 2], [6, 0]])
    expect(lineage.successorOf).toHaveBeenCalledTimes(1)
  })

  // Ruling 22 (I4): the list badge = open decisions + info; DONE WOs are never
  // resolved; the zone BOM / renames are read once per call (shared cache)
  it('MO list badge skips DONE WOs and shares one lineage cache across MOs', async () => {
    const { svc, prisma, lineage } = make(MO)
    ;(prisma.manufacturing_order as any).findMany.mockResolvedValue([
      { ...MO, id: 7, _count: { assembly_lines: 1, part_lines: 0 } },
      { ...MO, id: 6, _count: { assembly_lines: 1, part_lines: 0 } },
    ])
    await svc.findAll({})
    for (const c of prisma.work_order_mark.findMany.mock.calls) expect(c[0].where.work_order.status).toEqual({ notIn: ['CANCELLED', 'DONE'] })
    const caches = lineage.successorOf.mock.calls.map(c => c[2])
    expect(caches).toHaveLength(2)
    expect(caches[0]).toBeDefined()
    expect(caches[0]).toBe(caches[1])
  })

  it('ack is refused for an MO Part or a CANCELLED MO; a CANCELLED MO lists nothing', async () => {
    for (const mo of [{ ...MO, kind: 'PART' }, { ...MO, status: 'CANCELLED' }]) {
      const { svc, tx, prisma } = make(mo)
      await expect(svc.ackBomUpdates(7, 'tao')).rejects.toThrow(BadRequestException)
      expect(tx.manufacturing_order.update).not.toHaveBeenCalled()
      if (mo.status === 'CANCELLED') {
        await expect(svc.getBomUpdates(7)).resolves.toEqual({ decisions: [], done_wo_info: [], info: [], badge: 0 })
        expect(prisma.work_order_mark.findMany).not.toHaveBeenCalled()
      }
    }
  })

  it('an MO Part has no BOM updates', async () => {
    const { svc, prisma } = make({ ...MO, kind: 'PART' })
    await expect(svc.getBomUpdates(7)).resolves.toEqual({ decisions: [], done_wo_info: [], info: [], badge: 0 })
    expect(prisma.work_order_mark.findMany).not.toHaveBeenCalled()
  })

  it('zone-bom-summary: no BOM → shop_type null', async () => {
    const { svc, lineage } = make(MO)
    lineage.currentZoneBom.mockResolvedValue({ rows: [], allFullShop: false, empty: true })
    await expect(svc.zoneBomSummary(16, 33)).resolves.toEqual({ assemblies: 0, shop_type: null })
    expect(lineage.currentZoneBom.mock.calls[0][1]).toEqual({ projectId: 16, zoneId: 33, subZoneId: null })
    lineage.currentZoneBom.mockResolvedValue({ rows: [{ id: 1 }, { id: 2 }], allFullShop: false, empty: false })
    await expect(svc.zoneBomSummary(16, 33)).resolves.toEqual({ assemblies: 2, shop_type: 'PRE_SHOP' })
    lineage.currentZoneBom.mockResolvedValue({ rows: [{ id: 1 }], allFullShop: true, empty: false })
    await expect(svc.zoneBomSummary(16, 33)).resolves.toEqual({ assemblies: 1, shop_type: 'FULL_SHOP' })
  })

  // Security review 2026-11-30 F-4: a zone of another project is a 400, not a quiet zero
  it('zone-bom-summary: zone not in the project → 400, BOM never read', async () => {
    const { svc, lineage } = make(MO)
    await expect(svc.zoneBomSummary(99, 33)).rejects.toThrow(BadRequestException)
    expect(lineage.currentZoneBom).not.toHaveBeenCalled()
  })
})

describe('ManufacturingOrderService.findOne — PRE_SHOP op 000', () => {
  it('puts op 000 from SYS-PRESHOP before the routing operations', async () => {
    const op000 = { id: 900, sequence: 0, op_code: 'OP-000', name: 'Build-up(Pre-Shop)', activities_snapshot: [] }
    const mo = { ...makeMo('CONFIRMED', []), shop_type: 'PRE_SHOP', has_preshop_op: true, routing_template: { id: 7, code: 'RT', name: 'R', operations: [{ id: 1, sequence: 10, op_code: 'CUT', activities_snapshot: [] }] } }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue(mo) },
      activity_consume: { findMany: jest.fn().mockResolvedValue([]) },
      mrp_routing_workcenter: { findMany: jest.fn().mockResolvedValue([op000]) },
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any)
    const r: any = await svc.findOne(1)
    expect(r.routing_template.operations.map((o: any) => o.op_code)).toEqual(['OP-000', 'CUT'])
    expect(prisma.mrp_routing_workcenter.findMany.mock.calls[0][0].where).toEqual({ template: { code: 'SYS-PRESHOP' } })
  })
})

// Every MO edit is logged — who, what (2026-10-07, user: "ทุกการแก้ไขทั้ง mo wo
// ต้องบันทึกการแก้ไขไว้ด้วยว่าใครทำอะไรแก้อะไร"). Shown in the MO History tab.
// Edit: routing and plan only — lines and type follow the BOM (2026-11-26).
describe('ManufacturingOrderService.update — MO type, routing, plan + edit log', () => {
  function make(shopType = 'PRE_SHOP', lineSource = 'PRE_SHOP') {
    const before = { id: 41, mo_code: 'MO-41', status: 'DRAFT', kind: 'ASSEMBLY', shop_type: shopType, project_id: 5, zone_id: 3, sub_zone_id: null,
      routing_template_id: 7, plan_start: null, plan_finish: null }
    const tx = {
      manufacturing_order: { update: jest.fn() },
      mo_assembly_line: { deleteMany: jest.fn(), createMany: jest.fn() },
      mo_status_history: { create: jest.fn() },
    }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue(before) },
      mo_assembly_line: {
        findMany: jest.fn().mockResolvedValue([{ bom_assembly_id: 700, qty: '2', bom_assembly: { assembly_mark: 'BUH1-3' } }]),
        count: jest.fn().mockResolvedValue(lineSource === 'PRE_SHOP' ? 1 : 0),
      },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(5) },
      routing_template: { findUnique: jest.fn().mockResolvedValue({ id: 8, code: 'RT-0008' }), findMany: jest.fn().mockResolvedValue([{ id: 7, code: 'RT-0007' }, { id: 8, code: 'RT-0008' }]) },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    }
    const svc = new ManufacturingOrderService(prisma as any, { log: jest.fn() } as any, {} as any, {} as any, {} as any, {} as any, {} as any)
    jest.spyOn(svc, 'findOne').mockResolvedValue({ id: 41 } as any)
    return { svc, tx, prisma }
  }

  // 2026-10-09, user: an MO's type is set at create and never changes.
  it('changes routing and logs it, by whom', async () => {
    const { svc, tx } = make('FULL_SHOP', 'BOM')
    await svc.update(41, { routing_template_id: 8 } as any, 1, 'tao')
    expect(tx.manufacturing_order.update.mock.calls[0][0].data).toMatchObject({ routing_template_id: 8 })
    expect(tx.mo_status_history.create.mock.calls[0][0].data).toEqual({
      mo_id: 41, from_status: 'DRAFT', to_status: 'DRAFT', changed_by: 'tao', reason: 'แก้ไข MO: Routing RT-0007 → RT-0008',
    })
  })

  // ruling 10 (2026-11-26): lines and type follow the BOM — the edit ignores them
  it('update ignores assembly_lines and shop_type (lines and removed lines untouched, no 409)', async () => {
    const { svc, tx, prisma } = make('PRE_SHOP', 'NONE')
    await svc.update(41, { shop_type: 'FULL_SHOP', assembly_lines: [{ bom_assembly_id: 999, qty: 1 }], routing_template_id: 8 } as any, 1, 'tao')
    expect(tx.manufacturing_order.update.mock.calls[0][0].data).toEqual({ routing_template_id: 8, write_uid: 1 })
    expect(tx.mo_assembly_line.deleteMany).not.toHaveBeenCalled()
    expect(tx.mo_assembly_line.createMany).not.toHaveBeenCalled()
    expect(prisma.mo_assembly_line.findMany).not.toHaveBeenCalled()
    expect(prisma.bom_assembly.findMany).not.toHaveBeenCalled()
    expect(tx.mo_status_history.create.mock.calls[0][0].data.reason).toBe('แก้ไข MO: Routing RT-0007 → RT-0008')
  })
})

describe('ManufacturingOrderService.getParts — WO allocation', () => {
  const part = (mark: string) => ({ part_mark: mark, description: null, profile: 'PL25x400', grade: 'SM520', length_mm: 10550, weight_kg: 828.17 })
  const asm = (id: number, mark: string, parts: [string, number][]) => ({
    id, assembly_mark: mark, dispatch: { project_id: 16, zone_id: 33, sub_zone_id: null },
    assembly_parts: parts.map(([m, q]) => ({ qty: q, part: part(m) })),
  })
  it('sums each part per WO from the marks it holds (non-cancelled WOs, active marks)', async () => {
    const own = [
      { bom_assembly_id: 700, qty: '2', bom_assembly: asm(700, 'BUH1-3', [['C-f1', 2]]) },
      { bom_assembly_id: 701, qty: '1', bom_assembly: asm(701, 'BUH1A-12', [['C-f1', 2], ['C-wx26', 1]]) },
    ]
    const woMarks = [
      { qty_planned: '2', work_order: { id: 9, wo_code: 'WO-9' }, bom_assembly: asm(700, 'BUH1-3', [['C-f1', 2]]) },
      { qty_planned: '1', work_order: { id: 9, wo_code: 'WO-9' }, bom_assembly: asm(701, 'BUH1A-12', [['C-f1', 2], ['C-wx26', 1]]) },
      { qty_planned: '1', work_order: { id: 8, wo_code: 'WO-8' }, bom_assembly: asm(700, 'BUH1-3', [['C-f1', 2]]) },
    ]
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 36 }) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue(own) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue(woMarks) },
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any)
    const [f1, wx26] = await svc.getParts(36)
    expect(f1).toMatchObject({ part_mark: 'C-f1', total_qty: 6, wo_breakdown: [{ wo_id: 8, wo_code: 'WO-8', qty: 2 }, { wo_id: 9, wo_code: 'WO-9', qty: 6 }] })
    expect(wx26).toMatchObject({ part_mark: 'C-wx26', wo_breakdown: [{ wo_id: 9, wo_code: 'WO-9', qty: 1 }] })
    expect(prisma.work_order_mark.findMany.mock.calls[0][0].where).toEqual({
      removed_at: null, work_order: { mo_id: 36, status: { not: 'CANCELLED' } },
    })
  })
})

describe('ManufacturingOrderService.zoneHasBom', () => {
  it('counts only active assemblies of a real BOM upload in the zone', async () => {
    const prisma = { bom_assembly: { count: jest.fn().mockResolvedValue(3) } }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any)
    await expect(svc.zoneHasBom(33)).resolves.toBe(true)
    expect(prisma.bom_assembly.count).toHaveBeenCalledWith({ where: { status: 'ACTIVE', dispatch: { zone_id: 33, source: 'BOM_UPLOAD' } } })
    prisma.bom_assembly.count.mockResolvedValue(0)
    await expect(svc.zoneHasBom(33)).resolves.toBe(false)
  })
})

// Assemblies tab shows each assembly's parts (per set) — 2026-10-08, user:
// a pre-shop MO must show which parts each assembly uses.
describe('ManufacturingOrderService.getAssemblies — parts per set', () => {
  it('returns each line with its parts in sequence order', async () => {
    const line = {
      id: 1, line_seq: 0, bom_assembly_id: 700, qty: '2',
      bom_assembly: {
        assembly_mark: 'BUH1-3', name: null, qty: '2', dispatch: { project: { name: 'P' }, zone: { label: 'Z' }, sub_zone: null, source: 'BOM_UPLOAD', revision: 3 },
        assembly_parts: [{ qty: '2', part: { part_mark: 'C-f1', profile: 'PL25x400', grade: 'SM520', length_mm: '10550', weight_kg: '828.17' } }],
      },
    }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 36, kind: 'ASSEMBLY' }) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue([line]) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue([]) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, { allocationBreakdown: jest.fn().mockResolvedValue([]) } as any, {} as any, {} as any)
    const [r] = await svc.getAssemblies(36)
    expect(r.parts).toEqual([{ part_mark: 'C-f1', profile: 'PL25x400', grade: 'SM520', length_mm: 10550, qty_per_set: 2, weight_kg: 828.17 }])
    expect(r.source_label).toBe('BOM rev 3')
    expect(prisma.mo_assembly_line.findMany.mock.calls[0][0].include.bom_assembly.include.assembly_parts).toEqual({ include: { part: true }, orderBy: { sequence: 'asc' } })
  })

  // fix round 2 (item 4): the rename cache is keyed by each line's OWN full
  // (project, zone, sub_zone) scope — an MO must not be assumed to sit in one
  // sub-zone; two lines in different sub-zones get their own pairs, not one
  // (wrongly) shared, and each scope is only fetched once.
  it('caches renamed-mark pairs per line scope — two lines in different sub-zones get their own pairs', async () => {
    const dispatchOf = (sub_zone_id: number) => ({ project_id: 3, zone_id: 5, sub_zone_id, project: { name: 'P' }, zone: { label: 'Z' }, sub_zone: { name: `S${sub_zone_id}` }, source: 'BOM_UPLOAD', revision: 1 })
    const lineA = { id: 1, line_seq: 0, bom_assembly_id: 700, qty: '2', bom_assembly: { assembly_mark: 'A', name: null, qty: '2', dispatch: dispatchOf(1), assembly_parts: [] } }
    const lineB = { id: 2, line_seq: 1, bom_assembly_id: 701, qty: '2', bom_assembly: { assembly_mark: 'B', name: null, qty: '2', dispatch: dispatchOf(2), assembly_parts: [] } }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 36, kind: 'ASSEMBLY', project_id: 3, zone_id: 5, sub_zone_id: null }) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue([lineA, lineB]) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue([]) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
    }
    const alloc = { allocationBreakdown: jest.fn().mockResolvedValue([]) }
    const pairsOf: Record<number, unknown[]> = { 1: [{ id: 901 }], 2: [{ id: 902 }] }
    const renamesFor = jest.fn().mockImplementation(({ sub_zone_id }: { sub_zone_id: number }) => Promise.resolve(pairsOf[sub_zone_id]))
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, alloc as any, {} as any, {} as any, undefined as any, { renamesFor } as any)
    await svc.getAssemblies(36)
    expect(renamesFor).toHaveBeenCalledWith({ project_id: 3, zone_id: 5, sub_zone_id: 1 })
    expect(renamesFor).toHaveBeenCalledWith({ project_id: 3, zone_id: 5, sub_zone_id: 2 })
    // one call per distinct scope — never assumed from the MO's own single scope (the extra
    // includePreshop calls are the former-names lookup, 2026-11-04)
    expect(renamesFor.mock.calls.filter((c: unknown[]) => c.length === 1)).toHaveLength(2)
    expect(alloc.allocationBreakdown).toHaveBeenCalledWith(700, [{ id: 901 }])
    expect(alloc.allocationBreakdown).toHaveBeenCalledWith(701, [{ id: 902 }])
  })
})

// A renamed mark shows its older names under it on the MO (2026-11-04) — BOM and pre-shop pairings alike
describe('ManufacturingOrderService.getAssemblies — former_marks', () => {
  it('each line carries its mark\'s older names, nearest first; none → []', async () => {
    const dispatch = { id: 10, project_id: 1, zone_id: 1, sub_zone_id: null, project: { name: 'P' }, zone: { label: 'Z' }, sub_zone: null, source: 'PRE_SHOP', revision: 0 }
    const lineOf = (id: number, mark: string) => ({ id, line_seq: id, bom_assembly_id: 700 + id, qty: '1', bom_assembly: { id: 700 + id, dispatch_id: 10, assembly_mark: mark, name: null, qty: '1', dispatch, assembly_parts: [] } })
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 86, kind: 'ASSEMBLY' }) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue([lineOf(1, '3BUH1A-12'), lineOf(2, 'BUH1-3')]) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue([]) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([
        { id: 1, kind: 'ASSEMBLY', from_mark: 'A-12', to_mark: 'BUH1A-12', dispatch_id: 9 },
        { id: 2, kind: 'ASSEMBLY', from_mark: 'BUH1A-12', to_mark: '3BUH1A-12', dispatch_id: 10 },
      ]) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([{ assembly_mark: '3BUH1A-12' }, { assembly_mark: 'BUH1-3' }]) },
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, { allocationBreakdown: jest.fn().mockResolvedValue([]) } as any, {} as any, {} as any)
    const rows = await svc.getAssemblies(86)
    expect(rows.map(r => [r.assembly_mark, r.former_marks])).toEqual([['3BUH1A-12', ['BUH1A-12', 'A-12']], ['BUH1-3', []]])
  })
})

// Per-mark production progress (user feedback 2026-10-14): every operation of the
// MO in routing order (op 000 first on pre-shop) with this mark's numbers in each
// live WO — an operation without a WO still listed. Done = QC Passed ≥ the MO's sets.
describe('ManufacturingOrderService.getAssemblies — progress per operation', () => {
  const OPS = [{ id: 900, sequence: 0, op_code: 'OP-000', name: 'Build-up(Pre-Shop)' }, { id: 101, sequence: 10, op_code: 'OP-FITUP-01', name: 'Fit-Up' }]
  const line = { id: 1, line_seq: 0, bom_assembly_id: 700, qty: '2', bom_assembly: { assembly_mark: 'BUH1-3', name: null, qty: '2', dispatch: { project: null, zone: null, sub_zone: null, source: 'BOM_UPLOAD', revision: 1 }, assembly_parts: [] } }
  const wm = (woId: number, seq: number, q: Record<string, string | null>) => ({
    bom_assembly_id: 700, qty_planned: '2', qty_not_started: null, qty_in_progress: null, qty_done: null, qty_qc_passed: null, qty_rework: null, qty_renew: null, actual_finish: null, ...q,
    work_order: { id: woId, wo_code: `WO-${woId}`, status: 'IN_PROGRESS', sequence: seq },
  })

  it('lists each operation with the WOs holding the mark and the QC-passed total', async () => {
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 51, kind: 'ASSEMBLY', shop_type: 'PRE_SHOP', has_preshop_op: true, routing_template_id: 17 }) },
      mrp_routing_workcenter: { findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.template?.code ? [OPS[0]] : OPS.slice(1))) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue([line]) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue([wm(9, 0, { qty_done: '2', qty_qc_passed: '2', actual_finish: '2026-10-14T03:30:00.000Z' })]) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, { allocationBreakdown: jest.fn().mockResolvedValue([]) } as any, {} as any, {} as any)
    const [r] = await svc.getAssemblies(51)
    expect(r.progress).toEqual([
      { sequence: 0, op_code: 'OP-000', name: 'Build-up(Pre-Shop)', need: 2, qc_passed: 2, wos: [{
        wo_id: 9, wo_code: 'WO-9', status: 'IN_PROGRESS', qty_planned: 2, qty_not_started: null, qty_in_progress: null,
        qty_done: 2, qty_qc_passed: 2, qty_rework: null, qty_renew: null, actual_finish: '2026-10-14T03:30:00.000Z',
      }] },
      { sequence: 10, op_code: 'OP-FITUP-01', name: 'Fit-Up', need: 2, qc_passed: 0, wos: [] },
    ])
    expect(prisma.work_order_mark.findMany.mock.calls[0][0].where).toEqual({
      removed_at: null, work_order: { mo_id: 51, status: { not: 'CANCELLED' } },
    })
  })

  it('a mark split across several WOs of one operation lists each with its own qty; QC Passed adds up', async () => {
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 51, kind: 'ASSEMBLY', shop_type: 'FULL_SHOP', has_preshop_op: false, routing_template_id: 17 }) },
      mrp_routing_workcenter: { findMany: jest.fn().mockResolvedValue(OPS.slice(1)) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue([{ ...line, qty: '3' }]) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue([
        { ...wm(9, 10, { qty_qc_passed: '1' }), qty_planned: '2' },
        { ...wm(10, 10, { qty_qc_passed: '1' }), qty_planned: '1' },
      ]) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, { allocationBreakdown: jest.fn().mockResolvedValue([]) } as any, {} as any, {} as any)
    const [r] = await svc.getAssemblies(51)
    expect(r.progress[0]).toMatchObject({ sequence: 10, need: 3, qc_passed: 2 })
    expect(r.progress[0].wos.map(w => [w.wo_code, w.qty_planned])).toEqual([['WO-9', 2], ['WO-10', 1]])
  })
})

// Pre-shop parts are editable on the MO (2026-10-08, user: "part ก็ต้องแก้ไขได้ด้วย").
// A part mark is one part across the MO's pre-shop data: its spec lives on
// bom_part (shared), its count per set on bom_assembly_part. A part already on
// a WO can't be removed (work_order_part cascades off bom_assembly_part).
describe('ManufacturingOrderService.updatePreshopParts', () => {
  const ROW = (id: number, partId: number, mark: string, qty: number, profile = 'PL25x400', wo = 0) => ({
    id, qty: String(qty), part_id: partId, _count: { work_order_parts: wo },
    part: { id: partId, part_mark: mark, profile, grade: 'SM520', length_mm: '10550', weight_kg: '828.17', qty: '10' },
  })
  const P = (part_mark: string, qty: number, profile = 'PL25x400') => ({ part_mark, profile, grade: 'SM520', length_mm: 10550, qty, unit_weight_kg: 828.17 })
  function make(rows = [ROW(1, 900, 'C-f1', 2), ROW(2, 901, 'C-wx58', 1)], status = 'IN_PROGRESS', source = 'PRE_SHOP', sharedWith: unknown[] = [], woMarks: unknown[] = [], revision = 0) {
    const tx = {
      bom_assembly_part: { update: jest.fn(), delete: jest.fn(), create: jest.fn(), count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.part_id ? sharedWith : rows)) },
      bom_part: { update: jest.fn(), delete: jest.fn(), create: jest.fn().mockResolvedValue({ id: 950 }), findFirst: jest.fn().mockResolvedValue(null) },
      mo_status_history: { create: jest.fn() },
      manufacturing_order: { update: jest.fn() },
      work_order_mark: { findMany: jest.fn().mockResolvedValue(woMarks) },
      work_order_event: { create: jest.fn() },
    }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 36, mo_code: 'MO-36', status, kind: 'ASSEMBLY', shop_type: 'PRE_SHOP', has_preshop_op: true }) },
      mo_assembly_line: { findFirst: jest.fn().mockResolvedValue({ id: 5, mo_id: 36, qty: '3', bom_assembly_id: 700, bom_assembly: { id: 700, assembly_mark: 'BUH1-3', dispatch_id: 14, dispatch: { source, revision } } }) },
      bom_assembly_part: { findMany: jest.fn().mockResolvedValue(rows) },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    }
    const auto = { recomputeParts: jest.fn(), recomputeDuration: jest.fn() }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, auto as any, {} as any)
    jest.spyOn(svc, 'getAssemblies').mockResolvedValue([] as any)
    return { svc, tx, auto }
  }

  it('changes count per set, spec, adds and removes parts — BOM totals follow the sets — and logs it', async () => {
    const { svc, tx } = make()
    await svc.updatePreshopParts(36, 5, [P('C-f1', 3, 'PL28x400'), P('C-x9', 4)], 1, 'tao')
    expect(tx.bom_assembly_part.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { qty: expect.anything() } })
    expect(Number(tx.bom_assembly_part.update.mock.calls[0][0].data.qty)).toBe(3)
    // spec on the shared part + its total grows by (3-2) per set × 3 sets
    expect(tx.bom_part.update.mock.calls[0][0]).toMatchObject({ where: { id: 900 }, data: { profile: 'PL28x400' } })
    expect(Number(tx.bom_part.update.mock.calls[0][0].data.qty.increment)).toBe(3)
    expect(tx.bom_part.create.mock.calls[0][0].data).toMatchObject({ dispatch_id: 14, part_mark: 'C-x9', profile: 'PL25x400' })
    expect(Number(tx.bom_part.create.mock.calls[0][0].data.qty)).toBe(12)
    expect(tx.bom_assembly_part.create.mock.calls[0][0].data).toMatchObject({ assembly_id: 700, part_id: 950 })
    expect(tx.bom_assembly_part.delete).toHaveBeenCalledWith({ where: { id: 2 } })
    expect(tx.bom_part.delete).toHaveBeenCalledWith({ where: { id: 901 } }) // no other assembly uses it
    expect(tx.mo_status_history.create.mock.calls[0][0].data).toMatchObject({ mo_id: 36, changed_by: 'tao',
      reason: 'แก้ part BUH1-3: C-f1 ต่อชุด 2 → 3 · C-f1 profile PL25x400 → PL28x400 · เพิ่ม C-x9 PL25x400 SM520 L10550 ×4/ชุด 828.17 kg/ชิ้น · ลบ C-wx58 · Rev.0 → Rev.1' })
  })

  // A part mark is one part across the MO — changing its spec changes it in
  // every assembly using it, and History says so (2026-10-08).
  it('a spec change on a part other assemblies use names them in History', async () => {
    const { svc, tx } = make(undefined, 'IN_PROGRESS', 'PRE_SHOP', [{ assembly: { assembly_mark: 'BUH1A-12' } }])
    await svc.updatePreshopParts(36, 5, [P('C-f1', 2, 'PL28x400'), P('C-wx58', 1)], 1, 'tao')
    expect(tx.mo_status_history.create.mock.calls[0][0].data.reason).toBe('แก้ part BUH1-3: C-f1 profile PL25x400 → PL28x400 (มีผลกับ BUH1A-12 ด้วย) · Rev.0 → Rev.1')
  })

  // Parts follow into WOs already issued (2026-10-09, user: WOs follow the MO).
  it('re-syncs the parts and time of every open WO carrying the mark', async () => {
    const { svc, auto, tx } = make(undefined, 'IN_PROGRESS', 'PRE_SHOP', [], [{ work_order_id: 9 }, { work_order_id: 9 }, { work_order_id: 12 }])
    await svc.updatePreshopParts(36, 5, [P('C-f1', 2), P('C-wx58', 1), P('C-x9', 4)], 1, 'tao')
    expect(auto.recomputeParts.mock.calls.map((c: any) => c[2])).toEqual([9, 12])
    expect(tx.work_order_event.create.mock.calls.map((c: any) => [c[0].data.work_order_id, c[0].data.notes])).toEqual([
      [9, 'อัปเดตตามการแก้ที่ MO: BUH1-3 เพิ่ม C-x9 PL25x400 SM520 L10550 ×4/ชุด 828.17 kg/ชิ้น'],
      [12, 'อัปเดตตามการแก้ที่ MO: BUH1-3 เพิ่ม C-x9 PL25x400 SM520 L10550 ×4/ชุด 828.17 kg/ชิ้น'],
    ])
    expect(auto.recomputeDuration.mock.calls.map((c: any) => c[1])).toEqual([9, 12])
  })

  it('a part on a WO with no withdrawal entered can be removed', async () => {
    const { svc, tx } = make([ROW(1, 900, 'C-f1', 2), ROW(2, 901, 'C-wx58', 1, 'PL20x1150', 0)])
    await svc.updatePreshopParts(36, 5, [P('C-f1', 2)], 1, 'tao')
    expect(tx.bom_assembly_part.delete).toHaveBeenCalledWith({ where: { id: 2 } })
  })

  it('a part already on a WO cannot be removed', async () => {
    const { svc } = make([ROW(1, 900, 'C-f1', 2), ROW(2, 901, 'C-wx58', 1, 'PL20x1150', 2)])
    // only a part whose withdrawal someone already entered on a WO is locked (2026-10-09)
    await expect(svc.updatePreshopParts(36, 5, [P('C-f1', 2)], 1, 'tao')).rejects.toThrow('C-wx58 กรอกยอดเบิกใน WO แล้ว — เอาออกไม่ได้')
  })

  // BOM-page pre-shop (revision ≥ 1) is Engineering's data — the MO never writes to it (mo-bom-sync-plan anti-goal)
  it('refuses a BOM-page pre-shop row (revision ≥ 1) and writes nothing', async () => {
    const { svc, tx } = make(undefined, 'IN_PROGRESS', 'PRE_SHOP', [], [], 2)
    await expect(svc.updatePreshopParts(36, 5, [P('C-f1', 3)], 1, 'tao')).rejects.toThrow('BUH1-3 มาจาก BOM — แก้ part ที่ BOM')
    expect(tx.bom_assembly_part.update).not.toHaveBeenCalled()
    expect(tx.bom_part.update).not.toHaveBeenCalled()
  })

  it('rejects bad rows, a BOM-sourced assembly and a closed MO', async () => {
    await expect(make().svc.updatePreshopParts(36, 5, [P('C-f1', 0)], 1, 'tao')).rejects.toThrow('C-f1: จำนวนต่อชุดต้องมากกว่า 0')
    await expect(make().svc.updatePreshopParts(36, 5, [], 1, 'tao')).rejects.toThrow('BUH1-3: ต้องมีอย่างน้อย 1 part')
    // a builder picks parts by size and weight — L and kg are required (2026-10-08)
    await expect(make().svc.updatePreshopParts(36, 5, [{ ...P('C-f1', 1), length_mm: 0, unit_weight_kg: 0 }], 1, 'tao')).rejects.toThrow('C-f1: ยังไม่ใส่ L · C-f1: ยังไม่ใส่ kg/ชิ้น')
    await expect(make().svc.updatePreshopParts(36, 5, [P('C-f1', 1), P('C-f1', 2)], 1, 'tao')).rejects.toThrow('part ซ้ำ: C-f1')
    await expect(make(undefined, 'IN_PROGRESS', 'BOM_UPLOAD').svc.updatePreshopParts(36, 5, [P('C-f1', 1)], 1, 'tao')).rejects.toThrow('มาจาก BOM')
    await expect(make(undefined, 'DONE').svc.updatePreshopParts(36, 5, [P('C-f1', 1)], 1, 'tao')).rejects.toThrow(ConflictException)
  })
})

describe('ManufacturingOrderService.updateActualDates — in the MO History', () => {
  it('logs old → new in Bangkok time, by whom', async () => {
    const tx = { manufacturing_order: { update: jest.fn() }, mo_status_history: { create: jest.fn() } }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 36, mo_code: 'MO-36', status: 'DONE', kind: 'ASSEMBLY', actual_start: new Date('2026-10-01T01:00:00Z'), actual_finish: new Date('2026-10-03T10:00:00Z') }) },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    }
    const svc = new ManufacturingOrderService(prisma as any, { log: jest.fn() } as any, {} as any, {} as any, {} as any, {} as any)
    jest.spyOn(svc, 'findOne').mockResolvedValue({ id: 36 } as any)
    await svc.updateActualDates(36, { actual_start: '2026-10-01T01:00:00.000Z', actual_finish: '2026-10-04T10:00:00.000Z' } as any, 1, 'tao')
    expect(tx.mo_status_history.create).toHaveBeenCalledWith({ data: { mo_id: 36, from_status: 'DONE', to_status: 'DONE', changed_by: 'tao', reason: 'แก้วันที่จริง: เสร็จ 2026-10-03 17:00 → 2026-10-04 17:00' } })
  })
})

// Real BOM for a pre-shop MO (2026-10-08, user: "ยึดตามแบบเดิมเอามาเทียบให้ user
// ดูว่าอะไรเปลี่ยนบ้างและให้ user ตัดสินใจเองแก้ไขเองทั้งหมด"): the MO compares
// its marks with the zone's real BOM; the user picks every value; the MO's own
// pre-shop rows take the result and remember which BOM row they were checked
// against (attributes.bom_ref) so the prompt goes away until a new BOM revision.
describe('ManufacturingOrderService — compare with the real BOM', () => {
  type Part = { part_mark: string; profile: string; length_mm: number; grade: string; qty: number; unit_weight_kg: number }
  const P = (m: string, profile = 'PL25x400', L = 10550, q = 2): Part => ({ part_mark: m, profile, length_mm: L, grade: 'SM520', qty: q, unit_weight_kg: 828.17 })
  const AP = (ps: Part[], wo = 0) => ps.map((p, i) => ({ id: i + 1, qty: String(p.qty), part_id: 900 + i, _count: { work_order_parts: wo }, part: { part_mark: p.part_mark, profile: p.profile, length_mm: String(p.length_mm), grade: p.grade, weight_kg: String(p.unit_weight_kg) } }))
  const LINE = (id: number, asmId: number, mark: string, qty: number, parts: Part[], attributes: object = {}) => ({
    id, bom_assembly_id: asmId, qty: String(qty), line_seq: id - 1,
    bom_assembly: { id: asmId, assembly_mark: mark, dispatch_id: 14, length_mm: '10550', weight_kg: '3561.15', attributes, dispatch: { source: 'PRE_SHOP' }, assembly_parts: AP(parts) },
  })
  const BOM = (id: number, mark: string, qty: number, parts: Part[], L = 10550, dispatch_id = 28) => ({
    id, assembly_mark: mark, qty: String(qty), dispatch_id, length_mm: String(L), weight_kg: '3561.15', assembly_parts: AP(parts),
  })
  function make(lines: unknown[], bom: unknown[], planned: unknown[] = [], woMarks: unknown[] = [], alias?: unknown) {
    const tx = {
      mo_assembly_line: { update: jest.fn(), createMany: jest.fn(), delete: jest.fn() },
      bom_assembly: { update: jest.fn() },
      // an assembly's own parts (applyParts) come from the line fixture; "who else uses this part" → none
      bom_assembly_part: { update: jest.fn(), delete: jest.fn(), create: jest.fn(), count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.part_id ? [] : ((lines as any[]).find(l => l.bom_assembly_id === where.assembly_id)?.bom_assembly.assembly_parts ?? []).map((r: any) => ({ ...r, part: { ...r.part, id: r.part_id } })))) },
      bom_part: { update: jest.fn(), delete: jest.fn(), create: jest.fn().mockResolvedValue({ id: 950 }), findFirst: jest.fn().mockResolvedValue(null) },
      mo_status_history: { create: jest.fn() },
      manufacturing_order: { update: jest.fn() },
      work_order_mark: { findMany: jest.fn().mockResolvedValue(woMarks) },
      work_order_event: { create: jest.fn() },
      bom_mark_rename: { updateMany: jest.fn() },
    }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 46, mo_code: 'MO-23', status: 'DRAFT', kind: 'ASSEMBLY', shop_type: 'PRE_SHOP', has_preshop_op: true, project_id: 3, zone_id: 6, sub_zone_id: null }) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue(lines) },
      bom_dispatch: { findFirst: jest.fn().mockResolvedValue(bom.length ? { id: 28, revision: 1, uploaded_at: new Date('2026-10-08T10:57:00Z') } : null),
        count: jest.fn().mockResolvedValue(1), findMany: jest.fn().mockResolvedValue([{ id: 28, project_id: 3, zone_id: 6, sub_zone_id: null }]) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue(bom) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue(planned) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    }
    const svc = new ManufacturingOrderService(prisma as any, { log: jest.fn() } as any, {} as any, {} as any, { recomputeParts: jest.fn(), recomputeDuration: jest.fn() } as any, {} as any, new PreshopService(), alias as any)
    jest.spyOn(svc as any, 'assertQtyWithinRemaining').mockResolvedValue(undefined)
    jest.spyOn(svc, 'findOne').mockResolvedValue({ id: 46 } as any)
    return { svc, tx, prisma }
  }

  // QA review F-004: Rev bumps only when the printed data changes — a plain keep doesn't
  it('keeping the MO values bumps no Rev; taking a BOM value does', async () => {
    const keep = make([LINE(1, 701, 'BUH1-3', 2, [P('C-f1')])], [{ ...BOM(3002, 'BUH1-3', 6, [P('C-f1')]), width_mm: '400' }])
    await keep.svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1-3', action: 'keep' }] } as any, 1, 'tao')
    expect(keep.tx.manufacturing_order.update).not.toHaveBeenCalled()
    expect(keep.tx.mo_status_history.create.mock.calls[0][0].data.reason).toBe('เทียบกับ BOM จริง (rev 1): BUH1-3 เก็บค่าเดิม')
  })

  // every value is compared with the real BOM (2026-10-09, user: "ต้องเปรียบเทียบกันทุกค่า")
  it('a mark differing from the BOM only in name / W / H / area is "changed"', async () => {
    for (const v of [{ name: 'BUILT-UP H' }, { width_mm: '400' }, { height_mm: '1200' }, { surface_area_m2: '42.708' }]) {
      const { svc } = make([LINE(1, 701, 'BUH1-3', 2, [P('C-f1')])], [{ ...BOM(3002, 'BUH1-3', 6, [P('C-f1')]), ...v }])
      const r = await svc.bomCompare(46)
      expect(r.rows[0].status).toBe('changed')
    }
  })

  it('links to the real BOM row only when every value is the BOM\'s', async () => {
    const bomRow = { ...BOM(3002, 'BUH1-3', 6, [P('C-f1')]), name: 'BUILT-UP H', width_mm: '400' }
    const final = { qty: 2, name: 'BUILT-UP H', length_mm: 10550, width_mm: 400, height_mm: null, weight_kg: 3561.15, surface_area_m2: null, parts: [P('C-f1')] }
    const linked = make([LINE(1, 701, 'BUH1-3', 2, [P('C-f1')])], [bomRow])
    await linked.svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1-3', action: 'apply', final }] } as any, 1, 'tao')
    expect(linked.tx.mo_assembly_line.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ bom_assembly_id: 3002 }) }))

    const own = make([LINE(1, 701, 'BUH1-3', 2, [P('C-f1')])], [bomRow])
    await own.svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1-3', action: 'apply', final: { ...final, width_mm: 450 } }] } as any, 1, 'tao')
    expect(own.tx.mo_assembly_line.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ bom_assembly_id: 3002 }) }))
    const data = own.tx.bom_assembly.update.mock.calls[0][0].data
    expect([data.name, Number(data.width_mm)]).toEqual(['BUILT-UP H', 450])
    expect(own.tx.mo_status_history.create.mock.calls[0][0].data.reason).toContain('BUH1-3 Name — → BUILT-UP H · BUH1-3 W — → 450')
  })

  it('compares each MO mark with the BOM; lists marks only in the MO and only in the BOM', async () => {
    const { svc } = make(
      [LINE(1, 700, 'BUH1A-14', 5, [P('C-f2')]), LINE(2, 701, 'BUH1-3', 2, [P('C-f1', 'PL28x400')]), LINE(3, 702, 'BUH9', 1, [P('C-x1')])],
      [BOM(3001, 'BUH1A-14', 15, [P('C-f2')]), BOM(3002, 'BUH1-3', 6, [P('C-f1')]), BOM(3003, 'BUH1C-20', 4, [P('C-f40')])],
    )
    const r = await svc.bomCompare(46)
    expect(r.bom).toMatchObject({ dispatch_id: 28, revision: 1 })
    expect(r.rows.map((x: any) => [x.assembly_mark, x.status, x.reviewed, x.bom?.assembly_id ?? null])).toEqual([
      ['BUH1A-14', 'same', false, 3001], ['BUH1-3', 'changed', false, 3002], ['BUH9', 'not_in_bom', false, null],
    ])
    expect(r.rows[1].bom?.qty).toBe(6) // the zone's total — shown, not forced
    expect(r.bom_only.map((x: any) => [x.assembly_mark, x.assembly_id, x.qty])).toEqual([['BUH1C-20', 3003, 4]])
    expect(r.pending).toBe(3)
  })

  it('a mark already checked against this BOM row is not pending', async () => {
    const { svc } = make([LINE(1, 700, 'BUH1A-14', 5, [P('C-f2')], { bom_ref: { assembly_id: 3001 } })], [BOM(3001, 'BUH1A-14', 15, [P('C-f2')])])
    const r = await svc.bomCompare(46)
    expect([r.rows[0].reviewed, r.pending]).toEqual([true, 0])
  })

  it('applies what the user chose, keeps / removes / adds marks, and logs it all', async () => {
    const { svc, tx } = make(
      [LINE(1, 701, 'BUH1-3', 2, [P('C-f1', 'PL28x400')]), LINE(2, 702, 'BUH9', 1, [P('C-x1')]), LINE(3, 703, 'BUH7', 1, [P('C-y1')])],
      [BOM(3002, 'BUH1-3', 6, [P('C-f1')]), BOM(3003, 'BUH1C-20', 4, [P('C-f40')])],
    )
    await svc.linkBom(46, {
      dispatch_id: 28,
      marks: [
        { assembly_mark: 'BUH1-3', action: 'apply', final: { qty: 2, length_mm: 10550, weight_kg: 3561.15, parts: [P('C-f1')] } },
        { assembly_mark: 'BUH9', action: 'keep' },
        { assembly_mark: 'BUH7', action: 'remove' },
      ],
      add: [{ bom_assembly_id: 3003, qty: 2 }],
    } as any, 1, 'tao')
    // taken exactly as the BOM has it → linked to the real BOM row (2026-10-09)
    expect(tx.mo_assembly_line.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { bom_assembly_id: 3002, qty: expect.anything() } })
    expect(tx.bom_assembly.update).toHaveBeenCalledWith({ where: { id: 702 }, data: { attributes: { bom_ref: { assembly_id: null, dispatch_id: 28, revision: 1 } } } })
    expect(tx.mo_assembly_line.delete).toHaveBeenCalledWith({ where: { id: 3 } })
    expect(tx.mo_assembly_line.createMany.mock.calls[0][0].data).toEqual([expect.objectContaining({ mo_id: 46, bom_assembly_id: 3003, line_seq: 3 })])
    expect(tx.mo_status_history.create.mock.calls[0][0].data).toMatchObject({ changed_by: 'tao', reason:
      'เทียบกับ BOM จริง (rev 1): BUH1-3 ผูกกับ BOM จริง · BUH1-3 C-f1 profile PL28x400 → PL25x400 · BUH9 เก็บค่าเดิม (ไม่มีใน BOM) · เอา BUH7 ออกจาก MO · เพิ่ม BUH1C-20 (ชุด 2) จาก BOM · BUH1C-20 part C-f40 PL25x400 SM520 L10550 ×2/ชุด 828.17 kg/ชิ้น' })
  })

  it('a mark on a WO cannot be removed; sets stay above what WOs planned', async () => {
    const lines = [LINE(1, 701, 'BUH1-3', 2, [P('C-f1')])]
    const planned = [{ bom_assembly_id: 701, qty_planned: '2', work_order: { source_routing_op_id: 5 } }]
    const { svc } = make(lines, [BOM(3002, 'BUH1-3', 6, [P('C-f1')])], planned)
    await expect(svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1-3', action: 'remove' }] } as any, 1, 'tao')).rejects.toThrow('BUH1-3 มีใน WO แล้ว')
    await expect(svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1-3', action: 'apply', final: { qty: 1, length_mm: 10550, weight_kg: 3561.15, parts: [P('C-f1')] } }] } as any, 1, 'tao')).rejects.toThrow('ออก WO ไปแล้ว 2 ชุด')
  })

  // mark/part renamed between dispatch versions (2026-10-21) — pre-pairs a
  // Full shop mark renamed in the BOM; pre-shop marks are never pre-paired.
  const full = (l: any) => ({ ...l, bom_assembly: { ...l.bom_assembly, dispatch: { source: 'BOM_UPLOAD' } } })
  const aliasOf = (...rows: any[]) => ({ renamesFor: jest.fn().mockResolvedValue(rows), markUsed: jest.fn() })

  // fix round 1: a confirmed rename resolves the line directly (like any other
  // matched BOM row) — no more candidate guessing for it, and applying needs
  // no explicit pair_with (the row's own `bom` already carries the target).
  it('a mark renamed on the BOM page resolves directly to its current BOM row; applying it marks the pair used', async () => {
    const alias = aliasOf({ id: 7, kind: 'ASSEMBLY', from_mark: 'BUH1B-18', to_mark: '3BUH1B-18', dispatch_id: 28 })
    const { svc, tx } = make([full(LINE(1, 701, 'BUH1B-18', 2, [P('C-f1')]))], [BOM(3010, '3BUH1B-18', 6, [P('C-f1')]), BOM(3011, 'ZZ9', 1, [P('Q', 'PL1x1', 1, 1)])], [], [], alias)
    const r: any = await svc.bomCompare(46)
    expect(r.rows[0]).toMatchObject({ status: 'same', bom: { assembly_id: 3010 }, renamed_to: { assembly_id: 3010, assembly_mark: '3BUH1B-18', rename_id: 7 } })
    expect(r.rows[0].candidates).toBeUndefined()

    await svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1B-18', action: 'apply', final: { qty: 2, length_mm: 10550, weight_kg: 3561.15, parts: [] } }] } as any, 1, 'tao')
    expect(tx.mo_assembly_line.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { bom_assembly_id: 3010, qty: expect.anything() } })
    expect(alias.markUsed).toHaveBeenCalledWith(tx, [7])
  })

  // final review CRITICAL: "keep" on a same-valued pre-paired row still moves
  // the line onto the renamed target — the pair is used and History says so
  it('keep on a same-valued renamed row marks the pair used and logs the rename', async () => {
    const alias = aliasOf({ id: 7, kind: 'ASSEMBLY', from_mark: 'BUH1B-18', to_mark: '3BUH1B-18', dispatch_id: 28 })
    const { svc, tx } = make([full(LINE(1, 701, 'BUH1B-18', 2, [P('C-f1')]))], [BOM(3010, '3BUH1B-18', 6, [P('C-f1')])], [], [], alias)
    await svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1B-18', action: 'keep' }] } as any, 1, 'tao')
    expect(tx.mo_assembly_line.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { bom_assembly_id: 3010, qty: expect.anything() } })
    expect(alias.markUsed).toHaveBeenCalledWith(tx, [7])
    expect(tx.mo_status_history.create.mock.calls[0][0].data.reason).toContain('3BUH1B-18 ชื่อ mark BUH1B-18 → 3BUH1B-18')
  })

  // CRITICAL (fix round 1, Review Focus 1): a reused name must never recapture
  // another piece — the old A line follows its OWN confirmed pair to B, never
  // a later, unrelated A that reuses the freed name; that new A stays visible
  // (free) in the pool instead of being hidden as "already in this MO".
  it('name reuse: an old A line with a confirmed A→B pair resolves to B, never a new unrelated A reusing the name', async () => {
    const alias = aliasOf({ id: 9, kind: 'ASSEMBLY', from_mark: 'A', to_mark: 'B', dispatch_id: 28 })
    const { svc } = make([full(LINE(1, 701, 'A', 2, [P('C-f1')]))], [BOM(3020, 'B', 6, [P('C-f1')]), BOM(3021, 'A', 3, [P('C-z9')])], [], [], alias)
    const r: any = await svc.bomCompare(46)
    expect(r.rows[0]).toMatchObject({ assembly_mark: 'A', bom: { assembly_id: 3020, assembly_mark: 'B' }, renamed_to: { assembly_id: 3020, assembly_mark: 'B', rename_id: 9 } })
    expect(r.pool.map((p: any) => p.assembly_mark)).toEqual(['A'])
  })

  // multi-hop (fix round 1 minor): A→B→C marks EVERY hop's pair used, not just the last
  it('a multi-hop rename (A→B→C) resolves to C and marks every hop used', async () => {
    const alias = aliasOf(
      { id: 10, kind: 'ASSEMBLY', from_mark: 'A', to_mark: 'B', dispatch_id: 20 },
      { id: 11, kind: 'ASSEMBLY', from_mark: 'B', to_mark: 'C', dispatch_id: 28 },
    )
    const { svc, tx } = make([full(LINE(1, 701, 'A', 2, [P('C-f1')]))], [BOM(3030, 'C', 6, [P('C-f1')])], [], [], alias)
    const r: any = await svc.bomCompare(46)
    expect(r.rows[0].renamed_to).toMatchObject({ assembly_id: 3030, assembly_mark: 'C', rename_id: 11 })

    await svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'A', action: 'apply', final: { qty: 2, length_mm: 10550, weight_kg: 3561.15, parts: [] } }] } as any, 1, 'tao')
    expect(tx.mo_assembly_line.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { bom_assembly_id: 3030, qty: expect.anything() } })
    expect(alias.markUsed).toHaveBeenCalledWith(tx, [10, 11])
  })

  // fix round 2 (item 1, slot case): the target row sits at dispatch 20 (its
  // own "current" in that slot); a DIFFERENT slot's later rename (dispatch 25)
  // must never reach it — bounded by the TARGET's own dispatch_id, not the
  // scope's overall latest (28 here).
  it('part chain bounded by the TARGET row\'s own dispatch: a different, later slot\'s rename never reaches it, and isn\'t stuck', async () => {
    const alias = aliasOf(
      { id: 20, kind: 'PART', from_mark: 'C-x', to_mark: 'C-y', dispatch_id: 20 },
      { id: 21, kind: 'PART', from_mark: 'C-y', to_mark: 'C-z', dispatch_id: 25 }, // a different slot's later rename
    )
    const { svc, tx } = make([full(LINE(1, 701, 'BUH1-3', 2, [P('C-x', 'PL12x150', 300, 4)]))], [BOM(3002, 'BUH1-3', 6, [P('C-y', 'PL12x150', 300, 4)], 10550, 20)], [], [{ id: 61, work_order_id: 5 }], alias)
    const r: any = await svc.bomCompare(46)
    expect(r.rows[0].part_pairs).toEqual([{ from: 'C-x', to: 'C-y', how: 'rename' }])

    tx.bom_assembly_part.findMany = jest.fn(({ where }: any) => Promise.resolve(where.assembly_id === 701 ? [{ id: 1, part: { part_mark: 'C-x' } }] : [{ id: 2, part: { part_mark: 'C-y' } }]))
    ;(tx as any).work_order_part = { findMany: jest.fn().mockResolvedValue([{ id: 900, work_order_id: 5, bom_assembly_part_id: 1, updated_by: 'tao', work_order: { wo_code: 'WO-1' } }]), update: jest.fn(), delete: jest.fn() }
    ;(tx as any).work_order_mark.updateMany = jest.fn()
    await svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1-3', action: 'apply', final: { qty: 2, length_mm: 10550, weight_kg: 3561.15, parts: [] } }] } as any, 1, 'tao')
    expect((tx as any).work_order_part.update).toHaveBeenCalledWith({ where: { id: 900 }, data: { bom_assembly_part_id: 2 } })
    expect(alias.markUsed).toHaveBeenCalledWith(tx, [20])
  })

  // fix round 2 (item 1, furthest-hop fallback): both hops are within bound
  // this time (target dispatch 21), but this version's own parts only carry
  // the INTERMEDIATE name — must land there, not fall straight past it to C-x.
  it('falls back to the FURTHEST hop that IS among this version\'s own parts, not straight to the original name', async () => {
    const alias = aliasOf(
      { id: 22, kind: 'PART', from_mark: 'C-x', to_mark: 'C-y', dispatch_id: 20 },
      { id: 23, kind: 'PART', from_mark: 'C-y', to_mark: 'C-z', dispatch_id: 21 },
    )
    const { svc, tx } = make([full(LINE(1, 701, 'BUH1-3', 2, [P('C-x', 'PL12x150', 300, 4)]))], [BOM(3002, 'BUH1-3', 6, [P('C-y', 'PL12x150', 300, 4)], 10550, 21)], [], [{ id: 61, work_order_id: 5 }], alias)
    tx.bom_assembly_part.findMany = jest.fn(({ where }: any) => Promise.resolve(where.assembly_id === 701 ? [{ id: 1, part: { part_mark: 'C-x' } }] : [{ id: 2, part: { part_mark: 'C-y' } }]))
    ;(tx as any).work_order_part = { findMany: jest.fn().mockResolvedValue([{ id: 900, work_order_id: 5, bom_assembly_part_id: 1, updated_by: 'tao', work_order: { wo_code: 'WO-1' } }]), update: jest.fn(), delete: jest.fn() }
    ;(tx as any).work_order_mark.updateMany = jest.fn()
    await svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1-3', action: 'apply', final: { qty: 2, length_mm: 10550, weight_kg: 3561.15, parts: [] } }] } as any, 1, 'tao')
    expect((tx as any).work_order_part.update).toHaveBeenCalledWith({ where: { id: 900 }, data: { bom_assembly_part_id: 2 } })
    expect(alias.markUsed).toHaveBeenCalledWith(tx, [22])
  })

  // fix round 2 (item 2, Task 10 contract): re-sending the row's own pre-paired
  // target as pair_with must not be refused — it's not in the free pool any
  // more (it's already resolved), but that's not an error for this specific id.
  it('pair_with naming the row\'s own pre-paired target is a no-op, same as leaving it out', async () => {
    const alias = aliasOf({ id: 30, kind: 'ASSEMBLY', from_mark: 'BUH1B-18', to_mark: '3BUH1B-18', dispatch_id: 28 })
    const { svc, tx } = make([full(LINE(1, 701, 'BUH1B-18', 2, [P('C-f1')]))], [BOM(3010, '3BUH1B-18', 6, [P('C-f1')])], [], [], alias)
    await svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1B-18', action: 'apply', pair_with: 3010, final: { qty: 2, length_mm: 10550, weight_kg: 3561.15, parts: [] } }] } as any, 1, 'tao')
    expect(tx.mo_assembly_line.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { bom_assembly_id: 3010, qty: expect.anything() } })
    expect(alias.markUsed).toHaveBeenCalledWith(tx, [30])
  })

  // fix round 2 (item 3): an existing direct-match line (B) and an old line
  // renamed onto that same B (A→B) can't both land on assembly 3040.
  it('rejects two MO lines resolving onto the same BOM assembly with a plain Thai 400', async () => {
    const alias = aliasOf({ id: 40, kind: 'ASSEMBLY', from_mark: 'A', to_mark: 'B', dispatch_id: 28 })
    const { svc } = make([full(LINE(1, 701, 'A', 2, [P('C-f1')])), full(LINE(2, 702, 'B', 2, [P('C-f1')]))], [BOM(3040, 'B', 6, [P('C-f1')])], [], [], alias)
    await expect(svc.linkBom(46, { dispatch_id: 28, marks: [
      { assembly_mark: 'A', action: 'apply', final: { qty: 2, length_mm: 10550, weight_kg: 3561.15, parts: [] } },
      { assembly_mark: 'B', action: 'apply', final: { qty: 2, length_mm: 10550, weight_kg: 3561.15, parts: [] } },
    ] } as any, 1, 'tao')).rejects.toThrow('A และ B ชี้ไปที่ mark เดียวกันใน BOM — เลือกได้แค่ตัวเดียว')
  })

  it('a pre-shop mark is never pre-paired (manual pairing stays for those)', async () => {
    const alias = aliasOf({ id: 7, kind: 'ASSEMBLY', from_mark: 'BUH1B-18', to_mark: '3BUH1B-18', dispatch_id: 28 })
    const { svc } = make([LINE(1, 701, 'BUH1B-18', 2, [P('C-f1')])], [BOM(3010, '3BUH1B-18', 6, [P('C-f1')])], [], [], alias)
    const r: any = await svc.bomCompare(46)
    expect(r.rows[0].renamed_to).toBeNull()
  })

  it('part renames pre-fill part_pairs', async () => {
    const alias = aliasOf({ id: 8, kind: 'PART', from_mark: 'C-x', to_mark: '3C-x', dispatch_id: 28 })
    const { svc } = make([full(LINE(1, 701, 'BUH1-3', 2, [P('C-f1'), P('C-x', 'PL12x150', 300, 4)]))], [BOM(3002, 'BUH1-3', 6, [P('C-f1'), P('3C-x', 'PL12x150', 300, 4)])], [], [], alias)
    const r: any = await svc.bomCompare(46)
    expect(r.rows[0].part_pairs).toEqual([{ from: 'C-f1', to: 'C-f1', how: 'name' }, { from: 'C-x', to: '3C-x', how: 'rename' }])
  })

  it('MO switch moves a WO withdrawal through a part rename and marks that pair used', async () => {
    const alias = aliasOf({ id: 8, kind: 'PART', from_mark: 'C-x', to_mark: '3C-x', dispatch_id: 28 })
    const { svc, tx } = make([full(LINE(1, 701, 'BUH1-3', 2, [P('C-x', 'PL12x150', 300, 4)]))], [BOM(3002, 'BUH1-3', 6, [P('3C-x', 'PL12x150', 300, 4)])], [], [{ id: 61, work_order_id: 5 }], alias)
    tx.bom_assembly_part.findMany = jest.fn(({ where }: any) => Promise.resolve(where.assembly_id === 701 ? [{ id: 1, part: { part_mark: 'C-x' } }] : [{ id: 2, part: { part_mark: '3C-x' } }]))
    ;(tx as any).work_order_part = { findMany: jest.fn().mockResolvedValue([{ id: 900, work_order_id: 5, bom_assembly_part_id: 1, updated_by: 'tao', work_order: { wo_code: 'WO-1' } }]), update: jest.fn(), delete: jest.fn() }
    ;(tx as any).work_order_mark.updateMany = jest.fn()
    await svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1-3', action: 'apply', final: { qty: 2, length_mm: 10550, weight_kg: 3561.15, parts: [] } }] } as any, 1, 'tao')
    expect((tx as any).work_order_part.update).toHaveBeenCalledWith({ where: { id: 900 }, data: { bom_assembly_part_id: 2 } })
    expect(alias.markUsed).toHaveBeenCalledWith(tx, [8])
  })

  // fix round 1 (item 4): a part-rename pair whose target isn't actually among
  // this version's own parts (bounded by the target dispatch) falls back to
  // the part's own name — never a target that doesn't exist here.
  it('a part rename bounded by the target version falls back to the same name when the target part isn\'t there', async () => {
    const alias = aliasOf({ id: 12, kind: 'PART', from_mark: 'C-x', to_mark: '9C-x', dispatch_id: 28 })
    const { svc, tx } = make([full(LINE(1, 701, 'BUH1-3', 2, [P('C-x', 'PL12x150', 300, 4)]))], [BOM(3002, 'BUH1-3', 6, [P('C-x', 'PL12x150', 300, 4)])], [], [{ id: 61, work_order_id: 5 }], alias)
    tx.bom_assembly_part.findMany = jest.fn(({ where }: any) => Promise.resolve(where.assembly_id === 701 ? [{ id: 1, part: { part_mark: 'C-x' } }] : [{ id: 2, part: { part_mark: 'C-x' } }]))
    ;(tx as any).work_order_part = { findMany: jest.fn().mockResolvedValue([{ id: 900, work_order_id: 5, bom_assembly_part_id: 1, updated_by: 'tao', work_order: { wo_code: 'WO-1' } }]), update: jest.fn(), delete: jest.fn() }
    ;(tx as any).work_order_mark.updateMany = jest.fn()
    await svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1-3', action: 'apply', final: { qty: 2, length_mm: 10550, weight_kg: 3561.15, parts: [] } }] } as any, 1, 'tao')
    expect((tx as any).work_order_part.update).toHaveBeenCalledWith({ where: { id: 900 }, data: { bom_assembly_part_id: 2 } })
    expect(alias.markUsed).toHaveBeenCalledWith(tx, [])
  })

  // Fix round 1 (code review of 5370f60/716f4da): bomCompare must keep
  // MarkAliasService's default (excludes PRE_SHOP) — a pre-shop rename_from
  // pairing must never change bomCompare for a BOM-dispatch row of the same name.
  it('bomCompare reads the default scope (no includePreshop)', async () => {
    const alias = aliasOf()
    const { svc } = make([LINE(1, 701, 'BUH1-3', 2, [P('C-f1')])], [BOM(3002, 'BUH1-3', 6, [P('C-f1')])], [], [], alias)
    await svc.bomCompare(46)
    expect(alias.renamesFor).toHaveBeenCalledWith({ project_id: 3, zone_id: 6, sub_zone_id: null })
  })

  // per-mark BOM rev (2026-10-26): a Full shop line on a mark whose rev went up must be looked at
  it('a Full shop line whose BOM rev went up is "changed" with rev 1 → 2, even when every value is the same', async () => {
    const line = { ...LINE(1, 701, 'BUH1-3', 2, [P('C-f1')]), bom_assembly: { ...LINE(1, 701, 'BUH1-3', 2, [P('C-f1')]).bom_assembly, dispatch: { source: 'BOM_UPLOAD' }, rev: 1 } }
    const { svc } = make([line], [{ ...BOM(3002, 'BUH1-3', 6, [P('C-f1')]), rev: 2 }])
    const r = await svc.bomCompare(46)
    expect(r.rows[0]).toMatchObject({ status: 'changed', rev: { from: 1, to: 2 }, rev_only: true })
    expect(r.bom).toMatchObject({ dispatch_id: 28, upload_no: 1 })
  })

  it('same rev → rev null, status unchanged by this rule', async () => {
    const line = { ...LINE(1, 701, 'BUH1-3', 2, [P('C-f1')]), bom_assembly: { ...LINE(1, 701, 'BUH1-3', 2, [P('C-f1')]).bom_assembly, dispatch: { source: 'BOM_UPLOAD' }, rev: 2 } }
    const { svc } = make([line], [{ ...BOM(3002, 'BUH1-3', 6, [P('C-f1')]), rev: 2 }])
    const r = await svc.bomCompare(46)
    expect(r.rows[0]).toMatchObject({ status: 'same', rev: null, rev_only: false })
  })
})

// Full shop MO when its zone's BOM gets a new upload (2026-10-09, user: when a
// BOM comes in or changes version, MO and WO compare again). Its data IS the
// shared BOM, so per mark the user takes the new version or keeps the old one
// (sets still the user's); taking it re-points the MO line and its WOs.
describe('ManufacturingOrderService — Full shop MO vs a new BOM version', () => {
  type Part = { part_mark: string; profile: string; length_mm: number; grade: string; qty: number; unit_weight_kg: number }
  const P = (m: string, L = 10550, q = 2): Part => ({ part_mark: m, profile: 'PL25x400', length_mm: L, grade: 'SM520', qty: q, unit_weight_kg: 828.17 })
  const AP = (ps: Part[], base: number) => ps.map((p, i) => ({ id: base + i, qty: String(p.qty), part_id: base + 100 + i, _count: { work_order_parts: 0 }, part: { part_mark: p.part_mark, profile: p.profile, length_mm: String(p.length_mm), grade: p.grade, weight_kg: String(p.unit_weight_kg) } }))
  const LINE = (id: number, asmId: number, mark: string, qty: number, parts: Part[], L = 10550) => ({
    id, bom_assembly_id: asmId, qty: String(qty), line_seq: id - 1,
    bom_assembly: { id: asmId, assembly_mark: mark, dispatch_id: 20, length_mm: String(L), weight_kg: '3561.15', attributes: {}, dispatch: { source: 'BOM_UPLOAD' }, assembly_parts: AP(parts, asmId * 10) },
  })
  const BOM = (id: number, mark: string, qty: number, parts: Part[], L = 10550) => ({ id, assembly_mark: mark, qty: String(qty), length_mm: String(L), weight_kg: '3561.15', assembly_parts: AP(parts, id * 10) })
  function make(lines: any[], latest: any[], oldMarks: string[], woMarks: unknown[] = [], woParts: unknown[] = []) {
    const allParts = new Map<number, any[]>([...lines.map(l => [l.bom_assembly_id, l.bom_assembly.assembly_parts] as [number, any[]]), ...latest.map(b => [b.id, b.assembly_parts] as [number, any[]])])
    const tx = {
      mo_assembly_line: { update: jest.fn(), createMany: jest.fn(), delete: jest.fn() },
      bom_assembly: { update: jest.fn() },
      bom_assembly_part: { findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(allParts.get(where.assembly_id) ?? [])) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue(woMarks), updateMany: jest.fn() },
      work_order_part: { findMany: jest.fn().mockResolvedValue(woParts), update: jest.fn(), delete: jest.fn() },
      work_order_event: { create: jest.fn() },
      mo_status_history: { create: jest.fn() },
      manufacturing_order: { update: jest.fn() },
      bom_mark_rename: { updateMany: jest.fn() },
    }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 50, mo_code: 'MO-50', status: 'IN_PROGRESS', kind: 'ASSEMBLY', shop_type: 'FULL_SHOP', project_id: 3, zone_id: 5, sub_zone_id: null }) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue(lines) },
      bom_dispatch: { findFirst: jest.fn().mockResolvedValue({ id: 30, revision: 2, uploaded_at: new Date('2026-10-09T03:00:00Z') }), findMany: jest.fn().mockResolvedValue([]) },
      bom_assembly: { findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.status === 'ACTIVE' ? latest : oldMarks.map(m => ({ assembly_mark: m })))) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue([]) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    }
    const auto = { recomputeParts: jest.fn(), recomputeDuration: jest.fn() }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, auto as any, {} as any, new PreshopService())
    jest.spyOn(svc as any, 'assertQtyWithinRemaining').mockResolvedValue(undefined)
    return { svc, tx, auto }
  }

  it('lists marks on an older version; a mark already on the latest row is fine; only marks new in this upload are offered', async () => {
    const { svc } = make(
      [LINE(1, 500, 'A', 2, [P('a1')]), LINE(2, 501, 'B', 1, [P('b1')]), LINE(3, 502, 'C', 1, [P('c1')])],
      [BOM(600, 'A', 6, [P('a1', 10600)], 10600), { ...BOM(501, 'B', 3, [P('b1')]) }, BOM(602, 'D', 2, [P('d1')]), BOM(603, 'E', 2, [P('e1')])],
      ['A', 'B', 'C', 'E'],
    )
    const r = await svc.bomCompare(50)
    expect(r.rows.map((x: any) => [x.assembly_mark, x.kind, x.status, x.reviewed])).toEqual([
      ['A', 'bom', 'changed', false], ['B', 'bom', 'same', true], ['C', 'bom', 'not_in_bom', false],
    ])
    expect(r.bom_only.map((x: any) => x.assembly_mark)).toEqual(['D']) // E was already in the old version — the MO left it out on purpose
    expect(r.pending).toBe(2)
  })

  // MO follows the BOM (2026-11-26): the MO page shows "เทียบกับ BOM" only for MO-page pre-shop lines (rev 0)
  it('rev0_lines counts live lines on PRE_SHOP revision 0 rows only', async () => {
    const pre = (l: any, revision: number) => ({ ...l, bom_assembly: { ...l.bom_assembly, dispatch: { source: 'PRE_SHOP', revision } } })
    const { svc } = make([pre(LINE(1, 500, 'A', 2, [P('a1')]), 0), pre(LINE(2, 501, 'B', 1, [P('b1')]), 1), LINE(3, 502, 'C', 1, [P('c1')])], [BOM(600, 'A', 2, [P('a1')])], ['A'])
    expect((await svc.bomCompare(50)).rev0_lines).toBe(1)
  })

  // a line on a BOM-page pre-shop row (revision ≥ 1) follows the BOM by itself — it is not part of the
  // legacy compare, so linkBom can never write to Engineering's row
  it('leaves BOM-page pre-shop lines (revision ≥ 1) out of the legacy compare', async () => {
    const pre = (l: any, revision: number) => ({ ...l, bom_assembly: { ...l.bom_assembly, dispatch: { source: 'PRE_SHOP', revision } } })
    const { svc } = make([pre(LINE(1, 500, 'A', 2, [P('a1')]), 0), pre(LINE(2, 501, 'B', 1, [P('b1')]), 2)], [BOM(600, 'A', 2, [P('a1')]), BOM(601, 'B', 1, [P('b1')])], ['A', 'B'])
    const r = await svc.bomCompare(50)
    expect(r.rows.map((x: any) => x.assembly_mark)).toEqual(['A'])
  })

  // bug 2026-10-09 (manual test): a mark already taken from THIS version made
  // the version count as "old", hiding every mark the version added
  it('a mark already on the version being compared does not hide that version\'s other marks', async () => {
    const onLatest = { ...LINE(2, 501, 'B', 1, [P('b1')]), bom_assembly: { ...LINE(2, 501, 'B', 1, [P('b1')]).bom_assembly, dispatch_id: 30 } }
    const { svc } = make([onLatest], [BOM(501, 'B', 3, [P('b1')]), BOM(602, 'D', 2, [P('d1')])], ['B', 'D'])
    const r = await svc.bomCompare(50)
    expect(r.bom_only.map((x: any) => x.assembly_mark)).toEqual(['D'])
  })

  it('taking the new version re-points the MO line and its WOs, carries WO parts over by part mark, logs every difference', async () => {
    const lines = [LINE(1, 500, 'A', 2, [P('a1'), P('a2')])]
    const latest = [BOM(600, 'A', 6, [P('a1', 10600), P('a3')], 10600)]
    const { svc, tx, auto } = make(lines, latest, ['A'], [{ id: 77, work_order_id: 9 }],
      [{ id: 1, bom_assembly_part_id: 5000, updated_by: null }, { id: 2, bom_assembly_part_id: 5001, updated_by: null }])
    await svc.linkBom(50, { dispatch_id: 30, marks: [{ assembly_mark: 'A', action: 'apply', final: { qty: 2, length_mm: 10600, weight_kg: 3561.15, parts: [] } }] } as any, 1, 'tao')
    expect(tx.mo_assembly_line.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { bom_assembly_id: 600, qty: expect.anything() } })
    expect(tx.work_order_mark.updateMany).toHaveBeenCalledWith({ where: { id: { in: [77] } }, data: { bom_assembly_id: 600, bom_dispatch_id_snapshot: 30 } })
    expect(tx.work_order_part.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { bom_assembly_part_id: 6000 } }) // a1 → a1
    expect(tx.work_order_part.delete).toHaveBeenCalledWith({ where: { id: 2 } }) // a2 gone, nothing entered
    expect(auto.recomputeParts).toHaveBeenCalledWith(tx, 50, 9, 'tao') // a3 added to the WO
    // the WO's own History says why it changed
    expect(tx.work_order_event.create).toHaveBeenCalledWith({ data: { work_order_id: 9, event_type: 'EDIT', recorded_by: 'tao',
      notes: 'A ย้ายไป BOM version ใหม่ (dispatch 30) ตามการเทียบที่ MO: A L 10550 → 10600 · A a1 L 10550 → 10600 · A ลบ a2 · A เพิ่ม a3 PL25x400 SM520 L10550 ×2/ชุด 828.17 kg/ชิ้น' } })
    expect(tx.mo_status_history.create.mock.calls[0][0].data.reason).toBe(
      'เทียบกับ BOM จริง (rev 2): A ใช้ BOM version ใหม่ · A L 10550 → 10600 · A a1 L 10550 → 10600 · A ลบ a2 · A เพิ่ม a3 PL25x400 SM520 L10550 ×2/ชุด 828.17 kg/ชิ้น · Rev.0 → Rev.1')
  })

  it('a WO part whose withdrawal was entered and is gone from the new version blocks the switch', async () => {
    const { svc } = make([LINE(1, 500, 'A', 2, [P('a1'), P('a2')])], [BOM(600, 'A', 6, [P('a1')])], ['A'], [{ id: 77, work_order_id: 9 }],
      [{ id: 2, bom_assembly_part_id: 5001, updated_by: 'somchai', work_order: { wo_code: 'WO-IN-26000009' } }])
    await expect(svc.linkBom(50, { dispatch_id: 30, marks: [{ assembly_mark: 'A', action: 'apply', final: { qty: 2, length_mm: 10550, weight_kg: 3561.15, parts: [] } }] } as any, 1, 'tao'))
      .rejects.toThrow('A: a2 ไม่มีใน BOM ใหม่ แต่ WO-IN-26000009 กรอกยอดเบิกแล้ว')
  })

  // security review M2 (2026-10-09): moving to a BOM row claims its sets — never more than it has left
  it('checks the new row has the sets left before moving the line onto it', async () => {
    const lines = [LINE(1, 500, 'A', 2, [P('a1')])]
    const { svc } = make(lines, [BOM(600, 'A', 6, [P('a1', 10600)], 10600)], ['A'])
    const spy = (svc as any).assertQtyWithinRemaining as jest.Mock
    spy.mockRejectedValueOnce(new Error('qty exceeds remaining'))
    await expect(svc.linkBom(50, { dispatch_id: 30, marks: [{ assembly_mark: 'A', action: 'apply', final: { qty: 5, length_mm: 10600, weight_kg: 3561.15, parts: [] } }] } as any, 1, 'tao')).rejects.toThrow('qty exceeds remaining')
    expect(spy).toHaveBeenCalledWith([{ bom_assembly_id: 600, qty: 5 }], 50)
  })
})

describe('ManufacturingOrderService — Full shop mark confirmed as matching the new version', () => {
  it('moves to the new row too, so the MO and its WOs sit on the latest BOM', async () => {
    const part = { id: 5000, qty: '1', part_id: 6000, _count: { work_order_parts: 0 }, part: { part_mark: 'b1', profile: 'PL12', length_mm: '240', grade: 'SS400', weight_kg: '2.24' } }
    const line = { id: 1, bom_assembly_id: 501, qty: '5', line_seq: 0, bom_assembly: { id: 501, assembly_mark: 'B', dispatch_id: 20, length_mm: '650', weight_kg: '104.44', attributes: {}, dispatch: { source: 'BOM_UPLOAD' }, assembly_parts: [part] } }
    const latest = { id: 601, assembly_mark: 'B', qty: '20', length_mm: '650', weight_kg: '104.44', assembly_parts: [part] }
    const tx = {
      mo_assembly_line: { update: jest.fn() }, bom_assembly: { update: jest.fn() },
      bom_assembly_part: { findMany: jest.fn().mockResolvedValue([part]) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue([]), updateMany: jest.fn() },
      work_order_part: { findMany: jest.fn().mockResolvedValue([]) },
      mo_status_history: { create: jest.fn() },
      manufacturing_order: { update: jest.fn() },
      bom_mark_rename: { updateMany: jest.fn() },
    }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 50, mo_code: 'MO-50', status: 'IN_PROGRESS', kind: 'ASSEMBLY', shop_type: 'FULL_SHOP', project_id: 3, zone_id: 5, sub_zone_id: null }) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue([line]) },
      bom_dispatch: { findFirst: jest.fn().mockResolvedValue({ id: 30, revision: 2, uploaded_at: new Date() }), findMany: jest.fn().mockResolvedValue([]) },
      bom_assembly: { findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.status === 'ACTIVE' ? [latest] : [{ assembly_mark: 'B' }])) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue([]) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, { recomputeParts: jest.fn(), recomputeDuration: jest.fn() } as any, {} as any, new PreshopService())
    jest.spyOn(svc as any, 'assertQtyWithinRemaining').mockResolvedValue(undefined) // the new row has the sets left
    await svc.linkBom(50, { dispatch_id: 30, marks: [{ assembly_mark: 'B', action: 'keep' }] } as any, 1, 'tao')
    expect(tx.mo_assembly_line.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { bom_assembly_id: 601, qty: expect.anything() } })
    expect(tx.mo_status_history.create.mock.calls[0][0].data.reason).toBe('เทียบกับ BOM จริง (rev 2): B ตรงกับ BOM version ใหม่ · Rev.0 → Rev.1')
  })
})

// Complete gate (decision 10, ruling: legacy gate): every MO waits for its open
// WO decisions; only an MO still holding MO-page pre-shop lines (rev 0) also
// waits for the old "เทียบกับ BOM".
describe('ManufacturingOrderService.changeStatus — Complete waits for BOM decisions', () => {
  const DONE = { to_status: 'DONE', reason: 'x', actual_start: '2026-10-01T01:00:00.000Z', actual_finish: '2026-10-02T01:00:00.000Z' }
  function make(rev0Lines: number) {
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 46, mo_code: 'MO-P2600023', status: 'IN_PROGRESS', kind: 'ASSEMBLY', shop_type: 'PRE_SHOP', has_preshop_op: true }) },
      mo_assembly_line: { count: jest.fn().mockResolvedValue(rev0Lines) },
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any)
    const cmp = jest.spyOn(svc, 'bomCompare').mockResolvedValue({ pending: 2 } as any)
    const open = jest.spyOn(svc, 'openDecisionCount').mockResolvedValue(0)
    jest.spyOn(svc, 'qcShortfalls').mockResolvedValue([{ assembly_mark: 'A', operation: '010 Fit-Up', passed: 0, need: 1 }])
    return { svc, prisma, cmp, open }
  }

  it('Complete refused while openDecisionCount > 0', async () => {
    const { svc, open } = make(0)
    open.mockResolvedValue(3)
    await expect(svc.changeStatus(46, DONE as any, 1, 'tao')).rejects.toThrow('ยังมี 3 mark บน WO ที่ต้องตัดสินใจตาม BOM update')
  })

  it('legacy MO with rev-0 lines still needs bomCompare.pending = 0', async () => {
    const { svc, prisma } = make(2)
    await expect(svc.changeStatus(46, DONE as any, 1, 'tao')).rejects.toThrow('ยังเทียบกับ BOM ไม่ครบ 2 mark')
    expect(prisma.mo_assembly_line.count).toHaveBeenCalledWith({ where: { mo_id: 46, removed_at: null, bom_assembly: { dispatch: { source: 'PRE_SHOP', revision: 0 } } } })
  })

  it('MO with no rev-0 lines skips bomCompare', async () => {
    const { svc, cmp } = make(0)
    // passes the BOM gates, stops at QC
    await expect(svc.changeStatus(46, DONE as any, 1, 'tao')).rejects.toThrow('ยัง QC ผ่านไม่ครบ')
    expect(cmp).not.toHaveBeenCalled()
  })
})

// MO version (2026-10-09): Rev +1 when printed assembly / part data changes
// after Confirm; History says so in the same entry.
describe('ManufacturingOrderService — MO revision', () => {
  type Part = { part_mark: string; profile: string; length_mm: number; grade: string; qty: number; unit_weight_kg: number }
  const P = (m: string, q = 2): Part => ({ part_mark: m, profile: 'PL25x400', length_mm: 10550, grade: 'SM520', qty: q, unit_weight_kg: 828.17 })
  function make(status: string, revision = 2) {
    const row = { id: 1, qty: '2', part_id: 900, _count: { work_order_parts: 0 }, part: { id: 900, part_mark: 'C-f1', profile: 'PL25x400', grade: 'SM520', length_mm: '10550', weight_kg: '828.17', qty: '4' } }
    const tx = {
      bom_assembly_part: { update: jest.fn(), delete: jest.fn(), create: jest.fn(), count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.part_id ? [] : [row])) },
      bom_part: { update: jest.fn(), delete: jest.fn(), create: jest.fn().mockResolvedValue({ id: 950 }), findFirst: jest.fn().mockResolvedValue(null) },
      mo_status_history: { create: jest.fn() },
      manufacturing_order: { update: jest.fn() },
      work_order_mark: { findMany: jest.fn().mockResolvedValue([]) },
    }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 36, mo_code: 'MO-P2600023', status, kind: 'ASSEMBLY', shop_type: 'PRE_SHOP', has_preshop_op: true, revision }) },
      mo_assembly_line: { findFirst: jest.fn().mockResolvedValue({ id: 5, mo_id: 36, qty: '2', bom_assembly_id: 700, bom_assembly: { id: 700, assembly_mark: 'BUH1-3', dispatch_id: 14, dispatch: { source: 'PRE_SHOP' } } }) },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, { recomputeParts: jest.fn(), recomputeDuration: jest.fn() } as any, {} as any)
    jest.spyOn(svc, 'getAssemblies').mockResolvedValue([] as any)
    return { svc, tx }
  }

  it('a part change on a confirmed MO bumps the Rev and logs it', async () => {
    const { svc, tx } = make('IN_PROGRESS', 2)
    await svc.updatePreshopParts(36, 5, [P('C-f1', 3)], 1, 'tao')
    expect(tx.manufacturing_order.update).toHaveBeenCalledWith({ where: { id: 36 }, data: { revision: { increment: 1 } } })
    expect(tx.mo_status_history.create.mock.calls[0][0].data.reason).toBe('แก้ part BUH1-3: C-f1 ต่อชุด 2 → 3 · Rev.2 → Rev.3')
  })

  it('a DRAFT MO keeps Rev.0 — nothing is printed for work yet', async () => {
    const { svc, tx } = make('DRAFT', 0)
    await svc.updatePreshopParts(36, 5, [P('C-f1', 3)], 1, 'tao')
    expect(tx.manufacturing_order.update).not.toHaveBeenCalled()
  })
})

// Renamed in the real BOM (2026-10-09): pair the MO mark with its BOM mark
// (suggested, confirmed by the user), parts by a confirmed part map; taking
// the BOM as is links the MO line to the real BOM row under the BOM's names.
describe('ManufacturingOrderService — marks renamed in the real BOM', () => {
  type Part = { part_mark: string; profile: string; length_mm: number; grade: string; qty: number; unit_weight_kg: number }
  const P = (m: string, profile = 'PL25x400', L = 10550, q = 2): Part => ({ part_mark: m, profile, length_mm: L, grade: 'SM520', qty: q, unit_weight_kg: 828.17 })
  const AP = (ps: Part[], base: number) => ps.map((p, i) => ({ id: base + i, qty: String(p.qty), part_id: base + 100 + i, _count: { work_order_parts: 0 }, part: { id: base + 100 + i, part_mark: p.part_mark, profile: p.profile, length_mm: String(p.length_mm), grade: p.grade, weight_kg: String(p.unit_weight_kg) } }))
  const preParts = [P('C-f1'), P('C-wx58', 'PL20x1150', 10550, 1)]
  const bomParts = [P('P100'), P('P101', 'PL20x1150', 10550, 1)]
  const line = { id: 1, bom_assembly_id: 700, qty: '2', line_seq: 0, bom_assembly: { id: 700, assembly_mark: 'BUH1-3', dispatch_id: 14, length_mm: '10550', weight_kg: '3561.15', attributes: {}, dispatch: { source: 'PRE_SHOP' }, assembly_parts: AP(preParts, 7000) } }
  const bomRows = [
    { id: 3002, assembly_mark: 'C1-BUH1-3', qty: '6', length_mm: '10550', weight_kg: '3561.15', assembly_parts: AP(bomParts, 30020) },
    { id: 3009, assembly_mark: 'BUH99', qty: '2', length_mm: '6000', weight_kg: '900', assembly_parts: AP([P('Z1', 'PL6', 80, 1)], 30090) },
  ]
  function make(woMarks: unknown[] = [], woParts: unknown[] = []) {
    const parts = new Map<number, any[]>([[700, line.bom_assembly.assembly_parts], [3002, bomRows[0].assembly_parts]])
    const tx = {
      mo_assembly_line: { update: jest.fn() }, bom_assembly: { update: jest.fn() },
      bom_assembly_part: { update: jest.fn(), delete: jest.fn(), create: jest.fn(), count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.part_id ? [] : parts.get(where.assembly_id) ?? [])) },
      bom_part: { update: jest.fn(), delete: jest.fn(), create: jest.fn().mockResolvedValue({ id: 950 }), findFirst: jest.fn().mockResolvedValue(null) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue(woMarks), updateMany: jest.fn() },
      work_order_part: { findMany: jest.fn().mockResolvedValue(woParts), update: jest.fn(), delete: jest.fn() },
      work_order_event: { create: jest.fn() },
      manufacturing_order: { update: jest.fn() },
      mo_status_history: { create: jest.fn() },
      bom_mark_rename: { updateMany: jest.fn() },
    }
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 46, mo_code: 'MO-P2600023', status: 'IN_PROGRESS', kind: 'ASSEMBLY', shop_type: 'PRE_SHOP', has_preshop_op: true, project_id: 3, zone_id: 6, sub_zone_id: null, revision: 1 }) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue([line]) },
      bom_dispatch: { findFirst: jest.fn().mockResolvedValue({ id: 28, revision: 1, uploaded_at: new Date() }), findMany: jest.fn().mockResolvedValue([]) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue(bomRows) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue([]) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((cb: (t: unknown) => unknown) => cb(tx)),
    }
    const auto = { recomputeParts: jest.fn(), recomputeDuration: jest.fn() }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, auto as any, {} as any, new PreshopService())
    jest.spyOn(svc as any, 'assertQtyWithinRemaining').mockResolvedValue(undefined)
    return { svc, tx }
  }

  it('suggests the renamed BOM mark with its part pairs', async () => {
    const r = await make().svc.bomCompare(46)
    const row = r.rows[0] as any
    expect(row.status).toBe('not_in_bom')
    expect(row.candidates.map((c: any) => [c.assembly_mark, c.score])).toEqual([['C1-BUH1-3', 100]])
    expect(row.candidates[0].part_pairs).toEqual([{ from: 'C-f1', to: 'P100', how: 'spec' }, { from: 'C-wx58', to: 'P101', how: 'spec' }])
  })

  it('taking the BOM as is links the line to the real BOM row under the BOM names; WO parts follow the part map', async () => {
    const { svc, tx } = make([{ id: 77, work_order_id: 9 }], [{ id: 1, bom_assembly_part_id: 7000, updated_by: 'somchai' }, { id: 2, bom_assembly_part_id: 7001, updated_by: null }])
    await svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1-3', action: 'apply', pair_with: 3002,
      part_map: [{ from: 'C-f1', to: 'P100' }, { from: 'C-wx58', to: 'P101' }],
      final: { qty: 2, length_mm: 10550, weight_kg: 3561.15, parts: bomParts } }] } as any, 1, 'tao')
    expect(tx.mo_assembly_line.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { bom_assembly_id: 3002, qty: expect.anything() } })
    expect(tx.work_order_part.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { bom_assembly_part_id: 30020 } })
    expect(tx.work_order_part.update).toHaveBeenCalledWith({ where: { id: 2 }, data: { bom_assembly_part_id: 30021 } })
    expect(tx.mo_status_history.create.mock.calls[0][0].data.reason).toBe(
      'เทียบกับ BOM จริง (rev 1): C1-BUH1-3 ชื่อ mark BUH1-3 → C1-BUH1-3 · C1-BUH1-3 ผูกกับ BOM จริง · C1-BUH1-3 C-f1 ชื่อ C-f1 → P100 · C1-BUH1-3 C-wx58 ชื่อ C-wx58 → P101 · Rev.1 → Rev.2')
  })

  it('choosing some own values keeps the MO data but takes the BOM names', async () => {
    const { svc, tx } = make()
    await svc.linkBom(46, { dispatch_id: 28, marks: [{ assembly_mark: 'BUH1-3', action: 'apply', pair_with: 3002,
      part_map: [{ from: 'C-f1', to: 'P100' }, { from: 'C-wx58', to: 'P101' }],
      final: { qty: 2, length_mm: 10600, weight_kg: 3561.15, parts: bomParts } }] } as any, 1, 'tao')
    expect(tx.mo_assembly_line.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ bom_assembly_id: 3002 }) }))
    expect(tx.bom_assembly.update).toHaveBeenCalledWith({ where: { id: 700 }, data: { assembly_mark: 'C1-BUH1-3' } })
    expect(tx.bom_part.update).toHaveBeenCalledWith({ where: { id: 7100 }, data: { part_mark: 'P100' } })
    expect(tx.bom_part.update).toHaveBeenCalledWith({ where: { id: 7101 }, data: { part_mark: 'P101' } })
  })
})

// Complete only when every mark passed QC for its full sets in every
// operation of the MO (2026-10-09, user) — the button shows why not, the API refuses.
describe('ManufacturingOrderService — Complete waits for QC on every operation', () => {
  const OPS = [{ id: 900, sequence: 0, op_code: 'OP-000', name: 'Build-up(Pre-Shop)' }, { id: 101, sequence: 10, op_code: 'OP-FITUP-01', name: 'Fit-Up' }, { id: 102, sequence: 20, op_code: 'OP-WELD-01', name: 'WELDING' }]
  const LINES = [{ bom_assembly_id: 1, qty: '2', bom_assembly: { assembly_mark: 'BUH1-3' } }, { bom_assembly_id: 2, qty: '1', bom_assembly: { assembly_mark: 'BUH1A-12' } }]
  const SEQ: Record<number, number> = { 900: 0, 101: 10, 102: 20 }
  const M = (asm: number, op: number, passed: string | null) => ({ bom_assembly_id: asm, qty_qc_passed: passed, work_order: { source_routing_op_id: op, sequence: SEQ[op] ?? -1 } })
  function make(marks: unknown[], shop = 'PRE_SHOP') {
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 51, mo_code: 'MO-P2600028', status: 'IN_PROGRESS', kind: 'ASSEMBLY', shop_type: shop, has_preshop_op: shop === 'PRE_SHOP', routing_template_id: 17 }) },
      mrp_routing_workcenter: { findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.template?.code ? [OPS[0]] : OPS.slice(1))) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue(LINES) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue(marks) },
    }
    const svc = new ManufacturingOrderService(prisma as any, { log: jest.fn() } as any, {} as any, {} as any, {} as any, {} as any, new PreshopService())
    return { svc, prisma }
  }
  const ALL = [M(1, 900, '2'), M(1, 101, '2'), M(1, 102, '1'), M(1, 102, '1'), M(2, 900, '1'), M(2, 101, '1'), M(2, 102, '1')]

  it('nothing short when every mark passed QC in full on every operation (several WOs of one operation add up)', async () => {
    expect(await make(ALL).svc.qcShortfalls(51)).toEqual([])
  })

  it('lists each operation × mark still short, an operation with no WO included, in routing order', async () => {
    const r = await make([M(1, 900, '2'), M(1, 101, '2'), M(1, 102, '1'), M(2, 900, '1'), M(2, 101, null)]).svc.qcShortfalls(51)
    expect(r).toEqual([
      { assembly_mark: 'BUH1A-12', operation: '010 Fit-Up', passed: 0, need: 1 },
      { assembly_mark: 'BUH1-3', operation: '020 WELDING', passed: 1, need: 2 },
      { assembly_mark: 'BUH1A-12', operation: '020 WELDING', passed: 0, need: 1 },
    ])
  })

  // QA review F-002 (2026-10-09): an op re-created in the routing gets a new id — WOs still count by its sequence
  it('matches WOs to operations by sequence, so a re-created operation still counts', async () => {
    const reCreated = ALL.map(m => (m.work_order.source_routing_op_id === 102 ? { ...m, work_order: { source_routing_op_id: 555, sequence: 20 } } : m))
    expect(await make(reCreated).svc.qcShortfalls(51)).toEqual([])
  })

  it('a Full shop MO has no operation 000', async () => {
    const { svc } = make(ALL.filter(m => m.work_order.source_routing_op_id !== 900), 'FULL_SHOP')
    expect(await svc.qcShortfalls(51)).toEqual([])
  })

  it('Complete is refused while anything is short', async () => {
    const { svc } = make([M(1, 900, '2')])
    jest.spyOn(svc, 'openDecisionCount').mockResolvedValue(0)
    ;(svc as any).prisma.mo_assembly_line.count = jest.fn().mockResolvedValue(0) // no MO-page pre-shop lines
    await expect(svc.changeStatus(51, { to_status: 'DONE', reason: 'done', actual_start: '2026-10-09T01:00:00Z', actual_finish: '2026-10-09T05:00:00Z' } as any, 1, 'tao'))
      .rejects.toThrow('ยัง QC ผ่านไม่ครบ: BUH1A-12 · 000 Build-up(Pre-Shop) 0/1, BUH1-3 · 010 Fit-Up 0/2, BUH1A-12 · 010 Fit-Up 0/1, BUH1-3 · 020 WELDING 0/2, BUH1A-12 · 020 WELDING 0/1')
  })
})

// Lines the BOM dropped are soft-removed (mo_assembly_line.removed_at, Task 3):
// every MO read leaves them out (the sync and History read them on purpose).
describe('ManufacturingOrderService — removed lines', () => {
  it('removed lines excluded from WO budget (computeMarkBudget), qcShortfalls, assemblies list and print', async () => {
    const prisma = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 36, kind: 'ASSEMBLY', status: 'CONFIRMED', routing_template_id: 7, has_preshop_op: false, routing_template: null, assembly_lines: [] }) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue([]) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue([]) },
      mrp_routing_workcenter: { findMany: jest.fn().mockResolvedValue([]) },
      activity_consume: { findMany: jest.fn().mockResolvedValue([]) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
    }
    const svc = new ManufacturingOrderService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any)
    await svc.getAssemblies(36)
    await svc.getParts(36)
    await svc.qcShortfalls(36)
    for (const call of prisma.mo_assembly_line.findMany.mock.calls) expect(call[0].where).toEqual({ mo_id: 36, removed_at: null })
    expect(prisma.mo_assembly_line.findMany).toHaveBeenCalledTimes(3)
    await svc.findOne(36)
    expect(prisma.manufacturing_order.findUnique.mock.calls.at(-1)[0].include.assembly_lines.where).toEqual({ removed_at: null })
  })
})

// Live test bug 1 (2026-11-27): the sync's identical switch (bomSync) moves the
// marks of DONE WOs too — same piece, only the row id changed — but never
// recomputes or writes an EDIT event on them; CANCELLED WOs stay put; linkBom
// keeps moving every WO as before.
describe('ManufacturingOrderService.switchToBomVersion — bomSync', () => {
  function make(marks: unknown[] = [], woParts: unknown[] = []) {
    const parts = [{ id: 501, part: { part_mark: 'p1' } }]
    const newParts = [{ id: 601, part: { part_mark: 'p1' } }]
    const tx: any = {
      bom_assembly_part: { findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(where.assembly_id === 10 ? parts : newParts)) },
      work_order_mark: { findMany: jest.fn().mockResolvedValue(marks), updateMany: jest.fn() },
      work_order_part: { findMany: jest.fn().mockResolvedValue(woParts), update: jest.fn(), delete: jest.fn() },
      work_order_event: { create: jest.fn() },
      mo_assembly_line: { update: jest.fn() },
    }
    const woAuto = { recomputeParts: jest.fn(), recomputeDuration: jest.fn() }
    const svc = new ManufacturingOrderService({} as any, {} as any, {} as any, {} as any, woAuto as any, {} as any)
    return { svc, tx, woAuto }
  }
  const line = { id: 1, qty: 2, bom_assembly_id: 10, bom_assembly: { assembly_mark: 'RF10' } }
  const sync = (svc: ManufacturingOrderService, tx: unknown) =>
    svc.switchToBomVersion(tx as any, 7, line, { qty: 2, parts: [] }, { assembly_id: 11, parts: [] }, 2, 20, 'eng', undefined, undefined, undefined, undefined, { bomSync: true })

  it('sync identical moves DONE WO mark, no event/recompute on it', async () => {
    const marks = [{ id: 81, work_order_id: 1, work_order: { status: 'DONE' } }, { id: 82, work_order_id: 2, work_order: { status: 'IN_PROGRESS' } }]
    const woParts = [{ id: 91, work_order_id: 1, bom_assembly_part_id: 501, updated_by: 'x', work_order: { wo_code: 'WO-1' } }, { id: 92, work_order_id: 2, bom_assembly_part_id: 501, updated_by: null, work_order: { wo_code: 'WO-2' } }]
    const { svc, tx, woAuto } = make(marks, woParts)
    await sync(svc, tx)
    expect(tx.work_order_mark.findMany.mock.calls[0][0].where).toEqual({ bom_assembly_id: 10, removed_at: null, work_order: { mo_id: 7, status: { not: 'CANCELLED' } } })
    expect(tx.work_order_mark.updateMany).toHaveBeenCalledWith({ where: { id: { in: [81, 82] } }, data: { bom_assembly_id: 11, bom_dispatch_id_snapshot: 20 } })
    expect(tx.work_order_part.update).toHaveBeenCalledWith({ where: { id: 91 }, data: { bom_assembly_part_id: 601 } }) // the DONE WO's part row follows
    expect(tx.work_order_part.update).toHaveBeenCalledWith({ where: { id: 92 }, data: { bom_assembly_part_id: 601 } })
    expect(woAuto.recomputeParts.mock.calls.map(c => c[2])).toEqual([2])
    expect(woAuto.recomputeDuration.mock.calls.map(c => c[1])).toEqual([2])
    expect(tx.work_order_event.create.mock.calls.map(c => c[0].data.work_order_id)).toEqual([2])
  })

  it('default (linkBom) → every WO of the MO, as before', async () => {
    const { svc, tx } = make()
    await svc.switchToBomVersion(tx, 7, line, { qty: 2, parts: [] }, { assembly_id: 11, parts: [] }, 2, 20, 'eng')
    expect(tx.work_order_mark.findMany.mock.calls[0][0].where).toEqual({ bom_assembly_id: 10, removed_at: null, work_order: { mo_id: 7 } })
  })
})

// Live test bug 1 (2026-11-27): a mark left on a replaced row (a changed mark on
// a DONE WO, information only — decision 15 — or a pending decision) still counts
// for the MO line now on its successor: QC gate, progress chips, WO remaining.
describe('ManufacturingOrderService — marks on a replaced row count for the line', () => {
  const OPS = [{ id: 101, sequence: 10, op_code: 'OP-FITUP-01', name: 'Fit-Up' }]
  const LINE = { id: 1, line_seq: 0, bom_assembly_id: 200, qty: '5', bom_assembly: { assembly_mark: 'RA2', name: null, qty: '5', dispatch: { project: { name: 'P' }, zone: { label: 'Z' }, sub_zone: null, source: 'PRE_SHOP', revision: 2 }, assembly_parts: [] } }
  const WO = (id: number, status: string) => ({ id, wo_code: `WO-${id}`, status, sequence: 10, source_routing_op_id: 101 })
  // DONE WO-143: RA2 6 on the old row 100 (rev 1), QC 6; row 100 → 200 (qty 6 → 5); row 300 gone
  const DONE_OLD = { bom_assembly_id: 100, qty_planned: '6', qty_not_started: '0', qty_in_progress: '0', qty_done: '6', qty_qc_passed: '6', qty_rework: '0', qty_renew: '0', actual_finish: null, work_order: WO(143, 'DONE') }
  const GONE = { ...DONE_OLD, bom_assembly_id: 300, work_order: WO(144, 'DONE') }
  function make(marks: unknown[]) {
    const prisma: any = {
      manufacturing_order: { findUnique: jest.fn().mockResolvedValue({ id: 91, mo_code: 'MO-P2600068', status: 'IN_PROGRESS', kind: 'ASSEMBLY', shop_type: 'PRE_SHOP', has_preshop_op: false, routing_template_id: 17, follows_bom: true }) },
      mrp_routing_workcenter: { findMany: jest.fn().mockResolvedValue(OPS) },
      mo_assembly_line: { findMany: jest.fn().mockResolvedValue([LINE]), count: jest.fn().mockResolvedValue(0) },
      work_order_mark: { findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(
        (marks as any[]).filter(m => where.work_order.source_routing_op_id === undefined || m.work_order.source_routing_op_id === where.work_order.source_routing_op_id))) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
    }
    const lineage = {
      successorOf: jest.fn(async (_db: unknown, id: number) => (id === 100 ? { kind: 'replaced', row: { id: 200 }, renameIds: [] } : id === 300 ? { kind: 'gone' } : { kind: 'current' })),
      currentZoneBom: jest.fn(), diffRows: jest.fn(), supersededAt: jest.fn(),
    }
    const svc = new ManufacturingOrderService(prisma, { log: jest.fn() } as any, {} as any, { allocationBreakdown: jest.fn().mockResolvedValue([]) } as any, {} as any, {} as any, undefined as any, undefined as any, lineage as any)
    return { svc, prisma, lineage }
  }

  it('qcShortfalls counts QC of a DONE WO mark on a predecessor row', async () => {
    expect(await make([DONE_OLD]).svc.qcShortfalls(91)).toEqual([])
  })

  it('a gone mark on a DONE WO counts for no line (its line is removed)', async () => {
    expect(await make([GONE]).svc.qcShortfalls(91)).toEqual([{ assembly_mark: 'RA2', operation: '010 Fit-Up', passed: 0, need: 5 }])
  })

  it('getAssemblies progress + wo_remaining count predecessor-row marks', async () => {
    const { svc } = make([DONE_OLD])
    const [r] = await svc.getAssemblies(91, 101)
    expect(r.progress[0]).toMatchObject({ sequence: 10, need: 5, qc_passed: 6 })
    expect(r.progress[0].wos.map((w: any) => w.wo_code)).toEqual(['WO-143'])
    expect(r.wo_remaining).toBe(0) // 6 already planned on the old row ≥ 5 — same as computeMarkBudget
  })

  it('wo_remaining: a pending mark on an open WO holds its qty, a mark of another operation does not', async () => {
    const open = { ...DONE_OLD, qty_planned: '3', qty_qc_passed: '0', work_order: WO(150, 'IN_PROGRESS') }
    const otherOp = { ...DONE_OLD, bom_assembly_id: 200, qty_planned: '4', work_order: { ...WO(151, 'IN_PROGRESS'), source_routing_op_id: 999, sequence: 30 } }
    const { svc } = make([open, otherOp])
    const [r] = await svc.getAssemblies(91, 101)
    expect(r.wo_remaining).toBe(2)
  })

  it('MO Complete passes in the C7 scenario (open decisions 0, DONE WO on old row with full QC)', async () => {
    const { svc, prisma } = make([DONE_OLD])
    jest.spyOn(svc, 'openDecisionCount').mockResolvedValue(0)
    const tx = { manufacturing_order: { update: jest.fn() }, mo_status_history: { create: jest.fn() } }
    prisma.$transaction = jest.fn((cb: (t: unknown) => unknown) => cb(tx))
    jest.spyOn(svc, 'findOne').mockResolvedValue({} as any)
    await svc.changeStatus(91, { to_status: 'DONE', reason: 'done', actual_start: '2026-11-20T01:00:00Z', actual_finish: '2026-11-21T05:00:00Z' } as any, 1, 'tao')
    expect(tx.manufacturing_order.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'DONE' }) }))
  })
})
