import * as XLSX from 'xlsx'
import type { CostRowError, ParsedCostRow } from './cost-import-parser'
import { subCodeOf } from './cost-accounts'

// Project costing: read the supply-chain "Material Progress" workbook (sheet 1) and turn the
// ACTUAL (cost) column into cost rows. Pure function; the caller resolves project / element ids.
// Columns (0-based): 0 category letter, 1 category name, 3 Materials, 4 Size, 6 Qty, 7 Unit,
// 8 MOR, 9 PR, 10 PO, 11 PLAN delivery, 12 ACTUAL delivery, 13 Supplier, 15 BUDGET, 16 ACTUAL, 17 Remark.
//   category row     col0 = one letter A–Z (col16 = header total)
//   sub-category row col0 empty and col1 contains "(ACC.nnnnn)"
//   other col1-only rows are labels. Detail row = col16 non-empty under a category.

// ponytail: dates + supplier live in batch.rows JSON, only amount-bearing lines; upgrade = purchase_item table when Odoo PR/PO lands
export interface MaterialProgressExtras {
  supplier: string | null
  mor_date: string | null
  pr_date: string | null
  po_date: string | null
  plan_delivery: string | null
  actual_delivery: string | null
}
export type MaterialProgressRow = Omit<ParsedCostRow, 'project_id' | 'element_id' | 'zone_id' | 'zone_code'> & MaterialProgressExtras

// ponytail: fixed map; upgrade = mapping table
// Category letter → account (+ fixed sub). A lines whose description starts with PL are plate (56515).
// A "(ACC.nnnnn)" sub-category uses that account when it is an active cost element (`accounts`).
const CATEGORY_ACCOUNT: Record<string, { account: string; sub?: string }> = {
  A: { account: '56521', sub: 'SHP' }, B: { account: '56521', sub: 'ACC' }, C: { account: '56523' }, D: { account: '67212' }, E: { account: '56130' },
}
const PLATE_ACCOUNT = '56515'
/** Accounts the parser may use for "(ACC.nnnnn)" sub-categories when the caller passes none. */
export const MATERIAL_ACCOUNTS: ReadonlySet<string> = new Set(['56515', '56521', '56523', '56524', '56525', '56130'])

const PROJECT_RE = /0\s*X\s*\d{3}/i
const ACC_RE = /\(ACC\.(\d+)\)/i
const str = (v: unknown) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim())
const normProject = (s: string) => s.replace(/\s+/g, '').toUpperCase()
const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`

function toPeriod(v: unknown, warn?: (msg: string) => void): string | null {
  if (v instanceof Date && !isNaN(v.getTime())) return ym(v)
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str(v))
  if (!m || +m[2] < 1 || +m[2] > 12) return null
  let year = +m[3]
  if (year >= 2400) { // Buddhist era text year
    year -= 543
    warn?.(`ปี พ.ศ. ${m[3]} ใน "${str(v)}" — แปลงเป็น ค.ศ. ${year}`)
  }
  return `${year}-${m[2].padStart(2, '0')}`
}

/** 'YYYY-MM-DD' from a Date cell or d/m/yyyy text (Buddhist year → −543); unreadable → null. */
function toDate(v: unknown): string | null {
  const p2 = (n: number) => String(n).padStart(2, '0')
  if (v instanceof Date) return isNaN(v.getTime()) ? null : `${v.getFullYear()}-${p2(v.getMonth() + 1)}-${p2(v.getDate())}`
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(str(v))
  if (!m) return null
  const day = +m[1], month = +m[2]
  const year = +m[3] >= 2400 ? +m[3] - 543 : +m[3]
  if (month < 1 || month > 12 || day < 1 || day > new Date(year, month, 0).getDate()) return null
  return `${year}-${p2(month)}-${p2(day)}`
}

/** Number, or text such as ' 44,000.00 \n'. `text` flags a text cell; null = unreadable. */
function toAmount(v: unknown): { value: number; text: boolean } | null {
  if (typeof v === 'number') return Number.isFinite(v) ? { value: v, text: false } : null
  const s = str(v).replace(/,/g, '')
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null
  return { value: Number(s), text: true }
}

const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

interface Group { label: string; headerRow: number; header: number | null; sum: number; lines: number; known: boolean; skippedLines: number; skipped: number }

export function parseMaterialProgress(
  buffer: Buffer,
  fileName: string,
  projectCode: string,
  accounts: ReadonlySet<string> = MATERIAL_ACCOUNTS,
): { rows: MaterialProgressRow[]; errors: CostRowError[]; warnings: string[] } {
  const rows: MaterialProgressRow[] = []
  const errors: CostRowError[] = []
  const warnings: string[] = []
  const code = normProject(projectCode)

  const inName = PROJECT_RE.exec(fileName)
  if (inName && normProject(inName[0]) !== code) {
    errors.push({ row: 0, message: `ชื่อไฟล์เป็นโครงการ ${normProject(inName[0])} แต่เลือกโครงการ ${code}` })
  }

  let grid: unknown[][]
  try {
    const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true })
    grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: null, raw: true })
  } catch {
    return { rows, errors: [{ row: 0, message: 'อ่านไฟล์ไม่ได้ — ต้องเป็น .xlsx หรือ .xlsm' }], warnings }
  }

  const projRow = grid.slice(0, 4).find(r => /^project\s*:?$/i.test(str(r?.[0])))
  const inCell = projRow ? PROJECT_RE.exec(projRow.slice(1).map(str).join(' ')) : null
  if (inCell && normProject(inCell[0]) !== code) {
    warnings.push(`ในไฟล์ระบุโครงการ ${normProject(inCell[0])} แต่เลือกโครงการ ${code}`)
  }

  const headerIdx = grid.findIndex(r => str(r?.[3]).toLowerCase() === 'materials')
  const now = new Date()
  let element: string | null = null
  let fixedSub: string | undefined
  let group: Group | null = null
  const groups: Group[] = []
  let shape = false
  let noSub = 0
  let firstNoSub: number | undefined

  for (let i = headerIdx < 0 ? 0 : headerIdx + 1; i < grid.length; i++) {
    const r = grid[i] ?? []
    const excelRow = i + 1
    const c0 = str(r[0])
    const c1 = str(r[1])
    const isCategory = /^[A-Za-z]$/.test(c0)
    const acc = ACC_RE.exec(c1)

    if (isCategory || (!c0 && acc)) {
      const key = isCategory ? c0.toUpperCase() : acc![1]
      const cat = isCategory ? CATEGORY_ACCOUNT[key] : undefined
      element = isCategory ? cat?.account ?? null : accounts.has(key) ? key : null
      fixedSub = cat?.sub
      shape = isCategory && key === 'A'
      if (!element) warnings.push(`แถว ${excelRow}: ไม่รู้จักหมวด "${c0 ? `${c0} ${c1}` : c1}" — ข้ามรายการในหมวดนี้`)
      const h = toAmount(r[16])
      group = { label: c0 ? `${c0} ${c1}`.trim() : c1, headerRow: excelRow, header: h ? h.value : null, sum: 0, lines: 0, known: !!element, skippedLines: 0, skipped: 0 }
      groups.push(group)
      continue
    }
    if (!group || str(r[16]) === '') continue // label or blank line

    const amt = toAmount(r[16])
    if (!amt) {
      errors.push({ row: excelRow, message: `อ่านยอด ACTUAL "${str(r[16])}" ไม่ได้ — กรุณาแก้ค่าในเซลล์เป็นตัวเลข (ระบบไม่เดาค่าให้)` })
      continue
    }
    if (amt.value === 0) continue
    if (!element) { group.skipped += amt.value; group.skippedLines++; continue }
    if (amt.text) warnings.push(`แถว ${excelRow}: ยอดเป็นข้อความ "${str(r[16])}" — แปลงเป็นตัวเลข ${fmt(amt.value)}`)

    const description = str(`${str(r[3])} ${str(r[4])}`) || c1
    const dates = [r[10], r[12], r[9], r[8]]
    let period: string | null = null
    for (const d of dates) { period = toPeriod(d, w => warnings.push(`แถว ${excelRow}: ${w}`)); if (period) break }
    if (!period) {
      period = ym(now)
      warnings.push(`แถว ${excelRow}: ไม่พบวันที่ที่อ่านได้ — ใช้เดือนปัจจุบัน ${period}`)
    }

    group.sum += amt.value
    group.lines++
    const plate = shape && /^PL/i.test(description)
    const subOf = plate ? null : fixedSub ?? subCodeOf(element, { description })
    if (!plate && element === '56521' && !subOf) { noSub++; firstNoSub ??= excelRow }
    const account = plate ? PLATE_ACCOUNT : element
    rows.push({
      row: excelRow,
      period,
      project_code: code,
      element_code: account,
      sub_code: subOf,
      description: description.slice(0, 255) || null,
      qty: null,
      uom: null,
      amount: amt.value,
      gl_account: account,
      source_doc: `MP r${excelRow}`,
      remark: str(r[17]) || null,
      supplier: str(r[13]) || null,
      mor_date: toDate(r[8]),
      pr_date: toDate(r[9]),
      po_date: toDate(r[10]),
      plan_delivery: toDate(r[11]),
      actual_delivery: toDate(r[12]),
    })
  }

  for (const g of groups) {
    if (g.skippedLines > 0) {
      errors.push({ row: g.headerRow, message: `${g.label}: หมวดนี้ไม่รู้จัก แต่มี ${g.skippedLines} รายการที่ถูกข้าม ยอดสุทธิ ${fmt(g.skipped)} — เพิ่มการแมปหมวดหรือแก้ไฟล์ก่อนนำเข้า` })
    }
    if (g.header == null) continue
    if (g.lines === 0 && g.skippedLines === 0) {
      if (g.header === 0) continue
      if (g.known) warnings.push(`${g.label} (แถว ${g.headerRow}): ไม่นำเข้ายอดที่หัวหมวดอย่างเดียว ${fmt(g.header)} — ไม่มีรายการย่อย`)
      else errors.push({ row: g.headerRow, message: `${g.label}: หมวดนี้ไม่รู้จัก และมียอดที่หัวหมวด ${fmt(g.header)} โดยไม่มีรายการย่อย — เพิ่มการแมปหมวดหรือแก้ไฟล์ก่อนนำเข้า` })
    } else if (g.lines > 0 && Math.abs(g.header - g.sum) > 0.5) {
      warnings.push(`${g.label} (แถว ${g.headerRow}): ยอด header ${fmt(g.header)} ไม่ตรงกับผลรวมรายการ ${fmt(g.sum)} (ต่าง ${fmt(g.sum - g.header)})`)
    }
  }

  if (noSub) warnings.push(`แถว ${firstNoSub}: บัญชี 56521 จากหมวด (ACC.56521) ${noSub} แถวไม่มีตัวบ่งชี้ SHP/ACC — เก็บ sub_code ว่าง`)
  if (!rows.length) errors.push({ row: 0, message: 'ไม่พบยอด ACTUAL ในไฟล์' })
  return { rows, errors, warnings }
}
