import * as XLSX from 'xlsx'
import { buildPlateTemplate, computePlateWeightKg, MAX_PLATE_ROWS, PLATE_COLUMNS, parsePlateWorkbook } from './plate-import-parser'

function book(rows: unknown[][], sheet = 'Plates'): Buffer {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[...PLATE_COLUMNS], ...rows]), sheet)
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
const ok = ['SC-PL-000871', 'MILL_PLATE', 'SS400', 12, 2438, 6096, 1400.2, 'H2412345', '', '', 'MC-24-0098', 'SSI', 'GRN-1', 'WH/Plate', '']
const row = (over: Record<number, unknown> = {}) => ok.map((v, i) => (i in over ? over[i] : v))

describe('parsePlateWorkbook', () => {
  it('parses a valid row', () => {
    const { rows, errors } = parsePlateWorkbook(book([ok]))
    expect(errors).toEqual([])
    expect(rows[0]).toMatchObject({ row: 2, source_plate_no: 'SC-PL-000871', thick_mm: 12, weight_kg: 1400.2, coil_no: null, location: 'WH/Plate' })
  })

  it('upper-cases and trims source_plate_no; case-insensitive duplicates in the file are rejected', () => {
    const { rows } = parsePlateWorkbook(book([row({ 0: '  sc-pl-1 ' })]))
    expect(rows[0].source_plate_no).toBe('SC-PL-1')
    const dup = parsePlateWorkbook(book([row({ 0: 'sc-pl-1' }), row({ 0: 'SC-PL-1' })]))
    expect(dup.errors[0].message).toContain('ซ้ำ')
  })

  it('computes weight when blank', () => {
    const { rows } = parsePlateWorkbook(book([row({ 6: '' })]))
    expect(rows[0].weight_kg).toBe(computePlateWeightKg(12, 2438, 6096))
    expect(rows[0].weight_kg).toBeCloseTo(1400.005, 2)
  })

  it('template example rows pass validation', () => {
    const wb = XLSX.read(buildPlateTemplate(), { type: 'buffer' })
    expect(wb.SheetNames[0]).toBe('Plates')
    const ex = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets['Example'], { header: 1, defval: '' }).slice(1) as unknown[][]
    expect(parsePlateWorkbook(book(ex)).errors).toEqual([])
  })

  it.each([
    ['missing source_plate_no', row({ 0: '' }), 'source_plate_no'],
    ['bad source_type', row({ 1: 'WELD' }), 'source_type'],
    ['zero thickness', row({ 3: 0 }), 'thick_mm'],
    ['non numeric width', row({ 4: 'abc' }), 'width_mm'],
    ['negative weight', row({ 6: -5 }), 'weight_kg'],
    ['neither heat nor lot', row({ 7: '' }), 'heat_no'],
    ['COIL_CUT without coil', row({ 1: 'COIL_CUT' }), 'coil_no'],
    ['grade too long', row({ 2: 'X'.repeat(31) }), 'grade'],
  ])('rejects %s', (_n, r, field) => {
    const { rows, errors } = parsePlateWorkbook(book([r]))
    expect(rows).toEqual([])
    expect(errors.some(e => e.row === 2 && e.message.includes(field))).toBe(true)
  })

  it('accepts a lot instead of a heat number', () => {
    expect(parsePlateWorkbook(book([row({ 7: '', 9: 'LOT-1' })])).errors).toEqual([])
  })

  it('flags duplicate plate numbers in the file (case-insensitive)', () => {
    const { errors } = parsePlateWorkbook(book([ok, row({ 0: 'sc-pl-000871' })]))
    expect(errors).toEqual([{ row: 3, message: expect.stringContaining('ซ้ำกับแถว 2') }])
  })

  it('rejects a file over the row limit', () => {
    const many = Array.from({ length: MAX_PLATE_ROWS + 1 }, (_, i) => row({ 0: `P${i}` }))
    const { rows, errors } = parsePlateWorkbook(book(many))
    expect(rows).toEqual([])
    expect(errors[0].message).toContain(String(MAX_PLATE_ROWS))
  })

  it('accepts exactly the row limit', () => {
    const many = Array.from({ length: MAX_PLATE_ROWS }, (_, i) => row({ 0: `P${i}` }))
    expect(parsePlateWorkbook(book(many)).rows).toHaveLength(MAX_PLATE_ROWS)
  })

  it('errors on missing header columns and unreadable files', () => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['foo'], ['x']]), 'Plates')
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    expect(parsePlateWorkbook(buf).errors[0].message).toContain('source_plate_no')
    expect(parsePlateWorkbook(Buffer.from('not a spreadsheet')).rows).toEqual([])
  })

  it('ignores blank rows', () => {
    const { rows, errors } = parsePlateWorkbook(book([ok, row({ 0: '', 1: '', 2: '', 3: '', 4: '', 5: '', 6: '', 7: '', 10: '', 11: '', 12: '', 13: '' })]))
    expect(errors).toEqual([])
    expect(rows).toHaveLength(1)
  })

  it('validLocations: an unknown location is a row error listing the valid codes; known or blank passes', () => {
    const valid = ['WH/Plate', 'WH/Rack-B']
    const bad = parsePlateWorkbook(book([row({ 13: 'WH/Nowhere' })]), valid)
    expect(bad.rows).toEqual([])
    expect(bad.errors).toEqual([{ row: 2, message: expect.stringContaining('WH/Plate, WH/Rack-B') }])
    expect(parsePlateWorkbook(book([row({ 13: 'WH/Rack-B' }), row({ 0: 'X2', 13: '' })]), valid).errors).toEqual([])
    expect(parsePlateWorkbook(book([row({ 13: 'WH/Nowhere' })])).errors).toEqual([]) // no list = no check
  })
})
