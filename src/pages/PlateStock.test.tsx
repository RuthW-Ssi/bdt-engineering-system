import { vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PlateStock } from './PlateStock'
import { getPlate, getPlates, withdrawPlate } from '../api/pp-plates'

vi.mock('../api/pp-plates', () => ({ getPlates: vi.fn(), getPlate: vi.fn(), withdrawPlate: vi.fn(), restorePlate: vi.fn(), importPlates: vi.fn(), downloadPlateTemplate: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
const perms = { update: true }
vi.mock('../hooks/usePermission', () => ({ usePermission: (_m: string, a: string) => (a === 'update' ? perms.update : true) }))

const plate = { id: 7, source_plate_no: 'SC-1', source_type: 'MILL_PLATE', grade: 'SS400', thick_mm: 12, width_mm: 2438, length_mm: 6096, weight_kg: 1400, heat_no: 'H1', coil_no: null, production_lot: null, mill_cert_no: null, supplier: null, grn_ref: null, location: 'WH/Plate', status: 'AVAILABLE', parent_plate_id: null, source_co_id: null, remark: null }
function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(<QueryClientProvider client={qc}><PlateStock /></QueryClientProvider>)
}
beforeEach(() => {
  vi.clearAllMocks(); perms.update = true
  vi.mocked(getPlates).mockResolvedValue({ items: [plate as never], total: 1, page: 1, page_size: 50 })
  vi.mocked(getPlate).mockResolvedValue({ ...plate, parent_plate: { id: 3, code: 'BP-000003', source_plate_no: 'P0' }, child_plates: [{ id: 9, code: 'BP-000009', length_mm: 1000, width_mm: 500, status: 'AVAILABLE' }], cutting_order: null, import: null, history: [{ id: 1, field: 'status', old_value: null, new_value: 'AVAILABLE (import 1)', changed_at: '2026-12-16T01:00:00Z', changed_by: { id: 1, login: 'admin', name: 'Admin' } }] } as never)
})

it('lists plates and passes filters to the API', async () => {
  setup()
  await screen.findByText('SC-1')
  fireEvent.change(screen.getByLabelText('grade'), { target: { value: 'SM490' } })
  await waitFor(() => expect(getPlates).toHaveBeenLastCalledWith(expect.objectContaining({ grade: 'SM490', page: 1 })))
})

it('drawer shows lineage and withdraw requires a reason', async () => {
  vi.mocked(withdrawPlate).mockResolvedValue(plate as never)
  setup()
  fireEvent.click(await screen.findByTestId('plate-row'))
  await screen.findByText(/BP-000003/)
  expect(screen.getByText(/BP-000009/)).toBeTruthy()
  fireEvent.click(screen.getByText(/Withdraw/))
  const ok = screen.getByText('ยืนยัน') as HTMLButtonElement
  expect(ok.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('reason'), { target: { value: 'damaged' } })
  fireEvent.click(ok)
  await waitFor(() => expect(withdrawPlate).toHaveBeenCalledWith(7, 'damaged'))
})

it('hides withdraw without update permission', async () => {
  perms.update = false
  setup()
  fireEvent.click(await screen.findByTestId('plate-row'))
  await screen.findByText(/BP-000003/)
  expect(screen.queryByText(/Withdraw/)).toBeNull()
})
