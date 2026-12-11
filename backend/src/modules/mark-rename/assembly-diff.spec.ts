import { diffAssemblies, loadAsmSnapshot, partLineText, type AsmSnapshot } from './assembly-diff'

const asm = (over: Partial<AsmSnapshot> = {}): AsmSnapshot => ({
  id: 1, dispatch_id: 10, mark: 'TH-CO3', qty: 2, rev: 0,
  name: 'COLUMN', length_mm: 6000, width_mm: 300, height_mm: 300, weight_kg: 812.5, surface_area_m2: 12.3,
  parts: [
    { part_mark: 'p1', profile: 'H300x300', grade: 'SS400', length_mm: 6000, qty: 1, unit_weight_kg: 564 },
    { part_mark: 'p3', profile: 'PL12x200', grade: '', length_mm: 200, qty: 4, unit_weight_kg: 3.77 },
  ],
  ...over,
})

describe('diffAssemblies', () => {
  it('a kept row copied into a new version (new id and dispatch, same rev, values and parts) is identical', () => {
    const kept = asm({ id: 55, dispatch_id: 31, rev: 2, parts: [...asm().parts].reverse() })
    expect(diffAssemblies(asm({ rev: 2 }), kept).identical).toBe(true)
  })

  it('identical rows → identical true', () => {
    expect(diffAssemblies(asm(), asm({ id: 2, dispatch_id: 11 }))).toEqual({ identical: true, renamed: false, fields: [], parts: [] })
  })

  it('TH-CO3 → 3TH-CO3 with L 6000 → 6100 → renamed, fields [{field:"ชื่อ mark",from:"TH-CO3",to:"3TH-CO3"},{field:"L",from:"6000",to:"6100"}]', () => {
    const d = diffAssemblies(asm(), asm({ mark: '3TH-CO3', length_mm: 6100 }))
    expect(d.identical).toBe(false)
    expect(d.renamed).toBe(true)
    expect(d.fields).toEqual([{ field: 'ชื่อ mark', from: 'TH-CO3', to: '3TH-CO3' }, { field: 'L', from: '6000', to: '6100' }])
    expect(d.parts).toEqual([])
  })

  it('part p3 renamed to p4 → renamed true, parts change', () => {
    const now = asm({ parts: [asm().parts[0], { ...asm().parts[1], part_mark: 'p4', qty: 6 }] })
    const d = diffAssemblies(asm(), now, new Map([['p3', 'p4']]))
    expect(d.identical).toBe(false)
    expect(d.renamed).toBe(true)
    expect(d.fields).toEqual([])
    expect(d.parts).toEqual([{ action: 'change', part_mark: 'p3', changes: [{ field: 'ชื่อ', from: 'p3', to: 'p4' }, { field: 'ต่อชุด', from: '4', to: '6' }] }])
  })

  it('rev 0 → 1 only → identical false', () => {
    const d = diffAssemblies(asm(), asm({ rev: 1 }))
    expect(d).toEqual({ identical: false, renamed: false, fields: [{ field: 'rev', from: '0', to: '1' }], parts: [] })
  })

  it('without a rename map a renamed part is remove + add (the add carries the part)', () => {
    const now = asm({ parts: [asm().parts[0], { ...asm().parts[1], part_mark: 'p4' }] })
    const d = diffAssemblies(asm(), now)
    expect(d.renamed).toBe(false)
    expect(d.parts).toEqual([
      { action: 'remove', part_mark: 'p3', changes: [] },
      { action: 'add', part_mark: 'p4', changes: [], part: now.parts[1] },
    ])
  })

  it('two old parts mapped to one new part: the first claims it, the second is a remove', () => {
    const now = asm({ parts: [{ ...asm().parts[0], part_mark: 'p9' }] })
    const d = diffAssemblies(asm(), now, new Map([['p1', 'p9'], ['p3', 'p9']]))
    expect(d.parts).toEqual([
      { action: 'change', part_mark: 'p1', changes: [{ field: 'ชื่อ', from: 'p1', to: 'p9' }] },
      { action: 'remove', part_mark: 'p3', changes: [] },
    ])
  })

  it('sets, every value and part values use the History labels', () => {
    const now = asm({ qty: 3, name: null, weight_kg: 900, parts: [{ ...asm().parts[0], profile: 'H350x350', grade: '', length_mm: 6100, unit_weight_kg: 600 }, asm().parts[1]] })
    const d = diffAssemblies(asm(), now)
    expect(d.fields).toEqual([
      { field: 'ชุด', from: '2', to: '3' },
      { field: 'Name', from: 'COLUMN', to: '—' },
      { field: 'kg/ชุด', from: '812.5', to: '900' },
    ])
    expect(d.parts).toEqual([{ action: 'change', part_mark: 'p1', changes: [
      { field: 'profile', from: 'H300x300', to: 'H350x350' },
      { field: 'grade', from: 'SS400', to: '—' },
      { field: 'L', from: '6000', to: '6100' },
      { field: 'kg', from: '564', to: '600' },
    ] }])
  })
})

describe('partLineText', () => {
  it('matches the MO History part format', () => {
    expect(partLineText(asm().parts[0])).toBe('p1 H300x300 SS400 L6000 ×1/ชุด 564 kg/ชิ้น')
    expect(partLineText(asm().parts[1])).toBe('p3 PL12x200 L200 ×4/ชุด 3.77 kg/ชิ้น')
  })
})

describe('loadAsmSnapshot', () => {
  it('reads Decimals and parts in sequence order', async () => {
    const db: any = { bom_assembly: { findUniqueOrThrow: jest.fn().mockResolvedValue({
      id: 7, dispatch_id: 3, assembly_mark: 'RF10', qty: '2.000', rev: 1, name: ' RAFTER ', length_mm: '6000.00', width_mm: null, height_mm: '400.00', weight_kg: '512.300', surface_area_m2: '10.1000',
      assembly_parts: [{ qty: '2.000', part: { part_mark: 'a1', profile: 'PL10x100', grade: null, length_mm: '100.00', weight_kg: '0.785' } }],
    }) } }
    await expect(loadAsmSnapshot(db, 7)).resolves.toEqual({
      id: 7, dispatch_id: 3, mark: 'RF10', qty: 2, rev: 1, name: 'RAFTER', length_mm: 6000, width_mm: null, height_mm: 400, weight_kg: 512.3, surface_area_m2: 10.1,
      parts: [{ part_mark: 'a1', profile: 'PL10x100', grade: '', length_mm: 100, qty: 2, unit_weight_kg: 0.785 }],
    })
    expect(db.bom_assembly.findUniqueOrThrow).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 7 } }))
  })
})
