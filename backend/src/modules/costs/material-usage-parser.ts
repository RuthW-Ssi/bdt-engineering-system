import * as XLSX from 'xlsx'

// Project costing (V4 vs V3 for steel plate): read the nesting team's
// "Material usage of <project> - <what> - <date>.xlsm" workbooks.
// Only sheet "DataTable" is read — the other sheets (SetParameter, SQL …) are
// never touched, they hold connection settings that must not be stored.
// DataTable header (as of 2026-12): Item | Quality | Thickness | Width | Length |
//   Weight | Cutting plan | NC File | Plate ID | Net | Gross | Scrap |
//   Total Length Offcut (M) | Loss | Offcut | Location
//   Weight = whole plate · Gross = part of the plate used by this nest
//   Net = parts · Scrap = Gross − Net · Loss = kerf part of scrap
//   Weight − Gross = remnant kept for a later nest

export interface UsageRow {
  file: string
  label: string // file name without "Material usage of" and extension
  project_code: string
  period: string | null // YYYY-MM from the date in the file name
  lot: string | null // "Zone 3 · Lot 2" / "Lot 1.2" from the file name
  cutting_plan: string
  plate_id: string
  source_ref: string | null // stock the plate came from: coil / plate id, "BIF", "offcut" (newer files only)
  nc_file: string | null
  quality: string | null
  thickness_mm: number | null
  width_mm: number | null
  length_mm: number | null
  plate_kg: number
  gross_kg: number
  net_kg: number
  scrap_kg: number
  loss_kg: number
  offcut_m: number
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTH_TYPOS: Record<string, string> = { nob: 'nov' } // seen in a real file name
const str = (v: unknown) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim())
const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : Number(str(v).replace(/,/g, ''))
  return Number.isFinite(n) ? n : 0
}
const numOrNull = (v: unknown) => (v == null || str(v) === '' ? null : num(v))
const r3 = (n: number) => Math.round(n * 1000) / 1000

export function usageLabel(fileName: string): string {
  return str(fileName.replace(/\.xls[xm]?$/i, '').replace(/^material usage of\s*/i, ''))
}

/** "0 X224 …" / "0x225 …" → "0X224". */
export function projectFromName(fileName: string): string | null {
  const m = /0\s*X\s*(\d{3})/i.exec(fileName)
  return m ? `0X${m[1]}` : null
}

/** "zone 3 Lot 2" → "Zone 3 · Lot 2", "LOT1.1" → "Lot 1.1", "zone 1-3" → "Zone 1-3". */
export function lotFromName(fileName: string): string | null {
  const zone = /zone\s*(\d+(?:-\d+)?)/i.exec(fileName) // "zone 1-3" is a range, "zone1 - 21 sep" is zone 1 + a date
  const lot = /lot\s*(\d+(?:\.\d+)?)/i.exec(fileName)
  const parts = [zone && `Zone ${zone[1]}`, lot && `Lot ${lot[1]}`].filter(Boolean)
  return parts.length ? parts.join(' · ') : null
}

/**
 * "… - 22 Oct 2026.xlsm" → "2026-10". A date written without a year takes the
 * latest such month not after `today` ("28 Oct" read in Jan 2027 → 2026-10).
 */
export function periodFromName(fileName: string, today = new Date()): string | null {
  const re = /(\d{1,2})\s*([A-Za-z]{3,9})\.?(?:\s*(\d{4}))?/g
  let found: string | null = null
  for (let m = re.exec(fileName); m; m = re.exec(fileName)) {
    const word = m[2].slice(0, 3).toLowerCase()
    const idx = MONTHS.indexOf(MONTH_TYPOS[word] ?? word)
    if (idx < 0) continue
    let year = m[3] ? Number(m[3]) : today.getFullYear()
    if (!m[3] && idx > today.getMonth()) year -= 1
    found = `${year}-${String(idx + 1).padStart(2, '0')}` // last date in the name wins
  }
  return found
}

export function parseMaterialUsage(fileName: string, buffer: Buffer, today = new Date()): { rows: UsageRow[]; warnings: string[] } {
  const wb = XLSX.read(buffer, { type: 'buffer', sheets: ['DataTable'] })
  const ws = wb.Sheets.DataTable
  if (!ws) return { rows: [], warnings: [`${fileName}: ไม่พบชีต DataTable — ไม่ใช่ไฟล์ Material usage`] }
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: null, raw: true })
  const headerIdx = grid.findIndex(r => (r ?? []).some(c => str(c) === 'Plate ID'))
  if (headerIdx < 0) return { rows: [], warnings: [`${fileName}: ไม่พบหัวตาราง (Plate ID)`] }
  // Newer files carry two look-alike headers: "plate ID" (stock source: coil id / BIF / offcut)
  // and "Plate ID" (the nesting plate number). An exact-case match wins over a case-insensitive one.
  const header = grid[headerIdx].map(str)
  const colOf = (name: string) => {
    const exact = header.indexOf(name)
    return exact >= 0 ? exact : header.findIndex(h => h.toLowerCase() === name.toLowerCase())
  }
  const missing = ['Cutting plan', 'Plate ID', 'Weight', 'Net', 'Gross'].filter(k => colOf(k) < 0)
  if (missing.length) return { rows: [], warnings: [`${fileName}: ไม่มีคอลัมน์ ${missing.join(', ')}`] }
  const sourceCol = header.findIndex(h => h === 'plate ID')
  const get = (r: unknown[], k: string) => { const i = colOf(k); return i >= 0 ? r[i] : null }

  const warnings: string[] = []
  const label = usageLabel(fileName)
  const lot = lotFromName(fileName)
  const period = periodFromName(fileName, today)
  if (!period) warnings.push(`${fileName}: ไม่พบวันที่ในชื่อไฟล์ — เดือนว่างไว้`)
  const rows: UsageRow[] = []
  for (const r of grid.slice(headerIdx + 1)) {
    if (!r) continue
    const plateId = str(get(r, 'Plate ID'))
    const cp = str(get(r, 'Cutting plan'))
    if (!plateId && !cp) continue
    const projectCode = projectFromName(fileName) ?? (/^(\d{3})-/.exec(cp) ? `0X${cp.slice(0, 3)}` : null)
    if (!projectCode) {
      warnings.push(`${fileName}: แผ่น ${plateId || cp} หาโครงการไม่ได้ (ชื่อไฟล์/cutting plan) — ข้าม`)
      continue
    }
    const gross = num(get(r, 'Gross'))
    const net = num(get(r, 'Net'))
    rows.push({
      file: fileName, label, project_code: projectCode, period, lot,
      cutting_plan: cp, plate_id: plateId, source_ref: sourceCol >= 0 ? str(r[sourceCol]) || null : null, nc_file: str(get(r, 'NC File')) || null,
      quality: str(get(r, 'Quality')) || null,
      thickness_mm: numOrNull(get(r, 'Thickness')), width_mm: numOrNull(get(r, 'Width')), length_mm: numOrNull(get(r, 'Length')),
      plate_kg: r3(num(get(r, 'Weight'))), gross_kg: r3(gross), net_kg: r3(net),
      scrap_kg: r3(colOf('Scrap') >= 0 ? num(get(r, 'Scrap')) : gross - net),
      loss_kg: r3(num(get(r, 'Loss'))), offcut_m: r3(num(get(r, 'Total Length Offcut (M)'))),
    })
  }
  if (!rows.length) warnings.push(`${fileName}: ไม่มีแถวแผ่นเหล็ก`)
  return { rows, warnings }
}
