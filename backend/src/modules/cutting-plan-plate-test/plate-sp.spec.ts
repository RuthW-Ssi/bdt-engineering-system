import { NotFoundException } from '@nestjs/common'
import { PlateSpService } from './plate-sp'

// Synthetic rows as Prisma returns them (CPP-D-12: no customer data): Decimal-like numbers.
const dec = (v: number | null) => (v == null ? null : { toString: () => String(v) })
const nesting = (o: { id: number; q: string | null; t: number | null; w: number; l: number; count?: number | null; area?: number; pct?: number; cut?: number | null; marks?: [string | null, number | null][]; rem?: [number, number, number, number | null][] }) => ({
  id: o.id, quality: o.q, thick_mm: dec(o.t), width_mm: dec(o.w), length_mm: dec(o.l), count: o.count === undefined ? 1 : o.count,
  area_m2: dec(o.area ?? 5), nesting_percent: dec(o.pct ?? 80), cut_length_mm: o.cut === undefined ? null : dec(o.cut), technology: 'Plasma',
  order_parts: (o.marks ?? []).map(([m, n]) => ({ drawing_part_no_version_no: m, nested: n })),
  remnants: (o.rem ?? []).map(([w, l, a, c]) => ({ width_mm: dec(w), length_mm: dec(l), area_m2: dec(a), count: c })),
})

function build(nestings: ReturnType<typeof nesting>[], uploads: unknown[] = [{ id: 7, version: '1', revision: '0', lot: null, description: null, create_date: new Date('2026-01-01T00:00:00Z'), nestings: [] }]) {
  const writes = () => ({ create: jest.fn(), createMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), upsert: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() })
  const up = { findMany: jest.fn(async (_a?: unknown) => uploads), ...writes() }
  const ne = { findMany: jest.fn(async (_a?: unknown) => nestings), ...writes() }
  const prisma = { cutting_plan_upload: up, cutting_plan_nesting: ne, $executeRaw: jest.fn(), $executeRawUnsafe: jest.fn(), $queryRaw: jest.fn(), $queryRawUnsafe: jest.fn() }
  return { prisma, up, ne, svc: new PlateSpService(prisma as never) }
}

describe('PlateSpService.upload (CPP-ST-034)', () => {
  it('groups by grade + thickness; plates, marks and remnants of the nestings of that group are put together', async () => {
    const { svc, ne } = build([
      nesting({ id: 1, q: 'TG1', t: 8, w: 9000, l: 1500, count: 2, area: 12.5, pct: 80, cut: 40000, marks: [['P-1', 4], ['P-2', 6]], rem: [[300, 1200, 0.36, 1]] }),
      nesting({ id: 2, q: ' TG1 ', t: 8, w: 1500, l: 6000, count: null, marks: [['P-1', 3]] }),
      nesting({ id: 3, q: 'TG1', t: 10, w: 1500, l: 6000, marks: [['P-3', 1]] }),
      nesting({ id: 4, q: null, t: 8, w: 1500, l: 6000 }), // no grade: left out
    ])
    const out = await svc.upload(7)
    expect(out.id).toBe(7)
    expect(out.groups.map(g => `${g.grade}|${g.thicknessMm}`)).toEqual(['TG1|8', 'TG1|10'])
    const g = out.groups[0]
    expect(g.plates).toEqual([
      { widthMm: 1500, lengthMm: 9000, count: 2, nestAreaM2: 12.5, nestingPct: 80, cutLengthMm: 40000, technology: 'Plasma' },
      { widthMm: 1500, lengthMm: 6000, count: 1, nestAreaM2: 5, nestingPct: 80, cutLengthMm: null, technology: 'Plasma' },
    ])
    expect(g.marks).toEqual([{ mark: 'P-1', nested: 4 }, { mark: 'P-2', nested: 6 }, { mark: 'P-1', nested: 3 }])
    expect(g.remnants).toEqual([{ widthMm: 300, lengthMm: 1200, areaM2: 0.36, count: 1 }])
    expect(ne.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({ where: { upload_id: 7 } }))
  })

  it('an unknown or non-Plate upload is a 404', async () => {
    const { svc, up } = build([], [])
    await expect(svc.upload(99)).rejects.toBeInstanceOf(NotFoundException)
    expect(up.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({ where: { id: 99, plan_type: 'PLATE' } }))
  })

  it('never writes: only findMany is called; no create, update, upsert, delete or raw statement', async () => {
    const { prisma, up, ne, svc } = build([nesting({ id: 1, q: 'TG1', t: 8, w: 1500, l: 6000 })])
    await svc.upload(7)
    await svc.uploads(1, 2)
    for (const t of [up, ne]) for (const f of ['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'] as const) expect(t[f]).not.toHaveBeenCalled()
    for (const f of ['$executeRaw', '$executeRawUnsafe', '$queryRaw', '$queryRawUnsafe'] as const) expect(prisma[f]).not.toHaveBeenCalled()
  })
})

describe('PlateSpService.uploads (CPP-ST-034)', () => {
  it('lists the Plate uploads of the zone with the plate count (a null count is one plate)', async () => {
    const { svc, up } = build([], [
      { id: 2, version: '2', revision: '1', lot: 'A', description: null, create_date: new Date('2026-10-12T00:00:00Z'), nestings: [{ count: 3 }, { count: null }] },
    ])
    expect(await svc.uploads(5, 9)).toEqual([{ id: 2, version: '2', revision: '1', lot: 'A', description: null, createDate: '2026-10-12T00:00:00.000Z', plates: 4 }])
    expect(up.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({ where: { plan_type: 'PLATE', project_id: 5, zone_id: 9 } }))
  })
})
