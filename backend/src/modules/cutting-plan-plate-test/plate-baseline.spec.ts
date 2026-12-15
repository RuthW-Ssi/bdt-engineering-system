import { PlateBaselineService } from './plate-baseline'

// Synthetic nesting rows as Prisma returns them (CPP-D-12: no customer data): Decimal-like values, count may be null.
const dec = (v: number | string | null) => (v == null ? null : { toString: () => String(v) })
const row = (quality: string | null, t: number | string | null, pct: number | null, count: number | null = 1) =>
  ({ quality, thick_mm: dec(t), nesting_percent: dec(pct), count })

function build(rows: ReturnType<typeof row>[]) {
  const nesting = { findMany: jest.fn(async () => rows), create: jest.fn(), createMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), upsert: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() }
  const prisma = { cutting_plan_nesting: nesting, $queryRaw: jest.fn(), $queryRawUnsafe: jest.fn(), $executeRaw: jest.fn(), $executeRawUnsafe: jest.fn() }
  return { prisma, nesting, svc: new PlateBaselineService(prisma as never) }
}

describe('PlateBaselineService.baseline (CPP-ST-006)', () => {
  it('no rows -> []', async () => {
    expect(await build([]).svc.baseline()).toEqual([])
  })

  it('80, 90, 100 -> median 90, p25 85, p75 95, 3 plates', async () => {
    const { svc } = build([row('TG1', 8, 80), row('TG1', 8, 100), row('TG1', 8, 90)])
    expect(await svc.baseline()).toEqual([{ grade: 'TG1', thicknessMm: 8, plates: 3, medianPct: 90, p25Pct: 85, p75Pct: 95 }])
  })

  it('70 (count 3), 90 (count 1) -> 4 plates, median 70, p25 70, p75 75', async () => {
    const { svc } = build([row('TG1', 8, 70, 3), row('TG1', 8, 90, 1)])
    expect(await svc.baseline()).toEqual([{ grade: 'TG1', thicknessMm: 8, plates: 4, medianPct: 70, p25Pct: 70, p75Pct: 75 }])
  })

  it('80, 90 -> median 85', async () => {
    const { svc } = build([row('TG1', 8, 80), row('TG1', 8, 90)])
    expect((await svc.baseline())[0].medianPct).toBe(85)
  })

  it('one plate: all three are that value', async () => {
    const { svc } = build([row('TG1', 8, 77.5)])
    expect(await svc.baseline()).toEqual([{ grade: 'TG1', thicknessMm: 8, plates: 1, medianPct: 77.5, p25Pct: 77.5, p75Pct: 77.5 }])
  })

  it("' TG1 ' and 'TG1' join; 'TG2' and 'TG2B' stay apart; sorted by grade then thickness", async () => {
    const { svc } = build([row(' TG1 ', 8, 80), row('TG1', 8, 90), row('TG2B', 16, 70), row('TG2', 16, 60), row('TG1', 5, 50)])
    expect((await svc.baseline()).map(b => `${b.grade}|${b.thicknessMm}|${b.plates}`)).toEqual(['TG1|5|1', 'TG1|8|2', 'TG2|16|1', 'TG2B|16|1'])
  })

  it("thick_mm Decimal '3.20' -> 3.2; count null = 1; count 0 and empty grade skipped", async () => {
    const { svc } = build([row('TG1', '3.20', 80, null), row('TG1', '3.20', 90, 0), row('  ', 8, 90)])
    expect(await svc.baseline()).toEqual([{ grade: 'TG1', thicknessMm: 3.2, plates: 1, medianPct: 80, p25Pct: 80, p75Pct: 80 }])
  })

  it('reads PLATE uploads with nesting_percent set; never writes or runs raw SQL', async () => {
    const { prisma, nesting, svc } = build([row('TG1', 8, 80)])
    await svc.baseline()
    expect(nesting.findMany.mock.calls[0]).toEqual([{
      where: { upload: { plan_type: 'PLATE' }, quality: { not: null }, thick_mm: { not: null }, nesting_percent: { not: null } },
      select: { quality: true, thick_mm: true, nesting_percent: true, count: true },
    }])
    for (const f of ['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'] as const) expect(nesting[f]).not.toHaveBeenCalled()
    for (const f of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe'] as const) expect(prisma[f]).not.toHaveBeenCalled()
  })
})
