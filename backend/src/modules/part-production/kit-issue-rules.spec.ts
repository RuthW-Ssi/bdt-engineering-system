import { buTransitionError, pickBuPieces, planTagLines, qc100Pending, setsError, voidError } from './kit-issue-rules'
import type { StageKit } from './kit-allocation'

const kitLines = [{ key: 'W', mark: 'w', qty_per_set: 1, demand: 3 }, { key: 'F', mark: 'f', qty_per_set: 2, demand: 6 }]
const c = (tag_id: number, mark: string, free: number, cut?: string) => ({ tag_id, mark, free, cut_at: cut ? new Date(cut) : null })
const kit = (o: Partial<StageKit>): StageKit => ({ status: 'READY', sets_total: 3, sets_issued: 0, sets_ready: 3, sets_qc_hold: 0, lines: [], ...o })

describe('kit-issue-rules', () => {
  it('setsError: NA, more than left, more than ready (no partial kits)', () => {
    expect(setsError(kit({ status: 'NA' }), 'BU', 1)).toMatch(/no Kit-BU/)
    expect(setsError(kit({ sets_issued: 2 }), 'BU', 2)).toMatch(/Only 1 set/)
    expect(setsError(kit({ sets_ready: 1 }), 'FIT', 2)).toMatch(/Only 1 set\(s\) of Kit-FIT are ready/)
    expect(setsError(kit({}), 'BU', 3)).toBeNull()
  })

  it('FIFO: oldest cut first (no cut time last), then tag id; exactly qty per set × sets per mark', () => {
    const r = planTagLines(kitLines, 2, [c(5, 'f', 3, '2026-12-02'), c(4, 'F', 9), c(3, 'f', 2, '2026-12-01'), c(9, 'w', 5), c(1, 'x', 9)])
    expect(r).toEqual({ lines: [
      { tag_id: 9, key: 'W', part_mark: 'w', qty: 2 },
      { tag_id: 3, key: 'F', part_mark: 'f', qty: 2 },
      { tag_id: 5, key: 'F', part_mark: 'f', qty: 2 },
    ] })
  })

  it('FIFO short → error', () => {
    expect(planTagLines(kitLines, 2, [c(1, 'w', 2), c(2, 'f', 3)])).toEqual({ error: 'Not enough free sorted pieces of f (short 1)' })
  })

  it('scanned tags: exact qty per mark, no foreign mark, no more than free, no duplicates', () => {
    const cands = [c(1, 'w', 2), c(2, 'f', 3), c(3, 'f', 3), c(4, 'zz', 5)]
    expect(planTagLines(kitLines, 1, cands, [{ tag_id: 1 }, { tag_id: 2 }])).toEqual({ lines: [
      { tag_id: 1, key: 'W', part_mark: 'w', qty: 1 }, { tag_id: 2, key: 'F', part_mark: 'f', qty: 2 },
    ] })
    expect(planTagLines(kitLines, 1, cands, [{ tag_id: 1 }, { tag_id: 2, qty: 1 }])).toEqual({ error: expect.stringMatching(/Pieces missing: f ×1/) })
    expect(planTagLines(kitLines, 1, cands, [{ tag_id: 1 }, { tag_id: 2, qty: 3 }])).toEqual({ error: expect.stringMatching(/Too many pieces of f/) })
    expect(planTagLines(kitLines, 1, cands, [{ tag_id: 4 }])).toEqual({ error: expect.stringMatching(/not a part of this kit/) })
    expect(planTagLines(kitLines, 1, cands, [{ tag_id: 99 }])).toEqual({ error: expect.stringMatching(/not a sorted tag/) })
    expect(planTagLines(kitLines, 2, cands, [{ tag_id: 1, qty: 3 }])).toEqual({ error: expect.stringMatching(/only 2 free/) })
    expect(planTagLines(kitLines, 1, cands, [{ tag_id: 1 }, { tag_id: 1 }])).toEqual({ error: expect.stringMatching(/listed twice/) })
  })

  it('pickBuPieces: oldest done first; scanned pieces must be IN_STOCK pieces of this assembly, exactly sets', () => {
    const own = [{ id: 7, done_at: new Date('2026-12-03') }, { id: 6, done_at: new Date('2026-12-01') }]
    expect(pickBuPieces(1, own)).toEqual({ ids: [6] })
    expect(pickBuPieces(3, own)).toEqual({ error: 'Only 2 BU piece(s) of this assembly are IN_STOCK' })
    expect(pickBuPieces(1, own, [99])).toEqual({ error: expect.stringMatching(/BU-000099 are not IN_STOCK pieces of this assembly/) })
    expect(pickBuPieces(2, own, [7])).toEqual({ error: expect.stringMatching(/exactly 2/) })
    expect(pickBuPieces(2, own, [7, 6])).toEqual({ ids: [7, 6] })
  })

  it('voidError: only ISSUED; a Kit-BU only while all its pieces are IN_PROCESS', () => {
    expect(voidError({ status: 'VOID', stage: 'BU' }, [])).toMatch(/is VOID/)
    expect(voidError({ status: 'ISSUED', stage: 'BU' }, [{ id: 1, status: 'IN_PROCESS' }])).toBeNull()
    expect(voidError({ status: 'ISSUED', stage: 'BU' }, [{ id: 1, status: 'IN_STOCK' }])).toMatch(/BU-000001 IN_STOCK/)
    expect(voidError({ status: 'ISSUED', stage: 'FIT' }, [])).toBeNull()
  })

  it('BU transitions', () => {
    expect(buTransitionError('done', 'IN_PROCESS')).toBeNull()
    expect(buTransitionError('done', 'IN_STOCK')).toMatch(/Cannot done/)
    expect(buTransitionError('scrap', 'IN_STOCK')).toBeNull()
    expect(buTransitionError('scrap', 'ISSUED')).toMatch(/Cannot scrap/)
  })

  it('qc100Pending: 409 body lists every held tag and each Cutting Order once', () => {
    const b = qc100Pending([{ id: 1, co: { id: 7 } }, { id: 2, co: { id: 7 } }, { id: 3, co: { id: 9 } }], 'wait for QC')
    expect(b.code).toBe('QC100_PENDING')
    expect(b.message).toMatch(/^Parts of CO-\S+7, CO-\S+9 wait for QC$/)
    expect(b.tags.map(t => [t.tag_id, t.co_id])).toEqual([[1, 7], [2, 7], [3, 9]])
  })
})
