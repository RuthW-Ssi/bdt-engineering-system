import * as ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { BadRequestException } from '@nestjs/common'
import { ProgressExportService } from './progress-export.service'
import { META_SHEET_NAME, DATA_START_ROW, buildProgressColumns, computeColumnGroups, configSignature } from './progress-excel'
import { phaseRows, standardConfig } from './progress-test-fixtures'

/* eslint-disable @typescript-eslint/no-explicit-any */
const CONFIG = standardConfig()
const COLUMNS = buildProgressColumns(CONFIG)

function makePrisma(overrides: Record<string, unknown> = {}) {
  return {
    project: { findUnique: jest.fn().mockResolvedValue({ id: 1, project_code: '0X220', name: 'สนามไดร์ฟกอล์ฟ บางนา' }) },
    project_zone: { findMany: jest.fn().mockResolvedValue([{ id: 10, label: 'Zone-A' }]) },
    bom_assembly: { findMany: jest.fn().mockResolvedValue([]) },
    project_progress_phase: { findMany: jest.fn().mockResolvedValue(phaseRows(CONFIG)) },
    ...overrides,
  } as unknown as any
}

const mark = (over: Record<string, unknown> = {}) => ({
  assembly_mark: 'TC-CO1', name: 'COLUMN', weight_kg: 100, qty: 2, surface_area_m2: null, length_mm: null, width_mm: null, height_mm: null,
  stage_progress: [], phase_dates: [], dispatch: { zone_id: 10 }, ...over,
})
const sr = (stage_id: number, input_type: string, v: number) => ({ stage_id, pct: input_type === 'pct' ? v : 0, pcs: input_type === 'pcs' ? v : null, kg: input_type === 'kg' ? v : null, status_value: null, stage: { input_type } })

async function exportOf(prisma = makePrisma()) {
  const { buffer, filename } = await new ProgressExportService(prisma).exportProgress('0X220')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buffer)
  return { wb, buffer, filename }
}
const raw = (buffer: ExcelJS.Buffer, sheet: string): unknown[][] => {
  const wb = XLSX.read(buffer as unknown as Buffer, { type: 'buffer' })
  return XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheet], { header: 1, defval: null })
}

describe('ProgressExportService.exportProgress', () => {
  it('filename encodes project code + Thai date and time', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'queueMicrotask'] })
    jest.setSystemTime(new Date('2026-12-04T17:30:05Z')) // = 2026-12-05 00:30:05 +07:00
    try {
      const { filename, wb } = await exportOf()
      expect(filename).toBe('0X220_progress_2026-12-05_0030.xlsx')
      expect(wb.getWorksheet(META_SHEET_NAME)!.getCell(3, 2).value).toBe('2026-12-05T00:30:05+07:00')
    } finally { jest.useRealTimers() }
  })

  it('writes a hidden _meta sheet first, with the config signature the import checks', async () => {
    const { wb } = await exportOf()
    expect(wb.worksheets[0].name).toBe(META_SHEET_NAME)
    expect(wb.worksheets[0].state).toBe('veryHidden')
    const rows = wb.getWorksheet(META_SHEET_NAME)!.getRows(1, 5)!.map(r => (r.values as unknown[]).slice(1))
    expect(rows[0]).toEqual(['project_code', '0X220'])
    expect(rows.find(r => r[0] === 'progress_config')![1]).toBe(configSignature(CONFIG))
  })

  it('row 3 of every phase block is "Editable by: <departments>, BCD" — departments only, no person names', async () => {
    const { buffer } = await exportOf()
    const aoa = raw(buffer, 'Zone-A')
    const starts = Object.fromEntries(computeColumnGroups(COLUMNS).map(g => [g.label, g.startCol]))
    expect(aoa[2][starts['Fabrication'] - 1]).toBe('Editable by: BDP, BCD')
    expect(aoa[2][starts['Material Payment'] - 1]).toBe('Editable by: BCD')
    expect(aoa[2][starts['Transportation'] - 1]).toBe('Editable by: BSC, BCD')
    expect(aoa[2][starts['Erection'] - 1]).toBe('Editable by: BTC, BCD')
    expect(aoa[2][0]).toBeNull() // standalone columns carry nothing in row 3
    expect(aoa[2].filter(Boolean).join(' ')).not.toMatch(/Kirati|ผู้รับผิดชอบ/)
  })

  it('row 2 carries the phase names; the title mentions the project, not the zone', async () => {
    const { wb, buffer } = await exportOf()
    const sheet = wb.getWorksheet('Zone-A')!
    const title = sheet.getCell(1, 1).value as string
    expect(title).toContain('สนามไดร์ฟกอล์ฟ บางนา')
    expect(title).not.toContain('Zone-A')
    const aoa = raw(buffer, 'Zone-A')
    for (const g of computeColumnGroups(COLUMNS)) expect(aoa[1][g.startCol - 1]).toBe(g.label)
  })

  it('exports stage values and phase dates; a mark with no progress rows exports blank cells, not zeros', async () => {
    const prisma = makePrisma({
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([
          mark({ stage_progress: [sr(1, 'pct', 100), sr(2, 'pct', 50), sr(3, 'kg', 40)], phase_dates: [{ phase_id: 1, plan_date: new Date('2026-12-10T00:00:00Z'), actual_date: null }] }),
          mark({ assembly_mark: 'TC-CO2' }),
        ]),
      },
    })
    const { wb } = await exportOf(prisma)
    const sheet = wb.getWorksheet('Zone-A')!
    const col = (field: string) => COLUMNS.findIndex(c => c.field === field) + 1
    const first = (sheet.getRow(DATA_START_ROW).values as unknown[]).slice(1)
    const second = (sheet.getRow(DATA_START_ROW + 1).values as unknown[]).slice(1)
    expect(first[col('stage:2') - 1]).toBe(50)
    expect(first[col('stage:3') - 1]).toBe(40)
    expect(first[col('phase:1:plan') - 1]).toBe('2026-12-10')
    expect(second[col('stage:1') - 1]).toBeFalsy()
  })

  it('computed Fabrication % column: 100 × 60% + 50 × 40% = 80', async () => {
    const prisma = makePrisma({ bom_assembly: { findMany: jest.fn().mockResolvedValue([mark({ stage_progress: [sr(1, 'pct', 100), sr(2, 'pct', 50)] })]) } })
    const { wb } = await exportOf(prisma)
    const idx = COLUMNS.findIndex(c => c.computed === 'fab_overall_pct')
    expect(((wb.getWorksheet('Zone-A')!.getRow(DATA_START_ROW).values as unknown[]).slice(1))[idx]).toBe(80)
  })

  it('refuses a project with no phases yet; 404 for an unknown project', async () => {
    await expect(new ProgressExportService(makePrisma({ project_progress_phase: { findMany: jest.fn().mockResolvedValue([]) } })).exportProgress('0X220')).rejects.toThrow(BadRequestException)
    await expect(new ProgressExportService(makePrisma({ project: { findUnique: jest.fn().mockResolvedValue(null) } })).exportProgress('NOPE')).rejects.toThrow('not found')
  })
})
