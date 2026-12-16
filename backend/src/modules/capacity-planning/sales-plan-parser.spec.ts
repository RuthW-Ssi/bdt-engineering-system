import * as fs from 'fs'
import * as XLSX from 'xlsx'
import { fileThbPerTon, parseSalesPlan } from './sales-plan-parser'
import { computeScenario, scenarioTotals } from './capacity-calc'
import { CAP_S1, RATES_2027, SCENARIO_2027, STAGES } from './testing/cap-2027.fixture'

const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2027, i, 1)))
const HEADER = ['No.', 'โครงการ', 'ลูกค้า', 'Type', 'ปริมาณ', 'มูลค่า (MB)', 'มูลค่าคงเหลือ\nยกมา 2026', 'GP %', ...MONTHS, 'Forecast-27']
const row = (no: unknown, type: string, tons: number | null, value: number, plan: number, months: Record<number, number>, name = 'Job ' + no) =>
  [no, name, '  Cust A ', type, tons, value, null, 0.1, ...MONTHS.map((_, i) => months[i] ?? null), plan]

function book(rows: unknown[][], sheet = 'รายได้ 2027', pre: unknown[][] = [[null], ['Sales order 2027 forecast']]) {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...pre, HEADER, ...rows], { cellDates: true }), sheet)
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}

describe('parseSalesPlan', () => {
  it('finds the header, date month columns, trims NBSP and stops at the first row without a numeric No.', () => {
    const buf = book([
      row(1, 'AirPEB', 230, 25.2, 17.64, { 0: 10, 1: 7.64 }, ' SRT  Factory  '),
      row(2, 'AirDesign', null, 45, 45, { 3: 45 }),
      [null], row(3, 'AirPEB', 1, 1, 1, { 0: 1 }), // after the blank row: not read
    ])
    const r = parseSalesPlan(buf)
    expect(r.errors).toEqual([])
    expect(r.header_row).toBe(3)
    expect(r.months[0]).toBe('2027-01')
    expect(r.months).toHaveLength(12)
    expect(r.lines).toHaveLength(2)
    expect(r.lines[0]).toMatchObject({ line_no: 1, name: 'SRT Factory', customer_name: 'Cust A', firmness: 'FIRM', tons_total: 230, value_mb_plan: 17.64 })
    expect(r.lines[0].monthly_revenue['2027-01']).toBe(10)
    expect(r.lines[0].monthly_revenue['2027-12']).toBe(0)
    expect(Object.keys(r.lines[0].monthly_revenue)).toHaveLength(12)
    expect(r.lines[1]).toMatchObject({ firmness: 'TARGET', tons_total: null })
  })
  it('row errors: unknown Type, no Forecast, negative number; month sum mismatch is a warning', () => {
    const r = parseSalesPlan(book([
      row(1, 'AirXYZ', 1, 1, 1, { 0: 1 }),
      row(2, 'AirPEB', 1, 1, null as unknown as number, { 0: 1 }),
      row(3, 'AirPEB', -5, 1, 1, { 0: 1 }),
      row(4, 'AirPEB', 10, 5, 5, { 0: 4 }),
    ]))
    expect(r.errors.map(e => e.row)).toEqual([4, 5, 6])
    expect(r.errors[0].message).toContain('AirXYZ')
    expect(r.errors[1].message).toContain('Forecast')
    expect(r.errors[2].message).toContain('ติดลบ')
    expect(r.warnings).toHaveLength(1)
    expect(r.warnings[0].row).toBe(7)
    expect(r.lines).toHaveLength(1)
  })
  it('missing sheet / no header / unreadable file', () => {
    expect(parseSalesPlan(book([]), 'other').errors[0].message).toContain('ไม่พบชีต')
    expect(parseSalesPlan(book([], 'รายได้ 2027', Array(10).fill([null]))).errors[0].message).toContain('หัวตาราง')
    expect(parseSalesPlan(Buffer.from('not a workbook at all')).errors.length).toBeGreaterThan(0)
  })
  it('file THB/t per type = Σ value ÷ Σ tons of named lines', () => {
    const r = parseSalesPlan(book([row(1, 'AirPEB', 100, 10, 10, { 0: 10 }), row(2, 'AirPEB', 300, 20, 20, { 0: 20 }), row(3, 'AirPEB', null, 9, 9, { 0: 9 })]))
    expect(fileThbPerTon(r.lines)).toEqual({ AirPEB: 75000 })
  })
})

// The real 2027 workbook (contains customer names → not in the repo, plan Q13). Runs only when the file is present.
const REAL = process.env.CAP_SALES_FILE ?? '/mnt/project-files/capacity-planning/sale-plan-2027-rev1.xlsx'
const realIt = fs.existsSync(REAL) ? it : it.skip
describe('parseSalesPlan — real 2027 workbook', () => {
  realIt('17 lines (13 FIRM / 4 TARGET), months 2027-01…12, THB/t AirPEB 76,554 / AirDesign 55,882', () => {
    const r = parseSalesPlan(fs.readFileSync(REAL))
    expect(r.errors).toEqual([])
    expect(r.lines).toHaveLength(17)
    expect(r.lines.filter(l => l.firmness === 'FIRM')).toHaveLength(13)
    expect(r.months).toEqual(Array.from({ length: 12 }, (_, i) => `2027-${String(i + 1).padStart(2, '0')}`))
    expect(r.lines[0].name).toBe('Celestica')
    expect(r.lines.map(l => l.line_no)).toEqual(Array.from({ length: 17 }, (_, i) => i + 1))
    const t = fileThbPerTon(r.lines)
    expect(Math.round(t.AirPEB)).toBe(76554)
    expect(Math.round(t.AirDesign)).toBe(55882)
  })
  realIt('parsed file → calc reproduces §7.2 totals (Hirose set to BU-only)', () => {
    const r = parseSalesPlan(fs.readFileSync(REAL))
    const lines = r.lines.map((l, i) => ({
      ...l, id: i + 1, stage_profile: l.name.includes('Hirose') ? 'BU-only' : l.product_type, tons_plan: null, tons_basis: null, priority_rank: null,
    }))
    const t = scenarioTotals(computeScenario(SCENARIO_2027, STAGES, lines, CAP_S1, [], RATES_2027))
    expect(Math.abs(t.total_tons - 14099.81)).toBeLessThan(0.05)
    const load = Object.fromEntries(t.stages.map(s => [s.code, s.load]))
    expect(Math.abs(load.FIT_WELD - 9099.81)).toBeLessThan(0.05)
    expect(Math.abs(load.PLATE_CUT - 12015.85)).toBeLessThan(0.05)
  })
})
