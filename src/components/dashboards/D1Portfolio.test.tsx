import { vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { Portfolio } from '../../api/costDashboards'
import { D1Portfolio } from './D1Portfolio'

const h = vi.hoisted(() => ({ q: { data: undefined as unknown, isLoading: false, error: null as unknown } }))
vi.mock('../../hooks/useCostDashboards', () => ({ usePortfolio: () => h.q }))

const sched = { state: 'na' as const, text: 'รอแผน baseline' }
const data: Portfolio = {
  month: '2026-11', months: ['2026-11'],
  kpis: { projects_with_budget: 1, contract_value: 25250000, budget_margin: 1652905.55, budget_margin_pct: 6.55, forecast_margin: null, used_pct: 49.71, work_pct: null, gap_pts: null, schedule: null, output_kg: 89088.1, thb_per_kg: 10.93, yields: [{ project_code: '0X225', yield_pct: 78.4 }], data_score_pct: 57.78 },
  projects: [
    { project_code: '0X225', name: 'โดนัท', contract_value: 25250000, budget_cost: 23597094.45, budget_margin: 1652905.55, budget_margin_pct: 6.55, known_cost: 11729400.64, used_pct: 49.71, work_pct: null, gap_pts: null, yield_pct: 78.4, data_score_pct: 75, coverage_complete: false, lights: { cost: { state: 'na', text: 'ยังไม่ได้กรอกความคืบหน้า' }, schedule: sched, data: { state: 'warn', text: 'บางส่วน' } } },
    { project_code: '0X224', name: 'Celestica', contract_value: 0, budget_cost: null, budget_margin: null, budget_margin_pct: null, known_cost: 1365695.17, used_pct: null, work_pct: null, gap_pts: null, yield_pct: null, data_score_pct: 58.33, coverage_complete: false, lights: { cost: { state: 'na', text: 'ไม่มีงบ' }, schedule: sched, data: { state: 'bad', text: 'ข้อมูลไม่ครบ' } } },
  ],
  alerts: [{ level: 'bad', project_code: '0X224', code: 'NO_BUDGET', message: 'ยังไม่มีงบ' }],
}
const view = () => render(<MemoryRouter><D1Portfolio /></MemoryRouter>)

describe('D1Portfolio', () => {
  it('forecast margin and schedule KPIs are "–" with their captions', () => {
    h.q = { data, isLoading: false, error: null }
    view()
    expect(screen.getByText('รอยอดผูกพัน PO จาก Odoo (2027)')).toBeInTheDocument()
    expect(screen.getByText('SPI รอแผน baseline')).toBeInTheDocument()
    const card = screen.getByText('กำไรคาดการณ์เมื่อจบงาน').closest('div')!
    expect(card.textContent).toContain('–')
  })

  it('no-budget project shows "–" margin with chip "ไม่มีงบ"; null work stays "–"', () => {
    h.q = { data, isLoading: false, error: null }
    view()
    const row = screen.getByRole('link', { name: '0X224' }).closest('tr')!
    const cells = row.querySelectorAll('td')
    expect(cells[0].textContent).toBe('–') // contract 0 is not shown as 0
    expect(cells[1].textContent).toContain('ไม่มีงบ')
    expect(cells[2].textContent).toBe('– / –')
    expect(screen.getAllByText('ไม่มีงบ').length).toBeGreaterThan(1)
    expect(screen.getByText('ยังไม่ได้กรอกความคืบหน้า', { selector: 'span' })).toBeInTheDocument()
  })

  it('alerts carry a text level', () => {
    h.q = { data, isLoading: false, error: null }
    view()
    expect(screen.getByText('เร่งด่วน')).toBeInTheDocument()
    expect(screen.getByText('ยังไม่มีงบ')).toBeInTheDocument()
  })
})
