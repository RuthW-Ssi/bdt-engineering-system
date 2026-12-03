import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common'
import * as XLSX from 'xlsx'
import { PrismaService } from '../../prisma/prisma.service'
import { stripContractPrefix } from '../bom-upload/xlsx-parser.service'
import { PROGRESS_EXPORT_COLUMNS, META_SHEET_NAME, sanitizeSheetNames, computeColumnGroups, HEADER_ROWS, DATA_START_ROW } from './progress-excel'
import { clampPct, clampPcs, effectiveQty, PAYMENT_STATUSES, buildProgressCreateDefaults } from './progress-shared'
import { ProgressChangeLogService, type AuditableField, type DiffEntry } from './progress-change-log.service'
import { assertDepartmentCanEdit } from './progress-department'

// Far above any real zone (hundreds of marks); guards memory on a crafted file.
const MAX_SHEET_ROWS = 20000

const MARK_COL_INDEX = PROGRESS_EXPORT_COLUMNS.findIndex(c => c.kind === 'mark') // 0-indexed

// Structural header checks — {file row, file column} -> expected text.
// Only rows 2 (group/standalone labels) and 4 (sub-headers) carry real
// contract text; row 1 (title), row 3 ("ผู้รับผิดชอบ", always blank in
// this system) and row 5 (fab-stage weight footer, recalculated live) are
// decorative and deliberately NOT strict-validated — rewriting them by hand
// (or Excel/Sheets touching them on save) must not reject the file.
interface HeaderCheck { fileRow: number; col: number; expected: string }
function buildHeaderChecks(): HeaderCheck[] {
  const checks: HeaderCheck[] = []
  const groups = computeColumnGroups()
  const groupAtCol = new Map<number, (typeof groups)[number]>()
  groups.forEach(g => { for (let c = g.startCol; c <= g.endCol; c++) groupAtCol.set(c, g) })

  PROGRESS_EXPORT_COLUMNS.forEach((col, i) => {
    const colNum = i + 1
    const group = groupAtCol.get(colNum)
    if (group) {
      if (colNum === group.startCol) checks.push({ fileRow: 2, col: colNum, expected: group.label })
      checks.push({ fileRow: 4, col: colNum, expected: col.header })
    } else {
      checks.push({ fileRow: 2, col: colNum, expected: col.header })
    }
  })
  return checks
}
const HEADER_CHECKS = buildHeaderChecks()

export interface ProgressImportChange { zone: string; mark: string; field: AuditableField; old: unknown; new: unknown }
export interface ProgressImportSkip { zone: string; mark: string; field: AuditableField; rawValue: unknown; reason: string }
export interface ProgressImportUnmatched { zone: string; mark: string }
export interface ProgressImportResult {
  changes: ProgressImportChange[]
  unmatchedMarks: ProgressImportUnmatched[]
  skippedCells: ProgressImportSkip[]
}

interface ParsedRow {
  assemblyId: number
  zone: string
  mark: string
  fields: Partial<Record<AuditableField, unknown>>
  diff: DiffEntry[]
}

@Injectable()
export class ProgressImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly changeLog: ProgressChangeLogService,
  ) {}

  // `role` = the caller's department (ProjectProgressService.departmentOf,
  // live DB). Checked at preview too, so a denied section shows up before
  // the user confirms (2026-12-03).
  async previewImport(projectCode: string, buffer: Buffer, role: string | null): Promise<ProgressImportResult> {
    const { rows, unmatchedMarks, skippedCells } = await this.parseAndValidate(projectCode, buffer)
    assertRowsAllowed(role, rows)
    return {
      changes: rows.flatMap(r => r.diff.map(d => ({ zone: r.zone, mark: r.mark, field: d.field, old: d.old, new: d.new }))),
      unmatchedMarks,
      skippedCells,
    }
  }

  async confirmImport(projectCode: string, buffer: Buffer, fileName: string, userId: number, role: string | null): Promise<{ batchId: number | null; updated: number }> {
    // Re-parses the SAME uploaded file server-side rather than trusting a
    // client-held preview payload — cheap (small files), and the only way
    // to guarantee what gets written is exactly what was actually reviewed.
    const project = await this.findProjectOrThrow(projectCode)
    const { rows } = await this.parseAndValidate(projectCode, buffer)
    const touched = rows.filter(r => r.diff.length > 0)
    if (!touched.length) return { batchId: null, updated: 0 }

    // The preview diff was computed outside this transaction. Re-read each
    // row here and decide again — department check and what to write both
    // use the row as it is now, and only fields whose value changes are
    // written (2026-12-03 security review).
    const result = await this.prisma.$transaction(async tx => {
      const changed: ParsedRow[] = []
      for (const row of touched) {
        const current = await tx.bom_assembly_progress.findUnique({ where: { assembly_id: row.assemblyId } })
        const diff = this.changeLog.computeDiff(current, row.fields)
        if (diff.length) changed.push({ ...row, diff })
      }
      assertRowsAllowed(role, changed)
      for (const row of changed) {
        // Every value already passed parseCell's per-kind validation.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const fields = Object.fromEntries(row.diff.map(d => [d.field, row.fields[d.field]])) as Record<string, any>
        await tx.bom_assembly_progress.upsert({
          where: { assembly_id: row.assemblyId },
          create: { assembly_id: row.assemblyId, ...buildProgressCreateDefaults(fields, userId) },
          update: { ...fields, write_uid: userId, write_date: new Date() },
        })
      }
      if (!changed.length) return { batchId: null, updated: 0 }
      const { batchId } = await this.changeLog.logBatch(tx, {
        projectId: project.id,
        source: 'import',
        fileName,
        userId,
        rows: changed.map(r => ({ assemblyId: r.assemblyId, diff: r.diff })),
      })
      return { batchId, updated: changed.length }
    })

    return result
  }

  private async findProjectOrThrow(projectCode: string) {
    const project = await this.prisma.project.findUnique({ where: { project_code: projectCode } })
    if (!project) throw new NotFoundException(`Project ${projectCode} not found`)
    return project
  }

  // Shared by preview and confirm — everything up to (but not including)
  // the actual DB write. Throws BadRequestException on ANY structural
  // problem (wrong project, missing/renamed/reordered header column) —
  // whole-file reject, no partial parsing, per spec. Structural validation
  // (steps 1-2) runs to completion across every sheet BEFORE any row is
  // parsed, so a bad sheet #3 rejects the whole file even if sheets #1-2
  // looked fine — never a partial accept.
  private async parseAndValidate(
    projectCode: string,
    buffer: Buffer,
  ): Promise<{ rows: ParsedRow[]; unmatchedMarks: ProgressImportUnmatched[]; skippedCells: ProgressImportSkip[] }> {
    const project = await this.findProjectOrThrow(projectCode)
    const zones = await this.prisma.project_zone.findMany({
      where: { project_id: project.id, active: true },
      select: { id: true, label: true },
    })
    const sheetNames = sanitizeSheetNames(zones.map(z => z.label))
    const zoneBySheetName = new Map(zones.map((z, i) => [sheetNames[i], z]))

    const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true })

    const metaSheet = workbook.Sheets[META_SHEET_NAME]
    if (!metaSheet) throw new BadRequestException('This file has no _meta sheet — it was not exported from this system.')
    const metaRows = XLSX.utils.sheet_to_json<unknown[]>(metaSheet, { header: 1 })
    const metaProjectCode = metaRows.find(r => r[0] === 'project_code')?.[1]
    if (metaProjectCode !== project.project_code) {
      throw new BadRequestException(`This file was exported from project "${metaProjectCode ?? '?'}", not "${project.project_code}".`)
    }

    // 1. Validate every matched sheet's header BEFORE parsing any data row
    // — a structural problem on the LAST sheet must still reject sheets
    // that looked fine, per the whole-file-reject rule.
    const totalCols = PROGRESS_EXPORT_COLUMNS.length
    const sheetsToParse: { sheetName: string; zone: { id: number; label: string } }[] = []
    for (const [sheetName, zone] of zoneBySheetName) {
      const sheet = workbook.Sheets[sheetName]
      if (!sheet) continue // no sheet for this zone in the upload — not an error, just nothing to do
      // Size gate BEFORE decoding cells — a crafted !ref must not make
      // sheet_to_json allocate millions of rows/columns.
      const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1')
      const refWidth = range.e.c - range.s.c + 1
      if (refWidth > totalCols) {
        throw new BadRequestException(
          `Sheet '${sheetName}': expected ${totalCols} columns, found ${refWidth}. This file may be from an older export — export again and edit that copy.`,
        )
      }
      if (range.e.r + 1 > MAX_SHEET_ROWS) {
        throw new BadRequestException(`Sheet '${sheetName}' has too many rows (max ${MAX_SHEET_ROWS}). Export again and edit that copy.`)
      }
      const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null })
      const width = Math.max(0, ...aoa.slice(0, HEADER_ROWS).map(r => (r as unknown[])?.length ?? 0))
      if (width !== totalCols) {
        throw new BadRequestException(
          `Sheet '${sheetName}': expected ${totalCols} columns, found ${width}. This file may be from an older export — export again and edit that copy.`,
        )
      }
      for (const check of HEADER_CHECKS) {
        const rowArr = (aoa[check.fileRow - 1] ?? []) as unknown[]
        const found = rowArr[check.col - 1]
        if (found !== check.expected) {
          throw new BadRequestException(
            `Sheet '${sheetName}', row ${check.fileRow} column ${check.col}: expected '${check.expected}', found '${found ?? ''}'. Re-export and edit that copy instead of changing column names/order.`,
          )
        }
      }
      sheetsToParse.push({ sheetName, zone })
    }

    // 2. Every sheet passed structural validation — now parse data rows.
    const rows: ParsedRow[] = []
    const unmatchedMarks: ProgressImportUnmatched[] = []
    const skippedCells: ProgressImportSkip[] = []

    for (const { sheetName, zone } of sheetsToParse) {
      const sheet = workbook.Sheets[sheetName]
      const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null })

      // Assemblies currently in this zone, keyed by mark — exact match
      // first, then stripContractPrefix fallback (same idiom already used
      // in project-progress.service.ts's getProjectPositions).
      const assemblies = await this.prisma.bom_assembly.findMany({
        where: { status: 'ACTIVE', dispatch: { project_id: project.id, zone_id: zone.id } },
        select: { id: true, assembly_mark: true, qty: true },
      })
      const byMark = new Map(assemblies.map(a => [a.assembly_mark, a]))

      for (const dataRow of aoa.slice(DATA_START_ROW - 1)) {
        const mark = dataRow[MARK_COL_INDEX] as string | null
        if (!mark) continue // blank row
        const assembly = byMark.get(mark) ?? byMark.get(stripContractPrefix(mark))
        if (!assembly) {
          unmatchedMarks.push({ zone: zone.label, mark })
          continue
        }
        const qty = effectiveQty(assembly.qty)

        const current = await this.prisma.bom_assembly_progress.findUnique({ where: { assembly_id: assembly.id } })
        const fields: Partial<Record<AuditableField, unknown>> = {}
        PROGRESS_EXPORT_COLUMNS.forEach((col, i) => {
          if (!col.field || col.kind === 'readonly') return
          const raw = dataRow[i]
          if (raw === null || raw === undefined || raw === '') return // blank cell = no-op
          const parsed = this.parseCell(col.kind, raw, qty)
          if (parsed.error) {
            skippedCells.push({ zone: zone.label, mark, field: col.field as AuditableField, rawValue: raw, reason: parsed.error })
            return
          }
          fields[col.field as AuditableField] = parsed.value
        })

        const diff = this.changeLog.computeDiff(current, fields)
        rows.push({ assemblyId: assembly.id, zone: zone.label, mark, fields, diff })
      }
    }

    return { rows, unmatchedMarks, skippedCells }
  }

  private parseCell(kind: string, raw: unknown, qty: number): { value?: unknown; error?: string } {
    switch (kind) {
      case 'fab_stage': {
        const n = Number(raw)
        if (Number.isNaN(n)) return { error: 'not a number' }
        return { value: clampPct(n) }
      }
      case 'pcs': {
        const n = Number(raw)
        if (Number.isNaN(n)) return { error: 'not a number' }
        return { value: clampPcs(n, qty) }
      }
      case 'date': {
        const d = parseDateCell(raw)
        return d ? { value: d } : { error: 'not a valid date' }
      }
      case 'status': {
        const s = String(raw)
        if (!(PAYMENT_STATUSES as readonly string[]).includes(s)) {
          return { error: `must be one of: ${PAYMENT_STATUSES.join(', ')}` }
        }
        return { value: s }
      }
      default:
        return { error: 'unsupported column' }
    }
  }
}

// Department rule over every changed field in the file — same check as the
// other write paths (progress-department.ts). One denied field rejects the
// whole import.
function assertRowsAllowed(role: string | null, rows: ParsedRow[]): void {
  assertDepartmentCanEdit(role, [...new Set(rows.flatMap(r => r.diff.map(d => d.field)))])
}

// A date cell comes back in one of three shapes: the "YYYY-MM-DD" text the
// export writes, a JS Date (cellDates: true, when Excel turned a typed date
// into a real date cell), or a bare serial number. All map to UTC midnight
// of that calendar day, the same way the app stores a typed date.
function parseDateCell(raw: unknown): Date | null {
  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null
    // xlsx builds the Date from local-time parts — read them back the same way.
    return new Date(Date.UTC(raw.getFullYear(), raw.getMonth(), raw.getDate()))
  }
  if (typeof raw === 'number') {
    const p = XLSX.SSF.parse_date_code(raw)
    return p ? new Date(Date.UTC(p.y, p.m - 1, p.d)) : null
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw).trim())
  if (!m) return null
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return d.getUTCMonth() === +m[2] - 1 ? d : null
}
