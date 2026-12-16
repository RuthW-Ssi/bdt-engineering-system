import * as XLSX from 'xlsx'
import { parseMaterialProgress } from './material-progress-parser'

function book(rows: unknown[][]): Buffer {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows, { cellDates: true }), '1')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellDates: true }) as Buffer
}

// build a 18-col row: cols = { index: value }
const line = (cols: Record<number, unknown>) => {
  const r: unknown[] = Array(18).fill(null)
  for (const [k, v] of Object.entries(cols)) r[+k] = v
  return r
}
const top = (project = '0X225') => [
  ['SC Materials Progress'],
  ['Project:', project],
  [],
  [null, 'Lot', 'Descriptions'],
  line({ 3: 'Materials', 4: 'Size', 15: 'BUDGET', 16: 'ACTUAL' }),
  [],
]
const D = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12)
const parse = (rows: unknown[][], file = 'Material Progress 0X225.xlsx', proj = '0X225') =>
  parseMaterialProgress(book([...top(), ...rows]), file, proj)

describe('parseMaterialProgress', () => {
  it('maps categories A–E and ACC sub-categories to accounts (+ sub), PL lines to 56515', () => {
    const r = parse([
      line({ 0: 'A', 1: 'Shape (ACC.56521)', 16: 600 }),
      line({ 3: 'H', 4: '200x100', 10: D(2026, 9, 30), 16: 400, 17: 'note' }),
      line({ 3: 'PL16_SM520', 10: D(2026, 9, 30), 16: 200 }),
      line({ 0: 'B', 1: 'Steel Accessory', 16: 10 }),
      line({ 3: 'Bolt', 10: D(2026, 9, 30), 16: 10 }),
      line({ 1: 'Cold formed + Accessory (ACC.56524)', 16: 20 }),
      line({ 1: 'Purlin' }), // label only
      line({ 3: 'C purlin', 10: D(2026, 9, 30), 16: 20 }),
      line({ 1: 'Metal Sheet (ACC.56525)', 16: 30 }),
      line({ 3: 'Sheet', 10: D(2026, 9, 30), 16: 30 }),
      line({ 0: 'C', 1: 'Painting', 16: 1 }),
      line({ 3: 'Paint', 10: D(2026, 9, 30), 16: 1 }),
      line({ 0: 'D', 1: 'Fabrication', 16: 2 }),
      line({ 3: 'Fab', 10: D(2026, 9, 30), 16: 2 }),
      line({ 0: 'E', 1: 'Consume', 16: 3 }),
      line({ 3: 'Disc', 10: D(2026, 9, 30), 16: 3 }),
    ])
    expect(r.errors).toEqual([])
    expect(r.warnings).toEqual([])
    expect(r.rows.map(x => [x.element_code, x.sub_code, x.amount, x.gl_account])).toEqual([
      ['56521', 'SHP', 400, '56521'],
      ['56515', null, 200, '56515'],
      ['56521', 'ACC', 10, '56521'],
      ['56524', null, 20, '56524'],
      ['56525', null, 30, '56525'],
      ['56523', null, 1, '56523'],
      ['67212', null, 2, '67212'],
      ['56130', null, 3, '56130'],
    ])
    expect(r.rows[0]).toMatchObject({ description: 'H 200x100', qty: null, uom: null, remark: 'note', project_code: '0X225', period: '2026-09' })
    expect(r.rows[0].source_doc).toBe('MP r' + r.rows[0].row)
  })

  it('(ACC.nnnnn) is used only when it is an active account; D lines get BIF/BOF from the description', () => {
    const r = parseMaterialProgress(book([...top(),
      line({ 1: 'Other (ACC.56999)', 16: 5 }),
      line({ 3: 'x', 10: D(2026, 9, 30), 16: 5 }),
      line({ 1: 'Known (ACC.56999)', 16: 6 }),
      line({ 0: 'D', 1: 'Fabrication', 16: 2 }),
      line({ 3: 'Fab BIF', 10: D(2026, 9, 30), 16: 2 }),
    ]), 'Material Progress 0X225.xlsx', '0X225', new Set(['56521']))
    expect(r.errors.some(e => e.message.includes('ACC.56999'))).toBe(true)
    expect(r.rows.map(x => [x.element_code, x.sub_code])).toEqual([['67212', 'BIF']])
  })

  it('(ACC.56521) sub-category gives no SHP/ACC hint → sub_code null + one warning', () => {
    const r = parseMaterialProgress(book([...top(),
      line({ 1: 'Misc (ACC.56521)', 16: 5 }),
      line({ 3: 'x', 10: D(2026, 9, 30), 16: 5 }),
      line({ 3: 'y', 10: D(2026, 9, 30), 16: 6 }),
    ]), 'Material Progress 0X225.xlsx', '0X225', new Set(['56521']))
    expect(r.rows.map(x => [x.element_code, x.sub_code])).toEqual([['56521', null], ['56521', null]])
    expect(r.warnings.filter(w => w.includes('ไม่มีตัวบ่งชี้ SHP/ACC'))).toHaveLength(1)
  })

  it('reads text amounts with a warning, keeps negatives, skips zero', () => {
    const r = parse([
      line({ 0: 'B', 1: 'Steel Accessory', 16: 100 }),
      line({ 3: 'a', 10: D(2026, 5, 1), 16: ' 44,000.00 \n' }),
      line({ 3: 'b', 10: D(2026, 5, 1), 16: -14625 }),
      line({ 3: 'c', 10: D(2026, 5, 1), 16: 0 }),
    ])
    expect(r.rows.map(x => x.amount)).toEqual([44000, -14625])
    expect(r.warnings.some(w => w.includes('ยอดเป็นข้อความ'))).toBe(true)
  })

  it('period falls back PO -> ACTUAL delivery -> PR -> MOR, accepts d/m/yyyy, ignores other text', () => {
    const r = parse([
      line({ 0: 'B', 1: 'Steel Accessory' }),
      line({ 3: 'po', 8: D(2026, 1, 1), 9: D(2026, 2, 1), 10: D(2026, 3, 5), 12: D(2026, 4, 1), 16: 1 }),
      line({ 3: 'del', 8: D(2026, 1, 1), 9: D(2026, 2, 1), 12: '9/7/2026', 16: 1 }),
      line({ 3: 'pr', 8: D(2026, 1, 1), 9: D(2026, 2, 1), 10: 'Stock', 16: 1 }),
      line({ 3: 'mor', 8: D(2026, 1, 1), 16: 1 }),
      line({ 3: 'none', 10: 'Stock', 16: 1 }),
    ])
    expect(r.rows.map(x => x.period).slice(0, 4)).toEqual(['2026-03', '2026-07', '2026-02', '2026-01'])
    expect(r.rows[4].period).toMatch(/^\d{4}-\d{2}$/)
    expect(r.warnings.filter(w => w.includes('ใช้เดือนปัจจุบัน'))).toHaveLength(1)
  })

  it('blocks when the file name names another project', () => {
    const r = parse([line({ 0: 'B', 1: 'x' }), line({ 3: 'a', 10: D(2026, 5, 1), 16: 1 })], 'Material Progress 0X230.xlsx')
    expect(r.errors.some(e => e.message.includes('0X230'))).toBe(true)
  })

  it('warns (no block) when cell B2 names another project', () => {
    const r = parseMaterialProgress(
      book([...top('0X225'), line({ 0: 'B', 1: 'x' }), line({ 3: 'a', 10: D(2026, 5, 1), 16: 1 })]),
      'Material Progress.xlsx',
      '0X230',
    )
    expect(r.errors).toEqual([])
    expect(r.warnings.some(w => w.includes('0X225') && w.includes('0X230'))).toBe(true)
  })

  it('warns when header total differs from imported lines, and when a header amount has no lines', () => {
    const r = parse([
      line({ 0: 'B', 1: 'Steel Accessory', 16: 100 }),
      line({ 3: 'a', 10: D(2026, 5, 1), 16: 150 }),
      line({ 0: 'C', 1: 'Painting', 16: 500 }),
      line({ 0: 'D', 1: 'Fabrication', 16: 0 }),
    ])
    expect(r.warnings.find(w => w.startsWith('B '))).toMatch(/100\.00.*150\.00.*50\.00/)
    expect(r.warnings.find(w => w.startsWith('C '))).toContain('ไม่นำเข้ายอดที่หัวหมวดอย่างเดียว')
    expect(r.warnings.some(w => w.startsWith('D '))).toBe(false)
  })

  it('blocks (one error per group) when an unknown category holds an amount', () => {
    const r = parse([
      line({ 0: 'F', 1: 'Other' }),
      line({ 3: 'a', 10: D(2026, 5, 1), 16: 5 }),
      line({ 3: 'a2', 10: D(2026, 5, 1), 16: 6 }),
      line({ 0: 'B', 1: 'Steel Accessory' }),
      line({ 3: 'b', 10: D(2026, 5, 1), 16: 7 }),
    ])
    expect(r.rows.map(x => x.amount)).toEqual([7])
    expect(r.warnings.some(w => w.includes('ไม่รู้จักหมวด'))).toBe(true)
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].message).toContain('F Other')
    expect(r.errors[0].message).toContain('11.00')
    expect(r.errors[0].message).toContain('2 รายการ')
  })

  it('unknown category with +x and -x lines (net 0) is still an error', () => {
    const r = parse([
      line({ 0: 'F', 1: 'Other' }),
      line({ 3: 'a', 10: D(2026, 5, 1), 16: 5 }),
      line({ 3: 'a2', 10: D(2026, 5, 1), 16: -5 }),
      line({ 0: 'B', 1: 'Steel Accessory' }),
      line({ 3: 'b', 10: D(2026, 5, 1), 16: 7 }),
    ])
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].message).toContain('0.00')
    expect(r.errors[0].message).toContain('2 รายการ')
  })

  it('unknown category with a non-zero header and no lines is an error; zero header is only a warning', () => {
    const bad = parse([line({ 0: 'F', 1: 'Other', 16: 900 }), line({ 0: 'B', 1: 'Steel Accessory' }), line({ 3: 'b', 10: D(2026, 5, 1), 16: 7 })])
    expect(bad.errors).toHaveLength(1)
    expect(bad.errors[0].message).toContain('900.00')
    const ok = parse([line({ 0: 'F', 1: 'Other', 16: 0 }), line({ 0: 'B', 1: 'Steel Accessory' }), line({ 3: 'b', 10: D(2026, 5, 1), 16: 7 })])
    expect(ok.errors).toEqual([])
    expect(ok.warnings.some(w => w.includes('ไม่รู้จักหมวด'))).toBe(true)
  })

  it('unknown category with only empty/zero lines is a warning, not an error', () => {
    const r = parse([
      line({ 0: 'F', 1: 'Other' }),
      line({ 3: 'a', 10: D(2026, 5, 1), 16: 0 }),
      line({ 0: 'B', 1: 'Steel Accessory' }),
      line({ 3: 'b', 10: D(2026, 5, 1), 16: 7 }),
    ])
    expect(r.errors).toEqual([])
    expect(r.warnings.some(w => w.includes('ไม่รู้จักหมวด'))).toBe(true)
  })

  it.each(['(14,625)', '฿44,000'])('blocks an unreadable amount %s, naming the row and raw text', raw => {
    const r = parse([
      line({ 0: 'B', 1: 'Steel Accessory' }),
      line({ 3: 'a', 10: D(2026, 5, 1), 16: 5 }),
      line({ 3: 'bad', 10: D(2026, 5, 1), 16: raw }),
    ])
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].message).toContain(raw)
    expect(r.errors[0].message).not.toContain('แถว')
    expect(r.rows.map(x => x.amount)).toEqual([5])
  })

  it('Buddhist-era text year is converted with a warning', () => {
    const r = parse([
      line({ 0: 'B', 1: 'Steel Accessory' }),
      line({ 3: 'a', 10: '15/11/2569', 16: 5 }),
    ])
    expect(r.rows[0].period).toBe('2026-11')
    expect(r.warnings.some(w => w.includes('2569'))).toBe(true)
  })

  it('blocks when there are no ACTUAL amounts', () => {
    const r = parse([line({ 0: 'A', 1: 'Shape' }), line({ 3: 'a', 10: D(2026, 5, 1) })])
    expect(r.rows).toEqual([])
    expect(r.errors).toEqual([{ row: 0, message: 'ไม่พบยอด ACTUAL ในไฟล์' }])
  })

  it('reads supplier and MOR/PR/PO/plan/actual dates as ISO strings', () => {
    const r = parse([
      line({ 0: 'A', 1: 'Shape', 16: 100 }),
      line({ 3: 'H', 8: D(2026, 8, 1), 9: '05/08/2569', 10: D(2026, 8, 10), 11: '1/9/2026', 12: D(2026, 9, 3), 13: '  ACME  Steel ', 16: 100 }),
    ])
    expect(r.errors).toEqual([])
    expect(r.warnings).toEqual([])
    expect(r.rows[0]).toMatchObject({
      supplier: 'ACME Steel', mor_date: '2026-08-01', pr_date: '2026-08-05', po_date: '2026-08-10',
      plan_delivery: '2026-09-01', actual_delivery: '2026-09-03',
    })
  })

  it('blank or unreadable dates and supplier become null without a new warning', () => {
    const r = parse([
      line({ 0: 'A', 1: 'Shape', 16: 100 }),
      line({ 3: 'H', 9: 'TBA', 10: D(2026, 8, 10), 11: '31/02/2026', 16: 100 }),
    ])
    expect(r.warnings).toEqual([])
    expect(r.rows[0]).toMatchObject({ supplier: null, mor_date: null, pr_date: null, plan_delivery: null, actual_delivery: null, po_date: '2026-08-10' })
  })
})
