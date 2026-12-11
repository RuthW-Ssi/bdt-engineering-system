import * as ExcelJS from 'exceljs'
import * as XLSX from 'xlsx'
import { ProgressExportService } from './progress-export.service'
import { PROGRESS_EXPORT_COLUMNS, META_SHEET_NAME, GROUP_LABELS, DATA_START_ROW, computeColumnGroups } from './progress-excel'

/* eslint-disable @typescript-eslint/no-explicit-any */
const LEGACY_KEYS = ['cut', 'buildup', 'weld1', 'fitup_drill', 'weld2', 'qc_inspection', 'primer', 'fireproof', 'top_coat', 'qc_final']
const LEGACY_STAGES = LEGACY_KEYS.map((k, i) => ({ id: i + 1, name: PROGRESS_EXPORT_COLUMNS.find(c => c.field === k)!.header, weight: [10, 10, 15, 10, 15, 10, 10, 5, 10, 5][i], seq: i + 1, active: true, legacy_key: k }))

function makePrisma(overrides: Record<string, unknown> = {}) {
  const prisma = {
    project: { findUnique: jest.fn().mockResolvedValue({ id: 1, project_code: '0X220', name: 'สนามไดร์ฟกอล์ฟ บางนา' }) },
    project_zone: { findMany: jest.fn().mockResolvedValue([{ id: 10, label: 'Zone-A' }]) },
    bom_assembly: { findMany: jest.fn().mockResolvedValue([]) },
    project_fab_stage: { findMany: jest.fn().mockResolvedValue(LEGACY_STAGES) },
    ...overrides,
  } as unknown as any
  // Fixtures give stage values under old column names in `progress`; derive
  // the stage rows from them (test-only adapter) unless a fixture sets its own.
  const orig = prisma.bom_assembly.findMany
  prisma.bom_assembly.findMany = jest.fn(async (...args: any[]) => (await orig(...args)).map((a: any) => ('stage_progress' in a ? a : {
    ...a, stage_progress: LEGACY_STAGES.filter(st => Number(a.progress?.[st.legacy_key] ?? 0) > 0).map(st => ({ stage_id: st.id, pct: Number(a.progress[st.legacy_key]) })),
  })))
  return prisma
}

async function readBack(buffer: ExcelJS.Buffer) {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buffer)
  return wb
}

// ExcelJS's own object model mirrors a merged range's master value across
// every cell in that range when read back in-process — great for humans
// opening the file in Excel, misleading for asserting "this cell has no
// value of its own". progress-import.service.ts reads with `xlsx` instead,
// which reflects the real stored bytes (only the master cell has a value) —
// so structural assertions about blank/non-master cells go through `xlsx`,
// the same library import actually validates against.
function readBackRaw(buffer: ExcelJS.Buffer, sheetName: string): unknown[][] {
  const wb = XLSX.read(buffer as unknown as Buffer, { type: 'buffer' })
  return XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1, defval: null })
}

// Mirrors progress-export.service.ts's own (unexported) column-letter helper.
function colLetter(n: number): string {
  let s = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    s = String.fromCharCode(65 + rem) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

const MARK_COL = PROGRESS_EXPORT_COLUMNS.findIndex(c => c.kind === 'mark') + 1 // 1-indexed
const CUT_COL = PROGRESS_EXPORT_COLUMNS.findIndex(c => c.field === 'cut') + 1
const PAYMENT_STATUS_COL = PROGRESS_EXPORT_COLUMNS.findIndex(c => c.field === 'payment_status') + 1
const ERECTED_PCS_COL = PROGRESS_EXPORT_COLUMNS.findIndex(c => c.field === 'erected_pcs') + 1
const SUM_PROGRESS_COL = PROGRESS_EXPORT_COLUMNS.findIndex(c => c.computed === 'fab_overall_pct') + 1

describe('ProgressExportService.exportProgress', () => {
  it('filename encodes project code + export date', async () => {
    const prisma = makePrisma()
    const svc = new ProgressExportService(prisma)
    const { filename } = await svc.exportProgress('0X220')
    expect(filename).toMatch(/^0X220_progress_\d{4}-\d{2}-\d{2}_\d{4}\.xlsx$/)
  })

  it('filename and exported_at use Thai time — 00:30 Bangkok is already the next day', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval', 'queueMicrotask'] })
    jest.setSystemTime(new Date('2026-12-04T17:30:05Z')) // = 2026-12-05 00:30:05 +07:00
    try {
      const svc = new ProgressExportService(makePrisma())
      const { buffer, filename } = await svc.exportProgress('0X220')
      expect(filename).toBe('0X220_progress_2026-12-05_0030.xlsx')
      const meta = (await readBack(buffer)).getWorksheet('_meta')!
      expect(meta.getCell(2, 2).value).toBe('2026-12-05T00:30:05+07:00')
    } finally {
      jest.useRealTimers()
    }
  })

  it('writes a hidden _meta sheet with project_code + exported_at, added first', async () => {
    const prisma = makePrisma()
    const svc = new ProgressExportService(prisma)
    const { buffer } = await svc.exportProgress('0X220')

    const wb = await readBack(buffer)
    expect(wb.worksheets[0].name).toBe(META_SHEET_NAME)
    expect(wb.worksheets[0].state).toBe('veryHidden')
    const metaRows = wb.getWorksheet(META_SHEET_NAME)!.getRows(1, 2)!.map(r => (r.values as unknown[]).slice(1))
    expect(metaRows).toEqual([['project_code', '0X220'], ['exported_at', expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+07:00$/)]])
  })

  it('row 1 is a title merged across every column, mentioning the project only (not the zone)', async () => {
    const prisma = makePrisma()
    const svc = new ProgressExportService(prisma)
    const { buffer } = await svc.exportProgress('0X220')

    const wb = await readBack(buffer)
    const sheet = wb.getWorksheet('Zone-A')!
    const title = sheet.getCell(1, 1).value as string
    expect(title).toContain('สนามไดร์ฟกอล์ฟ บางนา')
    expect(title).not.toContain('Zone-A')
    expect(sheet.getCell(1, 1).master).toBe(sheet.getCell(1, 1)) // top-left of its own merge
    expect(sheet.getCell(1, PROGRESS_EXPORT_COLUMNS.length).isMerged).toBe(true)
  })

  it('row 2 carries group labels over their span, and standalone headers elsewhere', async () => {
    const prisma = makePrisma()
    const svc = new ProgressExportService(prisma)
    const { buffer } = await svc.exportProgress('0X220')

    const wb = await readBack(buffer)
    const sheet = wb.getWorksheet('Zone-A')!
    const row2 = (sheet.getRow(2).values as unknown[]).slice(1)
    const fabStartCol = computeColumnGroups().find(g => g.group === 'fabrication')!.startCol
    const paymentStartCol = computeColumnGroups().find(g => g.group === 'payment')!.startCol
    expect(row2[0]).toBe('ลำดับ')
    expect(row2[MARK_COL - 1]).toBe('Number')
    expect(row2[fabStartCol - 1]).toBe(GROUP_LABELS.fabrication)
    expect(row2[SUM_PROGRESS_COL - 1]).toBe('SUM Progress By PCS.')
    expect(row2[paymentStartCol - 1]).toBe(GROUP_LABELS.payment) // payment group's first column
  })

  it('row 3 ("ผู้รับผิดชอบ") carries the legacy sheet\'s own responsible-person text per group', async () => {
    const prisma = makePrisma()
    const svc = new ProgressExportService(prisma)
    const { buffer } = await svc.exportProgress('0X220')

    const aoa = readBackRaw(buffer, 'Zone-A')
    const fabStartCol = computeColumnGroups().find(g => g.group === 'fabrication')!.startCol
    expect(aoa[2][fabStartCol - 1]).toBe('ผู้รับผิดชอบ : Kirati BDP')
    expect(aoa[2][0]).toBeNull() // standalone columns have no row-3 content of their own
  })

  it('row 4 carries each group member\'s real sub-header', async () => {
    const prisma = makePrisma()
    const svc = new ProgressExportService(prisma)
    const { buffer } = await svc.exportProgress('0X220')

    const wb = await readBack(buffer)
    const row4 = (wb.getWorksheet('Zone-A')!.getRow(4).values as unknown[]).slice(1)
    expect(row4[CUT_COL - 1]).toBe('Cut')
    expect(row4[PAYMENT_STATUS_COL - 1]).toBe('สถานะการเบิกเงิน')
  })

  // 2026-12-03 — the 3 dates the app tracks but the export never carried.
  it('exports Fab Plan/Actual Finish and Plan Erection dates in their groups', async () => {
    const progress = {
      fab_plan_finish_date: new Date('2026-12-10T00:00:00Z'), fab_actual_finish_date: new Date('2026-12-11T00:00:00Z'),
      erection_plan_finish_date: new Date('2026-12-20T00:00:00Z'), loaded_pcs: 0, erected_pcs: 0, payment_status: 'Not Disbursed',
    }
    const prisma = makePrisma({
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([
          { assembly_mark: 'TC-CO1', name: 'COLUMN', weight_kg: 100, qty: 2, surface_area_m2: null, length_mm: null, width_mm: null, height_mm: null, progress, dispatch: { zone_id: 10 } },
        ]),
      },
    })
    const { buffer } = await new ProgressExportService(prisma).exportProgress('0X220')
    const wb = await readBack(buffer)
    const row4 = (wb.getWorksheet('Zone-A')!.getRow(4).values as unknown[]).slice(1)
    const qcFinal = row4.indexOf('QC Final Inspection')
    expect(row4.slice(qcFinal, qcFinal + 3)).toEqual(['QC Final Inspection', 'Plan Finish', 'Actual Finish'])
    const erectedPcs = row4.indexOf('Erection by Pcs.')
    expect(row4.slice(erectedPcs, erectedPcs + 3)).toEqual(['Erection by Pcs.', 'Plan Erection', 'Actual Erection'])
    const dataRow = (wb.getWorksheet('Zone-A')!.getRow(DATA_START_ROW).values as unknown[]).slice(1)
    expect(dataRow[qcFinal + 1]).toBe('2026-12-10')
    expect(dataRow[qcFinal + 2]).toBe('2026-12-11')
    expect(dataRow[erectedPcs + 1]).toBe('2026-12-20')
  })

  it('data starts at DATA_START_ROW; an assembly with no progress row yet exports blank cells, not zeros', async () => {
    const prisma = makePrisma({
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([
          { assembly_mark: 'TC-CO1', name: 'COLUMN', weight_kg: 100, qty: 2, surface_area_m2: 5, length_mm: 1000, width_mm: 200, height_mm: 8000, progress: null, dispatch: { zone_id: 10 } },
        ]),
      },
    })
    const svc = new ProgressExportService(prisma)
    const { buffer } = await svc.exportProgress('0X220')

    const wb = await readBack(buffer)
    const dataRow = (wb.getWorksheet('Zone-A')!.getRow(DATA_START_ROW).values as unknown[]).slice(1)
    expect(dataRow[MARK_COL - 1]).toBe('TC-CO1')
    expect(dataRow[CUT_COL - 1]).toBeFalsy() // exceljs reads an empty cell as undefined/null, never 0
    expect(dataRow[SUM_PROGRESS_COL - 1]).toBeFalsy() // computed columns are blank too when there's no progress row
  })

  it('an assembly WITH a progress row exports its real + computed values', async () => {
    const progress = {
      cut: 100, buildup: 100, weld1: 100, fitup_drill: 100, weld2: 100, qc_inspection: 100, primer: 100, fireproof: 100, top_coat: 100, qc_final: 100,
      plan_load_date: null, actual_load_date: null, loaded_pcs: 0,
      payment_status: 'Paid',
      erected_pcs: 1, erection_actual_finish_date: null,
    }
    const prisma = makePrisma({
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([
          { assembly_mark: 'TC-CO1', name: 'COLUMN', weight_kg: 100, qty: 2, surface_area_m2: null, length_mm: null, width_mm: null, height_mm: null, progress, dispatch: { zone_id: 10 } },
        ]),
      },
    })
    const svc = new ProgressExportService(prisma)
    const { buffer } = await svc.exportProgress('0X220')

    const wb = await readBack(buffer)
    const dataRow = (wb.getWorksheet('Zone-A')!.getRow(DATA_START_ROW).values as unknown[]).slice(1)
    expect(dataRow[CUT_COL - 1]).toBe(100)
    expect(dataRow[PAYMENT_STATUS_COL - 1]).toBe('Paid')
    expect(dataRow[ERECTED_PCS_COL - 1]).toBe(1)
    // all 10 fab stages at 100% -> row's own weighted overall fab % is 100
    expect(dataRow[SUM_PROGRESS_COL - 1]).toBe(100)
    // sole row in its zone -> its weighted contribution equals the zone total (100%)
    expect(dataRow[SUM_PROGRESS_COL]).toBe(100) // 'Progress Overall (%)' is the very next column
    // erected 1 of qty 2 -> 50%
    expect(dataRow[ERECTED_PCS_COL]).toBeUndefined() // Plan Erection (date), blank here
    expect(dataRow[ERECTED_PCS_COL + 1]).toBeUndefined() // Actual Erection (date), blank here
    expect(dataRow[ERECTED_PCS_COL + 2]).toBe(50) // 'Erection by Weight (kg.)' = weight*erected/qty = 100*1/2=50
    expect(dataRow[ERECTED_PCS_COL + 3]).toBe(50) // 'Progress % by Pcs' = erected/qty = 1/2 = 50%
  })

  it('gray header; light yellow on every editable cell, nothing on locked ones', async () => {
    const progress = {
      cut: 100, buildup: 100, weld1: 100, fitup_drill: 100, weld2: 100, qc_inspection: 100, primer: 100, fireproof: 100, top_coat: 100, qc_final: 100,
      plan_load_date: null, actual_load_date: new Date('2026-06-01'), loaded_pcs: 5,
      payment_status: 'Paid',
      erected_pcs: 1, erection_actual_finish_date: new Date('2026-06-05'),
    }
    const prisma = makePrisma({
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([
          { assembly_mark: 'TC-CO1', name: 'COLUMN', weight_kg: 100, qty: 2, surface_area_m2: null, length_mm: null, width_mm: null, height_mm: null, progress, dispatch: { zone_id: 10 } },
        ]),
      },
    })
    const svc = new ProgressExportService(prisma)
    const { buffer } = await svc.exportProgress('0X220')

    const wb = await readBack(buffer)
    const sheet = wb.getWorksheet('Zone-A')!
    const fillArgb = (r: number, c: number) => {
      const fill = sheet.getCell(r, c).fill as ExcelJS.FillPattern
      return fill?.fgColor && 'argb' in fill.fgColor ? fill.fgColor.argb : undefined
    }

    expect(fillArgb(1, 1)).toBe('FFD9D9D9') // title row
    expect(fillArgb(2, MARK_COL)).toBe('FFD9D9D9') // header row

    const r = DATA_START_ROW
    PROGRESS_EXPORT_COLUMNS.forEach((col, i) => {
      const editable = ['fab_stage', 'date', 'pcs', 'status'].includes(col.kind)
      expect([col.header, fillArgb(r, i + 1)]).toEqual([col.header, editable ? 'FFFFF2CC' : undefined])
    })
  })

  it('locks every sheet except the yellow cells (no password); _meta untouched', async () => {
    const svc = new ProgressExportService(makePrisma({
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([
          { assembly_mark: 'TC-CO1', name: 'COLUMN', weight_kg: 100, qty: 2, surface_area_m2: null, length_mm: null, width_mm: null, height_mm: null, progress: null, dispatch: { zone_id: 10 } },
        ]),
      },
    }))
    const { buffer } = await svc.exportProgress('0X220')
    const wb = await readBack(buffer)
    const sheet = wb.getWorksheet('Zone-A')!
    const protection = (sheet as unknown as { sheetProtection: Record<string, unknown> }).sheetProtection // untyped in exceljs
    // Written as <sheetProtection sheet="1" formatColumns="0" formatRows="0"/> — any cell
    // can still be selected, columns/rows resized; nothing else changes.
    expect(protection).toMatchObject({ sheet: true, formatColumns: true, formatRows: true })
    expect(protection.selectLockedCells).not.toBe(false)
    expect(protection.hashValue).toBeUndefined()
    const r = DATA_START_ROW
    PROGRESS_EXPORT_COLUMNS.forEach((col, i) => {
      const editable = ['fab_stage', 'date', 'pcs', 'status'].includes(col.kind)
      // a cell with no protection object inherits Excel's default: locked
      expect([col.header, sheet.getCell(r, i + 1).protection?.locked !== false]).toEqual([col.header, !editable])
    })
    expect(sheet.getCell(2, MARK_COL).protection?.locked).not.toBe(false) // header locked
  })

  it('header rows use the legacy sheet\'s own font (Angsana New) at its per-row sizes', async () => {
    const prisma = makePrisma()
    const svc = new ProgressExportService(prisma)
    const { buffer } = await svc.exportProgress('0X220')

    const wb = await readBack(buffer)
    const sheet = wb.getWorksheet('Zone-A')!
    const fabStartCol = computeColumnGroups().find(g => g.group === 'fabrication')!.startCol
    expect(sheet.getCell(1, 1).font).toMatchObject({ name: 'Angsana New', size: 16, bold: true }) // title
    expect(sheet.getCell(2, MARK_COL).font).toMatchObject({ name: 'Angsana New', size: 12, bold: true }) // standalone column header
    expect(sheet.getCell(2, fabStartCol).font).toMatchObject({ name: 'Angsana New', size: 16, bold: true }) // group label
    expect(sheet.getCell(3, fabStartCol).font).toMatchObject({ name: 'Angsana New', size: 12, bold: true }) // ผู้รับผิดชอบ
    expect(sheet.getCell(4, CUT_COL).font).toMatchObject({ name: 'Angsana New', size: 9, bold: true }) // sub-header
  })

  it('payment status is colored by real Excel conditional formatting, one rule per value — not a flat fill', async () => {
    const prisma = makePrisma({
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([
          { assembly_mark: 'TC-CO1', name: 'COLUMN', weight_kg: 100, qty: 2, surface_area_m2: null, length_mm: null, width_mm: null, height_mm: null, progress: { payment_status: 'Paid' }, dispatch: { zone_id: 10 } },
        ]),
      },
    })
    const svc = new ProgressExportService(prisma)
    const { buffer } = await svc.exportProgress('0X220')

    const wb = await readBack(buffer)
    const sheet = wb.getWorksheet('Zone-A')!
    const cfs = (sheet as unknown as { conditionalFormattings: { ref: string; rules: { formulae: string[] }[] }[] }).conditionalFormattings
    expect(cfs).toHaveLength(1)
    const col = colLetter(PAYMENT_STATUS_COL)
    expect(cfs[0].ref).toBe(`${col}${DATA_START_ROW}:${col}${DATA_START_ROW}`)
    expect(cfs[0].rules.map(r => r.formulae[0])).toEqual(['"Not Disbursed"', '"Disbursed"', '"Paid"'])
  })

  it('every header and data cell gets a thin black border on all 4 sides, matching the legacy sheet\'s grid', async () => {
    const prisma = makePrisma({
      bom_assembly: {
        findMany: jest.fn().mockResolvedValue([
          { assembly_mark: 'TC-CO1', name: 'COLUMN', weight_kg: 100, qty: 2, surface_area_m2: null, length_mm: null, width_mm: null, height_mm: null, progress: null, dispatch: { zone_id: 10 } },
        ]),
      },
    })
    const svc = new ProgressExportService(prisma)
    const { buffer } = await svc.exportProgress('0X220')

    const wb = await readBack(buffer)
    const sheet = wb.getWorksheet('Zone-A')!
    const FULL_THIN = { top: { style: 'thin', color: { argb: 'FF000000' } }, left: { style: 'thin', color: { argb: 'FF000000' } }, bottom: { style: 'thin', color: { argb: 'FF000000' } }, right: { style: 'thin', color: { argb: 'FF000000' } } }
    for (const r of [1, 2, 4]) expect(sheet.getCell(r, MARK_COL).border).toEqual(FULL_THIN)
    expect(sheet.getCell(DATA_START_ROW, MARK_COL).border).toEqual(FULL_THIN)
    expect(sheet.getCell(DATA_START_ROW, CUT_COL).border).toEqual(FULL_THIN)
  })

  it('zone sheet names are sanitized/deduped the same way import will expect', async () => {
    const prisma = makePrisma({
      project_zone: { findMany: jest.fn().mockResolvedValue([{ id: 10, label: 'Zone: A' }, { id: 11, label: 'Zone: A' }]) },
    })
    const svc = new ProgressExportService(prisma)
    const { buffer } = await svc.exportProgress('0X220')

    const wb = await readBack(buffer)
    const names = wb.worksheets.map(w => w.name).filter(n => n !== META_SHEET_NAME)
    expect(names).toEqual(['Zone A', 'Zone A~1'])
  })
})

// The file follows the project's own stages (2026-12-08).
describe('ProgressExportService — per-project stages', () => {
  const custom = [
    { id: 5, name: 'Galvanize', weight: 70, seq: 2, active: true, legacy_key: null },
    { id: 4, name: 'Cut', weight: 30, seq: 1, active: true, legacy_key: null },
    { id: 6, name: 'Old', weight: 0, seq: 3, active: false, legacy_key: null },
  ]
  const asm = (stage_progress: { stage_id: number; pct: number }[]) => [{
    assembly_mark: 'TC-CO1', name: 'COLUMN', weight_kg: 100, qty: 2, surface_area_m2: null, length_mm: null, width_mm: null, height_mm: null,
    progress: null, stage_progress, dispatch: { zone_id: 10 },
  }]

  it('Fabrication columns are the active stages in order, with their values; _meta records the stage ids', async () => {
    const svc = new ProgressExportService(makePrisma({
      project_fab_stage: { findMany: jest.fn().mockResolvedValue(custom) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue(asm([{ stage_id: 5, pct: 50 }, { stage_id: 6, pct: 90 }])) },
    }))
    const { buffer } = await svc.exportProgress('0X220')
    const raw = readBackRaw(buffer, 'Zone-A')
    const cutAt = raw[3].indexOf('Cut')
    expect(raw[3].slice(cutAt, cutAt + 4)).toEqual(['Cut', 'Galvanize', 'Plan Finish', 'Actual Finish'])
    expect(raw[3]).not.toContain('Old')
    expect(raw[DATA_START_ROW - 1].slice(cutAt, cutAt + 2)).toEqual([0, 50])
    expect(raw[DATA_START_ROW - 1][raw[1].indexOf('SUM Progress By PCS.')]).toBe(35) // 0×30% + 50×70%
    expect(readBackRaw(buffer, META_SHEET_NAME).find(r => r[0] === 'fab_stages')?.[1]).toBe('4,5')
  })

  it('refuses a project with no stages yet', async () => {
    const svc = new ProgressExportService(makePrisma({ project_fab_stage: { findMany: jest.fn().mockResolvedValue([]) } }))
    await expect(svc.exportProgress('0X220')).rejects.toThrow('ยังไม่ได้ตั้งค่าขั้นตอนการผลิตของโครงการ')
  })
})
