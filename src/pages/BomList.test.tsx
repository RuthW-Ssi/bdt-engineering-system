import { vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { BomList } from './BomList'

// Pre-shop on the BOM page (2026-11-23): read-only, tagged, edited from Upload BOM → Pre-shop.
const navigate = vi.fn()
vi.mock('react-router-dom', async (orig) => ({ ...(await orig<typeof import('react-router-dom')>()), useNavigate: () => navigate }))

const item = {
  id: 94, project_id: 43, zone_id: 80, sub_zone_id: null, status: 'complete', upload_mode: 'combined', revision: 2, source: 'PRE_SHOP',
  doc_count: 0, uploaded_at: '2026-11-23T03:00:00Z', zone: { id: 80, code: 'Z02', label: 'Pre-shop test' }, sub_zone: null,
  uploader: { id: 1, name: 'Admin' }, assembly_count: 2, part_count: 2, total_weight_kg: null, upload_no: 2,
}
const cur = vi.hoisted(() => ({ item: null as unknown as Record<string, unknown>, nc: null as unknown, orphans: [] as unknown[] }))
vi.mock('../hooks/useBomDispatches', () => ({
  useDispatches: () => ({ data: { items: [cur.item] }, isLoading: false, isError: false, refetch: vi.fn() }),
  useDispatchDetail: () => ({ data: { ...cur.item, nc_status: cur.nc, assemblies: [], orphan_parts: cur.orphans, doc_revisions: [] }, isLoading: false }),
  usePreviewNc: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSaveNc: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
beforeEach(() => { cur.item = item; cur.nc = null; cur.orphans = [] })
vi.mock('../hooks/usePaint', () => ({ usePaintConfig: () => ({ data: undefined, isLoading: false }) }))
vi.mock('../hooks/useProjectZones', () => ({ useProjectZones: () => ({ data: [{ id: 80, code: 'Z02', label: 'Pre-shop test' }] }) }))
vi.mock('../hooks/useSubZones', () => ({ useSubZones: () => ({ data: [] }) }))
vi.mock('../hooks/useProjectSelection', () => ({
  useProjectSelection: () => ({ activeProject: { id: 43, project_code: 'TEST-PS', name: 'Test' }, projects: [{ id: 43, project_code: 'TEST-PS', name: 'Test' }], selectProject: vi.fn() }),
}))
vi.mock('../hooks/usePermission', () => ({ usePermission: () => true }))

describe('BomList — pre-shop dispatch', () => {
  it('tags it as pre-shop, hides Paint; Update BOM opens the pre-shop editor', () => {
    render(<MemoryRouter><BomList /></MemoryRouter>)
    expect(screen.getAllByText('Pre-shop rev 2').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Paint' })).toBeNull()
    // a zone with any BOM (pre-shop or full shop) is edited, never uploaded again from here (2026-11-24, Tao)
    expect(screen.queryByRole('button', { name: /Upload BOM/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Edit pre-shop/ })).toBeNull() // one Update BOM button for every zone with a BOM (Tao)
    fireEvent.click(screen.getByRole('button', { name: /Update BOM/ }))
    expect(navigate).toHaveBeenCalledWith('/bom/upload?project_id=43&zone_id=80&type=preshop&update=1')
  })

  it('opened with the Paint tab asked for, a pre-shop falls back to Tree', () => {
    render(<MemoryRouter initialEntries={[{ pathname: '/bom', state: { selectDispatch: 94, tab: 'paint' } }]}><BomList /></MemoryRouter>)
    expect(screen.getByRole('button', { name: 'Tree' })).toHaveStyle({ fontWeight: '600' })
  })

  it('shows the stored NC1 file count of an upload, a dash when 0', () => {
    cur.item = { ...item, nc_file_count: 5 }
    const { unmount } = render(<MemoryRouter><BomList /></MemoryRouter>)
    expect(screen.getAllByText(/NC1 files 5/).length).toBeGreaterThan(0)
    unmount()
    cur.item = { ...item, nc_file_count: 0 }
    render(<MemoryRouter><BomList /></MemoryRouter>)
    expect(screen.getAllByText(/NC1 files –/).length).toBeGreaterThan(0)
  })
})

describe('BomList — NC status chip (2026-12-10)', () => {
  const full = { ...item, source: 'BOM_UPLOAD', revision: 1 }
  const status = { need: 81, have: 76, missing: ['P1', 'P2'], carried: [{ mark: 'P3', dispatch_id: 7, upload_label: 'v.1' }], filled: [] }

  it('shows NC have / need next to the part count; click opens the status with an Upload NC button', () => {
    cur.item = full; cur.nc = status
    render(<MemoryRouter><BomList /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'NC 76 / 81' }))
    expect(screen.getByText('Parts without NC (2)')).toBeInTheDocument()
    expect(screen.getByText('NC from previous version (1)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Upload NC' }))
    expect(screen.getByRole('dialog', { name: 'Upload NC' })).toBeInTheDocument()
  })

  it('no chip for a pre-shop (nc_status null)', () => {
    render(<MemoryRouter><BomList /></MemoryRouter>)
    expect(screen.queryByRole('button', { name: /^NC \d/ })).toBeNull()
  })
})

describe('BomList — Manual part marker (2026-12-10)', () => {
  const part = (id: number, part_mark: string, manual_entry: unknown) => ({ id, part_mark, description: null, profile: 'PL10', grade: null, length_mm: 1200, part_qty: 2, unit_weight_kg: 1.5, match_status: null, manual_entry })
  it('a manually entered part shows a Manual chip with who, when and each change; other parts have none', () => {
    cur.item = { ...item, source: 'BOM_UPLOAD', revision: 1 }
    cur.orphans = [
      part(1, 'p10', { by: { id: 1, name: 'Tao' }, at: '2026-12-10T03:05:00Z', changes: [{ field: 'length_mm', old: null, new: 1200 }, { field: 'profile', old: 'PL8', new: 'PL10' }] }),
      part(2, 'p11', null),
    ]
    render(<MemoryRouter><BomList /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Parts' }))
    expect(screen.getAllByText('Manual')).toHaveLength(1)
    fireEvent.mouseEnter(screen.getByLabelText('Manual part p10'))
    const tip = screen.getByRole('tooltip')
    expect(tip).toHaveTextContent('Entered by Tao · 10 Dec 2026, 10:05')
    expect(tip).toHaveTextContent('Length: — → 1200')
    expect(tip).toHaveTextContent('Profile: PL8 → PL10')
  })
})
