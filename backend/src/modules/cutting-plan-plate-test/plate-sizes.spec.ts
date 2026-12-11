import { PlateSizesService } from './plate-sizes'

// Synthetic nesting rows as Prisma returns them (CPP-D-12: no customer data): Decimal-like sizes, count may be null.
const dec = (v: number | null) => (v == null ? null : { toString: () => String(v) })
const row = (quality: string | null, t: number | null, w: number | null, l: number | null, count: number | null = 1) =>
  ({ quality, thick_mm: dec(t), width_mm: dec(w), length_mm: dec(l), count })

function build(rows: ReturnType<typeof row>[]) {
  const nesting = { findMany: jest.fn(async () => rows), create: jest.fn(), createMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), upsert: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() }
  const prisma = { cutting_plan_nesting: nesting, $executeRaw: jest.fn(), $executeRawUnsafe: jest.fn(), $queryRawUnsafe: jest.fn() }
  return { prisma, nesting, svc: new PlateSizesService(prisma as never) }
}

describe('PlateSizesService.usedSizes (CPP-ST-043)', () => {
  it('reads PLATE uploads only, rows with grade, thickness, width and length', async () => {
    const { nesting, svc } = build([])
    expect(await svc.usedSizes()).toEqual([])
    expect(nesting.findMany.mock.calls[0]).toEqual([expect.objectContaining({
      where: { upload: { plan_type: 'PLATE' }, quality: { not: null }, thick_mm: { not: null }, width_mm: { not: null }, length_mm: { not: null } },
    })])
  })

  it('groups by grade + thickness + size; width and length swapped are one size; count summed, a null count is one plate', async () => {
    const { svc } = build([
      row('TG1', 8, 1500, 9000, 3),
      row('TG1', 8, 9000, 1500, null), // the same size written the other way round, no count
      row('TG1', 8, 1500, 9000, 2),
      row('TG1', 10, 1500, 9000, 1), // another thickness
      row('TG2', 8, 1500, 9000, 1), // another grade
    ])
    expect(await svc.usedSizes()).toEqual([
      { grade: 'TG1', thicknessMm: 8, widthMm: 1500, lengthMm: 9000, plates: 6 },
      { grade: 'TG1', thicknessMm: 10, widthMm: 1500, lengthMm: 9000, plates: 1 },
      { grade: 'TG2', thicknessMm: 8, widthMm: 1500, lengthMm: 9000, plates: 1 },
    ])
  })

  it('a row with a null or empty value is left out (also when Prisma lets one through)', async () => {
    const { svc } = build([row(null, 8, 1500, 9000), row('  ', 8, 1500, 9000), row('TG1', null, 1500, 9000), row('TG1', 8, null, 9000), row('TG1', 8, 1500, null), row('TG1', 8, 1500, 9000, 0)])
    expect(await svc.usedSizes()).toEqual([])
  })

  it('most plates first, then width, then length', async () => {
    const { svc } = build([row('TG1', 8, 1600, 6000, 2), row('TG1', 8, 1500, 9000, 2), row('TG1', 8, 1500, 6000, 2), row('TG1', 8, 1200, 3000, 9)])
    expect((await svc.usedSizes()).map(s => `${s.widthMm}x${s.lengthMm}:${s.plates}`)).toEqual(['1200x3000:9', '1500x6000:2', '1500x9000:2', '1600x6000:2'])
  })

  it('never writes: no create, update, upsert, delete or raw statement', async () => {
    const { prisma, nesting, svc } = build([row('TG1', 8, 1500, 9000)])
    await svc.usedSizes()
    for (const f of ['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'] as const) expect(nesting[f]).not.toHaveBeenCalled()
    expect(prisma.$executeRaw).not.toHaveBeenCalled()
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled()
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled()
  })
})
