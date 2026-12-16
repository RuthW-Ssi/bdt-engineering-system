import { BadRequestException, ConflictException } from '@nestjs/common'
import { BuildupService } from './buildup.service'
import { KitGateService } from './kit-gate.service'

const noGate = { voidBlockReason: jest.fn(async () => null) } as any

function makePrisma(piece: any) {
  const prisma: any = {
    pp_bu_piece: { findUnique: jest.fn(async () => piece), updateMany: jest.fn(async () => ({ count: 1 })), findMany: jest.fn(async () => []) },
    pp_location: { findUnique: jest.fn(async ({ where }: any) => ({ 'BU/Stock': { code: 'BU/Stock', kind: 'BU_STOCK', active: true }, 'BU/Stock-2': { code: 'BU/Stock-2', kind: 'BU_STOCK', active: false }, 'KIT/Area': { code: 'KIT/Area', kind: 'KIT', active: true } } as any)[where.code] ?? null) },
    pp_stock_move: { createMany: jest.fn(async ({ data }: any) => ({ count: data.length })) },
    cutting_plan_change: { createMany: jest.fn(async ({ data }: any) => ({ count: data.length })) },
    $queryRaw: jest.fn(async () => []),
  }
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma))
  return prisma
}

describe('BuildupService', () => {
  it('done: IN_PROCESS → IN_STOCK at BU/Stock, conditional update, BU_DONE move + history', async () => {
    const prisma = makePrisma({ id: 3, project_id: 1, status: 'IN_PROCESS', location: 'BU/Line' })
    const r = await new BuildupService(prisma, {} as any, noGate).done(3, undefined, 7)
    expect(r).toMatchObject({ status: 'IN_STOCK', location: 'BU/Stock', done_uid: 7 })
    expect(prisma.pp_bu_piece.updateMany.mock.calls[0][0].where).toEqual({ id: 3, status: 'IN_PROCESS' })
    expect(prisma.pp_stock_move.createMany.mock.calls[0][0].data[0]).toMatchObject({ item_type: 'BU', bu_piece_id: 3, from_location: 'BU/Line', to_location: 'BU/Stock', reason: 'BU_DONE' })
    expect(prisma.cutting_plan_change.createMany.mock.calls[0][0].data[0]).toMatchObject({ entity: 'PP_BU', field: 'status', new_value: 'IN_STOCK' })
  })

  it('done refuses a piece that is not IN_PROCESS (409) and a location that is not an active BU_STOCK (400)', async () => {
    await expect(new BuildupService(makePrisma({ id: 3, project_id: 1, status: 'ISSUED', location: 'FIT/WIP' }), {} as any, noGate).done(3, undefined, 7)).rejects.toBeInstanceOf(ConflictException)
    const svc = new BuildupService(makePrisma({ id: 3, project_id: 1, status: 'IN_PROCESS', location: 'BU/Line' }), {} as any, noGate)
    await expect(svc.done(3, 'KIT/Area', 7)).rejects.toBeInstanceOf(BadRequestException)
    await expect(svc.done(3, 'BU/Stock-2', 7)).rejects.toBeInstanceOf(BadRequestException)
  })

  it('scrap: IN_STOCK → SCRAPPED (move to nowhere); ISSUED cannot be scrapped; lost race → 409', async () => {
    const prisma = makePrisma({ id: 4, project_id: 1, status: 'IN_STOCK', location: 'BU/Stock' })
    await expect(new BuildupService(prisma, {} as any, noGate).scrap(4, 'weld crack', 7)).resolves.toMatchObject({ status: 'SCRAPPED' })
    expect(prisma.pp_bu_piece.updateMany.mock.calls[0][0]).toEqual({ where: { id: 4, status: 'IN_STOCK' }, data: { status: 'SCRAPPED', scrap_reason: 'weld crack' } })
    expect(prisma.pp_stock_move.createMany.mock.calls[0][0].data[0]).toMatchObject({ reason: 'SCRAP', to_location: null, note: 'weld crack' })
    await expect(new BuildupService(makePrisma({ id: 4, project_id: 1, status: 'ISSUED', location: 'FIT/WIP' }), {} as any, noGate).scrap(4, 'x', 7)).rejects.toBeInstanceOf(ConflictException)
    const raced = makePrisma({ id: 4, project_id: 1, status: 'IN_PROCESS', location: 'BU/Line' })
    raced.pp_bu_piece.updateMany.mockResolvedValue({ count: 0 })
    await expect(new BuildupService(raced, {} as any, noGate).scrap(4, 'x', 7)).rejects.toBeInstanceOf(ConflictException)
    expect(raced.pp_stock_move.createMany).not.toHaveBeenCalled()
  })

  it('scrap under a released BU WO is not refused: it returns the gate reason as gate_warning and writes it to history', async () => {
    const prisma = makePrisma({ id: 4, project_id: 1, zone_id: 2, assembly_mark: 'A1', kit_issue_id: 9, status: 'IN_STOCK', location: 'BU/Stock' })
    prisma.mrp_routing_workcenter = { findMany: jest.fn(async () => [{ id: 50, op_code: 'OP-001', name: 'Build-up' }]) }
    prisma.work_order_mark = { findMany: jest.fn(async () => [
      { qty_planned: 2, work_order: { status: 'RELEASED', released_at: new Date(), source_routing_op_id: 50, mo_id: 1, sequence: 10 }, bom_assembly: { assembly_mark: 'A1' } },
    ]) }
    const kits: any = { projectKits: jest.fn(async () => ({ result: { assemblies: [{ zone: { id: 2 }, mark: 'A1', kits: { bu: { status: 'ISSUED', sets_issued: 2 }, fit: { status: 'NA', sets_issued: 0 } } }] } })) }
    const svc = new BuildupService(prisma, kits, new KitGateService(prisma, kits))
    const r = await svc.scrap(4, 'weld crack', 7)
    expect(r).toMatchObject({ status: 'SCRAPPED', gate_warning: expect.stringMatching(/A1 Kit-BU at 1 issued set\(s\) but 2 set\(s\) .* OP-001 Build-up/) })
    expect(prisma.pp_bu_piece.updateMany).toHaveBeenCalled()
    const hist = prisma.cutting_plan_change.createMany.mock.calls[0][0].data
    expect(hist.map((h: any) => h.field)).toEqual(['status', 'kit_gate_warning'])
  })

  it('scrap with nothing released has no gate_warning', async () => {
    const r = await new BuildupService(makePrisma({ id: 4, project_id: 1, zone_id: 2, assembly_mark: 'A1', kit_issue_id: 9, status: 'IN_STOCK', location: 'BU/Stock' }), {} as any, noGate).scrap(4, 'x', 7)
    expect(r.gate_warning).toBeNull()
    expect(noGate.voidBlockReason).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ stage: 'BU', sets: 1, action: 'scrap', zone_id: 2, assembly_mark: 'A1' }))
  })
})
