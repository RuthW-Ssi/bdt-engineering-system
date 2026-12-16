import { BadRequestException, ConflictException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { KitIssueService } from './kit-issue.service'
import { allocateKits } from './kit-allocation'
import { markKey } from '../cutting-plan-plate-test/nc-plate'

// In-memory fake of the tables KitIssueService touches. Each $transaction keeps an undo journal (rollback on throw)
// and the advisory lock is a real mutex per project, so concurrent calls behave like Postgres READ COMMITTED + lock.
type Tag = { id: number; qty: number; qty_sorted: number; qty_issued: number; kit_location: string | null; mark: string; cut_at: Date | null; qc_hold?: boolean }
type Piece = { id: number; project_id: number; zone_id: number; assembly_mark: string; kit_issue_id: number; status: string; location: string; done_at: Date | null }
type Issue = { id: number; project_id: number; zone_id: number; assembly_mark: string; stage: string; sets: number; status: string; to_location: string }
type AsmPiece = { id: number; project_id: number; zone_id: number; assembly_mark: string; mark_key: string; serial_no: number; code: string; kit_issue_id: number | null; bu_piece_id: number | null; status: string; print_count: number; void_uid?: number; void_at?: Date; void_reason?: string; create_uid: number }
type Line = { id: number; issue_id: number; tag_id: number | null; bu_piece_id: number | null; part_mark: string; qty: number }

const LOCS: Record<string, string> = { 'BU/Line': 'BU_WIP', 'FIT/WIP': 'FIT_WIP', 'BU/Stock': 'BU_STOCK', 'KIT/Area': 'KIT' }
const ASM = [
  { id: 10, mark: 'A1', qty: 2, parts: [['w', 'PL8*300', 1, 'WEB'], ['f', 'PL12*150', 2, 'FLANGE'], ['s', 'PL10*100', 1, null]] },
  { id: 11, mark: 'B1', qty: 1, parts: [['w2', 'PL8*300', 1, 'WEB'], ['f2', 'PL12*150', 2, 'FLANGE']] },
  { id: 12, mark: 'C1', qty: 3, parts: [['c', 'PL10*100', 1, null]] }, // FIT only, no BU kit
] as const
const zone = { id: 1, code: 'Z1', label: 'Zone 1', erection_sequence: 1 }

function world(opts: { lock?: boolean } = {}) {
  const st = { tags: [] as Tag[], pieces: [] as Piece[], issues: [] as Issue[], lines: [] as Line[], asm: [] as AsmPiece[], moves: [] as any[], history: [] as any[], seq: 100, staleMax: false }
  const locks = new Map<number, Promise<void>>()
  const yieldNow = () => new Promise(r => setImmediate(r))

  const tagRow = (t: Tag) => ({ id: t.id, qty: t.qty, qty_sorted: t.qty_sorted, qty_issued: t.qty_issued, co: { id: t.id, status: 'CUT', qc_100: !!t.qc_hold, qc_100_done_at: null }, order_part: { drawing_part_no_version_no: t.mark, project_code: 'P1', order_number: null } })
  const kits = {
    projectKits: jest.fn(async () => {
      await yieldNow() // let a concurrent call interleave here
      const live = st.pieces
      const result = allocateKits(ASM.map(a => {
        const own = (s: string) => live.filter(p => p.assembly_mark === a.mark && p.status === s).length
        const issued = (stage: string) => st.issues.filter(i => i.assembly_mark === a.mark && i.stage === stage && i.status === 'ISSUED').reduce((s, i) => s + i.sets, 0)
        return {
          id: a.id, mark: a.mark, name: null, qty: a.qty, zone,
          parts: a.parts.map(([part_mark, profile, qty, role]) => ({ part_mark, profile, qty, role: role as any })),
          issued: { bu: issued('BU'), fit: issued('FIT') },
          bu_pieces: { in_process: own('IN_PROCESS'), in_stock: own('IN_STOCK'), issued: own('ISSUED'), scrapped: own('SCRAPPED') },
        }
      }), st.tags.map(t => ({ tag_id: t.id, co_id: t.id, co_status: 'CUT' as const, mark: t.mark, qty: t.qty, qty_sorted: t.qty_sorted, qty_issued: t.qty_issued, qc_hold: !!t.qc_hold })), [])
      return { project: { id: 1, project_code: 'P1', name: 'P' }, result, tags: new Map(st.tags.map(t => [t.id, tagRow(t)])) }
    }),
  }
  const gate = { voidBlockReason: jest.fn(async (): Promise<string | null> => null) }

  function makeTx(undo: (() => void)[], release: { fn?: () => void }) {
    const push = <T>(arr: T[], row: T) => { arr.push(row); undo.push(() => arr.splice(arr.indexOf(row), 1)) }
    const set = <T extends object>(row: T, data: Partial<T>) => { const old = { ...row }; Object.assign(row, data); undo.push(() => Object.assign(row, old)) }
    return {
      $queryRaw: async (_s: TemplateStringsArray, _cls: number, projectId: number) => {
        if (!opts.lock) return []
        while (locks.has(projectId)) await locks.get(projectId)
        let done!: () => void
        locks.set(projectId, new Promise<void>(r => { done = r }))
        release.fn = () => { locks.delete(projectId); done() }
        return []
      },
      pp_location: { findUnique: async ({ where }: any) => (LOCS[where.code] ? { code: where.code, kind: LOCS[where.code], active: true } : null) },
      pp_part_tag: {
        findMany: async ({ where }: any) => st.tags.filter(t => where.id.in.includes(t.id)).map(t => ({ id: t.id, qty_sorted: t.qty_sorted, qty_issued: t.qty_issued, kit_location: t.kit_location, order_part: { drawing_part_no_version_no: t.mark }, co: { cut_at: t.cut_at } })),
        updateMany: async ({ where, data }: any) => {
          await yieldNow()
          const t = st.tags.find(x => x.id === where.id)!
          if (typeof where.qty_issued === 'number') {
            if (t.qty_issued !== where.qty_issued || t.qty_sorted < where.qty_sorted.gte) return { count: 0 }
            set(t, { qty_issued: data.qty_issued })
          } else {
            if (t.qty_issued < where.qty_issued.gte) return { count: 0 }
            set(t, { qty_issued: t.qty_issued - data.qty_issued.decrement })
          }
          return { count: 1 }
        },
      },
      pp_kit_issue: {
        create: async ({ data }: any) => { const row = { id: ++st.seq, status: 'ISSUED', ...data }; push(st.issues, row); return { id: row.id } },
        findUnique: async ({ where }: any) => {
          const i = st.issues.find(x => x.id === where.id)
          if (!i) return null
          return {
            ...i,
            lines: st.lines.filter(l => l.issue_id === i.id).map(l => ({ tag_id: l.tag_id, bu_piece_id: l.bu_piece_id, qty: l.qty,
              tag: l.tag_id ? (({ kit_location, qty_issued }) => ({ kit_location, qty_issued }))(st.tags.find(t => t.id === l.tag_id)!) : null,
              bu_piece: l.bu_piece_id ? st.pieces.find(p => p.id === l.bu_piece_id)! : null })),
            bu_pieces: st.pieces.filter(p => p.kit_issue_id === i.id).map(p => ({ id: p.id, status: p.status, location: p.location })),
          }
        },
        updateMany: async ({ where, data }: any) => {
          const i = st.issues.find(x => x.id === where.id && x.status === where.status)
          if (!i) return { count: 0 }
          set(i, data); return { count: 1 }
        },
      },
      pp_kit_issue_line: { createMany: async ({ data }: any) => { for (const d of data) push(st.lines, { id: ++st.seq, tag_id: null, bu_piece_id: null, ...d }); return { count: data.length } } },
      pp_bu_piece: {
        findMany: async ({ where }: any) => st.pieces.filter(p => p.project_id === where.project_id && p.zone_id === where.zone_id && p.status === where.status),
        createManyAndReturn: async ({ data }: any) => data.map((d: any) => { const row = { id: ++st.seq, done_at: null, ...d }; push(st.pieces, row); return { id: row.id } }),
        updateMany: async ({ where, data }: any) => {
          const hit = st.pieces.filter(p => p.status === where.status && (where.id ? where.id.in.includes(p.id) : p.kit_issue_id === where.kit_issue_id))
          for (const p of hit) set(p, data)
          return { count: hit.length }
        },
      },
      pp_assembly_piece: {
        aggregate: async ({ where }: any) => {
          const own = st.asm.filter(p => p.project_id === where.project_id && p.mark_key === where.mark_key)
          return { _max: { serial_no: st.staleMax || !own.length ? null : Math.max(...own.map(p => p.serial_no)) } }
        },
        createManyAndReturn: async ({ data }: any) => data.map((d: any) => {
          // Postgres unique (project_id, mark_key, serial_no) + partial unique (bu_piece_id) WHERE ACTIVE
          if (st.asm.some(p => (p.project_id === d.project_id && p.mark_key === d.mark_key && p.serial_no === d.serial_no) || (d.bu_piece_id != null && p.bu_piece_id === d.bu_piece_id && p.status === 'ACTIVE')))
            throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' })
          const row: AsmPiece = { id: ++st.seq, print_count: 0, ...d }
          push(st.asm, row)
          return { id: row.id, code: row.code, serial_no: row.serial_no, bu_piece_id: row.bu_piece_id }
        }),
        findMany: async ({ where }: any) => st.asm.filter(p => p.kit_issue_id === where.kit_issue_id && p.status === where.status).sort((a, b) => a.serial_no - b.serial_no).map(p => ({ id: p.id, code: p.code, print_count: p.print_count })),
        updateMany: async ({ where, data }: any) => {
          const hit = st.asm.filter(p => p.kit_issue_id === where.kit_issue_id && p.status === where.status)
          for (const p of hit) set(p, data)
          return { count: hit.length }
        },
      },
      pp_stock_move: { createMany: async ({ data }: any) => { for (const d of data) push(st.moves, d); return { count: data.length } } },
      cutting_plan_change: { createMany: async ({ data }: any) => { for (const d of data) push(st.history, d); return { count: data.length } } },
    }
  }
  const prisma: any = {
    bom_assembly: { findFirst: jest.fn(async ({ where }: any) => { const a = ASM.find(x => x.id === where.id); return a ? { id: a.id, assembly_mark: a.mark, dispatch: { project_id: 1, zone_id: 1 } } : null }) },
    pp_kit_issue: { findUnique: jest.fn(async ({ where }: any) => (st.issues.some(i => i.id === where.id) ? { project_id: 1 } : null)) },
    $transaction: jest.fn(async (fn: any) => {
      const undo: (() => void)[] = []
      const release: { fn?: () => void } = {}
      try { return await fn(makeTx(undo, release)) } catch (e) { for (const u of undo.reverse()) u(); throw e } finally { release.fn?.() }
    }),
  }
  const svc = new KitIssueService(prisma, kits as any, gate as any)
  let tagId = 0
  const addTag = (mark: string, qty: number, qty_sorted = qty, cut = '2026-12-01') => { const t: Tag = { id: ++tagId, qty, qty_sorted, qty_issued: 0, kit_location: 'KIT/Area', mark, cut_at: new Date(cut) }; st.tags.push(t); return t }
  const addAsm = (mark: string, serial_no: number, status = 'ACTIVE', extra: Partial<AsmPiece> = {}) => {
    const p: AsmPiece = { id: ++st.seq, project_id: 1, zone_id: 1, assembly_mark: mark, mark_key: markKey(mark), serial_no, code: `${mark}/${String(serial_no).padStart(3, '0')}`, kit_issue_id: null, bu_piece_id: null, status, print_count: 0, create_uid: 1, ...extra }
    st.asm.push(p); return p
  }
  return { st, svc, gate, addTag, addAsm }
}

const marks = (st: ReturnType<typeof world>['st'], issueId: number) =>
  Object.fromEntries(st.lines.filter(l => l.issue_id === issueId && l.tag_id).map(l => [markKey(l.part_mark), 0]))

describe('KitIssueService', () => {
  it('Kit-BU: FIFO tags, exactly qty per set × sets per mark, one BU piece per set, moves + history in the tx', async () => {
    const w = world({ lock: true })
    const w1 = w.addTag('w', 2, 2, '2026-12-02'), f1 = w.addTag('f', 3, 3, '2026-12-01'), f2 = w.addTag('f', 5, 5, '2026-12-03')
    const r = await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 2 }, 7)
    expect(r.lines).toEqual([{ tag_id: f1.id, part_mark: 'f', qty: 3 }, { tag_id: f2.id, part_mark: 'f', qty: 1 }, { tag_id: w1.id, part_mark: 'w', qty: 2 }])
    expect([w1.qty_issued, f1.qty_issued, f2.qty_issued]).toEqual([2, 3, 1])
    expect(r.bu_pieces_created).toHaveLength(2)
    expect(w.st.pieces.map(p => [p.status, p.location])).toEqual([['IN_PROCESS', 'BU/Line'], ['IN_PROCESS', 'BU/Line']])
    expect(w.st.moves.filter(m => m.reason === 'KIT_ISSUE')).toHaveLength(5) // 3 tag lines + 2 pieces
    expect(w.st.moves[0]).toMatchObject({ item_type: 'TAG', tag_id: f1.id, qty: 3, from_location: 'KIT/Area', to_location: 'BU/Line', ref_type: 'PP_KIT_ISSUE', ref_id: r.id, move_uid: 7 })
    expect(w.st.history.map(h => [h.entity, h.field])).toContainEqual(['PP_KIT_ISSUE', 'status'])
    expect(marks(w.st, r.id)).toEqual({ W: 0, F: 0 })
  })

  it('race for the last ready set (lock held): exactly one succeeds, the other gets 409, counters stay exact', async () => {
    const w = world({ lock: true })
    w.addTag('w', 1); w.addTag('f', 2)
    const res = await Promise.allSettled([w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1 }, 7), w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1 }, 8)])
    expect(res.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    const failed = res.filter(r => r.status === 'rejected') as PromiseRejectedResult[]
    expect(failed).toHaveLength(1)
    expect(failed[0].reason).toBeInstanceOf(ConflictException)
    expect(w.st.tags.map(t => t.qty_issued)).toEqual([1, 2])
    expect(w.st.issues).toHaveLength(1)
    expect(w.st.pieces).toHaveLength(1)
  })

  it('without the lock the conditional tag update still lets only one through (409 + rollback for the other)', async () => {
    const w = world({ lock: false })
    w.addTag('w', 1); w.addTag('f', 2)
    const res = await Promise.allSettled([w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1 }, 7), w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1 }, 8)])
    expect(res.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect((res.find(r => r.status === 'rejected') as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException)
    expect(w.st.tags.map(t => t.qty_issued)).toEqual([1, 2])
    expect(w.st.issues).toHaveLength(1)
  })

  it('no partial kits: more sets than ready → 409; an assembly without Kit-BU → 400; nothing written', async () => {
    const w = world({ lock: true })
    w.addTag('w', 2); w.addTag('f', 3) // flanges for 1 set only
    await expect(w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 2 }, 7)).rejects.toBeInstanceOf(ConflictException)
    expect(w.st.issues).toHaveLength(0)
    expect(w.st.tags.every(t => t.qty_issued === 0)).toBe(true)
  })

  it('scanned tags must give the exact qty per mark (400, nothing written)', async () => {
    const w = world({ lock: true })
    const tw = w.addTag('w', 2), tf = w.addTag('f', 4)
    await expect(w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1, lines: [{ tag_id: tw.id }, { tag_id: tf.id, qty: 1 }] }, 7)).rejects.toBeInstanceOf(BadRequestException)
    await expect(w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1, lines: [{ tag_id: tw.id }, { tag_id: tf.id, qty: 3 }] }, 7)).rejects.toBeInstanceOf(BadRequestException)
    expect(w.st.issues).toHaveLength(0)
    const ok = await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1, lines: [{ tag_id: tw.id }, { tag_id: tf.id }] }, 7)
    expect(ok.lines).toEqual([{ tag_id: tw.id, part_mark: 'w', qty: 1 }, { tag_id: tf.id, part_mark: 'f', qty: 2 }])
  })

  it('Kit-FIT takes an IN_STOCK BU piece of the same assembly and refuses another assembly\'s piece', async () => {
    const w = world({ lock: true })
    w.addTag('w', 2); w.addTag('f', 4); w.addTag('s', 2); w.addTag('w2', 1); w.addTag('f2', 2)
    await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1 }, 7)
    await w.svc.issue({ assembly_id: 11, stage: 'BU', sets: 1 }, 7)
    // FIT before the BU piece is done → no ready set
    await expect(w.svc.issue({ assembly_id: 10, stage: 'FIT', sets: 1 }, 7)).rejects.toBeInstanceOf(ConflictException)
    for (const p of w.st.pieces) Object.assign(p, { status: 'IN_STOCK', location: 'BU/Stock', done_at: new Date() })
    const [pa, pb] = w.st.pieces
    await expect(w.svc.issue({ assembly_id: 10, stage: 'FIT', sets: 1, bu_piece_ids: [pb.id] }, 7)).rejects.toThrow(/not IN_STOCK pieces of this assembly/)
    const r = await w.svc.issue({ assembly_id: 10, stage: 'FIT', sets: 1 }, 7)
    expect(r.bu_pieces_issued).toEqual([{ id: pa.id, code: expect.stringMatching(/^BU-/) }])
    expect([pa.status, pa.location, pb.status]).toEqual(['ISSUED', 'FIT/WIP', 'IN_STOCK'])
    expect(w.st.lines.filter(l => l.issue_id === r.id).map(l => [l.part_mark, l.qty, !!l.bu_piece_id])).toEqual([['s', 1, false], ['A1', 1, true]])
  })

  it('void of a Kit-BU restores tag counters and voids its pieces; refused once a piece is done', async () => {
    const w = world({ lock: true })
    w.addTag('w', 2); w.addTag('f', 4)
    const a = await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 2 }, 7)
    w.st.pieces[0].status = 'IN_STOCK'
    await expect(w.svc.void(a.id, 'wrong kit', 8)).rejects.toThrow(/no longer IN_PROCESS/)
    expect(w.st.issues[0].status).toBe('ISSUED')
    w.st.pieces[0].status = 'IN_PROCESS'
    const r = await w.svc.void(a.id, 'wrong kit', 8)
    expect(r.status).toBe('VOID')
    expect(w.st.tags.map(t => t.qty_issued)).toEqual([0, 0])
    expect(w.st.pieces.map(p => p.status)).toEqual(['VOID', 'VOID'])
    expect(w.st.moves.filter(m => m.reason === 'KIT_VOID').map(m => [m.item_type, m.to_location])).toEqual([['BU', null], ['BU', null], ['TAG', 'KIT/Area'], ['TAG', 'KIT/Area']])
    await expect(w.svc.void(a.id, 'again', 8)).rejects.toBeInstanceOf(ConflictException)
    // the freed pieces can be issued again
    await expect(w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 2 }, 7)).resolves.toMatchObject({ sets: 2 })
  })

  it('void of a Kit-FIT puts its BU piece back IN_STOCK; the gate hook can refuse (nothing changes)', async () => {
    const w = world({ lock: true })
    w.addTag('w', 1); w.addTag('f', 2); w.addTag('s', 1)
    await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1 }, 7)
    Object.assign(w.st.pieces[0], { status: 'IN_STOCK', location: 'BU/Stock' })
    const fit = await w.svc.issue({ assembly_id: 10, stage: 'FIT', sets: 1 }, 7)
    w.gate.voidBlockReason.mockResolvedValueOnce('1 set already released to WO-1')
    await expect(w.svc.void(fit.id, 'oops', 8)).rejects.toThrow(/released/)
    expect(w.gate.voidBlockReason).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ issue_id: fit.id, stage: 'FIT', sets: 1, assembly_mark: 'A1' }))
    expect([w.st.pieces[0].status, w.st.tags[2].qty_issued]).toEqual(['ISSUED', 1])
    await w.svc.void(fit.id, 'oops', 8)
    expect([w.st.pieces[0].status, w.st.pieces[0].location, w.st.tags[2].qty_issued]).toEqual(['IN_STOCK', 'BU/Stock', 0])
  })

  describe('QC 100% hold (S30-QC100)', () => {
    const body = (e: unknown) => (e as ConflictException).getResponse() as { code: string; message: string; tags: { tag_id: number; co_code: string }[] }

    it('a scanned tag of a Cutting Order waiting for 100% QC → 409 QC100_PENDING, nothing written', async () => {
      const w = world({ lock: true })
      const tw = w.addTag('w', 1), tf = w.addTag('f', 2)
      tf.qc_hold = true
      const err = await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1, lines: [{ tag_id: tw.id }, { tag_id: tf.id }] }, 7).catch(e => e)
      expect(err).toBeInstanceOf(ConflictException)
      expect(body(err)).toMatchObject({ code: 'QC100_PENDING', tags: [{ tag_id: tf.id, co_id: tf.id, co_code: expect.stringMatching(/^CO-/) }] })
      expect(body(err).message).toMatch(/until QC presses 100% QC done/)
      expect(w.st.issues).toHaveLength(0)
      expect(w.st.tags.every(t => t.qty_issued === 0)).toBe(true)
    })

    it('FIFO skips held tags; short only because of held pieces → 409 QC100_PENDING listing them', async () => {
      const w = world({ lock: true })
      w.addTag('w', 2)
      const held = w.addTag('f', 2, 2, '2026-11-01') // oldest cut, but held
      const free = w.addTag('f', 2, 2, '2026-12-05')
      held.qc_hold = true
      const r = await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1 }, 7)
      expect(r.lines.filter(l => l.part_mark === 'f')).toEqual([{ tag_id: free.id, part_mark: 'f', qty: 2 }])
      expect(held.qty_issued).toBe(0)
      const err = await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1 }, 7).catch(e => e)
      expect(err).toBeInstanceOf(ConflictException)
      expect(body(err)).toMatchObject({ code: 'QC100_PENDING', tags: [{ tag_id: held.id }] })
      expect(body(err).message).toMatch(/1 more set\(s\) of Kit-BU/)
      // QC done → the held pieces can go
      held.qc_hold = false
      await expect(w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1 }, 7)).resolves.toMatchObject({ lines: expect.arrayContaining([{ tag_id: held.id, part_mark: 'f', qty: 2 }]) })
    })

    it('short for another reason (no held pieces would help) keeps the plain 409', async () => {
      const w = world({ lock: true })
      w.addTag('w', 2); w.addTag('f', 2)
      const err = await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 2 }, 7).catch(e => e)
      expect(err).toBeInstanceOf(ConflictException)
      expect(err.getResponse()).not.toMatchObject({ code: 'QC100_PENDING' })
    })
  })

  describe('assembly pieces (QR) — S30-ASMQR', () => {
    const asmHistory = (st: ReturnType<typeof world>['st']) => st.history.filter(h => h.entity === 'PP_ASM_PIECE').map(h => [h.entity_id, h.old_value, h.new_value])

    it('Kit-FIT of 3 sets creates 3 pieces after MAX serial incl. VOID; no BU kit → bu_piece_id null; history rows', async () => {
      const w = world({ lock: true })
      w.addTag('c', 3)
      w.addAsm('C1', 4, 'VOID', { void_at: new Date() })
      const r = await w.svc.issue({ assembly_id: 12, stage: 'FIT', sets: 3 }, 7)
      expect(r.assembly_pieces).toEqual([
        { id: expect.any(Number), code: 'C1/005', serial_no: 5, bu_piece_id: null },
        { id: expect.any(Number), code: 'C1/006', serial_no: 6, bu_piece_id: null },
        { id: expect.any(Number), code: 'C1/007', serial_no: 7, bu_piece_id: null },
      ])
      const made = w.st.asm.filter(p => p.kit_issue_id === r.id)
      expect(made.map(p => [p.status, p.zone_id, p.assembly_mark, p.mark_key, p.create_uid])).toEqual(Array(3).fill(['ACTIVE', 1, 'C1', 'C1', 7]))
      expect(asmHistory(w.st)).toEqual(made.map(p => [p.id, null, 'ACTIVE']))
    })

    it('Kit-FIT pairs BU pieces in pick order; Kit-BU issue creates no assembly piece', async () => {
      const w = world({ lock: true })
      w.addTag('w', 2); w.addTag('f', 4); w.addTag('s', 2)
      const bu = await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 2 }, 7)
      expect(bu.assembly_pieces).toEqual([])
      expect(w.st.asm).toHaveLength(0)
      const [p1, p2] = w.st.pieces
      Object.assign(p1, { status: 'IN_STOCK', location: 'BU/Stock', done_at: new Date('2026-12-10') })
      Object.assign(p2, { status: 'IN_STOCK', location: 'BU/Stock', done_at: new Date('2026-12-09') }) // done first → picked first
      const fit = await w.svc.issue({ assembly_id: 10, stage: 'FIT', sets: 2 }, 7)
      expect(fit.assembly_pieces.map(p => [p.code, p.bu_piece_id])).toEqual([['A1/001', p2.id], ['A1/002', p1.id]])
    })

    it('a unique clash (P2002) becomes 409 and the whole issue rolls back', async () => {
      const w = world({ lock: true })
      const t = w.addTag('c', 1)
      w.addAsm('C1', 1)
      w.st.staleMax = true // MAX read misses the existing serial 1 → insert clashes
      const err = await w.svc.issue({ assembly_id: 12, stage: 'FIT', sets: 1 }, 7).catch(e => e)
      expect(err).toBeInstanceOf(ConflictException)
      expect(err.message).toMatch(/reload and try again/)
      expect([w.st.issues.length, t.qty_issued, w.st.asm.length]).toEqual([0, 0, 1])
    })

    it('Kit-FIT void voids its pieces (voided_pieces), BU back IN_STOCK; re-issue continues the serial run', async () => {
      const w = world({ lock: true })
      w.addTag('w', 2); w.addTag('f', 4); w.addTag('s', 4)
      await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 2 }, 7)
      for (const p of w.st.pieces) Object.assign(p, { status: 'IN_STOCK', location: 'BU/Stock', done_at: new Date() })
      const fit = await w.svc.issue({ assembly_id: 10, stage: 'FIT', sets: 2 }, 7)
      w.st.asm[0].print_count = 2
      const v = await w.svc.void(fit.id, 'wrong assembly', 8)
      expect(v.voided_pieces).toEqual([{ id: w.st.asm[0].id, code: 'A1/001', print_count: 2 }, { id: w.st.asm[1].id, code: 'A1/002', print_count: 0 }])
      expect(w.st.asm.map(p => [p.status, p.void_uid, p.void_reason, p.void_at instanceof Date])).toEqual(Array(2).fill(['VOID', 8, 'wrong assembly', true]))
      expect(w.st.pieces.map(p => p.status)).toEqual(['IN_STOCK', 'IN_STOCK'])
      expect(asmHistory(w.st).filter(h => h[1] === 'ACTIVE')).toEqual(w.st.asm.map(p => [p.id, 'ACTIVE', 'VOID']))
      const again = await w.svc.issue({ assembly_id: 10, stage: 'FIT', sets: 2 }, 7)
      expect(again.assembly_pieces.map(p => p.code)).toEqual(['A1/003', 'A1/004'])
      expect(new Set(again.assembly_pieces.map(p => p.bu_piece_id))).toEqual(new Set(w.st.pieces.map(p => p.id)))
    })

    it('Kit-BU void leaves assembly pieces untouched', async () => {
      const w = world({ lock: true })
      w.addTag('w', 2); w.addTag('f', 4); w.addTag('s', 1)
      await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1 }, 7)
      Object.assign(w.st.pieces[0], { status: 'IN_STOCK', location: 'BU/Stock', done_at: new Date() })
      await w.svc.issue({ assembly_id: 10, stage: 'FIT', sets: 1 }, 7)
      const bu2 = await w.svc.issue({ assembly_id: 10, stage: 'BU', sets: 1 }, 7)
      const v = await w.svc.void(bu2.id, 'wrong kit', 8)
      expect(v.voided_pieces).toEqual([])
      expect(w.st.asm.map(p => [p.code, p.status])).toEqual([['A1/001', 'ACTIVE']])
    })
  })
})
