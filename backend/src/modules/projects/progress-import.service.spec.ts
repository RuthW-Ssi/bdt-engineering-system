import * as XLSX from 'xlsx'
import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { ProgressImportService } from './progress-import.service'
import { ProgressExportService } from './progress-export.service'
import { ProgressChangeLogService } from './progress-change-log.service'
import { buildProgressColumns, DATA_START_ROW } from './progress-excel'
import { phaseRows, standardConfig } from './progress-test-fixtures'

/* eslint-disable @typescript-eslint/no-explicit-any */
// Every test imports a file the real export service wrote (round trip), after editing single cells.
const CONFIG = standardConfig()
const COLUMNS = buildProgressColumns(CONFIG)
const colOf = (field: string) => COLUMNS.findIndex(c => c.field === field)

const MARK = {
  id: 80, assembly_mark: 'TC-CO1', name: 'COLUMN', weight_kg: 100, qty: 4, surface_area_m2: 10, length_mm: 1000, width_mm: 300, height_mm: 8000,
  stage_progress: [{ stage_id: 1, pct: 100, pcs: null, kg: null, status_value: null, stage: { input_type: 'pct' } }],
  phase_dates: [], dispatch: { zone_id: 10 },
}

function makePrisma(over: Record<string, unknown> = {}) {
  const prisma = {
    project: { findUnique: jest.fn().mockResolvedValue({ id: 1, project_code: '0X220', name: 'Test' }) },
    project_zone: { findMany: jest.fn().mockResolvedValue([{ id: 10, label: 'Zone-A' }]) },
    bom_assembly: { findMany: jest.fn().mockResolvedValue([MARK]) },
    project_progress_phase: { findMany: jest.fn().mockResolvedValue(phaseRows(CONFIG)) },
    bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue(MARK.stage_progress.map(r => ({ ...r, assembly_id: 80 }))), upsert: jest.fn().mockResolvedValue({}) },
    bom_assembly_phase_date: { findMany: jest.fn().mockResolvedValue([]), upsert: jest.fn().mockResolvedValue({}) },
    progress_change_batch: { create: jest.fn().mockResolvedValue({ id: 5 }) },
    progress_change_entry: { createMany: jest.fn() },
    $queryRaw: jest.fn().mockResolvedValue([]),
    ...over,
  } as any
  prisma.$transaction = jest.fn((fn: any) => fn(prisma))
  return prisma
}

const makeSvc = (prisma: any) => new ProgressImportService(prisma, new ProgressChangeLogService(prisma))

// The file the export service writes for this project, with optional cell edits on the first data row.
async function exportedFile(prisma: any, edits: Record<string, unknown> = {}): Promise<Buffer> {
  const { buffer } = await new ProgressExportService(prisma).exportProgress('0X220')
  const wb = XLSX.read(buffer as unknown as Buffer, { type: 'buffer', cellNF: true })
  const sheet = wb.Sheets['Zone-A']
  for (const [field, value] of Object.entries(edits)) {
    const addr = XLSX.utils.encode_cell({ r: DATA_START_ROW - 1, c: colOf(field) })
    sheet[addr] = typeof value === 'number' ? { t: 'n', v: value } : { t: 's', v: String(value) }
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer
}

describe('ProgressImportService.previewImport', () => {
  it('round-trips its own export: zero changes, nothing unmatched or skipped', async () => {
    const prisma = makePrisma()
    const r = await makeSvc(prisma).previewImport('0X220', await exportedFile(prisma), 'BCD')
    expect(r.changes).toEqual([])
    expect(r.unmatchedMarks).toEqual([])
    expect(r.skippedCells).toEqual([])
    expect(r.outOfRangeCells).toEqual([])
    expect(r.mismatchedCells).toEqual([])
  })

  it('reports a diff only for the cell that changed, keyed stage:<id>', async () => {
    const prisma = makePrisma()
    const r = await makeSvc(prisma).previewImport('0X220', await exportedFile(prisma, { 'stage:2': 50 }), 'BCD')
    expect(r.changes).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1', field: 'stage:2', old: 0, new: 50 }])
  })

  it('a % outside 0–100 is out of range (blocking, never clamped silently)', async () => {
    const prisma = makePrisma()
    const r = await makeSvc(prisma).previewImport('0X220', await exportedFile(prisma, { 'stage:2': 150 }), 'BCD')
    expect(r.outOfRangeCells.map(c => c.field)).toEqual(['stage:2'])
    expect(r.changes).toEqual([])
  })

  it('kg above the mark weight is capped at the weight; pcs above qty is capped at qty', async () => {
    const prisma = makePrisma()
    const r = await makeSvc(prisma).previewImport('0X220', await exportedFile(prisma, { 'stage:3': 500, 'stage:4': 9 }), 'BCD')
    expect(r.changes.map(c => [c.field, c.new])).toEqual([['stage:3', 100], ['stage:4', 4]])
  })

  it('a computed cell typed over is never imported', async () => {
    const prisma = makePrisma()
    const idx = COLUMNS.findIndex(c => c.computed === 'phase_pct' || c.computed === 'fab_overall_pct')
    const file = await exportedFile(prisma, { [COLUMNS[idx].field ?? '']: 1 })
    const r = await makeSvc(prisma).previewImport('0X220', file, 'BCD')
    expect(r.changes).toEqual([])
  })

  it('an unmatched mark is reported, not an error', async () => {
    const prisma = makePrisma()
    const file = await exportedFile(prisma)
    prisma.bom_assembly.findMany = jest.fn().mockResolvedValue([{ ...MARK, id: 81, assembly_mark: 'OTHER' }])
    const r = await makeSvc(prisma).previewImport('0X220', file, 'BCD')
    expect(r.unmatchedMarks).toEqual([{ zone: 'Zone-A', mark: 'TC-CO1' }])
  })

  it('refuses a file exported from another project', async () => {
    const prisma = makePrisma()
    const file = await exportedFile(prisma)
    prisma.project.findUnique = jest.fn().mockResolvedValue({ id: 2, project_code: 'OTHER' })
    await expect(makeSvc(prisma).previewImport('OTHER', file, 'BCD')).rejects.toThrow('not "OTHER"')
  })

  it('refuses a file made before the phases / stages changed', async () => {
    const prisma = makePrisma()
    const file = await exportedFile(prisma)
    const changed = standardConfig()
    changed[0].stages[0].input_type = 'pcs'
    prisma.project_progress_phase.findMany = jest.fn().mockResolvedValue(phaseRows(changed))
    await expect(makeSvc(prisma).previewImport('0X220', file, 'BCD')).rejects.toThrow(BadRequestException)
  })

  it('refuses a project with no phases yet', async () => {
    const prisma = makePrisma({ project_progress_phase: { findMany: jest.fn().mockResolvedValue([]) } })
    const file = await exportedFile(makePrisma())
    await expect(makeSvc(prisma).previewImport('0X220', file, 'BCD')).rejects.toThrow(BadRequestException)
  })
})

describe('ProgressImportService — departments', () => {
  it('BDP changing Fabrication is accepted; BDP changing Erection is refused at preview', async () => {
    const prisma = makePrisma()
    const ok = await exportedFile(prisma, { 'stage:2': 50 })
    await expect(makeSvc(prisma).previewImport('0X220', ok, 'BDP')).resolves.toBeDefined()
    const bad = await exportedFile(prisma, { 'stage:5': 2 })
    await expect(makeSvc(prisma).previewImport('0X220', bad, 'BDP')).rejects.toThrow(ForbiddenException)
  })

  it('a kg of 1,000,000,000 or more is a cell-level error (skipped), never a change', async () => {
    const prisma = makePrisma()
    const r = await makeSvc(prisma).previewImport('0X220', await exportedFile(prisma, { 'stage:3': 1_000_000_000 }), 'BCD')
    expect(r.skippedCells.map(c => [c.field, c.reason])).toEqual([['stage:3', 'kg must be less than 1,000,000,000']])
    expect(r.changes).toEqual([])
  })

  it('BCD may change every phase in one file', async () => {
    const prisma = makePrisma()
    const file = await exportedFile(prisma, { 'stage:2': 50, 'stage:3': 40, 'stage:4': 2, 'stage:5': 1 })
    const r = await makeSvc(prisma).previewImport('0X220', file, 'BCD')
    expect(r.changes.map(c => c.field).sort()).toEqual(['stage:2', 'stage:3', 'stage:4', 'stage:5'])
  })
})

describe('ProgressImportService.confirmImport', () => {
  it('writes only the changed stage (kg to the column kg) and logs one import batch', async () => {
    const prisma = makePrisma()
    const file = await exportedFile(prisma, { 'stage:2': 50, 'stage:3': 40 })
    const r = await makeSvc(prisma).confirmImport('0X220', file, 'p.xlsx', 7, 'BCD')
    expect(r).toEqual({ batchId: 5, updated: 1 })
    const upserts = prisma.bom_assembly_stage_progress.upsert.mock.calls.map((c: any) => [c[0].where.assembly_id_stage_id.stage_id, c[0].update])
    expect(upserts.map((u: any) => u[0]).sort()).toEqual([2, 3])
    expect(upserts.find((u: any) => u[0] === 3)[1].kg).toBe(40)
    expect(prisma.progress_change_batch.create).toHaveBeenCalledWith({ data: expect.objectContaining({ source: 'import', file_name: 'p.xlsx', create_uid: 7 }) })
  })

  it('an unchanged round trip writes nothing and logs no batch', async () => {
    const prisma = makePrisma()
    const r = await makeSvc(prisma).confirmImport('0X220', await exportedFile(prisma), 'p.xlsx', 7, 'BCD')
    expect(r).toEqual({ batchId: null, updated: 0 })
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  it('refuses the whole file while a blocking issue exists, writing nothing', async () => {
    const prisma = makePrisma()
    const file = await exportedFile(prisma, { 'stage:2': 50, 'stage:1': 150 })
    await expect(makeSvc(prisma).confirmImport('0X220', file, 'p.xlsx', 7, 'BCD')).rejects.toThrow('Cannot apply')
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  it('re-checks the department inside the transaction', async () => {
    const prisma = makePrisma()
    const file = await exportedFile(prisma, { 'stage:5': 2 })
    await expect(makeSvc(prisma).confirmImport('0X220', file, 'p.xlsx', 7, 'BDP')).rejects.toThrow(ForbiddenException)
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })

  it('refuses when the config changed between preview and confirm', async () => {
    const prisma = makePrisma()
    const file = await exportedFile(prisma, { 'stage:2': 50 })
    const changed = standardConfig()
    changed[1].stages[0].input_type = 'pct'
    let calls = 0
    const rows = phaseRows(CONFIG)
    const rows2 = phaseRows(changed)
    prisma.project_progress_phase.findMany = jest.fn(async () => (++calls <= 1 ? rows : rows2))
    await expect(makeSvc(prisma).confirmImport('0X220', file, 'p.xlsx', 7, 'BCD')).rejects.toThrow(BadRequestException)
    expect(prisma.bom_assembly_stage_progress.upsert).not.toHaveBeenCalled()
  })
})
