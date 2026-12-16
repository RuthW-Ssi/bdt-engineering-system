import * as XLSX from 'xlsx'
import type { CostRowError, ParsedCostRow } from './cost-import-parser'
import { normaliseAccount, subCodeOf } from './cost-accounts'

// Project costing: read the Oracle "Budget Amount" control export (PR / PO / GL / budget lines per
// Activity Code = project) and turn open PR + PO lines into PURCHASE commitment rows. Pure function;
// the caller resolves project / element ids (element_code = Account Code; an account that is not a cost element
// blocks at staging). Columns are found by header name (row with "Source Type").
//   32.PO  -> Actual Amount = PO value        22.PR -> Actual Amount = PR not yet turned into PO
//   12.Budget -> never imported, only summed for the summary   91.GL -> skipped with a count
// Privacy: Vendor Name can be an individual. Stored only when it looks like a company; never logged.

export interface OracleExtras {
  supplier: string | null
  doc_type: 'PO' | 'PR'
  pr_date: string | null
  po_date: string | null
}
export type OracleRow = Omit<ParsedCostRow, 'project_id' | 'element_id' | 'zone_id' | 'zone_code'> & OracleExtras
export interface OracleSummary {
  po_lines: number; po_total: number
  pr_lines: number; pr_total: number
  budget_lines: number; budget_total: number
  gl_skipped: number
  as_of: string | null
}

const COMPANY_RE = /CO\.|LTD|LIMITED|PCL|PUBLIC|บริษัท|จำกัด|หจก|ห้างหุ้นส่วน|ร้าน/i
const PR_REMARK = 'PR ยังไม่ออก PO'

export const str = (v: unknown) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim())
export const norm = (s: string) => s.replace(/\s+/g, '').toUpperCase()
const p2 = (n: number) => String(n).padStart(2, '0')
const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const round2 = (n: number) => Math.round(n * 100) / 100

export function toDate(v: unknown): string | null {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : `${v.getFullYear()}-${p2(v.getMonth() + 1)}-${p2(v.getDate())}`
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(v))
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}

export function toNumber(v: unknown): number | null | undefined {
  if (v == null || str(v) === '') return undefined // blank
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = str(v).replace(/,/g, '')
  return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null
}

/** Cell text like "16 Dec 2026 14:07" → "2026-12-16 14:07". */
function toAsOf(grid: unknown[][]): string | null {
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  for (const r of grid.slice(0, 7)) {
    for (const c of r ?? []) {
      const m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4}) (\d{1,2}):(\d{2})$/.exec(str(c))
      const mo = m ? months.indexOf(m[2].toLowerCase()) : -1
      if (m && mo >= 0) return `${m[3]}-${p2(mo + 1)}-${p2(+m[1])} ${p2(+m[4])}:${m[5]}`
    }
  }
  return null
}

export interface OracleGrid {
  grid: unknown[][]
  rowBase: number // sheet_to_json starts at the sheet's first used row, not row 1
  headerIdx: number
  col: Record<string, number> // lower-case header → column index
  asOf: string | null
}

/** First sheet of an Oracle "Budget Amount" export → grid + header columns; an error message when it is not one. */
export function readOracleGrid(buffer: Buffer, need: string[]): OracleGrid | { error: string } {
  let grid: unknown[][]
  let rowBase = 0
  try {
    const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true })
    const ws = wb.Sheets[wb.SheetNames[0]]
    rowBase = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']).s.r : 0
    grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null, raw: true })
  } catch {
    return { error: 'อ่านไฟล์ไม่ได้ — ต้องเป็น .xlsx หรือ .xlsm' }
  }
  const headerIdx = grid.findIndex(r => (r ?? []).some(c => str(c).toLowerCase() === 'source type'))
  if (headerIdx < 0) return { error: 'ไม่ใช่ไฟล์ Oracle Budget Amount (ไม่พบหัวคอลัมน์ Source Type)' }
  const col: Record<string, number> = {}
  grid[headerIdx].forEach((c, i) => { const k = str(c).toLowerCase(); if (k && !(k in col)) col[k] = i })
  const missing = need.filter(k => !(k in col))
  if (missing.length) return { error: `ไฟล์ขาดคอลัมน์ ${missing.join(', ')}` }
  return { grid, rowBase, headerIdx, col, asOf: toAsOf(grid) }
}

export function parseOracleBudget(
  buffer: Buffer,
  projectCode: string,
): { rows: OracleRow[]; errors: CostRowError[]; warnings: string[]; summary: OracleSummary } {
  const rows: OracleRow[] = []
  const errors: CostRowError[] = []
  const warnings: string[] = []
  const summary: OracleSummary = { po_lines: 0, po_total: 0, pr_lines: 0, pr_total: 0, budget_lines: 0, budget_total: 0, gl_skipped: 0, as_of: null }
  const code = norm(projectCode)

  const g = readOracleGrid(buffer, ['transaction date', 'source type', 'source header number', 'account code', 'activity code', 'actual amount'])
  if ('error' in g) return { rows, errors: [{ row: 0, message: g.error }], warnings, summary }
  const { grid, rowBase, headerIdx, col } = g
  summary.as_of = g.asOf
  const cell = (r: unknown[], k: string) => (k in col ? r[col[k]] : null)

  const otherActivity = new Map<string, number>()
  const unknownSource = new Map<string, number>()
  const activities = new Set<string>()
  let matched = 0
  let personVendors = 0
  let noSub56521 = 0
  let firstNoSub: number | undefined

  for (let i = headerIdx + 1; i < grid.length; i++) {
    const r = grid[i] ?? []
    const excelRow = i + 1 + rowBase
    const act = norm(str(cell(r, 'activity code')))
    const source = str(cell(r, 'source type'))
    if (!act && !source) continue
    if (act) activities.add(act)
    if (act !== code) { if (act) otherActivity.set(act, (otherActivity.get(act) ?? 0) + 1); continue }
    matched++

    const kind = /^32/.test(source) ? 'PO' : /^22/.test(source) ? 'PR' : /^12/.test(source) ? 'BUDGET' : /^91/.test(source) ? 'GL' : null
    if (!kind) { unknownSource.set(source, (unknownSource.get(source) ?? 0) + 1); continue }
    if (kind === 'GL') { summary.gl_skipped++; continue }
    if (kind === 'BUDGET') {
      const b = toNumber(cell(r, 'budget amount'))
      if (typeof b === 'number') { summary.budget_lines++; summary.budget_total += b }
      continue
    }

    const amt = toNumber(cell(r, 'actual amount'))
    if (amt === undefined || amt === 0) continue
    if (amt === null) {
      errors.push({ row: excelRow, message: `อ่านยอด Actual Amount "${str(cell(r, 'actual amount'))}" ไม่ได้ — กรุณาแก้ค่าในเซลล์เป็นตัวเลข (ระบบไม่เดาค่าให้)` })
      continue
    }
    const acct = normaliseAccount(str(cell(r, 'account code'))) ?? ''
    const date = toDate(cell(r, 'transaction date'))
    if (!date) {
      errors.push({ row: excelRow, message: 'อ่าน Transaction Date ไม่ได้ — กรุณาแก้ค่าในเซลล์เป็นวันที่' })
      continue
    }
    const vendor = str(cell(r, 'vendor name'))
    let supplier: string | null = null
    if (vendor) { if (COMPANY_RE.test(vendor)) supplier = vendor.slice(0, 255); else personVendors++ }
    const qty = toNumber(cell(r, 'quantity'))

    if (kind === 'PO') { summary.po_lines++; summary.po_total += amt } else { summary.pr_lines++; summary.pr_total += amt }
    const description = str(cell(r, 'trans description')).slice(0, 255) || null
    const sub = subCodeOf(acct, { itemCode: str(cell(r, 'item code')), description })
    if (acct === '56521' && !sub) { noSub56521++; firstNoSub ??= excelRow }
    rows.push({
      row: excelRow,
      period: date.slice(0, 7),
      project_code: code,
      element_code: acct,
      sub_code: sub,
      description,
      qty: typeof qty === 'number' ? qty : null,
      uom: str(cell(r, 'unit')).slice(0, 20) || null,
      amount: amt,
      gl_account: acct || null,
      source_doc: `${kind} ${str(cell(r, 'source header number'))}`.slice(0, 60),
      remark: kind === 'PR' ? PR_REMARK : null,
      supplier,
      doc_type: kind,
      pr_date: kind === 'PR' ? date : null,
      po_date: kind === 'PO' ? date : null,
    })
  }

  if (!matched) {
    errors.push({ row: 0, message: `ไม่พบแถวของโครงการ ${code} ในไฟล์ (Activity Code ในไฟล์: ${[...activities].slice(0, 10).join(', ') || 'ไม่มี'})` })
  } else if (!rows.length) {
    errors.push({ row: 0, message: `ไม่พบรายการ PO / PR ของโครงการ ${code} ในไฟล์` })
  }

  summary.po_total = round2(summary.po_total)
  summary.pr_total = round2(summary.pr_total)
  summary.budget_total = round2(summary.budget_total)
  if (activities.size > 1) warnings.push(`ไฟล์มีหลาย Activity Code (${activities.size}) — น่าจะเป็นไฟล์ระดับ Cost Center · นำเข้าเฉพาะ ${code}`)
  if (otherActivity.size) {
    const n = [...otherActivity.values()].reduce((a, b) => a + b, 0)
    warnings.push(`ข้าม ${n} แถวของ Activity Code อื่น: ${[...otherActivity].map(([k, v]) => `${k}×${v}`).join(', ')}`)
  }
  for (const [s, n] of unknownSource) warnings.push(`ข้าม ${n} แถวที่ Source Type ไม่รู้จัก "${s}"`)
  if (summary.gl_skipped) warnings.push(`ข้าม ${summary.gl_skipped} แถว GL (91) — ไม่นับเป็นยอดผูกพัน`)
  if (summary.budget_lines) warnings.push(`ไม่นำเข้าแถว Budget ${summary.budget_lines} แถว (รวม ${fmt(summary.budget_total)}) — งบประมาณใช้ฉบับ V1 เดิม`)
  if (noSub56521) warnings.push(`บัญชี 56521 ${noSub56521} แถวไม่มีตัวบ่งชี้ SHP/ACC (Item Code ไม่ขึ้นต้น BDTA; แถวแรก ${firstNoSub}) — เก็บ sub_code ว่าง`)
  if (personVendors) warnings.push(`ไม่เก็บชื่อผู้ขาย ${personVendors} รายการ (ไม่ใช่ชื่อบริษัท)`)
  if (summary.as_of) warnings.push(`ข้อมูล Oracle ณ ${summary.as_of}`)
  return { rows, errors, warnings, summary }
}
