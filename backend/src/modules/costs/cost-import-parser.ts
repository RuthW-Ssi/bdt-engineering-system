import * as XLSX from 'xlsx'
import { normaliseAccount, RETIRED_ACCOUNT, subCodeOf } from './cost-accounts'

// Project costing level 1 (UAP2026 PJ 1.1.12): parse the "Actual import" sheet
// layout from bdt-costing-data-request-v0.1.xlsx. One layout for all three
// kinds (ESTIMATE / BUDGET / ACTUAL) — the kind is picked at upload.
// Columns are found by header name, so extra columns or a different order are fine.
// element_code = GL account ('56521') or a pending placeholder (LAB-DIR …); sub_code optional (56521 SHP/ACC,
// 67212/67213 BIF/BOF). A retired old code (MAT-STL …) still loads when gl_account names the account (warning);
// without gl_account it is a row error that names the account to use.

export const COST_COLUMNS = [
  'period', 'project_code', 'zone_code', 'element_code', 'sub_code', 'gl_account',
  'description', 'qty', 'uom', 'amount_thb', 'source_doc', 'remark',
] as const
const REQUIRED = ['period', 'project_code', 'element_code', 'amount_thb'] as const
export const MAX_COST_ROWS = 20000

export interface CostLookups {
  projects: Map<string, number> // project_code (upper) → id
  zones: Map<string, number> // `${project_id}|${zone code upper}` → id
  elements: Map<string, number> // element code (upper, active only) → id
  pending?: Set<string> // active placeholder codes (upper) — no GL account yet
  retired?: Set<string> // inactive (old) codes (upper)
  subs?: Map<string, Set<string>> // element code (upper) → its sub codes (upper)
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
  sub_code?: string | null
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

export function parseCostWorkbook(
  buffer: Buffer, lookups: CostLookups,
): { rows: ParsedCostRow[]; errors: CostRowError[]; warnings: CostRowError[] } {
  let sheetRows: unknown[][]
  try {
    const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true, sheetRows: MAX_COST_ROWS + 20 })
    const name = wb.SheetNames.find(n => n.trim().toLowerCase() === 'actual import') ?? wb.SheetNames[0]
    sheetRows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: '', raw: true })
  } catch {
    return { rows: [], errors: [{ row: 0, message: 'อ่านไฟล์ไม่ได้ — ต้องเป็น .xlsx หรือ .xls' }], warnings: [] }
  }

  const headerIdx = sheetRows.findIndex(r => r.some(c => headerKey(c) === 'project_code'))
  if (headerIdx < 0) return { rows: [], errors: [{ row: 0, message: 'ไม่พบหัวคอลัมน์ project_code — ใช้ template จากหน้า Cost' }], warnings: [] }
  const col: Record<string, number> = {}
  sheetRows[headerIdx].forEach((c, i) => {
    const k = headerKey(c)
    if ((COST_COLUMNS as readonly string[]).includes(k) && col[k] === undefined) col[k] = i
  })
  const missing = REQUIRED.filter(k => col[k] === undefined)
  if (missing.length) return { rows: [], errors: [{ row: headerIdx + 1, message: `ขาดคอลัมน์: ${missing.join(', ')}` }], warnings: [] }

  const rows: ParsedCostRow[] = []
  const errors: CostRowError[] = []
  const viaGl = new Map<string, { row: number; n: number }>() // 'MAT-STL→56521' → first row, count
  const noSub: { n: number; row?: number } = { n: 0 } // 56521 rows with no SHP/ACC hint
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

    const r2 = resolveElement(str(get('element_code')).toUpperCase(), str(get('sub_code')).toUpperCase() || null,
      normaliseAccount(get('gl_account')), str(get('description')), lookups, problems)
    if (r2 && r2.code === '56521' && !r2.sub) { noSub.n++; noSub.row ??= row }
    if (r2?.via) {
      const v = viaGl.get(r2.via) ?? { row, n: 0 }
      v.n++
      viaGl.set(r2.via, v)
    }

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
      element_id: r2!.id,
      element_code: r2!.code,
      sub_code: r2!.sub,
      description: cut(str(get('description')), 255),
      qty,
      uom: cut(str(get('uom')), 20),
      amount: Math.round(amount! * 100) / 100,
      gl_account: r2!.gl,
      source_doc: cut(str(get('source_doc')), 60),
      remark: cut(str(get('remark')), 255),
    })
  })
  if (!rows.length && !errors.length) errors.push({ row: 0, message: 'ไม่มีแถวข้อมูล' })
  const warnings = [...viaGl].map(([via, v]) => {
    const [old, acct] = via.split('→')
    return { row: v.row, message: `${old} เลิกใช้แล้ว — ${v.n} แถวนับเป็นบัญชี ${acct} ตาม gl_account (ครั้งหน้าใส่ element_code เป็นเลขบัญชี)` }
  })
  if (noSub.n) warnings.push({ row: noSub.row!, message: `บัญชี 56521 ${noSub.n} แถวไม่ระบุ sub_code (SHP/ACC) — เก็บ sub_code ว่าง ใส่ sub_code ในไฟล์ถ้าต้องการแยก` })
  return { rows, errors, warnings }
}

/**
 * element_code (+ sub_code, gl_account) → element. Problems are pushed onto `problems`; null = row error.
 * Account element: gl_account must be blank or the same account (stored as the account).
 * Retired old code: resolved through gl_account (via = 'OLD→account' for the warning).
 */
function resolveElement(
  code: string, subIn: string | null, gl: string | null, description: string, lookups: CostLookups, problems: string[],
): { id: number; code: string; sub: string | null; gl: string | null; via?: string } | null {
  if (!code) { problems.push('ไม่มี element_code'); return null }
  let target = code
  let via: string | undefined
  let legacy: string | undefined
  if (!lookups.elements.has(code)) {
    if (!lookups.retired?.has(code)) { problems.push(`ไม่พบ cost element ${code}`); return null }
    const hint = RETIRED_ACCOUNT[code]
    if (!gl) {
      problems.push(`${code} เลิกใช้แล้ว — ใส่ element_code เป็นบัญชี ${hint?.account ?? '(เลขบัญชี)'}${hint?.sub ? ` และ sub_code ${hint.sub}` : ''}`)
      return null
    }
    if (!lookups.elements.has(gl) || lookups.pending?.has(gl)) { problems.push(`${code} เลิกใช้แล้ว และไม่พบบัญชี ${gl} ใน cost element`); return null }
    target = gl
    via = `${code}→${gl}`
    legacy = code
  }
  const pending = lookups.pending?.has(target) ?? false
  if (!pending && gl && gl !== target) { problems.push(`gl_account ${gl} ไม่ตรงกับ element_code ${target}`); return null }
  const known = lookups.subs?.get(target)
  let sub = subIn
  if (sub) {
    if (!known?.has(sub)) { problems.push(`ไม่พบ sub_code ${sub} ของ ${target}${known?.size ? ` (มี ${[...known].join(', ')})` : ''}`); return null }
  } else if (!pending) {
    const auto = subCodeOf(target, { legacyCode: legacy, description })
    sub = auto && (!lookups.subs || known?.has(auto)) ? auto : null
  }
  return { id: lookups.elements.get(target)!, code: target, sub, gl: pending ? (gl ? gl.slice(0, 40) : null) : target, via }
}

export interface TemplateElement {
  code: string; name: string; category: string; group_code?: string | null; pending?: boolean
  subs?: { code: string; name: string }[]
}

// Empty template with the same columns + an element list sheet.
export function buildCostTemplate(elements: TemplateElement[]): Buffer {
  const wb = XLSX.utils.book_new()
  const sample = ['2026-11', '0X202', 'Z01', '56521', 'SHP', '', 'ตัวอย่าง: ลบแถวนี้ก่อนอัปโหลด', 1000, 'kg', 35000, 'PO-0000', '']
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[...COST_COLUMNS], sample]), 'Actual import')
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.aoa_to_sheet([
      ['code', 'name', 'category', 'group', 'sub_codes', 'pending'],
      ...elements.map(e => [
        e.code, e.name, e.category, e.group_code ?? '',
        (e.subs ?? []).map(s => `${s.code} = ${s.name}`).join('; '), e.pending ? 'ยังไม่มีเลขบัญชี' : '',
      ]),
    ]),
    'Cost elements',
  )
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
