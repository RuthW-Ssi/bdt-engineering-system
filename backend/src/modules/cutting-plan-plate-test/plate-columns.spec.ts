import { columnPack } from './plate-columns'

// CPP-ST-058 (CPP-ST-044 step 2): the column fill try. Sizes in grid units (0.01 mm), including the gap, as the nester sends them.
const g = (mm: number) => mm * 100
const m = () => ({ work: 0 })

describe('columnPack', () => {
  it('the F4 shape (8 pieces 960 x 80 incl. gap) on a 1,219 x 6,000 plate: lying along the length, 8 columns of 1', () => {
    // axis 'x': columns run across the width W = 1,219 (usable ~1,200), stack along x. Long side along W: 960 fits, so each column holds 1 piece 960 high
    const r = columnPack([{ w: g(960), h: g(80), qty: 0 }], [8], g(5980), g(1200), 'x', false, m())
    expect(r.counts).toEqual([8])
    expect(r.puts.map(p => p.x / 100)).toEqual([0, 80, 160, 240, 320, 400, 480, 560])
    expect(new Set(r.puts.map(p => p.turned)).size).toBe(1)
  })

  it('three pieces whose along-sizes add up to exactly W fill one column', () => {
    const r = columnPack([{ w: g(100), h: g(400), qty: 0 }], [3], g(1000), g(1200), 'x', false, m())
    expect(r.counts).toEqual([3])
    expect(r.puts.map(p => [p.x, p.y / 100])).toEqual([[0, 0], [0, 400], [0, 800]])
  })

  it('a piece wider than every other opens its own column', () => {
    const r = columnPack([{ w: g(300), h: g(200), qty: 0 }, { w: g(100), h: g(200), qty: 0 }], [1, 2], g(1000), g(400), 'x', true, m())
    // lie true = short side along W: kind 0 across 300, kind 1 across 100. The first column is 300 wide and takes the best subset of the along sizes
    expect(r.counts).toEqual([1, 2])
    expect(r.puts[0]).toMatchObject({ k: 0, x: 0 })
  })

  it('axis y stacks rows from y = 0 along L', () => {
    const r = columnPack([{ w: g(960), h: g(80), qty: 0 }], [3], g(1000), g(5000), 'y', false, m())
    expect(r.counts).toEqual([3])
    expect(r.puts.map(p => p.y / 100)).toEqual([0, 80, 160])
  })

  it('stops with the rest unplaced when the next column does not fit; the same input twice gives the same puts', () => {
    const a = columnPack([{ w: g(960), h: g(80), qty: 0 }], [8], g(300), g(1200), 'x', false, m())
    expect(a.counts[0]).toBeLessThan(8)
    expect(columnPack([{ w: g(960), h: g(80), qty: 0 }], [8], g(300), g(1200), 'x', false, m())).toEqual(a)
  })

  it('counts its work on the meter', () => {
    const meter = m()
    columnPack([{ w: g(960), h: g(80), qty: 0 }], [8], g(5980), g(1200), 'x', false, meter)
    expect(meter.work).toBeGreaterThan(0)
  })
})
