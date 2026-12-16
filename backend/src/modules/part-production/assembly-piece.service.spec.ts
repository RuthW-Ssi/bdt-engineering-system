import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import { AssemblyPieceService } from './assembly-piece.service'
import { allocateKits } from './kit-allocation'
import { markKey } from '../cutting-plan-plate-test/nc-plate'

// In-memory fake of the tables AssemblyPieceService touches (no Postgres). One project (id 1, code "P1"), zone Z1.
type Piece = { id: number; project_id: number; zone_id: number; assembly_mark: string; mark_key: string; serial_no: number; code: string; kit_issue_id: number | null; bu_piece_id: number | null; status: string; print_count: number; void_reason?: string; void_at?: Date; create_uid?: number; bom_assembly_id?: number | null }
type Bom = { id: number; assembly_mark: string; name: string | null; qty: number | null; weight_kg: number | null; length_mm: number | null; zone_id: number; plate: boolean }

const zone = { id: 1, code: 'Z1', label: 'Zone 1', erection_sequence: 1 }

function world(boms: Bom[], pieces: Piece[] = [], extra: { issues?: any[]; wos?: any[] } = {}) {
  const st = { boms, pieces, history: [] as any[], seq: 100, issues: extra.issues ?? [], wos: extra.wos ?? [] }
  const kits = {
    // Kit-FIT status: NA for a mark without plate parts, else NOT_STARTED (fit-allocation itself is tested elsewhere).
    projectKits: jest.fn(async () => ({
      project: { id: 1, project_code: 'P1', name: 'P' },
      result: allocateKits(st.boms.map(b => ({ id: b.id, mark: b.assembly_mark, name: b.name, qty: b.qty, zone, parts: b.plate ? [{ part_mark: 'p', profile: 'PL8*300', qty: 1, role: null as any }] : [] })), [], []),
      tags: new Map(),
    })),
  }
  const where = (w: any) => (p: Piece) =>
    (w.id == null || (typeof w.id === 'number' ? p.id === w.id : w.id.in.includes(p.id))) &&
    (w.project_id == null || p.project_id === w.project_id) && (w.zone_id == null || p.zone_id === w.zone_id) &&
    (w.mark_key == null || p.mark_key === w.mark_key) && (w.kit_issue_id == null || p.kit_issue_id === w.kit_issue_id) && (w.status == null || p.status === w.status)
  const piece = {
    findMany: jest.fn(async ({ where: w, orderBy }: any) => st.pieces.filter(where(w)).sort((a, b) => (Array.isArray(orderBy) ? a.serial_no - b.serial_no : b.id - a.id))),
    findUnique: jest.fn(async ({ where: w }: any) => {
      if (w.project_id_mark_key_serial_no) { const k = w.project_id_mark_key_serial_no; return st.pieces.find(p => p.project_id === k.project_id && p.mark_key === k.mark_key && p.serial_no === k.serial_no) ?? null }
      const p = st.pieces.find(x => x.id === w.id)
      return p ? { ...p, project: { id: 1, project_code: 'P1', name: 'P' }, zone } : null
    }),
    count: jest.fn(async ({ where: w }: any) => st.pieces.filter(where(w)).length),
    aggregate: jest.fn(async ({ where: w }: any) => ({ _max: { serial_no: Math.max(0, ...st.pieces.filter(where(w)).map(p => p.serial_no)) || null } })),
    createManyAndReturn: jest.fn(async ({ data }: any) => data.map((d: any) => { const row = { id: ++st.seq, print_count: 0, ...d }; st.pieces.push(row); return row })),
    updateMany: jest.fn(async ({ where: w, data }: any) => {
      const hit = st.pieces.filter(where(w))
      for (const p of hit) { if (data.print_count) p.print_count += data.print_count.increment; else Object.assign(p, data) }
      return { count: hit.length }
    }),
  }
  const db = {
    $queryRaw: async () => [],
    pp_assembly_piece: piece,
    bom_assembly: {
      findFirst: async ({ where: w }: any) => { const b = st.boms.find(x => x.id === w.id); return b ? { id: b.id, assembly_mark: b.assembly_mark, dispatch: { project_id: 1, zone_id: b.zone_id } } : null },
      findMany: async () => st.boms.map(b => ({ id: b.id, assembly_mark: b.assembly_mark, name: b.name, qty: b.qty, weight_kg: b.weight_kg, length_mm: b.length_mm, dispatch: { zone_id: b.zone_id } })),
    },
    project: { findMany: async () => [{ id: 1, project_code: 'P1' }], findFirst: async ({ where: w }: any) => (w.project_code.equals.toUpperCase() === 'P1' ? { id: 1 } : null) },
    project_zone: { findMany: async () => [{ id: 1, code: 'Z1' }] },
    pp_kit_issue: { findUnique: async ({ where: w }: any) => st.issues.find(i => i.id === w.id) ?? null },
    pp_bu_piece: { findUnique: async () => null },
    work_order_mark: { findMany: async () => st.wos.map(w => ({ work_order: w })) },
    mrp_routing_workcenter: { findMany: async () => [{ id: 7, name: 'Fit-up' }] },
    cutting_plan_change: { createMany: async ({ data }: any) => { st.history.push(...data); return { count: data.length } }, create: async ({ data }: any) => { st.history.push(data) } },
  }
  const prisma = { ...db, $transaction: async (fn: any) => fn(db) }
  return { st, svc: new AssemblyPieceService(prisma as any, kits as any), db }
}

const bom = (id: number, mark: string, qty: number | null, plate = false, extra: Partial<Bom> = {}): Bom => ({ id, assembly_mark: mark, name: `N-${mark}`, qty, weight_kg: 90, length_mm: 1200, zone_id: 1, plate, ...extra })
const pc = (id: number, serial: number, over: Partial<Piece> = {}): Piece => ({ id, project_id: 1, zone_id: 1, assembly_mark: 'B12', mark_key: 'B12', serial_no: serial, code: `B12/${String(serial).padStart(3, '0')}`, kit_issue_id: null, bu_piece_id: null, status: 'ACTIVE', print_count: 0, ...over })

describe('AssemblyPieceService', () => {
  describe('generate', () => {
    it('Kit-FIT NA: creates the remaining pieces, serials continue after VOID, history written', async () => {
      const w = world([bom(1, 'B12', 4)], [pc(1, 1, { status: 'VOID', void_at: new Date() }), pc(2, 2)])
      const r = await w.svc.generate({ assembly_id: 1 }, 5)
      expect(r.assembly_pieces.map(p => p.code)).toEqual(['B12/003', 'B12/004', 'B12/005'])
      expect(r.qty_total).toBe(4)
      expect(w.st.pieces.find(p => p.serial_no === 3)).toMatchObject({ kit_issue_id: null, bu_piece_id: null, create_uid: 5 })
      expect(w.st.history.filter(h => h.entity === 'PP_ASM_PIECE')).toHaveLength(3)
    })
    it('count smaller than remaining is honoured', async () => {
      const w = world([bom(1, 'B12', 4)])
      expect((await w.svc.generate({ assembly_id: 1, count: 2 }, 5)).assembly_pieces).toHaveLength(2)
    })
    it('assembly with plate parts (Kit-FIT not NA) -> 409', async () => {
      const w = world([bom(1, 'B12', 4, true)])
      await expect(w.svc.generate({ assembly_id: 1 }, 5)).rejects.toBeInstanceOf(ConflictException)
      expect(w.st.pieces).toHaveLength(0)
    })
    it('count over remaining -> 409; nothing left -> 409; count 0 -> 400', async () => {
      const w = world([bom(1, 'B12', 2)], [pc(1, 1)])
      await expect(w.svc.generate({ assembly_id: 1, count: 2 }, 5)).rejects.toBeInstanceOf(ConflictException)
      await expect(w.svc.generate({ assembly_id: 1, count: 0 }, 5)).rejects.toBeInstanceOf(BadRequestException)
      await w.svc.generate({ assembly_id: 1 }, 5)
      await expect(w.svc.generate({ assembly_id: 1 }, 5)).rejects.toBeInstanceOf(ConflictException)
    })
    it('duplicate ACTIVE rows of a mark: qty summed into one serial run', async () => {
      const w = world([bom(1, 'B12', 2), bom(2, 'b 12', 3)])
      const r = await w.svc.generate({ assembly_id: 1 }, 5)
      expect(r.qty_total).toBe(5)
      expect(r.assembly_pieces).toHaveLength(5)
    })
    it('unknown assembly -> 404', async () => {
      await expect(world([]).svc.generate({ assembly_id: 9 }, 5)).rejects.toBeInstanceOf(NotFoundException)
    })
    it('qty over 999 prints 4-digit codes', async () => {
      const w = world([bom(1, 'B12', 1000)])
      const r = await w.svc.generate({ assembly_id: 1, count: 1 }, 5)
      expect(r.assembly_pieces[0].code).toBe('B12/0001')
    })
  })

  describe('void', () => {
    it('manual piece -> VOID with reason + history', async () => {
      const w = world([bom(1, 'B12', 2)], [pc(1, 1)])
      const r = await w.svc.void(1, 'misprinted label', 9)
      expect(r).toMatchObject({ status: 'VOID', void_reason: 'misprinted label' })
      expect(w.st.pieces[0]).toMatchObject({ status: 'VOID', void_reason: 'misprinted label' })
      expect(w.st.history[0]).toMatchObject({ entity: 'PP_ASM_PIECE', old_value: 'ACTIVE' })
    })
    it('kit-linked piece -> 409 naming the kit issue', async () => {
      const w = world([bom(1, 'B12', 2)], [pc(1, 1, { kit_issue_id: 7 })])
      await expect(w.svc.void(1, 'wrong piece', 9)).rejects.toThrow(/KI-000007/)
      expect(w.st.pieces[0].status).toBe('ACTIVE')
    })
    it('already VOID -> 409; unknown -> 404', async () => {
      const w = world([bom(1, 'B12', 2)], [pc(1, 1, { status: 'VOID' })])
      await expect(w.svc.void(1, 'again please', 9)).rejects.toBeInstanceOf(ConflictException)
      await expect(w.svc.void(99, 'nothing here', 9)).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('labels', () => {
    const rows = () => [pc(1, 1), pc(2, 2, { status: 'VOID' }), pc(3, 3, { kit_issue_id: 7, bu_piece_id: 4, print_count: 2 })]
    it('exactly one selector', async () => {
      const w = world([bom(1, 'B12', 3)], rows())
      await expect(w.svc.labels({})).rejects.toBeInstanceOf(BadRequestException)
      await expect(w.svc.labels({ kit_issue_id: 7, assembly_id: 1 })).rejects.toBeInstanceOf(BadRequestException)
    })
    it('ACTIVE only, weight_kg_each = weight / qty, url + PNG qr', async () => {
      const w = world([bom(1, 'B12', 3, false, { weight_kg: 90 })], rows())
      const { labels } = await w.svc.labels({ assembly_id: 1 })
      expect(labels.map(l => l.code)).toEqual(['B12/001', 'B12/003'])
      expect(labels[1]).toMatchObject({ project_code: 'P1', zone: 'Z1', qty_total: 3, name: 'N-B12', weight_kg_each: 30, length_mm: 1200, kit_issue_code: 'KI-000007', bu_piece_code: 'BU-000004', print_count: 2 })
      expect(labels[0].url).toContain('p=P1&m=B12&s=1')
      expect(labels[0].qr).toMatch(/^data:image\/png;base64,/)
    })
    it('by kit issue and by ids', async () => {
      const w = world([bom(1, 'B12', 3)], rows())
      expect((await w.svc.labels({ kit_issue_id: 7 })).labels.map(l => l.piece_id)).toEqual([3])
      expect((await w.svc.labels({ ids: [1, 2] })).labels.map(l => l.piece_id)).toEqual([1])
    })
    it('mark gone from the BOM: label still prints from the stored mark, name/weight null', async () => {
      const w = world([], rows())
      const { labels } = await w.svc.labels({ ids: [1] })
      expect(labels[0]).toMatchObject({ code: 'B12/001', name: null, weight_kg_each: null, qty_total: 0 })
    })
  })

  describe('resolve', () => {
    it('case / space insensitive project + mark, leading zeros come in as an int', async () => {
      const w = world([bom(1, 'B12', 3)], [pc(1, 1)])
      expect((await w.svc.resolve({ project_code: ' p1 ', mark: 'b 12', serial: 1 })).piece.code).toBe('B12/001')
      expect(markKey('b 12')).toBe('B12')
    })
    it('unknown serial or project -> 404', async () => {
      const w = world([bom(1, 'B12', 3)], [pc(1, 1)])
      await expect(w.svc.resolve({ project_code: 'P1', mark: 'B12', serial: 2 })).rejects.toBeInstanceOf(NotFoundException)
      await expect(w.svc.resolve({ project_code: 'ZZ', mark: 'B12', serial: 1 })).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('get', () => {
    it('mark removed from the BOM: bom null, bom_active false, piece kept', async () => {
      const w = world([], [pc(1, 1)])
      const r = await w.svc.get(1)
      expect(r.bom).toBeNull()
      expect(r.bom_active).toBe(false)
      expect(r.piece.manual).toBe(true)
      expect(r.trace_precision).toBe('PIECE')
      expect(r.label.qr).toMatch(/^data:image\/png/)
    })
    it('BOM qty lowered below ACTIVE pieces -> over_qty, no auto-void', async () => {
      const w = world([bom(1, 'B12', 1)], [pc(1, 1), pc(2, 2), pc(3, 3)])
      const r = await w.svc.get(1)
      expect(r).toMatchObject({ qty_total: 1, active: 3, over_qty: 2 })
      expect(w.st.pieces.every(p => p.status === 'ACTIVE')).toBe(true)
    })
    it('trace_precision ISSUE when the kit issue had sets > 1; heats from FIT lines; work orders computed', async () => {
      const issue = {
        id: 7, status: 'ISSUED', stage: 'FIT', sets: 2, issued_at: new Date(), to_location: 'FIT/WIP',
        lines: [{ id: 1, part_mark: 'p', qty: 2, tag_id: 5, tag: { co: { id: 3, plate: { id: 8, heat_no: 'H1', production_lot: 'L1' } } } }, { id: 2, part_mark: 'B12', qty: 1, tag_id: null, tag: null }],
      }
      const w = world([bom(1, 'B12', 2)], [pc(1, 1, { kit_issue_id: 7 })], { issues: [issue], wos: [{ id: 4, wo_code: 'WO-IN-1', status: 'RELEASED', source_routing_op_id: 7 }, { id: 4, wo_code: 'WO-IN-1', status: 'RELEASED', source_routing_op_id: 7 }] })
      const r = await w.svc.get(1)
      expect(r.trace_precision).toBe('ISSUE')
      expect(r.kit_issue!.lines).toHaveLength(1)
      expect(r.kit_issue!.lines[0]).toMatchObject({ heat_no: 'H1', production_lot: 'L1' })
      expect(r.work_orders).toEqual([{ id: 4, wo_code: 'WO-IN-1', status: 'RELEASED', operation: 'Fit-up' }])
    })
    it('unknown -> 404', async () => {
      await expect(world([]).svc.get(1)).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('printed', () => {
    it('increments print_count of ACTIVE pieces only', async () => {
      const w = world([bom(1, 'B12', 3)], [pc(1, 1), pc(2, 2, { status: 'VOID' })])
      expect(await w.svc.printed([1, 2], 9)).toEqual({ updated: 1 })
      expect(w.st.pieces.map(p => p.print_count)).toEqual([1, 0])
    })
    it('unknown id -> 404', async () => {
      await expect(world([], [pc(1, 1)]).svc.printed([1, 5], 9)).rejects.toBeInstanceOf(NotFoundException)
    })
  })
})
