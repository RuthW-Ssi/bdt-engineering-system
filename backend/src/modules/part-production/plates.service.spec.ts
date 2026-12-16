import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import * as XLSX from 'xlsx'
import 'reflect-metadata'
import { PlatesService, plateCode } from './plates.service'
import { PLATE_COLUMNS } from './plate-import-parser'
import { PlatesController } from './plates.controller'

function book(rows: unknown[][]): { originalname: string; buffer: Buffer } {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[...PLATE_COLUMNS], ...rows]), 'Plates')
  return { originalname: 'plates.xlsx', buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer }
}
const r = (no: string, over: Record<number, unknown> = {}) =>
  [no, 'MILL_PLATE', 'SS400', 12, 2438, 6096, 1400.2, 'H1', '', '', '', 'SSI', '', '', ''].map((v, i) => (i in over ? over[i] : v))

function dbPlate(over: Record<string, unknown> = {}) {
  return {
    id: 5, source_plate_no: 'A1', source_type: 'MILL_PLATE', grade: 'SS400', thick_mm: 12, width_mm: 2438, length_mm: 6096,
    weight_kg: 1400.2, heat_no: 'H1', coil_no: null, production_lot: null, mill_cert_no: null, supplier: 'SSI', grn_ref: null,
    location: 'WH/Plate', status: 'AVAILABLE', remark: null, ...over,
  }
}

function makePrisma(existing: unknown[] = [], updateCount = 1) {
  let nextId = 100
  const tx: any = {
    pp_plate_import: { create: jest.fn().mockResolvedValue({ id: 9 }) },
    pp_plate: {
      create: jest.fn().mockImplementation(async () => ({ id: nextId++ })),
      updateMany: jest.fn().mockResolvedValue({ count: updateCount }),
      findUnique: jest.fn(),
    },
    cutting_plan_change: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
    pp_stock_move: { createMany: jest.fn().mockResolvedValue({ count: 1 }) },
  }
  const prisma: any = {
    pp_location: { findMany: jest.fn().mockResolvedValue([{ code: 'WH/Plate' }, { code: 'WH/Rack-B' }]) },
    pp_plate: { findMany: jest.fn().mockResolvedValue(existing), findUnique: tx.pp_plate.findUnique, count: jest.fn(), updateMany: tx.pp_plate.updateMany },
    cutting_plan_change: tx.cutting_plan_change,
    $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
  }
  return { prisma, tx }
}

describe('PlatesService.importPlates', () => {
  it('derives plate codes from id', () => expect(plateCode(123)).toBe('BP-000123'))

  it('dry run reports preview and writes nothing', async () => {
    const { prisma, tx } = makePrisma([dbPlate()])
    const res = await new PlatesService(prisma).importPlates(book([r('A1', { 3: 14 }), r('NEW')]), true, 1)
    expect(res).toMatchObject({ ok: true, dry_run: true, created_count: 1, updated_count: 1, import_id: null })
    expect(res.preview.map(p => p.action)).toEqual(['UPDATE', 'CREATE'])
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(tx.pp_plate.create).not.toHaveBeenCalled()
  })

  it('a lower-case re-import matches the stored upper-case plate (update, not create)', async () => {
    const { prisma, tx } = makePrisma([dbPlate({ source_plate_no: 'SC-PL-1' })])
    const res = await new PlatesService(prisma).importPlates(book([r('sc-pl-1', { 3: 14 })]), false, 1)
    expect(prisma.pp_plate.findMany.mock.calls[0][0].where).toEqual({ source_plate_no: { in: ['SC-PL-1'] } })
    expect(res).toMatchObject({ created_count: 0, updated_count: 1 })
    expect(tx.pp_plate.create).not.toHaveBeenCalled()
    const same = await new PlatesService(makePrisma([dbPlate({ source_plate_no: 'SC-PL-1', status: 'RESERVED' })]).prisma).importPlates(book([r('sc-pl-1')]), true, 1)
    expect(same).toMatchObject({ created_count: 0, skipped_count: 1 })
  })

  it('creates new plates AVAILABLE with history in the same transaction', async () => {
    const { prisma, tx } = makePrisma([])
    const res = await new PlatesService(prisma).importPlates(book([r('N1'), r('N2')]), false, 7)
    expect(res).toMatchObject({ ok: true, import_id: 9, created_count: 2 })
    expect(tx.pp_plate.create.mock.calls[0][0].data).toMatchObject({ source_plate_no: 'N1', status: 'AVAILABLE', location: 'WH/Plate', create_uid: 7, import_id: 9 })
    expect(tx.cutting_plan_change.createMany).toHaveBeenCalledTimes(2)
  })

  it('unknown or deactivated location = a row error listing the valid codes, nothing written (not a 500)', async () => {
    const { prisma, tx } = makePrisma([])
    const bad = r('N1', { 13: 'WH/Nowhere' })
    const dry = await new PlatesService(prisma).importPlates(book([bad]), true, 1)
    expect(dry.ok).toBe(false)
    expect(dry.errors).toEqual([{ row: 2, message: expect.stringContaining('WH/Nowhere') }])
    expect(dry.errors[0].message).toContain('WH/Plate, WH/Rack-B')
    await expect(new PlatesService(prisma).importPlates(book([bad]), false, 1)).rejects.toBeInstanceOf(BadRequestException)
    expect(prisma.pp_location.findMany.mock.calls[0][0].where).toMatchObject({ kind: 'PLATE_WH', active: true })
    expect(tx.pp_plate.create).not.toHaveBeenCalled()
  })

  it('writes one move per created plate and per changed location, in the import transaction', async () => {
    const { prisma, tx } = makePrisma([dbPlate()])
    await new PlatesService(prisma).importPlates(book([r('A1', { 13: 'WH/Rack-B' }), r('N1', { 13: 'WH/Rack-B' })]), false, 4)
    const moves = tx.pp_stock_move.createMany.mock.calls[0][0].data
    expect(moves.map((m: any) => `${m.plate_id}:${m.from_location}>${m.to_location}`)).toEqual(['5:WH/Plate>WH/Rack-B', '100:null>WH/Rack-B'])
    expect(moves[0]).toMatchObject({ ref_type: 'PP_IMPORT', ref_id: 9, move_uid: 4 })
  })

  it('all-or-nothing: any row error rejects the file with no write', async () => {
    const { prisma, tx } = makePrisma([])
    const bad = r('BAD', { 3: 0 })
    await expect(new PlatesService(prisma).importPlates(book([r('OK'), bad]), false, 1)).rejects.toBeInstanceOf(BadRequestException)
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(tx.pp_plate.create).not.toHaveBeenCalled()
    const dry = await new PlatesService(prisma).importPlates(book([r('OK'), bad]), true, 1)
    expect(dry.ok).toBe(false)
    expect(dry.errors.length).toBeGreaterThan(0)
  })

  it('updates only AVAILABLE plates, logs each changed field, skips others with a warning', async () => {
    const { prisma, tx } = makePrisma([dbPlate(), dbPlate({ id: 6, source_plate_no: 'R1', status: 'RESERVED' })])
    const res = await new PlatesService(prisma).importPlates(book([r('A1', { 3: 14 }), r('R1', { 3: 99 })]), false, 3)
    expect(res).toMatchObject({ updated_count: 1, skipped_count: 1, created_count: 0 })
    expect(res.warnings).toEqual([{ row: 3, message: expect.stringContaining('RESERVED') }])
    expect(tx.pp_plate.updateMany).toHaveBeenCalledTimes(1)
    expect(tx.pp_plate.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 5, status: 'AVAILABLE' }, data: { thick_mm: 14, write_uid: 3 } })
    const logged = tx.cutting_plan_change.createMany.mock.calls[0][0].data
    expect(logged).toEqual(expect.arrayContaining([expect.objectContaining({ entity: 'PP_PLATE', entity_id: 5, field: 'thick_mm', old_value: '12', new_value: '14' })]))
  })

  it('identical AVAILABLE rows are unchanged, not updated', async () => {
    const { prisma, tx } = makePrisma([dbPlate()])
    const res = await new PlatesService(prisma).importPlates(book([r('A1')]), false, 1)
    expect(res).toMatchObject({ updated_count: 0, unchanged_count: 1 })
    expect(tx.pp_plate.updateMany).not.toHaveBeenCalled()
  })

  it('aborts when a plate leaves AVAILABLE between preview and commit', async () => {
    const { prisma } = makePrisma([dbPlate()], 0)
    await expect(new PlatesService(prisma).importPlates(book([r('A1', { 3: 14 })]), false, 1)).rejects.toBeInstanceOf(ConflictException)
  })
})

describe('PlatesService withdraw / restore', () => {
  it('withdraws an AVAILABLE plate and logs status and reason', async () => {
    const { prisma, tx } = makePrisma()
    jest.spyOn(PlatesService.prototype, 'get').mockResolvedValue({} as any)
    await new PlatesService(prisma).withdraw(5, 'damaged', 2)
    expect(tx.pp_plate.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 5, status: 'AVAILABLE' }, data: { status: 'WITHDRAWN', write_uid: 2 } })
    const rows = tx.cutting_plan_change.createMany.mock.calls[0][0].data
    expect(rows.map((x: any) => x.field)).toEqual(['status', 'status_reason'])
    expect(rows[1].new_value).toBe('damaged')
  })

  it('409 when the plate is not in the expected status, 404 when missing', async () => {
    const { prisma, tx } = makePrisma([], 0)
    tx.pp_plate.findUnique.mockResolvedValueOnce({ status: 'RESERVED' }).mockResolvedValueOnce(null)
    const svc = new PlatesService(prisma)
    await expect(svc.withdraw(5, 'x y z', 1)).rejects.toBeInstanceOf(ConflictException)
    await expect(svc.restore(5, 'x y z', 1)).rejects.toBeInstanceOf(NotFoundException)
    expect(tx.cutting_plan_change.createMany).not.toHaveBeenCalled()
  })

  it('restore only moves WITHDRAWN plates', async () => {
    const { prisma, tx } = makePrisma()
    jest.spyOn(PlatesService.prototype, 'get').mockResolvedValue({} as any)
    await new PlatesService(prisma).restore(5, 'found', 2)
    expect(tx.pp_plate.updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 5, status: 'WITHDRAWN' }, data: { status: 'AVAILABLE' } })
  })
})

describe('PlatesController permissions', () => {
  const perm = (name: keyof PlatesController) => Reflect.getMetadata('permission_requirement', PlatesController.prototype[name])
  it('every route declares a part-production permission', () => {
    for (const n of ['list', 'template', 'get', 'import', 'withdraw', 'restore'] as const) {
      expect(JSON.stringify(perm(n))).toContain('part-production')
    }
  })
})
