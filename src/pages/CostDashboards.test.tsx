import { vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { CostDashboards } from './CostDashboards'

vi.mock('../hooks/useCosts', () => ({
  useProjectCosts: () => ({ data: [{ project_code: '0X224', name: 'A', budget_cost: 0 }, { project_code: '0X225', name: 'B', budget_cost: 100 }] }),
}))
vi.mock('../hooks/useCostDashboards', () => ({
  usePortfolio: () => ({ data: { months: ['2026-10', '2026-11'], month: '2026-11' } }),
  useProduction: () => ({ data: undefined }),
  useCompleteness: () => ({ data: undefined }),
}))
vi.mock('../components/dashboards/D1Portfolio', () => ({ D1Portfolio: () => <div>BOARD-D1</div> }))
vi.mock('../components/dashboards/D3CostControl', () => ({ D3CostControl: ({ project }: { project?: string }) => <div>BOARD-D3 {project}</div> }))
vi.mock('../components/dashboards/D4Material', () => ({ D4Material: () => <div>BOARD-D4</div> }))
vi.mock('../components/dashboards/D5Production', () => ({ D5Production: () => <div>BOARD-D5</div> }))
vi.mock('../components/dashboards/D8Completeness', () => ({ D8Completeness: () => <div>BOARD-D8</div> }))

const Loc = () => { const l = useLocation(); return <div data-testid="loc">{l.pathname + l.search}</div> }
const view = (url: string) => render(
  <MemoryRouter initialEntries={[url]}>
    <Routes><Route path="/dashboards/:board" element={<CostDashboards />} /></Routes>
    <Loc />
  </MemoryRouter>,
)

describe('CostDashboards shell', () => {
  it('D2, D6 and D7 tabs are disabled and name the missing data', () => {
    view('/dashboards/d1')
    for (const code of ['D2', 'D6', 'D7']) {
      const tab = screen.getByRole('button', { name: new RegExp(`^${code}`) })
      expect(tab).toBeDisabled()
      expect(tab.getAttribute('title')).toMatch(/\S/)
    }
    expect(screen.getByRole('link', { name: 'D1' })).toHaveAttribute('aria-current', 'page')
    expect(screen.getByText('BOARD-D1')).toBeInTheDocument()
  })

  it('unknown or disabled board falls back to d1', () => {
    view('/dashboards/zzz')
    expect(screen.getByTestId('loc').textContent).toBe('/dashboards/d1')
    expect(screen.getByText('BOARD-D1')).toBeInTheDocument()
  })

  it('month filter writes ?month= to the URL', () => {
    view('/dashboards/d1')
    fireEvent.change(screen.getByRole('combobox', { name: 'เดือน' }), { target: { value: '2026-10' } })
    expect(screen.getByTestId('loc').textContent).toBe('/dashboards/d1?month=2026-10')
  })

  it('project board defaults to the first project with a budget and writes ?project=', () => {
    view('/dashboards/d3')
    expect(screen.getByText('BOARD-D3 0X225')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox', { name: 'โครงการ' }), { target: { value: '0X224' } })
    expect(screen.getByTestId('loc').textContent).toBe('/dashboards/d3?project=0X224')
    expect(screen.getByText('BOARD-D3 0X224')).toBeInTheDocument()
  })
})
