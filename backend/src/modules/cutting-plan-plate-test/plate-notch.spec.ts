import { boxOf, V } from './nc-plate'
import { BLOCK_GROUP_CAP, BLOCK_TOP_DISCS, BLOCK_TOP_NOTCHED, buildBlocks } from './plate-nester'
import { notchesOf } from './plate-notch'

// Security review 2026-12-11: the notch-block search has its own meter + cap and the request deadline, and tries the top kinds only.
// Synthetic outlines only (CPP-D-12): a W x H rectangle with a half-round notch of radius R in the middle of its top side.
const notched = (W: number, H: number, R: number): V[] => [
  { x: 0, y: 0, r: 0 }, { x: W, y: 0, r: 0 }, { x: W, y: H, r: 0 }, { x: W / 2 + R, y: H, r: -R }, { x: W / 2 - R, y: H, r: 0 }, { x: 0, y: H, r: 0 },
]
const disc = (d: number): V[] => [{ x: 0, y: 0, r: d / 2 }, { x: d, y: 0, r: d / 2 }]
const GRID = 100
const G = 10 * GRID // spacing + kerf 10 mm, in grid units

function group(outers: V[][]) {
  const kinds = outers.map((o, i) => {
    const box = boxOf(o)
    return { i, mark: `SYN-${i + 1}`, key: `SYN-${i + 1}`, qty: 4, net: box.sizeX * box.sizeY * GRID * GRID * 0.8, box, w: Math.ceil(box.sizeX * GRID), h: Math.ceil(box.sizeY * GRID) }
  })
  const sheets = [{ i: 0, widthMm: 2000, lengthMm: 6000, edge: 15, area: 12e6, L: 5970 * GRID + G, W: 1970 * GRID + G }]
  return { kinds, sheets }
}

describe('buildBlocks is bounded (security review 2026-12-11)', () => {
  it('the test outline has one notch per turn that puts it on top', () => {
    expect(notchesOf(notched(400, 300, 60)).map(n => Math.round(n.r))).toContain(60)
  })

  it('a small group under the default cap: blocks are added, not stopped', async () => {
    const outers = [notched(300, 200, 120), notched(320, 210, 120), disc(200)]
    const { kinds, sheets } = group(outers)
    const n0 = kinds.length
    const stopped = await buildBlocks(kinds as never, outers.length, outers, 10, G, sheets as never, Date.now() + 30_000)
    expect(stopped).toBe(false)
    expect(kinds.length).toBeGreaterThan(n0)
  })

  it('a big group (80 notched kinds x 20 discs): stops at a small cap, fast, and keeps a valid kind list', async () => {
    const outers = [...Array.from({ length: 80 }, (_, i) => notched(300 + i, 200, 120)), ...Array.from({ length: 20 }, (_, i) => disc(180 + i))]
    const { kinds, sheets } = group(outers)
    const t0 = Date.now()
    const stopped = await buildBlocks(kinds as never, outers.length, outers, 10, G, sheets as never, Date.now() + 30_000, 2_000_000)
    expect(stopped).toBe(true)
    expect(Date.now() - t0).toBeLessThan(5_000)
    for (const k of kinds.slice(outers.length) as { block?: { pieces: { part: number }[] } }[]) for (const p of k.block!.pieces) expect(p.part).toBeLessThan(outers.length)
  })

  it('the same big group with the default cap tries only the top kinds: never a block of a kind past the top notched / disc counts', async () => {
    expect([BLOCK_GROUP_CAP, BLOCK_TOP_NOTCHED, BLOCK_TOP_DISCS]).toEqual([100_000_000, 24, 8])
    const outers = [...Array.from({ length: 80 }, (_, i) => notched(300 + i, 200, 120)), ...Array.from({ length: 20 }, (_, i) => disc(180 + i))]
    const { kinds, sheets } = group(outers)
    await buildBlocks(kinds as never, outers.length, outers, 10, G, sheets as never, Date.now() + 60_000)
    const used = new Set((kinds.slice(outers.length) as unknown as { block: { pieces: { part: number }[] } }[]).flatMap(k => k.block.pieces.map(p => p.part)))
    expect(used.size).toBeGreaterThan(0)
    expect([...used].filter(p => p < 80).length).toBeLessThanOrEqual(BLOCK_TOP_NOTCHED)
    expect([...used].filter(p => p >= 80).length).toBeLessThanOrEqual(BLOCK_TOP_DISCS)
  }, 60_000)

  it('a deadline already past: stops at once, no block added', async () => {
    const outers = [notched(300, 200, 120), notched(320, 210, 120), disc(200)]
    const { kinds, sheets } = group(outers)
    const stopped = await buildBlocks(kinds as never, outers.length, outers, 10, G, sheets as never, Date.now() - 1)
    expect(stopped).toBe(true)
    expect(kinds).toHaveLength(outers.length)
  })
})
