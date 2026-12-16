import * as XLSX from 'xlsx'

// Project costing level 1 (UAP2026 PJ 1.1.12): parse the "Actual import" sheet
// layout from bdt-costing-data-request-v0.1.xlsx. One layout for all three
// kinds (ESTIMATE / BUDGET / ACTUAL) — the kind is picked at upload.
// Columns are found by header name, so extra columns or a different order are fine.

export const COST_COLUMNS = [
  'period', 'project_code', 'zone_code', 'element_code', 'gl_account',
  'description', 'qty', 'uom', 'amount_thb', 'source_doc', 'remark',
] as const
const REQUIRED = ['period', 'project_code', 'element_code', 'amount_thb'] as const
export const MAX_COST_ROWS = 20000

export interface CostLookups {
  projects: Map<string, number> // project_code (upper) → id
  zones: Map<string, number> // `${project_id}|${zone code upper}` → id
  elements: Map<string, number> // element code (upper, active only) → id
}

export interface ParsedCostRow {
  row: number // Excel row number, for messages
  period: string
  project_id: number
  project_code: string
  zone_id: number | null
  zone_code: string | null
  element_id: number
  element_code: string
  description: string | null
  qty: number | null
  uom: string | null
  amount: number
  gl_account: string | null
  source_doc: string | null
  remark: string | null
}

export interface CostRowError { row: number; message: string }

const str = (v: unknown) => (v == null ? '' : String(v).trim())
const cut = (v: string, n: number) => (v ? v.slice(0, n) : null)

function headerKey(cell: unknown): string {
  // "zone_code (ถ้ามี)" → "zone_code"
  return str(cell).toLowerCase().split(/[\s(]/)[0]
}

function toPeriod(v: unknown): string | null {
  if (v instanceof Date && !isNaN(v.getTime())) {
    return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}`
  }
  const s = str(v)
  const m = /^(\d{4})[-/](\d{1,2})$/.exec(s)
  if (!m) return null
  const month = Number(m[2])
  return month >= 1 && month <= 12 ? `${m[1]}-${String(month).padStart(2, '0')}` : null
}

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = str(v).replace(/,/g, '')
  if (s === '') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

export function parseCostWorkbook(buffer: Buffer, lookups: CostLookups): { rows: ParsedCostRow[]; errors: CostRowError[] } {
  let sheetRows: unknown[][]
  try {
    const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true, sheetRows: MAX_COST_ROWS + 20 })
    const name = wb.SheetNames.find(n => n.trim().toLowerCase() === 'actual import') ?? wb.SheetNames[0]
    sheetRows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: '', raw: true })
  } catch {
    return { rows: [], errors: [{ row: 0, message: 'อ่านไฟล์ไม่ได้ — ต้องเป็น .xlsx หรือ .xls' }] }
  }

  const headerIdx = sheetRows.findIndex(r => r.some(c => headerKey(c) === 'project_code'))
  if (headerIdx < 0) return { rows: [], errors: [{ row: 0, message: 'ไม่พบหัวคอลัมน์ project_code — ใช้ template จากหน้า Cost' }] }
  const col: Record<string, number> = {}
  sheetRows[headerIdx].forEach((c, i) => {
    const k = headerKey(c)
    if ((COST_COLUMNS as readonly string[]).includes(k) && col[k] === undefined) col[k] = i
  })
  const missing = REQUIRED.filter(k => col[k] === undefined)
  if (missing.length) return { rows: [], errors: [{ row: headerIdx + 1, message: `ขาดคอลัมน์: ${missing.join(', ')}` }] }

  const rows: ParsedCostRow[] = []
  const errors: CostRowError[] = []
  const body = sheetRows.slice(headerIdx + 1)
  if (body.length > MAX_COST_ROWS) errors.push({ row: 0, message: `เกิน ${MAX_COST_ROWS} แถว — แบ่งไฟล์` })

  body.slice(0, MAX_COST_ROWS).forEach((r, i) => {
    const row = headerIdx + 2 + i
    const get = (k: string) => (col[k] === undefined ? '' : r[col[k]])
    if (COST_COLUMNS.every(k => str(get(k)) === '')) return // blank line

    const problems: string[] = []
    const period = toPeriod(get('period'))
    if (!period) problems.push('period ต้องเป็น YYYY-MM')

    const projectCode = str(get('project_code')).toUpperCase()
    const projectId = lookups.projects.get(projectCode)
    if (!projectCode) problems.push('ไม่มี project_code')
    else if (projectId === undefined) problems.push(`ไม่พบโครงการ ${projectCode}`)

    const zoneCode = str(get('zone_code')).toUpperCase() || null
    let zoneId: number | null = null
    if (zoneCode && projectId !== undefined) {
      zoneId = lookups.zones.get(`${projectId}|${zoneCode}`) ?? null
      if (zoneId === null) problems.push(`ไม่พบโซน ${zoneCode} ในโครงการ ${projectCode}`)
    }

    const elementCode = str(get('element_code')).toUpperCase()
    const elementId = lookups.elements.get(elementCode)
    if (!elementCode) problems.push('ไม่มี element_code')
    else if (elementId === undefined) problems.push(`ไม่พบ cost element ${elementCode}`)

    const amount = toNumber(get('amount_thb'))
    if (amount === null) problems.push('amount_thb ต้องเป็นตัวเลข')
    else if (Math.abs(amount) >= 1e14) problems.push('amount_thb ใหญ่เกินไป')

    const qtyRaw = str(get('qty'))
    const qty = qtyRaw === '' ? null : toNumber(get('qty'))
    if (qtyRaw !== '' && qty === null) problems.push('qty ต้องเป็นตัวเลข')

    if (problems.length) {
      errors.push({ row, message: problems.join('; ') })
      return
    }
    rows.push({
      row,
      period: period!,
      project_id: projectId!,
      project_code: projectCode,
      zone_id: zoneId,
      zone_code: zoneCode,
      element_id: elementId!,
      element_code: elementCode,
      description: cut(str(get('description')), 255),
      qty,
      uom: cut(str(get('uom')), 20),
      amount: Math.round(amount! * 100) / 100,
      gl_account: cut(str(get('gl_account')), 40),
      source_doc: cut(str(get('source_doc')), 60),
      remark: cut(str(get('remark')), 255),
    })
  })
  if (!rows.length && !errors.length) errors.push({ row: 0, message: 'ไม่มีแถวข้อมูล' })
  return { rows, errors }
}

// Empty template with the same columns + an element list sheet.
export function buildCostTemplate(elements: { code: string; name: string; category: string }[]): Buffer {
  const wb = XLSX.utils.book_new()
  const sample = ['2026-11', '0X202', 'Z01', 'MAT-STL', '', 'ตัวอย่าง: ลบแถวนี้ก่อนอัปโหลด', 1000, 'kg', 35000, 'PO-0000', '']
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[...COST_COLUMNS], sample]), 'Actual import')
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([['code', 'name', 'category'], ...elements.map(e => [e.code, e.name, e.category])]),
    'Cost elements',
  )
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
