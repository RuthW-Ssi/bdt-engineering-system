import { vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { CostRate } from '../../api/costs'
import { RatesPanel } from './RatesPanel'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../../hooks/usePermission', () => ({ usePermission: () => true }))
const h = vi.hoisted(() => ({ data: [] as unknown[] }))
vi.mock('../../hooks/useCosts', () => ({
  useCostRates: () => ({ data: h.data, isLoading: false, isError: false }),
  useImportRates: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useApproveRate: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))

const rate = (o: Partial<CostRate>): CostRate => ({
  id: 1, rate_code: 'R001', version: 1, product_type: 'งานเหล็ก', process: 'Cut', workcenter: null, rate_type: 'THB/kg', uom: 'THB/kg',
  value: 1.5, basis: 'ACTUAL', source_period: null, source_ref: null, sample_size: null, file_version: null,
  effective_from: '2026-12-16', effective_to: null, status: 'APPROVED', change_note: null, approved_at: null, create_date: '2026-12-16', ...o,
})

describe('RatesPanel', () => {
  it('ASSUMPTION basis shows the amber "สมมติฐาน" badge', () => {
    h.data = [rate({ id: 2, rate_code: 'R002', basis: 'ASSUMPTION', status: 'DRAFT' })]
    render(<RatesPanel />)
    const b = screen.getByText('สมมติฐาน')
    expect(b).toBeInTheDocument()
    expect(b).toHaveStyle({ color: '#A15C00' })
  })

  it('main rows hold only the latest version per rate_code; older ones expand on demand', () => {
    h.data = [
      rate({ id: 12, rate_code: 'R001', version: 2, value: 2.5, status: 'DRAFT' }),
      rate({ id: 11, rate_code: 'R001', version: 1, value: 1.5, status: 'APPROVED' }),
      rate({ id: 21, rate_code: 'R002', version: 1, value: 9 }),
    ]
    render(<RatesPanel />)
    expect(screen.getByText('v2')).toBeInTheDocument()
    expect(screen.getAllByText('v1')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /เวอร์ชันเก่า 1 รายการ/ }))
    expect(screen.getAllByText('v1')).toHaveLength(2)
  })

  it('Approve button only on DRAFT rows', () => {
    h.data = [
      rate({ id: 1, rate_code: 'R001', status: 'APPROVED' }),
      rate({ id: 2, rate_code: 'R002', status: 'DRAFT' }),
      rate({ id: 3, rate_code: 'R003', status: 'RETIRED' }),
    ]
    render(<RatesPanel />)
    expect(screen.getAllByRole('button', { name: /อนุมัติ R/ })).toHaveLength(1)
    const row = screen.getByText('R002').closest('tr')!
    expect(within(row).getByRole('button', { name: /อนุมัติ R002/ })).toBeInTheDocument()
  })

  it('Approve button only on the highest version when several are DRAFT', () => {
    h.data = [
      rate({ id: 13, rate_code: 'R001', version: 3, status: 'DRAFT' }),
      rate({ id: 12, rate_code: 'R001', version: 2, status: 'DRAFT' }),
    ]
    render(<RatesPanel />)
    fireEvent.click(screen.getByRole('button', { name: /เวอร์ชันเก่า 1 รายการ/ }))
    expect(screen.getByRole('button', { name: 'อนุมัติ R001 v3' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'อนุมัติ R001 v2' })).toBeNull()
  })
})
