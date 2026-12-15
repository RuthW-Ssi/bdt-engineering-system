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
    }
    const [row] = await new CostsService(prisma).projects()
    expect(row).toMatchObject({
      project_code: '0X202', budget_cost: 800, actual_cost: 900, variance: 100, budget_used_pct: 112.5,
      contract_value: 1000, margin: 100, margin_pct: 10, weight_kg: 50, actual_thb_per_kg: 18, budget_thb_per_kg: 16,
    })
  })
})
