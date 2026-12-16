import { Prisma } from '@prisma/client'
import { historyValue, logPpChanges, PP_ENTITY } from './pp-history'

function makeTx() {
  return { cutting_plan_change: { createMany: jest.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })) } }
}

describe('pp-history', () => {
  it('writes one cutting_plan_change row per change through the given transaction client', async () => {
    const tx = makeTx()
    const n = await logPpChanges(tx as any, 7, [
      { entity: PP_ENTITY.CO, entityId: 45, field: 'status', oldValue: 'DRAFT', newValue: 'RESERVED' },
      { entity: PP_ENTITY.PLATE, entityId: 123, field: 'status', oldValue: 'AVAILABLE', newValue: 'RESERVED' },
    ])
    expect(n).toBe(2)
    expect(tx.cutting_plan_change.createMany).toHaveBeenCalledTimes(1)
    expect(tx.cutting_plan_change.createMany).toHaveBeenCalledWith({
      data: [
        { entity: 'PP_CO', entity_id: 45, field: 'status', old_value: 'DRAFT', new_value: 'RESERVED', changed_by_uid: 7 },
        { entity: 'PP_PLATE', entity_id: 123, field: 'status', old_value: 'AVAILABLE', new_value: 'RESERVED', changed_by_uid: 7 },
      ],
    })
  })

  it('accepts a single change and missing values become null', async () => {
    const tx = makeTx()
    await logPpChanges(tx as any, 1, { entity: PP_ENTITY.TAG, entityId: 9, field: 'qty_sorted', newValue: 3 })
    expect(tx.cutting_plan_change.createMany.mock.calls[0][0].data).toEqual([
      { entity: 'PP_TAG', entity_id: 9, field: 'qty_sorted', old_value: null, new_value: '3', changed_by_uid: 1 },
    ])
  })

  it('writes nothing for an empty list', async () => {
    const tx = makeTx()
    expect(await logPpChanges(tx as any, 1, [])).toBe(0)
    expect(tx.cutting_plan_change.createMany).not.toHaveBeenCalled()
  })

  it('rejects a field name longer than the column (40)', async () => {
    const tx = makeTx()
    await expect(logPpChanges(tx as any, 1, { entity: PP_ENTITY.CO, entityId: 1, field: 'x'.repeat(41) })).rejects.toThrow('too long')
    expect(tx.cutting_plan_change.createMany).not.toHaveBeenCalled()
  })

  it('historyValue formats decimals, dates and objects', () => {
    expect(historyValue(new Prisma.Decimal('12.50'))).toBe('12.5')
    expect(historyValue(new Date('2026-12-17T01:02:03Z'))).toBe('2026-12-17T01:02:03.000Z')
    expect(historyValue({ length_mm: 1200, width_mm: 800 })).toBe('{"length_mm":1200,"width_mm":800}')
    expect(historyValue(false)).toBe('false')
    expect(historyValue(undefined)).toBeNull()
  })
})
