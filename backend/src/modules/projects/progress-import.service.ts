import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common'
import * as XLSX from 'xlsx'
import { PrismaService } from '../../prisma/prisma.service'
import { stripContractPrefix } from '../bom-upload/xlsx-parser.service'
import {
  META_SHEET_NAME, EXCEL_FORMAT, EXCEL_OLD_FORMAT_MESSAGE, CONFIG_CHANGED_MESSAGE, sanitizeSheetNames, computeColumnGroups, HEADER_ROWS, DATA_START_ROW,
  computedValue, phaseFractionsOf, zoneTotalWeightKg, buildProgressColumns, configSignature, weightsSignature, type ProgressColumnSpec,
} from './progress-excel'
import { effectiveQty } from './progress-shared'
import { NO_STAGES_MESSAGE, activePhases, loadProjectConfig, readViews, stageTypesOf, writeView, clampKg, MAX_KG, KG_TOO_BIG_MESSAGE, type PhaseDef } from './progress-store'
import { ProgressChangeLogService, type AuditableField, type DiffEntry } from './progress-change-log.service'
import { assertCanEditFields } from './progress-department'

// Far above any real zone (hundreds of marks); guards memory on a crafted file.
const MAX_SHEET_ROWS = 20000
// Excel keeps formatted-but-empty cells in a sheet's range, so the range can be
// wider than the 35-column contract; this only caps a crafted/absurd range.
const MAX_SHEET_COLS = 200

// Excel can carry a float a hair off what was written (e.g. 12.299999).
const NUMBER_TOLERANCE = 0.01

// What a file must look like, for the columns it was made with (the
// project's own phases and stages). Structural header checks:
// rows 2 (group/standalone labels) and 4 (sub-headers) carry real contract
// text; rows 1 and 3 are decorative and deliberately not validated.
// `config`: a phase name or stage header — a mismatch there means the project's
// phases / stages were renamed since export, so the whole file is refused.
interface HeaderCheck { fileRow: number; col: number; expected: string; config?: boolean }
function buildContract(columns: ProgressColumnSpec[]) {
  const groups = computeColumnGroups(columns)
  const groupAtCol = new Map<number, (typeof groups)[number]>()
  groups.forEach(g => { for (let c = g.startCol; c <= g.endCol; c++) groupAtCol.set(c, g) })
  const headerChecks: HeaderCheck[] = []
  columns.forEach((col, i) => {
    const colNum = i + 1
    const group = groupAtCol.get(colNum)
    if (group) {
      if (colNum === group.startCol) headerChecks.push({ fileRow: 2, col: colNum, expected: group.label, config: true })
      headerChecks.push({ fileRow: 4, col: colNum, expected: col.header, config: true })
    } else {
      headerChecks.push({ fileRow: 2, col: colNum, expected: col.header })
    }
  })
  return {
    markCol: columns.findIndex(c => c.kind === 'mark'), // 0-indexed
    readonly: columns.flatMap((c, i) => (c.kind === 'readonly' && c.field ? [{ index: i, field: c.field, header: c.header }] : [])),
    // Per-row computed columns, and where the user should type instead. The two
    // zone-share columns have no editInstead and are left out: a BOM change in
    // the zone shifts every row's share, which would read as the user editing them all.
    computed: columns.flatMap((c, i) => (c.kind === 'computed' && c.editInstead ? [{ index: i, col: c, header: c.header, editInstead: c.editInstead }] : [])),
    headerChecks,
  }
}

export const STAGES_CHANGED_MESSAGE = CONFIG_CHANGED_MESSAGE

export interface ProgressImportChange { zone: string; mark: string; field: AuditableField; old: unknown; new: unknown }
export interface ProgressImportSkip { zone: string; mark: string; field: AuditableField; rawValue: unknown; reason: string }
export interface ProgressImportUnmatched { zone: string; mark: string }
export interface ProgressImportDuplicate { zone: string; mark: string; rows: number[] }
export interface ProgressImportMismatch { zone: string; mark: string; column: string; fileValue: unknown; systemValue: unknown }
export interface ProgressImportComputedEdit { zone: string; mark: string; column: string; fileValue: unknown; systemValue: number | null; editInstead: string }
export interface ProgressImportResult {
  changes: ProgressImportChange[]
  skippedCells: ProgressImportSkip[]
  // Blocking: preview shows them, confirm refuses while any exist (2026-12-04).
  // A mark with no ACTIVE assembly in that sheet's zone.
  unmatchedMarks: ProgressImportUnmatched[]
  // The same assembly on more than one row of a sheet (Excel row numbers).
  duplicateMarks: ProgressImportDuplicate[]
  // A read-only cell (name, qty, weight, area, L/W/H) that differs from the
  // system — the row was shifted, pasted from another row, or the BOM
  // changed after export.
  mismatchedCells: ProgressImportMismatch[]
  // A sheet whose name matches no active zone (renamed, or zone removed).
  unknownSheets: string[]
  // A % outside 0–100 or a pcs count outside 0–qty — never clamped silently.
  outOfRangeCells: ProgressImportSkip[]
  // Not blocking: a computed cell typed over (it is never imported) — the
  // user is told which column to edit instead.
  computedEdits: ProgressImportComputedEdit[]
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
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { rows, stageIds: _ids, config, ...issues } = await this.parseAndValidate(projectCode, buffer)
    assertRowsAllowed(role, rows, config)
    return {
      changes: rows.flatMap(r => r.diff.map(d => ({ zone: r.zone, mark: r.mark, field: d.field, old: d.old, new: d.new }))),
      ...issues,
    }
  }

  async confirmImport(projectCode: string, buffer: Buffer, fileName: string, userId: number, role: string | null): Promise<{ batchId: number | null; updated: number }> {
    // Re-parses the SAME uploaded file server-side rather than trusting a
    // client-held preview payload — cheap (small files), and the only way
    // to guarantee what gets written is exactly what was actually reviewed.
    const project = await this.findProjectOrThrow(projectCode)
    const { rows, stageIds, config: parsedConfig, ...issues } = await this.parseAndValidate(projectCode, buffer)
    const blocking = blockingIssueSummary(issues)
    if (blocking) throw new BadRequestException(`Cannot apply: ${blocking}. Fix the file and upload it again.`)
    const touched = rows.filter(r => r.diff.length > 0)
    if (!touched.length) return { batchId: null, updated: 0 }

    // The preview diff was computed outside this transaction. Re-read each
    // row here and decide again — department check and what to write both
    // use the row as it is now, and only fields whose value changes are
    // written (2026-12-03 security review).
    const result = await this.prisma.$transaction(async tx => {
      // Lock the project (preset apply/save takes the same lock), then check
      // the stages again: one saved since the parse would hide what we write.
      await tx.$queryRaw`SELECT id FROM project WHERE id = ${project.id} FOR UPDATE`
      const config = await loadProjectConfig(tx, project.id)
      if (configSignature(config) !== stageIds) throw new BadRequestException(CONFIG_CHANGED_MESSAGE)
      const types = stageTypesOf(config)
      const changed: ParsedRow[] = []
      for (const row of touched) {
        const current = (await readViews(tx, [row.assemblyId])).get(row.assemblyId) ?? null
        const diff = this.changeLog.computeDiff(current, row.fields, types)
        if (diff.length) changed.push({ ...row, diff })
      }
      assertRowsAllowed(role, changed, config)
      for (const row of changed) {
        // Every value already passed parseCell's per-kind validation.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const fields = Object.fromEntries(row.diff.map(d => [d.field, row.fields[d.field]])) as Record<string, any>
        await writeView(tx, row.assemblyId, fields, userId, types)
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
  ): Promise<Omit<ProgressImportResult, 'changes'> & { rows: ParsedRow[]; stageIds: string; config: PhaseDef[] }> {
    const project = await this.findProjectOrThrow(projectCode)
    const config = await loadProjectConfig(this.prisma, project.id)
    if (!activePhases(config).length) throw new BadRequestException(NO_STAGES_MESSAGE)
    const types = stageTypesOf(config)
    const zones = await this.prisma.project_zone.findMany({
      where: { project_id: project.id, active: true },
      // Same order as the export — sanitizeSheetNames' ~1 de-dupe suffix
      // depends on it, so a different order would map a sheet to the wrong zone.
      orderBy: [{ erection_sequence: 'asc' }, { id: 'asc' }],
      select: { id: true, label: true },
    })
    const sheetNames = sanitizeSheetNames(zones.map(z => z.label))
    const zoneBySheetName = new Map(zones.map((z, i) => [sheetNames[i], z]))

    // No cellDates: in Asia/Bangkok it turns 2026-12-15 into Dec 14 23:59:56.
    // Date cells stay serial numbers and parseDateCell decodes them exactly.
    // cellNF keeps each cell's number format (isPercentCell needs it).
    // sheetRows bounds the parse itself; the per-sheet size gate below reads
    // !fullref, so a taller sheet is still rejected.
    const workbook = XLSX.read(buffer, { type: 'buffer', sheetRows: MAX_SHEET_ROWS + 1, cellNF: true })

    const metaSheet = workbook.Sheets[META_SHEET_NAME]
    if (!metaSheet) throw new BadRequestException('This file has no _meta sheet — it was not exported from this system.')
    // Read only the first few cells — never decode the whole _meta sheet.
    let metaProjectCode: unknown
    for (let r = 0; r < 10 && metaProjectCode === undefined; r++) {
      if (metaSheet[XLSX.utils.encode_cell({ r, c: 0 })]?.v === 'project_code') {
        metaProjectCode = metaSheet[XLSX.utils.encode_cell({ r, c: 1 })]?.v
      }
    }
    if (metaProjectCode !== project.project_code) {
      throw new BadRequestException(`This file was exported from project "${metaProjectCode ?? '?'}", not "${project.project_code}".`)
    }
    const metaValue = (key: string): unknown => {
      for (let r = 0; r < 10; r++) {
        if (metaSheet[XLSX.utils.encode_cell({ r, c: 0 })]?.v === key) return metaSheet[XLSX.utils.encode_cell({ r, c: 1 })]?.v ?? ''
      }
      return undefined
    }
    // Files without the current layout version (older exports) are refused.
    if (metaValue('format') !== EXCEL_FORMAT) throw new BadRequestException(EXCEL_OLD_FORMAT_MESSAGE)
    // The file's phase blocks are the phases and stages it was exported with
    // (_meta progress_config). They must still be the project's, in order —
    // otherwise a column would land on the wrong stage.
    const activeSig = configSignature(config)
    if (String(metaValue('progress_config') ?? '') !== activeSig) throw new BadRequestException(CONFIG_CHANGED_MESSAGE)
    const columns = buildProgressColumns(config)
    const contract = buildContract(columns)
    // Weights changed since export (same stages): the file's % columns were right
    // for the old weights — not something the user typed over.
    const weightsChanged = String(metaValue('progress_weights') ?? '') !== weightsSignature(config)
    if (weightsChanged) contract.computed = []

    // Any other sheet means the user renamed a zone sheet (or the zone was
    // removed since export) — its rows would be dropped without a word.
    const unknownSheets = workbook.SheetNames.filter(n => n !== META_SHEET_NAME && !zoneBySheetName.has(n))

    // 1. Validate every matched sheet's header BEFORE parsing any data row
    // — a structural problem on the LAST sheet must still reject sheets
    // that looked fine, per the whole-file-reject rule.
    const totalCols = columns.length
    const sheetsToParse: { sheetName: string; zone: { id: number; label: string } }[] = []
    for (const [sheetName, zone] of zoneBySheetName) {
      const sheet = workbook.Sheets[sheetName]
      if (!sheet) continue // no sheet for this zone in the upload — not an error, just nothing to do
      // Size gate BEFORE decoding cells — a crafted !ref must not make
      // sheet_to_json allocate millions of rows/columns.
      // !fullref = the declared size before sheetRows truncated the parse.
      const range = XLSX.utils.decode_range(sheet['!fullref'] ?? sheet['!ref'] ?? 'A1')
      if (range.e.c + 1 > MAX_SHEET_COLS) {
        throw new BadRequestException(`Sheet '${sheetName}' has too many columns (max ${MAX_SHEET_COLS}). Export again and edit that copy.`)
      }
      if (range.e.r + 1 > MAX_SHEET_ROWS) {
        throw new BadRequestException(`Sheet '${sheetName}' has too many rows (max ${MAX_SHEET_ROWS}). Export again and edit that copy.`)
      }
      // Width = last header column that holds text. Blank formatted columns
      // past it are not part of the file's layout.
      let width = 0
      for (let r = 0; r < HEADER_ROWS; r++) {
        for (let c = range.e.c; c >= width; c--) {
          const v = sheet[XLSX.utils.encode_cell({ r, c })]?.v
          if (v != null && String(v).trim() !== '') { width = c + 1; break }
        }
      }
      if (width !== totalCols) {
        throw new BadRequestException(
          `Sheet '${sheetName}': expected ${totalCols} columns, found ${width}. This file may be from an older export — export again and edit that copy.`,
        )
      }
      const aoa = sheetRows(sheet, totalCols)
      for (const check of contract.headerChecks) {
        const rowArr = (aoa[check.fileRow - 1] ?? []) as unknown[]
        const found = rowArr[check.col - 1]
        if (found !== check.expected && check.config) throw new BadRequestException(CONFIG_CHANGED_MESSAGE)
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
    const outOfRangeCells: ProgressImportSkip[] = []
    const duplicateMarks: ProgressImportDuplicate[] = []
    const mismatchedCells: ProgressImportMismatch[] = []
    const computedEdits: ProgressImportComputedEdit[] = []

    for (const { sheetName, zone } of sheetsToParse) {
      const sheet = workbook.Sheets[sheetName]
      const aoa = sheetRows(sheet, totalCols)

      // Assemblies currently in this zone, keyed by mark — exact match
      // first, then stripContractPrefix fallback (same idiom already used
      // in project-progress.service.ts's getProjectPositions).
      const assemblies = await this.prisma.bom_assembly.findMany({
        where: { status: 'ACTIVE', dispatch: { project_id: project.id, zone_id: zone.id } },
        select: {
          id: true, assembly_mark: true, qty: true,
          name: true, weight_kg: true, surface_area_m2: true, length_mm: true, width_mm: true, height_mm: true,
        },
      })
      const totalWeightKg = zoneTotalWeightKg(assemblies)
      const byMark = new Map(assemblies.map(a => [a.assembly_mark, a]))
      const rowsByAssembly = new Map<number, { mark: string; rows: number[] }>()

      for (const [rowIdx, dataRow] of aoa.slice(DATA_START_ROW - 1).entries()) {
        const mark = dataRow[contract.markCol] as string | null
        if (!mark) continue // blank row
        const assembly = byMark.get(mark) ?? byMark.get(stripContractPrefix(mark))
        if (!assembly) {
          unmatchedMarks.push({ zone: zone.label, mark })
          continue
        }
        const seen = rowsByAssembly.get(assembly.id)
        if (seen) seen.rows.push(DATA_START_ROW + rowIdx)
        else rowsByAssembly.set(assembly.id, { mark, rows: [DATA_START_ROW + rowIdx] })

        for (const col of contract.readonly) {
          const fileValue = dataRow[col.index]
          const systemValue = (assembly as Record<string, unknown>)[col.field]
          if (!readonlyMatches(col.field, fileValue, systemValue)) {
            mismatchedCells.push({ zone: zone.label, mark, column: col.header, fileValue, systemValue: systemValue == null ? null : col.field === 'name' ? systemValue : Number(systemValue) })
          }
        }
                const qty = effectiveQty(assembly.qty)
        const view = (await readViews(this.prisma, [assembly.id])).get(assembly.id) ?? null
        const meta = { qty: assembly.qty, weightKg: assembly.weight_kg }
        // A computed cell that no longer matches the system's own formula was
        // typed over. Blank = no-op, like every other cell.
        const fractions = view ? phaseFractionsOf(config, view, meta) : null
        for (const col of contract.computed) {
          const raw = dataRow[col.index]
          if (raw == null || String(raw).trim() === '') continue
          const expected = computedValue(col.col, assembly, fractions, totalWeightKg)
          if (expected == null || !(Math.abs(Number(raw) - expected) <= NUMBER_TOLERANCE)) {
            computedEdits.push({ zone: zone.label, mark, column: col.header, fileValue: raw, systemValue: expected, editInstead: col.editInstead })
          }
        }
        const fields: Record<string, unknown> = {}
        columns.forEach((col, i) => {
          if (!col.field || col.kind === 'readonly') return
          let raw = dataRow[i]
          if (typeof raw === 'string') raw = raw.trim() // a stray space typed in Excel
          const numeric = col.kind === 'pct' || col.kind === 'pcs' || col.kind === 'kg'
          const stored = view?.[col.field as string]
          // Blank number cell = 0, blank status = its first value (2026-12-04); blank date = no-op.
          if (raw === null || raw === undefined || raw === '') {
            if (col.kind === 'date') return
            raw = col.kind === 'status' ? (col.statusValues?.[0] ?? '') : 0
          }
          // "50%" typed in Excel is stored as 0.5 with a % format — read it back as 50; typed as text "50%" it is 50 too.
          if (col.kind === 'pct') {
            if (typeof raw === 'string' && /^-?\d+(\.\d+)?\s*%$/.test(raw)) raw = Number(raw.replace('%', '').trim())
            else if (typeof raw === 'number' && isPercentCell(sheet, DATA_START_ROW - 1 + rowIdx, i)) raw = raw * 100
          }
          // The value the system already holds is never a change (even one stored beyond
          // today's qty / weight after a BOM change), so an untouched re-export stays at zero.
          if (numeric && typeof stored === 'number' && typeof raw !== 'boolean' && raw !== '' && Math.abs(Number(raw) - stored) < 1e-6) return
          const parsed = this.parseCell(col, raw, qty, assembly.weight_kg != null ? Number(assembly.weight_kg) : 0)
          if (parsed.error) {
            skippedCells.push({ zone: zone.label, mark, field: col.field as string, rawValue: raw, reason: parsed.error })
            return
          }
          if (parsed.outOfRange) {
            outOfRangeCells.push({ zone: zone.label, mark, field: col.field as string, rawValue: raw, reason: parsed.outOfRange })
            return
          }
          // The default (0 / first status value) over nothing stored yet is not a change, so an
          // untouched re-export of a mark with no progress stays at zero changes.
          if (stored == null && (parsed.value === 0 || (col.kind === 'status' && parsed.value === col.statusValues?.[0]))) return
          fields[col.field as string] = parsed.value
        })
        const diff = this.changeLog.computeDiff(view, fields, types)
        rows.push({ assemblyId: assembly.id, zone: zone.label, mark, fields, diff })
      }
      for (const { mark, rows: at } of rowsByAssembly.values()) {
        if (at.length > 1) duplicateMarks.push({ zone: zone.label, mark, rows: at })
      }
    }

    return { rows, unmatchedMarks, skippedCells, unknownSheets, outOfRangeCells, duplicateMarks, mismatchedCells, computedEdits, stageIds: activeSig, config }
  }

  // pct 0–100 (outside it is blocking, never clamped silently); pcs clamp to 0..qty; kg capped at the
  // mark's weight when it has one, stored raw (≥ 0) when it has none; status one of the stage's values
  // (trim, case-insensitive).
  private parseCell(col: ProgressColumnSpec, raw: unknown, qty: number, weightKg: number): { value?: unknown; error?: string; outOfRange?: string } {
    switch (col.kind) {
      case 'pct': {
        const n = Math.round(Number(raw))
        if (Number.isNaN(n)) return { error: 'not a number' }
        return n < 0 || n > 100 ? { outOfRange: 'must be 0–100' } : { value: n }
      }
      case 'pcs': {
        const n = Math.round(Number(raw))
        if (Number.isNaN(n)) return { error: 'not a number' }
        return { value: Math.min(qty, Math.max(0, n)) }
      }
      case 'date': {
        const d = parseDateCell(raw)
        return d ? { value: d } : { error: 'not a valid date' }
      }
      case 'kg': {
        const n = Number(raw)
        if (raw === '' || Number.isNaN(n)) return { error: 'not a number' }
        if (n > MAX_KG) return { error: KG_TOO_BIG_MESSAGE }
        return { value: weightKg > 0 ? clampKg(n, weightKg) : Math.round(Math.max(0, n) * 1000) / 1000 }
      }
      case 'status': {
        const hit = (col.statusValues ?? []).find(v => v.trim().toLowerCase() === String(raw).trim().toLowerCase())
        return hit != null ? { value: hit } : { outOfRange: `must be one of: ${(col.statusValues ?? []).join(', ')}` }
      }
      default:
        return { error: 'unsupported column' }
    }
  }
}

// Department rule over every changed field in the file — same check as the
// other write paths (progress-department.ts). One denied field rejects the
// whole import.
function assertRowsAllowed(role: string | null, rows: ParsedRow[], config: PhaseDef[]): void {
  assertCanEditFields(role, [...new Set(rows.flatMap(r => r.diff.map(d => d.field)))], config)
}

// One line naming every blocking issue in the file, or '' when there is none.
function blockingIssueSummary(r: Omit<ProgressImportResult, 'changes'>): string {
  return [
    [r.unknownSheets.length, 'sheet(s) match no zone'],
    [r.outOfRangeCells.length, 'value(s) out of range'],
    [r.unmatchedMarks.length, 'mark(s) not found'],
    [r.duplicateMarks.length, 'mark(s) on more than one row'],
    [r.mismatchedCells.length, 'read-only cell(s) differ from the system'],
  ].filter(([n]) => (n as number) > 0).map(([n, what]) => `${n} ${what}`).join(', ')
}

// The export writes name as text ('' when null) and the rest as plain
// numbers (blank when null) — compare against the same rendering.
function readonlyMatches(field: string, fileValue: unknown, systemValue: unknown): boolean {
  const fileBlank = fileValue === null || fileValue === undefined || fileValue === ''
  if (field === 'name') return String(fileBlank ? '' : fileValue).trim() === String(systemValue ?? '').trim()
  if (systemValue == null) return fileBlank
  if (fileBlank) return false
  const n = Number(fileValue)
  return !Number.isNaN(n) && Math.abs(n - Number(systemValue)) <= NUMBER_TOLERANCE
}

// A date cell comes back as the "YYYY-MM-DD" text the export writes, or as
// a serial number when Excel turned a typed date into a real date cell.
// Both map to UTC midnight of that calendar day, the same way the app
// stores a typed date.
function parseDateCell(raw: unknown): Date | null {
  if (typeof raw === 'number') {
    const p = XLSX.SSF.parse_date_code(raw)
    return p ? new Date(Date.UTC(p.y, p.m - 1, p.d)) : null
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw).trim())
  if (!m) return null
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))
  return d.getUTCMonth() === +m[2] - 1 ? d : null
}

// Rows as arrays, read only across the contract's columns — anything past
// them (blank formatted cells Excel kept) never reaches the parser.
function sheetRows(sheet: XLSX.WorkSheet, totalCols: number): unknown[][] {
  const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1')
  range.e.c = Math.min(range.e.c, range.s.c + totalCols - 1)
  return XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, range })
}

function isPercentCell(sheet: XLSX.WorkSheet, r: number, c: number): boolean {
  return String(sheet[XLSX.utils.encode_cell({ r, c })]?.z ?? '').includes('%')
}
