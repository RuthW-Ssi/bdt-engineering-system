import { allocateKits, erectionOrder, KitAssemblyInput, KitTagInput, kitStatus, orderProjectCode } from './kit-allocation'

const zone = (id: number, seq: number | null) => ({ id, code: `Z${id}`, label: `Zone ${id}`, erection_sequence: seq })
const asm = (id: number, mark: string, z: ReturnType<typeof zone>, qty: unknown, parts: [string, string | null, number][]): KitAssemblyInput => ({
  id, mark, name: null, qty, zone: z, parts: parts.map(([part_mark, profile, q]) => ({ part_mark, profile, qty: q })),
})
let tagId = 0
const tag = (mark: string | null, co_status: KitTagInput['co_status'], qty: number, qty_sorted = 0): KitTagInput => ({ tag_id: ++tagId, co_id: tagId, co_status, mark, qty, qty_sorted })
const bom = (...marks: [string, string | null][]) => marks.map(([part_mark, profile]) => ({ part_mark, profile }))

describe('kit-allocation', () => {
  beforeEach(() => { tagId = 0 })

  it('demand = per-set qty × effectiveQty(assembly qty) (null/0 → 1, decimals round)', () => {
    const r = allocateKits([
      asm(1, 'A1', zone(1, 1), 3, [['p1', 'PL10*100', 2]]),
      asm(2, 'A2', zone(1, 1), null, [['p2', 'PL10*100', 4]]),
      asm(3, 'A3', zone(1, 1), '2.6', [['p3', 'PL10*100', 1]]),
    ], [], [])
    expect(r.assemblies.map(a => a.lines[0].demand)).toEqual([6, 4, 3])
  })

  it('only plate parts count (PL / PLT, any case); an assembly with none is NO_PLATE_PARTS', () => {
    const r = allocateKits([
      asm(1, 'A1', zone(1, 1), 1, [['p1', 'pl12', 1], ['b1', 'H200x100', 1], ['p2', ' PLT 8', 1]]),
      asm(2, 'A2', zone(1, 1), 1, [['b2', 'SHS100', 1]]),
    ], [], [])
    expect(r.assemblies[0].lines.map(l => l.mark)).toEqual(['p1', 'p2'])
    expect(r.assemblies[1].status).toBe('NO_PLATE_PARTS')
  })

  it('a shared mark is allocated in erection order: zone sequence (nulls last), then mark natural, then id', () => {
    const p = (q: number): [string, string, number][] => [['S-p1', 'PL10', q]]
    const assemblies = [
      asm(10, 'B-10', zone(3, null), 1, p(2)),
      asm(11, 'B-2', zone(2, 2), 1, p(2)),
      asm(12, 'B-10', zone(2, 2), 1, p(2)),
      asm(13, 'A-1', zone(1, 1), 1, p(2)),
    ]
    const r = allocateKits(assemblies, [tag('s-P1', 'CUT', 5, 0)], [])
    expect(r.assemblies.map(a => a.id)).toEqual([13, 11, 12, 10])
    expect(r.assemblies.map(a => a.lines[0].cut)).toEqual([2, 2, 1, 0])
    expect(r.assemblies.map(a => a.status)).toEqual(['CUT', 'CUT', 'PARTIAL', 'NOT_STARTED'])
  })

  it('allocation is deterministic: input order of assemblies and tags does not change the result', () => {
    const assemblies = [asm(1, 'A-2', zone(1, 1), 2, [['p', 'PL6', 3]]), asm(2, 'A-1', zone(1, 1), 1, [['p', 'PL6', 3]])]
    const tags = [tag('p', 'CUT', 4, 2), tag('p', 'ISSUED', 3), tag('p', 'DRAFT', 1)]
    const a = allocateKits(assemblies, tags, [])
    const b = allocateKits([...assemblies].reverse(), [...tags].reverse(), [])
    expect(b).toEqual(a)
  })

  it('sorted pieces go to the earliest kits first; COMPLETE needs every line sorted, CUT every line cut', () => {
    const assemblies = [
      asm(1, 'K1', zone(1, 1), 1, [['p1', 'PL8', 2], ['p2', 'PL8', 1]]),
      asm(2, 'K2', zone(1, 2), 1, [['p1', 'PL8', 2]]),
    ]
    const r = allocateKits(assemblies, [tag('p1', 'CUT', 4, 3), tag('p2', 'CUT', 1, 1)], [])
    const [k1, k2] = r.assemblies
    expect(k1.lines.map(l => [l.mark, l.sorted, l.cut])).toEqual([['p1', 2, 2], ['p2', 1, 1]])
    expect(k1.status).toBe('COMPLETE')
    expect([k2.lines[0].sorted, k2.lines[0].cut]).toEqual([1, 2])
    expect(k2.status).toBe('CUT')
  })

  it('missing pieces say where they stand: issued, reserved, waiting for a plate, not nested', () => {
    const r = allocateKits(
      [asm(1, 'K1', zone(1, 1), 10, [['p1', 'PL8', 1]])],
      [tag('p1', 'CUT', 2), tag('p1', 'DRAFT', 3), tag('p1', 'RESERVED', 1), tag('p1', 'ISSUED', 2)],
      [],
    )
    expect(r.assemblies[0].lines[0]).toMatchObject({ demand: 10, cut: 2, sorted: 0, issued: 2, reserved: 1, waiting_plate: 3, not_nested: 2 })
    expect(r.assemblies[0].status).toBe('PARTIAL')
  })

  it('unmatched tags go to their own bucket with a reason and never feed a kit', () => {
    const r = allocateKits(
      [asm(1, 'K1', zone(1, 1), 1, [['p1', 'PL8', 1]])],
      [tag(null, 'CUT', 1), tag('  ', 'CUT', 1), tag('x9', 'CUT', 1), tag('b1', 'CUT', 1), tag('p7', 'DRAFT', 2), tag('p1', 'CUT', 1)],
      bom(['p1', 'PL8'], ['b1', 'H300'], ['p7', 'PL10']),
    )
    expect(r.unmatched.map(u => u.reason)).toEqual(['NO_MARK', 'NO_MARK', 'NOT_IN_BOM', 'NOT_PLATE', 'NO_ASSEMBLY'])
    expect(r.assemblies[0].status).toBe('CUT')
  })

  it('marks match ignoring case and spaces (markKey), the same rule as CP-Plate-Test', () => {
    const r = allocateKits([asm(1, 'K1', zone(1, 1), 1, [['A-p 53', 'PL8', 1]])], [tag(' a-P53 ', 'CUT', 1, 1)], [])
    expect(r.unmatched).toEqual([])
    expect(r.assemblies[0].status).toBe('COMPLETE')
  })

  it('cut pieces beyond the project demand are reported as surplus', () => {
    const r = allocateKits([asm(1, 'K1', zone(1, 1), 1, [['p1', 'PL8', 2]])], [tag('p1', 'CUT', 5, 4), tag('p1', 'DRAFT', 9)], [])
    expect(r.surplus).toEqual([{ key: 'P1', mark: 'p1', demand: 2, cut: 5, sorted: 4, surplus: 3 }])
  })

  it('qty_sorted above qty (bad data) counts as qty, never more', () => {
    const r = allocateKits([asm(1, 'K1', zone(1, 1), 1, [['p1', 'PL8', 5]])], [tag('p1', 'CUT', 2, 9)], [])
    expect(r.assemblies[0].lines[0]).toMatchObject({ sorted: 2, cut: 2 })
  })

  it('kitStatus ladder', () => {
    expect(kitStatus([])).toBe('NO_PLATE_PARTS')
    expect(kitStatus([{ demand: 2, cut: 0, sorted: 0 }])).toBe('NOT_STARTED')
    expect(kitStatus([{ demand: 2, cut: 1, sorted: 0 }])).toBe('PARTIAL')
    expect(kitStatus([{ demand: 2, cut: 2, sorted: 1 }])).toBe('CUT')
    expect(kitStatus([{ demand: 2, cut: 2, sorted: 2 }])).toBe('COMPLETE')
  })

  it('erectionOrder puts null sequences last', () => {
    expect(erectionOrder({ id: 1, mark: 'A', zone: zone(1, null) }, { id: 2, mark: 'B', zone: zone(2, 9) })).toBeGreaterThan(0)
  })

  it('orderProjectCode: curated code first, else the order number without its "-n" suffix', () => {
    expect(orderProjectCode({ project_code: ' 0x225 ', order_number: 'OTHER' })).toBe('0X225')
    expect(orderProjectCode({ project_code: null, order_number: '0X225-1' })).toBe('0X225')
    expect(orderProjectCode({ project_code: '', order_number: '0X197' })).toBe('0X197')
    expect(orderProjectCode({ project_code: null, order_number: null })).toBeNull()
  })
})
