import { vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { Production } from '../../api/costDashboards'
import { D5Production } from './D5Production'

const h = vi.hoisted(() => ({ q: { data: undefined as unknown, isLoading: false, error: null as unknown } }))
vi.mock('../../hooks/useCostDashboards', () => ({ useProduction: () => h.q }))

const conv = (total: number) => ({ labour: total / 2, machine: total / 2, overhead: 0, total })
const trend = (period: string, thb: number | null) => ({ period, kg_by_process: {}, output_kg: 0, conversion_total: 0, thb_per_kg: thb, thb_per_kg_parts: thb == null ? null : { labour: thb * 0.6, machine: thb * 0.3, overhead: thb * 0.1 } })
const data: Production = {
  month: '2026-11', prev_month: '2026-10', months: ['2026-10', '2026-11'], processes: ['cnc cut', 'fit up & weld'],
  plant: { output_kg: 89088.1, output_kg_prev: null, conversion: conv(973538.91), thb_per_kg: 10.93, thb_per_kg_prev: null, unallocated: 199926.62 },
  projects: [
    { project_code: '0X225', name: 'โดนัท', basis: 'cnc cut', kg_by_process: { 'cnc cut': 9952.5 }, basis_kg: 9952.5, conversion: conv(515343.74), thb_per_kg: 51.78, thb_per_kg_parts: { labour: 32.67, machine: 19.12, overhead: 0 }, yield: { plates: 46, yield_pct: 78.4, plan_yield_pct: 92, gap_pts: 13.6, variance_kg: 8931, variance_thb: 209500 } },
    { project_code: '0X230', name: 'กอล์ฟ', basis: null, kg_by_process: {}, basis_kg: 0, conversion: conv(0), thb_per_kg: null, thb_per_kg_parts: null, yield: null },
  ],
  trend: [trend('2026-10', null), trend('2026-11', 10.93)],
}
const view = () => render(<MemoryRouter><D5Production /></MemoryRouter>)

describe('D5Production', () => {
  it('shows months-with-cost caption, the monthly-data caption and "–" for null THB/kg', () => {
    h.q = { data, isLoading: false, error: null }
    view()
    expect(screen.getByText(/มีต้นทุนเฉพาะ พ\.ย\. 26/)).toBeInTheDocument()
    expect(screen.getByText('ข้อมูลรายเดือน — รายวันรอบถัดไป')).toBeInTheDocument()
    const row = screen.getByText('0X230').closest('tr')!
    const cells = row.querySelectorAll('td')
    expect(cells[cells.length - 1].textContent).toBe('–')
    expect(screen.getByText('51.78')).toBeInTheDocument()
    expect(screen.getAllByText('ไม่มีข้อมูลเดือนก่อนเทียบ')).toHaveLength(2)
  })

  it('monthly cost panel stacks parts; a month without cost draws no bar', () => {
    h.q = { data, isLoading: false, error: null }
    view()
    const svg = screen.getByRole('img', { name: 'ต้นทุนแปรสภาพต่อกิโล รายเดือน' })
    expect(svg.querySelectorAll('rect')).toHaveLength(3) // Nov only: labour + machine + overhead
    expect(svg.textContent).toContain('พ.ย. 26')
    expect(screen.getAllByText('ค่าแรง').length).toBeGreaterThan(0)
  })

  it('yield card names the gap with text, not colour alone', () => {
    h.q = { data, isLoading: false, error: null }
    view()
    expect(screen.getByText('ต่ำกว่าแผน 13.60 จุด')).toBeInTheDocument()
  })

  it('error state', () => {
    h.q = { data: undefined, isLoading: false, error: new Error('x') }
    view()
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })
})
