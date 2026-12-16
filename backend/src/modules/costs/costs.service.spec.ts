import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import * as XLSX from 'xlsx'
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

function makePrisma(batch: Record<string, unknown> | null, flipCount = 1, retired: { code: string }[] = []) {
  const createMany = jest.fn().mockResolvedValue({ count: 1 })
  const updateMany = jest.fn().mockResolvedValue({ count: flipCount })
  const tx = { cost_import_batch: { updateMany }, cost_line: { createMany }, cost_element: { findMany: jest.fn().mockResolvedValue(retired) } }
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

  it('writes sub_code; refuses a batch staged against a retired element (re-upload)', async () => {
    const ok = makePrisma(batchRow({ rows: [{ ...batchRow().rows[0], sub_code: 'BIF' }] }))
    await new CostsService(ok.prisma).post(7, 5)
    expect(ok.createMany.mock.calls[0][0].data[0]).toMatchObject({ sub_code: 'BIF' })
    const old = makePrisma(batchRow(), 1, [{ code: 'MAT-STL' }])
    await expect(new CostsService(old.prisma).post(7, 5)).rejects.toThrow(/MAT-STL/)
    expect(old.createMany).not.toHaveBeenCalled()
  })

  it('refuses a batch staged before the migration (gl_account "ACC.…") and asks to re-stage', async () => {
    const stale = makePrisma(batchRow({ rows: [{ ...batchRow().rows[0], gl_account: 'ACC.56521' }] }))
    await expect(new CostsService(stale.prisma).post(7, 5)).rejects.toThrow(/stage ไฟล์ใหม่/)
    expect(stale.createMany).not.toHaveBeenCalled()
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
  it('splits revenue from cost, computes budget/actual margin, coverage and THB/kg', async () => {
    const prisma: any = {
      cost_line: {
        groupBy: jest.fn(({ by }: any) => Promise.resolve(by.includes('batch_id') ? [
          { batch_id: 1, project_id: 1, element_id: 3, _sum: { amount: 800 } }, // BUDGET cost
          { batch_id: 1, project_id: 1, element_id: 9, _sum: { amount: 1000 } }, // BUDGET revenue
          { batch_id: 2, project_id: 1, element_id: 3, _sum: { amount: 900 } }, // ACTUAL cost
        ] : [{ project_id: 1, element_id: 3, period: '2026-11', _sum: { amount: 900 } }])),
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
      contract_value: 1000, budget_margin: 200, budget_margin_pct: 20, actual_margin: 100, purchase_cost: 0, known_cost: 900,
      weight_kg: 50, actual_thb_per_kg: 18, budget_thb_per_kg: 16,
    })
    expect(row.coverage).toMatchObject({ budget_actual_elements: 1, budget_purchase_only_elements: 0, complete: true, actual_periods: ['2026-11'], missing: [] })
    expect(row).not.toHaveProperty('margin')
  })
})

// ── Cost versions (T3) ───────────────────────────────────────────────────

const ELEMENTS = [
  { id: 1, code: '56515', name: 'plate', category: 'MATERIAL' },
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
    cost_group: { findMany: jest.fn().mockResolvedValue([]) },
    cost_element_sub: { findMany: jest.fn().mockResolvedValue([]) },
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
    expect(out.by_element[0]).toMatchObject({ code: '56515', v3_source: 'BOM' })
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

describe('CostsService.projectDetail — groups and sub-codes', () => {
  it('by_element carries group / rollup / pending / subs; by_group splits BIF into the plant group', async () => {
    const { prisma } = versionsPrisma({
      batches: [{ id: 1, kind: 'BUDGET', posted_at: new Date('2026-11-01') }],
      groups: [
        { batch_id: 1, project_id: 1, element_id: 7, sub_code: 'BOF', _sum: { amount: 3264092.49 } },
        { batch_id: 1, project_id: 1, element_id: 7, sub_code: 'BIF', _sum: { amount: 396358.48 } },
        { batch_id: 1, project_id: 1, element_id: 8, sub_code: null, _sum: { amount: 50 } },
      ],
    })
    prisma.cost_element.findMany = jest.fn().mockResolvedValue([
      { id: 7, code: '67212', name: 'Fabrication Service', category: 'SUBCON', is_erection: false, group_code: 'SUB-FAB', pending: false },
      { id: 8, code: 'LAB-OUT', name: 'outsource', category: 'LABOR', is_erection: false, group_code: 'LAB-OUT', pending: true },
    ])
    prisma.cost_group.findMany = jest.fn().mockResolvedValue([
      { code: 'LAB-OUT', name: 'ค่าแรง outsource', rollup: 'PLANT', seq: 75 },
      { code: 'PLT-BIF', name: 'ผลิตภายในโรงงานบางปะกง (BIF)', rollup: 'PLANT', seq: 125 },
      { code: 'SUB-FAB', name: 'จ้างเหมาผลิตภายนอก', rollup: 'SUBCON', seq: 130 },
    ])
    prisma.cost_element_sub.findMany = jest.fn().mockResolvedValue([
      { element_id: 7, code: 'BOF', name: 'BOF', group_code: null }, { element_id: 7, code: 'BIF', name: 'BIF', group_code: 'PLT-BIF' },
    ])
    prisma.production_output = { findMany: jest.fn().mockResolvedValue([]) }
    const out = await new CostsService(prisma).projectDetail('0X225')
    expect(out.by_element.find(r => r.code === '67212')).toMatchObject({
      group_code: 'SUB-FAB', group_name: 'จ้างเหมาผลิตภายนอก', rollup: 'SUBCON', pending: false, budget: 3660450.97,
      subs: [
        { sub_code: 'BOF', name: 'BOF', group_code: 'SUB-FAB', estimate: 0, budget: 3264092.49, actual: 0, purchase: 0 },
        { sub_code: 'BIF', name: 'BIF', group_code: 'PLT-BIF', estimate: 0, budget: 396358.48, actual: 0, purchase: 0 },
      ],
    })
    expect(out.by_element.find(r => r.code === 'LAB-OUT')).toMatchObject({ pending: true, rollup: 'PLANT', subs: [] })
    expect(out.by_group.map(g => [g.group_code, g.rollup, g.budget])).toEqual([
      ['LAB-OUT', 'PLANT', 50], ['PLT-BIF', 'PLANT', 396358.48], ['SUB-FAB', 'SUBCON', 3264092.49],
    ])
    const subQuery = prisma.cost_line.groupBy.mock.calls.find((c: any[]) => c[0].by.includes('sub_code'))
    expect(subQuery[0].where).toEqual({ project_id: 1, batch_id: { in: [1] } })
  })
})

// ── PURCHASE (Material Progress PO value) stays out of V4 / by-period / allocation ──

describe('PURCHASE batches', () => {
  const PURCHASE_BATCHES = [
    ...BATCHES.filter(b => b.id !== 2),
    { id: 4, kind: 'PURCHASE', posted_at: new Date('2026-12-10') },
    { id: 5, kind: 'PURCHASE', posted_at: new Date('2026-12-01') }, // older import, replaced by batch 4
  ]

  it('versions(): totals and element rows identical with and without a PURCHASE batch', async () => {
    const base = {
      batches: BATCHES.filter(b => b.id !== 2),
      groups: [
        { batch_id: 1, project_id: 1, element_id: 2, _sum: { amount: 23597094.45 } },
        { batch_id: 1, project_id: 1, element_id: 9, _sum: { amount: 25250000 } },
        { batch_id: 3, project_id: 1, element_id: 2, _sum: { amount: 515343.74 } },
      ],
      lines: [
        { batch_id: 1, element_id: 2, qty: null, uom: null, amount: 23597094.45 },
        { batch_id: 1, element_id: 9, qty: null, uom: null, amount: 25250000 },
        { batch_id: 3, element_id: 2, qty: null, uom: null, amount: 515343.74 },
      ],
    }
    const without = await new CostsService(versionsPrisma(base).prisma).versions('0X225')
    const withPo = await new CostsService(versionsPrisma({
      batches: PURCHASE_BATCHES,
      groups: [...base.groups, { batch_id: 4, project_id: 1, element_id: 2, _sum: { amount: 10487348.1 } }],
      lines: [...base.lines, { batch_id: 4, element_id: 2, qty: 600000, uom: 'kg', amount: 10487348.1 }],
    }).prisma).versions('0X225')
    expect(withPo.totals).toEqual(without.totals)
    expect(withPo.by_element).toEqual(without.by_element)
    expect(withPo.totals).toMatchObject({ v1: 23597094.45, v4: 515343.74 })
  })

  it('projectDetail(): PURCHASE in summary/by_element only — never in actual_by_period, output or actual cost; labour groups', async () => {
    const els = [
      { id: 2, code: 'MAT-STL', name: 'steel', category: 'MATERIAL', is_erection: false },
      { id: 4, code: 'LAB-OUT', name: 'outsource', category: 'LABOR', is_erection: false },
      { id: 9, code: 'REV-CTR', name: 'rev', category: 'REVENUE', is_erection: false },
    ]
    // cost lines of posted batches; groupBy answers like Prisma would for the where/by the service sends
    const raw = [
      { batch_id: 1, project_id: 1, element_id: 2, zone_id: null, period: '2026-10', amount: 23597094.45 },
      { batch_id: 1, project_id: 1, element_id: 9, zone_id: null, period: '2026-10', amount: 25250000 },
      { batch_id: 3, project_id: 1, element_id: 4, zone_id: null, period: '2026-11', amount: 740268 },
      { batch_id: 4, project_id: 1, element_id: 2, zone_id: null, period: '2026-12', amount: 10487348.1 },
      { batch_id: 5, project_id: 1, element_id: 2, zone_id: null, period: '2026-09', amount: 1 },
    ]
    const groupBy = jest.fn(({ by, where }: any) => {
      const rows = raw.filter(r => (where.project_id === undefined || where.project_id === r.project_id)
        && (where.batch_id?.in === undefined || where.batch_id.in.includes(r.batch_id))
        && (where.element_id?.notIn === undefined || !where.element_id.notIn.includes(r.element_id)))
      const out = new Map<string, any>()
      for (const r of rows) {
        const key = by.map((k: string) => (r as any)[k]).join('|')
        if (!out.has(key)) out.set(key, { ...Object.fromEntries(by.map((k: string) => [k, (r as any)[k]])), _sum: { amount: 0 } })
        out.get(key)._sum.amount += r.amount
      }
      return Promise.resolve([...out.values()])
    })
    const { prisma } = versionsPrisma({ batches: PURCHASE_BATCHES })
    prisma.cost_line.groupBy = groupBy
    prisma.cost_element.findMany = jest.fn().mockResolvedValue(els)
    prisma.production_output = { findMany: jest.fn().mockResolvedValue([]) }
    const out = await new CostsService(prisma).projectDetail('0X225')
    expect(out.actual_by_period).toEqual([{ period: '2026-11', actual: 740268 }])
    expect(out.output.by_period.map(p => [p.period, p.actual])).toEqual([['2026-11', 740268]])
    expect(out.summary).toMatchObject({
      actual_cost: 740268, purchase_cost: 10487348.1, known_cost: 11227616.1, budget_margin: 1652905.55, actual_margin: null,
    })
    expect(out.summary.coverage).toMatchObject({ budget_elements: 1, purchase_only_elements: 1, budget_actual_elements: 0, budget_purchase_only_elements: 1, missing: [], actual_periods: ['2026-11'], complete: false })
    expect(out.by_element.find(r => r.code === 'MAT-STL')).toMatchObject({ actual: 0, purchase: 10487348.1, variance: -23597094.45, actual_periods: [] })
    expect(out.by_element.find(r => r.code === 'LAB-OUT')).toMatchObject({ actual: 740268, purchase: 0, actual_periods: ['2026-11'] })
    expect(out.labour).toEqual([
      { group: 'EMPLOYEE', budget: 0, actual: 0 },
      { group: 'OUTSOURCE', budget: 0, actual: 740268 },
      { group: 'SUBCONTRACT', budget: 0, actual: 0 },
    ])
  })
})

describe('CostsService.stageMaterialProgress', () => {
  const mpBook = (project: string, amounts: number[]) => {
    const rows: unknown[][] = [['SC Materials Progress'], ['Project:', project], [], [null, 'Lot', 'Descriptions'], []]
    rows[4][3] = 'Materials'
    const cat = Array(18).fill(null); cat[0] = 'B'; cat[1] = 'Steel Accessory'; cat[16] = amounts.reduce((a, b) => a + b, 0)
    rows.push(cat)
    for (const a of amounts) { const l = Array(18).fill(null); l[3] = 'Bolt'; l[10] = new Date(2026, 8, 30, 12); l[16] = a; rows.push(l) }
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), '1')
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellDates: true }) as Buffer
  }
  function mpPrisma(project: unknown, duplicate: unknown = null) {
    const create = jest.fn(({ data }: any) => Promise.resolve({
      id: 11, kind: data.kind, file_name: data.file_name, status: 'STAGED', row_count: data.row_count, error_count: data.error_count,
      total_amount: data.total_amount, create_uid: data.create_uid, create_date: new Date(), posted_uid: null, posted_at: null, reverted_uid: null, reverted_at: null,
    }))
    const prisma: any = {
      project: { findFirst: jest.fn().mockResolvedValue(project) },
      cost_element: { findMany: jest.fn().mockResolvedValue([{ id: 5, code: '56521' }]) },
      cost_import_batch: { findFirst: jest.fn().mockResolvedValue(duplicate), create },
    }
    return { prisma, create }
  }
  const file = (name: string, buffer: Buffer) => ({ originalname: name, buffer })

  it('unknown project → 404, nothing staged', async () => {
    const { prisma, create } = mpPrisma(null)
    await expect(new CostsService(prisma).stageMaterialProgress(file('mp.xlsx', mpBook('0X225', [10])), '0X999', 1))
      .rejects.toBeInstanceOf(NotFoundException)
    expect(create).not.toHaveBeenCalled()
  })

  it('happy path stages PURCHASE rows with ids resolved', async () => {
    const { prisma, create } = mpPrisma({ id: 1, project_code: '0X225' })
    const out = await new CostsService(prisma).stageMaterialProgress(file('Material Progress 0X225.xlsx', mpBook('0X225', [10, 20.5])), '0x225', 3)
    const data = create.mock.calls[0][0].data
    expect(data).toMatchObject({ kind: 'PURCHASE', row_count: 2, error_count: 0, total_amount: 30.5, create_uid: 3 })
    expect(data.rows).toEqual([
      expect.objectContaining({ project_id: 1, element_id: 5, element_code: '56521', sub_code: 'ACC', gl_account: '56521', amount: 10, period: '2026-09' }),
      expect.objectContaining({ project_id: 1, element_id: 5, amount: 20.5 }),
    ])
    expect(out).toMatchObject({ id: 11, duplicate_of: null, errors: [] })
  })

  it('parser blocking error (file is another project) → batch with errors, no rows, cannot be posted', async () => {
    const { prisma, create } = mpPrisma({ id: 1, project_code: '0X225' })
    const out = await new CostsService(prisma).stageMaterialProgress(file('Material Progress 0X224.xlsx', mpBook('0X224', [10])), '0X225', 3)
    expect(create.mock.calls[0][0].data).toMatchObject({ kind: 'PURCHASE', row_count: 0, rows: [] })
    expect(create.mock.calls[0][0].data.error_count).toBeGreaterThan(0)
    expect(out.errors[0].message).toContain('0X224')
    const { prisma: p2 } = makePrisma(batchRow({ kind: 'PURCHASE', error_count: 1, rows: [] }))
    await expect(new CostsService(p2).post(7, 5)).rejects.toBeInstanceOf(BadRequestException)
  })

  it('duplicate checksum is reported as duplicate_of', async () => {
    const { prisma } = mpPrisma({ id: 1, project_code: '0X225' }, { id: 4, status: 'POSTED' })
    const out = await new CostsService(prisma).stageMaterialProgress(file('mp 0X225.xlsx', mpBook('0X225', [10])), '0X225', 3)
    expect(out.duplicate_of).toEqual({ id: 4, status: 'POSTED' })
  })

  it('post() writes PURCHASE rows to cost_line like BUDGET', async () => {
    const { prisma, createMany } = makePrisma(batchRow({ kind: 'PURCHASE' }))
    await new CostsService(prisma).post(7, 5)
    expect(createMany).toHaveBeenCalledTimes(1)
  })
})

describe('CostsService.stageOracleBudget', () => {
  const HEAD = ['', 'Seq', 'Transaction Date', 'Source Type', 'Source Header Number', 'Org.', 'Cost Center', 'Work Center', 'Account Code', 'Activity Code',
    'Budget Code', 'Item code', 'Trans Description', 'Budget Amount', 'Actual Amount', 'Vendor Name', 'Quantity', 'Unit']
  const line = (src: string, acct: string, amt: number | null, bud: number | null = null) =>
    [null, '1', new Date(2026, 8, 30, 12), src, '100', null, '327', '679', acct, '0X225', null, null, 'item', bud, amt, null, null, null]
  const oBook = (rows: unknown[][]) => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[], [], [], [], [], [], HEAD, ...rows], { cellDates: true }), 'Budget Amount')
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellDates: true }) as Buffer
  }
  function oPrisma(project: unknown, duplicate: unknown = null) {
    const create = jest.fn(({ data }: any) => Promise.resolve({
      id: 12, kind: data.kind, file_name: data.file_name, status: 'STAGED', row_count: data.row_count, error_count: data.error_count,
      total_amount: data.total_amount, create_uid: data.create_uid, create_date: new Date(), posted_uid: null, posted_at: null, reverted_uid: null, reverted_at: null,
    }))
    const prisma: any = {
      project: { findFirst: jest.fn().mockResolvedValue(project) },
      cost_element: { findMany: jest.fn().mockResolvedValue([{ id: 5, code: '56524' }, { id: 6, code: '56515' }]) },
      cost_import_batch: { findFirst: jest.fn().mockResolvedValue(duplicate), create },
    }
    return { prisma, create }
  }
  const file = (buffer: Buffer) => ({ originalname: 'PR-PO-0X225.xlsx', buffer })
  const PO = '32.PO, EXPENSE', PR = '22.PR EXPENSE'

  it('unknown project → 404, nothing staged', async () => {
    const { prisma, create } = oPrisma(null)
    await expect(new CostsService(prisma).stageOracleBudget(file(oBook([line(PO, '56524', 10)])), '0X999', 1)).rejects.toBeInstanceOf(NotFoundException)
    expect(create).not.toHaveBeenCalled()
  })

  it('stages PO + PR as one PURCHASE batch and returns the summary', async () => {
    const { prisma, create } = oPrisma({ id: 1, project_code: '0X225' })
    const out = await new CostsService(prisma).stageOracleBudget(file(oBook([
      line(PO, '56524', 100.1), line(PR, '56515', 50.2), line('12.Budget,Exp', '56524', null, 999), line('91,GL Mnu & AR', '69337', 5),
    ])), '0x225', 3)
    const data = create.mock.calls[0][0].data
    expect(data).toMatchObject({ kind: 'PURCHASE', row_count: 2, error_count: 0, total_amount: 150.3, create_uid: 3 })
    expect(data.rows).toEqual([
      expect.objectContaining({ project_id: 1, element_id: 5, element_code: '56524', gl_account: '56524', doc_type: 'PO', source_doc: 'PO 100' }),
      expect.objectContaining({ project_id: 1, element_id: 6, element_code: '56515', doc_type: 'PR', remark: 'PR ยังไม่ออก PO' }),
    ])
    expect(out).toMatchObject({ id: 12, duplicate_of: null, errors: [], summary: { budget_total: 999, gl_skipped: 1, po_total: 100.1, pr_total: 50.2 } })
  })

  it('zero matching rows → batch with a blocking error and no rows; post() refuses it', async () => {
    const { prisma, create } = oPrisma({ id: 1, project_code: '0X226' })
    const out = await new CostsService(prisma).stageOracleBudget(file(oBook([line(PO, '56524', 10)])), '0X226', 3)
    expect(create.mock.calls[0][0].data).toMatchObject({ kind: 'PURCHASE', row_count: 0, rows: [] })
    expect(create.mock.calls[0][0].data.error_count).toBeGreaterThan(0)
    expect(out.errors[0].message).toContain('0X226')
    const { prisma: p2 } = makePrisma(batchRow({ kind: 'PURCHASE', error_count: 1, rows: [] }))
    await expect(new CostsService(p2).post(7, 5)).rejects.toBeInstanceOf(BadRequestException)
  })

  it('source_doc longer than 60 chars stages and posts (cut to VarChar(60))', async () => {
    const { prisma, create } = oPrisma({ id: 1, project_code: '0X225' })
    const longLine = line(PO, '56524', 10); longLine[4] = 'Z'.repeat(90)
    await new CostsService(prisma).stageOracleBudget(file(oBook([longLine])), '0X225', 3)
    const data = create.mock.calls[0][0].data
    expect(data).toMatchObject({ row_count: 1, error_count: 0 })
    expect(data.rows[0].source_doc).toHaveLength(60)
    const { prisma: p2, createMany } = makePrisma(batchRow({ kind: 'PURCHASE', rows: data.rows.map((r: any) => ({ ...r })) }))
    await new CostsService(p2).post(7, 5)
    expect(createMany).toHaveBeenCalledTimes(1)
  })

  it('unknown account blocks staging of rows, one error per account with a count', async () => {
    const { prisma, create } = oPrisma({ id: 1, project_code: '0X225' })
    const out = await new CostsService(prisma).stageOracleBudget(file(oBook([line(PO, '99999', 10), line(PR, '99999', 2), line(PO, '56524', 5)])), '0X225', 3)
    expect(create.mock.calls[0][0].data).toMatchObject({ row_count: 0, error_count: 1 })
    expect(out.errors[0].message).toBe('เพิ่มบัญชี 99999 ใน cost element ก่อนนำเข้า (2 รายการ)')
  })

  it('duplicate checksum is reported as duplicate_of', async () => {
    const { prisma } = oPrisma({ id: 1, project_code: '0X225' }, { id: 4, status: 'POSTED' })
    const out = await new CostsService(prisma).stageOracleBudget(file(oBook([line(PO, '56524', 10)])), '0X225', 3)
    expect(out.duplicate_of).toEqual({ id: 4, status: 'POSTED' })
  })
})

describe('CostsService.stageCostCenter (CCENTER)', () => {
  const HEAD = ['Transaction Date', 'Source Type', 'Cost Center', 'Work Center', 'Account Code', 'Activity Code', 'Trans Description', 'Budget Amount', 'Actual Amount', 'Vendor Name']
  const ccBook = (rows: unknown[][]) => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[], HEAD, ...rows], { cellDates: true }), 'Budget Amount')
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellDates: true }) as Buffer
  }
  const d = new Date(2026, 3, 1, 12)
  function ccPrisma() {
    const create = jest.fn(({ data }: any) => Promise.resolve({
      id: 21, kind: data.kind, file_name: data.file_name, status: 'STAGED', row_count: data.row_count, error_count: data.error_count,
      total_amount: data.total_amount, create_uid: data.create_uid, create_date: new Date(), posted_uid: null, posted_at: null, reverted_uid: null, reverted_at: null,
    }))
    const prisma: any = {
      cost_element: { findMany: jest.fn().mockResolvedValue([{ id: 31, code: '56130' }, { id: 32, code: '67299' }]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: 4, project_code: '0X204' }]) },
      cost_import_batch: { findFirst: jest.fn().mockResolvedValue(null), create },
    }
    return { prisma, create }
  }
  const file = (buffer: Buffer) => ({ originalname: 'PR-PO-CC811.xlsx', buffer })

  it('stages aggregated rows with element / project ids; total = budget; unknown accounts warned once', async () => {
    const { prisma, create } = ccPrisma()
    const out = await new CostsService(prisma).stageCostCenter(file(ccBook([
      [d, '12.Budget,Exp', '811', '680', '56130', '0X204', 'ACC: Comsumable Usage * PRJ: 0X204', 1000, null, null],
      [d, '12.Budget,Exp', '811', '680', '62311', '00000', 'ACC: Energy Charge * PRJ: 00000', 500, null, null],
      [d, '32.PO, EXPENSE', '811', '680', '67299', '003M6', 'repair', null, 70, 'นายสมชาย ทดสอบ'],
      [d, '91,GL Mnu & AR', '811', '680', '62311', '00000', 'gl', null, 9, null],
    ])), '811', 3)
    const data = create.mock.calls[0][0].data
    expect(data).toMatchObject({ kind: 'CCENTER', row_count: 4, error_count: 0, total_amount: 1500, create_uid: 3 })
    expect(data.rows.map((r: any) => [r.source, r.account_code, r.element_id, r.activity_code, r.project_id])).toEqual([
      ['BUDGET', '56130', 31, '0X204', 4], ['BUDGET', '62311', null, '00000', null], ['PO', '67299', 32, '003M6', null], ['GL', '62311', null, '00000', null],
    ])
    expect(out.warnings[0]).toContain('62311')
    expect(out.summary.totals.BUDGET).toEqual({ lines: 2, amount: 1500 })
    expect(JSON.stringify(data)).not.toContain('สมชาย')
  })

  it('a bad amount blocks: no rows staged, post() refuses', async () => {
    const { prisma, create } = ccPrisma()
    const out = await new CostsService(prisma).stageCostCenter(file(ccBook([
      [d, '32.PO, EXPENSE', '811', '680', '56130', '00000', 'x', null, 'abc', null],
      [d, '32.PO, EXPENSE', '811', '680', '56130', '00000', 'x', null, 5, null],
    ])), '811', 3)
    expect(create.mock.calls[0][0].data).toMatchObject({ row_count: 0, error_count: 1, rows: [] })
    expect(out.errors[0].row).toBe(3)
    const { prisma: p2 } = makePrisma(batchRow({ kind: 'CCENTER', error_count: 1, rows: [] }))
    await expect(new CostsService(p2).post(7, 5)).rejects.toBeInstanceOf(BadRequestException)
  })

  it('zero rows of the cost center → unpostable batch', async () => {
    const { prisma, create } = ccPrisma()
    await new CostsService(prisma).stageCostCenter(file(ccBook([[d, '32.PO, EXPENSE', '327', '680', '56130', '00000', 'x', null, 5, null]])), '811', 3)
    expect(create.mock.calls[0][0].data).toMatchObject({ row_count: 0, rows: [] })
    expect(create.mock.calls[0][0].data.error_count).toBeGreaterThan(0)
  })

  it('post() writes cost_center_line only, never cost_line', async () => {
    const row = { cost_center: '811', period: '2026-04', source: 'BUDGET', account_code: '56130', account_name: 'x', activity_code: '0X204', work_center: '680', amount: 1000, line_count: 2, as_of: null, element_id: 31, project_id: 4 }
    const { prisma, createMany } = makePrisma(batchRow({ kind: 'CCENTER', rows: [row] }))
    const ccCreate = jest.fn().mockResolvedValue({ count: 1 })
    const tx = { cost_import_batch: { updateMany: prisma.cost_import_batch.updateMany }, cost_center_line: { createMany: ccCreate } }
    prisma.$transaction = jest.fn((fn: (t: unknown) => unknown) => fn(tx))
    await new CostsService(prisma).post(7, 5)
    expect(createMany).not.toHaveBeenCalled()
    expect(ccCreate.mock.calls[0][0].data).toEqual([{
      batch_id: 7, cost_center: '811', period: '2026-04', source: 'BUDGET', account_code: '56130', element_id: 31,
      activity_code: '0X204', project_id: 4, work_center: '680', amount: 1000, line_count: 2,
    }])
  })
})
