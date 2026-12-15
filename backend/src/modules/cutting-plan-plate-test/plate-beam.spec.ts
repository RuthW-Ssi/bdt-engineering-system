import { beamPack, BeamPut } from './plate-beam'

// CPP-ST-053 beam packer, grid units, sizes already include the gap. Made-up rectangles only.
const O = { width: 5, branch: 4, cap: 10_000_000 }
const checkPuts = (items: { w: number; h: number }[], puts: BeamPut[], L: number, W: number) => {
  const box = (p: BeamPut) => ({ x: p.x, y: p.y, w: p.turned ? items[p.k].h : items[p.k].w, h: p.turned ? items[p.k].w : items[p.k].h })
  const bs = puts.map(box)
  for (const b of bs) { expect(b.x).toBeGreaterThanOrEqual(0); expect(b.y).toBeGreaterThanOrEqual(0); expect(b.x + b.w).toBeLessThanOrEqual(L); expect(b.y + b.h).toBeLessThanOrEqual(W) }
  for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) {
    const a = bs[i]
    const c = bs[j]
    expect(a.x >= c.x + c.w || c.x >= a.x + a.w || a.y >= c.y + c.h || c.y >= a.y + a.h).toBe(true)
  }
}
// a perfect tiling of 1990 x 990 (areas add up to 1,970,100) that the plain packer does not find
const ITEMS = [{ w: 1590, h: 410, qty: 0 }, { w: 400, h: 680, qty: 0 }, { w: 1470, h: 310, qty: 0 }, { w: 520, h: 580, qty: 0 }, { w: 1070, h: 270, qty: 0 }]

describe('beamPack (CPP-ST-053)', () => {
  it('a perfect tiling places every piece (all = true, counts = qty)', () => {
    const r = beamPack(ITEMS, [1, 1, 1, 1, 1], 1990, 990, O)
    expect(r.all).toBe(true)
    expect(r.counts).toEqual([1, 1, 1, 1, 1])
    checkPuts(ITEMS, r.puts, 1990, 990)
  })
  it('puts lie inside the plate, never overlap, and turned swaps w and h', () => {
    const items = [{ w: 70, h: 20, qty: 0 }, { w: 30, h: 50, qty: 0 }]
    const r = beamPack(items, [2, 3], 100, 60, O)
    checkPuts(items, r.puts, 100, 60)
    expect(r.puts.some(p => p.turned)).toBe(true)
  })
  it('the same call twice is deep-equal', () => {
    expect(beamPack(ITEMS, [1, 1, 1, 1, 1], 1990, 990, O)).toEqual(beamPack(ITEMS, [1, 1, 1, 1, 1], 1990, 990, O))
  })
  it('cap = 1 returns a valid partial best without overlaps', () => {
    const items = [{ w: 30, h: 20, qty: 0 }]
    const r = beamPack(items, [20], 100, 60, { ...O, cap: 1 })
    expect(r.puts.length).toBeGreaterThan(0)
    checkPuts(items, r.puts, 100, 60)
  })
})
