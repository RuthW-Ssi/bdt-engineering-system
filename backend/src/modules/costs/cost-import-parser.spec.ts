import * as XLSX from 'xlsx'
import { buildCostTemplate, CostLookups, parseCostWorkbook } from './cost-import-parser'

const lookups: CostLookups = {
  projects: new Map([['0X202', 1], ['0Y100', 2]]),
  zones: new Map([['1|Z01', 11]]),
  elements: new Map([['MAT-STL', 101], ['SCR-CRD', 122]]),
}

function book(rows: unknown[][], sheet = 'Actual import'): Buffer {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheet)
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
const HEADER = ['period', 'project_code', 'zone_code (ถ้ามี)', 'element_code', 'gl_account', 'description', 'qty', 'uom', 'amount_thb', 'source_doc', 'remark']

describe('parseCostWorkbook', () => {
  it('parses valid rows, resolves ids, keeps negatives, skips blank lines', () => {
    const { rows, errors } = parseCostWorkbook(book([
      ['ข้อมูลต้นทุน พ.ย.'], // title line above the header is fine
      HEADER,
      ['2026-11', '0x202', 'z01', 'mat-stl', '5101', 'H-beam', '1,000', 'kg', '35,000.456', 'PO-1', ''],
      ['', '', '', '', '', '', '', '', '', '', ''],
      ['2026/1', '0Y100', '', 'SCR-CRD', '', '', '', '', -1200, '', ''],
    ]), lookups)
    expect(errors).toEqual([])
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ row: 3, period: '2026-11', project_id: 1, zone_id: 11, element_id: 101, qty: 1000, amount: 35000.46 })
    expect(rows[1]).toMatchObject({ row: 5, period: '2026-01', project_id: 2, zone_id: null, amount: -1200, qty: null })
  })

  it('reports each bad row with its Excel row number and all its problems', () => {
    const { rows, errors } = parseCostWorkbook(book([
      HEADER,
      ['2026-13', 'NOPE', '', 'MAT-STL', '', '', '', '', 'abc', '', ''],
      ['2026-11', '0X202', 'Z99', 'XXX', '', '', 'x', '', 10, '', ''],
    ]), lookups)
    expect(rows).toEqual([])
    expect(errors).toHaveLength(2)
    expect(errors[0].row).toBe(2)
    expect(errors[0].message).toMatch(/period/)
    expect(errors[0].message).toMatch(/NOPE/)
    expect(errors[0].message).toMatch(/amount_thb/)
    expect(errors[1].row).toBe(3)
    expect(errors[1].message).toMatch(/Z99/)
    expect(errors[1].message).toMatch(/XXX/)
    expect(errors[1].message).toMatch(/qty/)
  })

  it('accepts a real Excel date in the period column', () => {
    const { rows, errors } = parseCostWorkbook(book([HEADER, [new Date(2026, 10, 1), '0X202', '', 'MAT-STL', '', '', '', '', 5, '', '']]), lookups)
    expect(errors).toEqual([])
    expect(rows[0].period).toBe('2026-11')
  })

  it('refuses a file without the required columns', () => {
    const { rows, errors } = parseCostWorkbook(book([['project_code', 'amount_thb'], ['0X202', 1]]), lookups)
    expect(rows).toEqual([])
    expect(errors[0].message).toMatch(/period/)
    expect(errors[0].message).toMatch(/element_code/)
  })

  it('refuses a file that is not a spreadsheet header at all', () => {
    expect(parseCostWorkbook(book([['a', 'b']]), lookups).errors[0].message).toMatch(/project_code/)
  })

  it('the template parses back with only the sample row', () => {
    const buf = buildCostTemplate([{ code: 'MAT-STL', name: 'เหล็ก', category: 'MATERIAL' }])
    const { rows, errors } = parseCostWorkbook(buf, lookups)
    expect(errors).toEqual([])
    expect(rows).toHaveLength(1)
    expect(rows[0].element_code).toBe('MAT-STL')
  })
})
