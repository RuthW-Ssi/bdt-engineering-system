import 'reflect-metadata' // @Type() needs it; the Nest app loads it via @nestjs/core
import { BadRequestException } from '@nestjs/common'
import { parseBaseField, parseRenamesField, parseRevsField, UPLOAD_FILE_FIELDS } from './upload-body'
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
})
