import { vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { ProjectCostDetail, ProjectVersions } from '../../api/costs'
import { D3CostControl } from './D3CostControl'

const h = vi.hoisted(() => ({ cost: { data: undefined as unknown, isLoading: false, error: null as unknown }, ver: { data: undefined as unknown, isLoading: false, error: null as unknown } }))
vi.mock('../../hooks/useCosts', () => ({ useProjectCost: () => h.cost, useProjectVersions: () => h.ver }))

// known_cost (accounting, else PO) deliberately differs from the V4 total (accounting only).
const detail = {
  project: { id: 1, project_code: '0X225', name: 'x', state: 'ACTIVE' },
  summary: { known_cost: 11729400.64, coverage: { complete: false, actual_periods: ['2026-11'], budget_elements: 4, budget_actual_elements: 1, budget_purchase_only_elements: 3 } },
  by_element: [],
} as unknown as ProjectCostDetail
const versions = {
  v1: { status: 'FROZEN' }, plan_loss_pct: 8,
  totals: { v1: 23597094.45, v3: 23000000, v4: 4567890.12, v4_minus_v1: null, v3_minus_v1: -597094.45, budget_used_pct: null, split_explained: null, unreconciled: null },
  by_element: [], plate: null,
} as unknown as ProjectVersions

describe('D3CostControl', () => {
  it('known-cost KPI is not labelled V4 and differs from the V4 bridge row', () => {
    h.cost = { data: detail, isLoading: false, error: null }
    h.ver = { data: versions, isLoading: false, error: null }
    render(<MemoryRouter><D3CostControl project="0X225" /></MemoryRouter>)
    const kpi = screen.getByText('ต้นทุนที่ทราบ')
    expect(kpi.textContent).not.toMatch(/V4/)
    expect(kpi.parentElement!.textContent).toContain('11,729,401')
    const bridge = screen.getByRole('list', { name: 'ขั้นของสะพาน V1 ถึง V4' })
    const v4Row = within(bridge).getByText('V4 ต้นทุนจริง (บัญชี)').closest('li')!
    expect(v4Row.textContent).toContain('4,567,890')
    expect(v4Row.textContent).not.toContain('11,729,401')
    expect(screen.queryByText('V4 ต้นทุนที่ทราบ')).toBeNull()
  })
})
