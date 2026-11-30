import { bomBadge, bomUpdates, openDecisionCount, BOM_ACK_REASON } from './mo-bom-updates'

// MO follows the BOM (2026-11-26, wiki features/mo-bom-sync-plan.md §4,
// decisions 10/12/15): what the MO page's BOM update button lists.

type Mark = { id: number; work_order_id: number; bom_assembly_id: number; qty_planned: string; qty_done: string | null; bom_assembly: { assembly_mark: string; status?: string; dispatch?: { source: string; revision: number } }; work_order: { wo_code: string; status: string } }
const mark = (id: number, wo: number, asm: number, mk: string, status = 'IN_PROGRESS', planned = '2', done: string | null = '1'): Mark => ({
  id, work_order_id: wo, bom_assembly_id: asm, qty_planned: planned, qty_done: done, bom_assembly: { assembly_mark: mk, status: 'INACTIVE', dispatch: { source: 'BOM_UPLOAD', revision: 0 } }, work_order: { wo_code: `WO-${wo}`, status },
})
const row = (id: number, mk: string, qty = 3) => ({ id, assembly_mark: mk, slot: null, dispatch_id: 30, source: 'BOM_UPLOAD' as const, qty })
const FIELDS = [{ field: 'L', from: '6000', to: '6100' }]

function make(marks: Mark[], history: { id?: number; from_status: string; to_status: string; reason: string; changed_by: string; changed_at: Date }[] = []) {
  const db = {
    work_order_mark: { findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(
      marks.filter(m => !where.work_order.status?.notIn || !where.work_order.status.notIn.includes(m.work_order.status)),
    )) },
    mo_status_history: { findMany: jest.fn().mockImplementation(({ where }: any) => Promise.resolve(
      history.filter(h => !where.changed_at || h.changed_at > where.changed_at.gt),
    )) },
  }
  const lineage = {
    successorOf: jest.fn().mockImplementation((_db: unknown, id: number) => Promise.resolve(
      id === 100 ? { kind: 'replaced', row: row(200, 'RF10', 4), renameIds: [] }
        : id === 101 ? { kind: 'gone' }
          : id === 102 ? { kind: 'replaced', row: row(202, 'RF12'), renameIds: [] } // identical data, new id
            : id === 103 ? { kind: 'mo_owned' }
              : { kind: 'current' },
    )),
    diffRows: jest.fn().mockImplementation((_db: unknown, _o: number, n: number) => Promise.resolve(
      n === 202 ? { identical: true, renamed: false, fields: [], parts: [] } : { identical: false, renamed: false, fields: FIELDS, parts: [{ action: 'remove', part_mark: 'p2', changes: [] }] },
    )),
  }
  return { db, lineage }
}

describe('bomUpdates', () => {
  it('changed mark on IN_PROGRESS WO → decision with target and fields', async () => {
    const { db, lineage } = make([mark(1, 10, 100, 'RF10'), mark(2, 10, 104, 'RF5')])
    const r = await bomUpdates(db as any, lineage as any, { id: 7, bom_ack_at: null })
    expect(r.decisions).toEqual([{
      work_order_id: 10, wo_code: 'WO-10', wo_status: 'IN_PROGRESS', work_order_mark_id: 1,
      bom_assembly_id: 100, target_assembly_id: 200, old_mark: 'RF10', new_mark: 'RF10',
      fields: FIELDS, parts: [{ action: 'remove', part_mark: 'p2', changes: [] }],
      qty_planned: 2, qty_done: 1, new_qty: 4, is_last_mark: false, op_total_planned: 2, on_target: [],
    }])
    expect(r.done_wo_info).toEqual([])
    expect(r.badge).toBe(1)
    // live marks of non-cancelled WOs of this MO only
    expect(db.work_order_mark.findMany.mock.calls[0][0].where).toEqual({ removed_at: null, work_order: { mo_id: 7, status: { not: 'CANCELLED' } } })
  })

  it('gone mark on DONE WO → done_wo_info only', async () => {
    const { db, lineage } = make([mark(1, 11, 101, 'RF7', 'DONE', '2', '2')])
    const r = await bomUpdates(db as any, lineage as any, { id: 7, bom_ack_at: null })
    expect(r.decisions).toEqual([])
    expect(r.done_wo_info).toEqual([expect.objectContaining({
      work_order_id: 11, wo_status: 'DONE', bom_assembly_id: 101, target_assembly_id: null, old_mark: 'RF7', new_mark: null,
      fields: [], parts: [], new_qty: null, qty_done: 2, is_last_mark: true,
    })])
    expect(r.badge).toBe(0) // DONE-WO items are information, never counted as open
  })

  it('identical successor, current row and MO-page pre-shop row are never decisions (ruling 3)', async () => {
    const { db, lineage } = make([mark(1, 10, 102, 'RF12'), mark(2, 10, 103, 'P1'), mark(3, 10, 104, 'RF5')])
    const r = await bomUpdates(db as any, lineage as any, { id: 7, bom_ack_at: null })
    expect(r.decisions).toEqual([])
    expect(lineage.diffRows).toHaveBeenCalledTimes(1) // only the replaced one is diffed
  })

  it('one row on several WOs is resolved once; the last live mark of a WO says so', async () => {
    const { db, lineage } = make([mark(1, 10, 100, 'RF10'), mark(2, 12, 100, 'RF10'), mark(3, 10, 104, 'RF5')])
    const r = await bomUpdates(db as any, lineage as any, { id: 7, bom_ack_at: null })
    expect(r.decisions.map(d => [d.work_order_id, d.is_last_mark])).toEqual([[10, false], [12, true]])
    expect(lineage.successorOf.mock.calls.filter(c => c[1] === 100)).toHaveLength(1)
  })

  it('info = BOM update rows after bom_ack_at', async () => {
    const t = (h: number) => new Date(Date.UTC(2026, 10, 26, h))
    const history = [
      { from_status: 'DRAFT', to_status: 'DRAFT', reason: 'สร้าง MO จาก BOM Pre-shop rev 1: เพิ่ม RF5 (ชุด 2)', changed_by: 'eng', changed_at: t(1) },
      { id: 42, from_status: 'IN_PROGRESS', to_status: 'IN_PROGRESS', reason: 'อัปเดตตาม BOM Full shop upload 2: ลบ RF7', changed_by: 'eng', changed_at: t(5) },
      { from_status: 'DONE', to_status: 'IN_PROGRESS', reason: 'อัปเดตตาม BOM แต่เป็น status row', changed_by: 'eng', changed_at: t(6) },
    ]
    const { db, lineage } = make([], history)
    const all = await bomUpdates(db as any, lineage as any, { id: 7, bom_ack_at: null })
    expect(all.info.map(i => i.text)).toEqual([history[0].reason, history[1].reason])
    // the row id goes along — the modal acks by id (ruling 19)
    expect(all.info[1]).toEqual({ id: 42, at: t(5).toISOString(), by: 'eng', text: history[1].reason })
    expect(all.badge).toBe(2)
    const where = db.mo_status_history.findMany.mock.calls[0][0].where
    expect(where).toEqual({ mo_id: 7, OR: [{ reason: { startsWith: 'อัปเดตตาม BOM ' } }, { reason: { startsWith: 'สร้าง MO จาก BOM' } }] })

    const after = await bomUpdates(db as any, lineage as any, { id: 7, bom_ack_at: t(3) })
    expect(after.info.map(i => i.text)).toEqual([history[1].reason])
    expect(db.mo_status_history.findMany.mock.calls[1][0].where.changed_at).toEqual({ gt: t(3) })
    expect(BOM_ACK_REASON).toBe('รับทราบ BOM update')
  })

  // Final re-review D: once a row id is acked, info is "id > it" — no
  // timestamp round trip through a JS Date
  it('info = rows with id above bom_ack_history_id when set', async () => {
    const { db, lineage } = make([], [])
    await bomUpdates(db as any, lineage as any, { id: 7, bom_ack_at: new Date('2026-11-26T03:00:00Z'), bom_ack_history_id: 42 })
    const where = db.mo_status_history.findMany.mock.calls[0][0].where
    expect(where.id).toEqual({ gt: 42 })
    expect(where.changed_at).toBeUndefined()
  })
})

describe('openDecisionCount', () => {
  it('counts decisions on open WOs only — DONE WOs never block Complete (decision 15)', async () => {
    const { db, lineage } = make([mark(1, 10, 100, 'RF10'), mark(2, 11, 101, 'RF7', 'DONE'), mark(3, 12, 101, 'RF7', 'PAUSED')])
    await expect(openDecisionCount(db as any, lineage as any, 7)).resolves.toBe(2)
    expect(db.work_order_mark.findMany.mock.calls[0][0].where.work_order.status).toEqual({ notIn: ['CANCELLED', 'DONE'] })
  })
})

describe('bomUpdates — cheap', () => {
  it('an ACTIVE row or an MO-page pre-shop row (rev 0) is never looked up', async () => {
    const live = { ...mark(1, 10, 104, 'RF5'), bom_assembly: { assembly_mark: 'RF5', status: 'ACTIVE', dispatch: { source: 'BOM_UPLOAD', revision: 0 } } }
    const rev0 = { ...mark(2, 10, 105, 'P1'), bom_assembly: { assembly_mark: 'P1', status: 'INACTIVE', dispatch: { source: 'PRE_SHOP', revision: 0 } } }
    const old = { ...mark(3, 10, 100, 'RF10'), bom_assembly: { assembly_mark: 'RF10', status: 'INACTIVE', dispatch: { source: 'PRE_SHOP', revision: 1 } } }
    const { db, lineage } = make([live, rev0, old] as any)
    const r = await bomUpdates(db as any, lineage as any, { id: 7, bom_ack_at: null })
    expect(lineage.successorOf.mock.calls.map(c => c[1])).toEqual([100])
    expect(r.decisions.map(d => d.bom_assembly_id)).toEqual([100])
    expect(db.work_order_mark.findMany.mock.calls[0][0].select.bom_assembly).toEqual({ select: { assembly_mark: true, status: true, dispatch: { select: { source: true, revision: true } } } })
  })
})

// Rulings 16 + 24: legacy MOs only count a row whose OWN first supersession
// came after the cutoff; an MO created from the BOM has no cutoff
describe('bomUpdates — cutoff', () => {
  const CUT = new Date('2026-11-27T00:00:00Z')
  function withTime(at: Date | null) {
    const m = make([mark(1, 10, 100, 'RF10'), mark(2, 10, 101, 'RF7')])
    m.lineage.successorOf.mockImplementation((_db: unknown, id: number) => Promise.resolve(
      id === 100 ? { kind: 'replaced', row: row(200, 'RF10', 4), renameIds: [] } : { kind: 'gone' },
    ))
    ;(m.lineage as any).supersededAt = jest.fn().mockResolvedValue(at)
    return m
  }

  it('legacy MO: row first superseded before the cutoff (even if the successor came later) → no decision', async () => {
    const { db, lineage } = withTime(new Date('2026-11-20T00:00:00Z'))
    const r = await bomUpdates(db as any, lineage as any, { id: 7, bom_ack_at: null, follows_bom: false, bom_cutoff_at: CUT })
    expect(r.decisions).toEqual([])
    await expect(openDecisionCount(db as any, lineage as any, 7, CUT)).resolves.toBe(0)
    expect((lineage as any).supersededAt).toHaveBeenCalledWith(db, 100) // the replaced row's own supersession
  })

  it('legacy MO: first superseded after the cutoff → decision', async () => {
    const { db, lineage } = withTime(new Date('2026-11-28T00:00:00Z'))
    const r = await bomUpdates(db as any, lineage as any, { id: 7, bom_ack_at: null, follows_bom: false, bom_cutoff_at: CUT })
    expect(r.decisions.map(d => d.bom_assembly_id)).toEqual([100, 101])
    await expect(openDecisionCount(db as any, lineage as any, 7, CUT)).resolves.toBe(2)
  })

  it('follows_bom MO: the cutoff never applies → decisions although superseded before it', async () => {
    const { db, lineage } = withTime(new Date('2026-11-20T00:00:00Z'))
    const r = await bomUpdates(db as any, lineage as any, { id: 7, bom_ack_at: null, follows_bom: true, bom_cutoff_at: CUT })
    expect(r.decisions.map(d => d.bom_assembly_id)).toEqual([100, 101])
    expect((lineage as any).supersededAt).not.toHaveBeenCalled()
  })
})

describe('bomBadge (ruling 22)', () => {
  it('open decisions + info; a DONE WO is never resolved; the cache goes to every lookup', async () => {
    const history = [{ from_status: 'IN_PROGRESS', to_status: 'IN_PROGRESS', reason: 'อัปเดตตาม BOM Full shop upload 2: ลบ RF7', changed_by: 'eng', changed_at: new Date() }]
    const { db, lineage } = make([mark(1, 10, 100, 'RF10'), mark(2, 11, 101, 'RF7', 'DONE')], history)
    const cache = { bom: new Map(), renames: new Map() }
    await expect(bomBadge(db as any, lineage as any, { id: 7, bom_ack_at: null }, cache)).resolves.toBe(2)
    expect(lineage.successorOf.mock.calls.map(c => [c[1], c[2]])).toEqual([[100, cache]])
    expect(lineage.diffRows.mock.calls[0][3]).toBe(cache)
  })
})

// Ruling 21 (I5): the pool the accept splits — old + target row, same operation
describe('bomUpdates — op pool', () => {
  it('op_total_planned sums open WOs of the same op on the old or target row; on_target lists the target-row WOs', async () => {
    const withOp = (m: Mark, op: number) => ({ ...m, work_order: { ...m.work_order, source_routing_op_id: op } })
    const target = { ...mark(4, 13, 200, 'RF10', 'NOT_STARTED', '3', null), bom_assembly: { assembly_mark: 'RF10', status: 'ACTIVE', dispatch: { source: 'BOM_UPLOAD', revision: 0 } } }
    const { db, lineage } = make([
      withOp(mark(1, 10, 100, 'RF10', 'IN_PROGRESS', '4', '1'), 7),
      withOp(mark(2, 12, 100, 'RF10', 'PAUSED', '2', null), 7),
      withOp(mark(3, 14, 100, 'RF10', 'IN_PROGRESS', '9', null), 8), // other operation
      withOp(target as Mark, 7),
      withOp(mark(5, 15, 200, 'RF10', 'DONE', '5', '5'), 7), // DONE: not in the pool
    ] as any)
    const r = await bomUpdates(db as any, lineage as any, { id: 7, bom_ack_at: null })
    const byWo = new Map(r.decisions.map(d => [d.work_order_id, d]))
    expect(byWo.get(10)!.op_total_planned).toBe(9) // 4 + 2 + 3
    expect(byWo.get(10)!.on_target).toEqual([{ work_order_id: 13, wo_code: 'WO-13', qty_planned: 3, qty_done: 0 }])
    expect(byWo.get(14)!.op_total_planned).toBe(9)
    expect(byWo.get(14)!.on_target).toEqual([])
    expect(db.work_order_mark.findMany.mock.calls[0][0].select.work_order).toEqual({ select: { wo_code: true, status: true, source_routing_op_id: true } })
  })
})
