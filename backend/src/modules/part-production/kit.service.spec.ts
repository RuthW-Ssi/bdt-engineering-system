import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import { KitService } from './kit.service'
import { tagScanUrl } from './tag-label'

function makePrisma() {
  const prisma: any = {
    project: { findUnique: jest.fn(), findFirst: jest.fn() },
    bom_assembly: { findMany: jest.fn(async () => []), findFirst: jest.fn() },
    bom_part: { findMany: jest.fn(async () => []) },
    pp_part_tag: { findMany: jest.fn(async () => []), findUnique: jest.fn(), updateMany: jest.fn(async () => ({ count: 1 })) },
    pp_cutting_order: { findMany: jest.fn(async () => []), findUnique: jest.fn() },
    pp_plate: { findMany: jest.fn(async () => []) },
    cutting_plan_change: { createMany: jest.fn(async ({ data }: any) => ({ count: data.length })) },
    // P2 tables (empty by default)
    pp_part_role: { findMany: jest.fn(async () => []) },
    pp_kit_issue: { groupBy: jest.fn(async () => []) },
    pp_bu_piece: { groupBy: jest.fn(async () => []) },
    pp_project_setting: { findUnique: jest.fn(async () => null) },
    pp_location: { findUnique: jest.fn() },
    pp_stock_move: { createMany: jest.fn(async ({ data }: any) => ({ count: data.length })) },
  }
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma))
  return prisma
}

const zone = (id: number, seq: number | null) => ({ id, code: `Z${id}`, label: `Zone ${id}`, erection_sequence: seq })
const asmRow = (id: number, mark: string, z: ReturnType<typeof zone>, parts: [string, string, number][]) => ({
  id, assembly_mark: mark, name: null, qty: 1, dispatch: { zone: z },
  assembly_parts: parts.map(([part_mark, profile, qty]) => ({ qty, part: { part_mark, profile } })),
})
const tagRow = (id: number, mark: string, status: string, qty: number, qty_sorted = 0, op: { project_code?: string | null; order_number?: string | null } = { project_code: '0X225' }) => ({
  id, qty, qty_sorted, co: { id: 100 + id, status }, order_part: { drawing_part_no_version_no: mark, project_code: null, order_number: null, ...op },
})

describe('KitService', () => {
  let prisma: any
  let svc: KitService
  beforeEach(() => {
    prisma = makePrisma()
    svc = new KitService(prisma)
    prisma.project.findUnique.mockResolvedValue({ id: 1, project_code: '0X225', name: 'Donut' })
  })

  describe('listKits', () => {
    beforeEach(() => {
      prisma.bom_assembly.findMany.mockResolvedValue([
        asmRow(1, 'K1', zone(1, 1), [['p1', 'PL8', 2]]),
        asmRow(2, 'K2', zone(2, 2), [['p1', 'PL8', 2]]),
      ])
      prisma.bom_part.findMany.mockResolvedValue([{ part_mark: 'p1', profile: 'PL8' }])
      prisma.pp_part_tag.findMany.mockResolvedValue([
        tagRow(1, 'p1', 'CUT', 3, 3),
        tagRow(2, 'p1', 'CUT', 1, 0, { project_code: null, order_number: '0X225-1' }), // parsed order number, "-1" suffix
        tagRow(3, 'p1', 'CUT', 9, 9, { project_code: null, order_number: '0X2250' }), // another project sharing the prefix
        tagRow(4, 'zz', 'DRAFT', 1),
      ])
    })

    it('reads only ACTIVE BOM_UPLOAD / PRE_SHOP rows of the project and keeps only tags of that project', async () => {
      const r = await svc.listKits({ project_id: 1 })
      expect(prisma.bom_assembly.findMany.mock.calls[0][0].where).toEqual({ status: 'ACTIVE', dispatch: { project_id: 1, source: { in: ['BOM_UPLOAD', 'PRE_SHOP'] } } })
      expect(r.assemblies.map(a => [a.mark, a.cut, a.sorted, a.status])).toEqual([['K1', 2, 2, 'COMPLETE'], ['K2', 2, 1, 'CUT']])
      expect(r.unmatched.map(u => [u.tag_id, u.reason, u.co_code])).toEqual([[4, 'NOT_IN_BOM', 'CO-000104']])
      expect(r.counts).toMatchObject({ COMPLETE: 1, CUT: 1, PARTIAL: 0 })
      expect((r.assemblies[0] as any).lines).toBeUndefined()
    })

    it('zone filter runs after allocation: K2 keeps the numbers it gets project-wide', async () => {
      const r = await svc.listKits({ project_id: 1, zone_id: 2 })
      expect(r.assemblies.map(a => [a.mark, a.cut, a.sorted])).toEqual([['K2', 2, 1]])
      expect(r.counts).toMatchObject({ COMPLETE: 0, CUT: 1 })
    })

    it('status filter', async () => {
      const r = await svc.listKits({ project_id: 1, status: 'COMPLETE' })
      expect(r.assemblies.map(a => a.mark)).toEqual(['K1'])
    })

    it('404 for an unknown project', async () => {
      prisma.project.findUnique.mockResolvedValue(null)
      await expect(svc.listKits({ project_id: 9 })).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('sortTag', () => {
    const cutTag = { id: 5, qty: 4, qty_sorted: 1, co: { status: 'CUT' } }

    it('sets the absolute count, stamps who/when and writes a history row in the same transaction', async () => {
      prisma.pp_part_tag.findUnique.mockResolvedValue(cutTag)
      const r = await svc.sortTag(5, 3, 7)
      expect(r).toMatchObject({ id: 5, qty_sorted: 3, changed: true, sorted_uid: 7 })
      expect(prisma.pp_part_tag.updateMany).toHaveBeenCalledWith({ where: { id: 5, qty_sorted: 1 }, data: expect.objectContaining({ qty_sorted: 3, sorted_uid: 7 }) })
      expect(prisma.cutting_plan_change.createMany).toHaveBeenCalledWith({ data: [{ entity: 'PP_TAG', entity_id: 5, field: 'qty_sorted', old_value: '1', new_value: '3', changed_by_uid: 7 }] })
      expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    })

    it('0 and qty are both allowed', async () => {
      prisma.pp_part_tag.findUnique.mockResolvedValue(cutTag)
      await expect(svc.sortTag(5, 0, 7)).resolves.toMatchObject({ qty_sorted: 0 })
      await expect(svc.sortTag(5, 4, 7)).resolves.toMatchObject({ qty_sorted: 4 })
    })

    it('rejects more than qty (400) and writes nothing', async () => {
      prisma.pp_part_tag.findUnique.mockResolvedValue(cutTag)
      await expect(svc.sortTag(5, 5, 7)).rejects.toBeInstanceOf(BadRequestException)
      await expect(svc.sortTag(5, -1, 7)).rejects.toBeInstanceOf(BadRequestException)
      expect(prisma.pp_part_tag.updateMany).not.toHaveBeenCalled()
      expect(prisma.cutting_plan_change.createMany).not.toHaveBeenCalled()
    })

    it.each(['DRAFT', 'RESERVED', 'ISSUED'])('409 while the Cutting Order is %s', async status => {
      prisma.pp_part_tag.findUnique.mockResolvedValue({ ...cutTag, co: { status } })
      await expect(svc.sortTag(5, 2, 7)).rejects.toBeInstanceOf(ConflictException)
      expect(prisma.pp_part_tag.updateMany).not.toHaveBeenCalled()
    })

    it('same value: no write, no history', async () => {
      prisma.pp_part_tag.findUnique.mockResolvedValue(cutTag)
      await expect(svc.sortTag(5, 1, 7)).resolves.toMatchObject({ changed: false })
      expect(prisma.pp_part_tag.updateMany).not.toHaveBeenCalled()
      expect(prisma.cutting_plan_change.createMany).not.toHaveBeenCalled()
    })

    it('a concurrent change (conditional update hits 0 rows) is a 409 and logs nothing', async () => {
      prisma.pp_part_tag.findUnique.mockResolvedValue(cutTag)
      prisma.pp_part_tag.updateMany.mockResolvedValue({ count: 0 })
      await expect(svc.sortTag(5, 2, 7)).rejects.toBeInstanceOf(ConflictException)
      expect(prisma.cutting_plan_change.createMany).not.toHaveBeenCalled()
    })

    it('404 for an unknown tag', async () => {
      prisma.pp_part_tag.findUnique.mockResolvedValue(null)
      await expect(svc.sortTag(5, 1, 7)).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('shortage', () => {
    const nesting = (quality: string, thick: number, w: number, l: number) => ({ quality, thick_mm: thick, width_mm: w, length_mm: l, cuttingplan_number: 'X', upload: { project: { id: 1, project_code: '0X225' } } })

    it('groups DRAFT COs by grade / thickness / size (either orientation) and counts AVAILABLE plates that fit', async () => {
      prisma.pp_cutting_order.findMany.mockResolvedValue([
        { id: 1, nesting: nesting('SS400', 12, 1524, 6096) },
        { id: 2, nesting: nesting('SS400', 12, 6096, 1524) },
        { id: 3, nesting: nesting('SM490', 9, 1500, 3000) },
      ])
      prisma.pp_plate.findMany.mockResolvedValue([
        { grade: 'ss 400', thick_mm: 12, width_mm: 1524, length_mm: 6096 },
        { grade: 'SS400', thick_mm: 12, width_mm: 1500, length_mm: 6096 }, // too narrow
        { grade: 'SM490', thick_mm: 9, width_mm: 1524, length_mm: 6096 },
        { grade: 'SM490', thick_mm: 9, width_mm: 2000, length_mm: 6096 },
      ])
      const r = await svc.shortage(1)
      expect(prisma.pp_cutting_order.findMany.mock.calls[0][0].where).toEqual({ status: 'DRAFT', nesting: { upload: { project_id: 1 } } })
      expect(prisma.pp_plate.findMany.mock.calls[0][0].where).toEqual({ status: 'AVAILABLE', thick_mm: { in: [12, 9] } })
      expect(r.groups.map(g => [g.grade, g.thick_mm, g.width_mm, g.length_mm, g.co_count, g.available_plates, g.short])).toEqual([
        ['SS400', 12, 1524, 6096, 2, 1, 1],
        ['SM490', 9, 1500, 3000, 1, 2, 0],
      ])
      expect(r.groups[0].cutting_orders.map(c => c.code)).toEqual(['CO-000001', 'CO-000002'])
      expect(r.total_short).toBe(1)
    })

    it('no project filter when none is given; no plate query when nothing is short', async () => {
      const r = await svc.shortage()
      expect(prisma.pp_cutting_order.findMany.mock.calls[0][0].where).toEqual({ status: 'DRAFT' })
      expect(prisma.pp_plate.findMany).not.toHaveBeenCalled()
      expect(r).toEqual({ groups: [], total_cos: 0, total_short: 0 })
    })
  })

  describe('labels', () => {
    it('one label per tag in report tag order, QR = PNG data URL of the scan URL that carries only the tag id', async () => {
      prisma.pp_cutting_order.findUnique.mockResolvedValue({
        id: 45, status: 'ISSUED', seq: 1,
        nesting: { cuttingplan_number: '225-H3-5-1', quality: 'HY370', thick_mm: 5, count: 1 },
        plate: { id: 123, heat_no: 'H1', production_lot: null },
        tags: [
          { id: 8, qty: 46, order_part: { drawing_part_no_version_no: 'D3HR-p5', project_code: null, order_number: '0X225-1', tag_part: 2, length_mm: 36, width_mm: 36, weight_kg: 0 } },
          { id: 7, qty: 173, order_part: { drawing_part_no_version_no: 'D3HR-p1', project_code: '0X225', order_number: '0X225-1', tag_part: 1, length_mm: 150, width_mm: 50, weight_kg: 0.3 } },
        ],
      })
      const r = await svc.labels(45)
      expect(r.co).toMatchObject({ code: 'CO-000045', plate_code: 'BP-000123', heat_no: 'H1', thick_mm: 5 })
      expect(r.labels.map(l => [l.tag_id, l.mark, l.tag_part, l.qty, l.project_code])).toEqual([[7, 'D3HR-p1', 1, 173, '0X225'], [8, 'D3HR-p5', 2, 46, '0X225']])
      expect(r.labels[0].url).toBe(tagScanUrl(7))
      expect(r.labels[0].qr).toMatch(/^data:image\/png;base64,/)
    })

    it('404 for an unknown Cutting Order', async () => {
      prisma.pp_cutting_order.findUnique.mockResolvedValue(null)
      await expect(svc.labels(1)).rejects.toBeInstanceOf(NotFoundException)
    })
  })

  describe('getKit / getTag', () => {
    it('getKit 404s for an assembly that is not ACTIVE', async () => {
      prisma.bom_assembly.findFirst.mockResolvedValue(null)
      await expect(svc.getKit(1)).rejects.toBeInstanceOf(NotFoundException)
    })

    it('getKit returns the lines with the tags of each mark', async () => {
      prisma.bom_assembly.findFirst.mockResolvedValue({ dispatch: { project_id: 1 } })
      prisma.bom_assembly.findMany.mockResolvedValue([asmRow(1, 'K1', zone(1, 1), [['p1', 'PL8', 2]])])
      prisma.pp_part_tag.findMany
        .mockResolvedValueOnce([tagRow(1, 'p1', 'DRAFT', 2)])
        .mockResolvedValueOnce([{ id: 1, qty: 2, qty_sorted: 0, order_part: { drawing_part_no_version_no: 'p1' }, co: { id: 101, status: 'DRAFT', seq: 1, nesting: { cuttingplan_number: 'N-1' } } }])
      const r = await svc.getKit(1)
      expect(r.status).toBe('NOT_STARTED')
      expect(r.lines[0]).toMatchObject({ demand: 2, waiting_plate: 2, tags: [{ tag_id: 1, co_code: 'CO-000101', co_status: 'DRAFT', cuttingplan_number: 'N-1' }] })
    })

    it('getTag tells which kits the mark goes to', async () => {
      prisma.pp_part_tag.findUnique.mockResolvedValue({
        id: 1, qty: 2, qty_sorted: 0, sorted_uid: null, sorted_at: null,
        order_part: { id: 9, drawing_part_no_version_no: 'p1', project_code: '0X225', order_number: null, length_mm: 1, width_mm: 1, weight_kg: 1 },
        co: { id: 101, status: 'CUT', seq: 1, cut_at: null, nesting: { id: 3, cuttingplan_number: 'N-1', quality: 'SS400', thick_mm: 8, upload_id: 4 }, plate: { id: 5, grade: 'SS400', thick_mm: 8, heat_no: 'H', production_lot: null } },
      })
      prisma.project.findFirst.mockResolvedValue({ id: 1 })
      prisma.bom_assembly.findMany.mockResolvedValue([asmRow(1, 'K1', zone(1, 1), [['p1', 'PL8', 2]])])
      prisma.pp_part_tag.findMany.mockResolvedValue([tagRow(1, 'p1', 'CUT', 2)])
      const r = await svc.getTag(1)
      expect(r).toMatchObject({ can_sort: true, project_code: '0X225', plate: { code: 'BP-000005' }, co: { code: 'CO-000101' } })
      expect(r.kit).toMatchObject({ matched: true, assemblies: [{ assembly_id: 1, mark: 'K1', demand: 2, cut: 2, sorted: 0 }] })
    })
  })
})
