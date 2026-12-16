import { BadRequestException, ConflictException } from '@nestjs/common'
import { RolesService } from './roles.service'

const part = (part_mark: string, profile: string, length_mm: number, qty = 1) => ({ qty, part: { part_mark, profile, length_mm } })
const BH = [part('w1', 'PL8*300', 4000), part('f1', 'PL12*150', 4000), part('f2', 'PL12*150', 3990), part('s1', 'PL10*100', 300, 4)]

function makePrisma() {
  const prisma: any = {
    project_zone: { findFirst: jest.fn(async () => ({ id: 2, code: 'Z2', label: 'Zone 2' })) },
    bom_assembly: { findMany: jest.fn(async () => [
      { id: 10, assembly_mark: 'CA1-1', name: null, qty: 2, assembly_parts: BH },
      { id: 11, assembly_mark: 'TR1', name: null, qty: 1, assembly_parts: [part('p9', 'PL6*80', 200)] },
    ]) },
    pp_part_role: { findMany: jest.fn(async () => []), create: jest.fn(async () => ({ id: 1 })), update: jest.fn(async () => ({})) },
    pp_kit_issue: { findMany: jest.fn(async () => []) },
    cutting_plan_change: { createMany: jest.fn(async ({ data }: any) => ({ count: data.length })) },
    $queryRaw: jest.fn(async () => []),
  }
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma))
  return prisma
}

describe('RolesService', () => {
  let prisma: any
  let svc: RolesService
  beforeEach(() => { prisma = makePrisma(); svc = new RolesService(prisma) })

  it('list: suggestions + stored roles + locked flag; reads both BOM_UPLOAD and PRE_SHOP assemblies of the zone', async () => {
    prisma.pp_part_role.findMany.mockResolvedValue([{ id: 1, assembly_mark: 'ca1-1', part_mark: 'W1', role: 'WEB', source: 'AUTO', write_date: null }])
    prisma.pp_kit_issue.findMany.mockResolvedValue([{ assembly_mark: 'CA1-1' }])
    const r = await svc.list(1, 2)
    expect(prisma.bom_assembly.findMany.mock.calls[0][0].where).toEqual({ status: 'ACTIVE', dispatch: { project_id: 1, zone_id: 2, source: { in: ['BOM_UPLOAD', 'PRE_SHOP'] } } })
    const ca = r.assemblies[0]
    expect(ca).toMatchObject({ assembly_mark: 'CA1-1', confidence: 'high', locked: true, confirmed: true, has_bu: true })
    expect(ca.parts.map(p => [p.part_mark, p.suggested_role, p.role])).toEqual([['w1', 'WEB', 'WEB'], ['f1', 'FLANGE', null], ['f2', 'FLANGE', null], ['s1', 'FIT', null]])
    expect(r.assemblies[1]).toMatchObject({ confidence: 'none', locked: false })
    expect(r.counts).toEqual({ assemblies: 2, high: 1, confirmed: 1, with_bu: 1 })
  })

  it('put accept_suggestions stores the high-confidence roles (AUTO) under the kit lock, with history', async () => {
    const r = await svc.put({ project_id: 1, zone_id: 2, accept_suggestions: true }, 7)
    expect(prisma.$queryRaw).toHaveBeenCalled()
    expect(r).toEqual({ changed: 4, created: 4, updated: 0 })
    expect(prisma.pp_part_role.create.mock.calls.map((c: any) => [c[0].data.part_mark, c[0].data.role, c[0].data.source])).toEqual([
      ['w1', 'WEB', 'AUTO'], ['f1', 'FLANGE', 'AUTO'], ['f2', 'FLANGE', 'AUTO'], ['s1', 'FIT', 'AUTO'],
    ])
    expect(prisma.cutting_plan_change.createMany.mock.calls[0][0].data).toHaveLength(4)
  })

  it('put a manual change updates the stored row (marks compared with markKey)', async () => {
    prisma.pp_part_role.findMany.mockResolvedValue([{ id: 5, assembly_mark: 'CA1-1', part_mark: 'f2', role: 'FLANGE', source: 'AUTO' }])
    const r = await svc.put({ project_id: 1, zone_id: 2, items: [{ assembly_mark: 'ca1-1 ', part_mark: 'F2', role: 'FIT' }] }, 7)
    expect(r).toEqual({ changed: 1, created: 0, updated: 1 })
    expect(prisma.pp_part_role.update).toHaveBeenCalledWith({ where: { id: 5 }, data: { role: 'FIT', source: 'MANUAL', write_uid: 7 } })
  })

  it('409 when a role of an assembly with a non-void Kit-BU would change; unchanged roles pass', async () => {
    prisma.pp_part_role.findMany.mockResolvedValue([{ id: 5, assembly_mark: 'CA1-1', part_mark: 'w1', role: 'WEB', source: 'AUTO' }])
    prisma.pp_kit_issue.findMany.mockResolvedValue([{ assembly_mark: 'CA1-1' }])
    await expect(svc.put({ project_id: 1, zone_id: 2, items: [{ assembly_mark: 'CA1-1', part_mark: 'w1', role: 'FIT' }] }, 7)).rejects.toBeInstanceOf(ConflictException)
    await expect(svc.put({ project_id: 1, zone_id: 2, items: [{ assembly_mark: 'CA1-1', part_mark: 'w1', role: 'WEB' }] }, 7)).resolves.toEqual({ changed: 0, created: 0, updated: 0 })
    expect(prisma.pp_part_role.update).not.toHaveBeenCalled()
  })

  it('409 when a non-void Kit-FIT exists for the assembly; a VOID Kit-FIT does not lock it', async () => {
    const issues = [{ assembly_mark: 'CA1-1', stage: 'FIT', status: 'VOID' }]
    prisma.pp_kit_issue.findMany.mockImplementation(async ({ where }: any) =>
      issues.filter(i => i.status === where.status && (where.stage == null || i.stage === where.stage)).map(i => ({ assembly_mark: i.assembly_mark })))
    prisma.pp_part_role.findMany.mockResolvedValue([{ id: 5, assembly_mark: 'CA1-1', part_mark: 'w1', role: 'WEB', source: 'AUTO' }])
    const change = { project_id: 1, zone_id: 2, items: [{ assembly_mark: 'CA1-1', part_mark: 'w1', role: 'FIT' as const }] }
    await expect(svc.put(change, 7)).resolves.toEqual({ changed: 1, created: 0, updated: 1 })
    issues[0].status = 'ISSUED'
    await expect(svc.put(change, 7)).rejects.toThrow('a Kit-BU / Kit-FIT has been issued')
    expect((await svc.list(1, 2)).assemblies[0].locked).toBe(true)
  })

  it('400 for a mark that is not in the zone / not a part of the assembly', async () => {
    await expect(svc.put({ project_id: 1, zone_id: 2, items: [{ assembly_mark: 'XX', part_mark: 'w1', role: 'WEB' }] }, 7)).rejects.toBeInstanceOf(BadRequestException)
    await expect(svc.put({ project_id: 1, zone_id: 2, items: [{ assembly_mark: 'CA1-1', part_mark: 'zz', role: 'WEB' }] }, 7)).rejects.toBeInstanceOf(BadRequestException)
  })
})
