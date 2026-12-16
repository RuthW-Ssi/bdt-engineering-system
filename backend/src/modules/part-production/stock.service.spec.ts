import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import 'reflect-metadata'
import { StockService } from './stock.service'
import { StockController } from './stock.controller'

type Row = Record<string, any>
const match = (row: Row, where: Row) => Object.entries(where).every(([k, v]) => row[k] === v)

const LOCS: Row[] = [
  { id: 1, code: 'WH/Plate', name: 'Plate warehouse', kind: 'PLATE_WH', is_default: true, active: true },
  { id: 2, code: 'WH/Rack-B', name: 'Rack B', kind: 'PLATE_WH', is_default: false, active: true },
  { id: 3, code: 'WH/Old', name: 'Old', kind: 'PLATE_WH', is_default: false, active: false },
  { id: 4, code: 'PP/Staging', name: 'Staging', kind: 'PLATE_STAGING', is_default: true, active: true },
  { id: 5, code: 'KIT/Area', name: 'Kit area', kind: 'KIT', is_default: true, active: true },
  { id: 6, code: 'KIT/Bay-2', name: 'Bay 2', kind: 'KIT', is_default: false, active: true },
  { id: 7, code: 'BU/Stock', name: 'BU stock', kind: 'BU_STOCK', is_default: true, active: true },
  { id: 8, code: 'BU/Stock-2', name: 'BU stock 2', kind: 'BU_STOCK', is_default: false, active: true },
  { id: 9, code: 'BU/Line', name: 'BU line', kind: 'BU_WIP', is_default: true, active: true },
]

function build() {
  const s = {
    locs: LOCS.map(l => ({ ...l })) as Row[],
    plates: [{ id: 1, status: 'AVAILABLE', location: 'WH/Plate' }, { id: 2, status: 'RESERVED', location: 'WH/Plate' }, { id: 3, status: 'AVAILABLE', location: 'PP/Staging' }] as Row[],
    tags: [
      { id: 10, qty: 6, qty_sorted: 4, qty_issued: 1, kit_location: 'KIT/Area' },
      { id: 11, qty: 6, qty_sorted: 2, qty_issued: 2, kit_location: 'KIT/Area' },
      { id: 12, qty: 6, qty_sorted: 0, qty_issued: 0, kit_location: null },
    ] as Row[],
    bu: [
      { id: 20, status: 'IN_STOCK', location: 'BU/Stock' },
      { id: 21, status: 'IN_PROCESS', location: 'BU/Line' },
      { id: 22, status: 'ISSUED', location: 'BU/Stock' },
    ] as Row[],
    moves: [] as Row[],
    history: [] as Row[],
  }
  const find = (rows: () => Row[]) => ({
    findUnique: jest.fn(async ({ where }: any) => {
      const r = rows().find(x => match(x, where))
      return r ? { ...r } : null
    }),
    findUniqueOrThrow: jest.fn(async ({ where }: any) => ({ ...rows().find(x => match(x, where))! })),
    updateMany: jest.fn(async ({ where, data }: any) => {
      const hit = rows().filter(r => match(r, where))
      hit.forEach(r => Object.assign(r, data))
      return { count: hit.length }
    }),
  })
  const pp_location = { ...find(() => s.locs), findMany: jest.fn(async () => s.locs), create: jest.fn(async ({ data }: any) => {
    if (s.locs.some(l => l.code === data.code)) throw new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '6' })
    const row = { id: 100 + s.locs.length, ...data }
    s.locs.push(row)
    return row
  }) }
  const tx = {
    pp_location,
    pp_plate: find(() => s.plates),
    pp_part_tag: find(() => s.tags),
    pp_bu_piece: find(() => s.bu),
    pp_stock_move: { createMany: jest.fn(async ({ data }: any) => { s.moves.push(...data); return { count: data.length } }) },
    cutting_plan_change: { createMany: jest.fn(async ({ data }: any) => { s.history.push(...data); return { count: data.length } }) },
  }
  const prisma = {
    ...tx,
    pp_part_tag: { ...tx.pp_part_tag, findMany: jest.fn(async () => s.tags.filter(t => t.qty_sorted > 0 && t.kit_location).map(t => ({ ...t, order_part: { drawing_part_no_version_no: 'P1', tag_part: 1, order_number: 'O', project_code: 'PRJ' } }))) },
    pp_plate: { ...tx.pp_plate, findMany: jest.fn(async () => s.plates.filter(p => ['AVAILABLE', 'RESERVED', 'ISSUED'].includes(p.status))) },
    pp_bu_piece: { ...tx.pp_bu_piece, findMany: jest.fn(async () => s.bu.filter(b => b.status === 'IN_STOCK')) },
    $transaction: jest.fn(async (cb: (t: any) => Promise<any>) => {
      const snap = JSON.stringify({ plates: s.plates, tags: s.tags, bu: s.bu, moves: s.moves, history: s.history, locs: s.locs })
      try { return await cb(tx) } catch (e) {
        const b = JSON.parse(snap)
        for (const k of ['plates', 'tags', 'bu', 'moves', 'history', 'locs'] as const) s[k].splice(0, s[k].length, ...b[k])
        throw e
      }
    }),
  }
  return { s, prisma, svc: new StockService(prisma as any) }
}

describe('StockService locations', () => {
  it('creates a non-default active location with history; duplicate code → 409', async () => {
    const { s, svc } = build()
    const loc = await svc.createLocation(3, { code: ' KIT/Bay-3 ', name: 'Bay 3', kind: 'KIT' })
    expect(loc).toMatchObject({ code: 'KIT/Bay-3', is_default: false, active: true, create_uid: 3 })
    expect(s.history[0]).toMatchObject({ entity: 'PP_LOCATION', field: 'created', changed_by_uid: 3 })
    await expect(svc.createLocation(3, { code: 'WH/Plate', name: 'x', kind: 'PLATE_WH' })).rejects.toBeInstanceOf(ConflictException)
  })
  it('deactivates a non-default location, never a default; rename is logged; unknown → 404', async () => {
    const { s, svc } = build()
    await expect(svc.updateLocation(1, 1, { active: false })).rejects.toBeInstanceOf(ConflictException)
    await svc.updateLocation(1, 6, { active: false, name: 'Bay two' })
    expect(s.locs.find(l => l.id === 6)).toMatchObject({ active: false, name: 'Bay two' })
    expect(s.history.map(h => h.field)).toEqual(['name', 'active'])
    await expect(svc.updateLocation(1, 99, { active: false })).rejects.toBeInstanceOf(NotFoundException)
  })
  it('the controller has no delete route for locations', () => {
    expect(Object.getOwnPropertyNames(StockController.prototype)).not.toContain('deleteLocation')
  })
})

describe('StockService.onHand', () => {
  it('tags: sorted minus issued, by kit location; fully issued and unsorted tags are left out', async () => {
    const { svc } = build()
    const r: any = (await svc.onHand({ kind: 'TAG' })).tags
    expect(r.items.map((t: Row) => [t.tag_id, t.on_hand])).toEqual([[10, 3]])
    expect(r.by_location).toEqual([{ location: 'KIT/Area', count: 3 }])
  })
  it('plates exclude consumed/withdrawn; BU shows IN_STOCK only; no kind = all three', async () => {
    const { svc } = build()
    const r: any = await svc.onHand({})
    expect(r.plates.total).toBe(3)
    expect(r.bu.items.map((b: Row) => b.code)).toEqual(['BU-000020'])
    expect(r.tags.total).toBe(1)
  })
})

describe('StockService.transfer', () => {
  it('plate: AVAILABLE between PLATE_WH writes a move + history in the same tx', async () => {
    const { s, svc } = build()
    const res = await svc.transfer(5, { item_type: 'PLATE', item_id: 1, to_location: 'WH/Rack-B' })
    expect(res).toMatchObject({ from_location: 'WH/Plate', to_location: 'WH/Rack-B', qty: 1 })
    expect(s.plates[0].location).toBe('WH/Rack-B')
    expect(s.moves[0]).toMatchObject({ item_type: 'PLATE', plate_id: 1, reason: 'TRANSFER', move_uid: 5, from_location: 'WH/Plate', to_location: 'WH/Rack-B' })
    expect(s.history[0]).toMatchObject({ entity: 'PP_PLATE', field: 'location' })
  })
  it('plate: RESERVED → 409; staged plate (not PLATE_WH) → 409; target of another kind → 400; same place → 400', async () => {
    const { s, svc } = build()
    await expect(svc.transfer(5, { item_type: 'PLATE', item_id: 2, to_location: 'WH/Rack-B' })).rejects.toBeInstanceOf(ConflictException)
    await expect(svc.transfer(5, { item_type: 'PLATE', item_id: 3, to_location: 'WH/Rack-B' })).rejects.toBeInstanceOf(ConflictException)
    await expect(svc.transfer(5, { item_type: 'PLATE', item_id: 1, to_location: 'PP/Staging' })).rejects.toBeInstanceOf(BadRequestException)
    await expect(svc.transfer(5, { item_type: 'PLATE', item_id: 1, to_location: 'KIT/Area' })).rejects.toBeInstanceOf(BadRequestException)
    await expect(svc.transfer(5, { item_type: 'PLATE', item_id: 1, to_location: 'WH/Plate' })).rejects.toBeInstanceOf(BadRequestException)
    await expect(svc.transfer(5, { item_type: 'PLATE', item_id: 99, to_location: 'WH/Rack-B' })).rejects.toBeInstanceOf(NotFoundException)
    expect(s.moves).toHaveLength(0)
  })
  it('deactivated or unknown target location is refused', async () => {
    const { s, svc } = build()
    await expect(svc.transfer(5, { item_type: 'PLATE', item_id: 1, to_location: 'WH/Old' })).rejects.toThrow('deactivated')
    await expect(svc.transfer(5, { item_type: 'PLATE', item_id: 1, to_location: 'WH/Nope' })).rejects.toBeInstanceOf(BadRequestException)
    expect(s.moves).toHaveLength(0)
  })
  it('tag: moves the whole on-hand to another KIT location with qty = sorted − issued', async () => {
    const { s, svc } = build()
    const res = await svc.transfer(5, { item_type: 'TAG', item_id: 10, to_location: 'KIT/Bay-2' })
    expect(res.qty).toBe(3)
    expect(s.tags[0].kit_location).toBe('KIT/Bay-2')
    expect(s.moves[0]).toMatchObject({ item_type: 'TAG', tag_id: 10, qty: 3, from_location: 'KIT/Area', to_location: 'KIT/Bay-2' })
    expect(s.history[0]).toMatchObject({ entity: 'PP_TAG', field: 'kit_location' })
    expect((await svc.transfer(5, { item_type: 'TAG', item_id: 10, to_location: 'KIT/Area', qty: 3 })).qty).toBe(3)
  })
  it('tag: qty above on-hand → 400, partial → 400, nothing in stock → 409, wrong target kind → 400', async () => {
    const { s, svc } = build()
    await expect(svc.transfer(5, { item_type: 'TAG', item_id: 10, to_location: 'KIT/Bay-2', qty: 4 })).rejects.toThrow('cannot transfer 4')
    await expect(svc.transfer(5, { item_type: 'TAG', item_id: 10, to_location: 'KIT/Bay-2', qty: 2 })).rejects.toThrow('Partial')
    await expect(svc.transfer(5, { item_type: 'TAG', item_id: 11, to_location: 'KIT/Bay-2' })).rejects.toBeInstanceOf(ConflictException)
    await expect(svc.transfer(5, { item_type: 'TAG', item_id: 10, to_location: 'BU/Stock' })).rejects.toBeInstanceOf(BadRequestException)
    expect(s.moves).toHaveLength(0)
  })
  it('tag: a concurrent sort/issue changes the counters → 409 and no move', async () => {
    const { s, prisma, svc } = build()
    prisma.pp_part_tag.updateMany.mockResolvedValueOnce({ count: 0 })
    await expect(svc.transfer(5, { item_type: 'TAG', item_id: 10, to_location: 'KIT/Bay-2' })).rejects.toBeInstanceOf(ConflictException)
    expect(s.moves).toHaveLength(0)
  })
  it('BU: only IN_STOCK, only between BU_STOCK', async () => {
    const { s, svc } = build()
    await svc.transfer(5, { item_type: 'BU', item_id: 20, to_location: 'BU/Stock-2' })
    expect(s.bu[0].location).toBe('BU/Stock-2')
    expect(s.moves[0]).toMatchObject({ item_type: 'BU', bu_piece_id: 20, to_location: 'BU/Stock-2' })
    await expect(svc.transfer(5, { item_type: 'BU', item_id: 21, to_location: 'BU/Stock-2' })).rejects.toBeInstanceOf(ConflictException) // IN_PROCESS
    await expect(svc.transfer(5, { item_type: 'BU', item_id: 22, to_location: 'BU/Stock-2' })).rejects.toBeInstanceOf(ConflictException) // ISSUED
    await expect(svc.transfer(5, { item_type: 'BU', item_id: 20, to_location: 'BU/Line' })).rejects.toBeInstanceOf(BadRequestException) // BU_WIP target
    await expect(svc.transfer(5, { item_type: 'BU', item_id: 20, to_location: 'BU/Stock-2', qty: 2 })).rejects.toBeInstanceOf(BadRequestException)
  })
})

describe('StockService.moves', () => {
  it('filters by item and by location (from or to), newest first, paged', async () => {
    const { prisma, svc } = build()
    const findMany = jest.fn(async (_a: any) => [{ id: 1, plate_id: 7, tag_id: null, bu_piece_id: null }])
    ;(prisma as any).pp_stock_move = { count: jest.fn(async () => 1), findMany }
    const r = await svc.moves({ item_type: 'PLATE', item_id: 7, location: 'WH/Plate', page: 2 })
    expect(findMany.mock.calls[0][0]).toMatchObject({
      where: { item_type: 'PLATE', plate_id: 7, OR: [{ from_location: 'WH/Plate' }, { to_location: 'WH/Plate' }] }, orderBy: { id: 'desc' }, skip: 50, take: 50,
    })
    expect(r.items[0]).toMatchObject({ item_id: 7, item_code: 'BP-000007' })
    await expect(svc.moves({ item_id: 7 })).rejects.toBeInstanceOf(BadRequestException)
  })
})
