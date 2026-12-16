import { rollup } from './cost-rollup'

const d = (s: string) => new Date(s)

describe('rollup', () => {
  const batches = [
    { id: 1, kind: 'BUDGET', posted_at: d('2026-11-01') },
    { id: 2, kind: 'BUDGET', posted_at: d('2026-12-01') }, // re-upload: replaces batch 1 for project 10
    { id: 3, kind: 'ACTUAL', posted_at: d('2026-11-30') },
    { id: 4, kind: 'ACTUAL', posted_at: d('2026-12-31') },
    { id: 5, kind: 'ESTIMATE', posted_at: d('2026-10-01') },
  ]
  const groups = [
    { batch_id: 1, project_id: 10, element_id: 100, amount: 999 },
    { batch_id: 1, project_id: 20, element_id: 100, amount: 50 }, // batch 2 has no project 20 → batch 1 still counts
    { batch_id: 2, project_id: 10, element_id: 100, amount: 500 },
    { batch_id: 3, project_id: 10, element_id: 100, amount: 120 },
    { batch_id: 4, project_id: 10, element_id: 100, amount: 80 },
    { batch_id: 4, project_id: 10, element_id: 200, amount: -10 },
    { batch_id: 5, project_id: 10, element_id: 100, amount: 450 },
  ]

  it('latest budget per project wins, actuals add up', () => {
    const t = rollup(groups, batches)
    expect(t.get(10)!.get(100)).toEqual({ ESTIMATE: 450, BUDGET: 500, ACTUAL: 200, PURCHASE: 0 })
    expect(t.get(10)!.get(200)).toEqual({ ESTIMATE: 0, BUDGET: 0, ACTUAL: -10, PURCHASE: 0 })
    expect(t.get(20)!.get(100)).toEqual({ ESTIMATE: 0, BUDGET: 50, ACTUAL: 0, PURCHASE: 0 })
  })

  it('ignores lines whose batch is not in the posted list', () => {
    const t = rollup([{ batch_id: 99, project_id: 10, element_id: 100, amount: 1 }], batches)
    expect(t.size).toBe(0)
  })
})

describe('rollup with a pinned BUDGET batch (frozen V1)', () => {
  const batches = [
    { id: 1, kind: 'BUDGET', posted_at: d('2026-11-01') },
    { id: 2, kind: 'BUDGET', posted_at: d('2026-12-01') },
    { id: 3, kind: 'ACTUAL', posted_at: d('2026-11-30') },
  ]
  const groups = [
    { batch_id: 1, project_id: 10, element_id: 100, amount: 999 },
    { batch_id: 2, project_id: 10, element_id: 100, amount: 500 },
    { batch_id: 3, project_id: 10, element_id: 100, amount: 120 },
  ]

  it('no pin → newest budget', () => {
    expect(rollup(groups, batches, new Map()).get(10)!.get(100)!.BUDGET).toBe(500)
  })

  it('pin on the old batch → old batch counts, whatever the line order', () => {
    expect(rollup(groups, batches, new Map([[10, 1]])).get(10)!.get(100)!.BUDGET).toBe(999)
    expect(rollup([...groups].reverse(), batches, new Map([[10, 1]])).get(10)!.get(100)!.BUDGET).toBe(999)
    expect(rollup(groups, batches, new Map([[10, 1]])).get(10)!.get(100)!.ACTUAL).toBe(120)
  })

  it('pin on a batch that is not posted (or has no lines for the project) → falls back to the newest', () => {
    expect(rollup(groups, batches, new Map([[10, 77]])).get(10)!.get(100)!.BUDGET).toBe(500)
    const posted = batches.filter(b => b.id !== 1) // batch 1 reverted
    expect(rollup(groups, posted, new Map([[10, 1]])).get(10)!.get(100)!.BUDGET).toBe(500)
  })

  it('a pin for another project does not touch this one', () => {
    expect(rollup(groups, batches, new Map([[20, 1]])).get(10)!.get(100)!.BUDGET).toBe(500)
  })
})

describe('rollup — PURCHASE (Material Progress or Oracle PR/PO commitments; latest batch replaces)', () => {
  const batches = [
    { id: 1, kind: 'PURCHASE', posted_at: d('2026-12-01') },
    { id: 2, kind: 'PURCHASE', posted_at: d('2026-12-10') }, // re-import of the same project
    { id: 3, kind: 'ACTUAL', posted_at: d('2026-11-30') },
    { id: 4, kind: 'OUTPUT', posted_at: d('2026-12-11') }, // not a rollup kind
  ]
  const groups = [
    { batch_id: 1, project_id: 10, element_id: 100, amount: 900 },
    { batch_id: 1, project_id: 10, element_id: 200, amount: 50 },
    { batch_id: 2, project_id: 10, element_id: 100, amount: 1000 },
    { batch_id: 3, project_id: 10, element_id: 100, amount: 120 },
    { batch_id: 4, project_id: 10, element_id: 100, amount: 7 },
  ]

  it('only the latest posted PURCHASE batch counts; ACTUAL untouched; other kinds ignored', () => {
    const t = rollup(groups, batches).get(10)!
    expect(t.get(100)).toEqual({ ESTIMATE: 0, BUDGET: 0, ACTUAL: 120, PURCHASE: 1000 })
    expect(t.has(200)).toBe(false) // batch 1 replaced as a whole
  })

  it('reverting the latest PURCHASE batch restores the previous one', () => {
    const t = rollup(groups, batches.filter(b => b.id !== 2)).get(10)!
    expect(t.get(100)!.PURCHASE).toBe(900)
    expect(t.get(200)!.PURCHASE).toBe(50)
  })
})
