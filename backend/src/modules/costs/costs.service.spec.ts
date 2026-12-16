import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import { CostsService } from './costs.service'

function batchRow(over: Record<string, unknown> = {}) {
  return {
    id: 7, kind: 'ACTUAL', file_name: 'a.xlsx', checksum: 'x', status: 'STAGED', row_count: 1, error_count: 0,
    total_amount: 100, errors: [], create_uid: 1, create_date: new Date(), posted_uid: null, posted_at: null,
    reverted_uid: null, reverted_at: null,
    rows: [{ row: 2, period: '2026-11', project_id: 1, zone_id: null, element_id: 3, amount: 100, qty: null, uom: null, description: null, gl_account: null, source_doc: null, remark: null }],
    ...over,
  }
}

function makePrisma(batch: Record<string, unknown> | null, flipCount = 1) {
  const createMany = jest.fn().mockResolvedValue({ count: 1 })
  const updateMany = jest.fn().mockResolvedValue({ count: flipCount })
  const tx = { cost_import_batch: { updateMany }, cost_line: { createMany } }
  const prisma: any = {
    cost_import_batch: { findUnique: jest.fn().mockResolvedValue(batch), updateMany, count: jest.fn().mockResolvedValue(batch ? 1 : 0) },
    cost_version: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)),
  }
  return { prisma, createMany, updateMany }
}

describe('CostsService.post', () => {
  it('flips STAGED → POSTED and writes one line per parsed row', async () => {
    const { prisma, createMany, updateMany } = makePrisma(batchRow())
    await new CostsService(prisma).post(7, 5)
    expect(updateMany.mock.calls[0][0]).toMatchObject({ where: { id: 7, status: 'STAGED' }, data: { status: 'POSTED', posted_uid: 5 } })
    expect(createMany.mock.calls[0][0].data).toEqual([expect.objectContaining({ batch_id: 7, project_id: 1, element_id: 3, amount: 100, period: '2026-11' })])
  })

  it('refuses a batch with row errors', async () => {
    const { prisma, createMany } = makePrisma(batchRow({ error_count: 2 }))
    await expect(new CostsService(prisma).post(7, 5)).rejects.toBeInstanceOf(BadRequestException)
    expect(createMany).not.toHaveBeenCalled()
  })

  it('refuses a batch that is not STAGED', async () => {
    const { prisma } = makePrisma(batchRow({ status: 'POSTED' }))
    await expect(new CostsService(prisma).post(7, 5)).rejects.toBeInstanceOf(ConflictException)
  })

  it('a second concurrent post writes no lines', async () => {
    const { prisma, createMany } = makePrisma(batchRow(), 0)
    await expect(new CostsService(prisma).post(7, 5)).rejects.toBeInstanceOf(ConflictException)
    expect(createMany).not.toHaveBeenCalled()
  })

  it('404 for an unknown batch', async () => {
    const { prisma } = makePrisma(null)
    await expect(new CostsService(prisma).post(7, 5)).rejects.toBeInstanceOf(NotFoundException)
  })
})

describe('CostsService.revert', () => {
  it('conflict when already reverted, 404 when missing', async () => {
    const reverted = makePrisma(batchRow({ status: 'REVERTED' }), 0)
    await expect(new CostsService(reverted.prisma).revert(7, 5)).rejects.toBeInstanceOf(ConflictException)
    const missing = makePrisma(null, 0)
    await expect(new CostsService(missing.prisma).revert(7, 5)).rejects.toBeInstanceOf(NotFoundException)
  })
})

describe('CostsService.projects', () => {
  it('splits revenue from cost, computes margin vs budget revenue and THB/kg', async () => {
    const prisma: any = {
      cost_line: {
        groupBy: jest.fn().mockResolvedValue([
          { batch_id: 1, project_id: 1, element_id: 3, _sum: { amount: 800 } }, // BUDGET cost
          { batch_id: 1, project_id: 1, element_id: 9, _sum: { amount: 1000 } }, // BUDGET revenue
          { batch_id: 2, project_id: 1, element_id: 3, _sum: { amount: 900 } }, // ACTUAL cost
        ]),
      },
      cost_import_batch: { findMany: jest.fn().mockResolvedValue([
        { id: 1, kind: 'BUDGET', posted_at: new Date('2026-11-01') },
        { id: 2, kind: 'ACTUAL', posted_at: new Date('2026-11-30') },
      ]) },
      cost_element: { findMany: jest.fn().mockResolvedValue([
        { id: 3, code: 'MAT-STL', category: 'MATERIAL' }, { id: 9, code: 'REV-CTR', category: 'REVENUE' },
      ]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: 1, project_code: '0X202', name: 'P', state: 'active' }]) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([{ qty: 2, weight_kg: 25, dispatch: { project_id: 1 } }]) },
      cost_version: { findMany: jest.fn().mockResolvedValue([]) },
    }
    const [row] = await new CostsService(prisma).projects()
    expect(row).toMatchObject({
      project_code: '0X202', budget_cost: 800, actual_cost: 900, variance: 100, budget_used_pct: 112.5,
      contract_value: 1000, margin: 100, margin_pct: 10, weight_kg: 50, actual_thb_per_kg: 18, budget_thb_per_kg: 16,
    })
  })
})

// ── Cost versions (T3) ───────────────────────────────────────────────────

const ELEMENTS = [
  { id: 1, code: 'MAT-PLT', name: 'plate', category: 'MATERIAL' },
  { id: 2, code: 'MAT-STL', name: 'steel', category: 'MATERIAL' },
  { id: 9, code: 'REV-CTR', name: 'rev', category: 'REVENUE' },
]
const BATCHES = [
  { id: 1, kind: 'BUDGET', posted_at: new Date('2026-11-01') },
  { id: 2, kind: 'BUDGET', posted_at: new Date('2026-12-01') }, // newer budget upload
  { id: 3, kind: 'ACTUAL', posted_at: new Date('2026-11-30') },
]
const v1Row = (over: Record<string, unknown>) => ({
  id: 1, project_id: 1, code: 'V1', status: 'FROZEN', batch_id: 1, total_amount: 23597094.45, note: null, create_uid: 5, create_date: new Date('2026-12-16'), ...over,
})

/** cost_version.findMany answers with `versions` filtered like Prisma would (project_id / batch_id). */
function versionsPrisma(opts: { versions?: ReturnType<typeof v1Row>[]; groups?: unknown[]; batches?: unknown[]; links?: unknown[]; lines?: unknown[] } = {}) {
  const versions = opts.versions ?? []
  const match = (w: any) => versions
    .filter(v => (w.project_id === undefined || (typeof w.project_id === 'object' ? w.project_id.in.includes(v.project_id) : w.project_id === v.project_id))
      && (w.batch_id === undefined || w.batch_id === v.batch_id))
    .sort((a, b) => b.id - a.id)
  const create = jest.fn(({ data }: any) => Promise.resolve({ id: 99, create_date: new Date(), ...data }))
  const prisma: any = {
    project: {
      findUnique: jest.fn().mockResolvedValue({ id: 1, project_code: '0X225', name: 'P', state: 'active' }),
      findMany: jest.fn().mockResolvedValue([{ id: 1, project_code: '0X225', name: 'P', state: 'active' }]),
    },
    cost_line: {
      groupBy: jest.fn(({ by }: any) => Promise.resolve(by.includes('batch_id') ? opts.groups ?? [
        { batch_id: 1, project_id: 1, element_id: 2, _sum: { amount: 23597094.45 } },
        { batch_id: 1, project_id: 1, element_id: 9, _sum: { amount: 25250000 } },
        { batch_id: 2, project_id: 1, element_id: 2, _sum: { amount: 30000000 } },
      ] : [])),
      findMany: jest.fn().mockResolvedValue(opts.lines ?? []),
    },
    cost_import_batch: {
      findMany: jest.fn().mockResolvedValue(opts.batches ?? BATCHES),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn().mockResolvedValue({ id: 1, total_amount: 0, rows: [] }),
    },
    cost_element: { findMany: jest.fn().mockResolvedValue(ELEMENTS) },
    cost_version: { findMany: jest.fn(({ where }: any) => Promise.resolve(match(where))), create },
    bom_assembly: { findMany: jest.fn().mockResolvedValue([]) },
    bom_assembly_part: { findMany: jest.fn().mockResolvedValue(opts.links ?? []) },
    project_zone: { findMany: jest.fn().mockResolvedValue([{ id: 7, code: 'Z1', label: 'Zone 1' }]) },
    material_usage: { findMany: jest.fn().mockResolvedValue([]) },
  }
  return { prisma, create }
}

describe('CostsService.freezeV1 / unfreezeV1', () => {
  it('400 when the project has no posted BUDGET', async () => {
    const { prisma, create } = versionsPrisma({ batches: [BATCHES[2]], groups: [{ batch_id: 3, project_id: 1, element_id: 2, _sum: { amount: 5 } }] })
    await expect(new CostsService(prisma).freezeV1('0X225', undefined, 5)).rejects.toBeInstanceOf(BadRequestException)
    expect(create).not.toHaveBeenCalled()
  })

  it('stores the counting batch and the cost total without revenue', async () => {
    const { prisma, create } = versionsPrisma({ batches: [BATCHES[0], BATCHES[2]] })
    const row = await new CostsService(prisma).freezeV1('0X225', ' cost sheet ', 5)
    expect(create.mock.calls[0][0].data).toEqual({ project_id: 1, code: 'V1', status: 'FROZEN', batch_id: 1, total_amount: 23597094.45, note: 'cost sheet', create_uid: 5 })
    expect(row.total_amount).toBe(23597094.45)
  })

  it('409 when already FROZEN', async () => {
    const { prisma } = versionsPrisma({ versions: [v1Row({})] })
    await expect(new CostsService(prisma).freezeV1('0X225', undefined, 5)).rejects.toBeInstanceOf(ConflictException)
  })

  it('can freeze again after an unfreeze (latest row OPEN)', async () => {
    const { prisma, create } = versionsPrisma({ versions: [v1Row({}), v1Row({ id: 2, status: 'OPEN', batch_id: null })] })
    await new CostsService(prisma).freezeV1('0X225', undefined, 5)
    expect(create.mock.calls[0][0].data).toMatchObject({ status: 'FROZEN', batch_id: 2 }) // newest budget now
  })

  it('unfreeze needs a note', async () => {
    const { prisma, create } = versionsPrisma({ versions: [v1Row({})] })
    await expect(new CostsService(prisma).unfreezeV1('0X225', '  ', 5)).rejects.toBeInstanceOf(BadRequestException)
    expect(create).not.toHaveBeenCalled()
  })

  it('unfreeze when not FROZEN → 409', async () => {
    const { prisma } = versionsPrisma({ versions: [v1Row({ status: 'OPEN', batch_id: null })] })
    await expect(new CostsService(prisma).unfreezeV1('0X225', 'reason', 5)).rejects.toBeInstanceOf(ConflictException)
    const none = versionsPrisma()
    await expect(new CostsService(none.prisma).unfreezeV1('0X225', 'reason', 5)).rejects.toBeInstanceOf(ConflictException)
  })

  it('unfreeze inserts an OPEN row', async () => {
    const { prisma, create } = versionsPrisma({ versions: [v1Row({})] })
    await new CostsService(prisma).unfreezeV1('0X225', 'scope change', 5)
    expect(create.mock.calls[0][0].data).toMatchObject({ status: 'OPEN', batch_id: null, note: 'scope change' })
  })
})

describe('CostsService.revert with a frozen V1', () => {
  it('409 when the batch is pinned by the current FROZEN V1', async () => {
    const { prisma } = versionsPrisma({ versions: [v1Row({})] })
    await expect(new CostsService(prisma).revert(1, 5)).rejects.toBeInstanceOf(ConflictException)
    expect(prisma.cost_import_batch.updateMany).not.toHaveBeenCalled()
  })

  it('reverts as before when unpinned, or pinned only by an older (unfrozen) row', async () => {
    const free = versionsPrisma({ versions: [v1Row({ batch_id: 2 })] })
    await new CostsService(free.prisma).revert(1, 5)
    expect(free.prisma.cost_import_batch.updateMany).toHaveBeenCalled()
    const old = versionsPrisma({ versions: [v1Row({}), v1Row({ id: 2, status: 'OPEN', batch_id: null })] })
    await new CostsService(old.prisma).revert(1, 5)
    expect(old.prisma.cost_import_batch.updateMany).toHaveBeenCalled()
  })
})

describe('CostsService.projects with a frozen V1', () => {
  it('a newer BUDGET upload does not change budget_cost after freeze', async () => {
    const unfrozen = versionsPrisma()
    expect((await new CostsService(unfrozen.prisma).projects())[0].budget_cost).toBe(30000000)
    const frozen = versionsPrisma({ versions: [v1Row({})] })
    expect((await new CostsService(frozen.prisma).projects())[0].budget_cost).toBe(23597094.45)
  })
})

describe('CostsService.versions — BOM plate query', () => {
  const link = (over: Record<string, unknown>) => ({
    qty: 2, assembly: { qty: 3, dispatch: { zone_id: 7 } }, part: { id: 1, part_mark: 'A1-P1', profile: 'PL10', weight_kg: 5 }, ...over,
  })

  it('filters ACTIVE real-BOM plate parts in the query; PX and non-PL dropped; weight × asm qty × link qty once', async () => {
    const { prisma } = versionsPrisma({
      batches: [BATCHES[0]], groups: [{ batch_id: 1, project_id: 1, element_id: 1, _sum: { amount: 20000 } }],
      lines: [{ batch_id: 1, element_id: 1, qty: 1000, uom: 'kg', amount: 20000 }],
      links: [
        link({}), // 3 × 2 × 5 = 30
        link({ part: { id: 2, part_mark: 'A1-PX1', profile: 'PL10', weight_kg: 99 } }),
        link({ part: { id: 3, part_mark: 'A1-P3', profile: 'H200', weight_kg: 99 } }),
      ],
    })
    const out = await new CostsService(prisma).versions('0X225', 5)
    expect(prisma.bom_assembly_part.findMany.mock.calls[0][0].where).toEqual({
      assembly: { status: 'ACTIVE', dispatch: { project_id: 1, source: 'BOM_UPLOAD' } }, // BIM_PLACEHOLDER / PRE_SHOP dispatches excluded
      part: { status: 'ACTIVE', profile: { startsWith: 'PL', mode: 'insensitive' } },
    })
    expect(out.plate).toMatchObject({ bom_net_kg: 30, bom_parts: 1, v1_kg: 1000, price_thb_per_kg: 20 })
    expect(out.v1).toMatchObject({ status: 'OPEN', batch_id: 1, total_amount: 20000, history: [] })
    expect(out.by_element[0]).toMatchObject({ code: 'MAT-PLT', v3_source: 'BOM' })
  })

  it('v1 NONE without budget; FROZEN shows the stored row', async () => {
    const none = versionsPrisma({ batches: [BATCHES[2]], groups: [{ batch_id: 3, project_id: 1, element_id: 2, _sum: { amount: 5 } }] })
    expect((await new CostsService(none.prisma).versions('0X225')).v1.status).toBe('NONE')
    const frozen = versionsPrisma({ versions: [v1Row({})] })
    const out = await new CostsService(frozen.prisma).versions('0X225')
    expect(out.v1).toMatchObject({ status: 'FROZEN', batch_id: 1, total_amount: 23597094.45, frozen_by: 5 })
    expect(out.v1.history).toHaveLength(1)
  })

  it('FROZEN reports the frozen batch; pin_lost when it no longer counts', async () => {
    // pinned batch 1 is gone from the posted batches (reverted) → counting BUDGET is batch 2
    const lost = versionsPrisma({
      versions: [v1Row({ batch_id: 1 })], batches: [BATCHES[1]],
      groups: [{ batch_id: 2, project_id: 1, element_id: 2, _sum: { amount: 30000000 } }],
    })
    expect((await new CostsService(lost.prisma).versions('0X225')).v1).toMatchObject({ status: 'FROZEN', batch_id: 1, pin_lost: true })
    const same = versionsPrisma({ versions: [v1Row({ batch_id: 1 })] })
    expect((await new CostsService(same.prisma).versions('0X225')).v1).toMatchObject({ status: 'FROZEN', batch_id: 1, pin_lost: false })
    const open = versionsPrisma({ batches: [BATCHES[0]] })
    expect((await new CostsService(open.prisma).versions('0X225')).v1).toMatchObject({ status: 'OPEN', pin_lost: false })
  })
})

describe('CostsService.projectDetail — plate price batch', () => {
  it('uses the same BUDGET batch as the rollup (latest posted_at, not max id)', async () => {
    const { prisma } = versionsPrisma({
      batches: [{ id: 5, kind: 'BUDGET', posted_at: new Date('2026-12-01') }, { id: 6, kind: 'BUDGET', posted_at: new Date('2026-11-01') }],
      groups: [{ batch_id: 5, project_id: 1, element_id: 1, _sum: { amount: 100 } }, { batch_id: 6, project_id: 1, element_id: 1, _sum: { amount: 999 } }],
    })
    prisma.production_output = { findMany: jest.fn().mockResolvedValue([]) }
    await new CostsService(prisma).projectDetail('0X225')
    const plateQuery = prisma.cost_line.findMany.mock.calls.find((c: any[]) => c[0].where.element)
    expect(plateQuery[0].where).toMatchObject({ project_id: 1, batch_id: 5 })
  })
})
