import { vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ProjectVersions, VersionElementRow } from '../../api/costs'
import { VersionsSection } from './VersionsSection'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('../../hooks/usePermission', () => ({ usePermission: () => true }))
const h = vi.hoisted(() => ({ data: null as unknown, freeze: vi.fn(), unfreeze: vi.fn() }))
vi.mock('../../hooks/useCosts', () => ({
  useProjectVersions: () => ({ data: h.data, isLoading: false, isError: false }),
  useFreezeV1: () => ({ mutateAsync: h.freeze, isPending: false }),
  useUnfreezeV1: () => ({ mutateAsync: h.unfreeze, isPending: false }),
}))

const el = (o: Partial<VersionElementRow>): VersionElementRow => ({
  element_id: 1, code: 'MAT-STL', name: 'เหล็ก', category: 'MATERIAL',
  v1: 1000, v1_qty: null, v1_uom: null, v1_unit_price: null, v3: 1000, v3_qty: null, v3_source: 'V1',
  v4: 100, v4_qty: null, v4_unit_price: null, var_total: -900, var_price: null, var_design_qty: null, var_usage: null,
  split: 'AMOUNT_ONLY', flags: [], ...o,
})
const make = (status: 'FROZEN' | 'OPEN' | 'NONE', rows: VersionElementRow[], plate: ProjectVersions['plate'] = null): ProjectVersions => ({
  project: { id: 1, project_code: 'X', name: 'x', state: 'ACTIVE' },
  v1: { status, batch_id: status === 'NONE' ? null : 7, pin_lost: false, total_amount: 1000, frozen_at: status === 'FROZEN' ? '2026-12-01T00:00:00Z' : null, frozen_by: 1, note: null, history: [] },
  plan_loss_pct: 8,
  totals: { v1: status === 'NONE' ? null : 1000, v3: status === 'NONE' ? null : 1000, v4: 100, v4_minus_v1: status === 'NONE' ? null : -900, v3_minus_v1: null, budget_used_pct: 10, split_explained: 0, unreconciled: -900 },
  by_element: rows, plate, by_zone: [],
})

beforeEach(() => { h.freeze.mockReset(); h.unfreeze.mockReset() })

describe('VersionsSection', () => {
  it('shows "–" for null split parts and 0 stays 0', () => {
    h.data = make('OPEN', [el({ split: 'FULL', var_price: 0, var_design_qty: null, var_usage: 50, var_total: 50 })])
    render(<VersionsSection code="X" />)
    const cells = screen.getByText('MAT-STL').closest('tr')!.querySelectorAll('td')
    // columns: element, V1, V3, V4, V4-V1, ราคา, ปริมาณออกแบบ, การใช้, ยังไม่กระทบ
    expect(cells[5].textContent).toBe('0')
    expect(cells[6].textContent).toBe('–')
    expect(cells[7].textContent).toBe('+50')
  })

  it('tags an element that has actual cost but no budget', () => {
    h.data = make('OPEN', [el({ code: 'LAB-DIR', name: 'แรงงาน', v1: null, v3: null, var_total: null, flags: ['NO_BUDGET'] })])
    render(<VersionsSection code="X" />)
    expect(screen.getByText('ไม่มีงบ')).toBeInTheDocument()
  })

  it('tags plate V3 = V1 when there is no BOM quantity', () => {
    h.data = make('OPEN', [el({ code: 'MAT-PLT', v3_source: 'V1' })])
    render(<VersionsSection code="X" />)
    expect(screen.getByText('V3 = V1 (ไม่มีปริมาณ)')).toBeInTheDocument()
  })

  it('status NONE: chip "ไม่มีงบ", no Freeze button', () => {
    h.data = make('NONE', [])
    render(<VersionsSection code="X" />)
    expect(screen.getByText('V1 ไม่มีงบ')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /ตรึง V1/ })).toBeNull()
  })

  it('OPEN: freeze needs no reason; FROZEN: unfreeze disabled until a reason is typed', () => {
    h.data = make('OPEN', [])
    const { unmount } = render(<VersionsSection code="X" />)
    fireEvent.click(screen.getByRole('button', { name: /ตรึง V1/ }))
    expect(screen.getByRole('button', { name: 'ยืนยันตรึง V1' })).toBeEnabled()
    unmount()

    h.data = make('FROZEN', [])
    render(<VersionsSection code="X" />)
    expect(screen.getByText(/V1 ตรึงแล้ว/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /ยกเลิกการตรึง/ }))
    const confirm = screen.getByRole('button', { name: 'ยืนยันยกเลิกการตรึง' })
    expect(confirm).toBeDisabled()
    fireEvent.change(screen.getByLabelText('เหตุผล'), { target: { value: '   ' } })
    expect(confirm).toBeDisabled()
    fireEvent.change(screen.getByLabelText('เหตุผล'), { target: { value: 'ขอบเขตเปลี่ยน' } })
    expect(confirm).toBeEnabled()
  })

  it('positive "ยังไม่กระทบ" on a NO_BUDGET row is not neutral; footer no longer says it is not overspend', () => {
    h.data = make('OPEN', [el({ code: 'LAB-DIR', name: 'แรงงาน', v1: null, v3: null, v4: 325099, var_total: 325099, flags: ['NO_BUDGET'] })])
    render(<VersionsSection code="X" />)
    const cells = screen.getByText('LAB-DIR').closest('tr')!.querySelectorAll('td')
    expect(cells[8].textContent).toBe('+325,099')
    expect(cells[8]).not.toHaveStyle({ color: '#555' })
    expect(document.body.textContent).not.toContain('ไม่ใช่การใช้เกินงบ')
  })

  it('shows a warning when the pinned V1 was lost', () => {
    const d = make('OPEN', [])
    d.v1.pin_lost = true
    h.data = d
    render(<VersionsSection code="X" />)
    expect(screen.getByText(/งบที่ตรึงไว้ถูกยกเลิก/)).toBeInTheDocument()
  })
})
