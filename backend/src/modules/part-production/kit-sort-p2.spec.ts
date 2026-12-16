import { BadRequestException, ConflictException } from '@nestjs/common'
import { KitService } from './kit.service'

// P2 additions to KitService.sortTag (qty_sorted ≥ qty_issued, KIT location, stock moves); P1 cases stay in kit.service.spec.ts.
function makePrisma(tag: any) {
  const prisma: any = {
    pp_part_tag: { findUnique: jest.fn(async () => tag), updateMany: jest.fn(async () => ({ count: 1 })) },
    pp_location: { findUnique: jest.fn(async ({ where }: any) => ({ 'KIT/A2': { code: 'KIT/A2', kind: 'KIT', active: true }, 'BU/Line': { code: 'BU/Line', kind: 'BU_WIP', active: true } } as any)[where.code] ?? null) },
    pp_stock_move: { createMany: jest.fn(async ({ data }: any) => ({ count: data.length })) },
    cutting_plan_change: { createMany: jest.fn(async ({ data }: any) => ({ count: data.length })) },
  }
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma))
  return prisma
}
const tag = (o: object = {}) => ({ id: 5, qty: 6, qty_sorted: 4, qty_issued: 3, kit_location: 'KIT/Area', co: { status: 'CUT' }, ...o })

describe('KitService.sortTag (P2)', () => {
  it('cannot go below the pieces already issued to kits (409)', async () => {
    const prisma = makePrisma(tag())
    await expect(new KitService(prisma).sortTag(5, 2, 7)).rejects.toBeInstanceOf(ConflictException)
    expect(prisma.pp_part_tag.updateMany).not.toHaveBeenCalled()
  })

  it('going down: conditional on qty_issued too; delta move back to part WIP', async () => {
    const prisma = makePrisma(tag())
    await new KitService(prisma).sortTag(5, 3, 7)
    expect(prisma.pp_part_tag.updateMany.mock.calls[0][0].where).toEqual({ id: 5, qty_sorted: 4, qty_issued: { lte: 3 } })
    expect(prisma.pp_stock_move.createMany.mock.calls[0][0].data).toEqual([expect.objectContaining({ item_type: 'TAG', tag_id: 5, qty: 1, from_location: 'KIT/Area', to_location: 'PP/Part-WIP', reason: 'SORT' })])
  })

  it('going up into a new KIT location: free pieces follow, the delta comes from part WIP, history logs the location', async () => {
    const prisma = makePrisma(tag())
    const r = await new KitService(prisma).sortTag(5, 6, 7, 'KIT/A2')
    expect(r).toMatchObject({ qty_sorted: 6, qty_issued: 3, kit_location: 'KIT/A2', changed: true })
    expect(prisma.pp_part_tag.updateMany.mock.calls[0][0].data).toMatchObject({ qty_sorted: 6, kit_location: 'KIT/A2' })
    expect(prisma.pp_stock_move.createMany.mock.calls[0][0].data.map((m: any) => [m.qty, m.from_location, m.to_location])).toEqual([[1, 'KIT/Area', 'KIT/A2'], [2, 'PP/Part-WIP', 'KIT/A2']])
    expect(prisma.cutting_plan_change.createMany.mock.calls[0][0].data.map((h: any) => h.field)).toEqual(['qty_sorted', 'kit_location'])
  })

  it('first sort with no location → default KIT/Area; a non-KIT or unknown location is 400', async () => {
    const prisma = makePrisma(tag({ qty_sorted: 0, qty_issued: 0, kit_location: null }))
    await expect(new KitService(prisma).sortTag(5, 2, 7)).resolves.toMatchObject({ kit_location: 'KIT/Area' })
    expect(prisma.pp_stock_move.createMany.mock.calls[0][0].data).toEqual([expect.objectContaining({ qty: 2, from_location: 'PP/Part-WIP', to_location: 'KIT/Area' })])
    await expect(new KitService(makePrisma(tag())).sortTag(5, 5, 7, 'BU/Line')).rejects.toBeInstanceOf(BadRequestException)
    await expect(new KitService(makePrisma(tag())).sortTag(5, 5, 7, 'NOPE')).rejects.toBeInstanceOf(BadRequestException)
  })
})
