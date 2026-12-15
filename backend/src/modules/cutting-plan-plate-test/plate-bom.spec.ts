import { NotFoundException } from '@nestjs/common'
import { PlateBomService } from './plate-bom'

// Synthetic BOM rows as Prisma returns them (CPP-D-12: no customer data): qty is Decimal-like, dispatch carries the revision
// and the sub-zone. Prisma itself is mocked, so these tests check what is asked for and what is made of the reply.
const dec = (v: number | null) => (v == null ? null : { toString: () => String(v) })
type Row = { part_mark: string; profile: string | null; grade: string | null; qty: ReturnType<typeof dec>; dispatch: { id: number; revision: number; sub_zone: { code: string | null; name: string } | null } }
const row = (mark: string, profile: string | null, qty: number | null, grade: string | null = 'SS400', revision = 3, subZone: Row['dispatch']['sub_zone'] = null, id = 30): Row =>
  ({ part_mark: mark, profile, grade, qty: dec(qty), dispatch: { id, revision, sub_zone: subZone } })

function build(rows: Row[], zone: { id: number; code: string; label: string } | null = { id: 70, code: 'Z05', label: 'Test zone 5' }) {
  const prisma = {
    project_zone: { findFirst: jest.fn(async () => zone) },
    bom_part: { findMany: jest.fn(async () => rows) },
  }
  return { prisma, svc: new PlateBomService(prisma as never) }
}

describe('PlateBomService.plates', () => {
  it('asks for the ACTIVE full-shop part rows of the zone only (the latest revision), read only', async () => {
    const { prisma, svc } = build([])
    await svc.plates(7, 70)
    expect(prisma.project_zone.findFirst.mock.calls[0]).toEqual([expect.objectContaining({ where: { id: 70, project_id: 7, active: true, is_placeholder: false } })])
    expect(prisma.bom_part.findMany.mock.calls[0]).toEqual([expect.objectContaining({ where: { status: 'ACTIVE', dispatch: { project_id: 7, zone_id: 70, source: 'BOM_UPLOAD' } } })])
  })

  it('a zone that is not in the project (or inactive / the placeholder zone): 404, the BOM is not read', async () => {
    const { prisma, svc } = build([row('T-1', 'PL10', 1)], null)
    await expect(svc.plates(7, 99)).rejects.toThrow(new NotFoundException('Zone 99 not found in project 7'))
    expect(prisma.bom_part.findMany).not.toHaveBeenCalled()
  })

  it('a zone with no BOM: no revision, no rows', async () => {
    expect(await build([]).svc.plates(7, 70)).toEqual({ zone: { id: 70, code: 'Z05', label: 'Test zone 5' }, revisions: [], rows: [], shapes: { rows: 0, pieces: 0 } })
  })

  it('plates only (PL / PLT, CPP-D-09), thickness from the profile, natural mark order; shapes counted per mark, not kept', async () => {
    const r = await build([
      row('T-P10', 'PL10*200', 4),
      row('T-P2', 'PLT12', 2, 'SM490'),
      row('T-P3', ' PL 8X100 ', 1, ' '),
      row('T-B1', 'H200X100X5.5X8', 2),
      row('T-S1', 'PIPE100X5', 5),
      row('T-S1', 'PIPE100X5', 1, 'SS400', 3, null, 31), // the same shape mark in a second upload: one shape mark, 6 pcs
      row('T-N1', null, 3),
      row('T-X1', 'PLATE?', 1), // starts with PL: a plate by the same rule as the NC reader, thickness unknown
    ]).svc.plates(7, 70)
    expect(r.rows).toEqual([
      { mark: 'T-P2', profile: 'PLT12', grade: 'SM490', thicknessMm: 12, qty: 2 },
      { mark: 'T-P3', profile: 'PL 8X100', grade: null, thicknessMm: 8, qty: 1 },
      { mark: 'T-P10', profile: 'PL10*200', grade: 'SS400', thicknessMm: 10, qty: 4 },
      { mark: 'T-X1', profile: 'PLATE?', grade: 'SS400', thicknessMm: null, qty: 1 },
    ])
    expect(r.shapes).toEqual({ rows: 3, pieces: 11 })
  })

  it('sub-zones: each has its own upload and revision; the same mark is added up over them, the first row keeps its grade', async () => {
    const A = { code: 'SZ-A', name: 'Sub A' }, B = { code: null, name: 'Sub B' }
    const r = await build([
      row('T-P1', 'PL10', 5, 'SS400', 2, A, 41),
      row('t-p 1', 'PL10', 3, 'SM490', 4, B, 42), // same mark, case and spaces differ
      row('T-P2', 'PL6', 7, 'SS400', 4, B, 42),
    ]).svc.plates(7, 70)
    expect(r.rows).toEqual([
      { mark: 'T-P1', profile: 'PL10', grade: 'SS400', thicknessMm: 10, qty: 8 },
      { mark: 'T-P2', profile: 'PL6', grade: 'SS400', thicknessMm: 6, qty: 7 },
    ])
    expect(r.revisions).toEqual([{ subZone: 'Sub B', revision: 4 }, { subZone: 'SZ-A', revision: 2 }])
  })

  it('separate mode: Main and Acc rows from two uploads of one zone are both current; both revisions are listed once each', async () => {
    const r = await build([row('T-P1', 'PL10', 2, 'SS400', 3, null, 51), row('T-P2', 'PL10', 1, 'SS400', 4, null, 52), row('T-P3', 'PL10', 1, 'SS400', 4, null, 52)]).svc.plates(7, 70)
    expect(r.revisions).toEqual([{ subZone: null, revision: 3 }, { subZone: null, revision: 4 }])
    expect(r.rows.map(x => [x.mark, x.qty])).toEqual([['T-P1', 2], ['T-P2', 1], ['T-P3', 1]])
  })

  it('a plate mark with no quantity (null / 0) is left out: it cannot be nested', async () => {
    const r = await build([row('T-P1', 'PL10', null), row('T-P2', 'PL10', 0), row('T-P3', 'PL10', 2)]).svc.plates(7, 70)
    expect(r.rows.map(x => x.mark)).toEqual(['T-P3'])
  })
})
