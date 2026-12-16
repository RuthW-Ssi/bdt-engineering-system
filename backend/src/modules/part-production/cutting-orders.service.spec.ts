import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { CuttingOrdersService } from './cutting-orders.service'

// Small in-memory fake: updateMany/deleteMany honour the `where` (id + status + plate_id) the way Postgres would,
// so a service that skips a condition makes these tests fail. $transaction rolls the state back when the callback throws.

type Row = Record<string, any>
const D = (v: number | string) => new Prisma.Decimal(v)

function matches(row: Row, where: Row) {
  return Object.entries(where).every(([k, v]) => (v && typeof v === 'object' && 'in' in v ? v.in.includes(row[k]) : row[k] === v))
}

function build() {
  const s = {
    cos: [] as Row[],
    plates: [] as Row[],
    tags: [] as Row[],
    history: [] as Row[],
    nestings: [] as Row[],
    uploads: [] as Row[],
    moves: [] as Row[],
    seq: 1000,
  }
  const table = (rows: () => Row[]) => ({
    findUnique: jest.fn(async ({ where }: any) => {
      const r = rows().find(x => x.id === where.id)
      return r ? { ...r } : null
    }),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hit = rows().filter(r => matches(r, where))
      hit.forEach(r => Object.assign(r, data))
      return { count: hit.length }
    }),
    deleteMany: jest.fn(async ({ where }: any) => {
      const hit = rows().filter(r => matches(r, where))
      hit.forEach(r => rows().splice(rows().indexOf(r), 1))
      return { count: hit.length }
    }),
  })

  const cos = table(() => s.cos)
  const coFind = cos.findUnique
  const pp_cutting_order = {
    ...cos,
    // detail/includes: attach plate + nesting (with remnants) for the service
    findUnique: jest.fn(async (args: any) => {
      const r = await coFind(args)
      if (!r) return null
      const plate = s.plates.find(p => p.id === r.plate_id) ?? null
      const nesting = s.nestings.find(n => n.id === r.nesting_id)
      return { ...r, plate: plate && { ...plate }, nesting, remnants: s.plates.filter(p => p.source_co_id === r.id), tags: s.tags.filter(t => t.co_id === r.id) }
    }),
    createManyAndReturn: jest.fn(async ({ data, skipDuplicates }: any) => {
      expect(skipDuplicates).toBe(true)
      const out: Row[] = []
      for (const d of data) {
        if (s.cos.some(c => c.nesting_id === d.nesting_id && c.seq === d.seq)) continue
        const row = { id: ++s.seq, status: 'DRAFT', plate_id: null, ...d }
        s.cos.push(row)
        out.push({ id: row.id, nesting_id: row.nesting_id, seq: row.seq })
      }
      return out
    }),
  }
  const plates = table(() => s.plates)
  const pp_plate = {
    ...plates,
    create: jest.fn(async ({ data }: any) => {
      const row = { id: ++s.seq, ...data }
      s.plates.push(row)
      return { id: row.id }
    }),
    findMany: jest.fn(async () => s.plates.filter(p => p.status === 'AVAILABLE')),
  }
  const pp_part_tag = {
    createMany: jest.fn(async ({ data }: any) => {
      data.forEach((d: Row) => s.tags.push({ id: ++s.seq, qty_sorted: 0, ...d }))
      return { count: data.length }
    }),
  }
  const cutting_plan_change = {
    createMany: jest.fn(async ({ data }: any) => {
      s.history.push(...data)
      return { count: data.length }
    }),
    findMany: jest.fn(async () => []),
  }
  const pp_stock_move = { createMany: jest.fn(async ({ data }: any) => { s.moves.push(...data); return { count: data.length } }) }
  const tx = { pp_cutting_order, pp_plate, pp_part_tag, cutting_plan_change, pp_stock_move }
  const prisma = {
    ...tx,
    cutting_plan_upload: { findUnique: jest.fn(async ({ where }: any) => s.uploads.find(u => u.id === where.id) ?? null) },
    cutting_plan_nesting: {
      findMany: jest.fn(async ({ where }: any) => s.nestings.filter(n => n.upload_id === where.upload_id && (!where.id || where.id.in.includes(n.id)))),
    },
    $transaction: jest.fn(async (cb: (t: any) => Promise<any>) => {
      const snap = JSON.stringify({ cos: s.cos, plates: s.plates, tags: s.tags, history: s.history, moves: s.moves })
      try {
        return await cb(tx)
      } catch (e) {
        const back = JSON.parse(snap)
        for (const k of ['cos', 'plates', 'tags', 'history', 'moves'] as const) s[k].splice(0, s[k].length, ...back[k])
        throw e
      }
    }),
  }
  // capability gate (S30-CAP): no machine config → no check, as P1 — the real gate has its own spec
  const PLAN = { technology: 'PLASMA', technology_raw: 'Plasma [PlainCuttingUnit]', context: 'PLAN', machine_required: true, max_part_length_mm: 1500, ready: 0, total: 1, items: [{ machine_id: 3, verdict: 'WARN', ready: false, reasons: [] }] }
  const capability = {
    gateIssue: jest.fn(async (_args: any, _db?: any) => ({ machine_id: null, decision: null, override_reason: null }) as any),
    machinesForJob: jest.fn(async (_job: any, _user: any, _ctx?: string) => ({ ...PLAN, can_override: false })),
    readinessByTechnology: jest.fn(async (techs: string[]) => Object.fromEntries(techs.map(t => [t, { ready: 0, total: 1 }]))),
  }
  return { s, prisma, capability, svc: new CuttingOrdersService(prisma as any, capability as any) }
}

const NESTING = {
  id: 10, upload_id: 1, cuttingplan_number: 'CP-1', quality: 'SS400', thick_mm: D(12), width_mm: D(1524), length_mm: D(6096), count: 2,
  order_parts: [{ id: 501, nested: 4 }, { id: 502, nested: 1 }, { id: 503, nested: null }],
  remnants: [{ length_mm: D(2000), width_mm: D(1524), count: 2 }],
}

function plateRow(id: number, extra: Row = {}): Row {
  return {
    id, source_plate_no: `SC-${id}`, source_type: 'MILL_PLATE', grade: 'SS400', thick_mm: D(12), width_mm: D(1524), length_mm: D(6096),
    weight_kg: D(875), heat_no: 'H2412345', coil_no: 'C1', production_lot: 'L1', slab_heat_no: 'S1', grn_ref: 'GRN-1', mill_cert_no: 'MC-1',
    supplier: 'SSI', location: 'WH/Plate', status: 'AVAILABLE', ...extra,
  }
}

function seed(coStatus = 'DRAFT', plateStatus = 'AVAILABLE') {
  const b = build()
  b.s.uploads.push({ id: 1, plan_type: 'PLATE' }, { id: 2, plan_type: 'SHAPE' })
  b.s.nestings.push({ ...NESTING })
  b.s.plates.push(plateRow(1, { status: plateStatus }), plateRow(2), plateRow(3, { thick_mm: D(10) }), plateRow(4, { grade: 'SM490' }))
  b.s.cos.push({ id: 45, nesting_id: 10, seq: 1, status: coStatus, plate_id: coStatus === 'DRAFT' ? null : 1, override_reason: null })
  // detail() reads history separately; keep its own spy simple
  jest.spyOn(b.svc, 'detail').mockImplementation(async (id: number) => ({ id, code: `CO-${id}` }) as any)
  return b
}

const h = (s: Row, field: string) => s.history.filter((x: Row) => x.field === field)

describe('CuttingOrdersService', () => {
  describe('generate', () => {
    it('creates count COs per nesting and one tag per nested order part; second run creates nothing', async () => {
      const { s, svc } = build()
      s.uploads.push({ id: 1, plan_type: 'PLATE' })
      s.nestings.push({ ...NESTING })
      const first = await svc.generate(7, { upload_id: 1 })
      expect(first).toMatchObject({ created: 2, existing: 0, tags_created: 4 })
      expect(s.cos.map(c => c.seq)).toEqual([1, 2])
      expect(s.tags.filter(t => t.order_part_id === 501).map(t => t.qty)).toEqual([4, 4]) // nested is per plate
      expect(s.tags.some(t => t.order_part_id === 503)).toBe(false)
      expect(h(s, 'created')).toHaveLength(2)

      const again = await svc.generate(7, { upload_id: 1 })
      expect(again).toMatchObject({ created: 0, existing: 2, tags_created: 0 })
      expect(s.cos).toHaveLength(2)
      expect(s.tags).toHaveLength(4)
    })
    it('count null → one CO', async () => {
      const { s, svc } = build()
      s.uploads.push({ id: 1, plan_type: 'PLATE' })
      s.nestings.push({ ...NESTING, count: null })
      expect((await svc.generate(1, { upload_id: 1 })).created).toBe(1)
    })
    it('refuses SHAPE uploads, unknown uploads and foreign nesting ids', async () => {
      const { s, svc } = build()
      s.uploads.push({ id: 1, plan_type: 'PLATE' }, { id: 2, plan_type: 'SHAPE' })
      s.nestings.push({ ...NESTING })
      await expect(svc.generate(1, { upload_id: 2 })).rejects.toBeInstanceOf(BadRequestException)
      await expect(svc.generate(1, { upload_id: 9 })).rejects.toBeInstanceOf(NotFoundException)
      await expect(svc.generate(1, { upload_id: 1, nesting_ids: [10, 99] })).rejects.toThrow('99')
    })
  })

  describe('reserve', () => {
    it('DRAFT + AVAILABLE fitting plate → RESERVED with history in the same transaction', async () => {
      const { s, svc } = seed()
      await svc.reserve(7, 45, { plate_id: 2 })
      expect(s.cos[0]).toMatchObject({ status: 'RESERVED', plate_id: 2, reserved_uid: 7, override_reason: null })
      expect(s.plates.find(p => p.id === 2)!.status).toBe('RESERVED')
      expect(s.history.map(x => `${x.entity}:${x.field}:${x.new_value}`)).toEqual(['PP_CO:status:RESERVED', 'PP_CO:plate_id:2', 'PP_PLATE:status:RESERVED'])
    })
    it('race: the plate was taken between the read and the update → 409 and nothing changes', async () => {
      const { s, prisma, svc } = seed()
      prisma.pp_plate.updateMany.mockResolvedValueOnce({ count: 0 })
      await expect(svc.reserve(7, 45, { plate_id: 2 })).rejects.toBeInstanceOf(ConflictException)
      expect(s.cos[0]).toMatchObject({ status: 'DRAFT', plate_id: null })
      expect(s.history).toHaveLength(0)
    })
    it('race: the CO was reserved by someone else → 409 and the plate update is rolled back', async () => {
      const { s, prisma, svc } = seed()
      prisma.pp_cutting_order.updateMany.mockResolvedValueOnce({ count: 0 })
      await expect(svc.reserve(7, 45, { plate_id: 2 })).rejects.toBeInstanceOf(ConflictException)
      expect(s.plates.find(p => p.id === 2)!.status).toBe('AVAILABLE')
      expect(s.history).toHaveLength(0)
    })
    it('unique plate_id backstop (P2002) → 409', async () => {
      const { prisma, svc } = seed()
      prisma.pp_cutting_order.updateMany.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '6' }))
      await expect(svc.reserve(7, 45, { plate_id: 2 })).rejects.toBeInstanceOf(ConflictException)
    })
    it('the conditional updates carry the status conditions', async () => {
      const { prisma, svc } = seed()
      await svc.reserve(7, 45, { plate_id: 2 })
      expect(prisma.pp_plate.updateMany.mock.calls[0][0].where).toEqual({
        id: 2, status: 'AVAILABLE', thick_mm: D(12), grade: 'SS400', width_mm: D(1524), length_mm: D(6096), // the values the fit check used
      })
      expect(prisma.pp_cutting_order.updateMany.mock.calls[0][0].where).toEqual({ id: 45, status: 'DRAFT', plate_id: null })
    })
    it('thickness mismatch → 400 even with an override reason', async () => {
      const { s, svc } = seed()
      await expect(svc.reserve(7, 45, { plate_id: 3, override_reason: 'boss approved it' })).rejects.toThrow('cannot be overridden')
      // no FIT_MISMATCH code: the client must not offer an override for thickness
      const err = await svc.reserve(7, 45, { plate_id: 3 }).catch(e => e)
      expect((err as BadRequestException).getResponse()).not.toHaveProperty('code')
      expect(s.cos[0].status).toBe('DRAFT')
    })
    it('grade/size-only mismatch answers code FIT_MISMATCH with the problems', async () => {
      const { svc } = seed()
      const err = await svc.reserve(7, 45, { plate_id: 4 }).catch(e => e)
      expect(err).toBeInstanceOf(BadRequestException)
      expect((err as BadRequestException).getResponse()).toMatchObject({ code: 'FIT_MISMATCH', problems: [expect.objectContaining({ field: 'grade', overridable: true })] })
    })
    it('grade mismatch needs a reason; with one it is stored and logged', async () => {
      const { s, svc } = seed()
      await expect(svc.reserve(7, 45, { plate_id: 4 })).rejects.toBeInstanceOf(BadRequestException)
      await svc.reserve(7, 45, { plate_id: 4, override_reason: 'SM490 is higher grade' })
      expect(s.cos[0].override_reason).toBe('SM490 is higher grade')
      expect(h(s, 'override_reason')[0].new_value).toBe('SM490 is higher grade')
    })
    it('plate not AVAILABLE → 409; CO not DRAFT → 409; unknown → 404', async () => {
      const a = seed()
      a.s.plates.find(p => p.id === 2)!.status = 'WITHDRAWN'
      await expect(a.svc.reserve(7, 45, { plate_id: 2 })).rejects.toBeInstanceOf(ConflictException)
      const b = seed('RESERVED', 'RESERVED')
      await expect(b.svc.reserve(7, 45, { plate_id: 2 })).rejects.toBeInstanceOf(ConflictException)
      await expect(b.svc.reserve(7, 99, { plate_id: 2 })).rejects.toBeInstanceOf(NotFoundException)
      await expect(a.svc.reserve(7, 45, { plate_id: 99 })).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('detail', () => {
    it('carries planned_remnants for one plate (nesting remnant count split over the nesting count)', async () => {
      const { svc } = seed()
      ;(svc.detail as jest.Mock).mockRestore()
      const d = await svc.detail(45)
      expect(d.planned_remnants).toEqual([{ length_mm: 2000, width_mm: 1524 }])
    })
    it('capability_plan (PLAN context, no can_override) while DRAFT / RESERVED; null once ISSUED', async () => {
      const { s, svc, capability } = seed()
      ;(svc.detail as jest.Mock).mockRestore()
      s.nestings[0].technology = 'Plasma [PlainCuttingUnit]'
      const d = await svc.detail(45)
      expect(capability.machinesForJob).toHaveBeenCalledWith({ nesting_id: 10, technology: 'Plasma [PlainCuttingUnit]', thick_mm: 12 }, null, 'PLAN')
      expect(d.capability_plan).toMatchObject({ context: 'PLAN', ready: 0, total: 1 })
      expect(d.capability_plan).not.toHaveProperty('can_override')
      s.cos[0].status = 'ISSUED'
      expect((await svc.detail(45)).capability_plan).toBeNull()
    })
    it('list: capability_by_technology once per distinct technology on the page + capability_technology per row', async () => {
      const { svc, capability, prisma } = seed()
      const row = (id: number, technology: string | null) => ({ id, nesting: { technology }, plate: null })
      Object.assign(prisma.pp_cutting_order, {
        count: jest.fn(async () => 3),
        findMany: jest.fn(async () => [row(1, 'Plasma [PlainCuttingUnit]'), row(2, 'Plasma [PlainCuttingUnit]'), row(3, 'Gas [PlainCuttingUnit]'), row(4, 'Laser')]),
      })
      const r = await svc.list({})
      expect(capability.readinessByTechnology).toHaveBeenCalledTimes(1)
      expect(r.capability_by_technology).toEqual({ PLASMA: { ready: 0, total: 1 }, GAS: { ready: 0, total: 1 } })
      expect(r.items.map((i: Row) => i.capability_technology)).toEqual(['PLASMA', 'PLASMA', 'GAS', null])
    })
    it('reserve answers with the detail, so it carries capability_plan', async () => {
      const { svc } = seed()
      ;(svc.detail as jest.Mock).mockRestore()
      const r = await svc.reserve(7, 45, { plate_id: 2 })
      expect(r.status).toBe('RESERVED')
      expect(r.capability_plan).toMatchObject({ ready: 0, total: 1 })
    })
  })

  describe('release / issue', () => {
    it('issue: RESERVED → ISSUED, plate to PP/Staging', async () => {
      const { s, svc } = seed('RESERVED', 'RESERVED')
      await svc.issue(7, 45)
      expect(s.cos[0]).toMatchObject({ status: 'ISSUED', issued_uid: 7 })
      expect(s.plates[0]).toMatchObject({ status: 'ISSUED', location: 'PP/Staging' })
      expect(s.history.map(x => x.field)).toEqual(['status', 'status', 'location'])
    })
    it('release from ISSUED: CO back to DRAFT, plate AVAILABLE at WH/Plate', async () => {
      const { s, svc } = seed('ISSUED', 'ISSUED')
      s.plates[0].location = 'PP/Staging'
      await svc.release(7, 45)
      expect(s.cos[0]).toMatchObject({ status: 'DRAFT', plate_id: null, override_reason: null })
      expect(s.plates[0]).toMatchObject({ status: 'AVAILABLE', location: 'WH/Plate' })
      expect(h(s, 'location')).toHaveLength(1)
    })
    it('release from RESERVED', async () => {
      const { s, svc } = seed('RESERVED', 'RESERVED')
      await svc.release(7, 45)
      expect(s.cos[0].status).toBe('DRAFT')
      expect(s.plates[0].status).toBe('AVAILABLE')
    })
    it('release DRAFT or CUT → 409; issue from DRAFT → 409', async () => {
      await expect(seed().svc.release(7, 45)).rejects.toBeInstanceOf(ConflictException)
      await expect(seed('CUT', 'CONSUMED').svc.release(7, 45)).rejects.toBeInstanceOf(ConflictException)
      await expect(seed().svc.issue(7, 45)).rejects.toBeInstanceOf(ConflictException)
    })
  })

  describe('capability gate (S30-CAP)', () => {
    const BLOCKED = { verdict: 'BLOCK', mode: 'ENFORCE', reasons: [{ code: 'NO_QUICK_TODAY', severity: 'BLOCK', message: 'x' }] }
    it('passes nesting technology / thickness and the body to the gate; no machine → CO row untouched by capability', async () => {
      const { s, svc, capability } = seed('RESERVED', 'RESERVED')
      s.nestings[0].technology = 'Plasma [PlainCuttingUnit]'
      const r = await svc.issue(7, 45, {}, { sub: 7, role: 'BTE' })
      expect(capability.gateIssue).toHaveBeenCalledWith(expect.objectContaining({ nesting_id: 10, technology: 'Plasma [PlainCuttingUnit]', thick_mm: 12, machine_id: null, override_reason: null }), expect.anything())
      expect(s.cos[0].machine_id).toBeUndefined()
      expect(s.cos[0].qc_100).toBeUndefined()
      expect(r.capability).toBeNull()
    })
    it('the gate runs inside the issue transaction after the status claim; a BLOCK rolls it back (CO stays RESERVED)', async () => {
      const { s, svc, capability, prisma } = seed('RESERVED', 'RESERVED')
      let seen: Row = {}
      capability.gateIssue.mockImplementationOnce(async (_args: any, db: any) => {
        seen = { status: s.cos[0].status, inTx: db !== undefined && db !== prisma }
        throw new ConflictException({ code: 'CAPABILITY_BLOCK' })
      })
      await expect(svc.issue(7, 45, { machine_id: 3 })).rejects.toBeInstanceOf(ConflictException)
      expect(seen).toEqual({ status: 'ISSUED', inTx: true }) // claimed first, decided with the transaction client
      expect(prisma.$transaction).toHaveBeenCalledTimes(1)
      expect(s.cos[0].status).toBe('RESERVED')
      expect(s.cos[0].issued_uid).toBeUndefined()
      expect(s.plates[0].status).toBe('RESERVED')
      expect(s.history).toHaveLength(0)
      expect(s.moves).toHaveLength(0)
    })
    it('a concurrent issue that lost the claim never reaches the gate', async () => {
      const { s, svc, capability } = seed('RESERVED', 'RESERVED')
      s.cos[0].plate_id = 99 // someone released / re-reserved it between the read and the claim
      ;(svc as any).prisma.pp_cutting_order.findUnique = jest.fn(async () => ({ id: 45, status: 'RESERVED', plate_id: 1, nesting_id: 10, plate: { location: 'WH/Plate' }, nesting: { technology: null, thick_mm: 12 } }))
      await expect(svc.issue(7, 45, { machine_id: 3 })).rejects.toBeInstanceOf(ConflictException)
      expect(capability.gateIssue).not.toHaveBeenCalled()
    })
    it('override: machine + reason + qc_100 stored with history; release clears them; qc100-done once', async () => {
      const { s, svc, capability } = seed('RESERVED', 'RESERVED')
      capability.gateIssue.mockResolvedValueOnce({ machine_id: 3, decision: BLOCKED, override_reason: 'urgent, QC checks all parts' } as any)
      const r = await svc.issue(7, 45, { machine_id: 3, capability_override_reason: 'urgent, QC checks all parts' })
      expect(s.cos[0]).toMatchObject({ status: 'ISSUED', machine_id: 3, capability_override_reason: 'urgent, QC checks all parts', capability_override_uid: 7, qc_100: true })
      expect(s.history.map((x: Row) => x.field)).toEqual(['status', 'status', 'location', 'machine_id', 'capability_override', 'qc_100'])
      expect(r.capability).toMatchObject({ machine_id: 3, verdict: 'BLOCK', overridden: true })
      s.cos[0].qc_100_done_at = null
      await svc.qc100Done(9, 45)
      expect(s.cos[0]).toMatchObject({ qc_100_done_uid: 9 })
      await expect(svc.qc100Done(9, 45)).rejects.toBeInstanceOf(ConflictException)
      await svc.release(7, 45)
      expect(s.cos[0]).toMatchObject({ status: 'DRAFT', machine_id: null, capability_override_reason: null, capability_override_uid: null, qc_100: false, qc_100_done_at: null })
    })
    it('WARN: machine stored, no qc_100, warnings returned', async () => {
      const { s, svc, capability } = seed('RESERVED', 'RESERVED')
      capability.gateIssue.mockResolvedValueOnce({ machine_id: 3, decision: { ...BLOCKED, verdict: 'WARN' }, override_reason: null } as any)
      const r = await svc.issue(7, 45, { machine_id: 3 })
      expect(s.cos[0].machine_id).toBe(3)
      expect(s.cos[0].qc_100).toBeUndefined()
      expect(r.capability).toMatchObject({ verdict: 'WARN', overridden: false })
    })
    it('qc100-done on an order without 100% QC → 409', async () => {
      const { svc } = seed('ISSUED', 'ISSUED')
      await expect(svc.qc100Done(9, 45)).rejects.toBeInstanceOf(ConflictException)
    })
  })

  describe('stock moves (P2)', () => {
    const mv = (s: Row) => s.moves.map((m: Row) => `${m.reason}:${m.plate_id}:${m.from_location}>${m.to_location}`)
    it('issue writes WH/Plate → PP/Staging, release from ISSUED writes it back, both with the CO ref', async () => {
      const { s, svc } = seed('RESERVED', 'RESERVED')
      await svc.issue(7, 45)
      expect(mv(s)).toEqual(['ISSUE:1:WH/Plate>PP/Staging'])
      expect(s.moves[0]).toMatchObject({ item_type: 'PLATE', qty: 1, ref_type: 'PP_CO', ref_id: 45, move_uid: 7 })
      await svc.release(7, 45)
      expect(mv(s)).toEqual(['ISSUE:1:WH/Plate>PP/Staging', 'RELEASE:1:PP/Staging>WH/Plate'])
    })
    it('release from RESERVED moves nothing (plate never left the warehouse)', async () => {
      const { s, svc } = seed('RESERVED', 'RESERVED')
      await svc.release(7, 45)
      expect(s.moves).toHaveLength(0)
    })
    it('cut consumes the plate (to null) and every remnant arrives from outside at WH/Plate', async () => {
      const { s, svc } = seed('ISSUED', 'ISSUED')
      s.plates[0].location = 'PP/Staging'
      await svc.cut(7, 45, { remnants: [{ length_mm: 1000, width_mm: 500 }, { length_mm: 800, width_mm: 300 }] })
      expect(s.moves.map((m: Row) => `${m.reason}:${m.from_location}>${m.to_location}`)).toEqual(['CUT:PP/Staging>null', 'REMNANT:null>WH/Plate', 'REMNANT:null>WH/Plate'])
      expect(s.moves.filter((m: Row) => m.reason === 'REMNANT').map((m: Row) => m.plate_id)).toEqual(s.plates.filter((p: Row) => p.source_co_id === 45).map((p: Row) => p.id))
    })
    it('a failed state change rolls the moves back; a repeated cut writes no second set', async () => {
      const { s, prisma, svc } = seed('ISSUED', 'ISSUED')
      s.plates[0].location = 'PP/Staging'
      prisma.pp_plate.updateMany.mockResolvedValueOnce({ count: 0 })
      await expect(svc.cut(7, 45, {})).rejects.toBeInstanceOf(ConflictException)
      expect(s.moves).toHaveLength(0)
      await svc.cut(7, 45, { no_remnant: true })
      await svc.cut(7, 45, { no_remnant: true })
      expect(mv(s)).toEqual(['CUT:1:PP/Staging>null'])
    })
  })

  describe('cut', () => {
    const remnants = (s: Row) => s.plates.filter((p: Row) => p.source_co_id === 45)

    it('default: planned remnants per plate copy every traceability field', async () => {
      const { s, svc } = seed('ISSUED', 'ISSUED')
      const res = await svc.cut(7, 45, {})
      expect(res.already).toBe(false)
      expect(s.cos[0]).toMatchObject({ status: 'CUT', cut_uid: 7 })
      expect(s.plates[0].status).toBe('CONSUMED')
      const r = remnants(s)
      expect(r).toHaveLength(1) // remnant count 2 over nesting count 2 = 1 per plate
      expect(r[0]).toMatchObject({
        source_type: 'REMNANT', status: 'AVAILABLE', location: 'WH/Plate', parent_plate_id: 1, source_co_id: 45,
        grade: 'SS400', heat_no: 'H2412345', coil_no: 'C1', production_lot: 'L1', slab_heat_no: 'S1', grn_ref: 'GRN-1', mill_cert_no: 'MC-1', supplier: 'SSI',
        width_mm: 1524, length_mm: 2000, weight_kg: 287.122,
      })
      expect(r[0].source_plate_no).toBeUndefined()
      expect(String(r[0].thick_mm)).toBe('12')
      expect(s.history.map(x => `${x.entity}:${x.field}`)).toEqual(['PP_CO:status', 'PP_PLATE:status', 'PP_PLATE:created'])
    })
    it('explicit remnants replace the planned ones and are logged', async () => {
      const { s, svc } = seed('ISSUED', 'ISSUED')
      await svc.cut(7, 45, { remnants: [{ length_mm: 1000, width_mm: 500 }, { length_mm: 800, width_mm: 300 }] })
      expect(remnants(s).map(r => `${r.width_mm}x${r.length_mm}`)).toEqual(['500x1000', '300x800'])
      expect(h(s, 'remnants')).toHaveLength(1)
    })
    it('no_remnant → none', async () => {
      const { s, svc } = seed('ISSUED', 'ISSUED')
      await svc.cut(7, 45, { no_remnant: true })
      expect(remnants(s)).toHaveLength(0)
      expect(s.plates[0].status).toBe('CONSUMED')
    })
    it('both remnants and no_remnant → 400; remnant bigger than the plate → 400', async () => {
      const { svc } = seed('ISSUED', 'ISSUED')
      await expect(svc.cut(7, 45, { no_remnant: true, remnants: [{ length_mm: 10, width_mm: 10 }] })).rejects.toBeInstanceOf(BadRequestException)
      await expect(svc.cut(7, 45, { remnants: [{ length_mm: 7000, width_mm: 10 }] })).rejects.toThrow('bigger than the plate')
    })
    it('second cut is a no-op returning already: true', async () => {
      const { s, prisma, svc } = seed('ISSUED', 'ISSUED')
      await svc.cut(7, 45, {})
      const before = { plates: s.plates.length, history: s.history.length }
      const second = await svc.cut(7, 45, {})
      expect(second.already).toBe(true)
      expect(s.plates.length).toBe(before.plates)
      expect(s.history.length).toBe(before.history)
      expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    })
    it('concurrent cut: the conditional update finds it already CUT → already: true, no remnants', async () => {
      const { s, prisma, svc } = seed('ISSUED', 'ISSUED')
      prisma.pp_cutting_order.updateMany.mockImplementationOnce(async () => {
        s.cos[0].status = 'CUT' // the other request won
        return { count: 0 }
      })
      const res = await svc.cut(7, 45, {})
      expect(res.already).toBe(true)
      expect(remnants(s)).toHaveLength(0)
    })
    it('cut from RESERVED → 409', async () => {
      await expect(seed('RESERVED', 'RESERVED').svc.cut(7, 45, {})).rejects.toBeInstanceOf(ConflictException)
    })
    it('plate not ISSUED any more → 409 and the CO stays ISSUED', async () => {
      const { s, svc } = seed('ISSUED', 'ISSUED')
      s.plates[0].status = 'WITHDRAWN'
      await expect(svc.cut(7, 45, {})).rejects.toBeInstanceOf(ConflictException)
      expect(s.cos[0].status).toBe('ISSUED')
      expect(remnants(s)).toHaveLength(0)
    })
  })

  describe('delete', () => {
    it('DRAFT is deleted and logged', async () => {
      const { s, svc } = seed()
      expect(await svc.remove(7, 45)).toEqual({ deleted: true, id: 45 })
      expect(s.cos).toHaveLength(0)
      expect(h(s, 'deleted')).toEqual([expect.objectContaining({ entity: 'PP_CO', entity_id: 45, changed_by_uid: 7 })])
    })
    it('not DRAFT → 409', async () => {
      const { s, svc } = seed('RESERVED', 'RESERVED')
      await expect(svc.remove(7, 45)).rejects.toBeInstanceOf(ConflictException)
      expect(s.cos).toHaveLength(1)
    })
  })

  describe('candidates', () => {
    it('fitting plates first, each with its problems', async () => {
      const { svc } = seed()
      const res = await svc.candidates(45)
      expect(res.items[0].problems).toEqual([])
      const sm = res.items.find(i => i.id === 4)!
      expect(sm.problems.map(p => p.field)).toEqual(['grade'])
      expect(res.items.findIndex(i => i.id === 4)).toBeGreaterThan(res.items.findIndex(i => i.id === 2))
    })
  })
})
