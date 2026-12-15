import { uploadGaps, manualPrefill, manualEntryAttrs, manualMissingLength, manualToParts, MANUAL_LENGTH_REQUIRED, type ManualPartInput } from './manual-parts'
import type { NcDetail } from './nc-parser'
import type { ParsedBomFile } from './xlsx-parser.service'
import type { BomDocType } from './filename-classifier'

type Apl = { assembly_mark: string; part_mark: string; qty?: number; profile?: string; grade?: string; weight_kg?: number }
function parsedOf(o: { asm?: { assembly_mark: string; qty?: number }[]; apl?: Apl[]; parts?: { part_mark: string; manual?: boolean }[] | null }) {
  const m = new Map<BomDocType, ParsedBomFile>()
  if (o.asm) m.set('ASSEMBLY_LIST', { docType: 'ASSEMBLY_LIST', assemblies: o.asm, parts: [], assemblyParts: [] })
  if (o.apl) m.set('ASSEMBLY_PART_LIST', { docType: 'ASSEMBLY_PART_LIST', assemblies: [], parts: [], assemblyParts: o.apl.map((a, i) => ({ ...a, sequence: i + 1 })) })
  if (o.parts) m.set('PART_LIST', { docType: 'PART_LIST', assemblies: [], parts: o.parts, assemblyParts: [] })
  return m
}
const nc = (o: Partial<NcDetail> = {}): NcDetail => ({
  partMark: 'p1', grade: 'SS400', qty: 6, profileBase: 'PL16', lengthMm: 200, weightKg: 125.6,
  orderNo: null, code: 'B', widthMm: null, thicknessMm: 16, unitWeight: 125.6, areaM2: null, pieceWeightKg: 9.5, cutLengthMm: null, holes: [],
  ...o,
})

describe('uploadGaps', () => {
  const asm = [{ assembly_mark: 'A1' }, { assembly_mark: 'A2' }]
  it('lists APL parts that no list covers, in APL order, once each', () => {
    const p = parsedOf({ asm, apl: [{ assembly_mark: 'A1', part_mark: 'p2' }, { assembly_mark: 'A2', part_mark: 'p1' }, { assembly_mark: 'A2', part_mark: 'p2' }], parts: [{ part_mark: 'p1' }] })
    expect(uploadGaps(p, [], [])).toMatchObject({ unmatchedPartMarks: ['p2'], needManual: ['p2'], unmatchedAssemblyMarks: [], manualNotNeeded: [], duplicates: [] })
  })
  it('a zone part covers a part only when a Part List file came (rule 2)', () => {
    const apl = [{ assembly_mark: 'A1', part_mark: 'old' }]
    expect(uploadGaps(parsedOf({ asm, apl, parts: [{ part_mark: 'x' }] }), [{ part_mark: 'old' }], []).unmatchedPartMarks).toEqual([])
    expect(uploadGaps(parsedOf({ asm, apl }), [{ part_mark: 'old' }], []).unmatchedPartMarks).toEqual(['old'])
  })
  it('an APL with no Part List: every part is unmatched', () => {
    const p = parsedOf({ asm, apl: [{ assembly_mark: 'A1', part_mark: 'p1' }, { assembly_mark: 'A1', part_mark: 'p2' }] })
    expect(uploadGaps(p, [], []).unmatchedPartMarks).toEqual(['p1', 'p2'])
  })
  it('assemblies in the APL but not in the Assembly List are unmatched (Separate: the merged MAIN + ACC list)', () => {
    const p = parsedOf({ asm: [{ assembly_mark: 'M1' }, { assembly_mark: 'C1' }], apl: [{ assembly_mark: 'M1', part_mark: 'p1' }, { assembly_mark: 'C1', part_mark: 'p1' }, { assembly_mark: 'Z9', part_mark: 'p1' }], parts: [{ part_mark: 'p1' }] })
    expect(uploadGaps(p, [], []).unmatchedAssemblyMarks).toEqual(['Z9'])
  })
  it('manual marks cover the part; manual rows in PART_LIST do not count as the file', () => {
    const p = parsedOf({ asm, apl: [{ assembly_mark: 'A1', part_mark: 'p9' }], parts: [{ part_mark: 'p9', manual: true }] })
    expect(uploadGaps(p, [], ['p9'])).toMatchObject({ unmatchedPartMarks: [], needManual: ['p9'], manualNotNeeded: [] })
  })
  it('flags a manual mark nothing needs, and one sent twice', () => {
    const p = parsedOf({ asm, apl: [{ assembly_mark: 'A1', part_mark: 'p1' }], parts: [{ part_mark: 'p1' }] })
    expect(uploadGaps(p, [], ['p1', 'ghost', 'ghost'])).toMatchObject({ manualNotNeeded: ['p1', 'ghost'], duplicates: ['ghost'] })
  })
})

describe('manualPrefill', () => {
  const asm = [{ assembly_mark: 'DF1', qty: 3 }, { assembly_mark: 'DF2' }]
  it('qty = Σ assembly qty × row qty (missing → 1); profile/grade/weight from the first row; used_by with per-assembly qty', () => {
    const p = parsedOf({ asm, apl: [
      { assembly_mark: 'DF1', part_mark: 'p1', qty: 2, profile: 'PL8x75', grade: 'HY370', weight_kg: 1.18 },
      { assembly_mark: 'DF2', part_mark: 'p1', profile: 'PL8x75', grade: 'HY370', weight_kg: 1.18 },
    ] })
    const [r] = manualPrefill(p, ['p1'], new Map())
    expect(r).toMatchObject({ part_mark: 'p1', qty: 7, profile: 'PL8x75', grade: 'HY370', weight_kg: 1.18, length_mm: null, used_by: ['DF1 ×2', 'DF2 ×1'], conflicts: [], nc_file: null, slot: null })
  })
  it('disagreeing rows: first value + a conflict note', () => {
    const p = parsedOf({ asm, apl: [{ assembly_mark: 'DF1', part_mark: 'p1', profile: 'PL8', weight_kg: 1 }, { assembly_mark: 'DF2', part_mark: 'p1', profile: 'PL10', weight_kg: 1 }] })
    const [r] = manualPrefill(p, ['p1'], new Map())
    expect(r.profile).toBe('PL8')
    expect(r.conflicts).toEqual(['profile: PL8 / PL10'])
  })
  it('an NC file fills qty, grade, length; a plate keeps the APL per-piece weight', () => {
    const p = parsedOf({ asm, apl: [{ assembly_mark: 'DF1', part_mark: 'p1', qty: 1, profile: 'PL16x200', grade: 'A36', weight_kg: 12.3 }] })
    const [r] = manualPrefill(p, ['p1'], new Map([['p1', { nc: nc(), file: 'p1.nc1' }]]))
    expect(r).toMatchObject({ qty: 6, grade: 'SS400', length_mm: 200, weight_kg: 12.3, profile: 'PL16x200', nc_file: 'p1.nc1' })
  })
  it('slot comes from the slot map', () => {
    const p = parsedOf({ asm, apl: [{ assembly_mark: 'DF1', part_mark: 'p1' }] })
    expect(manualPrefill(p, ['p1'], new Map(), new Map([['p1', 'ACC' as const]]))[0].slot).toBe('ACC')
  })
})

describe('manual rows', () => {
  const row = (o: Partial<ManualPartInput> = {}): ManualPartInput => ({ part_mark: 'p1', profile: 'PL8x75', weight_kg: 1.2, qty: 7, length_mm: 250, ...o })
  const prefill = [{ part_mark: 'p1', slot: null, profile: 'PL8x75', grade: null, length_mm: null, weight_kg: 1.18, qty: 7, description: null, used_by: [], conflicts: [], nc_file: null }]
  const by = { id: 1, name: 'Tao' }
  it('changes = submitted vs the server prefill, old → new', () => {
    const m = manualEntryAttrs([row()], prefill, by, '2026-12-10T00:00:00.000Z')
    expect(m.get('p1')).toEqual({ by, at: '2026-12-10T00:00:00.000Z', changes: [{ field: 'length_mm', old: null, new: 250 }, { field: 'weight_kg', old: 1.18, new: 1.2 }] })
  })
  it('an untouched row has no changes; NC-owned fields are not listed', () => {
    expect(manualEntryAttrs([row({ length_mm: undefined, weight_kg: 1.18 })], prefill, by, 't').get('p1')!.changes).toEqual([])
    const withNc = [{ ...prefill[0], nc_file: 'f', length_mm: 200 }]
    expect(manualEntryAttrs([row({ length_mm: 999, qty: 1, weight_kg: 1.18 })], withNc, by, 't').get('p1')!.changes).toEqual([])
  })
  it('length flag: required without NC when on, never when off, never with an NC file', () => {
    const rows = [row({ length_mm: undefined }), row({ part_mark: 'p2', length_mm: undefined })]
    expect(MANUAL_LENGTH_REQUIRED).toBe(true)
    expect(manualMissingLength(rows, new Set(['p2']))).toEqual(['p1'])
    expect(manualMissingLength(rows, new Set(), false)).toEqual([])
    expect(manualMissingLength(rows, new Set(), true)).toEqual(['p1', 'p2'])
  })
  it('manualToParts flags rows manual and sets the slot', () => {
    expect(manualToParts([row({ description: ' bolt ' })], new Map([['p1', 'MAIN' as const]]))[0]).toMatchObject({ part_mark: 'p1', manual: true, slot: 'MAIN', description: 'bolt', qty: 7, length_mm: 250 })
  })
})
