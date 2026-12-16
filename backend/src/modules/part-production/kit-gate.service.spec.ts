import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common'
import { KitGateService } from './kit-gate.service'

// In-memory world for the WO release kit gate: WOs with marks, project settings, and stubbed kit numbers
// (KitService.projectKits is covered by its own specs; here only the stage kits' status / sets_issued matter).
type Kit = { status: string; sets_issued: number }
type Wo = { id: number; wo_code: string; status: string; released_at: Date | null; op: number | null; mo?: number; seq?: number; marks: { mark: string; zone: number; project: number; qty: number; removed?: boolean }[] }

const PRESHOP_OPS = [122, 123] // OP-000 / OP-001 (SYS-PRESHOP)
const FIT_OP = 500

function world(opts: { mode?: string | null; kits?: Record<string, { bu: Kit; fit: Kit }>; dupKits?: { mark: string; bu: Kit; fit: Kit }[]; wos?: Wo[]; perms?: Record<number, boolean> } = {}) {
  const st = {
    mode: opts.mode ?? null,
    wos: opts.wos ?? [],
    kits: opts.kits ?? {},
    events: [] as any[],
    history: [] as any[],
    locks: [] as number[],
    settingWrites: [] as any[],
  }
  const markRows = () => st.wos.flatMap(w => w.marks.map(m => ({ w, m })))
  const matchWo = (w: Wo, f: any) => {
    if (!f) return true
    if (f.id?.not != null && w.id === f.id.not) return false
    if ('source_routing_op_id' in f && f.source_routing_op_id !== w.op) return false
    if ('mo_id' in f && f.mo_id !== (w.mo ?? 1)) return false
    if ('sequence' in f && f.sequence !== (w.seq ?? 10)) return false
    if (f.status?.in && !f.status.in.includes(w.status)) return false
    return true
  }
  const matchDispatch = (m: Wo['marks'][number], d: any) => {
    if (!d) return true
    if (typeof d.project_id === 'number' && d.project_id !== m.project) return false
    if (d.project_id?.in && !d.project_id.in.includes(m.project)) return false
    if (d.zone_id != null && d.zone_id !== m.zone) return false
    return true
  }
  const db: any = {
    pp_project_setting: {
      findUnique: jest.fn(async () => (st.mode ? { kit_gate_mode: st.mode, write_uid: 1, write_date: new Date() } : null)),
      upsert: jest.fn(async (a: any) => { st.settingWrites.push(a); st.mode = a.update.kit_gate_mode }),
    },
    project: { findUnique: jest.fn(async ({ where }: any) => (where.id === 1 ? { id: 1, project_code: 'P1', name: 'P' } : null)) },
    mrp_routing_workcenter: {
      findMany: jest.fn(async ({ where }: any) => (where.template ? PRESHOP_OPS.map(id => ({ id })) : where.id.in.map((id: number) => ({ id, op_code: `OP-${id}`, name: 'op' })))),
    },
    work_order: {
      findUnique: jest.fn(async ({ where }: any) => {
        const w = st.wos.find(x => x.id === where.id)
        if (!w) return null
        return {
          id: w.id, wo_code: w.wo_code, source_routing_op_id: w.op, mo_id: w.mo ?? 1, sequence: w.seq ?? 10,
          marks: w.marks.filter(m => !m.removed).map(m => ({ qty_planned: String(m.qty), bom_assembly: { assembly_mark: m.mark, dispatch: { project_id: m.project, zone_id: m.zone } } })),
        }
      }),
    },
    work_order_mark: {
      findMany: jest.fn(async ({ where }: any) => markRows()
        .filter(({ w, m }) => !m.removed && matchWo(w, where.work_order) && matchDispatch(m, where.bom_assembly?.dispatch))
        .map(({ w, m }) => ({
          qty_planned: String(m.qty),
          work_order: { status: w.status, released_at: w.released_at, source_routing_op_id: w.op, mo_id: w.mo ?? 1, sequence: w.seq ?? 10 },
          bom_assembly: { assembly_mark: m.mark, dispatch: { project_id: m.project, zone_id: m.zone } },
        }))),
    },
    work_order_event: { create: jest.fn(async ({ data }: any) => st.events.push(data)) },
    cutting_plan_change: { createMany: jest.fn(async ({ data }: any) => { st.history.push(...data); return { count: data.length } }) },
    user_module_permission: {
      findUnique: jest.fn(async ({ where }: any) => (opts.perms?.[where.user_id_module.user_id] ? { can_delete: true } : { can_delete: false })),
    },
    $queryRaw: jest.fn(async (_s: TemplateStringsArray, _cls: number, p: number) => { st.locks.push(p); return [] }),
    $transaction: jest.fn(async (cb: any) => cb(db)),
  }
  const kits = {
    projectKits: jest.fn(async () => ({
      result: {
        assemblies: [
          ...Object.entries(st.kits).map(([mark, k], i) => ({ id: 10 + i, mark, zone: { id: 1 }, kits: k })),
          ...(opts.dupKits ?? []).map(({ mark, bu, fit }, i) => ({ id: 100 + i, mark, zone: { id: 1 }, kits: { bu, fit } })),
        ],
      },
    })),
  }
  const svc = new KitGateService(db, kits as any)
  return { st, db, kits, svc }
}

const kit = (status: string, sets_issued: number): Kit => ({ status, sets_issued })
const NA = kit('NA', 0)
const now = new Date()
const wo = (id: number, op: number | null, marks: Wo['marks'], status = 'NOT_STARTED'): Wo => ({ id, wo_code: `WO-${id}`, status, released_at: status === 'NOT_STARTED' ? null : now, op, marks })
const m = (mark: string, qty: number, extra: Partial<Wo['marks'][number]> = {}) => ({ mark, qty, zone: 1, project: 1, ...extra })
const admin = { sub: 1, role: 'admin' }
const planner = { sub: 7, role: 'user' }
const release = (svc: KitGateService, db: any, id: number, o: { reason?: string; user?: any } = {}) =>
  svc.checkRelease(db, id, { override_reason: o.reason, user: o.user ?? planner, userName: 'tester' })

describe('KitGateService.checkRelease', () => {
  it('OFF (no setting row): returns null — project lock taken before the mode read, no kit read, nothing written', async () => {
    const w = world({ wos: [wo(1, 122, [m('A1', 2)])], kits: { A1: { bu: kit('NOT_STARTED', 0), fit: NA } } })
    expect(await release(w.svc, w.db, 1)).toBeNull()
    expect(w.st.locks).toEqual([1])
    expect(w.db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(w.db.pp_project_setting.findUnique.mock.invocationCallOrder[0])
    expect(w.db.work_order_mark.findMany).not.toHaveBeenCalled()
    expect(w.kits.projectKits).not.toHaveBeenCalled()
    expect(w.st.events).toEqual([])
  })

  it('WARN + short: passes with the warning, EDIT event with the shortage note, under the project kit lock', async () => {
    const w = world({ mode: 'WARN', wos: [wo(1, 122, [m('A1', 2)])], kits: { A1: { bu: kit('ISSUED_PARTIAL', 1), fit: NA } } })
    const out = await release(w.svc, w.db, 1)
    expect(out).toMatchObject({ mode: 'WARN', stage: 'BU', result: 'WARN', overridden: false, shortages: [{ assembly_mark: 'A1', need: 2, issued: 1, released: 0 }] })
    expect(w.st.locks).toEqual([1])
    expect(w.st.events).toEqual([expect.objectContaining({ work_order_id: 1, event_type: 'EDIT', recorded_by: 'tester', notes: expect.stringContaining('A1 need 2, issued 1, released 0') })])
  })

  it('WARN + enough: PASS, no event', async () => {
    const w = world({ mode: 'WARN', wos: [wo(1, 122, [m('A1', 2)])], kits: { A1: { bu: kit('ISSUED', 2), fit: NA } } })
    expect(await release(w.svc, w.db, 1)).toMatchObject({ result: 'PASS', shortages: [] })
    expect(w.st.events).toEqual([])
  })

  it('BLOCK + short: 409 KIT_GATE with shortages and can_override (false for a planner, true for admin)', async () => {
    const w = world({ mode: 'BLOCK', wos: [wo(1, FIT_OP, [m('A1', 2)])], kits: { A1: { bu: kit('ISSUED', 2), fit: kit('READY', 0) } } })
    const err = await release(w.svc, w.db, 1).catch(e => e)
    expect(err).toBeInstanceOf(ConflictException)
    expect(err.getResponse()).toEqual({
      code: 'KIT_GATE', message: expect.any(String), mode: 'BLOCK', stage: 'FIT',
      shortages: [{ assembly_mark: 'A1', need: 2, issued: 0, released: 0 }], can_override: false,
    })
    const err2 = await release(w.svc, w.db, 1, { user: admin }).catch(e => e)
    expect(err2.getResponse()).toMatchObject({ can_override: true })
    expect(w.st.events).toEqual([])
  })

  it('BLOCK + enough → PASS; BLOCK + NA kit → PASS', async () => {
    const ok = world({ mode: 'BLOCK', wos: [wo(1, 122, [m('A1', 2)])], kits: { A1: { bu: kit('ISSUED', 2), fit: NA } } })
    expect(await release(ok.svc, ok.db, 1)).toMatchObject({ result: 'PASS' })
    const na = world({ mode: 'BLOCK', wos: [wo(1, 122, [m('A1', 2)])], kits: { A1: { bu: NA, fit: kit('NOT_STARTED', 0) } } })
    expect(await release(na.svc, na.db, 1)).toMatchObject({ result: 'PASS', shortages: [] })
    const none = world({ mode: 'BLOCK', wos: [wo(1, 122, [m('ZZ', 2)])], kits: {} })
    expect(await release(none.svc, none.db, 1)).toMatchObject({ result: 'PASS', marks: [expect.objectContaining({ kit_status: 'NO_KIT' })] })
  })

  it('BLOCK + override reason without part-production:delete → 403, nothing logged', async () => {
    const w = world({ mode: 'BLOCK', wos: [wo(1, 122, [m('A1', 1)])], kits: { A1: { bu: kit('READY', 0), fit: NA } } })
    await expect(release(w.svc, w.db, 1, { reason: 'erection tomorrow, plates on truck' })).rejects.toBeInstanceOf(ForbiddenException)
    expect(w.st.events).toEqual([])
    expect(w.st.history).toEqual([])
  })

  it('BLOCK + override reason with the permission: released, event notes + cutting_plan_change PP_WO_GATE', async () => {
    const w = world({ mode: 'BLOCK', wos: [wo(1, 122, [m('A1', 1)])], kits: { A1: { bu: kit('READY', 0), fit: NA } }, perms: { 7: true } })
    const out = await release(w.svc, w.db, 1, { reason: 'erection tomorrow, plates on truck' })
    expect(out).toMatchObject({ result: 'BLOCK', overridden: true, override_reason: 'erection tomorrow, plates on truck' })
    expect(w.st.events[0].notes).toMatch(/^Kit gate OVERRIDE \(BLOCK, Kit-BU\): erection tomorrow, plates on truck — A1 need 1, issued 0, released 0/)
    expect(w.st.history).toEqual([expect.objectContaining({ entity: 'PP_WO_GATE', entity_id: 1, field: 'kit_gate_override', changed_by_uid: 7 })])
  })

  it('two WOs on the same op share the issued sets; other ops, removed marks, unreleased and cancelled WOs do not count', async () => {
    const wos = [
      wo(1, 122, [m('A1', 2)], 'RELEASED'), // holds 2 of the 3 issued Kit-BU sets on OP 122
      wo(2, 122, [m('A1', 2)]), // wants 2 more → only 1 left
      wo(3, 123, [m('A1', 3)], 'IN_PROGRESS'), // another BU step: its own count
      wo(4, 122, [m('A1', 5, { removed: true })], 'RELEASED'), // removed mark
      wo(5, 122, [m('A1', 5)], 'CANCELLED'),
      wo(6, 122, [m('A1', 5)]), // not released
      { ...wo(7, 122, [m('A1', 5)], 'ON_HOLD'), released_at: null }, // held before release
    ]
    const w = world({ mode: 'BLOCK', wos, kits: { A1: { bu: kit('ISSUED_PARTIAL', 3), fit: NA } } })
    const err = await release(w.svc, w.db, 2).catch(e => e)
    expect(err.getResponse().shortages).toEqual([{ assembly_mark: 'A1', need: 2, issued: 3, released: 2 }])
    w.st.wos[1].marks[0].qty = 1
    expect(await release(w.svc, w.db, 2)).toMatchObject({ result: 'PASS' })
  })

  it('WOs without a routing op count as one operation only per (mo_id, sequence), not every null-op WO', async () => {
    const wos = [
      { ...wo(1, null, [m('A1', 2)], 'RELEASED'), mo: 2, seq: 10 }, // another MO's legacy WO
      { ...wo(2, null, [m('A1', 1)], 'RELEASED'), mo: 1, seq: 20 }, // same MO, other step
      { ...wo(3, null, [m('A1', 1)], 'RELEASED'), mo: 1, seq: 10 }, // same MO + sequence: counts
      { ...wo(4, null, [m('A1', 1)]), mo: 1, seq: 10 },
    ]
    const w = world({ mode: 'BLOCK', wos, kits: { A1: { bu: NA, fit: kit('ISSUED_PARTIAL', 2) } } })
    expect(await release(w.svc, w.db, 4)).toMatchObject({ result: 'PASS', marks: [expect.objectContaining({ need: 1, issued: 2, released: 1 })] })
    // void: each legacy (mo, sequence) is its own operation; the worst one is 2 (MO 2), not 2+1+1
    expect(await w.svc.voidBlockReason(w.db, { issue_id: 9, project_id: 1, zone_id: 1, assembly_mark: 'A1', stage: 'FIT', sets: 1 }))
      .toMatch(/drop to 1 issued set\(s\) but 2 set\(s\)/)
  })

  it('padded override reason shorter than 10 characters after trim → 400 before any lock', async () => {
    const w = world({ mode: 'BLOCK', wos: [wo(1, 122, [m('A1', 1)])], kits: { A1: { bu: kit('READY', 0), fit: NA } }, perms: { 7: true } })
    await expect(release(w.svc, w.db, 1, { reason: '     short     ' })).rejects.toBeInstanceOf(BadRequestException)
    expect(w.st.locks).toEqual([])
    expect(w.st.events).toEqual([])
  })

  it('a mark ACTIVE on two rows of the zone: issued sets are summed over the rows (allocateKits splits them)', async () => {
    const w = world({ mode: 'BLOCK', wos: [wo(1, FIT_OP, [m('B1', 5)])], dupKits: [
      { mark: 'B1', bu: NA, fit: kit('ISSUED', 3) },
      { mark: 'b1 ', bu: NA, fit: kit('ISSUED', 2) },
    ] })
    expect(await release(w.svc, w.db, 1)).toMatchObject({ result: 'PASS', marks: [expect.objectContaining({ need: 5, issued: 5 })] })
  })
})

describe('KitGateService.voidBlockReason', () => {
  const q = { issue_id: 9, project_id: 1, zone_id: 1, assembly_mark: 'A1', stage: 'BU' as const, sets: 1 }

  it('refuses a void that would take issued sets below what a released WO of the stage holds', async () => {
    const w = world({ wos: [wo(1, 122, [m('A1', 2)], 'RELEASED')], kits: { A1: { bu: kit('ISSUED', 2), fit: NA } } })
    expect(await w.svc.voidBlockReason(w.db, q)).toMatch(/drop to 1 issued set\(s\) but 2 set\(s\) are already released .* OP-122/)
  })

  it('allows it when sets stay ≥ released, when only the other stage is released, and when nothing is released', async () => {
    const enough = world({ wos: [wo(1, 122, [m('A1', 1)], 'IN_PROGRESS')], kits: { A1: { bu: kit('ISSUED', 2), fit: NA } } })
    expect(await enough.svc.voidBlockReason(enough.db, q)).toBeNull()
    const fitOnly = world({ wos: [wo(1, FIT_OP, [m('A1', 2)], 'RELEASED')], kits: { A1: { bu: kit('ISSUED', 2), fit: kit('ISSUED', 2) } } })
    expect(await fitOnly.svc.voidBlockReason(fitOnly.db, q)).toBeNull()
    const fitStage = await fitOnly.svc.voidBlockReason(fitOnly.db, { ...q, stage: 'FIT' })
    expect(fitStage).toMatch(/Kit-FIT would drop to 1/)
    const idle = world({ wos: [wo(1, 122, [m('A1', 2)])], kits: { A1: { bu: kit('ISSUED', 2), fit: NA } } })
    expect(await idle.svc.voidBlockReason(idle.db, q)).toBeNull()
    expect(idle.kits.projectKits).not.toHaveBeenCalled()
  })

  it('works whatever the gate mode (a void never orphans a released WO)', async () => {
    const w = world({ mode: null, wos: [wo(1, 122, [m('A1', 1)], 'DONE')], kits: { A1: { bu: kit('ISSUED', 1), fit: NA } } })
    expect(await w.svc.voidBlockReason(w.db, q)).not.toBeNull()
  })
})

describe('KitGateService settings + preview', () => {
  it('GET with no row = OFF; PUT upserts and logs PP_SETTING once per change', async () => {
    const w = world()
    expect(await w.svc.getSetting(1)).toMatchObject({ project_id: 1, kit_gate_mode: 'OFF' })
    expect(await w.svc.putSetting(1, 'WARN', 5)).toMatchObject({ kit_gate_mode: 'WARN' })
    expect(w.st.history).toEqual([expect.objectContaining({ entity: 'PP_SETTING', entity_id: 1, field: 'kit_gate_mode', old_value: 'OFF', new_value: 'WARN', changed_by_uid: 5 })])
    await w.svc.putSetting(1, 'WARN', 5)
    expect(w.st.history).toHaveLength(1)
  })

  it('preview evaluates even when OFF (result OFF, marks flagged), without locks', async () => {
    const w = world({ wos: [wo(1, 122, [m('A1', 2)])], kits: { A1: { bu: kit('READY', 0), fit: NA } } })
    const p = await w.svc.preview(1, admin)
    expect(p).toMatchObject({ wo_id: 1, wo_code: 'WO-1', mode: 'OFF', stage: 'BU', result: 'OFF', can_override: true, marks: [expect.objectContaining({ assembly_mark: 'A1', need: 2, issued: 0, short: true })] })
    expect(w.st.locks).toEqual([])
  })
})
