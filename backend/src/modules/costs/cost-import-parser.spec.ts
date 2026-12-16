import * as XLSX from 'xlsx'
import { buildCostTemplate, CostLookups, parseCostWorkbook } from './cost-import-parser'

const lookups: CostLookups = {
  projects: new Map([['0X202', 1], ['0Y100', 2]]),
  zones: new Map([['1|Z01', 11]]),
  elements: new Map([['MAT-STL', 101], ['SCR-CRD', 122], ['56521', 201], ['56515', 202], ['67212', 203], ['LAB-OUT', 75]]),
  pending: new Set(['SCR-CRD', 'LAB-OUT']),
  retired: new Set(['MAT-SEC', 'MAT-PLT']),
  subs: new Map([['56521', new Set(['SHP', 'ACC'])], ['67212', new Set(['BOF', 'BIF'])]]),
}

function book(rows: unknown[][], sheet = 'Actual import'): Buffer {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheet)
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
const HEADER = ['period', 'project_code', 'zone_code (ถ้ามี)', 'element_code', 'gl_account', 'description', 'qty', 'uom', 'amount_thb', 'source_doc', 'remark']
const HEADER_SUB = ['period', 'project_code', 'element_code', 'sub_code', 'gl_account', 'description', 'amount_thb']

describe('parseCostWorkbook', () => {
  it('parses valid rows, resolves ids, keeps negatives, skips blank lines', () => {
    const { rows, errors } = parseCostWorkbook(book([
      ['ข้อมูลต้นทุน พ.ย.'], // title line above the header is fine
      HEADER,
      ['2026-11', '0x202', 'z01', 'mat-stl', '', 'H-beam', '1,000', 'kg', '35,000.456', 'PO-1', ''],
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

  it('the template parses back with only the sample row (56521 + SHP) and lists group / subs / pending', () => {
    const buf = buildCostTemplate([
      { code: '56521', name: 'Steel Accessories Usage', category: 'MATERIAL', group_code: 'MAT-STL', pending: false, subs: [{ code: 'SHP', name: 'Shape' }, { code: 'ACC', name: 'Accessory' }] },
      { code: 'LAB-DIR', name: 'ค่าแรงทางตรง', category: 'LABOR', group_code: 'LAB-DIR', pending: true, subs: [] },
    ])
    const { rows, errors } = parseCostWorkbook(buf, lookups)
    expect(errors).toEqual([])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ element_code: '56521', element_id: 201, sub_code: 'SHP', gl_account: '56521' })
    const sheet = XLSX.utils.sheet_to_json<unknown[]>(XLSX.read(buf).Sheets['Cost elements'], { header: 1, defval: '' })
    expect(sheet[0]).toEqual(['code', 'name', 'category', 'group', 'sub_codes', 'pending'])
    expect(sheet[1]).toEqual(['56521', 'Steel Accessories Usage', 'MATERIAL', 'MAT-STL', 'SHP = Shape; ACC = Accessory', ''])
    expect(sheet[2]).toEqual(['LAB-DIR', 'ค่าแรงทางตรง', 'LABOR', 'LAB-DIR', '', 'ยังไม่มีเลขบัญชี'])
  })

  it('account element: sub_code validated, auto sub from account rules, gl_account stored as plain digits', () => {
    const { rows, errors, warnings } = parseCostWorkbook(book([
      HEADER_SUB,
      ['2026-11', '0X202', '56521', 'acc', 'ACC.56521', 'bolt', 10],
      ['2026-11', '0X202', '56521', '', '', 'H-beam', 20],
      ['2026-11', '0X202', '67212', '', '', 'Fabrication BIF', 30],
      ['2026-11', '0X202', '67212', '', '', 'Fabrication', 40],
      ['2026-11', '0X202', '56515', '', '', 'plate', 50],
      ['2026-11', '0X202', 'LAB-OUT', '', '', 'labour', 60],
    ]), lookups)
    expect(errors).toEqual([])
    expect(rows.map(r => [r.element_id, r.sub_code, r.gl_account])).toEqual([
      [201, 'ACC', '56521'], [201, null, '56521'], [203, 'BIF', '67212'], [203, null, '67212'], [202, null, '56515'], [75, null, null],
    ])
    expect(warnings).toHaveLength(1) // 56521 without a sub hint: one grouped warning
    expect(warnings[0].message).toMatch(/56521 1 แถว/)
  })

  it('unknown sub_code and a gl_account that disagrees with the account are row errors', () => {
    const { rows, errors } = parseCostWorkbook(book([
      HEADER_SUB,
      ['2026-11', '0X202', '56521', 'XYZ', '', '', 10],
      ['2026-11', '0X202', '56515', 'SHP', '', '', 10],
      ['2026-11', '0X202', '56515', '', '56521', '', 10],
    ]), lookups)
    expect(rows).toEqual([])
    expect(errors.map(e => e.row)).toEqual([2, 3, 4])
    expect(errors[0].message).toMatch(/sub_code XYZ.*SHP, ACC/)
    expect(errors[1].message).toMatch(/sub_code SHP ของ 56515/)
    expect(errors[2].message).toMatch(/gl_account 56521 ไม่ตรงกับ element_code 56515/)
  })

  it('retired code with gl_account resolves to the account (+ sub from the old code) with one warning', () => {
    const { rows, errors, warnings } = parseCostWorkbook(book([
      HEADER_SUB,
      ['2026-11', '0X202', 'MAT-SEC', '', 'ACC.56521', 'bolt', 10],
      ['2026-11', '0X202', 'mat-sec', '', '56521', 'nut', 11],
    ]), lookups)
    expect(errors).toEqual([])
    expect(rows.map(r => [r.element_id, r.element_code, r.sub_code, r.gl_account])).toEqual([[201, '56521', 'ACC', '56521'], [201, '56521', 'ACC', '56521']])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatchObject({ row: 2 })
    expect(warnings[0].message).toMatch(/MAT-SEC เลิกใช้แล้ว — 2 แถวนับเป็นบัญชี 56521/)
  })

  it('retired code without gl_account is a row error naming the account to use', () => {
    const { rows, errors } = parseCostWorkbook(book([
      HEADER_SUB,
      ['2026-11', '0X202', 'MAT-SEC', '', '', 'bolt', 10],
      ['2026-11', '0X202', 'MAT-PLT', '', '99999', 'plate', 10],
    ]), lookups)
    expect(rows).toEqual([])
    expect(errors[0].message).toMatch(/MAT-SEC เลิกใช้แล้ว — ใส่ element_code เป็นบัญชี 56521 และ sub_code ACC/)
    expect(errors[1].message).toMatch(/ไม่พบบัญชี 99999/)
  })
})
