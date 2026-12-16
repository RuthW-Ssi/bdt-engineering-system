import * as XLSX from 'xlsx'

// Standard-rate register (Production-Std-Time-Cost-Machines workbook, sheet "Rate register").
// Header on row 1, columns found by name. A blank rate_id row is skipped. Any bad row means the
// whole file is rejected (the caller inserts nothing). The file's own status / approval columns
// are ignored — an import is always a DRAFT.

export const RATE_SHEET = 'Rate register'
export const RATE_BASES = ['ASSUMPTION', 'ACTUAL', 'STUDY', 'QUOTE'] as const

export interface RateRow {
  row: number
  rate_code: string
  product_type: string
  process: string
  workcenter: string | null
  rate_type: string
  uom: string
  value: number
  basis: string
  source_period: string | null
  source_ref: string | null
  sample_size: number | null
  file_version: string | null
  effective_from: string // YYYY-MM-DD
  change_note: string | null
}
export interface RateParseError { row: number; message: string }

const str = (v: unknown) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim())
const key = (v: unknown) => str(v).toLowerCase()
const REQUIRED = ['rate_id', 'product_type', 'process', 'rate_type', 'uom', 'value', 'basis', 'effective_from']
const MAX_LEN: Record<string, number> = {
  rate_id: 20, product_type: 80, process: 80, 'workcenter / input': 120, rate_type: 30, uom: 20,
  basis: 12, source_period: 7, source_ref: 255, version: 20, change_note: 255,
}

function toDate(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return new Date(v.getTime() + 12 * 3600_000).toISOString().slice(0, 10) // +12h absorbs a timezone shift
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(v))
  if (!m) return null
  const iso = `${m[1]}-${m[2]}-${m[3]}`
  // round-trip rejects impossible dates such as 2026-02-31
  return !Number.isNaN(Date.parse(iso)) && new Date(iso + 'T00:00:00Z').toISOString().slice(0, 10) === iso ? iso : null
}

export function parseRateRegister(buffer: Buffer): { rows: RateRow[]; errors: RateParseError[] } {
  let grid: unknown[][]
  try {
    const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true })
    const ws = wb.Sheets[RATE_SHEET]
    if (!ws) return { rows: [], errors: [{ row: 0, message: `ไม่พบชีต "${RATE_SHEET}"` }] }
    grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null, raw: true })
  } catch {
    return { rows: [], errors: [{ row: 0, message: 'อ่านไฟล์ไม่ได้ — ต้องเป็น .xlsx หรือ .xls' }] }
  }
  const col = new Map<string, number>()
  ;(grid[0] ?? []).forEach((h, i) => { if (str(h)) col.set(key(h), i) })
  const missing = REQUIRED.filter(c => !col.has(c))
  if (missing.length) return { rows: [], errors: [{ row: 1, message: `ไม่พบคอลัมน์: ${missing.join(', ')}` }] }
  const get = (r: unknown[], name: string) => (col.has(name) ? r[col.get(name)!] : null)

  const rows: RateRow[] = []
  const errors: RateParseError[] = []
  const seen = new Set<string>()
  grid.slice(1).forEach((r, i) => {
    const row = i + 2
    const code = str(get(r, 'rate_id'))
    if (!code) return
    const bad = (message: string) => errors.push({ row, message: `${code}: ${message}` })
    if (seen.has(code)) return bad('rate_id ซ้ำในไฟล์')
    seen.add(code)
    for (const c of ['product_type', 'process', 'rate_type', 'uom']) if (!str(get(r, c))) return bad(`${c} ว่าง`)
    for (const [c, max] of Object.entries(MAX_LEN)) if (str(get(r, c)).length > max) return bad(`${c} ยาวเกิน ${max} ตัวอักษร`)
    const rawValue = get(r, 'value')
    const value = typeof rawValue === 'number' ? rawValue : Number(str(rawValue).replace(/,/g, ''))
    if (str(rawValue) === '' || !Number.isFinite(value)) return bad('value ไม่ใช่ตัวเลข')
    if (Math.abs(value) >= 1e12) return bad('value เกินขีดจำกัด (ต้องน้อยกว่า 1e12)')
    const basis = str(get(r, 'basis')).toUpperCase()
    if (!(RATE_BASES as readonly string[]).includes(basis)) return bad(`basis ต้องเป็น ${RATE_BASES.join(' / ')}`)
    const effective_from = toDate(get(r, 'effective_from'))
    if (!effective_from) return bad('effective_from ไม่ใช่วันที่')
    const rawSample = get(r, 'sample_size')
    const sample = str(rawSample) === '' ? null : Number(rawSample)
    if (sample != null && (!Number.isInteger(sample) || sample < 0 || sample > 2147483647)) return bad('sample_size ต้องเป็นจำนวนเต็ม 0–2147483647')
    rows.push({
      row, rate_code: code,
      product_type: str(get(r, 'product_type')), process: str(get(r, 'process')),
      workcenter: str(get(r, 'workcenter / input')) || null,
      rate_type: str(get(r, 'rate_type')), uom: str(get(r, 'uom')), value, basis,
      source_period: str(get(r, 'source_period')) || null, source_ref: str(get(r, 'source_ref')) || null,
      sample_size: sample, file_version: str(get(r, 'version')) || null,
      effective_from, change_note: str(get(r, 'change_note')) || null,
    })
  })
  return { rows, errors }
}
