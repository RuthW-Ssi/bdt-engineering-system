import * as XLSX from 'xlsx'

// Part Production P1 — plate import template (plan section 5). Sheet "Plates", row 1 header, columns found by name.
export const PLATE_COLUMNS = [
  'source_plate_no', 'source_type', 'grade', 'thick_mm', 'width_mm', 'length_mm', 'weight_kg',
  'heat_no', 'coil_no', 'production_lot', 'mill_cert_no', 'supplier', 'grn_ref', 'location', 'remark',
] as const
export const PLATE_SOURCE_TYPES = ['MILL_PLATE', 'COIL_CUT', 'REMNANT', 'PURCHASED'] as const
export const MAX_PLATE_ROWS = 2000
export const MAX_PLATE_FILE_BYTES = 10 * 1024 * 1024
export const DEFAULT_PLATE_LOCATION = 'WH/Plate'
export const STEEL_KG_PER_MM3 = 7.85e-6

const REQUIRED = ['source_plate_no', 'source_type', 'grade', 'thick_mm', 'width_mm', 'length_mm'] as const
// [max length, value is mandatory in the DB]
const TEXT_MAX: Record<string, number> = {
  source_plate_no: 60, grade: 30, heat_no: 60, coil_no: 60, production_lot: 60,
  mill_cert_no: 100, supplier: 120, grn_ref: 60, location: 40, remark: 255,
}

export interface ParsedPlateRow {
  row: number // Excel row number
  source_plate_no: string
  source_type: string
  grade: string
  thick_mm: number
  width_mm: number
  length_mm: number
  weight_kg: number
  heat_no: string | null
  coil_no: string | null
  production_lot: string | null
  mill_cert_no: string | null
  supplier: string | null
  grn_ref: string | null
  location: string | null // null = not given (default WH/Plate on create, unchanged on update)
  remark: string | null
}

export interface PlateRowError { row: number; message: string }

const str = (v: unknown) => (v == null ? '' : String(v).trim())
const orNull = (v: string) => (v === '' ? null : v)

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = str(v).replace(/,/g, '')
  if (s === '') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d
export const computePlateWeightKg = (thick: number, width: number, length: number) => round(thick * width * length * STEEL_KG_PER_MM3, 3)

/** validLocations = active pp_location codes a plate may be imported into; omitted = no location check (pure parse). */
export function parsePlateWorkbook(buffer: Buffer, validLocations?: readonly string[]): { rows: ParsedPlateRow[]; errors: PlateRowError[] } {
  let sheetRows: unknown[][]
  try {
    const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true, sheetRows: MAX_PLATE_ROWS + 20 })
    const name = wb.SheetNames.find(n => n.trim().toLowerCase() === 'plates') ?? wb.SheetNames[0]
    sheetRows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: '', raw: true })
  } catch {
    return { rows: [], errors: [{ row: 0, message: 'อ่านไฟล์ไม่ได้ — ต้องเป็น .xlsx' }] }
  }

  const headers = (sheetRows[0] ?? []).map(c => str(c).toLowerCase())
  const col: Record<string, number> = {}
  headers.forEach((h, i) => { if (h && !(h in col)) col[h] = i })
  const missing = REQUIRED.filter(c => col[c] === undefined)
  if (missing.length) return { rows: [], errors: [{ row: 1, message: `ไม่พบหัวคอลัมน์: ${missing.join(', ')} — ใช้ template จากหน้า Plate Stock` }] }

  const cell = (r: unknown[], key: string) => (col[key] === undefined ? '' : r[col[key]])
  const dataRows = sheetRows.slice(1).map((r, i) => ({ r, row: i + 2 })).filter(({ r }) => r.some(c => str(c) !== ''))
  if (dataRows.length > MAX_PLATE_ROWS) {
    return { rows: [], errors: [{ row: 0, message: `ไฟล์มี ${dataRows.length} แถว — รับสูงสุด ${MAX_PLATE_ROWS} แถวต่อไฟล์` }] }
  }
  if (!dataRows.length) return { rows: [], errors: [{ row: 0, message: 'ไม่มีข้อมูลในไฟล์' }] }

  const rows: ParsedPlateRow[] = []
  const errors: PlateRowError[] = []
  const seen = new Map<string, number>()

  for (const { r, row } of dataRows) {
    const errs: string[] = []
    const text: Record<string, string> = {}
    for (const [k, max] of Object.entries(TEXT_MAX)) {
      text[k] = str(cell(r, k))
      if (text[k].length > max) errs.push(`${k} ยาวเกิน ${max} ตัวอักษร`)
    }
    for (const k of ['source_plate_no', 'grade']) if (!text[k]) errs.push(`${k} ต้องไม่ว่าง`)
    // Plate numbers are stored upper-case: the DB lookup and the unique index are case-sensitive.
    text.source_plate_no = text.source_plate_no.toUpperCase()

    if (validLocations && text.location && !validLocations.includes(text.location)) {
      errs.push(`location "${text.location}" ไม่มีในระบบหรือถูกปิดใช้งาน — ใช้ได้: ${validLocations.join(', ') || '(ไม่มี)'}`)
    }

    const sourceType = str(cell(r, 'source_type')).toUpperCase()
    if (!sourceType) errs.push('source_type ต้องไม่ว่าง')
    else if (!(PLATE_SOURCE_TYPES as readonly string[]).includes(sourceType)) {
      errs.push(`source_type "${sourceType}" ไม่ถูกต้อง (${PLATE_SOURCE_TYPES.join(' / ')})`)
    }

    const dims: Record<string, number> = {}
    for (const k of ['thick_mm', 'width_mm', 'length_mm']) {
      const n = toNumber(cell(r, k))
      if (n === null || n <= 0) errs.push(`${k} ต้องเป็นตัวเลขมากกว่า 0`)
      else if (n >= 1e8) errs.push(`${k} มากเกินไป`)
      else dims[k] = n
    }

    let weight: number | null = null
    if (str(cell(r, 'weight_kg')) !== '') {
      weight = toNumber(cell(r, 'weight_kg'))
      if (weight === null || weight <= 0) errs.push('weight_kg ต้องเป็นตัวเลขมากกว่า 0 (หรือเว้นว่าง)')
    }

    if (!text.heat_no && !text.production_lot) errs.push('ต้องระบุ heat_no หรือ production_lot อย่างน้อยหนึ่งอย่าง')
    if (sourceType === 'COIL_CUT' && !text.coil_no) errs.push('coil_no ต้องระบุเมื่อ source_type = COIL_CUT')

    if (text.source_plate_no) {
      const key = text.source_plate_no
      const first = seen.get(key)
      if (first !== undefined) errs.push(`source_plate_no ซ้ำกับแถว ${first}`)
      else seen.set(key, row)
    }

    if (errs.length) {
      for (const message of errs) errors.push({ row, message })
      continue
    }
    rows.push({
      row,
      source_plate_no: text.source_plate_no,
      source_type: sourceType,
      grade: text.grade,
      thick_mm: dims.thick_mm,
      width_mm: dims.width_mm,
      length_mm: dims.length_mm,
      weight_kg: weight ?? computePlateWeightKg(dims.thick_mm, dims.width_mm, dims.length_mm),
      heat_no: orNull(text.heat_no),
      coil_no: orNull(text.coil_no),
      production_lot: orNull(text.production_lot),
      mill_cert_no: orNull(text.mill_cert_no),
      supplier: orNull(text.supplier),
      grn_ref: orNull(text.grn_ref),
      location: orNull(text.location),
      remark: orNull(text.remark),
    })
  }
  return { rows, errors }
}

export function buildPlateTemplate(): Buffer {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[...PLATE_COLUMNS]]), 'Plates')
  const samples = [
    ['SC-PL-000871', 'MILL_PLATE', 'SS400', 12, 2438, 6096, 1400.2, 'H2412345', '', '', 'MC-24-0098', 'SSI', 'GRN-2612-014', 'WH/Plate', ''],
    ['C88213-07', 'COIL_CUT', 'SM490', 9, 1524, 6096, '', 'H2409911', 'C88213', '', 'MC-24-0102', 'SSI', 'GRN-2612-015', '', ''],
  ]
  const notes = [
    ['column', 'required', 'note'],
    ['source_plate_no', 'yes', 'unique plate number from supply chain; used to update an existing AVAILABLE plate'],
    ['source_type', 'yes', PLATE_SOURCE_TYPES.join(' / ')],
    ['grade', 'yes', 'e.g. SS400, SM490'],
    ['thick_mm / width_mm / length_mm', 'yes', 'greater than 0'],
    ['weight_kg', 'no', 'blank = thick x width x length x 7.85e-6'],
    ['heat_no / production_lot', 'one of', 'at least one of heat_no or production_lot'],
    ['coil_no', 'COIL_CUT', 'required when source_type = COIL_CUT'],
    ['location', 'no', `default ${DEFAULT_PLATE_LOCATION}`],
    ['limits', '', `.xlsx, up to ${MAX_PLATE_ROWS} rows, ${MAX_PLATE_FILE_BYTES / 1024 / 1024} MB. Any error rejects the whole file.`],
  ]
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[...PLATE_COLUMNS], ...samples]), 'Example')
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(notes), 'Notes')
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}
