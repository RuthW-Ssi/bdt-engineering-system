import { NotFoundException } from '@nestjs/common'
import { CostsService } from './costs.service'
import { bangkokToday, CostDashboardsService } from './cost-dashboards.service'

// Prisma mock shaped like costs.service.spec.ts — real CostsService, so the counting rules are the real ones.
const ELEMENTS = [
  { id: 1, code: 'MAT-STL', category: 'MATERIAL', seq: 1 },
  { id: 2, code: 'LAB-OUT', category: 'LABOR', seq: 2 },
  { id: 3, code: 'MCH-ENR', category: 'MACHINE', seq: 3 },
  { id: 4, code: 'REV-CTR', category: 'REVENUE', seq: 4 },
]
const d = (s: string) => new Date(s)
const BATCHES = [
  { id: 1, kind: 'BUDGET', posted_at: d('2026-11-01'), file_name: 'b.xlsx', errors: [] },
  { id: 2, kind: 'ACTUAL', posted_at: d('2026-12-01'), file_name: 'nov.xlsx', errors: [{ row: 0, level: 'warn', message: 'actual warn' }] },
  { id: 3, kind: 'PURCHASE', posted_at: d('2026-11-10'), file_name: 'mp-old.xlsx', errors: [{ row: 0, level: 'warn', message: 'old' }] },
  { id: 4, kind: 'PURCHASE', posted_at: d('2026-12-05'), file_name: 'mp-new.xlsx', errors: [{ row: 0, level: 'warn', message: 'new' }, { row: 9, message: 'not a warning' }, { row: 0, level: 'info', message: 'info' }] },
  { id: 5, kind: 'OUTPUT', posted_at: d('2026-11-30'), file_name: 'prod-a.xlsx', errors: [] },
  { id: 6, kind: 'OUTPUT', posted_at: d('2026-12-02'), file_name: 'prod-b.xlsx', errors: [] },
  { id: 7, kind: 'USAGE', posted_at: d('2026-11-20'), file_name: 'use-a', errors: [] },
  { id: 8, kind: 'USAGE', posted_at: d('2026-12-03'), file_name: 'use-b', errors: [] },
]
const LINE_GROUPS = [
  { batch_id: 1, project_id: 1, element_id: 1, _sum: { amount: 1000 } },
  { batch_id: 1, project_id: 1, element_id: 4, _sum: { amount: 1500 } },
  { batch_id: 2, project_id: 1, element_id: 2, _sum: { amount: 300 } },
  { batch_id: 2, project_id: 1, element_id: 3, _sum: { amount: 100 } },
  { batch_id: 3, project_id: 1, element_id: 1, _sum: { amount: 999 } },
  { batch_id: 4, project_id: 1, element_id: 1, _sum: { amount: 600 } },
]
const OUTPUT = [
  { project_id: 1, period: '2026-11', lot: 'A', process: 'Fit up & Weld', pcs: 1, kg: 50, batch: { id: 5, posted_at: d('2026-11-30') } }, // superseded
  { project_id: 1, period: '2026-11', lot: 'A', process: 'Fit up & Weld', pcs: 1, kg: 40, batch: { id: 6, posted_at: d('2026-12-02') } },
  { project_id: 2, period: '2026-11', lot: 'Z', process: 'Fit up & Weld', pcs: 1, kg: 70, batch: { id: 5, posted_at: d('2026-11-30') } }, // other project keeps batch 5
]
const plateRow = (project_id: number, batch_id: number, plate_id: string, net: number) => ({
  project_id, batch_id, plate_id, label: 'f', lot: 'L', period: '2026-11', quality: 'SS400', thickness_mm: 12,
  plate_kg: 100, gross_kg: 100, net_kg: net, scrap_kg: 0, loss_kg: 0,
})
const USAGE = [plateRow(1, 8, 'P1', 90), plateRow(1, 7, 'P1', 10), plateRow(2, 7, 'P1', 80)] // ordered batch_id desc

function make(over: { overview?: jest.Mock; purchaseRows?: unknown } = {}) {
  const prisma: any = {
    cost_line: {
      groupBy: jest.fn(({ by }: any) => Promise.resolve(by.includes('batch_id') ? LINE_GROUPS : [
        { project_id: 1, element_id: 2, period: '2026-11', _sum: { amount: 300 } },
        { project_id: 1, element_id: 3, period: '2026-11', _sum: { amount: 100 } },
      ])),
      findMany: jest.fn().mockResolvedValue([]),
    },
    cost_import_batch: {
      findMany: jest.fn(({ where }: any) => Promise.resolve(where?.id?.in ? BATCHES.filter(b => where.id.in.includes(b.id)) : BATCHES)),
      findUnique: jest.fn(({ where }: any) => Promise.resolve({ ...BATCHES.find(b => b.id === where.id), rows: over.purchaseRows ?? [] })),
    },
    cost_element: { findMany: jest.fn().mockResolvedValue(ELEMENTS) },
    cost_version: { findMany: jest.fn().mockResolvedValue([]) },
    cost_rate: { findMany: jest.fn().mockResolvedValue([]) },
    production_output: { findMany: jest.fn().mockResolvedValue(OUTPUT) },
    material_usage: { findMany: jest.fn().mockResolvedValue(USAGE) },
    project: {
      findMany: jest.fn().mockResolvedValue([{ id: 1, project_code: '0X225', name: 'A' }, { id: 2, project_code: '0X224', name: 'B' }]),
      findUnique: jest.fn(({ where }: any) => Promise.resolve(where.project_code === '0X225' ? { id: 1, project_code: '0X225', name: 'A' } : null)),
    },
    bom_assembly: { findMany: jest.fn().mockResolvedValue([]) },
    bom_assembly_part: { findMany: jest.fn().mockResolvedValue([]) },
  }
  const overview = over.overview ?? jest.fn().mockRejectedValue(new Error('no progress'))
  const costs = new CostsService(prisma)
  return { prisma, costs, svc: new CostDashboardsService(costs, prisma, { getOverview: overview } as never) }
}

describe('CostsService counting helpers (all projects)', () => {
  it('projectOutput(): latest POSTED batch per (project, period), rows carry project_id', async () => {
    const { prisma, costs } = make()
    const rows = await costs.projectOutput()
    expect(prisma.production_output.findMany.mock.calls[0][0].where).toEqual({ batch: { status: 'POSTED' } })
    expect(rows.map(r => [r.project_id, r.batch_id, r.kg])).toEqual([[1, 6, 40], [2, 5, 70]])
  })

  it('projectOutput(id) keeps the per-project filter', async () => {
    const { prisma, costs } = make()
    await costs.projectOutput(1)
    expect(prisma.production_output.findMany.mock.calls[0][0].where).toEqual({ project_id: 1, batch: { status: 'POSTED' } })
  })

  it('projectPlates(): latest batch per plate_id within a project; same plate_id in another project kept', async () => {
    const { prisma, costs } = make()
    const plates = await costs.projectPlates()
    expect(prisma.material_usage.findMany.mock.calls[0][0]).toEqual({ where: { batch: { status: 'POSTED' } }, orderBy: { batch_id: 'desc' } })
    expect(plates.map(p => [p.project_id, p.batch_id, p.net_kg])).toEqual([[1, 8, 90], [2, 7, 80]])
  })
})

describe('CostDashboardsService', () => {
  it('only POSTED batches are read (reverted ones never count)', async () => {
    const { prisma, svc } = make()
    await svc.completeness()
    for (const [args] of prisma.cost_import_batch.findMany.mock.calls) expect(args.where.status).toBe('POSTED')
    expect(prisma.cost_line.groupBy.mock.calls[0][0].where).toMatchObject({ batch: { status: 'POSTED' } })
  })

  it('completeness: latest PURCHASE counts; warnings = level "warn" entries of counting batches only', async () => {
    const { svc } = make()
    const r = await svc.completeness('2026-11')
    expect(r.projects[0].cells.purchase).toEqual({ state: 'warn', text: 'มีคำเตือน 1 รายการ' })
    expect(r.issues.map(i => i.message).sort()).toEqual(['actual warn', 'new'])
    expect(r.kpis.import_warnings).toBe(2)
  })

  it('production: conversion from LABOR + MACHINE actual only, on the latest output batch', async () => {
    const { svc } = make()
    const r = await svc.production()
    expect(r.month).toBe('2026-11')
    expect(r.projects.find(p => p.project_code === '0X225')).toMatchObject({ basis_kg: 40, conversion: { total: 400 }, thb_per_kg: 10 })
  })

  it('portfolio: getOverview throwing → work null, cost light na', async () => {
    const { svc } = make()
    const r = await svc.portfolio()
    expect(r.projects[0]).toMatchObject({ project_code: '0X225', work_pct: null, lights: { cost: { state: 'na' } } })
  })

  it('portfolio: work_pct only once progress is keyed in', async () => {
    const overview = jest.fn((code: string) => Promise.resolve({
      total: code === '0X225' ? { combined_pct: 35, buckets: { notstart: 1, in_progress: 2, done: 0 } } : { combined_pct: 0, buckets: { notstart: 5, in_progress: 0, done: 0 } },
    }))
    const r = await make({ overview }).svc.portfolio()
    expect(r.projects.map(p => p.work_pct)).toEqual([35, null])
  })

  it('purchases: 404 for an unknown project', async () => {
    await expect(make().svc.purchases('NOPE', '2026-12-16')).rejects.toBeInstanceOf(NotFoundException)
  })

  it('purchases: reads the latest PURCHASE batch; rows without date keys → has_dates false', async () => {
    const { prisma, svc } = make({ purchaseRows: [{ row: 3, element_code: 'MAT-STL', description: 'x', amount: 600 }] })
    const r = await svc.purchases('0X225', '2026-12-16')
    expect(prisma.cost_import_batch.findUnique.mock.calls[0][0].where).toEqual({ id: 4 })
    expect(r).toMatchObject({ batch: { id: 4, file_name: 'mp-new.xlsx' }, has_dates: false, kpis: { late_items: null } })
    expect(r.items).toHaveLength(1)
  })

  it('bangkokToday uses the plant time zone', () => {
    expect(bangkokToday(new Date('2026-12-15T18:30:00Z'))).toBe('2026-12-16')
  })
})

describe('CostDashboardsService.plant (D9)', () => {
  const CC_GROUPS = [
    { batch_id: 20, period: '2026-04' }, { batch_id: 20, period: '2026-11' }, // older posted import
    { batch_id: 21, period: '2026-04' }, { batch_id: 21, period: '2026-11' }, // latest → counts
    { batch_id: 19, period: '2025-12' },
  ]
  const CC_BATCHES = [
    { id: 19, posted_at: d('2026-01-05'), file_name: 'cc-2025.xlsx' },
    { id: 20, posted_at: d('2026-12-10'), file_name: 'cc-old.xlsx' },
    { id: 21, posted_at: d('2026-12-16'), file_name: 'cc-new.xlsx' },
  ]
  function withCc() {
    const m = make()
    m.prisma.cost_center_line = {
      groupBy: jest.fn().mockResolvedValue(CC_GROUPS),
      findMany: jest.fn(({ where }: any) => Promise.resolve(where.batch_id === 21 ? [
        { period: '2026-04', source: 'BUDGET', account_code: '62311', element_id: null, activity_code: '00000', project_id: null, amount: 1200 },
        { period: '2026-11', source: 'PO', account_code: '62311', element_id: null, activity_code: '0X225', project_id: 1, amount: 120 },
      ] : [])),
    }
    const plain = m.prisma.cost_import_batch.findMany
    m.prisma.cost_import_batch.findMany = jest.fn((args: any) => (args?.select?.posted_at && !args?.select?.kind
      ? Promise.resolve(CC_BATCHES.filter(b => args.where.id.in.includes(b.id)))
      : plain(args)))
    m.prisma.cost_import_batch.findUnique = jest.fn(({ where }: any) => Promise.resolve({
      ...CC_BATCHES.find(b => b.id === where.id),
      rows: [{ account_code: '62311', account_name: 'Energy Charge - Budget Price', as_of: '2026-12-16 14:11' }],
    }))
    return m
  }

  it('latest posted CCENTER batch of the latest year counts; names / as_of from its rows', async () => {
    const { svc, prisma } = withCc()
    const r = await svc.plant('811')
    expect(prisma.cost_center_line.groupBy.mock.calls[0][0].where).toEqual({ cost_center: '811', batch: { status: 'POSTED', kind: 'CCENTER' } })
    expect(prisma.cost_center_line.findMany.mock.calls[0][0].where).toEqual({ batch_id: 21, cost_center: '811' })
    expect(r).toMatchObject({ cost_center: '811', year: '2026', as_of: '2026-12-16 14:11', batch: { id: 21, file_name: 'cc-new.xlsx' } })
    expect(r.kpis).toMatchObject({ budget_year: 1200, used_ytd: 120, po_ytd: 120 })
    expect(r.by_account[0]).toMatchObject({ account_code: '62311', name: 'Energy Charge - Budget Price' })
    expect(r.by_activity.find(a => a.activity_code === '0X225')).toMatchObject({ project_code: '0X225', used: 120 })
    expect(r.by_month.find(m => m.period === '2026-11')).toMatchObject({ output_kg: 110, charged_to_projects: 400 }) // D5 output / conversion
  })

  it('month picks the year; rate query is the approved CC811 plant absorption THB/kg', async () => {
    const { svc, prisma } = withCc()
    const r = await svc.plant('811', '2025-12')
    expect(r.batch).toMatchObject({ id: 19 })
    expect(prisma.cost_rate.findMany.mock.calls.at(-1)[0].where).toMatchObject({
      workcenter: { equals: 'CC811', mode: 'insensitive' }, rate_type: { equals: 'plant absorption', mode: 'insensitive' },
      uom: { equals: 'THB/kg', mode: 'insensitive' },
    })
    expect(r.kpis.std_rate).toBeNull()
  })

  it('no posted cost-center data → empty board with a note', async () => {
    const m = make()
    m.prisma.cost_center_line = { groupBy: jest.fn().mockResolvedValue([]), findMany: jest.fn() }
    const r = await m.svc.plant('811')
    expect(r).toMatchObject({ year: null, batch: null, months: [] })
    expect(r.notes[0]).toContain('811')
    expect(m.prisma.cost_center_line.findMany).not.toHaveBeenCalled()
  })
})
