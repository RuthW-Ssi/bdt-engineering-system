import * as XLSX from 'xlsx'
import * as fs from 'fs'
import { parseRateRegister } from './rate-register-parser'

const HEADER = ['rate_id', 'product_type', 'process', 'workcenter / input', 'rate_type', 'uom', 'value', 'basis', 'source_period', 'source_ref', 'sample_size', 'version', 'effective_from', 'effective_to', 'status', 'changed_by', 'approved_by', 'change_note']
const row = (id: string, over: Record<number, unknown> = {}) => {
  const r: unknown[] = [id, 'ทุกชนิด (ยังไม่แยก)', 'Plasma', 'CNC Plate 01 - Plasma', 'cost per kg', 'THB/kg', 0.848364093204239, 'ASSUMPTION', null, 'src', null, 'v1.2', new Date(Date.UTC(2026, 11, 16)), null, 'APPROVED', null, null, null]
  Object.entries(over).forEach(([i, v]) => { r[Number(i)] = v })
  return r
}
function book(rows: unknown[][], sheet = 'Rate register'): Buffer {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), sheet)
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellDates: true }) as Buffer
}

describe('parseRateRegister', () => {
  it('reads rows by header name, skips blank rate_id, ignores the file status', () => {
    const { rows, errors } = parseRateRegister(book([HEADER, row('R001'), row('R002'), [], row('R040', { 6: 1000, 5: 'm' })]))
    expect(errors).toEqual([])
    expect(rows.map(r => r.rate_code)).toEqual(['R001', 'R002', 'R040'])
    expect(rows[0]).toMatchObject({ value: 0.848364093204239, basis: 'ASSUMPTION', effective_from: '2026-12-16', file_version: 'v1.2', workcenter: 'CNC Plate 01 - Plasma' })
    expect(rows[0]).not.toHaveProperty('status')
  })

  it('reports a missing sheet', () => {
    expect(parseRateRegister(book([HEADER], 'Other')).errors[0].message).toMatch(/Rate register/)
  })

  it('rejects a bad basis, bad value, duplicate id and missing column with the row number', () => {
    const { errors } = parseRateRegister(book([HEADER, row('R001', { 7: 'GUESS' }), row('R002', { 6: 'abc' }), row('R003'), row('R003')]))
    expect(errors.map(e => e.row)).toEqual([2, 3, 5])
    expect(parseRateRegister(book([HEADER.filter(h => h !== 'uom')])).errors[0].message).toMatch(/uom/)
  })

  it('rejects out-of-range value / sample_size and impossible dates; accepts a real date', () => {
    const { errors } = parseRateRegister(book([HEADER, row('R001', { 6: 1e12 }), row('R002', { 10: 2147483648 }), row('R003', { 12: '2026-02-31' }), row('R004', { 12: '2026-02-28' }), row('R005', { 10: -1 }), row('R006', { 10: 2147483647 })]))
    expect(errors.map(e => e.row)).toEqual([2, 3, 4, 6])
  })

  const REAL = '/tmp/rates.xlsx'
  ;(fs.existsSync(REAL) ? it : it.skip)('real workbook: 56 rows, all ASSUMPTION, no errors', () => {
    const { rows, errors } = parseRateRegister(fs.readFileSync(REAL))
    expect(errors).toEqual([])
    expect(rows).toHaveLength(56)
    expect(rows.find(r => r.rate_code === 'R002')).toMatchObject({ value: 0.848364093204239, basis: 'ASSUMPTION', effective_from: '2026-12-16' })
  })
})
