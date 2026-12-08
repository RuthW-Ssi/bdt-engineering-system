import * as XLSX from 'xlsx'
import { ForbiddenException } from '@nestjs/common'
import { ProgressImportService, STAGES_CHANGED_MESSAGE } from './progress-import.service'
import { ProgressChangeLogService } from './progress-change-log.service'
import { PROGRESS_EXPORT_COLUMNS, META_SHEET_NAME, computeColumnGroups, computeProgressMetrics, buildProgressColumns } from './progress-excel'

/* eslint-disable @typescript-eslint/no-explicit-any */

const TOTAL_COLS = PROGRESS_EXPORT_COLUMNS.length
const IDX_OF = (pred: (c: (typeof PROGRESS_EXPORT_COLUMNS)[number]) => boolean) => PROGRESS_EXPORT_COLUMNS.findIndex(pred)
const INDEX_IDX = IDX_OF(c => c.kind === 'index')
const ZONE_IDX = IDX_OF(c => c.kind === 'zone')
const MARK_IDX = IDX_OF(c => c.kind === 'mark')
const NAME_IDX = IDX_OF(c => c.field === 'name')
const QTY_IDX = IDX_OF(c => c.field === 'qty')
const WEIGHT_KG_IDX = IDX_OF(c => c.field === 'weight_kg')
const PAINT_AREA_IDX = IDX_OF(c => c.field === 'surface_area_m2')
const LENGTH_IDX = IDX_OF(c => c.field === 'length_mm')
const WIDTH_IDX = IDX_OF(c => c.field === 'width_mm')
const HEIGHT_IDX = IDX_OF(c => c.field === 'height_mm')
const CUT_IDX = IDX_OF(c => c.field === 'cut')
const PAYMENT_STATUS_IDX = IDX_OF(c => c.field === 'payment_status')

// Builds the same 4-row header block progress-export.service.ts writes
// (derived from the same PROGRESS_EXPORT_COLUMNS + computeColumnGroups()
// contract, not hand-copied) — row 1 title, row 2 group/standalone labels,
// row 3 "ผู้รับผิดชอบ" (blank), row 4 sub-headers.
function buildHeaderRows(): unknown[][] {
  const groups = computeColumnGroups()
  const groupAtCol = new Map<number, (typeof groups)[number]>()
  groups.forEach(g => { for (let c = g.startCol; c <= g.endCol; c++) groupAtCol.set(c, g) })

  const row1 = new Array(TOTAL_COLS).fill(null)
  const row2 = new Array(TOTAL_COLS).fill(null)
  const row3 = new Array(TOTAL_COLS).fill(null)
  const row4 = new Array(TOTAL_COLS).fill(null)
  row1[0] = 'แผนงานผลิตและส่งของโครงการ Test Project Zone-A'

  PROGRESS_EXPORT_COLUMNS.forEach((col, i) => {
    const colNum = i + 1
    const group = groupAtCol.get(colNum)
    if (group) {
      if (colNum === group.startCol) row2[i] = group.label
      row4[i] = col.header
    } else {
      row2[i] = col.header
    }
  })

  return [row1, row2, row3, row4]
}

// Builds a real .xlsx buffer matching the export contract — same tool
// (xlsx) the import service reads with, so these tests exercise the actual
// parsing path, not a mocked stand-in for it.
function buildWorkbookBuffer(projectCode: string, zoneSheets: { name: string; rows: unknown[][] }[]): Buffer {
  const wb = XLSX.utils.book_new()
  const meta = XLSX.utils.aoa_to_sheet([['project_code', projectCode], ['exported_at', '2026-08-17']])
  XLSX.utils.book_append_sheet(wb, meta, META_SHEET_NAME)
  for (const { name, rows } of zoneSheets) {
    const sheet = XLSX.utils.aoa_to_sheet([...buildHeaderRows(), ...rows])
    XLSX.utils.book_append_sheet(wb, sheet, name)
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}

// A full data row matching TC-CO1 at 3% cut, everything else blank
// (including every computed column — import never reads those) — index,
// zone, name, mark are the only other non-null cells besides `cut`. Every
// field is placed via its column's real position (found dynamically),
// never a hardcoded literal index — a prior column-order change silently
// broke a hardcoded-index version of this helper.
function baseRow(mark: string, overrides: Record<number, unknown> = {}): unknown[] {
  const row: unknown[] = new Array(TOTAL_COLS).fill(null)
  row[INDEX_IDX] = 1
  row[ZONE_IDX] = 'Zone-A'
  row[NAME_IDX] = 'COLUMN'
  row[MARK_IDX] = mark
  row[QTY_IDX] = 4
  row[WEIGHT_KG_IDX] = 100
  row[PAINT_AREA_IDX] = 10
  row[LENGTH_IDX] = 1000
  row[WIDTH_IDX] = 300
  row[HEIGHT_IDX] = 8000
  row[CUT_IDX] = 3
  row[PAYMENT_STATUS_IDX] = 'Not Disbursed'
  for (const [i, v] of Object.entries(overrides)) row[Number(i)] = v
  return row
}

const LEGACY_KEYS = ['cut', 'buildup', 'weld1', 'fitup_drill', 'weld2', 'qc_inspection', 'primer', 'fireproof', 'top_coat', 'qc_final']
const LEGACY_STAGES = LEGACY_KEYS.map((k, i) => ({ id: i + 1, name: k, weight: [10, 10, 15, 10, 15, 10, 10, 5, 10, 5][i], seq: i + 1, active: true, legacy_key: k }))

function makePrisma(overrides: Record<string, unknown> = {}) {
  const base = {
    project: { findUnique: jest.fn().mockResolvedValue({ id: 1, project_code: '0X220' }) },
    project_zone: { findMany: jest.fn().mockResolvedValue([{ id: 10, label: 'Zone-A' }]) },
    bom_assembly: {
      // Read-only fields match baseRow's — a real export of this row.
      findMany: jest.fn().mockResolvedValue([{
        id: 80, assembly_mark: 'TC-CO1', qty: 4, name: 'COLUMN', weight_kg: 100,
        surface_area_m2: 10, length_mm: 1000, width_mm: 300, height_mm: 8000,
      }]),
    },
    // Matches baseRow's baked-in "current" values (cut: 3, payment_status:
    // 'Not Disbursed') — this is the DB state a real export of that exact
    // row would have been generated from, so importing baseRow() unchanged
    // diffs to nothing by default. Tests needing a different starting
    // state override this key explicitly.
    bom_assembly_progress: {
      findUnique: jest.fn().mockResolvedValue({ cut: 3, payment_status: 'Not Disbursed' }),
      upsert: jest.fn().mockResolvedValue({}),
    },
    progress_change_batch: { create: jest.fn().mockResolvedValue({ id: 1 }) },
    progress_change_entry: { createMany: jest.fn() },
  }
  const merged: Record<string, unknown> = { ...base, ...overrides }
  const prisma = merged as unknown as any
  // The project is on the 10 migrated stages (id 1 = cut … 10 = qc_final).
  // Fixtures still describe the current row with old column names; derive
  // the view tables from findUnique (test-only adapter).
  prisma.project_fab_stage ??= { findMany: jest.fn().mockResolvedValue(LEGACY_STAGES) }
  const progressTable = prisma.bom_assembly_progress
  // One findUnique per read: the stage rows reuse the fixed-row read that
  // readViews issues alongside them (keeps mockResolvedValueOnce sequences intact).
  let lastRead: Promise<any[]> = Promise.resolve([])
  progressTable.findMany ??= jest.fn(({ where }: any) => {
    lastRead = (async () => {
      const out: any[] = []
      for (const id of where.assembly_id.in) { const r = await progressTable.findUnique({ where: { assembly_id: id } }); if (r) out.push({ assembly_id: id, ...r }) }
      return out
    })()
    return lastRead
  })
  prisma.bom_assembly_stage_progress ??= {
    findMany: jest.fn(async () => (await lastRead).flatMap((r: any) =>
      LEGACY_STAGES.filter(st => Number(r[st.legacy_key as string] ?? 0) > 0).map(st => ({ assembly_id: r.assembly_id, stage_id: st.id, pct: Number(r[st.legacy_key as string]) })))),
    upsert: jest.fn().mockResolvedValue({}),
  }
  prisma.$transaction = jest.fn((fn: unknown) => (typeof fn === 'function' ? (fn as any)(prisma) : Promise.all(fn as any)))
  prisma.$queryRaw ??= jest.fn().mockResolvedValue([])
  return prisma
}

function makeService(prisma: any) {
  const changeLog = new ProgressChangeLogService(prisma)
  return new ProgressImportService(prisma, changeLog)
}

describe('ProgressImportService.previewImport', () => {
  it('round-trips its own export unchanged → zero changes, zero unmatched, zero skipped', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1')] }])

    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result).toEqual({ changes: [], unmatchedMarks: [], skippedCells: [], unknownSheets: [], outOfRangeCells: [], duplicateMarks: [], mismatchedCells: [], computedEdits: [] })
  })

  it('reports a diff only for the cell that actually changed', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 80 })] }]) // cut 3 -> 80

    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.changes).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', field: 'stage:1', old: 3, new: 80 }])
  })

  it('rejects the whole file when project_code in _meta does not match the URL project', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X999', [{ name: 'Zone-A', rows: [baseRow('TC-CO1')] }])

    await expect(svc.previewImport('0X220', buffer, 'admin')).rejects.toThrow(/exported from project "0X999"/)
  })

  it('rejects the whole file on a renamed sub-header column, naming the sheet + row + column + expected/found text', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const headerRows = buildHeaderRows()
    headerRows[3][CUT_IDX] = 'CUT ' // row 4 (sub-headers) — was 'Cut'
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['project_code', '0X220']]), META_SHEET_NAME)
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...headerRows, baseRow('TC-CO1')]), 'Zone-A')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer

    await expect(svc.previewImport('0X220', buffer, 'admin')).rejects.toThrow(
      new RegExp(`row 4 column ${CUT_IDX + 1}: expected 'Cut', found 'CUT '`),
    )
  })

  it('rejects the whole file on a renamed group header, naming the row + column + expected/found text', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const headerRows = buildHeaderRows()
    const fabStartCol = computeColumnGroups().find(g => g.group === 'fabrication')!.startCol
    headerRows[1][fabStartCol - 1] = 'Fab' // row 2 — was 'Fabrication'
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['project_code', '0X220']]), META_SHEET_NAME)
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...headerRows, baseRow('TC-CO1')]), 'Zone-A')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer

    await expect(svc.previewImport('0X220', buffer, 'admin')).rejects.toThrow(
      new RegExp(`row 2 column ${fabStartCol}: expected 'Fabrication', found 'Fab'`),
    )
  })

  it('rejects the whole file when a sheet has the wrong column count', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const headerRows = buildHeaderRows().map(r => [...r, null])
    headerRows[3][TOTAL_COLS] = 'Extra Column'
    const dataRow = [...baseRow('TC-CO1'), 'junk']
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['project_code', '0X220']]), META_SHEET_NAME)
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...headerRows, dataRow]), 'Zone-A')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer

    await expect(svc.previewImport('0X220', buffer, 'admin')).rejects.toThrow(
      new RegExp(`expected ${TOTAL_COLS} columns, found ${TOTAL_COLS + 1}`),
    )
  })

  it('rejects when there is no _meta sheet at all', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...buildHeaderRows(), baseRow('TC-CO1')]), 'Zone-A')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer

    await expect(svc.previewImport('0X220', buffer, 'admin')).rejects.toThrow(/no _meta sheet/)
  })

  it('an unmatched mark is reported, not an error — sheet still processes the rest', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-GHOST')] }])

    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.unmatchedMarks).toEqual([{ zone: 'Zone-A', mark: 'TC-GHOST' }])
    expect(result.changes).toEqual([])
  })

  it('an invalid payment_status value is a skipped cell, not a whole-file reject', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [PAYMENT_STATUS_IDX]: 'Kinda Paid' })] }])

    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.skippedCells).toEqual([
      { zone: 'Zone-A', mark: 'TC-CO1', field: 'payment_status', rawValue: 'Kinda Paid', reason: expect.stringContaining('must be one of') },
    ])
    expect(result.changes).toEqual([]) // the invalid cell itself never became a change
  })

  // Blank number cell = 0 (2026-12-04): empty, '' and spaces alike; dates and
  // status stay a no-op when blank.
  it.each([['empty', null], ['empty string', ''], ['spaces', '   ']])('a blank (%s) number cell is 0 — it overwrites a stored value', async (_label, blank) => {
    const prisma = makePrisma({
      bom_assembly_progress: { findUnique: jest.fn().mockResolvedValue({ cut: 50, erected_pcs: 2, payment_status: 'Paid', fab_plan_finish_date: new Date('2026-12-10T00:00:00Z') }), upsert: jest.fn() },
    })
    const svc = makeService(prisma)
    const ERECTED = PROGRESS_EXPORT_COLUMNS.findIndex(c => c.field === 'erected_pcs')
    const PLAN = PROGRESS_EXPORT_COLUMNS.findIndex(c => c.field === 'fab_plan_finish_date')
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: blank, [ERECTED]: blank, [PAYMENT_STATUS_IDX]: blank, [PLAN]: blank })] }])
    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.changes).toEqual([
      { zone: 'Zone-A', mark: 'TC-CO1', field: 'stage:1', old: 50, new: 0 },
      { zone: 'Zone-A', mark: 'TC-CO1', field: 'erected_pcs', old: 2, new: 0 },
    ])
    expect(result.skippedCells).toEqual([])
  })

  it.each([['empty', null], ['number 0', 0], ['text "0"', '0'], ['empty string', ''], ['spaces', ' ']])('%s over nothing stored yet is not a change', async (_label, cell) => {
    const prisma = makePrisma({ bom_assembly_progress: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() } })
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: cell, [PAYMENT_STATUS_IDX]: null })] }])
    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.changes).toEqual([])
  })

  it('a typed number still writes over nothing stored, as text or number', async () => {
    const prisma = makePrisma({ bom_assembly_progress: { findUnique: jest.fn().mockResolvedValue(null), upsert: jest.fn() } })
    const svc = makeService(prisma)
    const BUILDUP = PROGRESS_EXPORT_COLUMNS.findIndex(c => c.field === 'buildup')
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: '40', [BUILDUP]: 20, [PAYMENT_STATUS_IDX]: null })] }])
    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.changes).toEqual([
      { zone: 'Zone-A', mark: 'TC-CO1', field: 'stage:1', old: 0, new: 40 },
      { zone: 'Zone-A', mark: 'TC-CO1', field: 'stage:2', old: 0, new: 20 },
    ])
  })

  it('matches a mark via stripContractPrefix fallback when the exact mark is not found', async () => {
    // 0X220-2TC-CO1 is a raw Tekla-style mark with the contract prefix
    // still attached — our clean assembly_mark is 'TC-CO1'.
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('0X220-2TC-CO1', { [CUT_IDX]: 90 })] }])

    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.unmatchedMarks).toEqual([])
    expect(result.changes).toEqual([{ zone: 'Zone-A', mark: '0X220-2TC-CO1', field: 'stage:1', old: 3, new: 90 }])
  })

  it('a computed display-only column\'s value is never read, even if a formula/text sits there', async () => {
    const sumProgressIdx = PROGRESS_EXPORT_COLUMNS.findIndex(c => c.computed === 'fab_overall_pct')
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [sumProgressIdx]: '999%' })] }])

    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.changes).toEqual([])
    expect(result.skippedCells).toEqual([])
    // ...but the user is told it was typed over, and where to edit instead.
    expect(result.computedEdits).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', column: 'SUM Progress By PCS.', fileValue: '999%', systemValue: expect.any(Number), editInstead: 'Cut … QC Final Inspection' }])
  })

  // The system's own values (what export wrote) are not edits, even when the
  // user changed the source column next to them — Excel keeps no formulas.
  it('computed cells matching the system formula raise no notice; a typed-over one does, without blocking', async () => {
    const metrics = computeProgressMetrics({ weight_kg: 100, qty: 4 }, { cut: 3, payment_status: 'Not Disbursed' }, 400)
    const at = (k: string) => PROGRESS_EXPORT_COLUMNS.findIndex(c => c.computed === k)
    const asExported = Object.fromEntries(PROGRESS_EXPORT_COLUMNS.flatMap((c, i) => (c.computed ? [[i, metrics[c.computed]]] : [])))
    const ERECTED = PROGRESS_EXPORT_COLUMNS.findIndex(c => c.field === 'erected_pcs')
    const prisma = makePrisma()
    const svc = makeService(prisma)

    const clean = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { ...asExported, [ERECTED]: 2 })] }])
    const ok = await svc.previewImport('0X220', clean, 'admin')
    expect(ok.computedEdits).toEqual([])
    expect(ok.changes).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', field: 'erected_pcs', old: 0, new: 2 }])

    const typed = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { ...asExported, [at('erection_pcs_pct')]: 100 })] }])
    const r = await svc.previewImport('0X220', typed, 'admin')
    expect(r.computedEdits).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', column: 'Progress % by Pcs', fileValue: 100, systemValue: 0, editInstead: 'Erection by Pcs.' }])
    expect(r.changes).toEqual([])
    await expect(svc.confirmImport('0X220', typed, 'f.xlsx', 1, 'admin')).resolves.toEqual({ batchId: null, updated: 0 })

    // Zone-share columns are not checked — a BOM change shifts them all.
    const shares = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { ...asExported, [at('zone_fab_contribution_pct')]: 42, [at('zone_erection_contribution_pct')]: 42 })] }])
    expect((await svc.previewImport('0X220', shares, 'admin')).computedEdits).toEqual([])
  })
})

describe('ProgressImportService.confirmImport', () => {
  it('applies only rows with a non-empty diff, in one transaction, and logs an import batch', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 80 })] }])

    const result = await svc.confirmImport('0X220', buffer, 'test.xlsx', 1, 'admin')
    expect(result.updated).toBe(1)
    expect(prisma.bom_assembly_stage_progress.upsert).toHaveBeenCalledTimes(1)
    expect(prisma.progress_change_batch.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ source: 'import', file_name: 'test.xlsx' }) }),
    )
  })

  it('an unchanged round-trip writes nothing and logs no batch', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1')] }])

    const result = await svc.confirmImport('0X220', buffer, 'test.xlsx', 1, 'admin')
    expect(result).toEqual({ batchId: null, updated: 0 })
    expect(prisma.bom_assembly_progress.upsert).not.toHaveBeenCalled()
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
    expect(prisma.progress_change_batch.create).not.toHaveBeenCalled()
  })
})

// 2026-12-03 — import is back (Project Control round-trips the export).
describe('ProgressImportService — 2026-12-03 restore', () => {
  const FAB_PLAN_IDX = IDX_OF(c => c.field === 'fab_plan_finish_date')
  const ERECTED_IDX = IDX_OF(c => c.field === 'erected_pcs')
  const LOADED_IDX = IDX_OF(c => c.field === 'loaded_pcs')

  it('rejects a file from the older 32-column export, with a re-export hint', async () => {
    const svc = makeService(makePrisma())
    const old = (r: unknown[]) => r.slice(0, TOTAL_COLS - 3)
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['project_code', '0X220']]), META_SHEET_NAME)
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...buildHeaderRows().map(old), old(baseRow('TC-CO1'))]), 'Zone-A')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    await expect(svc.previewImport('0X220', buffer, 'BCD')).rejects.toThrow(
      new RegExp(`expected ${TOTAL_COLS} columns, found ${TOTAL_COLS - 3}.*export again`),
    )
  })

  // A date cell Excel saved (numeric serial + date format) — with cellDates
  // xlsx turned 2026-12-15 into "Dec 14 23:59:56" in Asia/Bangkok (live bug).
  it('imports a date-formatted Excel cell as its own calendar day', async () => {
    const svc = makeService(makePrisma())
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1')] }])
    const wb = XLSX.read(buffer, { type: 'buffer' })
    wb.Sheets['Zone-A'][XLSX.utils.encode_cell({ r: 4, c: FAB_PLAN_IDX })] = { t: 'n', v: 46371, z: 'yyyy-mm-dd' }
    const edited = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    const result = await svc.previewImport('0X220', edited, 'BCD')
    expect(result.changes).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', field: 'fab_plan_finish_date', old: null, new: '2026-12-15' }])
  })

  it.each([
    ['an Excel serial number', 46366],
    ['a YYYY-MM-DD string', '2026-12-10'],
  ])('imports %s as the same calendar day', async (_label, cell) => {
    const svc = makeService(makePrisma())
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [FAB_PLAN_IDX]: cell })] }])
    const result = await svc.previewImport('0X220', buffer, 'BCD')
    expect(result.changes).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', field: 'fab_plan_finish_date', old: null, new: '2026-12-10' }])
  })

  it('BDP changing erected_pcs is rejected at preview and at confirm, nothing written', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [ERECTED_IDX]: 2 })] }])
    await expect(svc.previewImport('0X220', buffer, 'BDP')).rejects.toThrow(ForbiddenException)
    await expect(svc.confirmImport('0X220', buffer, 'f.xlsx', 1, 'BDP')).rejects.toThrow(/Erection/)
    expect(prisma.bom_assembly_progress.upsert).not.toHaveBeenCalled()
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  it('BDP changing only cut is accepted; BCD changing cut, loaded, erected and a date is accepted', async () => {
    const svc = makeService(makePrisma())
    const own = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 50 })] }])
    expect((await svc.previewImport('0X220', own, 'BDP')).changes).toHaveLength(1)
    const all = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 50, [LOADED_IDX]: 1, [ERECTED_IDX]: 1, [FAB_PLAN_IDX]: '2026-12-10' })] }])
    expect((await svc.previewImport('0X220', all, 'BCD')).changes).toHaveLength(4)
  })

  it('matches marks on the Pending BOM sheet', async () => {
    const prisma = makePrisma({ project_zone: { findMany: jest.fn().mockResolvedValue([{ id: 99, label: 'Pending BOM' }]) } })
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Pending BOM', rows: [baseRow('TC-CO1', { [CUT_IDX]: 40 })] }])
    const result = await svc.previewImport('0X220', buffer, 'BCD')
    expect(result.unmatchedMarks).toEqual([])
    expect(result.changes).toEqual([{ zone: 'Pending BOM', mark: 'TC-CO1', field: 'stage:1', old: 3, new: 40 }])
  })

  it('re-uploading values equal to the current ones: 0 changes, confirm writes no batch', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1')] }])
    expect((await svc.previewImport('0X220', buffer, 'BDP')).changes).toEqual([])
    expect(await svc.confirmImport('0X220', buffer, 'f.xlsx', 1, 'BDP')).toEqual({ batchId: null, updated: 0 })
    expect(prisma.progress_change_batch.create).not.toHaveBeenCalled()
  })
})

// 2026-12-03 security review — confirm must decide on the row as it is at
// write time, write only changed fields, and refuse oversized sheets.
describe('ProgressImportService — confirm safety', () => {
  const ERECTED_IDX = IDX_OF(c => c.field === 'erected_pcs')

  it('re-checks inside the transaction: a field someone else changed after preview is a new change, department-checked', async () => {
    const findUnique = jest.fn()
      .mockResolvedValueOnce({ cut: 3, erected_pcs: 0, payment_status: 'Not Disbursed' }) // parse
      .mockResolvedValueOnce({ cut: 3, erected_pcs: 2, payment_status: 'Not Disbursed' }) // in transaction
    const prisma = makePrisma({ bom_assembly_progress: { findUnique, upsert: jest.fn() } })
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 80, [ERECTED_IDX]: 0 })] }])
    await expect(svc.confirmImport('0X220', buffer, 'f.xlsx', 1, 'BDP')).rejects.toThrow(/Erection/)
    expect(prisma.bom_assembly_progress.upsert).not.toHaveBeenCalled()
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  it('writes only the fields whose value changes', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 80 })] }])
    await svc.confirmImport('0X220', buffer, 'f.xlsx', 1, 'admin')
    // only cut changed → one stage row, no fixed row (payment_status unchanged)
    expect(prisma.bom_assembly_stage_progress.upsert.mock.calls.map((c: any[]) => [c[0].create.stage_id, c[0].update.pct])).toEqual([[1, 80]])
    expect(prisma.bom_assembly_progress.upsert).not.toHaveBeenCalled()
  })

  it('rejects a sheet whose range is far taller than any export', async () => {
    const svc = makeService(makePrisma())
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['project_code', '0X220']]), META_SHEET_NAME)
    const sheet = XLSX.utils.aoa_to_sheet([...buildHeaderRows(), baseRow('TC-CO1')])
    sheet['!ref'] = `A1:${XLSX.utils.encode_col(TOTAL_COLS - 1)}50000`
    XLSX.utils.book_append_sheet(wb, sheet, 'Zone-A')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    await expect(svc.previewImport('0X220', buffer, 'admin')).rejects.toThrow(/too many rows/)
  })

  // Excel keeps formatted-but-empty cells in the sheet range (here out to AX,
  // as in a real 0X222 file) — blank columns past the contract are not "extra".
  it('accepts a sheet whose range has blank formatted columns past the last header', async () => {
    const svc = makeService(makePrisma())
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['project_code', '0X220']]), META_SHEET_NAME)
    const sheet = XLSX.utils.aoa_to_sheet([...buildHeaderRows(), baseRow('TC-CO1', { [CUT_IDX]: 80 })])
    sheet['!ref'] = 'A1:AX50'
    XLSX.utils.book_append_sheet(wb, sheet, 'Zone-A')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.changes).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', field: 'stage:1', old: 3, new: 80 }])
  })

  // Excel stores a typed "50%" as 0.5 with a % number format.
  it('reads a %-formatted fab cell as the percent the user typed', async () => {
    const svc = makeService(makePrisma())
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['project_code', '0X220']]), META_SHEET_NAME)
    const sheet = XLSX.utils.aoa_to_sheet([...buildHeaderRows(), baseRow('TC-CO1')])
    sheet[XLSX.utils.encode_cell({ r: 4, c: CUT_IDX })] = { t: 'n', v: 0.5, z: '0%' }
    XLSX.utils.book_append_sheet(wb, sheet, 'Zone-A')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.changes).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', field: 'stage:1', old: 3, new: 50 }])
  })

  it('treats a cell holding only spaces as blank and trims typed text', async () => {
    const svc = makeService(makePrisma())
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: ' ', [PAYMENT_STATUS_IDX]: 'Paid ' })] }])
    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.changes).toEqual([
      { zone: 'Zone-A', mark: 'TC-CO1', field: 'stage:1', old: 3, new: 0 }, // blank number cell = 0
      { zone: 'Zone-A', mark: 'TC-CO1', field: 'payment_status', old: 'Not Disbursed', new: 'Paid' },
    ])
    expect(result.skippedCells).toEqual([])
  })

  it('still rejects a sheet range absurdly wider than any export', async () => {
    const svc = makeService(makePrisma())
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['project_code', '0X220']]), META_SHEET_NAME)
    const sheet = XLSX.utils.aoa_to_sheet([...buildHeaderRows(), baseRow('TC-CO1')])
    sheet['!ref'] = 'A1:XFD50'
    XLSX.utils.book_append_sheet(wb, sheet, 'Zone-A')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    await expect(svc.previewImport('0X220', buffer, 'admin')).rejects.toThrow(/too many columns/)
  })
})

// 2026-12-04 — a renamed sheet and an out-of-range value are shown at
// preview and block confirm (no silent drop, no silent clamp).
describe('ProgressImportService — blocking warnings', () => {
  const LOADED_IDX = IDX_OF(c => c.field === 'loaded_pcs')

  it('a sheet whose name matches no zone is listed in unknownSheets', async () => {
    const svc = makeService(makePrisma())
    const buffer = buildWorkbookBuffer('0X220', [
      { name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 50 })] },
      { name: 'Zone-A (edited)', rows: [baseRow('TC-CO1')] },
    ])
    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.unknownSheets).toEqual(['Zone-A (edited)'])
    expect(result.changes).toHaveLength(1) // the matched sheet still previews
  })

  it('confirm refuses a file with an unknown sheet and writes nothing', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone A renamed', rows: [baseRow('TC-CO1', { [CUT_IDX]: 50 })] }])
    await expect(svc.confirmImport('0X220', buffer, 'f.xlsx', 1, 'admin')).rejects.toThrow(/match no zone/)
    expect(prisma.bom_assembly_progress.upsert).not.toHaveBeenCalled()
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
    expect(prisma.progress_change_batch.create).not.toHaveBeenCalled()
  })

  it('a % above 100 or below 0 is out of range, not clamped', async () => {
    const svc = makeService(makePrisma())
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 150 })] }])
    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.outOfRangeCells).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', field: 'stage:1', rawValue: 150, reason: 'must be 0–100' }])
    expect(result.changes).toEqual([])
    const neg = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: -5 })] }])
    expect((await svc.previewImport('0X220', neg, 'admin')).outOfRangeCells).toHaveLength(1)
  })

  it('a pcs count above qty is out of range; exactly qty and 100% are accepted', async () => {
    const svc = makeService(makePrisma()) // TC-CO1 qty 4
    const over = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [LOADED_IDX]: 5 })] }])
    expect((await svc.previewImport('0X220', over, 'admin')).outOfRangeCells).toEqual([
      { zone: 'Zone-A', mark: 'TC-CO1', field: 'loaded_pcs', rawValue: 5, reason: 'must be 0–4' },
    ])
    const edge = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [LOADED_IDX]: 4, [CUT_IDX]: 100 })] }])
    const result = await svc.previewImport('0X220', edge, 'admin')
    expect(result.outOfRangeCells).toEqual([])
    expect(result.changes).toHaveLength(2)
  })

  it('confirm refuses a file with an out-of-range value and writes nothing — even the valid cells', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 150, [LOADED_IDX]: 2 })] }])
    await expect(svc.confirmImport('0X220', buffer, 'f.xlsx', 1, 'admin')).rejects.toThrow(/out of range/)
    expect(prisma.bom_assembly_progress.upsert).not.toHaveBeenCalled()
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })
})

// 2026-12-04 — unknown marks, a mark on two rows, and read-only cells that
// differ from the system all block confirm (row shift / bad paste guard).
describe('ProgressImportService — mark and read-only checks', () => {
  it('confirm refuses a file with a mark not found, even when other rows are fine', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 50 }), baseRow('TC-GHOST')] }])
    expect((await svc.previewImport('0X220', buffer, 'admin')).unmatchedMarks).toEqual([{ zone: 'Zone-A', mark: 'TC-GHOST' }])
    await expect(svc.confirmImport('0X220', buffer, 'f.xlsx', 1, 'admin')).rejects.toThrow(/1 mark\(s\) not found/)
    expect(prisma.bom_assembly_progress.upsert).not.toHaveBeenCalled()
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  it('a mark on two rows is reported with both Excel row numbers and blocks confirm', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 50 }), baseRow('TC-CO1', { [CUT_IDX]: 60 })] }])
    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.duplicateMarks).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', rows: [5, 6] }])
    await expect(svc.confirmImport('0X220', buffer, 'f.xlsx', 1, 'admin')).rejects.toThrow(/more than one row/)
    expect(prisma.bom_assembly_progress.upsert).not.toHaveBeenCalled()
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  it('a prefixed and a bare copy of the same mark count as a duplicate', async () => {
    const svc = makeService(makePrisma())
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1'), baseRow('0X220-TC-CO1')] }])
    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.unmatchedMarks).toEqual([])
    expect(result.duplicateMarks).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', rows: [5, 6] }])
  })

  it('a shifted row (size and weight from another piece) is reported per cell and blocks confirm', async () => {
    const prisma = makePrisma()
    const svc = makeService(prisma)
    const buffer = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 50, [LENGTH_IDX]: 1200, [WEIGHT_KG_IDX]: 85.5 })] }])
    const result = await svc.previewImport('0X220', buffer, 'admin')
    expect(result.mismatchedCells).toEqual([
      { zone: 'Zone-A', mark: 'TC-CO1', column: 'Weight (Kg.)', fileValue: 85.5, systemValue: 100 },
      { zone: 'Zone-A', mark: 'TC-CO1', column: 'LENGTH (mm)', fileValue: 1200, systemValue: 1000 },
    ])
    await expect(svc.confirmImport('0X220', buffer, 'f.xlsx', 1, 'admin')).rejects.toThrow(/read-only cell/)
    expect(prisma.bom_assembly_progress.upsert).not.toHaveBeenCalled()
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  it('name, qty and a cleared cell count as mismatches; float noise and blank-vs-null do not', async () => {
    const prisma = makePrisma({
      bom_assembly: { findMany: jest.fn().mockResolvedValue([{
        id: 80, assembly_mark: 'TC-CO1', qty: 4, name: 'COLUMN', weight_kg: 100.004,
        surface_area_m2: null, length_mm: 1000, width_mm: 300, height_mm: 8000,
      }]) },
    })
    const svc = makeService(prisma)
    const ok = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [PAINT_AREA_IDX]: null })] }])
    expect((await svc.previewImport('0X220', ok, 'admin')).mismatchedCells).toEqual([])

    const bad = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [PAINT_AREA_IDX]: null, [NAME_IDX]: 'BEAM', [QTY_IDX]: 2, [WIDTH_IDX]: null })] }])
    const cols = (await svc.previewImport('0X220', bad, 'admin')).mismatchedCells.map(c => c.column)
    expect(cols).toEqual(['ประเภทชิ้นงาน', 'จำนวน (Pcs.)', 'WIDTH (mm)'])
  })
})

// 2026-12-04 review — an untouched re-export must not be blocked.
describe('ProgressImportService — untouched re-export', () => {
  const ERECTED_IDX = IDX_OF(c => c.field === 'erected_pcs')

  it('a stored pcs value above the current qty (BOM qty cut) does not block when unchanged', async () => {
    const prisma = makePrisma({
      bom_assembly_progress: {
        findUnique: jest.fn().mockResolvedValue({ cut: 3, payment_status: 'Not Disbursed', erected_pcs: 5 }),
        upsert: jest.fn(),
      },
    })
    const svc = makeService(prisma) // qty 4, stored erected_pcs 5
    const same = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [ERECTED_IDX]: 5 })] }])
    const r = await svc.previewImport('0X220', same, 'admin')
    expect(r.outOfRangeCells).toEqual([])
    expect(r.changes).toEqual([])
    const typed = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [ERECTED_IDX]: 6 })] }])
    expect((await svc.previewImport('0X220', typed, 'admin')).outOfRangeCells).toHaveLength(1)
  })

  it('reads zones in the export order', async () => {
    const prisma = makePrisma()
    await makeService(prisma).previewImport('0X220', buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1')] }]), 'admin')
    expect(prisma.project_zone.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ erection_sequence: 'asc' }, { id: 'asc' }] }))
  })
})

describe('ProgressImportService — parse bounds', () => {
  it('a huge _meta range does not get decoded; project_code is still read from the first rows', async () => {
    const svc = makeService(makePrisma())
    const wb = XLSX.utils.book_new()
    const meta = XLSX.utils.aoa_to_sheet([['project_code', '0X220']])
    meta['!ref'] = 'A1:ZZ900000'
    XLSX.utils.book_append_sheet(wb, meta, META_SHEET_NAME)
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...buildHeaderRows(), baseRow('TC-CO1', { [CUT_IDX]: 50 })]), 'Zone-A')
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
    expect((await svc.previewImport('0X220', buffer, 'admin')).changes).toHaveLength(1)
  })
})

// Per-project stages (2026-12-08): a file carries the stage ids it was made
// with; its Fabrication columns are those stages. Never mapped by position
// onto a different list.
describe('ProgressImportService — per-project stages', () => {
  const CUSTOM = [
    { id: 4, name: 'Cut', weight: 30, seq: 1, active: true, legacy_key: null },
    { id: 5, name: 'Galvanize', weight: 70, seq: 2, active: true, legacy_key: null },
  ]
  const columns = buildProgressColumns(CUSTOM)
  function customFile(fabStages: string | null, values: Record<string, unknown>, opts: { headers?: Record<string, string>; weights?: string } = {}): Buffer {
    const groups = computeColumnGroups(columns)
    const rows = [0, 1, 2, 3].map(() => new Array(columns.length).fill(null) as unknown[])
    rows[0][0] = 'title'
    columns.forEach((col, i) => {
      const g = groups.find(gr => i + 1 >= gr.startCol && i + 1 <= gr.endCol)
      const header = opts.headers?.[col.header] ?? col.header
      if (g) { if (i + 1 === g.startCol) rows[1][i] = g.label; rows[3][i] = header } else rows[1][i] = header
    })
    const base: Record<string, unknown> = { name: 'COLUMN', qty: 4, weight_kg: 100, surface_area_m2: 10, length_mm: 1000, width_mm: 300, height_mm: 8000, payment_status: 'Not Disbursed' }
    const data = columns.map(c => (c.kind === 'index' ? 1 : c.kind === 'zone' ? 'Zone-A' : c.kind === 'mark' ? 'TC-CO1' : c.field ? ({ ...base, ...values })[c.field] ?? null : c.computed ? values[`computed:${c.computed}`] ?? null : null))
    const wb = XLSX.utils.book_new()
    const meta: unknown[][] = [['project_code', '0X220'], ['exported_at', '2026-12-08']]
    if (fabStages !== null) meta.push(['fab_stages', fabStages])
    if (opts.weights) meta.push(['fab_weights', opts.weights])
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(meta), META_SHEET_NAME)
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([...rows, data]), 'Zone-A')
    return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
  }
  const custom = () => makePrisma({ project_fab_stage: { findMany: jest.fn().mockResolvedValue(CUSTOM) } })

  it("reads each stage column into that stage's key", async () => {
    const svc = makeService(custom())
    const r = await svc.previewImport('0X220', customFile('4,5', { 'stage:4': 100, 'stage:5': 40 }), 'admin')
    expect(r.changes.map((c: any) => [c.field, c.new])).toEqual(expect.arrayContaining([['stage:4', 100], ['stage:5', 40]]))
  })

  it('refuses a file made with a different stage list (stages changed since export)', async () => {
    const svc = makeService(custom())
    await expect(svc.previewImport('0X220', customFile('4', { 'stage:4': 100 }), 'admin')).rejects.toThrow(STAGES_CHANGED_MESSAGE)
    await expect(svc.previewImport('0X220', customFile('5,4', { 'stage:4': 100 }), 'admin')).rejects.toThrow(STAGES_CHANGED_MESSAGE)
  })

  it('refuses an old fixed-column file once the project is off the ten migrated stages, and writes nothing', async () => {
    const prisma = custom()
    const svc = makeService(prisma)
    const old = buildWorkbookBuffer('0X220', [{ name: 'Zone-A', rows: [baseRow('TC-CO1', { [CUT_IDX]: 80 })] }])
    await expect(svc.previewImport('0X220', old, 'admin')).rejects.toThrow(STAGES_CHANGED_MESSAGE)
    await expect(svc.confirmImport('0X220', old, 'f.xlsx', 1, 'admin')).rejects.toThrow(STAGES_CHANGED_MESSAGE)
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  // Review M6: the stage check runs again inside the write transaction, after
  // locking the project, so a preset saved meanwhile can't hide what is written.
  it('confirm re-checks the stages inside the transaction and writes nothing if they changed', async () => {
    const prisma = custom()
    prisma.project_fab_stage.findMany = jest.fn()
      .mockResolvedValueOnce(CUSTOM)
      .mockResolvedValue([CUSTOM[0], { ...CUSTOM[1], active: false }, { id: 6, name: 'Paint', weight: 70, seq: 2, active: true, legacy_key: null }])
    const svc = makeService(prisma)
    await expect(svc.confirmImport('0X220', customFile('4,5', { 'stage:4': 100 }), 'f.xlsx', 1, 'admin')).rejects.toThrow(STAGES_CHANGED_MESSAGE)
    expect(prisma.$queryRaw).toHaveBeenCalled()
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  // Review M7: a renamed stage keeps its id (so _meta still matches) — the
  // header then names the old stage, which is the same "stages changed" case.
  it('a stage renamed since export (same id) is reported as stages changed, not a generic header error', async () => {
    const svc = makeService(custom())
    await expect(svc.previewImport('0X220', customFile('4,5', { 'stage:4': 100 }, { headers: { Cut: 'cut' } }), 'admin')).rejects.toThrow(STAGES_CHANGED_MESSAGE)
  })

  it('weights changed since export: the fab % column is not flagged as typed over', async () => {
    const svc = makeService(custom())
    const stale = await svc.previewImport('0X220', customFile('4,5', { 'stage:4': 100, 'computed:fab_overall_pct': 50 }, { weights: '50,50' }), 'admin')
    expect(stale.computedEdits).toEqual([])
    const typed = await svc.previewImport('0X220', customFile('4,5', { 'stage:4': 100, 'computed:fab_overall_pct': 50 }, { weights: '30,70' }), 'admin')
    expect(typed.computedEdits).toHaveLength(1) // same weights: 50 really was typed over (system says 30)
  })

  it('refuses when the project has no stages yet', async () => {
    const svc = makeService(makePrisma({ project_fab_stage: { findMany: jest.fn().mockResolvedValue([]) } }))
    await expect(svc.previewImport('0X220', customFile('', {}), 'admin')).rejects.toThrow('ยังไม่ได้ตั้งค่าขั้นตอนการผลิตของโครงการ')
  })
})
