import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import * as ExcelJS from 'exceljs'
import { PrismaService } from '../../prisma/prisma.service'
import {
  META_SHEET_NAME, sanitizeSheetNames, buildProgressColumns, type ProgressColumnSpec,
  computeColumnGroups, HEADER_ROWS, DATA_START_ROW, GROUP_RESPONSIBLE_LABELS,
  EDITABLE_FILL, isEditableColumn, computeProgressMetrics, zoneTotalWeightKg,
  type ProgressComputedKind,
} from './progress-excel'

const HEADER_FILL_ARGB = 'FFD9D9D9' // matches the legacy sheet's header shading
const solidFill = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } })

// The legacy sheet's own per-cell border storage is inconsistent (a header
// cell here and there missing a side, likely leftover manual-editing noise
// — its DATA rows are a clean, deliberate thin grid throughout). A uniform
// thin border on every cell renders as the same complete grid without
// chasing that noise.
const THIN_BLACK = { style: 'thin' as const, color: { argb: 'FF000000' } }
const FULL_THIN_BORDER: Partial<ExcelJS.Borders> = { top: THIN_BLACK, left: THIN_BLACK, bottom: THIN_BLACK, right: THIN_BLACK }

// The legacy sheet's own font, verified per header row: title + group
// labels at 16pt, "ผู้รับผิดชอบ" + standalone columns at 12pt, sub-headers
// at 9pt — all "Angsana New" (the Thai serif font it uses throughout).
const HEADER_FONT_NAME = 'Angsana New'
const TITLE_SIZE = 16
const GROUP_LABEL_SIZE = 16
const RESP_SIZE = 12
const SUBHEADER_SIZE = 9
const STANDALONE_HEADER_SIZE = 12

// The legacy sheet's own row heights for rows 1-4 — tall enough (row 4
// especially) for wrapped, multi-line Thai sub-header text to display in
// full rather than getting visually clipped to its last line.
const HEADER_ROW_HEIGHTS = [26.25, 26.25, 20.25, 39.75]

// Payment status has no flat data fill in the legacy sheet — it's colored
// by real Excel conditional formatting, one rule per status value, using
// Excel's own built-in Good/Neutral/Bad palette (verified against the
// legacy file's actual conditionalFormattings, not guessed).
const PAYMENT_STATUS_CF_STYLES: Record<PaymentStatus, { bg: string; text: string }> = {
  'Not Disbursed': { bg: 'FFFFC7CE', text: 'FF9C0006' },
  Disbursed: { bg: 'FFFFEB9C', text: 'FF9C5700' },
  Paid: { bg: 'FFC6EFCE', text: 'FF006100' },
}

function colLetter(n: number): string {
  let s = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    s = String.fromCharCode(65 + rem) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

import { PAYMENT_STATUSES, type PaymentStatus } from './progress-shared'
import { NO_STAGES_MESSAGE, loadProjectStages, toView, type StageDef } from './progress-store'

interface AssemblyRow {
  assembly_mark: string
  name: string | null
  weight_kg: unknown
  qty: unknown
  surface_area_m2: unknown
  length_mm: unknown
  width_mm: unknown
  height_mm: unknown
  progress: Record<string, unknown> | null
  dispatch: { zone_id: number | null }
}

@Injectable()
export class ProgressExportService {
  constructor(private readonly prisma: PrismaService) {}

  async exportProgress(projectCode: string): Promise<{ buffer: ExcelJS.Buffer; filename: string }> {
    const project = await this.prisma.project.findUnique({ where: { project_code: projectCode } })
    if (!project) throw new NotFoundException(`Project ${projectCode} not found`)

    const zones = await this.prisma.project_zone.findMany({
      where: { project_id: project.id, active: true },
      orderBy: [{ erection_sequence: 'asc' }, { id: 'asc' }],
      select: { id: true, label: true },
    })
    const sheetNames = sanitizeSheetNames(zones.map(z => z.label))
    // The Fabrication columns are the project's own stages (2026-12-08).
    const stages = await loadProjectStages(this.prisma, project.id)
    if (!stages.some(s => s.active)) throw new BadRequestException(NO_STAGES_MESSAGE)
    const columns = buildProgressColumns(stages)

    const assemblies = await this.prisma.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: project.id } },
      orderBy: { assembly_mark: 'asc' },
      select: {
        assembly_mark: true, name: true, weight_kg: true, qty: true,
        surface_area_m2: true, length_mm: true, width_mm: true, height_mm: true,
        progress: true,
        stage_progress: { select: { stage_id: true, pct: true } },
        dispatch: { select: { zone_id: true } },
      },
    })
    // One field map per mark: fixed fields + `stage:<id>` values.
    for (const a of assemblies as unknown as { progress: Record<string, unknown> | null; stage_progress: { stage_id: number; pct: number }[] }[]) {
      a.progress = toView(a.progress, a.stage_progress)
    }

    const workbook = new ExcelJS.Workbook()

    // Hidden meta sheet, added first — round-tripped by import to confirm
    // the uploaded file actually came from THIS project (whole-file reject
    // otherwise, before any zone sheet is even looked at).
    const meta = workbook.addWorksheet(META_SHEET_NAME, { state: 'veryHidden' })
    meta.addRow(['project_code', project.project_code])
    // Thai time (UTC+7, no DST) — UTC dated a 06:00 export as the day before.
    const local = new Date(Date.now() + 7 * 3600_000).toISOString() // 2026-12-04T14:30:05.123Z, read as +07:00
    meta.addRow(['exported_at', `${local.slice(0, 19)}+07:00`])
    // Which stages the file was made with — import refuses it once they change.
    const activeStages = stages.filter(s => s.active).sort((a, b) => a.seq - b.seq || a.id - b.id)
    meta.addRow(['fab_stages', activeStages.map(s => s.id).join(',')])
    meta.addRow(['fab_weights', activeStages.map(s => s.weight).join(',')]) // a weight change alone doesn't block the import

    const paymentColIndex = columns.findIndex(c => c.field === 'payment_status') + 1 // 1-indexed

    zones.forEach((zone, i) => {
      const sheet = workbook.addWorksheet(sheetNames[i])
      columns.forEach((_, colIdx) => { sheet.getColumn(colIdx + 1).width = 12 })

      this.writeHeader(sheet, project.name, columns)

      const rows = assemblies.filter(a => a.dispatch.zone_id === zone.id) as unknown as AssemblyRow[]
      const totalWeightKg = zoneTotalWeightKg(rows)

      rows.forEach((a, idx) => {
        const row = sheet.addRow(this.buildDataRow(idx, zone.label, a, totalWeightKg, columns, stages))
        columns.forEach((col, colIdx) => {
          const cell = row.getCell(colIdx + 1)
          cell.border = FULL_THIN_BORDER
          if (isEditableColumn(col)) {
            cell.fill = solidFill(EDITABLE_FILL)
            cell.protection = { locked: false }
          }
        })
      })

      // Real Excel data-validation dropdown — constrains what a fresh cell
      // offers, doesn't prevent typing over it (progress-import.service.ts
      // treats an out-of-list value as a skipped cell, not a reject).
      if (rows.length) {
        for (let r = DATA_START_ROW; r <= DATA_START_ROW + rows.length - 1; r++) {
          sheet.getCell(r, paymentColIndex).dataValidation = {
            type: 'list',
            allowBlank: true,
            formulae: [`"${PAYMENT_STATUSES.join(',')}"`],
          }
        }
        sheet.getColumn(paymentColIndex).width = 16

        const col = colLetter(paymentColIndex)
        const ref = `${col}${DATA_START_ROW}:${col}${DATA_START_ROW + rows.length - 1}`
        sheet.addConditionalFormatting({
          ref,
          rules: PAYMENT_STATUSES.map((status, priority) => ({
            type: 'cellIs', operator: 'equal', priority: priority + 1,
            formulae: [`"${status}"`],
            style: {
              fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: PAYMENT_STATUS_CF_STYLES[status].bg } },
              font: { color: { argb: PAYMENT_STATUS_CF_STYLES[status].text } },
            },
          })),
        })
      }
    })

    // Lock everything but the yellow cells. No password — this only stops
    // accidental typing; import still checks every cell on its own.
    for (const sheet of workbook.worksheets) {
      if (sheet.name === META_SHEET_NAME) continue
      await sheet.protect('', { selectLockedCells: true, selectUnlockedCells: true, formatColumns: true, formatRows: true })
    }

    const buffer = await workbook.xlsx.writeBuffer()
    // Date + HHmm, so several exports on one day stay apart (no ":" — Windows forbids it).
    const filename = `${project.project_code}_progress_${local.slice(0, 10)}_${local.slice(11, 13)}${local.slice(14, 16)}.xlsx`
    return { buffer, filename }
  }

  // Rows 1-4: title, group/standalone labels, "ผู้รับผิดชอบ" row (the
  // legacy sheet's own names — this system tracks no such data of its
  // own), sub-headers — mirrors the site team's own legacy tracking sheet
  // layout, fills included.
  private writeHeader(sheet: ExcelJS.Worksheet, projectName: string, columns: ProgressColumnSpec[]) {
    const totalCols = columns.length
    const groups = computeColumnGroups(columns)
    const groupAtCol = new Map<number, (typeof groups)[number]>()
    groups.forEach(g => { for (let c = g.startCol; c <= g.endCol; c++) groupAtCol.set(c, g) })

    for (let r = 1; r <= HEADER_ROWS; r++) {
      for (let c = 1; c <= totalCols; c++) {
        const cell = sheet.getCell(r, c)
        cell.border = FULL_THIN_BORDER
        cell.fill = solidFill(HEADER_FILL_ARGB)
      }
      // The legacy sheet's own row heights — tall enough that wrapped,
      // multi-line Thai sub-headers (e.g. "น้ำหนักที่เบิกแล้ว") show in
      // full instead of getting clipped to their last line.
      sheet.getRow(r).height = HEADER_ROW_HEIGHTS[r - 1]
    }

    sheet.mergeCells(1, 1, 1, totalCols)
    const titleCell = sheet.getCell(1, 1)
    titleCell.value = `แผนงานผลิตและส่งของโครงการ ${projectName}`
    titleCell.font = { bold: true, size: TITLE_SIZE, name: HEADER_FONT_NAME }
    titleCell.alignment = { horizontal: 'center', vertical: 'middle' }

    for (const group of groups) {
      sheet.mergeCells(2, group.startCol, 2, group.endCol)
      const groupCell = sheet.getCell(2, group.startCol)
      groupCell.value = group.label
      groupCell.font = { bold: true, size: GROUP_LABEL_SIZE, name: HEADER_FONT_NAME }
      groupCell.alignment = { horizontal: 'center' }

      sheet.mergeCells(3, group.startCol, 3, group.endCol)
      const respCell = sheet.getCell(3, group.startCol)
      respCell.value = GROUP_RESPONSIBLE_LABELS[group.group]
      respCell.font = { bold: true, size: RESP_SIZE, name: HEADER_FONT_NAME }
      respCell.alignment = { horizontal: 'center' }
    }

    columns.forEach((col, i) => {
      const colNum = i + 1
      const group = groupAtCol.get(colNum)
      if (group) {
        const cell = sheet.getCell(4, colNum)
        cell.value = col.header
        cell.font = { bold: true, size: SUBHEADER_SIZE, name: HEADER_FONT_NAME }
        cell.alignment = { horizontal: 'center', wrapText: true }
        return
      }
      // Every other standalone column's header spans rows 2-4.
      sheet.mergeCells(2, colNum, 4, colNum)
      const cell = sheet.getCell(2, colNum)
      cell.value = col.header
      cell.font = { bold: true, size: STANDALONE_HEADER_SIZE, name: HEADER_FONT_NAME }
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
    })
  }

  private buildDataRow(idx: number, zoneLabel: string, a: AssemblyRow, totalWeightKg: number, columns: ProgressColumnSpec[], stages: StageDef[]): unknown[] {
    const p = a.progress
    const metrics = computeProgressMetrics(a, p, totalWeightKg, stages)
    return columns.map(col => {
      switch (col.kind) {
        case 'index': return idx + 1
        case 'zone': return zoneLabel
        case 'mark': return a.assembly_mark
        case 'readonly': return this.readonlyValue(col.field as string, a)
        case 'fab_stage': return p ? Number(p[col.field as string] ?? 0) : null // a stage with no row yet is 0%
        case 'date': {
          const v = p?.[col.field as string] as Date | null | undefined
          return v ? v.toISOString().slice(0, 10) : null
        }
        case 'pcs': return p?.[col.field as string] ?? null
        case 'status': return p?.payment_status ?? null
        case 'computed': return metrics[col.computed as ProgressComputedKind]
        default: return null
      }
    })
  }

  private readonlyValue(field: string, a: AssemblyRow): unknown {
    if (field === 'name') return a.name ?? ''
    const v = (a as unknown as Record<string, unknown>)[field]
    return v != null ? Number(v) : null
  }
}
