import * as XLSX from 'xlsx'
import { PRODUCT_TYPES } from './capacity-calc'

// Sales plan workbook (e.g. "Sale plan 2027 - REV1.xlsx", sheet "รายได้ 2027") → demand lines (plan §5 parser).
// Header row = first of the top 10 rows whose column A is "No." and that has a "Type" cell. Columns are found by header
// text; month columns are the header cells that are dates. Data rows run until the first row without a numeric No.
// Any row error rejects the whole file (the caller writes nothing); warnings do not. Formulas are never evaluated:
// SheetJS reads the cached values.

export const DEFAULT_SHEET = 'รายได้ 2027'
const MONTH_SUM_TOL_MB = 0.01

export interface SalesLine {
  row: number
  line_no: number
  name: string
  customer_name: string | null
  product_type: string
  firmness: 'FIRM' | 'TARGET'
  tons_total: number | null
  value_mb_total: number | null
  carried_mb: number | null // "มูลค่าคงเหลือยกมา" — read by position, used in no formula
  gp_pct: number | null
  value_mb_plan: number
  monthly_revenue: Record<string, number> // every month column, 0 when blank
}
export interface RowMessage { row: number; message: string }
export interface SalesParseResult {
  sheet: string
  header_row: number | null
  months: string[]
  lines: SalesLine[]
  errors: RowMessage[]
  warnings: RowMessage[]
}

const str = (v: unknown) => (v == null ? '' : String(v).replace(/[\s ]+/g, ' ').trim())
const num = (v: unknown): number | null => {
  if (v == null || str(v) === '') return null
  const n = typeof v === 'number' ? v : Number(str(v).replace(/,/g, ''))
  return Number.isFinite(n) ? n : NaN
}
// +12h absorbs a timezone shift of a date cell (same trick as rate-register-parser)
const ym = (d: Date) => new Date(d.getTime() + 12 * 3600_000).toISOString().slice(0, 7)

export function parseSalesPlan(buffer: Buffer, sheet = DEFAULT_SHEET): SalesParseResult {
  const res: SalesParseResult = { sheet, header_row: null, months: [], lines: [], errors: [], warnings: [] }
  let grid: unknown[][]
  try {
    const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true, cellFormula: false })
    const ws = wb.Sheets[sheet]
    if (!ws) { res.errors.push({ row: 0, message: `ไม่พบชีต "${sheet}"` }); return res }
    grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null, raw: true, blankrows: true })
  } catch {
    res.errors.push({ row: 0, message: 'อ่านไฟล์ไม่ได้ — ต้องเป็น .xlsx หรือ .xls' })
    return res
  }
  const h = grid.slice(0, 10).findIndex(r => str(r?.[0]) === 'No.' && (r ?? []).some(c => str(c) === 'Type'))
  if (h < 0) { res.errors.push({ row: 0, message: 'ไม่พบหัวตาราง (คอลัมน์ A = "No." และมี "Type") ใน 10 แถวแรก' }); return res }
  res.header_row = h + 1
  const header = grid[h]
  const col = (name: string) => header.findIndex(c => str(c) === name)
  const c = {
    name: col('โครงการ'), customer: col('ลูกค้า'), type: col('Type'), tons: col('ปริมาณ'), value: col('มูลค่า (MB)'), gp: col('GP %'),
    forecast: header.findIndex(x => /^Forecast-\d{2}$/.test(str(x))),
  }
  const missing = Object.entries(c).filter(([, i]) => i < 0).map(([k]) => k)
  if (missing.length) { res.errors.push({ row: res.header_row, message: `ไม่พบคอลัมน์: ${missing.join(', ')}` }); return res }
  const monthCols = header.flatMap((x, i) => (x instanceof Date && !Number.isNaN(x.getTime()) ? [[i, ym(x)] as const] : []))
  if (!monthCols.length) { res.errors.push({ row: res.header_row, message: 'ไม่พบคอลัมน์เดือน (หัวคอลัมน์ต้องเป็นวันที่)' }); return res }
  res.months = monthCols.map(([, m]) => m)
  const carriedCol = c.value + 1 < c.gp ? c.value + 1 : -1

  for (let i = h + 1; i < grid.length; i++) {
    const r = grid[i] ?? []
    const row = i + 1
    const no = num(r[0])
    if (no == null || Number.isNaN(no)) break
    const bad = (message: string) => res.errors.push({ row, message: `No. ${no}: ${message}` })
    const type = str(r[c.type])
    const tons = num(r[c.tons]); const value = num(r[c.value]); const gp = num(r[c.gp]); const plan = num(r[c.forecast])
    const carried = carriedCol >= 0 ? num(r[carriedCol]) : null
    const monthly = Object.fromEntries(monthCols.map(([ci, m]) => [m, num(r[ci])]))
    if (!(PRODUCT_TYPES as readonly string[]).includes(type)) { bad(`Type "${type}" ไม่รู้จัก (${PRODUCT_TYPES.join(' / ')})`); continue }
    if (!str(r[c.name])) { bad('ไม่มีชื่อโครงการ'); continue }
    if (plan == null) { bad('ไม่มีค่า Forecast'); continue }
    const nums = { ปริมาณ: tons, 'มูลค่า (MB)': value, 'GP %': gp, Forecast: plan, ...monthly }
    const nan = Object.entries(nums).filter(([, v]) => Number.isNaN(v)).map(([k]) => k)
    if (nan.length) { bad(`ไม่ใช่ตัวเลข: ${nan.join(', ')}`); continue }
    const neg = Object.entries(nums).filter(([, v]) => v != null && (v as number) < 0).map(([k]) => k)
    if (neg.length) { bad(`ค่าติดลบ: ${neg.join(', ')}`); continue }
    const monthly_revenue = Object.fromEntries(Object.entries(monthly).map(([m, v]) => [m, v ?? 0]))
    const sum = Object.values(monthly_revenue).reduce((s, v) => s + v, 0)
    if (Math.abs(sum - plan) > MONTH_SUM_TOL_MB) {
      res.warnings.push({ row, message: `No. ${no}: ผลรวมรายเดือน ${sum.toFixed(3)} MB ≠ Forecast ${plan.toFixed(3)} MB` })
    }
    res.lines.push({
      row, line_no: no, name: str(r[c.name]).slice(0, 200), customer_name: str(r[c.customer]).slice(0, 200) || null,
      product_type: type, firmness: (tons ?? 0) > 0 ? 'FIRM' : 'TARGET',
      tons_total: tons, value_mb_total: value, carried_mb: carried, gp_pct: gp, value_mb_plan: plan, monthly_revenue,
    })
  }
  if (!res.lines.length && !res.errors.length) res.errors.push({ row: res.header_row + 1, message: 'ไม่พบแถวข้อมูล (No. เป็นตัวเลข)' })
  return res
}

// For reference in the dry-run: Σ value ÷ Σ tons of the named (FIRM) lines per Type, THB/t (money).
export function fileThbPerTon(lines: SalesLine[]): Record<string, number> {
  const acc: Record<string, { v: number; t: number }> = {}
  for (const l of lines) {
    if (!(l.tons_total && l.value_mb_total)) continue
    const a = (acc[l.product_type] ??= { v: 0, t: 0 })
    a.v += l.value_mb_total; a.t += l.tons_total
  }
  return Object.fromEntries(Object.entries(acc).map(([k, a]) => [k, a.v * 1e6 / a.t]))
}
