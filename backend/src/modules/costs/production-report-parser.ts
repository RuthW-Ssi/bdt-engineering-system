import * as XLSX from 'xlsx'

// Project costing level 2 draft: read the plant's monthly "Production Report"
// workbook (one sheet per month, e.g. "Nov-2026"). Layout, as sent 2026-12-15:
//   row 1, col A   the month (a date)
//   row 2          Item | Days/Weight | Project Name | Zone | day 1 … day N | total
//   process block  "<n> | <process name>" then pairs of rows per project/lot:
//                  "BIF | จำนวนชิ้น (Pcs.) | <project> | <lot> | daily pcs …"
//                  "BIF | น้ำหนัก (Kgs)    |           |       | daily kg …"
// Only the day columns are summed (the trailing total column is ignored).
// Rows without a project name (machine summary / man-power blocks) are skipped.

export interface OutputRow { period: string; project_name: string; lot: string; process: string; pcs: number; kg: number }

const str = (v: unknown) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim())
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** "Primer Painting (ยี)" → "Primer Painting": drop "(-)" and brackets holding only a person's Thai name. */
export function normalizeProcess(name: string): string {
  return str(name.replace(/\((?:\s*[-\u0E00-\u0E7F]+\s*)\)/g, ''))
}

function sheetPeriod(a1: unknown, sheetName: string): string | null {
  if (a1 instanceof Date && !isNaN(a1.getTime())) return `${a1.getFullYear()}-${String(a1.getMonth() + 1).padStart(2, '0')}`
  const m = /^([A-Za-z]{3})[a-z]*-(\d{4})$/.exec(sheetName.trim())
  if (!m) return null
  const idx = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[1].toLowerCase())
  return idx < 0 ? null : `${m[2]}-${String(idx + 1).padStart(2, '0')}`
}

/** Day columns = header cells after "Zone" that are a date or a day number 1–31. */
function dayColumns(header: unknown[]): number[] {
  const cols: number[] = []
  header.forEach((c, i) => {
    if (i < 4) return
    if (c instanceof Date || (typeof c === 'number' && Number.isInteger(c) && c >= 1 && c <= 31)) cols.push(i)
  })
  return cols
}

export function parseProductionReport(buffer: Buffer): { rows: OutputRow[]; warnings: string[] } {
  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: true })
  const rows: OutputRow[] = []
  const warnings: string[] = []
  for (const name of wb.SheetNames) {
    const grid = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: null, raw: true })
    const period = sheetPeriod(grid[0]?.[0], name)
    const headerIdx = grid.findIndex(r => str(r?.[0]).toLowerCase() === 'item' && str(r?.[2]).toLowerCase().startsWith('project'))
    if (!period || headerIdx < 0) {
      warnings.push(`ข้ามชีต "${name}" — ไม่ใช่รูปแบบ Production Report รายเดือน`)
      continue
    }
    const days = dayColumns(grid[headerIdx])
    const sum = (r: unknown[]) => days.reduce((s, i) => s + num(r[i]), 0)
    // Several lines can repeat the same project/lot/process: add them up.
    const acc = new Map<string, OutputRow>()
    let process = ''
    let current: { project: string; lot: string; pcs: number } | null = null
    for (const r of grid.slice(headerIdx + 1)) {
      if (!r) continue
      const label = str(r[1])
      if (typeof r[0] === 'number' && label) { process = normalizeProcess(label); current = null; continue }
      if (label.startsWith('จำนวนชิ้น')) {
        const project = str(r[2])
        current = project ? { project, lot: str(r[3]), pcs: sum(r) } : null
        continue
      }
      if (label.startsWith('น้ำหนัก') && current && process) {
        const kg = sum(r)
        if (kg || current.pcs) {
          const key = `${current.project.toLowerCase()}|${current.lot}|${process}`
          const row = acc.get(key) ?? { period, project_name: current.project, lot: current.lot, process, pcs: 0, kg: 0 }
          row.pcs += current.pcs
          row.kg += kg
          acc.set(key, row)
        }
        current = null
      }
    }
    rows.push(...acc.values())
  }
  if (!rows.length) warnings.push('ไม่พบข้อมูลผลผลิตในไฟล์')
  return { rows, warnings }
}
