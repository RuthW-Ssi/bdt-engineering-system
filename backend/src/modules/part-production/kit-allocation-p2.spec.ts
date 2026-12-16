import { allocateKits, KitAssemblyInput, KitTagInput, stageKit } from './kit-allocation'

// P2 stage kits (Kit-BU / Kit-FIT) on top of the P1 allocation; P1 cases stay in kit-allocation.spec.ts.
const zone = (id: number, seq: number | null) => ({ id, code: `Z${id}`, label: `Zone ${id}`, erection_sequence: seq })
type Part = [string, string, number, ('WEB' | 'FLANGE' | 'FIT' | null)?]
const asm = (id: number, mark: string, qty: number, parts: Part[], extra: Partial<KitAssemblyInput> = {}): KitAssemblyInput => ({
  id, mark, name: null, qty, zone: zone(1, id), parts: parts.map(([part_mark, profile, q, role]) => ({ part_mark, profile, qty: q, role: role ?? null })), ...extra,
})
let n = 0
const tag = (mark: string, qty: number, qty_sorted: number, qty_issued = 0, co_status: KitTagInput['co_status'] = 'CUT'): KitTagInput =>
  ({ tag_id: ++n, co_id: n, co_status, mark, qty, qty_sorted, qty_issued })
const BH: Part[] = [['w', 'PL8*300', 1, 'WEB'], ['f', 'PL12*150', 2, 'FLANGE'], ['s', 'PL10*100', 4]]

describe('kit-allocation P2 stage kits', () => {
  beforeEach(() => { n = 0 })

  it('splits plates by role: WEB/FLANGE → Kit-BU, the rest → Kit-FIT; no roles → BU NA and FIT without BU piece', () => {
    const r = allocateKits([asm(1, 'A1', 2, BH), asm(2, 'A2', 1, [['s', 'PL10*100', 4]])], [], [])
    const [a1, a2] = r.assemblies
    expect(a1.kits.bu.lines.map(l => [l.mark, l.role, l.demand])).toEqual([['f', 'FLANGE', 4], ['w', 'WEB', 2]])
    expect(a1.kits.fit.lines.map(l => [l.mark, l.role])).toEqual([['s', 'FIT']])
    expect(a1.kits.fit.bu_in_stock).toBe(0)
    expect(a2.kits.bu.status).toBe('NA')
    expect(a2.kits.fit.bu_in_stock).toBeUndefined()
    expect(a1.lines.map(l => l.mark)).toEqual(['f', 's', 'w']) // P1 lines unchanged
  })

  it('sets_ready = min over lines of floor(free sorted ÷ qty per set), assembly qty 35', () => {
    const r = allocateKits([asm(1, 'IP1-1', 35, [['w', 'PL8*300', 1, 'WEB'], ['f', 'PL12*150', 2, 'FLANGE']])],
      [tag('w', 35, 20), tag('f', 70, 25), tag('f', 10, 10, 0, 'CUT')], [])
    const bu = r.assemblies[0].kits.bu
    expect(bu.sets_total).toBe(35)
    expect(bu.sets_ready).toBe(17) // w 20 / 1, f 35 / 2 = 17
    expect(bu.status).toBe('CUT') // every open piece is cut, not all sorted
  })

  it('issued pieces belong to their assembly: free pool = sorted − issued, open demand = demand − issued (shared mark)', () => {
    // K1 (erected first) and K2 share the flange mark. K2 already got 1 Kit-BU set issued (w ×1, f ×2 from tag 2).
    const r = allocateKits([
      asm(1, 'K1', 2, [['w1', 'PL8*300', 1, 'WEB'], ['f', 'PL12*150', 2, 'FLANGE']]),
      asm(2, 'K2', 2, [['w2', 'PL8*300', 1, 'WEB'], ['f', 'PL12*150', 2, 'FLANGE']], { issued: { bu: 1, fit: 0 } }),
    ], [tag('w1', 2, 2), tag('f', 8, 8, 2), tag('w2', 2, 2, 1)], [])
    const [k1, k2] = r.assemblies
    expect(k1.kits.bu).toMatchObject({ sets_issued: 0, sets_ready: 2, status: 'READY' })
    expect(k1.kits.bu.lines.find(l => l.mark === 'f')).toMatchObject({ demand: 4, issued: 0, open: 4, sorted: 4 })
    expect(k2.kits.bu).toMatchObject({ sets_issued: 1, sets_ready: 1, status: 'ISSUED_PARTIAL' })
    expect(k2.kits.bu.lines.find(l => l.mark === 'f')).toMatchObject({ demand: 4, issued: 2, open: 2, sorted: 2 })
    // P1 numbers count issued pieces as sorted
    expect(k2.lines.find(l => l.mark === 'f')).toMatchObject({ demand: 4, sorted: 4, cut: 4 })
    expect(k2.status).toBe('COMPLETE')
  })

  it('a scrapped BU piece reduces effective Kit-BU sets issued: its plates are needed again', () => {
    const parts: Part[] = [['w', 'PL8*300', 1, 'WEB'], ['f', 'PL12*150', 2, 'FLANGE']]
    const pieces = { in_process: 0, in_stock: 1, issued: 0, scrapped: 1 }
    const r = allocateKits([asm(1, 'A', 2, parts, { issued: { bu: 2, fit: 0 }, bu_pieces: pieces })], [tag('w', 2, 2, 2), tag('f', 4, 4, 4)], [])
    const k = r.assemblies[0].kits
    expect(k.bu).toMatchObject({ sets_issued: 1, sets_ready: 0, status: 'ISSUED_PARTIAL' })
    expect(k.bu.lines.map(l => l.open)).toEqual([2, 1])
    expect(k.fit).toMatchObject({ sets_total: 2, sets_ready: 1, bu_in_stock: 1 }) // FIT kit = BU piece only here
  })

  it('Kit-FIT ready is capped by IN_STOCK BU pieces; fully issued → ISSUED', () => {
    const r = allocateKits([asm(1, 'A', 3, BH, { issued: { bu: 3, fit: 0 }, bu_pieces: { in_process: 2, in_stock: 1, issued: 0, scrapped: 0 } })],
      [tag('s', 12, 12)], [])
    const k = r.assemblies[0].kits
    expect(k.bu.status).toBe('ISSUED')
    expect(k.fit).toMatchObject({ sets_ready: 1, status: 'PARTIAL' })
    const done = allocateKits([asm(1, 'A', 3, BH, { issued: { bu: 3, fit: 3 }, bu_pieces: { in_process: 0, in_stock: 0, issued: 3, scrapped: 0 } })], [tag('s', 12, 12, 12)], [])
    expect(done.assemblies[0].kits.fit).toMatchObject({ sets_issued: 3, sets_ready: 0, status: 'ISSUED' })
  })

  it('same mark ACTIVE on two rows of one zone (sub-zones): zone totals are split over the rows, never counted twice', () => {
    // Issues / BU pieces are stored per (zone, mark): the caller passes the same totals on both rows.
    const totals = { issued: { bu: 4, fit: 2 }, bu_pieces: { in_process: 0, in_stock: 2, issued: 2, scrapped: 1 } }
    const z = zone(1, 1)
    const rows = [asm(7, 'B1', 3, BH, { zone: z, ...totals }), asm(4, 'b1 ', 2, BH, { zone: z, ...totals })]
    const r = allocateKits(rows, [], [])
    // erection order inside the zone: natural mark, then id → row 4 first (B1 vs "b1 " compare equal on markKey only;
    // natural('b1 ', 'B1') decides). Whatever the order, the shares add up to the totals.
    const sum = (f: (a: (typeof r.assemblies)[number]) => number) => r.assemblies.reduce((n, a) => n + f(a), 0)
    expect(sum(a => a.kits.bu.sets_issued)).toBe(3) // 4 issued − 1 scrapped
    expect(sum(a => a.kits.fit.sets_issued)).toBe(2)
    expect(sum(a => a.kits.fit.bu_in_stock ?? 0)).toBe(2)
    const [first, second] = r.assemblies
    expect(first.kits.bu.sets_issued).toBe(first.qty) // first row filled up to its qty, the rest on the last row
    expect(second.kits.bu.sets_issued).toBe(3 - first.qty)
    // same result whatever the input order
    expect(allocateKits([...rows].reverse(), [], []).assemblies.map(a => [a.id, a.kits.bu.sets_issued, a.kits.fit.sets_issued])).toEqual(r.assemblies.map(a => [a.id, a.kits.bu.sets_issued, a.kits.fit.sets_issued]))
  })

  it('kit numbers do not depend on input order (deterministic)', () => {
    const as = [asm(1, 'A', 2, BH), asm(2, 'B', 2, BH, { issued: { bu: 1, fit: 0 } })]
    const ts = [tag('w', 3, 3, 1), tag('f', 6, 5, 2), tag('s', 8, 8)]
    expect(allocateKits([...as].reverse(), [...ts].reverse(), [])).toEqual(allocateKits(as, ts, []))
  })

  it('QC 100% hold: held sorted pieces count as cut, not sorted, in stage kits; P1 numbers stay physical', () => {
    const parts: Part[] = [['w', 'PL8*300', 1, 'WEB'], ['f', 'PL12*150', 2, 'FLANGE']]
    const held = { ...tag('f', 2, 2), qc_hold: true }
    const r = allocateKits([asm(1, 'A', 2, parts)], [tag('w', 2, 2), tag('f', 2, 2), held], [])
    const a = r.assemblies[0]
    expect(a.kits.bu).toMatchObject({ status: 'CUT', sets_ready: 1, sets_qc_hold: 1 })
    expect(a.kits.bu.lines.find(l => l.mark === 'f')).toMatchObject({ demand: 4, sorted: 2, qc_hold: 2, cut: 4 })
    expect(a.lines.find(l => l.mark === 'f')).toMatchObject({ sorted: 4, cut: 4 })
    expect(a.status).toBe('COMPLETE')
    // QC done → the same pieces make the kit READY
    const done = allocateKits([asm(1, 'A', 2, parts)], [tag('w', 2, 2), tag('f', 2, 2), { ...held, qc_hold: false }], [])
    expect(done.assemblies[0].kits.bu).toMatchObject({ status: 'READY', sets_ready: 2, sets_qc_hold: 0 })
  })

  it('QC 100% hold: free pieces are taken before held ones; held ones before cut-not-sorted', () => {
    const r = allocateKits([asm(1, 'A', 1, [['s', 'PL10*100', 2]]), asm(2, 'B', 1, [['s', 'PL10*100', 2]])],
      [{ ...tag('s', 2, 2), qc_hold: true }, tag('s', 2, 2), tag('s', 2, 0)], [])
    const [a, b] = r.assemblies
    expect(a.kits.fit.lines[0]).toMatchObject({ sorted: 2, qc_hold: 0 })
    expect(a.kits.fit).toMatchObject({ status: 'READY', sets_qc_hold: 0 })
    expect(b.kits.fit.lines[0]).toMatchObject({ sorted: 0, qc_hold: 2, cut: 2 })
    expect(b.kits.fit).toMatchObject({ status: 'CUT', sets_ready: 0, sets_qc_hold: 1 })
  })

  it('stageKit status ladder', () => {
    const line = (o: Partial<{ demand: number; issued: number; open: number; sorted: number; cut: number; qc_hold: number }>) => ({ key: 'P', mark: 'p', role: 'FIT' as const, qty_per_set: 1, demand: 2, issued: 0, open: 2, sorted: 0, cut: 0, qc_hold: 0, ...o })
    expect(stageKit([], 2, 0, null).status).toBe('NA')
    expect(stageKit([line({})], 2, 0, null).status).toBe('NOT_STARTED')
    expect(stageKit([line({ cut: 1 })], 2, 0, null).status).toBe('PARTIAL')
    expect(stageKit([line({ cut: 2, sorted: 1 })], 2, 0, null)).toMatchObject({ status: 'CUT', sets_ready: 1 })
    expect(stageKit([line({ cut: 2, sorted: 2 })], 2, 0, null)).toMatchObject({ status: 'READY', sets_ready: 2 })
    expect(stageKit([line({ issued: 1, open: 1, cut: 1, sorted: 1 })], 2, 1, null)).toMatchObject({ status: 'ISSUED_PARTIAL', sets_ready: 1 })
    expect(stageKit([line({ issued: 2, open: 0 })], 2, 2, null)).toMatchObject({ status: 'ISSUED', sets_ready: 0 })
    expect(stageKit([line({ cut: 2, sorted: 2 })], 2, 0, 1)).toMatchObject({ status: 'PARTIAL', sets_ready: 1 })
  })
})
