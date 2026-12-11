import { vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { BomList } from './BomList'

// Pre-shop on the BOM page (2026-11-23): read-only, tagged, edited from Upload BOM → Pre-shop.
const navigate = vi.fn()
vi.mock('react-router-dom', async (orig) => ({ ...(await orig<typeof import('react-router-dom')>()), useNavigate: () => navigate }))

let ncCount = 0 // read lazily by the mock below
const item = {
  id: 94, project_id: 43, zone_id: 80, sub_zone_id: null, status: 'complete', upload_mode: 'combined', revision: 2, source: 'PRE_SHOP',
  doc_count: 0, uploaded_at: '2026-11-23T03:00:00Z', zone: { id: 80, code: 'Z02', label: 'Pre-shop test' }, sub_zone: null,
  uploader: { id: 1, name: 'Admin' }, assembly_count: 2, part_count: 2, total_weight_kg: null, upload_no: 2,
}
vi.mock('../hooks/useBomDispatches', () => ({
  useDispatches: () => ({ data: { items: [{ ...item, nc_file_count: ncCount }] }, isLoading: false, isError: false, refetch: vi.fn() }),
  useDispatchDetail: () => ({ data: { ...item, assemblies: [], orphan_parts: [], doc_revisions: [] }, isLoading: false }),
}))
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
    ncCount = 5
    const { unmount } = render(<MemoryRouter><BomList /></MemoryRouter>)
    expect(screen.getAllByText(/NC1 files 5/).length).toBeGreaterThan(0)
    unmount()
    ncCount = 0
    render(<MemoryRouter><BomList /></MemoryRouter>)
    expect(screen.getAllByText(/NC1 files –/).length).toBeGreaterThan(0)
  })
})
