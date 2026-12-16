import * as fs from 'fs'
import * as XLSX from 'xlsx'
import { parseOracleBudget } from './oracle-budget-parser'

const HEAD = ['', 'Seq', 'Transaction Date', 'Source Type', 'Source Header Number', 'Org.', 'Cost Center', 'Work Center', 'Account Code', 'Activity Code',
  'Budget Code', 'Item code', 'Trans Description', 'Budget Amount', 'Actual Amount', 'Vendor Name', 'Quantity', 'Unit']
const PO = '32.PO, EXPENSE', PR = '22.PR EXPENSE', BUD = '12.Budget,Exp', GL = '91,GL Mnu & AR'
const D = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12)

function book(rows: unknown[][], head: unknown[] = HEAD): Buffer {
  const wb = XLSX.utils.book_new()
  const grid = [[], [], [], [], [null, null, null, '16 Dec 2026 14:07'], [], head, ...rows]
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(grid, { cellDates: true }), 'Budget Amount')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellDates: true }) as Buffer
}
// c = { Source Type, header no, account, activity, item, desc, budget, actual, vendor, qty, unit, date }
const ln = (o: { src: string; no?: string; acct?: string; act?: string; item?: string; desc?: string; bud?: unknown; amt?: unknown; vendor?: string; qty?: number; unit?: string; date?: Date }) => [
  null, '1', o.date ?? D(2026, 9, 30), o.src, o.no ?? '100', null, '327', '679', o.acct ?? '56524', o.act ?? '0X225', null, o.item ?? null,
  o.desc ?? 'item', o.bud ?? null, o.amt ?? null, o.vendor ?? null, o.qty ?? null, o.unit ?? null,
]
const parse = (rows: unknown[][], code = '0X225') => parseOracleBudget(book(rows), code)

describe('parseOracleBudget', () => {
  it('element = account code; sub_code 56521 ACC by BDTA item prefix (no hint → null + one grouped warning), 67212/67213 BIF/BOF by description', () => {
    const r = parse([
      ln({ src: PO, acct: '56515', amt: 1 }),
      ln({ src: PO, acct: '56521', item: 'BDTH000740', amt: 2 }),
      ln({ src: PO, acct: '56521', item: 'BDTA000012', amt: 3 }),
      ln({ src: PO, acct: '56524', amt: 4 }),
      ln({ src: PO, acct: '56523', amt: 5 }),
      ln({ src: PO, acct: '56130', amt: 6 }),
      ln({ src: PO, acct: '56170', amt: 7 }),
      ln({ src: PO, acct: '67212', amt: 8 }),
      ln({ src: PO, acct: '67210', amt: 9 }),
      ln({ src: PO, acct: '67213', amt: 10 }),
      ln({ src: PO, acct: '67216', amt: 11 }),
      ln({ src: PO, acct: '66122', amt: 12 }),
      ln({ src: PO, acct: '66903', amt: 13 }),
      ln({ src: PO, acct: '62201', amt: 14 }),
      ln({ src: PO, acct: '69324', amt: 15 }),
      ln({ src: PO, acct: '67299', amt: 16 }),
      ln({ src: PO, acct: '61412', amt: 17 }),
      ln({ src: PO, acct: '69337', amt: 18 }),
      ln({ src: PO, acct: '62102', amt: 19 }),
      ln({ src: PO, acct: '67212', amt: 20, desc: 'Fabrication BIF' }),
      ln({ src: PO, acct: '67213', amt: 21, desc: 'Paint BOF' }),
      ln({ src: PO, acct: '99999', amt: 22 }), // unknown accounts pass through — staging blocks them
    ])
    expect(r.errors).toEqual([])
    expect(r.rows.map(x => x.element_code)).toEqual([
      '56515', '56521', '56521', '56524', '56523', '56130', '56170', '67212', '67210', '67213', '67216',
      '66122', '66903', '62201', '69324', '67299', '61412', '69337', '62102', '67212', '67213', '99999',
    ])
    expect(r.rows.every(x => x.gl_account === x.element_code)).toBe(true)
    expect(r.warnings.filter(w => w.includes('56521'))).toHaveLength(1)
    expect(r.warnings.find(w => w.includes('56521'))).toContain('1 แถว')
    expect(r.rows.map(x => x.sub_code ?? '').join(',')).toBe(',,ACC,,,,,,,,,,,,,,,,,BIF,BOF,')
  })

  it('Account Code is normalised (ACC. prefix / blanks) before the element lookup', () => {
    const r = parse([ln({ src: PO, acct: 'ACC.56524', amt: 4 }), ln({ src: PO, acct: ' acc.56515 ', amt: 5 })])
    expect(r.rows.map(x => [x.element_code, x.gl_account])).toEqual([['56524', '56524'], ['56515', '56515']])
  })

  it('PO and PR lines carry doc type, source_doc, dates, remark, qty/unit; negatives kept', () => {
    const r = parse([
      ln({ src: PO, no: '42608014', acct: '56524', amt: 100.5, qty: 4, unit: 'Each', desc: 'plate', date: D(2026, 9, 30) }),
      ln({ src: PR, no: '12614599', acct: '56524', amt: 40, date: D(2026, 12, 3) }),
      ln({ src: PO, no: '42608015', acct: '56524', amt: -20 }),
    ])
    expect(r.errors).toEqual([])
    expect(r.rows[0]).toMatchObject({
      doc_type: 'PO', source_doc: 'PO 42608014', po_date: '2026-09-30', pr_date: null, period: '2026-09', amount: 100.5,
      qty: 4, uom: 'Each', gl_account: '56524', remark: null, project_code: '0X225', description: 'plate',
    })
    expect(r.rows[1]).toMatchObject({ doc_type: 'PR', source_doc: 'PR 12614599', pr_date: '2026-12-03', po_date: null, remark: 'PR ยังไม่ออก PO', period: '2026-12' })
    expect(r.rows[2].amount).toBe(-20)
    expect(r.summary).toMatchObject({ po_lines: 2, po_total: 80.5, pr_lines: 1, pr_total: 40, as_of: '2026-12-16 14:07' })
  })

  it('budget rows are summed but never imported; GL rows skipped with a count', () => {
    const r = parse([
      ln({ src: BUD, acct: '56515', bud: 1000.25 }),
      ln({ src: BUD, acct: '56524', bud: 500 }),
      ln({ src: GL, acct: '69337', amt: 2278 }),
      ln({ src: PO, amt: 10 }),
    ])
    expect(r.rows).toHaveLength(1)
    expect(r.summary).toMatchObject({ budget_lines: 2, budget_total: 1500.25, gl_skipped: 1 })
    expect(r.warnings.some(w => w.includes('GL'))).toBe(true)
    expect(r.warnings.some(w => w.includes('Budget') && w.includes('1,500.25'))).toBe(true)
  })

  it('stores supplier only for company names; person vendor is dropped and never appears in output', () => {
    const r = parse([
      ln({ src: PO, amt: 1, vendor: 'ACME STEEL CO., LTD.' }),
      ln({ src: PO, amt: 2, vendor: 'บริษัท ตัวอย่าง จำกัด' }),
      ln({ src: PO, amt: 3, vendor: 'นายสมชาย ทดสอบ' }),
      ln({ src: PO, amt: 4, vendor: 'Jane Q Person' }),
      ln({ src: PO, amt: 5 }),
    ])
    expect(r.rows.map(x => x.supplier)).toEqual(['ACME STEEL CO., LTD.', 'บริษัท ตัวอย่าง จำกัด', null, null, null])
    const dump = JSON.stringify([r.rows, r.warnings, r.errors])
    expect(dump).not.toContain('สมชาย')
    expect(dump).not.toContain('Jane')
    expect(r.warnings.some(w => w.includes('2 รายการ'))).toBe(true)
  })

  it('other activity codes are skipped with counts and flagged as a cost-center file', () => {
    const r = parse([
      ln({ src: PO, amt: 10 }),
      ln({ src: PO, amt: 99, act: '0X204' }),
      ln({ src: PR, amt: 98, act: '0X204' }),
      ln({ src: PO, amt: 97, act: '003M6' }),
    ])
    expect(r.rows.map(x => x.amount)).toEqual([10])
    expect(r.warnings.some(w => w.includes('Activity Code') && w.includes('0X204×2') && w.includes('003M6×1'))).toBe(true)
    expect(r.warnings.some(w => w.includes('Cost Center'))).toBe(true)
  })

  it('zero matching rows is a blocking error', () => {
    const r = parse([ln({ src: PO, amt: 10, act: '0X204' })])
    expect(r.rows).toEqual([])
    expect(r.errors[0].message).toContain('0X225')
  })

  it('matching rows but no PO/PR is a blocking error', () => {
    const r = parse([ln({ src: BUD, bud: 10 })])
    expect(r.errors).toHaveLength(1)
  })

  it('source_doc is cut to 60 chars (cost_line.source_doc VarChar(60))', () => {
    expect(parse([ln({ src: PO, amt: 1, no: 'X'.repeat(80) })]).rows[0].source_doc).toHaveLength(60)
  })

  it('unreadable amount text blocks; numeric text and blanks/zeros are handled', () => {
    const r = parse([
      ln({ src: PO, amt: 'abc' }),
      ln({ src: PO, amt: ' 1,234.50 ' }),
      ln({ src: PO, amt: 0 }),
      ln({ src: PO }),
    ])
    expect(r.errors).toHaveLength(1)
    expect(r.errors[0].row).toBe(8)
    expect(r.rows.map(x => x.amount)).toEqual([1234.5])
  })

  it('non-Oracle file → blocking error; missing columns → blocking error', () => {
    expect(parseOracleBudget(book([], ['a', 'b']), '0X225').errors[0].message).toContain('Source Type')
    expect(parseOracleBudget(book([], ['Source Type', 'Account Code']), '0X225').errors[0].message).toContain('ขาดคอลัมน์')
    expect(parseOracleBudget(Buffer.from('not a workbook'), '0X225').rows).toEqual([])
  })
})

// Real Oracle exports (contain vendor names — never committed). Skipped when the files are absent.
const REAL = '/mnt/project-files/costing/oracle/PR-PO-0X225-2026-12-16.xlsx'
const CC811 = '/mnt/project-files/costing/oracle/PR-PO-CC811-Bangpakong-2026-12-16.xlsx'
const sum = (rows: { amount: number }[]) => Math.round(rows.reduce((s, x) => s + x.amount, 0) * 100) / 100
const maybe = (p: string) => (fs.existsSync(p) ? describe : describe.skip)

maybe(REAL)('parseOracleBudget — real 0X225 export', () => {
  it('matches the audited totals to the satang', () => {
    const r = parseOracleBudget(fs.readFileSync(REAL), '0X225')
    expect(r.errors).toEqual([])
    expect(r.rows).toHaveLength(213)
    // Old element totals (oracle-commitments-plan.md) re-expressed through account (+ sub) → old group.
    const OLD: Record<string, string> = {
      '56515': 'MAT-PLT', '56521/null': 'MAT-STL', '56521/ACC': 'MAT-SEC', '56524': 'MAT-STL', '56523': 'MAT-PNT', '56130': 'MAT-CON',
      '56170': 'MCH-ENR', '67212': 'SUB-FAB', '67210': 'SUB-FAB', '67213': 'SUB-PNT', '67216': 'ERC-LAB', '66122': 'LOG-TRN',
      '66903': 'LOG-TRN', '62201': 'PRJ-INS', '69324': 'PRJ-INS', '67299': 'ENG-DES', '61412': 'PRJ-MGT', '69337': 'PRJ-MGT',
    }
    const oldOf = (x: { element_code: string; sub_code?: string | null }) => OLD[x.element_code === '56521' ? `56521/${x.sub_code}` : x.element_code]
    expect(r.rows.every(x => oldOf(x))).toBe(true)
    const by = (t: 'PO' | 'PR', e: string) => sum(r.rows.filter(x => x.doc_type === t && oldOf(x) === e))
    const expected: Record<string, [number, number]> = {
      'MAT-STL': [10317958.10, 42520], 'MAT-SEC': [511482.80, 10070.50], 'MAT-PLT': [0, 1376009.50], 'MAT-PNT': [1214277, 0],
      'MAT-CON': [9880, 0], 'MCH-ENR': [22429.92, 7476.64], 'SUB-FAB': [3210532.50, 24000], 'SUB-PNT': [892624, 0],
      'ERC-LAB': [1800000, 0], 'LOG-TRN': [590000, 170500], 'PRJ-INS': [38027, 0], 'ENG-DES': [54000, 0], 'PRJ-MGT': [4763, 0],
    }
    for (const [e, [po, pr]] of Object.entries(expected)) {
      expect([e, by('PO', e), by('PR', e)]).toEqual([e, po, pr])
    }
    expect(r.summary).toEqual({
      po_lines: 190, po_total: 18665974.32, pr_lines: 23, pr_total: 1630576.64,
      budget_lines: 18, budget_total: 23210735.97, gl_skipped: 4, as_of: '2026-12-16 14:07',
    })
    expect(r.rows.every(x => x.supplier === null || /CO\.|LTD|LIMITED|PCL|PUBLIC|บริษัท|จำกัด|หจก|ห้างหุ้นส่วน|ร้าน/i.test(x.supplier))).toBe(true)
  })
})

maybe(CC811)('parseOracleBudget — real CC811 cost-center export for 0X204', () => {
  it('imports only 0X204 rows and warns about the other activities', () => {
    const r = parseOracleBudget(fs.readFileSync(CC811), '0X204')
    expect(r.rows.length).toBeGreaterThan(0)
    expect(r.rows.every(x => x.project_code === '0X204')).toBe(true)
    expect(r.warnings.some(w => w.includes('Cost Center'))).toBe(true)
    expect(r.warnings.some(w => w.includes('Activity Code อื่น'))).toBe(true)
    expect(r.errors).toEqual([])
    const erc = r.rows.filter(x => x.element_code === '62102' && x.doc_type === 'PO')
    expect(erc).toHaveLength(4)
    expect(sum(erc)).toBe(520541.67)
  })
})
