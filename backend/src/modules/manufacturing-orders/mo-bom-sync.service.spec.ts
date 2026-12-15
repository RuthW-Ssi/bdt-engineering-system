import { MoBomSyncService } from './mo-bom-sync.service'
import type { CurrentRow, Successor } from '../mark-rename/bom-lineage.service'
import type { AssemblyDiff } from '../mark-rename/assembly-diff'

// MO follows the BOM (wiki features/mo-bom-sync-plan.md). Prisma + lineage are
// mocked; the MO helpers (switchToBomVersion / bumpRevision / syncWos) are
// spies — their own behaviour is covered by manufacturing-orders.service.spec.

const SCOPE = { projectId: 1, zoneId: 2, subZoneId: null }

type Line = { id: number; bom_assembly_id: number; qty: number; line_seq: number; removed_at: Date | null; mark: string; rowQty: number; slot?: CurrentRow['slot'] }
type Asm = { id: number; mark: string; qty: number; dispatch_id: number; length_mm?: number; parts?: { part_mark: string; profile: string; grade: string; length_mm: number; qty: number; weight_kg: number }[] }
type Dispatch = { id: number; source: 'PRE_SHOP' | 'BOM_UPLOAD'; revision: number }

const row = (id: number, mark: string, dispatch_id: number, qty = 2, source: CurrentRow['source'] = 'PRE_SHOP', slot: CurrentRow['slot'] = null): CurrentRow =>
  ({ id, assembly_mark: mark, slot, dispatch_id, source, qty })
const identical: AssemblyDiff = { identical: true, renamed: false, fields: [], parts: [] }

function setup(opts: {
  mo?: { id: number; status: string; shop_type: string; has_preshop_op: boolean; revision: number; follows_bom?: boolean; bom_cutoff_at?: Date | null } | null
  lines?: Line[]
  current?: CurrentRow[]
  allFullShop?: boolean
  successors?: Record<number, Successor>
  diffs?: Record<string, AssemblyDiff>
  newInVersion?: Record<number, boolean | null>
  asms?: Asm[]
  dispatches?: Dispatch[]
  woUse?: Record<number, number>
  supersededAt?: Record<number, Date | null>
  woMarks?: { bom_assembly_id: number }[] // live marks on non-CANCELLED WOs (ruling 25)
  lastReopen?: { id: number; from_status: string; to_status: string; reason: string; changed_at: Date } | null
  historyAfter?: { from_status: string; to_status: string }[]
  wosAfter?: number
}) {
  const mo = opts.mo === undefined ? { id: 7, status: 'IN_PROGRESS', shop_type: 'PRE_SHOP', has_preshop_op: true, revision: 1 } : opts.mo
  const lines = opts.lines ?? []
  const asms = new Map((opts.asms ?? []).map(a => [a.id, a]))
  const dispatches = opts.dispatches ?? [{ id: 20, source: 'PRE_SHOP', revision: 2 }]
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    manufacturing_order: {
      findFirst: jest.fn().mockResolvedValue(mo ? { id: mo.id } : null),
      findUnique: jest.fn().mockResolvedValue(mo),
      update: jest.fn().mockResolvedValue({}),
    },
    mo_assembly_line: {
      findMany: jest.fn().mockResolvedValue(lines.map(l => ({
        id: l.id, bom_assembly_id: l.bom_assembly_id, qty: l.qty, line_seq: l.line_seq, removed_at: l.removed_at,
        bom_assembly: { assembly_mark: l.mark, qty: l.rowQty, slot: l.slot ?? null },
      }))),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
    },
    mo_status_history: {
      create: jest.fn().mockResolvedValue({}),
      findFirst: jest.fn().mockResolvedValue(opts.lastReopen ?? null),
      findMany: jest.fn().mockResolvedValue(opts.historyAfter ?? []),
    },
    work_order_mark: {
      count: jest.fn(async ({ where }: { where: { bom_assembly_id: number } }) => opts.woUse?.[where.bom_assembly_id] ?? 0),
      findMany: jest.fn().mockResolvedValue(opts.woMarks ?? []),
    },
    work_order: { count: jest.fn().mockResolvedValue(opts.wosAfter ?? 0) },
    bom_mark_rename: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    bom_dispatch: {
      findMany: jest.fn(async ({ where }: { where: { source?: string; id?: { in: number[] } } }) => {
        const full = dispatches.map(d => ({ ...d, project_id: 1, zone_id: 2, sub_zone_id: null }))
        if (where.source === 'BOM_UPLOAD') return full.filter(d => d.source === 'BOM_UPLOAD').sort((a, b) => a.id - b.id)
        if (where.id?.in) return full.filter(d => where.id!.in.includes(d.id))
        return [...full].sort((a, b) => b.id - a.id)
      }),
    },
    bom_assembly: {
      findUniqueOrThrow: jest.fn(async ({ where }: { where: { id: number } }) => {
        const a = asms.get(where.id)!
        return {
          id: a.id, dispatch_id: a.dispatch_id, assembly_mark: a.mark, qty: a.qty, rev: 0,
          name: null, length_mm: a.length_mm ?? null, width_mm: null, height_mm: null, weight_kg: null, surface_area_m2: null,
          assembly_parts: (a.parts ?? []).map(p => ({ qty: p.qty, part: { part_mark: p.part_mark, profile: p.profile, grade: p.grade, length_mm: p.length_mm, weight_kg: p.weight_kg } })),
        }
      }),
    },
  }
  const prisma = { ...tx, $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) }
  const lineage = {
    currentZoneBom: jest.fn().mockResolvedValue({ rows: opts.current ?? [], allFullShop: opts.allFullShop ?? false, empty: !(opts.current ?? []).length }),
    successorOf: jest.fn(async (_db: unknown, id: number) => opts.successors?.[id] ?? { kind: 'current' }),
    isNewInVersion: jest.fn(async (_db: unknown, r: CurrentRow) => opts.newInVersion?.[r.id] ?? false),
    diffRows: jest.fn(async (_db: unknown, a: number, b: number) => opts.diffs?.[`${a}>${b}`] ?? identical),
    supersededAt: jest.fn(async (_db: unknown, id: number) => opts.supersededAt?.[id] ?? null),
  }
  const moService = {
    switchToBomVersion: jest.fn().mockResolvedValue(['ignored']),
    bumpRevision: jest.fn(async (_tx: unknown, m: { status: string; revision?: number }, log: string[]) => {
      if (m.status !== 'DRAFT') log.push(`Rev.${m.revision ?? 0} → Rev.${(m.revision ?? 0) + 1}`)
    }),
    syncWos: jest.fn().mockResolvedValue(undefined),
  }
  const svc = new MoBomSyncService(prisma as never, lineage as never, moService as never)
  const writes = () => [
    ...tx.manufacturing_order.update.mock.calls, ...tx.mo_assembly_line.update.mock.calls, ...tx.mo_assembly_line.delete.mock.calls,
    ...tx.mo_assembly_line.create.mock.calls, ...tx.mo_status_history.create.mock.calls, ...tx.bom_mark_rename.updateMany.mock.calls,
    ...moService.switchToBomVersion.mock.calls, ...moService.bumpRevision.mock.calls, ...moService.syncWos.mock.calls,
  ]
  const reasons = () => tx.mo_status_history.create.mock.calls.map(c => c[0].data.reason as string)
  return { svc, tx, lineage, moService, writes, reasons }
}

describe('MoBomSyncService.syncZone', () => {
  it('pre-shop rev2 identical mark on a WO → switchToBomVersion, no history row', async () => {
    const { svc, tx, moService } = setup({
      lines: [{ id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 }],
      current: [row(11, 'RF10', 20)],
      successors: { 10: { kind: 'replaced', row: row(11, 'RF10', 20), renameIds: [] } },
    })
    const res = await svc.syncZone(SCOPE, 'eng1')
    expect(moService.switchToBomVersion).toHaveBeenCalledTimes(1)
    const [, moId, line, , now, qty, dispatchId, actor] = moService.switchToBomVersion.mock.calls[0]
    expect(moId).toBe(7)
    expect(line).toMatchObject({ id: 1, bom_assembly_id: 10, bom_assembly: { assembly_mark: 'RF10' } })
    expect(now).toMatchObject({ assembly_id: 11 })
    expect([qty, dispatchId, actor]).toEqual([2, 20, 'eng1'])
    expect(moService.switchToBomVersion.mock.calls[0][12]).toEqual({ bomSync: true }) // DONE WOs repoint silently, CANCELLED stay put (live test bug 1)
    expect(tx.mo_status_history.create).not.toHaveBeenCalled()
    expect(moService.bumpRevision).not.toHaveBeenCalled()
    expect(tx.$queryRaw).toHaveBeenCalled() // MO row locked
    expect(res).toEqual({ moId: 7, changed: true })
  })

  // Keep (2026-12-10, rule 3): a pre-shop row kept on the first Full shop is copied into the Full shop version unchanged
  it('a kept pre-shop row copied into the Full shop version is an identical row: moves silently, no mark item in History, only the type flip', async () => {
    const full: CurrentRow = row(31, 'RF1', 30, 2, 'BOM_UPLOAD')
    const { svc, moService, tx, reasons } = setup({
      lines: [{ id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF1', rowQty: 2 }],
      current: [full],
      allFullShop: true,
      dispatches: [{ id: 20, source: 'PRE_SHOP', revision: 2 }, { id: 30, source: 'BOM_UPLOAD', revision: 3 }],
      successors: { 10: { kind: 'replaced', row: full, renameIds: [] } },
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(moService.switchToBomVersion).toHaveBeenCalledTimes(1) // line + WO marks follow the copy
    expect(moService.switchToBomVersion.mock.calls[0][5]).toBe(2)
    expect(reasons()).toHaveLength(1) // only the type flip is written; RF1 is not mentioned
    expect(reasons()[0]).not.toContain('RF1')
    expect(tx.mo_assembly_line.create).not.toHaveBeenCalled() // nothing added, nothing removed
    expect(moService.bumpRevision.mock.calls[0][2][0]).toBe('ประเภท MO: Full shop (เดิม Pre-shop)') // no line text for RF1
    expect(moService.syncWos).not.toHaveBeenCalled() // no WO decision
  })

  it('changed mark → line repointed, qty = new qty, WO mark untouched, history has "L 6000 → 6100"', async () => {
    const { svc, tx, moService, reasons } = setup({
      lines: [{ id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 }],
      current: [row(11, 'RF10', 20, 3)],
      successors: { 10: { kind: 'replaced', row: row(11, 'RF10', 20, 3), renameIds: [] } },
      diffs: { '10>11': { identical: false, renamed: false, fields: [{ field: 'ชุด', from: '2', to: '3' }, { field: 'L', from: '6000', to: '6100' }],
        parts: [{ action: 'change', part_mark: 'p1', changes: [{ field: 'L', from: '6000', to: '6100' }] }] } },
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(moService.switchToBomVersion).not.toHaveBeenCalled()
    expect(tx.mo_assembly_line.update).toHaveBeenCalledWith({ where: { id: 1 }, data: expect.objectContaining({ bom_assembly_id: 11 }) })
    expect(Number(tx.mo_assembly_line.update.mock.calls[0][0].data.qty)).toBe(3)
    expect(moService.bumpRevision).toHaveBeenCalledTimes(1)
    const [r] = reasons()
    expect(r.startsWith('อัปเดตตาม BOM Pre-shop rev 2: ')).toBe(true)
    expect(r).toContain('RF10 L 6000 → 6100')
    expect(r).toContain('RF10 ชุด 2 → 3')
    expect(r).toContain('RF10 p1 L 6000 → 6100')
    expect(r).toContain('Rev.1 → Rev.2')
    expect(tx.mo_status_history.create.mock.calls[0][0].data).toMatchObject({ mo_id: 7, from_status: 'IN_PROGRESS', to_status: 'IN_PROGRESS', changed_by: 'eng1' })
  })

  it('repoint keeps a partial line qty, capped at the new BOM qty (ruling 2)', async () => {
    const { svc, tx } = setup({
      lines: [{ id: 1, bom_assembly_id: 10, qty: 3, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 5 }],
      current: [row(11, 'RF10', 20, 2)],
      successors: { 10: { kind: 'replaced', row: row(11, 'RF10', 20, 2), renameIds: [] } },
      diffs: { '10>11': { identical: false, renamed: false, fields: [{ field: 'ชุด', from: '5', to: '2' }], parts: [] } },
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(Number(tx.mo_assembly_line.update.mock.calls[0][0].data.qty)).toBe(2)
  })

  it('gone mark → removed_at set, history "ลบ RF10"', async () => {
    const { svc, tx, reasons } = setup({
      lines: [{ id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 }],
      successors: { 10: { kind: 'gone' } },
    })
    await svc.syncZone(SCOPE, 'eng1')
    const data = tx.mo_assembly_line.update.mock.calls[0][0].data
    expect(data.removed_at).toBeInstanceOf(Date)
    expect(data.removed_reason).toBe('ลบใน BOM rev 2')
    expect(reasons()[0]).toContain('ลบ RF10')
  })

  it('rename synced after upload: removed RF10 + added RF18 → one line RF18 un-removed, stray line deleted, history "ชื่อ mark RF10 → RF18"', async () => {
    const { svc, tx, reasons } = setup({
      lines: [
        { id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: new Date('2026-11-26'), mark: 'RF10', rowQty: 2 },
        { id: 2, bom_assembly_id: 18, qty: 2, line_seq: 1, removed_at: null, mark: 'RF18', rowQty: 2 },
      ],
      current: [row(18, 'RF18', 20)],
      successors: { 10: { kind: 'replaced', row: row(18, 'RF18', 20), renamedFrom: 'RF10', renameIds: [55] }, 18: { kind: 'current' } },
      diffs: { '10>18': { identical: false, renamed: true, fields: [{ field: 'ชื่อ mark', from: 'RF10', to: 'RF18' }], parts: [] } },
      newInVersion: { 18: true },
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.mo_assembly_line.delete).toHaveBeenCalledWith({ where: { id: 2 } })
    expect(tx.mo_assembly_line.update).toHaveBeenCalledWith({ where: { id: 1 }, data: expect.objectContaining({ bom_assembly_id: 18, removed_at: null, removed_reason: null }) })
    expect(tx.mo_assembly_line.delete.mock.invocationCallOrder[0]).toBeLessThan(tx.mo_assembly_line.update.mock.invocationCallOrder[0])
    expect(tx.mo_assembly_line.create).not.toHaveBeenCalled()
    expect(reasons()[0]).toContain('RF18 ชื่อ mark RF10 → RF18')
    expect(tx.bom_mark_rename.updateMany).not.toHaveBeenCalled() // ruling 8: the sync never stamps used_at
  })

  it('stray line already on a WO is kept; the removed line stays removed', async () => {
    const { svc, tx } = setup({
      lines: [
        { id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: new Date('2026-11-26'), mark: 'RF10', rowQty: 2 },
        { id: 2, bom_assembly_id: 18, qty: 2, line_seq: 1, removed_at: null, mark: 'RF18', rowQty: 2 },
      ],
      current: [row(18, 'RF18', 20)],
      successors: { 10: { kind: 'replaced', row: row(18, 'RF18', 20), renamedFrom: 'RF10', renameIds: [55] } },
      woUse: { 18: 1 },
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.mo_assembly_line.delete).not.toHaveBeenCalled()
    expect(tx.mo_assembly_line.update).not.toHaveBeenCalled()
  })

  it('old unpicked mark (dispatch ≤ previous max) not added; mark new in this version added', async () => {
    const { svc, tx, lineage, reasons } = setup({
      lines: [{ id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 }],
      current: [row(10, 'RF10', 15), row(12, 'RF12', 15), row(30, 'RF30', 20, 4)],
      newInVersion: { 12: false, 30: true },
      asms: [{ id: 30, mark: 'RF30', qty: 4, dispatch_id: 20, length_mm: 6000, parts: [{ part_mark: 'p1', profile: 'H300x300', grade: 'SS400', length_mm: 6000, qty: 1, weight_kg: 564 }] }],
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(lineage.isNewInVersion).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: 10 }))
    expect(tx.mo_assembly_line.create).toHaveBeenCalledTimes(1)
    expect(tx.mo_assembly_line.create.mock.calls[0][0].data).toMatchObject({ mo_id: 7, bom_assembly_id: 30, line_seq: 1 })
    expect(Number(tx.mo_assembly_line.create.mock.calls[0][0].data.qty)).toBe(4)
    expect(reasons()[0]).toContain('เพิ่ม RF30 (ชุด 4, L 6000)')
    expect(reasons()[0]).toContain('RF30 part p1 H300x300 SS400 L6000 ×1/ชุด 564 kg/ชิ้น')
  })

  it('no previous BOM version (isNewInVersion null) → nothing added', async () => {
    const { svc, tx } = setup({ current: [row(30, 'RF30', 20)], newInVersion: { 30: null } })
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.mo_assembly_line.create).not.toHaveBeenCalled()
  })

  it('line on rev-0 row untouched', async () => {
    const { svc, writes } = setup({
      lines: [{ id: 1, bom_assembly_id: 5, qty: 2, line_seq: 0, removed_at: null, mark: 'X1', rowQty: 2 }],
      successors: { 5: { kind: 'mo_owned' } },
    })
    const res = await svc.syncZone(SCOPE, 'eng1')
    expect(writes()).toEqual([])
    expect(res).toEqual({ moId: 7, changed: false })
  })

  it('Separate: MAIN Full shop only → shop_type stays PRE_SHOP; ACC Full shop → FULL_SHOP, history row, has_preshop_op stays true', async () => {
    const main = row(40, 'M1', 30, 1, 'BOM_UPLOAD', 'MAIN')
    const acc = row(41, 'A1', 20, 1, 'PRE_SHOP', 'ACC')
    const dispatches: Dispatch[] = [{ id: 20, source: 'PRE_SHOP', revision: 1 }, { id: 30, source: 'BOM_UPLOAD', revision: 0 }]
    const first = setup({ current: [main, acc], allFullShop: false, dispatches })
    await first.svc.syncZone(SCOPE, 'eng1')
    expect(first.tx.manufacturing_order.update).not.toHaveBeenCalled()

    const accFull = row(42, 'A1', 31, 1, 'BOM_UPLOAD', 'ACC')
    const second = setup({ current: [main, accFull], allFullShop: true, dispatches: [...dispatches, { id: 31, source: 'BOM_UPLOAD', revision: 0 }] })
    await second.svc.syncZone(SCOPE, 'eng1')
    const data = second.tx.manufacturing_order.update.mock.calls[0][0].data
    expect(data).toEqual({ shop_type: 'FULL_SHOP' })
    expect(data).not.toHaveProperty('has_preshop_op')
    const [r] = second.reasons()
    expect(r.startsWith('อัปเดตตาม BOM Full shop upload 2: ')).toBe(true)
    expect(r).toContain('ประเภท MO: Full shop (เดิม Pre-shop)')
    expect(r).not.toContain('MO type')
    // ruling 9: the type is printed → a flip alone bumps Rev
    expect(second.moService.bumpRevision).toHaveBeenCalledTimes(1)
    expect(r).toContain('Rev.1 → Rev.2')
  })

  it('FULL_SHOP MO with allFullShop false → shop_type untouched', async () => {
    const { svc, tx, writes } = setup({
      mo: { id: 7, status: 'IN_PROGRESS', shop_type: 'FULL_SHOP', has_preshop_op: false, revision: 1 },
      current: [row(40, 'M1', 30, 1, 'BOM_UPLOAD', 'MAIN')],
      allFullShop: false,
    })
    const res = await svc.syncZone(SCOPE, 'eng1')
    expect(tx.manufacturing_order.update).not.toHaveBeenCalled()
    expect(writes()).toEqual([])
    expect(res).toEqual({ moId: 7, changed: false })
  })

  it('DONE MO + added mark → status IN_PROGRESS with status row by actor', async () => {
    const { svc, tx } = setup({
      mo: { id: 7, status: 'DONE', shop_type: 'FULL_SHOP', has_preshop_op: false, revision: 3 },
      current: [row(30, 'RF30', 31, 1, 'BOM_UPLOAD')],
      allFullShop: true,
      newInVersion: { 30: true },
      asms: [{ id: 30, mark: 'RF30', qty: 1, dispatch_id: 31 }],
      dispatches: [{ id: 30, source: 'BOM_UPLOAD', revision: 0 }, { id: 31, source: 'BOM_UPLOAD', revision: 0 }],
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.manufacturing_order.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { status: 'IN_PROGRESS' } })
    const rows = tx.mo_status_history.create.mock.calls.map(c => c[0].data)
    expect(rows[0]).toMatchObject({ mo_id: 7, from_status: 'DONE', to_status: 'IN_PROGRESS', changed_by: 'eng1', reason: 'BOM upload 2 เพิ่ม mark: RF30' })
    expect(rows[1]).toMatchObject({ from_status: 'IN_PROGRESS', to_status: 'IN_PROGRESS', changed_by: 'eng1' })
    expect(rows[1].reason).toContain('เพิ่ม RF30 (ชุด 1)')
  })

  it('second call with nothing new → no writes', async () => {
    const { svc, writes } = setup({
      lines: [
        { id: 1, bom_assembly_id: 11, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 },
        { id: 2, bom_assembly_id: 9, qty: 1, line_seq: 1, removed_at: new Date('2026-11-26'), mark: 'RF9', rowQty: 1 },
      ],
      current: [row(11, 'RF10', 20), row(12, 'RF12', 15)],
      successors: { 11: { kind: 'current' }, 9: { kind: 'gone' } },
      newInVersion: { 12: false },
    })
    const res = await svc.syncZone(SCOPE, 'eng1')
    expect(writes()).toEqual([])
    expect(res).toEqual({ moId: 7, changed: false })
  })

  it('no MO for scope → { moId: null }', async () => {
    const { svc, tx, lineage } = setup({ mo: null })
    expect(await svc.syncZone(SCOPE, 'eng1')).toEqual({ moId: null, changed: false })
    expect(tx.manufacturing_order.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { kind: 'ASSEMBLY', status: { not: 'CANCELLED' }, project_id: 1, zone_id: 2, sub_zone_id: null },
      orderBy: { id: 'desc' },
    }))
    expect(lineage.currentZoneBom).not.toHaveBeenCalled()
  })

  // ── final-review fix wave (rulings 16-18) ──────────────────────────────────
  const FOLLOWS = { id: 7, status: 'IN_PROGRESS', shop_type: 'PRE_SHOP', has_preshop_op: true, revision: 1, follows_bom: true, bom_cutoff_at: new Date('2026-11-27T00:00:00Z') }

  it('takes the per-zone MO lock (same key as create) before the MO row lock (ruling 18)', async () => {
    const { svc, tx } = setup({ mo: FOLLOWS })
    await svc.syncZone(SCOPE, 'eng1')
    const calls = tx.$queryRaw.mock.calls
    expect(calls[0][0].join('?')).toContain('pg_advisory_xact_lock')
    expect(calls[0].slice(1)).toEqual([4201, 2])
    expect(calls[1][0].join('?')).toContain('FOR UPDATE')
  })

  it('follows_bom: Separate MAIN-only pre-shop MO → ACC saved → ACC marks added (C1)', async () => {
    const { svc, tx } = setup({
      mo: FOLLOWS,
      lines: [{ id: 1, bom_assembly_id: 40, qty: 1, line_seq: 0, removed_at: null, mark: 'M1', rowQty: 1 }],
      current: [row(40, 'M1', 20, 1, 'PRE_SHOP', 'MAIN'), row(41, 'A1', 21, 3, 'PRE_SHOP', 'ACC')],
      newInVersion: { 41: null }, // first ACC version: no earlier version of the slot
      asms: [{ id: 41, mark: 'A1', qty: 3, dispatch_id: 21 }],
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.mo_assembly_line.create).toHaveBeenCalledTimes(1)
    expect(tx.mo_assembly_line.create.mock.calls[0][0].data).toMatchObject({ mo_id: 7, bom_assembly_id: 41, line_seq: 1 })
  })

  it('follows_bom: a missed sync self-heals — the next save adds the previously-new mark (I6)', async () => {
    const { svc, tx } = setup({
      mo: FOLLOWS,
      lines: [{ id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 }],
      current: [row(10, 'RF10', 20), row(30, 'RF30', 20)],
      newInVersion: { 30: false }, // no longer new in the latest version
      asms: [{ id: 30, mark: 'RF30', qty: 2, dispatch_id: 20 }],
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.mo_assembly_line.create.mock.calls.map(c => c[0].data.bom_assembly_id)).toEqual([30])
  })

  it('follows_bom: a row covered as the successor of a line row is not added again', async () => {
    const { svc, tx } = setup({
      mo: FOLLOWS,
      lines: [{ id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 }],
      current: [row(11, 'RF10', 20)],
      successors: { 10: { kind: 'replaced', row: row(11, 'RF10', 20), renameIds: [] } },
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.mo_assembly_line.create).not.toHaveBeenCalled()
  })

  it('legacy MO (follows_bom false): a not-new unlined row is still not added', async () => {
    const { svc, tx } = setup({
      lines: [{ id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 }],
      current: [row(10, 'RF10', 20), row(30, 'RF30', 20)],
      newInVersion: { 30: false },
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.mo_assembly_line.create).not.toHaveBeenCalled()
  })

  // ── ruling 16 (I3): only BOM changes after the MO's cutoff ─────────────────
  const LEGACY = { id: 7, status: 'IN_PROGRESS', shop_type: 'PRE_SHOP', has_preshop_op: true, revision: 1, follows_bom: false, bom_cutoff_at: new Date('2026-11-27T00:00:00Z') }
  const BEFORE = new Date('2026-11-20T00:00:00Z')
  const AFTER = new Date('2026-11-28T00:00:00Z')

  // ruling 24: the time the line's OWN row was first superseded, not the current successor's upload
  it('legacy MO: R superseded by R2 before the cutoff, R3 uploaded after → no repoint, sync is a no-op', async () => {
    const { svc, writes, lineage } = setup({
      mo: LEGACY,
      lines: [{ id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 }],
      current: [row(30, 'RF10', 22)], // R3
      successors: { 10: { kind: 'replaced', row: row(30, 'RF10', 22), renameIds: [] } },
      supersededAt: { 10: BEFORE }, // R2's upload
      diffs: { '10>30': { identical: false, renamed: false, fields: [{ field: 'L', from: '6000', to: '6100' }], parts: [] } },
    })
    expect(await svc.syncZone(SCOPE, 'eng1')).toEqual({ moId: 7, changed: false })
    expect(writes()).toEqual([])
    expect(lineage.supersededAt).toHaveBeenCalledWith(expect.anything(), 10)
  })

  it('legacy MO: R superseded for the first time after the cutoff → repointed', async () => {
    const { svc, tx } = setup({
      mo: LEGACY,
      lines: [{ id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 }],
      current: [row(11, 'RF10', 20)],
      successors: { 10: { kind: 'replaced', row: row(11, 'RF10', 20), renameIds: [] } },
      supersededAt: { 10: AFTER },
      diffs: { '10>11': { identical: false, renamed: false, fields: [{ field: 'L', from: '6000', to: '6100' }], parts: [] } },
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.mo_assembly_line.update).toHaveBeenCalledWith({ where: { id: 1 }, data: expect.objectContaining({ bom_assembly_id: 11 }) })
  })

  it('follows_bom MO: no cutoff at all — superseded "before" its cutoff (upload tx open at create) → still repointed', async () => {
    const { svc, tx, lineage } = setup({
      mo: FOLLOWS,
      lines: [{ id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 }],
      current: [row(11, 'RF10', 20)],
      successors: { 10: { kind: 'replaced', row: row(11, 'RF10', 20), renameIds: [] } },
      supersededAt: { 10: BEFORE },
      diffs: { '10>11': { identical: false, renamed: false, fields: [{ field: 'L', from: '6000', to: '6100' }], parts: [] } },
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.mo_assembly_line.update).toHaveBeenCalledWith({ where: { id: 1 }, data: expect.objectContaining({ bom_assembly_id: 11 }) })
    expect(lineage.supersededAt).not.toHaveBeenCalled()
  })

  it('legacy MO: a row dropped before the cutoff stays on its line; dropped after → removed', async () => {
    const line = { id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 }
    const old = setup({ mo: LEGACY, lines: [line], successors: { 10: { kind: 'gone' } }, supersededAt: { 10: BEFORE } })
    await old.svc.syncZone(SCOPE, 'eng1')
    expect(old.writes()).toEqual([])
    const fresh = setup({ mo: LEGACY, lines: [line], successors: { 10: { kind: 'gone' } }, supersededAt: { 10: AFTER } })
    await fresh.svc.syncZone(SCOPE, 'eng1')
    expect(fresh.tx.mo_assembly_line.update.mock.calls[0][0].data.removed_at).toBeInstanceOf(Date)
  })

  // ── ruling 25 (replaces 20): a DONE MO reopens whenever a line has no work ──
  const FULL2 = [{ id: 30, source: 'BOM_UPLOAD' as const, revision: 0 }, { id: 31, source: 'BOM_UPLOAD' as const, revision: 0 }]
  const DONE_MO = { id: 7, status: 'DONE', shop_type: 'FULL_SHOP', has_preshop_op: false, revision: 3 }
  const REOPEN = { id: 50, from_status: 'DONE', to_status: 'IN_PROGRESS', reason: 'BOM upload 2 เพิ่ม mark: RF18', changed_at: new Date('2026-11-27T03:00:00Z') }
  const goneAndAdded = () => setup({
    mo: DONE_MO,
    lines: [{ id: 1, bom_assembly_id: 10, qty: 1, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 1 }],
    current: [row(18, 'RF18', 31, 1, 'BOM_UPLOAD')],
    allFullShop: true,
    successors: { 10: { kind: 'gone' } },
    newInVersion: { 18: true },
    asms: [{ id: 18, mark: 'RF18', qty: 1, dispatch_id: 31 }],
    dispatches: FULL2,
    woMarks: [{ bom_assembly_id: 10 }], // the DONE WO that made RF10
  })
  // the pairing sync right after: RF10 → RF18 confirmed; the RF18 line (no work) is dropped, RF10's line moves onto 18
  const pairing = (o: { wosAfter?: number; historyAfter?: { from_status: string; to_status: string }[] } = {}) => setup({
    mo: { ...DONE_MO, status: 'IN_PROGRESS' },
    lines: [
      { id: 1, bom_assembly_id: 10, qty: 1, line_seq: 0, removed_at: new Date('2026-11-27T03:00:00Z'), mark: 'RF10', rowQty: 1 },
      { id: 2, bom_assembly_id: 18, qty: 1, line_seq: 1, removed_at: null, mark: 'RF18', rowQty: 1 },
    ],
    current: [row(18, 'RF18', 31, 1, 'BOM_UPLOAD')],
    allFullShop: true,
    successors: { 10: { kind: 'replaced', row: row(18, 'RF18', 31, 1, 'BOM_UPLOAD'), renamedFrom: 'RF10', renameIds: [55] }, 18: { kind: 'current' } },
    asms: [{ id: 18, mark: 'RF18', qty: 1, dispatch_id: 31 }],
    dispatches: FULL2,
    woMarks: [{ bom_assembly_id: 10 }],
    lastReopen: REOPEN, ...o,
  })

  it('DONE Full shop MO: RF10 gone + RF18 added in the same slot → reopens now (ruling 25)', async () => {
    const { svc, tx, reasons } = goneAndAdded()
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.manufacturing_order.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { status: 'IN_PROGRESS' } })
    const rows = tx.mo_status_history.create.mock.calls.map(c => c[0].data)
    expect(rows[0]).toMatchObject({ from_status: 'DONE', to_status: 'IN_PROGRESS', changed_by: 'eng1', reason: 'BOM upload 2 เพิ่ม mark: RF18' })
    expect(rows[1]).toMatchObject({ from_status: 'IN_PROGRESS', to_status: 'IN_PROGRESS' })
    expect(reasons()[1]).toContain('เพิ่ม RF18')
    expect(reasons()[1]).toContain('ลบ RF10')
  })

  it('Full shop RF10 gone + RF18 added, then the rename pairing sync → reopened, then reverted to DONE (both status rows)', async () => {
    const up = goneAndAdded()
    await up.svc.syncZone(SCOPE, 'eng1')
    const reopen = up.tx.mo_status_history.create.mock.calls[0][0].data
    expect(reopen).toMatchObject({ from_status: 'DONE', to_status: 'IN_PROGRESS', reason: REOPEN.reason })

    const p = pairing()
    await p.svc.syncZone(SCOPE, 'eng2')
    expect(p.tx.mo_assembly_line.delete).toHaveBeenCalledWith({ where: { id: 2 } })
    expect(p.tx.manufacturing_order.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { status: 'DONE' } })
    const rows = p.tx.mo_status_history.create.mock.calls.map(c => c[0].data)
    expect(rows[0]).toMatchObject({ mo_id: 7, from_status: 'IN_PROGRESS', to_status: 'DONE', changed_by: 'eng2', reason: 'BOM upload 2: จับคู่ชื่อ mark แล้ว ไม่มี mark เพิ่ม — กลับเป็น DONE' })
    expect(p.tx.manufacturing_order.update.mock.calls.flatMap(c => Object.keys(c[0].data))).not.toContain('actual_finish')
    expect(p.tx.work_order.count.mock.calls[0][0].where).toEqual({ mo_id: 7, created_at: { gt: REOPEN.changed_at } })
  })

  it('reopened MO where a WO was already created for the added mark → the pairing sync does NOT revert', async () => {
    const p = pairing({ wosAfter: 1 })
    await p.svc.syncZone(SCOPE, 'eng2')
    expect(p.tx.manufacturing_order.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'DONE' } }))
    expect(p.tx.mo_status_history.create.mock.calls.map(c => c[0].data.to_status)).not.toContain('DONE')
  })

  it('a later status change after the reopen → no revert', async () => {
    const p = pairing({ historyAfter: [{ from_status: 'IN_PROGRESS', to_status: 'IN_PROGRESS' }, { from_status: 'DONE', to_status: 'IN_PROGRESS' }] })
    await p.svc.syncZone(SCOPE, 'eng2')
    expect(p.tx.manufacturing_order.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'DONE' } }))
  })

  const stuck = (status: string, lastReopen: typeof REOPEN | null = null) => setup({
    mo: { ...DONE_MO, status },
    lines: [
      { id: 1, bom_assembly_id: 10, qty: 1, line_seq: 0, removed_at: null, mark: 'EA1', rowQty: 1 },
      { id: 2, bom_assembly_id: 12, qty: 1, line_seq: 1, removed_at: null, mark: 'EA4', rowQty: 1 },
    ],
    current: [row(10, 'EA1', 31, 1, 'BOM_UPLOAD'), row(12, 'EA4', 31, 1, 'BOM_UPLOAD')],
    allFullShop: true,
    dispatches: FULL2,
    woMarks: [{ bom_assembly_id: 10 }],
    lastReopen,
  })

  it('DONE MO already stuck with an uncovered line + a sync with no BOM change → reopens; second run → no writes', async () => {
    const first = stuck('DONE')
    await first.svc.syncZone(SCOPE, 'eng1')
    expect(first.tx.manufacturing_order.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { status: 'IN_PROGRESS' } })
    expect(first.tx.mo_status_history.create.mock.calls.map(c => c[0].data)).toEqual([
      expect.objectContaining({ from_status: 'DONE', to_status: 'IN_PROGRESS', changed_by: 'eng1', reason: 'BOM upload 2 เพิ่ม mark: EA4' }),
    ])
    const second = stuck('IN_PROGRESS', { ...REOPEN, reason: 'BOM upload 2 เพิ่ม mark: EA4' })
    const res = await second.svc.syncZone(SCOPE, 'eng1')
    expect(second.writes()).toEqual([])
    expect(res.changed).toBe(false)
  })

  it('DONE MO with every line covered, and CONFIRMED / DRAFT MOs with an uncovered line → nothing', async () => {
    const covered = stuck('DONE')
    covered.tx.work_order_mark.findMany.mockResolvedValue([{ bom_assembly_id: 10 }, { bom_assembly_id: 12 }])
    await covered.svc.syncZone(SCOPE, 'eng1')
    expect(covered.writes()).toEqual([])
    for (const st of ['CONFIRMED', 'DRAFT']) {
      const m = stuck(st, REOPEN)
      await m.svc.syncZone(SCOPE, 'eng1')
      expect(m.writes()).toEqual([])
      expect(m.tx.work_order_mark.findMany).not.toHaveBeenCalled()
    }
  })

  it('DONE Separate MO: a gone mark in MAIN does not stop an ACC add from reopening', async () => {
    const { svc, tx } = setup({
      mo: { id: 7, status: 'DONE', shop_type: 'FULL_SHOP', has_preshop_op: false, revision: 3 },
      lines: [{ id: 1, bom_assembly_id: 10, qty: 1, line_seq: 0, removed_at: null, mark: 'M1', rowQty: 1, slot: 'MAIN' }],
      current: [row(18, 'A9', 31, 1, 'BOM_UPLOAD', 'ACC')],
      allFullShop: true,
      successors: { 10: { kind: 'gone' } },
      newInVersion: { 18: true },
      asms: [{ id: 18, mark: 'A9', qty: 1, dispatch_id: 31 }],
      dispatches: [{ id: 30, source: 'BOM_UPLOAD', revision: 0 }, { id: 31, source: 'BOM_UPLOAD', revision: 0 }],
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.manufacturing_order.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { status: 'IN_PROGRESS' } })
  })

  // ── final review minor: merge into a successor line a WO already uses ──────
  it('live line whose successor already has a line used by a WO → old line soft-removed "รวมกับ RF18"', async () => {
    const { svc, tx, reasons } = setup({
      lines: [
        { id: 1, bom_assembly_id: 10, qty: 2, line_seq: 0, removed_at: null, mark: 'RF10', rowQty: 2 },
        { id: 2, bom_assembly_id: 18, qty: 2, line_seq: 1, removed_at: null, mark: 'RF18', rowQty: 2 },
      ],
      current: [row(18, 'RF18', 20)],
      successors: { 10: { kind: 'replaced', row: row(18, 'RF18', 20), renamedFrom: 'RF10', renameIds: [55] }, 18: { kind: 'current' } },
      woUse: { 18: 1 },
    })
    await svc.syncZone(SCOPE, 'eng1')
    expect(tx.mo_assembly_line.delete).not.toHaveBeenCalled()
    expect(tx.mo_assembly_line.update).toHaveBeenCalledTimes(1)
    const { where, data } = tx.mo_assembly_line.update.mock.calls[0][0]
    expect(where).toEqual({ id: 1 })
    expect(data.removed_at).toBeInstanceOf(Date)
    expect(data.removed_reason).toBe('รวมกับ RF18')
    expect(reasons()[0]).toContain('ลบ RF10 (รวมกับ RF18)')
  })
})

// Live test bug 2 (2026-11-27): Engineering's rename undo leaves a trace on the MO.
describe('MoBomSyncService.renameUndone', () => {
  function make(mo: { id: number; status: string } | null, line: { id: number } | null) {
    const prisma = {
      manufacturing_order: { findFirst: jest.fn().mockResolvedValue(mo) },
      mo_assembly_line: { findFirst: jest.fn().mockResolvedValue(line) },
      mo_status_history: { create: jest.fn().mockResolvedValue({}) },
      bom_dispatch: { findMany: jest.fn().mockResolvedValue([{ id: 145, source: 'BOM_UPLOAD', revision: 0 }]) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([]) },
    }
    const svc = new MoBomSyncService(prisma as never, {} as never, {} as never)
    return { svc, prisma }
  }
  const PAIR = { from: 'TC-OLD7', to: 'TC-CO3' }

  it('undo → one history row with that text', async () => {
    const { svc, prisma } = make({ id: 95, status: 'IN_PROGRESS' }, { id: 400 })
    await svc.renameUndone(SCOPE, PAIR, 'eng1')
    expect(prisma.manufacturing_order.findFirst.mock.calls[0][0].where).toEqual({ kind: 'ASSEMBLY', status: { not: 'CANCELLED' }, project_id: 1, zone_id: 2, sub_zone_id: null })
    expect(prisma.mo_assembly_line.findFirst.mock.calls[0][0].where).toEqual({ mo_id: 95, removed_at: null, bom_assembly: { assembly_mark: 'TC-CO3' } })
    expect(prisma.mo_status_history.create).toHaveBeenCalledTimes(1)
    const data = prisma.mo_status_history.create.mock.calls[0][0].data
    expect(data).toMatchObject({ mo_id: 95, from_status: 'IN_PROGRESS', to_status: 'IN_PROGRESS', changed_by: 'eng1' })
    expect(data.reason).toMatch(/^อัปเดตตาม BOM Full shop .+: ยกเลิกจับคู่ชื่อ mark TC-OLD7 กับ TC-CO3 · ลบ TC-OLD7$/)
  })

  it('no MO → nothing written', async () => {
    const { svc, prisma } = make(null, { id: 400 })
    await svc.renameUndone(SCOPE, PAIR, 'eng1')
    expect(prisma.mo_status_history.create).not.toHaveBeenCalled()
  })

  it('no live line on the new mark → nothing written', async () => {
    const { svc, prisma } = make({ id: 95, status: 'IN_PROGRESS' }, null)
    await svc.renameUndone(SCOPE, PAIR, 'eng1')
    expect(prisma.mo_status_history.create).not.toHaveBeenCalled()
  })
})
