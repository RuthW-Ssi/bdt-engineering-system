import { vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { PlateImportPanel } from './PlateImportPanel'
import { importPlates } from '../../api/pp-plates'

vi.mock('../../api/pp-plates', () => ({ importPlates: vi.fn(), downloadPlateTemplate: vi.fn() }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
const perms = { create: true }
vi.mock('../../hooks/usePermission', () => ({ usePermission: (_m: string, a: string) => a === 'create' && perms.create }))

const base = { ok: true, import_id: null, row_count: 2, created_count: 2, updated_count: 0, skipped_count: 0, unchanged_count: 0, warnings: [], preview: [] }
function setup() {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  return render(<QueryClientProvider client={qc}><PlateImportPanel /></QueryClientProvider>)
}
const pick = () => fireEvent.change(screen.getByTestId('plate-file'), { target: { files: [new File(['x'], 'p.xlsx')] } })

beforeEach(() => { vi.clearAllMocks(); perms.create = true })

it('dry run with errors shows row errors and no commit button', async () => {
  vi.mocked(importPlates).mockResolvedValue({ ...base, dry_run: true, errors: [{ row: 3, message: 'grade required' }] })
  setup(); pick()
  await screen.findByText(/แถว 3: grade required/)
  expect(importPlates).toHaveBeenCalledWith(expect.any(File), true)
  expect(screen.queryByText('ยืนยันนำเข้า')).toBeNull()
})

it('clean dry run then commit calls import with dry_run false', async () => {
  vi.mocked(importPlates).mockResolvedValueOnce({ ...base, dry_run: true, errors: [] }).mockResolvedValueOnce({ ...base, dry_run: false, errors: [] })
  setup(); pick()
  fireEvent.click(await screen.findByText('ยืนยันนำเข้า'))
  await waitFor(() => expect(importPlates).toHaveBeenLastCalledWith(expect.any(File), false))
})

it('hides upload without create permission', () => {
  perms.create = false
  setup()
  expect(screen.queryByText(/เลือกไฟล์/)).toBeNull()
  expect(screen.getByText('Template')).toBeTruthy()
})
