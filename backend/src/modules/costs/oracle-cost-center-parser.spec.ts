import * as fs from 'fs'
import * as XLSX from 'xlsx'
import { parseOracleCostCenter } from './oracle-cost-center-parser'

const HEAD = ['', 'Seq', 'Transaction Date', 'Source Type', 'Source Header Number', 'Org.', 'Cost Center', 'Work Center', 'Account Code', 'Activity Code',
  'Budget Code', 'Item code', 'Trans Description', 'Budget Amount', 'Actual Amount', 'Vendor Name', 'Quantity', 'Unit', 'Account Name']
const PO = '32.PO, EXPENSE', PR = '22.PR EXPENSE', BUD = '12.Budget,Exp', GL = '91,GL Mnu & AR'
const D = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12)

function book(rows: unknown[][], head: unknown[] = HEAD): Buffer {
  const wb = XLSX.utils.book_new()
  const grid = [[], [], [], [], [null, null, null, '16 Dec 2026 14:11'], [], head, ...rows]
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(grid, { cellDates: true }), 'Budget Amount')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', cellDates: true }) as Buffer
}
const ln = (o: { src: string; cc?: string; wc?: string; acct?: string; act?: string; desc?: string; bud?: unknown; amt?: unknown; vendor?: string; no?: string; date?: unknown; name?: string }) => [
  null, '1', o.date ?? D(2026, 4, 1), o.src, o.no ?? 'DOC-1', null, o.cc ?? '811', o.wc ?? '680', o.acct ?? '56130', o.act ?? '00000',
  null, null, o.desc ?? 'free text', o.bud ?? null, o.amt ?? null, o.vendor ?? null, null, null, o.name ?? null,
]

describe('parseOracleCostCenter', () => {
  it('maps source types, aggregates per (period, source, account, activity, work center) with line counts', () => {
    const r = parseOracleCostCenter(book([
      ln({ src: BUD, bud: 1000.1, desc: 'ACC: Comsumable Usage * PRJ: 00000' }),
      ln({ src: BUD, bud: 500, act: '0X204', desc: 'ACC: Comsumable Usage * PRJ: 0X204' }),
      ln({ src: PO, amt: 10.25, date: D(2026, 3, 26) }),
      ln({ src: PO, amt: 20, date: D(2026, 3, 27) }),
      ln({ src: PO, amt: 5, date: D(2026, 3, 27), wc: '000' }),
      ln({ src: PR, amt: 7, acct: '67299', date: D(2026, 5, 2) }),
      ln({ src: GL, amt: -3, acct: '62311', date: D(2026, 6, 30) }),
    ]), '811')
    expect(r.errors).toEqual([])
    expect(r.rows.map(x => [x.period, x.source, x.account_code, x.activity_code, x.work_center, x.amount, x.line_count])).toEqual([
      ['2026-03', 'PO', '56130', '00000', '000', 5, 1],
      ['2026-03', 'PO', '56130', '00000', '680', 30.25, 2],
      ['2026-04', 'BUDGET', '56130', '00000', '680', 1000.1, 1],
      ['2026-04', 'BUDGET', '56130', '0X204', '680', 500, 1],
      ['2026-05', 'PR', '67299', '00000', '680', 7, 1],
      ['2026-06', 'GL', '62311', '00000', '680', -3, 1],
    ])
    expect(r.rows.every(x => x.cost_center === '811' && x.as_of === '2026-12-16 14:11')).toBe(true)
    expect(r.rows.find(x => x.account_code === '56130')!.account_name).toBe('Comsumable Usage')
    expect(r.rows.find(x => x.account_code === '67299')!.account_name).toBeNull()
    expect(r.summary.totals).toEqual({
      BUDGET: { lines: 2, amount: 1500.1 }, PR: { lines: 1, amount: 7 }, PO: { lines: 3, amount: 35.25 }, GL: { lines: 1, amount: -3 },
    })
    expect(r.summary).toMatchObject({ accounts: 3, other_cost_center: 0, as_of: '2026-12-16 14:11' })
  })

  it('keeps only the requested cost center; others are counted in a warning', () => {
    const r = parseOracleCostCenter(book([ln({ src: PO, amt: 1 }), ln({ src: PO, amt: 2, cc: '327' }), ln({ src: PR, amt: 3, cc: '327' })]), '811')
    expect(r.rows.map(x => x.amount)).toEqual([1])
    expect(r.summary.other_cost_center).toBe(2)
    expect(r.warnings.some(w => w.includes('Cost Center อื่น') && w.includes('327×2'))).toBe(true)
  })

  it('never stores vendor, description, document no or person names — only the account name', () => {
    const r = parseOracleCostCenter(book([
      ln({ src: PO, amt: 1, vendor: 'นายสมชาย ทดสอบ', desc: 'จ้าง นางสาวสมหญิง ซ่อม', no: '42608014' }),
      ln({ src: PR, amt: 2, vendor: 'ACME CO., LTD.', desc: 'ACC: Hidden * PRJ: x', no: '12614599' }), // name only from budget rows
      ln({ src: BUD, bud: 3, desc: 'ACC: Comsumable Usage * PRJ: 00000 ผู้ขอ นายสมชาย' }),
    ]), '811')
    const dump = JSON.stringify(r)
    for (const s of ['สมชาย', 'สมหญิง', 'ACME', '42608014', '12614599', 'Hidden', 'free text', 'ซ่อม']) expect(dump).not.toContain(s)
    expect(dump).toContain('Comsumable Usage')
  })

  it('bad date or amount blocks with the Excel row; unknown source types are skipped with a warning', () => {
    const r = parseOracleCostCenter(book([
      ln({ src: PO, amt: 'abc' }),
      ln({ src: BUD, bud: null }),
      ln({ src: PO, amt: 1, date: 'not a date' }),
      ln({ src: '99.Other', amt: 1 }),
      ln({ src: PO, amt: 4 }),
    ]), '811')
    expect(r.errors.map(e => e.row)).toEqual([8, 9, 10])
    expect(r.errors[0].message).toContain('Actual Amount')
    expect(r.errors[1].message).toContain('Budget Amount')
    expect(r.errors[2].message).toContain('Transaction Date')
    expect(r.warnings.some(w => w.includes('99.Other'))).toBe(true)
  })

  it('zero rows of the cost center → blocking error naming the centers in the file', () => {
    const r = parseOracleCostCenter(book([ln({ src: PO, amt: 1, cc: '327' })]), '811')
    expect(r.rows).toEqual([])
    expect(r.errors[0].message).toContain('811')
    expect(r.errors[0].message).toContain('327')
  })

  it('non-Oracle file → blocking error', () => {
    expect(parseOracleCostCenter(book([], ['a', 'b']), '811').errors[0].message).toContain('Source Type')
    expect(parseOracleCostCenter(book([], ['Source Type', 'Account Code']), '811').errors[0].message).toContain('ขาดคอลัมน์')
    expect(parseOracleCostCenter(Buffer.from('x'), '811').rows).toEqual([])
  })
})

// Real CC811 export (contains vendor names — never committed). Skipped when the file is absent.
const CC811 = '/mnt/project-files/costing/oracle/PR-PO-CC811-Bangpakong-2026-12-16.xlsx'
;(fs.existsSync(CC811) ? describe : describe.skip)('parseOracleCostCenter — real CC811 export', () => {
  it('matches the file totals to the satang', () => {
    const r = parseOracleCostCenter(fs.readFileSync(CC811), '811')
    expect(r.errors).toEqual([])
    expect(r.summary.totals).toEqual({
      BUDGET: { lines: 66, amount: 44676459.78 }, PR: { lines: 47, amount: 2297649.38 },
      PO: { lines: 387, amount: 26541665.25 }, GL: { lines: 13, amount: 188112.59 },
    })
    expect(r.summary.accounts).toBe(38)
    expect(r.summary.as_of).toBe('2026-12-16 14:11')
    const sum = (s: string) => Math.round(r.rows.filter(x => x.source === s).reduce((t, x) => t + x.amount, 0) * 100) / 100
    expect([sum('BUDGET'), sum('PR'), sum('PO'), sum('GL')]).toEqual([44676459.78, 2297649.38, 26541665.25, 188112.59])
    expect(r.rows.reduce((t, x) => t + x.line_count, 0)).toBe(66 + 47 + 387 + 13)
    expect(r.rows.find(x => x.account_code === '62311')?.account_name).toBe('Energy Charge - Budget Price')
    expect(new Set(r.rows.filter(x => x.account_name).map(x => x.account_code)).size).toBe(38)
  })
})
