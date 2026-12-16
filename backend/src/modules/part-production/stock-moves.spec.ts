import { STOCK_MOVE_REASONS, StockMoveInput, stockMoveData, stockMoveError, writeStockMoves } from './stock-moves'
import { LOCATION } from './locations'

const base: StockMoveInput = { plate_id: 17, from: LOCATION.WAREHOUSE, to: LOCATION.STAGING, reason: 'ISSUE', uid: 4 }

describe('stock-moves', () => {
  it('builds a plate move with item_type, qty 1 and the ref', () => {
    expect(stockMoveData({ ...base, ref: { type: 'PP_CO', id: 45 }, note: 'CO issue' })).toEqual({
      item_type: 'PLATE', plate_id: 17, tag_id: null, bu_piece_id: null, qty: 1,
      from_location: 'WH/Plate', to_location: 'PP/Staging', reason: 'ISSUE', ref_type: 'PP_CO', ref_id: 45, note: 'CO issue', move_uid: 4,
    })
  })

  it('derives item_type from the one id given', () => {
    expect(stockMoveData({ tag_id: 9, qty: 3, from: null, to: LOCATION.KIT, reason: 'SORT', uid: 4 }).item_type).toBe('TAG')
    expect(stockMoveData({ bu_piece_id: 5, from: LOCATION.BU_LINE, to: LOCATION.BU_STOCK, reason: 'BU_DONE', uid: 4 }).item_type).toBe('BU')
  })

  it('passes move_at only when given', () => {
    const at = new Date('2026-12-18T03:00:00Z')
    expect(stockMoveData({ ...base, at }).move_at).toBe(at)
    expect('move_at' in stockMoveData(base)).toBe(false)
  })

  it('requires exactly one item', () => {
    expect(stockMoveError({ ...base, plate_id: null })).toMatch(/exactly one/)
    expect(stockMoveError({ ...base, tag_id: 3 })).toMatch(/exactly one .*got 2/)
    expect(stockMoveError({ ...base, tag_id: 3, bu_piece_id: 2 })).toMatch(/got 3/)
    expect(() => stockMoveData({ ...base, plate_id: undefined })).toThrow(/exactly one/)
  })

  it('qty: whole > 0; plates and BU pieces move as 1', () => {
    expect(stockMoveError({ ...base, plate_id: undefined, tag_id: 1, qty: 0 })).toMatch(/qty/)
    expect(stockMoveError({ ...base, plate_id: undefined, tag_id: 1, qty: 1.5 })).toMatch(/qty/)
    expect(stockMoveError({ ...base, plate_id: undefined, tag_id: 1, qty: 4 })).toBeNull()
    expect(stockMoveError({ ...base, qty: 2 })).toMatch(/PLATE move is always qty 1/)
    expect(stockMoveError({ ...base, plate_id: undefined, bu_piece_id: 1, qty: 2 })).toMatch(/BU move is always qty 1/)
  })

  it('reason must be one of the enum (same list as the DB CHECK)', () => {
    expect(STOCK_MOVE_REASONS).toEqual(['ISSUE', 'RELEASE', 'CUT', 'REMNANT', 'SORT', 'KIT_ISSUE', 'KIT_VOID', 'BU_DONE', 'SCRAP', 'TRANSFER'])
    for (const reason of STOCK_MOVE_REASONS) expect(stockMoveError({ ...base, reason })).toBeNull()
    expect(stockMoveError({ ...base, reason: 'LOST' as any })).toMatch(/Unknown stock move reason LOST/)
  })

  it('locations: at least one end, not the same, not blank', () => {
    expect(stockMoveError({ ...base, from: null, to: null })).toMatch(/from or a to/)
    expect(stockMoveError({ ...base, from: null, to: LOCATION.WAREHOUSE, reason: 'REMNANT' })).toBeNull()
    expect(stockMoveError({ ...base, to: null, reason: 'CUT' })).toBeNull()
    expect(stockMoveError({ ...base, to: LOCATION.WAREHOUSE })).toMatch(/same location/)
    expect(stockMoveError({ ...base, to: '  ' })).toMatch(/Invalid to location/)
    expect(stockMoveError({ ...base, to: 'x'.repeat(41) })).toMatch(/Invalid to location/)
  })

  it('ref type ≤ 12 chars, note ≤ 200, uid required', () => {
    expect(stockMoveError({ ...base, ref: { type: 'PP_KIT_ISSUE', id: 1 } })).toBeNull()
    expect(stockMoveError({ ...base, ref: { type: 'PP_KIT_ISSUE_X', id: 1 } })).toMatch(/Invalid ref/)
    expect(stockMoveError({ ...base, note: 'n'.repeat(201) })).toMatch(/Note/)
    expect(stockMoveError({ ...base, uid: 0 })).toMatch(/user id/)
  })

  it('writes all moves in one createMany on the given tx, validating all first', async () => {
    const tx = { pp_stock_move: { createMany: jest.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })) } }
    const n = await writeStockMoves(tx as any, [base, { tag_id: 2, qty: 3, from: null, to: LOCATION.KIT, reason: 'SORT', uid: 4 }])
    expect(n).toBe(2)
    expect(tx.pp_stock_move.createMany).toHaveBeenCalledTimes(1)
    expect(tx.pp_stock_move.createMany.mock.calls[0][0].data.map((d: any) => d.item_type)).toEqual(['PLATE', 'TAG'])

    await expect(writeStockMoves(tx as any, [base, { ...base, plate_id: null }])).rejects.toThrow(/exactly one/)
    expect(tx.pp_stock_move.createMany).toHaveBeenCalledTimes(1)
    expect(await writeStockMoves(tx as any, [])).toBe(0)
  })
})
