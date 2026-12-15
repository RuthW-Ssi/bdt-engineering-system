import { PlateRemnantsService, rectCheck } from './plate-remnants'

// Synthetic register rows as Prisma returns them (CPP-D-12: no customer data): Decimal-like sizes, count may be null.
const dec = (v: number | null) => (v == null ? null : { toString: () => String(v) })
const row = (id: number, plate: string | null, quality: string | null, l: number | null, w: number | null, area: number | null, count: number | null = 1) => ({
  id, plate_number: plate, length_mm: dec(l), width_mm: dec(w), area_m2: dec(area), count, upload_id: 9,
  nesting: { quality }, upload: { project: { project_code: 'P-TEST' }, zone: { code: 'Z1' } },
})

function build(rows: ReturnType<typeof row>[], used: { source_id: number; _sum: { qty: number | null } }[] = []) {
  const remnant = { findMany: jest.fn(async (_a?: any) => rows), create: jest.fn(), createMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), upsert: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() }
  const use = { groupBy: jest.fn(async (_a?: any) => used), create: jest.fn(), createMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), upsert: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() }
  const prisma = { cutting_plan_remnant: remnant, cutting_plan_remnant_use: use, cutting_plan_shape_layout: { findMany: jest.fn() }, $executeRaw: jest.fn(), $executeRawUnsafe: jest.fn(), $queryRawUnsafe: jest.fn() }
  return { prisma, remnant, use, svc: new PlateRemnantsService(prisma as never) }
}

describe('PlateRemnantsService.list (CPP-ST-057)', () => {
  it('AC1: keeps the grade (trimmed, any case) with available 1 or more; drops available 0; the thickness is filtered in the query; Shape is not queried', async () => {
    const { prisma, remnant, svc } = build(
      [row(1, 'R-001', 'HY370', 2000, 500, 1), row(2, 'R-002', 'OTHER', 2000, 500, 1), row(3, 'R-003', ' hy370 ', 2000, 500, 1, 2), row(4, 'R-004', 'HY370', 2000, 500, 1, 2), row(5, 'R-005', null, 2000, 500, 1)],
      [{ source_id: 4, _sum: { qty: 2 } }, { source_id: 3, _sum: { qty: 1 } }],
    )
    const out = await svc.list('HY370', 12)
    expect(out.map(r => [r.offcutNo, r.available])).toEqual([['R-001', 1], ['R-003', 1]])
    expect(out[0]).toMatchObject({ widthMm: 500, lengthMm: 2000, areaM2: 1, projectCode: 'P-TEST', zoneCode: 'Z1', reason: null })
    expect(remnant.findMany.mock.calls[0][0].where).toEqual({ upload: { plan_type: 'PLATE' }, nesting: { thick_mm: { gte: 11.995, lte: 12.005 } } })
    expect(prisma.cutting_plan_shape_layout.findMany).not.toHaveBeenCalled()
  })

  it('a missing or empty grade gives [] with no query', async () => {
    const { remnant, use, svc } = build([])
    expect(await svc.list(null, 12)).toEqual([])
    expect(await svc.list('  ', 12)).toEqual([])
    expect(remnant.findMany).not.toHaveBeenCalled()
    expect(use.groupBy).not.toHaveBeenCalled()
  })

  it('a null plate number reads P<upload>-<id>; offered rows first, then greyed, each by offcut no.', async () => {
    const { svc } = build([row(3, 'R-010', 'HY370', 2000, 500, 0.7), row(2, null, 'HY370', 2000, 500, 1), row(1, 'R-002', 'HY370', 2000, 500, 1)])
    const out = await svc.list('HY370', 12)
    expect(out.map(r => r.offcutNo)).toEqual(['P9-2', 'R-002', 'R-010'])
    expect(out.map(r => r.reason === null)).toEqual([true, true, false])
  })

  it('AC7: only findMany + groupBy are called; nothing is written', async () => {
    const { prisma, remnant, use, svc } = build([row(1, 'R-001', 'HY370', 2000, 500, 1)])
    await svc.list('HY370', 12)
    for (const m of ['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'] as const) {
      expect(remnant[m]).not.toHaveBeenCalled()
      expect(use[m]).not.toHaveBeenCalled()
    }
    expect(prisma.$executeRaw).not.toHaveBeenCalled()
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled()
  })

  it('AC9: 50 rows are read with exactly 2 calls', async () => {
    const rows = Array.from({ length: 50 }, (_, i) => row(i + 1, `R-${String(i + 1).padStart(3, '0')}`, 'HY370', 2000, 500, 1))
    const { remnant, use, svc } = build(rows)
    expect((await svc.list('HY370', 12)).length).toBe(50)
    expect(remnant.findMany).toHaveBeenCalledTimes(1)
    expect(use.groupBy).toHaveBeenCalledTimes(1)
    expect(use.groupBy.mock.calls[0][0]).toMatchObject({ where: { source: 'PLATE', source_id: { in: rows.map(r => r.id) } } })
  })
})

describe('rectCheck (CPP-ST-057 AC2)', () => {
  const size = (w: number | null, l: number | null, a: number | null) => ({ widthMm: w, lengthMm: l, areaM2: a })
  it('within max(1 %, 0.05 m²): 1.000, 0.950 (the edge) and 178 x 8,100 stored as 1.4 are offered', () => {
    expect(rectCheck(size(500, 2000, 1))).toBeNull()
    expect(rectCheck(size(500, 2000, 0.95))).toBeNull()
    expect(rectCheck(size(178, 8100, 1.4))).toBeNull() // 1.442 m² stored to 1 decimal
    expect(rectCheck(size(3000, 6000, 18.1))).toBeNull() // 1 % of 18 m² = 0.18 m² is the larger bound
  })
  it('0.700 and 0.949 are greyed with the exact text', () => {
    expect(rectCheck(size(500, 2000, 0.7))).toBe('Not a rectangle: 0.700 m² vs 500 x 2,000 = 1.000 m². The register does not keep the shape.')
    expect(rectCheck(size(500, 2000, 0.949))).toBe('Not a rectangle: 0.949 m² vs 500 x 2,000 = 1.000 m². The register does not keep the shape.')
    expect(rectCheck(size(3000, 6000, 17.8))).toContain('Not a rectangle') // 0.2 m² off, above 1 % of 18 m²
  })
  it('a row with no length, width or area (or 0) is greyed with No size', () => {
    for (const r of [size(null, 2000, 1), size(500, null, 1), size(500, 2000, null), size(0, 2000, 1)]) expect(rectCheck(r)).toBe('No size in the register')
  })
  it('width and length written either way round are the same; over the page caps is Too big', () => {
    expect(rectCheck(size(2000, 500, 1))).toBeNull()
    expect(rectCheck(size(6000, 25000, 150))).toBe('Too big for this page')
  })
})
