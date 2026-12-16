import { vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ProjectCostDetail } from '../../api/costs'
import type { Purchases } from '../../api/costDashboards'
import { D4Material } from './D4Material'

const h = vi.hoisted(() => ({ cost: { data: undefined as unknown, isLoading: false, error: null as unknown }, buys: { data: undefined as unknown, isLoading: false, error: null as unknown } }))
vi.mock('../../hooks/useCosts', () => ({ useProjectCost: () => h.cost }))
vi.mock('../../hooks/useCostDashboards', () => ({ usePurchases: () => h.buys }))

const el = (id: number, code: string, budget: number, purchase: number, category = 'MATERIAL') => ({ element_id: id, code, name: code, category, is_erection: false, estimate: 0, budget, actual: 0, purchase, variance: 0, actual_periods: [] })
const detail = (extra: ReturnType<typeof el>[] = []) => ({
  project: { id: 1, project_code: '0X225', name: 'x', state: 'ACTIVE' },
  summary: { purchase_cost: 11214056.9 },
  by_element: [el(1, 'MAT-STL', 10000000, 8505000), el(2, 'MAT-SEC', 1000000, 684300), el(3, 'MAT-PNT', 1000000, 285800), el(4, 'MAT-PLT', 2000000, 0), ...extra],
  plate_usage: { plan_loss_pct: 8, price_thb_per_kg: 23.4, total: { yield_pct: 78.4 }, by_lot: [{ lot: 'L1', yield_pct: 80 }, { lot: 'L2', yield_pct: null }] },
}) as unknown as ProjectCostDetail
const purchases = (o: Partial<Purchases>): Purchases => ({
  project: { id: 1, project_code: '0X225', name: 'x' }, batch: { id: 1, file_name: 'mp.xlsx', posted_at: null }, has_dates: true,
  kpis: { items: 1, late_items: 1, late_amount: 5000, on_time_pct: 50, pr_stuck: 1, lead_days: { mor_pr: 3, pr_po: null, po_delivery: 10 } },
  items: [{ row: 5, element_code: 'MAT-STL', description: 'H-beam', supplier: 'ACME', amount: 5000, mor_date: null, pr_date: null, po_date: '2026-11-01', plan_delivery: '2026-12-01', actual_delivery: '2026-12-10', days_late: 9, status: 'late' }],
  ...o,
})
const view = () => render(<D4Material project="0X225" />)

describe('D4Material', () => {
  it('ordered ÷ material budget and per-element % (none over budget)', () => {
    h.cost = { data: detail(), isLoading: false, error: null }
    h.buys = { data: purchases({}), isLoading: false, error: null }
    view()
    expect(screen.getByText('67.68%')).toBeInTheDocument() // 9,475,100 ÷ 14,000,000
    for (const p of ['85.05%', '68.43%', '28.58%']) expect(screen.getAllByText(p).length).toBeGreaterThan(0)
    expect(screen.queryByText('เกินงบ')).toBeNull()
    expect(screen.getByText('ส่งช้า')).toBeInTheDocument()
  })

  it('real 0X225 budgets (cost sheet) vs purchases: 71.61%, per-element %, none over budget', () => {
    const real = { ...detail(), by_element: [el(1, 'MAT-STL', 12330386.35, 10487348.1), el(2, 'MAT-SEC', 547093.74, 374383.8), el(3, 'MAT-PNT', 1232692.83, 352325), el(4, 'MAT-PLT', 1550786.96, 0)] } as unknown as ProjectCostDetail
    h.cost = { data: real, isLoading: false, error: null }
    h.buys = { data: purchases({}), isLoading: false, error: null }
    view()
    expect(screen.getByText('71.61%')).toBeInTheDocument() // 11,214,056.90 ÷ 15,660,959.88
    for (const p of ['85.05%', '68.43%', '28.58%', '0.00%']) expect(screen.getAllByText(p).length).toBeGreaterThan(0)
    expect(screen.queryByText('เกินงบ')).toBeNull()
  })

  it('flags an over-budget element and shows no-budget PO as "ไม่มีงบ"', () => {
    h.cost = { data: detail([el(5, 'MAT-CON', 100, 150), el(6, 'SUB-FAB', 0, 900, 'SUBCON')]), isLoading: false, error: null }
    h.buys = { data: purchases({}), isLoading: false, error: null }
    view()
    expect(screen.getByText('เกินงบ')).toBeInTheDocument()
    expect(screen.getByText('ไม่มีงบ')).toBeInTheDocument()
  })

  it('hides the follow-up table without dates and shows the re-import caption', () => {
    h.cost = { data: detail(), isLoading: false, error: null }
    h.buys = { data: purchases({ has_dates: false, items: [], kpis: { items: 3, late_items: null, late_amount: null, on_time_pct: null, pr_stuck: null, lead_days: null } }), isLoading: false, error: null }
    view()
    expect(screen.getByText('ไฟล์นี้ไม่มีวันส่งของ: นำเข้า Material Progress เพื่อดูวันที่')).toBeInTheDocument()
    expect(screen.queryByText('H-beam')).toBeNull()
  })
})
