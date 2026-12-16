import { vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { Completeness } from '../../api/costDashboards'
import { D8Completeness } from './D8Completeness'

const h = vi.hoisted(() => ({ q: { data: undefined as unknown, isLoading: false, error: null as unknown } }))
vi.mock('../../hooks/useCostDashboards', () => ({ useCompleteness: () => h.q }))

const cell = (state: 'ok' | 'warn' | 'bad' | 'na', text = '') => ({ state, text })
const data: Completeness = {
  month: '2026-11', months: ['2026-10', '2026-11'],
  kpis: { rates_approved: 0, rates_total: 56, actual_months: 1, expected_months: 11, import_warnings: 3 },
  projects: [
    { project_code: '0X225', name: 'โดนัท', score_pct: 75, cells: { budget: cell('ok', 'ตรึง V1'), actual: cell('ok'), purchase: cell('warn', 'มีคำเตือน 3 รายการ'), output: cell('ok'), usage: cell('ok', '90%'), labour_employee: cell('bad') }, coverage: { budget_elements: 10, budget_actual_elements: 0, budget_purchase_only_elements: 3, missing: [] } },
    { project_code: '0X230', name: 'กอล์ฟ', score_pct: 40, cells: { budget: cell('bad'), actual: cell('ok'), purchase: cell('bad'), output: cell('ok'), usage: cell('na'), labour_employee: cell('bad') }, coverage: { budget_elements: 0, budget_actual_elements: 0, budget_purchase_only_elements: 0, missing: [] } },
  ],
  by_month: [{ period: '2026-10', actual: 0, output: 5000 }, { period: '2026-11', actual: 740268, output: 9952.5 }],
  issues: [{ batch_id: 7, kind: 'PURCHASE', file_name: 'MP 0X225.xlsx', message: 'ยอด header ไม่ตรง' }],
}
const view = () => render(<MemoryRouter><D8Completeness /></MemoryRouter>)

describe('D8Completeness', () => {
  it('renders score, na as "ไม่ใช้", KPI a/b and the issue row with owner "–"', () => {
    h.q = { data, isLoading: false, error: null }
    view()
    expect(screen.getByText('75.00%')).toBeInTheDocument()
    expect(screen.getByText('40.00%')).toBeInTheDocument()
    expect(screen.getByText('ไม่ใช้')).toBeInTheDocument()
    expect(screen.getByText('0 จาก 56')).toBeInTheDocument()
    expect(screen.getByText('1 จาก 11')).toBeInTheDocument()
    expect(screen.getByText('0 จาก 10')).toBeInTheDocument()
    expect(screen.getByText('มีคำเตือน 3 รายการ')).toBeInTheDocument()
    expect(screen.getByText('ยอด header ไม่ตรง').closest('tr')!.querySelectorAll('td')[2].textContent).toBe('–')
  })

  it('shows loading and error states', () => {
    h.q = { data: undefined, isLoading: true, error: null }
    const a = view()
    expect(screen.getByRole('status')).toBeInTheDocument()
    a.unmount()
    h.q = { data: undefined, isLoading: false, error: new Error('x') }
    view()
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })
})
