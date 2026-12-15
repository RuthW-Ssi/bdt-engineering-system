import 'reflect-metadata' // @Type() needs it; the Nest app loads it via @nestjs/core
import { BadRequestException } from '@nestjs/common'
import { parseManualPartsField, parseKeepField, parseBaseField, parseRenamesField, parseRevsField, UPLOAD_FILE_FIELDS, NC_FILE_FIELDS } from './upload-body'
import { manualMissingLength } from './manual-parts'
import { SEPARATE_DOC_TYPES } from './filename-classifier'

describe('upload body fields', () => {
  it('revs: absent/empty → [], JSON list → edits, anything else → 400 in Thai', () => {
    expect(parseRevsField(undefined)).toEqual([])
    expect(parseRevsField('')).toEqual([])
    expect(parseRevsField('[{"mark":"B1","rev":2}]')).toEqual([{ mark: 'B1', rev: 2 }])
    expect(() => parseRevsField('{oops')).toThrow(new BadRequestException('revs: อ่านค่าไม่ได้'))
    expect(() => parseRevsField('[{"mark":"B1","rev":"2"}]')).toThrow(new BadRequestException('revs: ค่าที่ส่งมาไม่ถูกต้อง'))
  })
  it('base_dispatch_id: absent → undefined (no stale check), "null"/"" → null, number text → number', () => {
    expect(parseBaseField(undefined)).toBeUndefined()
    expect(parseBaseField('null')).toBeNull()
    expect(parseBaseField('')).toBeNull()
    expect(parseBaseField('42')).toBe(42)
    expect(() => parseBaseField('x')).toThrow(new BadRequestException('base_dispatch_id: ต้องเป็นตัวเลข'))
  })
  it('bom_files fits the biggest upload: 6 separate-mode lists + Main and Acc Dispatch Notes', () => {
    expect(UPLOAD_FILE_FIELDS.find(f => f.name === 'bom_files')!.maxCount).toBe(SEPARATE_DOC_TYPES.length + 2)
  })
})

// QA-05 (2026-11-30): renames ride along with the upload
describe('parseRenamesField', () => {
  it('empty → no pairs', () => {
    expect(parseRenamesField(undefined)).toEqual([])
    expect(parseRenamesField('')).toEqual([])
  })
  it('reads the review page pairs, keep optional', () => {
    expect(parseRenamesField('[{"kind":"ASSEMBLY","from_mark":"RF21","to_mark":"RF20"},{"kind":"PART","from_mark":"w21","to_mark":"w15","keep":"old"}]'))
      .toEqual([{ kind: 'ASSEMBLY', from_mark: 'RF21', to_mark: 'RF20' }, { kind: 'PART', from_mark: 'w21', to_mark: 'w15', keep: 'old' }])
  })
  it('bad JSON or a bad pair → 400', () => {
    expect(() => parseRenamesField('{')).toThrow(BadRequestException)
    expect(() => parseRenamesField('{"kind":"ASSEMBLY"}')).toThrow(BadRequestException)
    expect(() => parseRenamesField('[{"kind":"X","from_mark":"a","to_mark":"b"}]')).toThrow(BadRequestException)
    expect(() => parseRenamesField('[{"kind":"ASSEMBLY","from_mark":"","to_mark":"b"}]')).toThrow(BadRequestException)
  })
  it('keep: absent → empty lists; JSON {assemblies, parts} → the lists; bad shape or marks → 400', () => {
    expect(parseKeepField(undefined)).toEqual({ assemblies: [], parts: [] })
    expect(parseKeepField('')).toEqual({ assemblies: [], parts: [] })
    expect(parseKeepField('{"assemblies":["RF1"],"parts":["p1","p2"]}')).toEqual({ assemblies: ['RF1'], parts: ['p1', 'p2'] })
    expect(parseKeepField('{"parts":["p1"]}')).toEqual({ assemblies: [], parts: ['p1'] })
    expect(() => parseKeepField('{oops')).toThrow(new BadRequestException('keep: อ่านค่าไม่ได้'))
    expect(() => parseKeepField('[]')).toThrow(new BadRequestException('keep: ค่าที่ส่งมาไม่ถูกต้อง'))
    expect(() => parseKeepField('{"assemblies":[1]}')).toThrow(new BadRequestException('keep: ค่าที่ส่งมาไม่ถูกต้อง'))
    expect(() => parseKeepField(JSON.stringify({ assemblies: ['x'.repeat(61)] }))).toThrow(BadRequestException)
    expect(() => parseKeepField(JSON.stringify({ assemblies: [''] }))).toThrow(BadRequestException)
    expect(() => parseKeepField(JSON.stringify({ parts: Array(5001).fill('p') }))).toThrow(BadRequestException)
  })
  it('later NC upload takes only nc_files, same 1500 limit as the upload', () => {
    expect(NC_FILE_FIELDS).toEqual([{ name: 'nc_files', maxCount: 1500 }])
    expect(UPLOAD_FILE_FIELDS.find(f => f.name === 'nc_files')!.maxCount).toBe(1500)
  })
})

describe('parseManualPartsField (2026-12-10)', () => {
  const row = (o: object = {}) => ({ part_mark: 'p1', profile: ' PL8x75 ', weight_kg: 1.18, qty: 7, length_mm: 250, ...o })
  const parse = (...rows: object[]) => parseManualPartsField(JSON.stringify(rows))
  it('absent → []; a good row is trimmed, empty optionals dropped, unknown keys dropped', () => {
    expect(parseManualPartsField(undefined)).toEqual([])
    expect(parseManualPartsField('')).toEqual([])
    expect(parse(row({ grade: '', description: '  bolt ', slot: 'ACC', length_mm: null }))).toEqual([{ part_mark: 'p1', profile: 'PL8x75', weight_kg: 1.18, qty: 7, description: 'bolt' }])
  })
  it('bad JSON or not a list → 400', () => {
    expect(() => parseManualPartsField('{oops')).toThrow(new BadRequestException('manual_parts: อ่านค่าไม่ได้'))
    expect(() => parseManualPartsField('{}')).toThrow(new BadRequestException('manual_parts: ค่าที่ส่งมาไม่ถูกต้อง'))
  })
  it('lengths: mark 1–60, profile 1–60 after trim, grade ≤ 20, description ≤ 200', () => {
    expect(() => parse(row({ part_mark: '' }))).toThrow(BadRequestException)
    expect(() => parse(row({ part_mark: 'x'.repeat(61) }))).toThrow(BadRequestException)
    expect(parse(row({ part_mark: 'x'.repeat(60) }))).toHaveLength(1)
    expect(() => parse(row({ profile: '   ' }))).toThrow(BadRequestException)
    expect(() => parse(row({ profile: 'x'.repeat(61) }))).toThrow(BadRequestException)
    expect(() => parse(row({ grade: 'x'.repeat(21) }))).toThrow(BadRequestException)
    expect(() => parse(row({ description: 'x'.repeat(201) }))).toThrow(BadRequestException)
  })
  it('numbers: weight > 0, ≤ 3 decimals; length > 0, ≤ 2 decimals; qty whole 1–1,000,000', () => {
    expect(() => parse(row({ weight_kg: 0 }))).toThrow(BadRequestException)
    expect(() => parse(row({ weight_kg: 1.1234 }))).toThrow(BadRequestException)
    expect(() => parse(row({ weight_kg: 1000000000 }))).toThrow(BadRequestException)
    expect(parse(row({ weight_kg: 0.001 }))).toHaveLength(1)
    expect(() => parse(row({ length_mm: 0 }))).toThrow(BadRequestException)
    expect(() => parse(row({ length_mm: 1.234 }))).toThrow(BadRequestException)
    expect(() => parse(row({ length_mm: 100000000 }))).toThrow(BadRequestException)
    expect(() => parse(row({ qty: 0 }))).toThrow(BadRequestException)
    expect(() => parse(row({ qty: 1.5 }))).toThrow(BadRequestException)
    expect(() => parse(row({ qty: 1000001 }))).toThrow(BadRequestException)
    expect(() => parse(row({ weight_kg: '1' }))).toThrow(BadRequestException)
  })
  it('more than 5000 rows → 400', () => {
    expect(() => parse(...Array(5001).fill(row()))).toThrow(BadRequestException)
  })
  it('BDT-D-08 flag: Length required only without an NC file when on; off → never', () => {
    const rows = [{ part_mark: 'p1', profile: 'PL', weight_kg: 1, qty: 1 }, { part_mark: 'p2', profile: 'PL', weight_kg: 1, qty: 1 }]
    expect(manualMissingLength(rows, new Set(['p2']), true)).toEqual(['p1'])
    expect(manualMissingLength(rows, new Set(), false)).toEqual([])
  })
})

describe('later-NC route fields', () => {
  const { parseDispatchIdField, parseRequiredBaseField, assertNc1Names } = require('./upload-body')
  it('dispatch_id: digits only', () => {
    expect(parseDispatchIdField('12')).toBe(12)
    for (const bad of ['12abc', '1.5', '-3', '', undefined, '1e3']) expect(() => parseDispatchIdField(bad)).toThrow(BadRequestException)
  })
  it('base_dispatch_id on save: missing → 400 "required"; non-digits → 400', () => {
    expect(parseRequiredBaseField('5')).toBe(5)
    expect(() => parseRequiredBaseField(undefined)).toThrow('base_dispatch_id is required')
    expect(() => parseRequiredBaseField('')).toThrow(BadRequestException)
    expect(() => parseRequiredBaseField('5x')).toThrow(BadRequestException)
  })
  it('only .nc1 names pass', () => {
    expect(() => assertNc1Names(['A.nc1', 'b.NC1'])).not.toThrow()
    expect(() => assertNc1Names(['A.nc1', 'b.pdf'])).toThrow(BadRequestException)
  })
})

describe('assertNcUploadFiles (CPP-T01 security #5)', () => {
  const { assertNcUploadFiles, NC1_MAX_BYTES } = require('./upload-body')
  const f = (originalname: string, bytes = 900) => ({ originalname, buffer: Buffer.alloc(bytes) })
  it('real NC1 sizes pass: 64 KB exactly is the limit (real files are 1–6 KB)', () => {
    expect(NC1_MAX_BYTES).toBe(65536)
    expect(() => assertNcUploadFiles([f('A.nc1', 5655), f('b.NC1', 65536)])).not.toThrow()
  })
  it('a file over 64 KB → 400 naming it with its size', () => {
    expect(() => assertNcUploadFiles([f('A.nc1'), f('B.nc1', 65537)])).toThrow('NC1 files must be 64 KB or less: B.nc1 (65 KB)')
  })
  it('a name that is not .nc1 → 400', () => {
    expect(() => assertNcUploadFiles([f('A.nc1'), f('notes.txt')])).toThrow('Only .nc1 files are accepted: notes.txt')
  })
  it('a name over 255 characters → 400', () => {
    expect(() => assertNcUploadFiles([f('a'.repeat(252) + '.nc1')])).toThrow('NC file name too long (over 255 characters)')
  })
  it('no files → passes (the upload may have none)', () => {
    expect(() => assertNcUploadFiles([])).not.toThrow()
  })
})
