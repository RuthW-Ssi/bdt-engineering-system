import { cleanup as cleanupAll, configure, fireEvent, render as rtlRender, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, type AxiosResponse } from 'axios'
import { toast } from 'sonner'
import { vi } from 'vitest'
import { PlateTestPanel } from './PlateTestPanel'
import * as api from '../../api/cutting-plan-plate-test'
import * as cpApi from '../../api/cutting-plan'
import { apiClient } from '../../api/client'
import { projectsApi } from '../../api/projects'
import { projectZonesApi } from '../../api/project-zones'
import type { PlatePart } from '../../api/cutting-plan-plate-test'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
// a busy machine renders slowly: findBy / waitFor wait up to 5 s (default 1 s), each test up to 30 s
configure({ asyncUtilTimeout: 5000 })

const part = (mark: string, grade: string | null, t: number, qty: number, holes: PlatePart['holes'] = []): PlatePart => ({
  mark, file: `${mark}.nc1`, grade, profile: `PL${t}`, thicknessMm: t, lengthMm: 320, widthMm: 145, qty, unitWeightKgM2: t * 7.85,
  areaM2: 0.0464, netAreaM2: 0.045, weightKg: 0.0464 * t * 7.85, cutLengthMm: 1206.46, holes, cutouts: 0, geometry: { outer: [], inner: [], holes: [] },
})
const RESULT = {
  files: 4,
  parts: [part('SP-2', 'HY370', 5, 24), part('SP-1', 'HY370', 12, 4, [{ diameterMm: 18, count: 2 }, { diameterMm: 22, count: 4 }]), part('SP-10', 'SM520', 16, 2)],
  groups: [
    { grade: 'HY370', thicknessMm: 5, parts: 1, pieces: 24, areaM2: 1.1136, weightKg: 43.7 },
    { grade: 'HY370', thicknessMm: 12, parts: 1, pieces: 4, areaM2: 0.1856, weightKg: 17.5 },
    { grade: 'SM520', thicknessMm: 16, parts: 1, pieces: 2, areaM2: 0.0928, weightKg: 19 },
  ],
  warnings: [{ file: 'broken.nc1', reason: 'No AK outline - the plate shape is missing' }],
}
const nc = (name: string) => new File(['ST'], name)
const drop = (files: File[]) => fireEvent.change(document.querySelector('input[type=file]')!, { target: { files } })

// the project / zone pickers and the BOM read use react-query (no retry, so a failed read shows at once)
const render = (ui: React.ReactElement) => rtlRender(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>)
// synthetic project and zones (CPP-D-12: no customer names)
const PROJECTS = [{ id: 7, project_code: 'TP-01', name: 'Test project' }]
const ZONES = [{ id: 70, code: 'Z05', label: 'Test zone 5', sub_zones: [] }, { id: 71, code: 'Z06', label: 'Test zone 6', sub_zones: [] }]
const pickZone = async (zoneId = 70) => {
  await screen.findByRole('option', { name: 'TP-01 · Test project' })
  if ((screen.getByLabelText('Project') as HTMLSelectElement).value !== '7') fireEvent.change(screen.getByLabelText('Project'), { target: { value: '7' } })
  await screen.findByRole('option', { name: /^Z05 · Test zone 5/ })
  fireEvent.change(screen.getByLabelText('Zone'), { target: { value: String(zoneId) } })
}

// layout C (Tao 2026-12-11): the warnings, Parts, Setup and each result group are folded until opened
const openWarnings = () => { const t = screen.queryByTestId('warnings-toggle'); if (t && t.getAttribute('aria-expanded') !== 'true') fireEvent.click(t) }
const warnings = () => { openWarnings(); return screen.getByTestId('plate-warnings') }
const openFold = (id: string) => { const b = within(screen.getByTestId(id)).getAllByRole('button')[0]; if (b.getAttribute('aria-expanded') !== 'true') fireEvent.click(b) }
const openParts = () => openFold('plate-parts-fold')
const openSetup = () => openFold('plate-setup-fold')
const isCleared = (tag: string) => screen.getByTestId(`group-steel-${tag}`).textContent === '-' // layout C: a group with no result shows "-" in its row
const openResult = (tag: string) => { const r = screen.getByTestId(`result-group-${tag}`); if (r.getAttribute('aria-expanded') !== 'true') fireEvent.click(r) }

const NO_STORED: api.PlateStoredNcResult = { files: 0, parts: [], groups: [], warnings: [], stored: { files: 0, missing: [] } }

// step 2 reads the Plate tab kerf table once (GET only); every test gets an empty table unless it sets one
beforeEach(() => {
  vi.spyOn(cpApi, 'getKerfs').mockResolvedValue([])
  vi.spyOn(projectsApi, 'listAll').mockResolvedValue(PROJECTS as never)
  vi.spyOn(projectZonesApi, 'list').mockResolvedValue(ZONES as never)
  vi.spyOn(api, 'getPlateUsedSizes').mockResolvedValue([]) // CPP-ST-043: no past Plate uploads unless a test sets some
  vi.spyOn(api, 'getPlateStoredNcZones').mockResolvedValue({ zone_ids: [] }) // CPP-D-90 c: no zone is tagged unless a test sets some
  vi.spyOn(api, 'getPlateStoredNc').mockResolvedValue(NO_STORED) // CPP-ST-047: no stored NC1 files unless a test sets some
  vi.spyOn(api, 'getPlateSpUploads').mockResolvedValue([]) // CPP-ST-034: no Smart Production upload for the zone unless a test sets some
})

describe('PlateTestPanel', { timeout: 30_000 }, () => {
  afterEach(() => { vi.restoreAllMocks(); vi.mocked(toast.error).mockClear() })

  it('starts empty: project and zone pickers, one drop zone (no Part List zone), the hint lines, no table', () => {
    render(<PlateTestPanel />)
    expect(screen.getByText('Each file becomes one row, grouped by grade and thickness.')).toBeTruthy()
    expect(screen.getByTestId('plate-bom-status').textContent).toBe('No zone picked: the NC1 quantities are used.')
    expect((screen.getByLabelText('Zone') as HTMLSelectElement).disabled).toBe(true)
    expect(document.querySelectorAll('input[type=file]')).toHaveLength(1)
    expect(screen.queryByText(/Part List/)).toBeNull()
    expect(screen.queryByTestId('plate-parts')).toBeNull()
  })

  it('one row per part, grouped by grade + thickness, and the left-out files named with their reason', async () => {
    const read = vi.spyOn(api, 'readPlateNc').mockResolvedValue(RESULT)
    render(<PlateTestPanel />)
    drop([nc('SP-1.nc1'), nc('SP-2.nc1'), nc('SP-10.nc1'), nc('broken.nc1'), nc('plan.dxf')])
    await screen.findByTestId('plate-parts')
    openParts()
    expect(read.mock.calls[0][0].map(f => f.name)).toEqual(['SP-1.nc1', 'SP-2.nc1', 'SP-10.nc1', 'broken.nc1'])

    const table = screen.getByTestId('plate-parts')
    expect(within(table).getAllByTestId(/^part-/)).toHaveLength(3)
    expect(within(table).getAllByTestId(/^group-/).map(g => g.textContent)).toEqual([
      'HY370 · 5 mm1 part · 24 pcs · 43.7 kg', 'HY370 · 12 mm1 part · 4 pcs · 17.5 kg', 'SM520 · 16 mm1 part · 2 pcs · 19.0 kg',
    ])
    // card header counts every dropped file, like the Files read tile (3 of 5)
    expect(within(table).getByText('5 files').parentElement!.textContent).toBe('5 files · 3 groups · 3 parts · 30 pcs')
    const px1 = screen.getByTestId('part-SP-1')
    expect(px1.textContent).toContain('145 × 320')
    expect(px1.textContent).toContain('Ø22 × 4 · Ø18 × 2')
    expect(px1.textContent).toContain('1,206')
    expect(within(px1).getAllByRole('cell')[6].textContent).toBe('4.37') // per-piece weight, 2 decimals

    const warn = warnings()
    expect(warn.textContent).toContain('Left out: 2 of 5 files')
    expect(warn.textContent).toContain('plan.dxf - Unsupported format .dxf (only .nc1, .nc accepted)')
    expect(warn.textContent).toContain('broken.nc1 - No AK outline - the plate shape is missing')
    expect(screen.getByTestId('plate-totals').textContent).toContain('3 of 5')
  })

  it('all files left out: warning only, no tiles or table, nothing sent when no file passed the drop zone', () => {
    const read = vi.spyOn(api, 'readPlateNc')
    render(<PlateTestPanel />)
    drop([nc('a.dxf'), new File([new Uint8Array(70 * 1024)], 'big.nc1'), new File([new Uint8Array(70 * 1024)], 'big.dxf')])
    expect(read).not.toHaveBeenCalled()
    const warn = warnings().textContent
    expect(warn).toContain('big.nc1 - File exceeds 16 KB (70 KB)')
    expect(warn).toContain('big.dxf - Unsupported format .dxf') // a wrong type keeps its own reason, even when big
    expect(screen.getByText('No plate parts read. Open the warnings above.')).toBeTruthy() // layout C: the warnings are folded
    expect(screen.queryByTestId('plate-totals')).toBeNull()
  })

  it('only non-plate NC files dropped: nothing listed, so "No plate files found." instead of "Open the warnings above."', async () => {
    vi.spyOn(api, 'readPlateNc').mockResolvedValue({ files: 0, parts: [], groups: [], warnings: [] })
    render(<PlateTestPanel />)
    drop([nc('angle.nc1'), nc('beam.nc1')])
    await waitFor(() => expect(screen.getByText('No plate files found.')).toBeTruthy())
    expect(screen.queryByText('No plate parts read. Open the warnings above.')).toBeNull()
    expect(screen.queryByTestId('plate-warnings')).toBeNull()
  })

  it('singular counts and a weight in t: 1 file · 1 group · 1 part, 1.25 t', async () => {
    vi.spyOn(api, 'readPlateNc').mockResolvedValue({
      files: 1, parts: [part('SP-1', 'HY370', 12, 4)], warnings: [],
      groups: [{ grade: 'HY370', thicknessMm: 12, parts: 1, pieces: 4, areaM2: 0.1856, weightKg: 1250 }],
    })
    render(<PlateTestPanel />)
    drop([nc('SP-1.nc1')])
    const table = await screen.findByTestId('plate-parts')
    expect(within(table).getByText('1 file').parentElement!.textContent).toBe('1 file · 1 group · 1 part · 4 pcs')
    expect(screen.getByTestId('group-HY370-12').textContent).toBe('HY370 · 12 mm1 part · 4 pcs · 1.25 t')
    expect(screen.getByTestId('plate-totals').textContent).toContain('1.25 t')
  })

  it('non-plate NC files (the server drops them) are not counted and not listed', async () => {
    // 4 NC files dropped, one is an angle: the server reads 3 and says nothing about the 4th
    vi.spyOn(api, 'readPlateNc').mockResolvedValue({ ...RESULT, files: 3, warnings: [] })
    render(<PlateTestPanel />)
    drop([nc('SP-1.nc1'), nc('SP-2.nc1'), nc('SP-10.nc1'), nc('angle.nc1')])
    const table = await screen.findByTestId('plate-parts')
    expect(screen.queryByTestId('plate-warnings')).toBeNull()
    expect(screen.getByTestId('plate-totals').textContent).toContain('3 of 3')
    expect(within(table).getByText('3 files').parentElement!.textContent).toBe('3 files · 3 groups · 3 parts · 30 pcs')
  })

  it('tooltips near the right edge open leftwards; the others keep the default', async () => {
    vi.spyOn(api, 'readPlateNc').mockResolvedValue(RESULT)
    render(<PlateTestPanel />)
    drop([nc('SP-1.nc1')])
    await screen.findByTestId('plate-parts')
    openParts()
    const tip = (label: string) => {
      fireEvent.mouseEnter(screen.getByLabelText(label))
      const el = screen.getByRole('tooltip')
      const out = { text: el.textContent, left: el.style.left, right: el.style.right }
      fireEvent.mouseLeave(screen.getByLabelText(label))
      return out
    }
    for (const label of ['About holes (mm)', 'About cut length (mm)', 'About area']) expect(tip(label)).toMatchObject({ left: 'auto', right: '0px' })
    expect(tip('About pcs')).toMatchObject({ left: '0px', right: '' })
    expect(tip('About area (m²)').text).toBe('Per piece: outline less cut-outs. Holes are not taken off.')
    expect(tip('About weight (kg)').text).toBe('Per piece. Holes are not taken off. The group line shows the total weight.')
    expect(tip('About weight').text).toContain('Plate area × NC1 unit weight')
  })

  it('a group with weightKg null (an overflowed total in JSON) and other missing numbers render "-" instead of crashing (QA r2)', async () => {
    const bad = { ...part('SP-UW', 'HY370', 5, 24, [{ diameterMm: 22, count: null as unknown as number }]), weightKg: null, areaM2: Infinity, cutLengthMm: NaN } as unknown as PlatePart
    vi.spyOn(api, 'readPlateNc').mockResolvedValue({
      files: 2, parts: [bad, part('SP-1', 'HY370', 12, 4)], warnings: [],
      groups: [
        { grade: 'HY370', thicknessMm: 5, parts: 1, pieces: 24, areaM2: null, weightKg: null },
        { grade: 'HY370', thicknessMm: 12, parts: 1, pieces: 4, areaM2: 0.1856, weightKg: 17.5 },
      ] as unknown as api.PlateParseResult['groups'],
    })
    render(<PlateTestPanel />)
    drop([nc('SP-UW.nc1'), nc('SP-1.nc1')])
    await screen.findByTestId('plate-parts')
    openParts()
    expect(screen.getByTestId('group-HY370-5').textContent).toBe('HY370 · 5 mm1 part · 24 pcs · -')
    expect(screen.getByTestId('group-HY370-12').textContent).toBe('HY370 · 12 mm1 part · 4 pcs · 17.5 kg')
    const cells = within(screen.getByTestId('part-SP-UW')).getAllByRole('cell').map(td => td.textContent)
    expect(cells.slice(5)).toEqual(['-', '-', '-', 'Ø22 × -']) // area, weight, cut length, holes
    // a total with one unknown value is unknown, not that value read as 0
    const tiles = within(screen.getByTestId('plate-totals')).getAllByText(/^(Weight|Area)$/).map(l => l.parentElement!.firstChild!.textContent)
    expect(tiles).toEqual(['-', '-'])
  })

  it('a 413 from the server: toast with the limits, the drop zone is ready again', async () => {
    vi.spyOn(api, 'readPlateNc').mockRejectedValue(new AxiosError('Payload Too Large', undefined, undefined, undefined, { status: 413, data: {} } as AxiosResponse))
    render(<PlateTestPanel />)
    drop([nc('SP-1.nc1')])
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Too many files or files too big: up to 500 files, 16 KB each.'))
    expect(screen.queryByTestId('plate-reading')).toBeNull()
  })

  it('CPP-ST-038: slots are listed apart from round holes, after the round holes of their diameter', async () => {
    vi.spyOn(api, 'readPlateNc').mockResolvedValue({
      ...RESULT, warnings: [],
      parts: [part('SYN-S', 'HY370', 6, 1, [{ diameterMm: 18, count: 1 }, { diameterMm: 26, count: 4 }, { diameterMm: 26, count: 2, slotMm: 29 }])],
      groups: [{ grade: 'HY370', thicknessMm: 6, parts: 1, pieces: 1, areaM2: 0.008, weightKg: 0.4 }],
    })
    render(<PlateTestPanel />)
    drop([nc('SYN-S.nc1')])
    await screen.findByTestId('plate-parts')
    expect(screen.getByTestId('part-SYN-S').textContent).toContain('Ø26 × 4 · Ø26 × 29 slot × 2 · Ø18 × 1')
  })

  describe('CPP-ST-040: outer size, skipped files, odd quantities', () => {
    it('outer size is the outline box from the parse (outerMm), not the header size; the header ⓘ says so', async () => {
      vi.spyOn(api, 'readPlateNc').mockResolvedValue({
        ...RESULT, warnings: [],
        parts: [{ ...part('SYN-A', 'HY370', 6, 1), lengthMm: 137.58, widthMm: 62.27, outerMm: { widthMm: 62.86, lengthMm: 137.58 } }],
        groups: [{ grade: 'HY370', thicknessMm: 6, parts: 1, pieces: 1, areaM2: 0.008, weightKg: 0.4 }],
      })
      render(<PlateTestPanel />)
      drop([nc('SYN-A.nc1')])
      await screen.findByTestId('plate-parts')
      openParts()
      expect(within(screen.getByTestId('part-SYN-A')).getAllByRole('cell')[3].textContent).toBe('62.86 × 137.58')
      fireEvent.mouseEnter(screen.getByLabelText('About outer size (mm)'))
      expect(screen.getByRole('tooltip').textContent).toBe('Outline box of the part, arcs included: the same box the nesting and the plate view use.')
    })

    it('"24 non-plate files skipped" under Files read; "1 non-plate file skipped"; no line for 0', async () => {
      const read = vi.spyOn(api, 'readPlateNc').mockResolvedValue({ ...RESULT, warnings: [], nonPlate: 24 })
      render(<PlateTestPanel />)
      drop([nc('SP-1.nc1')])
      await waitFor(() => expect(screen.getByTestId('plate-nonplate').textContent).toBe('24 non-plate files skipped'))
      expect(screen.getByTestId('plate-nonplate').parentElement!.textContent).toContain('Files read')
      read.mockResolvedValue({ ...RESULT, warnings: [], nonPlate: 1 })
      drop([nc('SP-1.nc1')])
      await waitFor(() => expect(screen.getByTestId('plate-nonplate').textContent).toBe('1 non-plate file skipped'))
      read.mockResolvedValue({ ...RESULT, warnings: [], nonPlate: 0 })
      drop([nc('SP-1.nc1')])
      await waitFor(() => expect(screen.queryByTestId('plate-nonplate')).toBeNull())
    })

    it('qty 0, a mark over 10,000 and a group over 10,000: two sections, group lines first, after "Left out"', async () => {
      vi.spyOn(api, 'readPlateNc').mockResolvedValue({
        files: 5, warnings: [{ file: 'broken.nc1', reason: 'No AK outline - the plate shape is missing' }],
        parts: [part('SYN-0', 'HY370', 5, 0), part('SYN-HUGE', 'HY370', 5, 999_999), part('SYN-1', 'HY370', 12, 6000), part('SYN-2', 'HY370', 12, 6000)],
        groups: [
          { grade: 'HY370', thicknessMm: 5, parts: 2, pieces: 999_999, areaM2: 1, weightKg: 1 },
          { grade: 'HY370', thicknessMm: 12, parts: 2, pieces: 12_000, areaM2: 1, weightKg: 1 },
        ],
      })
      render(<PlateTestPanel />)
      drop([nc('SYN-0.nc1')])
      await screen.findByTestId('plate-parts')
      const w = warnings().textContent!
      // the 5 mm group: one mark of 999,999 is over both limits; group lines come first
      expect(w).toContain('Over the limit: 1 mark, 2 groups - not nested'
        + 'HY370 · 5 mm: 999,999 pcs is over the limit of 10,000 pcs per group'
        + 'HY370 · 12 mm: 12,000 pcs is over the limit of 10,000 pcs per group'
        + 'SYN-HUGE: 999,999 pcs is over the limit of 10,000 pcs per mark')
      expect(w).toContain('Qty 0: 1 mark - not nestedSYN-0: qty 0 - not nested')
      expect(w.indexOf('Left out')).toBeLessThan(w.indexOf('Over the limit'))
      expect(w.indexOf('Over the limit')).toBeLessThan(w.indexOf('Qty 0'))
    })

    it('one mark over the limit: the title reads "1 mark"', async () => {
      vi.spyOn(api, 'readPlateNc').mockResolvedValue({
        files: 2, warnings: [], parts: [part('SYN-1', 'HY370', 12, 10_001), part('SYN-2', 'HY370', 5, 3)],
        groups: [{ grade: 'HY370', thicknessMm: 5, parts: 1, pieces: 3, areaM2: 1, weightKg: 1 }, { grade: 'HY370', thicknessMm: 12, parts: 1, pieces: 10_001, areaM2: 1, weightKg: 1 }],
      })
      render(<PlateTestPanel />)
      drop([nc('SYN-1.nc1')])
      await screen.findByTestId('plate-parts')
      // layout C: "Run is blocked" (empty kerf table here) comes first in the same warnings box
      expect(warnings().textContent).toContain('Over the limit: 1 mark, 1 group - not nested'
        + 'HY370 · 12 mm: 10,001 pcs is over the limit of 10,000 pcs per group'
        + 'SYN-1: 10,001 pcs is over the limit of 10,000 pcs per mark')
    })
  })

  describe('BOM quantities (CPP-D-22 a)', () => {
    it('CPP-ST-040: qty 0 and over-limit lines are worked out again from the BOM quantity', async () => {
      vi.spyOn(api, 'readPlateNc').mockResolvedValue({
        files: 2, warnings: [], parts: [part('SYN-0', 'HY370', 5, 0), part('SYN-1', 'HY370', 5, 3)],
        groups: [{ grade: 'HY370', thicknessMm: 5, parts: 2, pieces: 3, areaM2: 1, weightKg: 1 }],
      })
      vi.spyOn(api, 'getPlateBom').mockResolvedValue({
        zone: { id: 70, code: 'Z05', label: 'Test zone 5' }, revisions: [{ subZone: null, revision: 1 }], shapes: { rows: 0, pieces: 0 },
        rows: [{ mark: 'SYN-0', profile: 'PL5', grade: 'HY370', thicknessMm: 5, qty: 4 }, { mark: 'SYN-1', profile: 'PL5', grade: 'HY370', thicknessMm: 5, qty: 20_000 }],
      })
      render(<PlateTestPanel />)
      drop([nc('SYN-0.nc1')])
      await screen.findByTestId('plate-parts')
      expect(warnings().textContent).toContain('Qty 0: 1 mark - not nestedSYN-0: qty 0 - not nested')
      await pickZone()
      await waitFor(() => expect(warnings().textContent).toContain('SYN-1: 20,000 pcs is over the limit of 10,000 pcs per mark'))
      const w = warnings().textContent!
      expect(w).toContain('Over the limit: 1 mark, 1 group - not nested')
      expect(w).toContain('HY370 · 5 mm: 20,004 pcs is over the limit of 10,000 pcs per group')
      expect(w).not.toContain('Qty 0')
    })

    const BOM: api.PlateBomResult = {
      zone: { id: 70, code: 'Z05', label: 'Test zone 5' },
      revisions: [{ subZone: null, revision: 3 }],
      rows: [
        { mark: 'SP-2', profile: 'PL5', grade: 'HY370', thicknessMm: 5, qty: 30 }, // differs
        { mark: 'sp - 1', profile: 'PL12', grade: 'SS400', thicknessMm: 10, qty: 4 }, // same qty, grade + thickness differ
        { mark: 'SP-99', profile: 'PL8', grade: 'SS400', thicknessMm: 8, qty: 3 }, // no NC file
      ],
      shapes: { rows: 2, pieces: 7 },
    }
    // layout C: the stored NC1 line sits in the same status line; this reads the BOM part only
    const status = () => { const el = screen.getByTestId('plate-bom-status'); return el.textContent!.replace(el.querySelector('[data-testid=plate-stored-nc]')?.textContent ?? '', '') }

    it('a zone is read once its project and zone are picked; the zone list waits for the project', async () => {
      const get = vi.spyOn(api, 'getPlateBom').mockResolvedValue(BOM)
      render(<PlateTestPanel />)
      await pickZone()
      await waitFor(() => expect(status()).toBe('BOM rev 3 · 3 plate marks · 37 pcs · 2 shape marks · 7 pcs ignored'))
      expect(get).toHaveBeenCalledWith(7, 70)
      expect(projectZonesApi.list).toHaveBeenCalledWith(7)
      expect(screen.getByLabelText('About ignored shapes')).toBeTruthy()
    })

    it('quantities, warnings by section, and the BOM kept when NC files are dropped again', async () => {
      const readNc = vi.spyOn(api, 'readPlateNc').mockResolvedValue(RESULT)
      vi.spyOn(api, 'getPlateBom').mockResolvedValue(BOM)
      render(<PlateTestPanel />)
      drop([nc('SP-1.nc1')]) // NC1 first, zone after: either order works
      await screen.findByTestId('plate-parts')
      await pickZone()
      await waitFor(() => expect(screen.getByTestId('group-HY370-5').textContent).toBe('HY370 · 5 mm1 part · 30 pcs · 54.6 kg'))
      openParts()
      const sp2 = within(screen.getByTestId('part-SP-2')).getAllByRole('cell')
      expect([sp2[4].textContent, sp2[5].textContent]).toEqual(['24', '30'])
      expect(screen.getByText('BOM qty')).toBeTruthy()
      expect(screen.getByTestId('plate-parts').textContent).toContain('36 pcs') // SP-2 30 + SP-1 4 + SP-10 2 (not in the BOM, NC qty kept)
      const w = warnings().textContent!
      expect(w).toContain('Quantity differs: 1 mark - BOM qty usedSP-2 - NC1 qty 24, BOM qty 30')
      expect(w).toContain('No NC file: 1 mark - not nestedSP-99 - 3 pcs in the BOM')
      expect(w).toContain('Not in the BOM: 1 mark - NC1 qty keptSP-10 - NC1 qty 2')
      expect(w).toContain('Grade/thickness differs: 1 mark - NC1 values usedSP-1 - NC1 HY370 12 mm, BOM SS400 10 mm')
      // new NC files (SP-99 now has its file, SP-2 is gone): the zone's BOM stays and is matched again
      readNc.mockResolvedValue({ ...RESULT, files: 2, parts: [part('SP-99', 'SS400', 8, 3), part('SP-1', 'HY370', 12, 4)], groups: [] })
      drop([nc('SP-1.nc1')])
      await waitFor(() => expect(screen.queryByTestId('part-SP-2')).toBeNull())
      const w2 = warnings().textContent!
      expect(w2).toContain('No NC file: 1 mark - not nestedSP-2 - 30 pcs')
      expect(w2).not.toContain('SP-99')
      expect(w2).not.toContain('Quantity differs')
      expect(screen.getByTestId('plate-parts').textContent).toContain('7 pcs') // SP-99 3 + SP-1 4
      // no project: back to the NC1 quantities, no BOM warnings
      fireEvent.change(screen.getByLabelText('Project'), { target: { value: '' } })
      expect(status()).toBe('No zone picked: the NC1 quantities are used.')
      expect(warnings().textContent).toBe('Left out: 1 of 2 filesbroken.nc1 - No AK outline - the plate shape is missing') // only the NC left-out list
      expect(screen.queryByText('BOM qty')).toBeNull()
    })

    it('a zone with no BOM: says so and the NC1 quantities are used, no BOM warnings', async () => {
      vi.spyOn(api, 'readPlateNc').mockResolvedValue({ ...RESULT, warnings: [] })
      vi.spyOn(api, 'getPlateBom').mockResolvedValue({ ...BOM, revisions: [], rows: [], shapes: { rows: 0, pieces: 0 } })
      render(<PlateTestPanel />)
      drop([nc('SP-1.nc1')])
      await screen.findByTestId('plate-parts')
      await pickZone(71)
      await waitFor(() => expect(status()).toBe('No BOM for this zone. The NC1 quantities are used.'))
      expect(screen.queryByTestId('plate-warnings')).toBeNull()
      expect(screen.queryByText('BOM qty')).toBeNull()
      expect(screen.getByTestId('plate-parts').textContent).toContain('30 pcs') // NC1 24 + 4 + 2
    })

    it('a BOM with no plate parts, and a BOM that cannot be read: each says so, the NC1 quantities are used', async () => {
      const get = vi.spyOn(api, 'getPlateBom').mockResolvedValueOnce({ ...BOM, rows: [] }).mockRejectedValueOnce(new AxiosError('nf', '404', undefined, undefined, { status: 404, data: { message: 'Zone 71 not found in project 7' } } as AxiosResponse))
      render(<PlateTestPanel />)
      await pickZone(70)
      await waitFor(() => expect(status()).toBe('BOM rev 3 has no plate (PL / PLT) parts. The NC1 quantities are used.'))
      await pickZone(71)
      await waitFor(() => expect(status()).toBe('Could not read the BOM: Zone 71 not found in project 7. The NC1 quantities are used.'))
      expect(get).toHaveBeenCalledTimes(2)
    })

    it('the shape note and its info icon show only when the BOM had shape marks', async () => {
      vi.spyOn(api, 'getPlateBom').mockResolvedValue({ ...BOM, shapes: { rows: 0, pieces: 0 } })
      render(<PlateTestPanel />)
      await pickZone()
      await waitFor(() => expect(status()).toBe('BOM rev 3 · 3 plate marks · 37 pcs'))
      expect(screen.queryByLabelText('About ignored shapes')).toBeNull()
    })

    it('BOM read and then 0 NC parts: no "No NC file" line for every BOM mark', async () => {
      const readNc = vi.spyOn(api, 'readPlateNc').mockResolvedValue(RESULT)
      vi.spyOn(api, 'getPlateBom').mockResolvedValue(BOM)
      render(<PlateTestPanel />)
      await pickZone()
      await waitFor(() => expect(document.querySelector('input[type=file]')).not.toBeNull()) // the drop is disabled while the stored files load (CPP-ST-047)
      drop([nc('SP-1.nc1')])
      await waitFor(() => expect(warnings().textContent).toContain('Quantity differs'))
      readNc.mockResolvedValue({ files: 0, parts: [], groups: [], warnings: [] })
      drop([nc('SP-1.nc1')])
      await waitFor(() => expect(screen.queryByTestId('plate-parts')).toBeNull())
      expect(screen.queryByTestId('plate-warnings')).toBeNull()
    })
  })
})

// CPP-ST-047: parts from the NC1 files stored with the zone's BOM. APIs mocked, synthetic rows only.
describe('PlateTestPanel stored NC1 files', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.mocked(toast.error).mockClear() })
  const STORED: api.PlateStoredNcResult = { ...RESULT, files: 3, warnings: [], stored: { files: 3, missing: [] } }
  const BOM: api.PlateBomResult = {
    zone: { id: 70, code: 'Z05', label: 'Test zone 5' }, revisions: [{ subZone: null, revision: 3 }], shapes: { rows: 0, pieces: 0 },
    rows: [{ mark: 'SP-2', profile: 'PL5', grade: 'HY370', thicknessMm: 5, qty: 30 }],
  }
  const line = () => screen.getByTestId('plate-stored-nc').textContent
  const NONE_TEXT = "No NC1 files are stored for this zone's BOM. Drop the NC1 files here."

  it('F1 a zone with stored files loads its parts with no drop, the BOM quantity column is there', async () => {
    const get = vi.spyOn(api, 'getPlateStoredNc').mockResolvedValue(STORED)
    const read = vi.spyOn(api, 'readPlateNc')
    vi.spyOn(api, 'getPlateBom').mockResolvedValue(BOM)
    render(<PlateTestPanel />)
    await pickZone()
    await screen.findByTestId('plate-parts')
    expect(get).toHaveBeenCalledWith(7, 70)
    expect(read).not.toHaveBeenCalled()
    expect(within(screen.getByTestId('plate-parts')).getAllByTestId(/^part-/)).toHaveLength(3)
    expect(line()).toBe(' · 3 stored NC1 files') // layout C: a short note after the BOM line
    expect(document.querySelector('input[type=file]')).toBeNull() // CPP-D-90: stored files loaded -> no drop box
    await waitFor(() => expect(screen.getByText('BOM qty')).toBeTruthy())
    await waitFor(() => expect(screen.getByTestId('group-HY370-5').textContent).toContain('30 pcs'))
  })

  it('F2 a zone with none shows the AC text; dropping files still works', async () => {
    const read = vi.spyOn(api, 'readPlateNc').mockResolvedValue(RESULT)
    render(<PlateTestPanel />)
    await pickZone()
    await waitFor(() => expect(line()).toBe(NONE_TEXT))
    expect(screen.queryByTestId('plate-parts')).toBeNull()
    expect(document.querySelector('input[type=file]')).not.toBeNull()
    drop([nc('SP-1.nc1')])
    await screen.findByTestId('plate-parts')
    expect(read).toHaveBeenCalledTimes(1)
    expect(line()).toBe(NONE_TEXT)
  })

  it('F3 a stored-file warning shows under Left out, the other parts are listed', async () => {
    vi.spyOn(api, 'getPlateStoredNc').mockResolvedValue({ ...STORED, files: 4, warnings: [{ file: 'SP-3.nc1', reason: 'Stored file is missing' }], stored: { files: 4, missing: [] } })
    render(<PlateTestPanel />)
    await pickZone()
    await screen.findByTestId('plate-parts')
    expect(warnings().textContent).toContain('Left out: 1 of 4 filesSP-3.nc1 - Stored file is missing')
    expect(within(screen.getByTestId('plate-parts')).getAllByTestId(/^part-/)).toHaveLength(3)
  })

  it('F4 while the stored request is pending the drop is disabled (no file input, a drop is ignored); after it resolves the stored parts load', async () => {
    let resolve!: (v: api.PlateStoredNcResult) => void
    vi.spyOn(api, 'getPlateStoredNc').mockReturnValue(new Promise(r => { resolve = r }))
    const read = vi.spyOn(api, 'readPlateNc').mockResolvedValue({ ...RESULT, files: 1, warnings: [], parts: [part('SP-1', 'HY370', 12, 4)], groups: [RESULT.groups[1]] })
    render(<PlateTestPanel />)
    await pickZone()
    await waitFor(() => expect(line()).toBe('Reading the stored NC1 files…'))
    expect(document.querySelector('input[type=file]')).toBeNull()
    const box = screen.getByText('Drag files here, or click to select').parentElement!
    fireEvent.drop(box, { dataTransfer: { files: [nc('SP-1.nc1')] } })
    expect(read).not.toHaveBeenCalled()
    expect(screen.queryByTestId('plate-parts')).toBeNull()
    resolve(STORED)
    await screen.findByTestId('plate-parts')
    expect(within(screen.getByTestId('plate-parts')).getAllByTestId(/^part-/)).toHaveLength(3)
    expect(read).not.toHaveBeenCalled()
  })

  it('F5 from a stored-loaded zone to a zone with none: the old parts go, the none text shows', async () => {
    vi.spyOn(api, 'getPlateStoredNc').mockImplementation(async (_p, z) => (z === 70 ? STORED : NO_STORED))
    render(<PlateTestPanel />)
    await pickZone()
    await screen.findByTestId('plate-parts')
    fireEvent.change(screen.getByLabelText('Zone'), { target: { value: '71' } })
    await waitFor(() => expect(line()).toBe(NONE_TEXT))
    expect(screen.queryByTestId('plate-parts')).toBeNull()
  })

  it('F6 BOM marks with no stored file are listed in their own section', async () => {
    vi.spyOn(api, 'getPlateStoredNc').mockResolvedValue({ ...STORED, stored: { files: 3, missing: ['SP-8', 'SP-9'] } })
    render(<PlateTestPanel />)
    await pickZone()
    await screen.findByTestId('plate-parts')
    expect(warnings().textContent).toContain('No stored NC1 file: 2 plate marks - not in the partsSP-8SP-9')
  })

  it('F7 a failed request shows the error line and the drop still works', async () => {
    vi.spyOn(api, 'getPlateStoredNc').mockRejectedValue(new AxiosError('bad', '400', undefined, undefined, { status: 400, data: { message: "This zone's BOM has 501 stored NC1 plate files" } } as AxiosResponse))
    vi.spyOn(api, 'readPlateNc').mockResolvedValue(RESULT)
    render(<PlateTestPanel />)
    await pickZone()
    await waitFor(() => expect(line()).toBe("Could not read the stored NC1 files: This zone's BOM has 501 stored NC1 plate files. Drop the NC1 files here."))
    expect((document.querySelector('input[type=file]') as HTMLInputElement).disabled).toBe(false)
    drop([nc('SP-1.nc1')])
    await screen.findByTestId('plate-parts')
  })

  it('F8 the drop box shows with no zone, is disabled while the stored files load, and goes once they are loaded', async () => {
    let resolve!: (v: api.PlateStoredNcResult) => void
    vi.spyOn(api, 'getPlateStoredNc').mockReturnValue(new Promise(r => { resolve = r }))
    render(<PlateTestPanel />)
    expect(document.querySelector('input[type=file]')).not.toBeNull()
    await pickZone()
    await waitFor(() => expect(line()).toBe('Reading the stored NC1 files…'))
    expect(document.querySelector('input[type=file]')).toBeNull()  // CPP-ST-047 AC6: disabled while loading
    resolve(STORED)
    await screen.findByTestId('plate-parts')
    expect(document.querySelector('input[type=file]')).toBeNull()
  })

  it('F9 zones whose BOM has stored NC1 files carry the NC1 stored tag, one call per project', async () => {
    const zones = vi.spyOn(api, 'getPlateStoredNcZones').mockResolvedValue({ zone_ids: [71] })
    render(<PlateTestPanel />)
    await pickZone()
    expect(await screen.findByRole('option', { name: 'Z06 · Test zone 6 · NC1 stored' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Z05 · Test zone 5' })).toBeTruthy()
    expect(zones).toHaveBeenCalledTimes(1)
    expect(zones).toHaveBeenCalledWith(7)
  })
})

// CPP-ST-003 (step 2) and CPP-ST-004 (step 3). APIs mocked, synthetic rows only (CPP-D-12).
describe('PlateTestPanel steps 2 and 3', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.mocked(toast.error).mockClear() })
  const kerf = (t: number, k: number): cpApi.CuttingPlanKerf => ({ id: t, technology: 'Plasma [PlainCuttingUnit]', thick_mm: String(t), kerf_mm: k, write_user: { id: 1, name: 'Test User' }, write_date: '2026-11-26T03:00:00Z' })
  const KERFS = [kerf(5, 2.5), kerf(12, 2.5), kerf(16, 2.5)]
  const open = async () => {
    vi.spyOn(api, 'readPlateNc').mockResolvedValue(RESULT)
    render(<PlateTestPanel />)
    drop([nc('SP-1.nc1')])
    await screen.findByTestId('plate-settings')
    openSetup() // layout C: the Setup section is folded to a summary line
    expand()
  }
  // CPP-ST-060: the value fields sit in Advanced settings (closed unless a value is missing)
  const expand = () => { const b = screen.getByTestId('advanced-toggle'); if (b.getAttribute('aria-expanded') !== 'true') fireEvent.click(b) }
  const type = (el: HTMLElement, v: string) => { fireEvent.change(el, { target: { value: v } }); fireEvent.blur(el) }
  const tipOf = (label: string) => {
    fireEvent.mouseEnter(screen.getByLabelText(label))
    const t = screen.getByRole('tooltip').textContent
    fireEvent.mouseLeave(screen.getByLabelText(label))
    return t
  }
  const res = (grade: string, t: number, plates: number, pieces: number, area: number, net: number): api.PlateNestResult => ({
    grade, thicknessMm: t, spacingMm: 7.5, marginMm: 12.5, kerfMm: 2.5, parts: [],
    plates: [{ no: 1, widthMm: 1524, lengthMm: 6000, repeat: plates, pieces: pieces / plates, plateAreaM2: area / plates, netAreaM2: net / plates, nestingPct: (net / area) * 100, usedLengthMm: 500,
      marks: [{ mark: ({ 'HY370|5': 'SP-2', 'HY370|12': 'SP-1', 'SM520|16': 'SP-10' } as Record<string, string>)[`${grade}|${t}`] ?? 'SP-X', pcs: pieces / plates }], placements: [],
      // CPP-ST-033: what the server sends for a plate with no placements: no remnant, scrap = plate - parts (the old browser maths)
      leftover: { remnants: [], cuts: [], remnantAreaM2: 0, remnantKg: 0, scrapAreaM2: Math.max(0, (area - net) / plates), scrapKg: Math.max(0, (area - net) / plates) * t * 7.85, kgPerM2: t * 7.85, cutMm: 0 } }],
    totals: { plates, pieces, plateAreaM2: area, netAreaM2: net, nestingPct: (net / area) * 100, stockMix: [{ widthMm: 1524, lengthMm: 6000, plates }] },
    tooBig: [], unplaced: [], cutShort: false,
  })

  it('CPP-ST-054 AC6: kerf 10 mm at 12 mm and 15 mm at 16 mm send marginMm 5 and 0, one per group', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue([kerf(5, 2.5), kerf(12, 10), kerf(16, 15)])
    const nest = vi.spyOn(api, 'nestPlateGroup').mockImplementation(async r => res(r.grade!, r.thicknessMm, 1, 2, 9, 1))
    await open()
    await waitFor(() => expect((screen.getByTestId('margin-16') as HTMLInputElement).value).toBe('0'))
    expect((screen.getByTestId('margin-12') as HTMLInputElement).value).toBe('5')
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await waitFor(() => expect(nest).toHaveBeenCalledTimes(3))
    const sent = Object.fromEntries(nest.mock.calls.map(c => [c[0].thicknessMm, c[0].marginMm]))
    expect([sent[12], sent[16]]).toEqual([5, 0])
  })

  it('TC-14 / TC-18: pilot sizes checked, kerf / spacing / margin suggested, machine values 2200 / 10000 / 0.10, an info icon on every value', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    await open()
    await waitFor(() => expect((screen.getByTestId('kerf-12') as HTMLInputElement).value).toBe('2.5'))
    expect((screen.getByTestId('spacing-5') as HTMLInputElement).value).toBe('7.5')
    expect((screen.getByTestId('spacing-12') as HTMLInputElement).value).toBe('9.5')
    expect((screen.getByTestId('spacing-16') as HTMLInputElement).value).toBe('12.5')
    expect([5, 12, 16].map(t => (screen.getByTestId(`margin-${t}`) as HTMLInputElement).value)).toEqual(['12.5', '12.5', '12.5'])
    // CPP-D-34 a: machine values per thickness, from the legacy plate reports
    expect(['cut-feed-5', 'cut-feed-12', 'cut-feed-16', 'rapid-feed-12', 'pierce-12'].map(id => (screen.getByTestId(id) as HTMLInputElement).value)).toEqual(['3670', '2200', '1665', '10000', '0.10'])
    expect((screen.getByTestId('include-marking') as HTMLInputElement).checked).toBe(false)
    expect(screen.getByTestId('stock-HY370-5').textContent).toContain('1,524 × 6,0001,480 × 6,0001,480 × 5,900')
    expect(screen.getByTestId('stock-SM520-16').textContent).toContain('1,480 × 9,530')
    for (const l of ['About stock sizes', 'About use', 'About edge margin 12 mm', 'About spacing 12 mm', 'About kerf 12 mm', 'About cut feed 12 mm', 'About rapid feed 12 mm', 'About pierce 12 mm', 'About include marking'])
      expect(screen.getByLabelText(l)).toBeTruthy()
    expect(tipOf('About kerf 12 mm')).toBe('Width the torch burns away, per thickness. Added between parts and at the plate edge. Kerf table, Plasma [PlainCuttingUnit], 12 mm, set by Test User on 2026-11-26. You can change it.')
    expect(tipOf('About edge margin 12 mm')).toContain('Legacy nesting files: 15 mm total edge gap - 2.5 mm kerf of 12 mm.')
    expect(screen.getAllByText('Ready')).toHaveLength(3)
    expect(screen.queryByTestId('run-reason')).toBeNull()
    expect((screen.getByRole('button', { name: /Run nesting/ }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('CPP-ST-060 AC3/AC6: no Fill button; everything is filled on load; an emptied field stays empty with its warning and is not refilled', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    await open()
    await waitFor(() => expect((screen.getByTestId('kerf-12') as HTMLInputElement).value).toBe('2.5'))
    expect(screen.queryByTestId('fill-suggested')).toBeNull()
    expect(screen.queryByTestId('fill-note')).toBeNull()
    expect(screen.getByTestId('stock-HY370-5').textContent).toContain('1,524 × 6,0001,480 × 6,0001,480 × 5,900')
    expect((screen.getByTestId('remnant-gap') as HTMLInputElement).value).toBe('18')
    type(screen.getByTestId('cut-feed-12'), '')
    expect(screen.getByTestId('cut-feed-12-warn').textContent).toBe('Enter a value')
    type(screen.getByTestId('margin-12'), '')
    expect(screen.getByTestId('margin-12-warn').textContent).toBe('Enter a value')
    drop([nc('SP-1.nc1')]) // a new NC1 drop with 12 mm still in it
    await waitFor(() => expect(api.readPlateNc).toHaveBeenCalledTimes(2))
    expect((screen.getByTestId('cut-feed-12') as HTMLInputElement).value).toBe('')
    expect((screen.getByTestId('margin-12') as HTMLInputElement).value).toBe('')
    expect((screen.getByRole('button', { name: /Run nesting/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('CPP-D-122 + L3 2026-12-11: no kerf row for 16 mm: kerf 15, margin 0, spacing 0 are filled; a typed kerf 3.2 works out margin and spacing again: 11.8; a typed margin stays', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue([kerf(5, 2.5), kerf(12, 2.5)])
    await open()
    await waitFor(() => expect((screen.getByTestId('kerf-16') as HTMLInputElement).value).toBe('15'))
    expect([screen.getByTestId('margin-16'), screen.getByTestId('spacing-16')].map(e => (e as HTMLInputElement).value)).toEqual(['0', '0'])
    expect(screen.queryByTestId('kerf-16-warn')).toBeNull()
    expect(screen.queryByTestId('run-reason')).toBeNull()
    type(screen.getByTestId('kerf-16'), '3.2')
    expect([screen.getByTestId('margin-16'), screen.getByTestId('spacing-16')].map(e => (e as HTMLInputElement).value)).toEqual(['11.8', '11.8'])
    type(screen.getByTestId('margin-16'), '4')
    type(screen.getByTestId('kerf-16'), '5')
    expect([screen.getByTestId('margin-16'), screen.getByTestId('spacing-16')].map(e => (e as HTMLInputElement).value)).toEqual(['4', '10']) // typed margin stays; spacing 15 - 5
  })

  it('TC-13: the kerf table is only read: one GET, never a write, even after a kerf is changed', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    const save = vi.spyOn(cpApi, 'saveKerfs')
    const writes = [vi.spyOn(apiClient, 'patch'), vi.spyOn(apiClient, 'put'), vi.spyOn(apiClient, 'delete')]
    await open()
    await waitFor(() => expect((screen.getByTestId('kerf-12') as HTMLInputElement).value).toBe('2.5'))
    type(screen.getByTestId('kerf-12'), '9.9')
    expect(tipOf('About kerf 12 mm')).toContain('Suggested value: 2.5 mm')
    drop([nc('SP-1.nc1')]) // a re-drop keeps the typed kerf and does not read the table again
    await waitFor(() => expect(api.readPlateNc).toHaveBeenCalledTimes(2))
    expect((screen.getByTestId('kerf-12') as HTMLInputElement).value).toBe('9.9')
    expect(cpApi.getKerfs).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
    for (const w of writes) expect(w).not.toHaveBeenCalled()
  })

  it('TC-11 / TC-18: no kerf row: empty fields, Run off with its reasons; a fetch error shows its note; typed values make Run ready', async () => {
    vi.mocked(cpApi.getKerfs).mockRejectedValue(new Error('down'))
    await open()
    await screen.findByTestId('kerf-error')
    expect(screen.getByTestId('kerf-error').textContent).toBe('Kerf suggestions could not be loaded')
    // layout C: the line next to Run shows the first reason; every reason is under the warnings, "Run is blocked"
    expect(screen.getByTestId('run-reason').textContent).toBe('5 mm: enter edge margin, part spacing and kerf · and 2 more')
    for (const t of [5, 12, 16]) expect(warnings().textContent).toContain(`${t} mm: enter edge margin, part spacing and kerf`)
    expect((screen.getByRole('button', { name: /Run nesting/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getAllByText('Needs kerf for 5 mm')).toHaveLength(1)
    for (const t of [5, 12, 16]) { type(screen.getByTestId(`margin-${t}`), '0'); type(screen.getByTestId(`spacing-${t}`), '10'); type(screen.getByTestId(`kerf-${t}`), '0') }
    expect(screen.queryByTestId('run-reason')).toBeNull()
    expect(screen.getAllByText('Ready')).toHaveLength(3)
  })

  it('TC-04 / TC-25: a refused value shows its message and goes back to the last good value; the message clears on the next edit', async () => {
    await open()
    const k = screen.getByTestId('kerf-12') as HTMLInputElement
    type(k, '3')
    type(k, '-1')
    expect(k.value).toBe('3')
    expect(screen.getByRole('alert').textContent).toBe('Enter a number, 0 or more')
    fireEvent.change(k, { target: { value: '4' } })
    expect(screen.queryByRole('alert')).toBeNull()
    type(screen.getByTestId('spacing-12'), 'abc')
    expect((screen.getByTestId('spacing-12') as HTMLInputElement).value).toBe('9') // back to the last good value: filled from the typed kerf 3 (ST-060 AC5: 12 - 3)
    type(screen.getByTestId('pierce-12'), '0')
    expect((screen.getByTestId('pierce-12') as HTMLInputElement).value).toBe('0.10')
    expect(screen.getAllByRole('alert').map(a => a.textContent)).toContain('Must be more than 0')
    type(screen.getByTestId('kerf-5'), '21')
    expect(screen.getAllByRole('alert').map(a => a.textContent)).toContain('Must be 20 or less')
  })

  it('TC-22 / TC-23: stock editor: a reversed duplicate is refused, L x W is normalised, Use cleared stays in the list, all cleared blocks Run', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    await open()
    const row = screen.getByTestId('stock-HY370-5')
    fireEvent.click(within(row).getByLabelText('Edit stock sizes of HY370 5 mm'))
    fireEvent.click(within(row).getByText('Add size'))
    type(within(row).getByLabelText('Size 4 width (mm) for HY370 5 mm'), '6000')
    type(within(row).getByLabelText('Size 4 length (mm) for HY370 5 mm'), '1524')
    expect(within(row).getByRole('alert').textContent).toBe('Already in the list')
    expect((within(row).getByLabelText('Size 4 width (mm) for HY370 5 mm') as HTMLInputElement).value).toBe('')
    type(within(row).getByLabelText('Size 4 width (mm) for HY370 5 mm'), '3000')
    type(within(row).getByLabelText('Size 4 length (mm) for HY370 5 mm'), '1500')
    expect((within(row).getByLabelText('Size 4 width (mm) for HY370 5 mm') as HTMLInputElement).value).toBe('1500')
    fireEvent.click(within(row).getByText('Done'))
    expect(row.textContent).toContain('1,500 × 3,000')
    for (const s of ['1,524 × 6,000', '1,480 × 6,000', '1,480 × 5,900', '1,500 × 3,000']) fireEvent.click(within(row).getByLabelText(`Use ${s} for HY370 5 mm`))
    expect(row.textContent).toContain('Check at least one size')
    expect(row.textContent).toContain('Needs a checked size')
    expect(screen.getByTestId('run-reason').textContent).toContain('HY370 · 5 mm: check at least one stock size')
    expect(screen.getByTestId('plate-not-ready').textContent).toBe('1 of 3 groups need stock sizes')
  })

  it('TC-22 (ST-004): groups run one after another with checked sizes only; a 400 shows on its group, the others finish; totals add up', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    const nest = vi.spyOn(api, 'nestPlateGroup')
      .mockResolvedValueOnce(res('HY370', 5, 2, 24, 18.288, 1.1))
      .mockRejectedValueOnce(new AxiosError('bad', '400', undefined, undefined, { status: 400, data: { message: 'SP-1: the net area is larger than its outline' } } as AxiosResponse))
      .mockResolvedValueOnce(res('SM520', 16, 1, 2, 8.88, 0.09))
    await open()
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    fireEvent.click(within(screen.getByTestId('stock-HY370-5')).getByLabelText('Use 1,480 × 6,000 for HY370 5 mm'))
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await waitFor(() => expect(nest).toHaveBeenCalledTimes(3))
    await screen.findByTestId('result-total')
    expect(nest.mock.calls.map(c => `${c[0].grade}|${c[0].thicknessMm}`)).toEqual(['HY370|5', 'HY370|12', 'SM520|16'])
    expect(nest.mock.calls[0][0]).toMatchObject({ spacingMm: 7.5, marginMm: 12.5, kerfMm: 2.5, stock: [{ widthMm: 1524, lengthMm: 6000 }, { widthMm: 1480, lengthMm: 5900 }] })
    expect(nest.mock.calls[0][0].parts).toEqual([{ mark: 'SP-2', qty: 24, netAreaM2: 0.045, outer: [] }])
    expect(screen.getByTestId('error-HY370-12').textContent).toBe('Error')
    openResult('HY370-12')
    expect(screen.getByTestId('group-body-HY370-12').textContent).toContain('SP-1: the net area is larger than its outline')
    openResult('HY370-5')
    // layout C: the opened group's Total row (stock mix, plates, pcs, % used, steel used with kg, machine time and remnants)
    expect(screen.getByTestId('result-total-HY370-5').textContent).toBe('Total1,524 × 6,000 · 2 plates2246.0%18.29 m²718 kg0.0 min · 0 remnants')
    expect(screen.getByTestId('result-total').textContent).toBe('Total, 2 of 3 groups34.4%27.17 m²1,833 kg0-') // job row: plates, % used, steel, remnants, not nested
    // CPP-ST-036: the refused group's 4 pcs still count, and the card says a group has no result
    expect(screen.getByTestId('plate-result-totals').textContent).toContain('26 of 30')
    expect(screen.getByTestId('plate-result-totals').textContent).toContain('1 of 3 groups has no result')
    expect(screen.getByTestId('plate-result-totals').textContent).not.toContain('All pieces placed')
  })

  // CPP-ST-032: the page opens on Most parts; CPP-ST-033 made the other mode pickable
  it('CPP-ST-032: opens on Most parts, Most parts + remnants can be picked; Run sends mode most-parts and the remnant rule, and the result header names it', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    const nest = vi.spyOn(api, 'nestPlateGroup').mockImplementation(async r => res(r.grade!, r.thicknessMm, 1, 2, 9, 1))
    await open()
    const group = screen.getByRole('radiogroup', { name: 'Nesting mode' })
    expect((within(group).getByRole('radio', { name: /^Most parts(?! \+)/ }) as HTMLInputElement).checked).toBe(true)
    const later = within(group).getByRole('radio', { name: /Most parts \+ remnants/ }) as HTMLInputElement
    expect([later.checked, later.disabled]).toEqual([false, false])
    fireEvent.mouseEnter(within(group).getByLabelText('About Most parts')) // the sub-text is an InfoTip now, not a native title
    expect(screen.getByRole('tooltip').textContent).toBe('Most parts: least steel used')
    fireEvent.mouseLeave(within(group).getByLabelText('About Most parts'))
    expect(group.textContent).not.toContain('not ready yet')
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await waitFor(() => expect(nest).toHaveBeenCalledTimes(3))
    expect(nest.mock.calls.every(c => c[0].mode === 'most-parts' && c[0].remnant?.gapMm != null)).toBe(true)
    await screen.findByTestId('result-total')
    expect(screen.getByTestId('result-mode').textContent).toBe('Most parts')
    expect(document.body.textContent).not.toContain('Yield loss')
  })

  it('CPP-ST-035: a part narrower by >= the value is squared up in step 1 and in /nest; a new value re-derives it and clears the results, no new parse', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    const sq = { ...part('SP-1', 'HY370', 12, 4), outerMm: { widthMm: 80, lengthMm: 120 }, square: { deg: 90, narrowingMm: 30, boxMm: { widthMm: 50, lengthMm: 100 } },
      geometry: { outer: [{ x: 0, y: 0, r: 0 }, { x: 100, y: 0, r: 0 }, { x: 100, y: 50, r: 0 }, { x: 0, y: 50, r: 0 }], inner: [], holes: [] } }
    const read = vi.spyOn(api, 'readPlateNc').mockResolvedValue({ ...RESULT, parts: [RESULT.parts[0], sq, RESULT.parts[2]] })
    const nest = vi.spyOn(api, 'nestPlateGroup').mockImplementation(async r => res(r.grade!, r.thicknessMm, 1, 2, 9, 1))
    render(<PlateTestPanel />)
    drop([nc('SP-1.nc1')])
    await screen.findByTestId('plate-settings')
    expand()
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    openParts()
    const cell = () => within(screen.getByTestId('part-SP-1')).getAllByRole('cell')[3]
    expect(cell().textContent).toBe('50 × 100squared 90.0°')
    expect(within(cell()).getByTestId('squared').textContent).toBe('squared 90.0°')
    const outerSent = () => nest.mock.calls.filter(c => c[0].thicknessMm === 12).at(-1)![0].parts.find(x => x.mark === 'SP-1')!.outer
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await waitFor(() => expect(screen.getByTestId('result-total').textContent).toContain('Total, all groups'))
    expect(outerSent()[1]).toEqual({ x: 0, y: 100, r: 0 }) // turned 90°: (100, 0) -> (0, 100)
    type(screen.getByTestId('square-mm'), '50') // 30 mm narrower is now under the value
    expect(screen.queryByTestId('plate-result')).toBeNull() // every result cleared
    expect(cell().textContent).toBe('80 × 120') // the NC1 outline box, no "squared"
    expect(read).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await waitFor(() => expect(screen.getByTestId('result-total').textContent).toContain('Total, all groups'))
    expect(outerSent()[1]).toEqual({ x: 100, y: 0, r: 0 }) // as the NC1 draws it
  })

  it('TC-23 (ST-004): a Use toggle clears that group; a kerf change clears that thickness; an edge margin clears its thickness; another zone clears all; machine values clear nothing', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    vi.spyOn(api, 'getPlateBom').mockResolvedValue({ zone: { id: 70, code: 'Z05', label: 'Test zone 5' }, revisions: [{ subZone: null, revision: 1 }], rows: [{ mark: 'SP-2', profile: 'PL5', grade: 'HY370', thicknessMm: 5, qty: 24 }], shapes: { rows: 0, pieces: 0 } })
    vi.spyOn(api, 'nestPlateGroup').mockImplementation(async r => res(r.grade!, r.thicknessMm, 1, 2, 9, 1))
    await open()
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    const run = async () => {
      fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
      await waitFor(() => expect(screen.getByTestId('result-total').textContent).toContain('Total, all groups'))
    }
    const cleared = () => ['HY370-5', 'HY370-12', 'SM520-16'].filter(isCleared)
    await run()
    type(screen.getByTestId('cut-feed-12'), '2500')
    fireEvent.click(screen.getByTestId('include-marking'))
    expect(cleared()).toEqual([])
    expect((screen.getByTestId('cut-feed-12') as HTMLInputElement).value).toBe('2500')
    fireEvent.click(within(screen.getByTestId('stock-HY370-5')).getByLabelText('Use 1,480 × 6,000 for HY370 5 mm'))
    expect(cleared()).toEqual(['HY370-5'])
    expect(screen.getByTestId('result-total').textContent).toContain('Total, 2 of 3 groups')
    await run()
    type(screen.getByTestId('kerf-12'), '3')
    expect(cleared()).toEqual(['HY370-12'])
    await run()
    type(screen.getByTestId('margin-12'), '10')
    expect(cleared()).toEqual(['HY370-12']) // CPP-ST-054: an edge margin clears its thickness only
    await run()
    // CPP-ST-012: each remnant value starts at its legacy default; a change clears every result; a bad value is refused
    expect(['remnant-gap', 'remnant-min-short', 'remnant-min-long', 'remnant-slant', 'remnant-min-area'].map(id => (screen.getByTestId(id) as HTMLInputElement).value)).toEqual(['18', '106', '1000', '10', '0.4']) // CPP-ST-058: Min remnant area 0.4
    type(screen.getByTestId('remnant-gap'), '-5')
    expect(screen.getByText('Enter a number, 0 or more')).toBeTruthy()
    expect(screen.getByTestId('plate-result')).toBeTruthy() // refused: nothing changed, nothing cleared
    for (const [id, v] of [['remnant-gap', '20'], ['remnant-min-short', '150'], ['remnant-min-long', '1200'], ['remnant-slant', '25'], ['remnant-min-area', '0.6']]) {
      type(screen.getByTestId(id), v)
      expect(screen.queryByTestId('plate-result')).toBeNull()
      await run()
    }
    await pickZone(70) // picking a zone clears every result at once
    expect(screen.queryByTestId('plate-result')).toBeNull()
    await waitFor(() => expect(screen.getByTestId('plate-bom-status').textContent).toContain('BOM rev 1'))
    await run()
    fireEvent.change(screen.getByLabelText('Zone'), { target: { value: '71' } }) // another zone of the same project: all cleared too
    expect(screen.queryByTestId('plate-result')).toBeNull()
  })

  it('CPP-ST-041: another project resets stock, margins, spacing, kerf and machine values; a zone change keeps them', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    vi.mocked(projectsApi.listAll).mockResolvedValue([...PROJECTS, { id: 8, project_code: 'TP-02', name: 'Test project 2' }] as never)
    vi.spyOn(api, 'getPlateBom').mockResolvedValue({ zone: { id: 70, code: 'Z05', label: 'Test zone 5' }, revisions: [], rows: [], shapes: { rows: 0, pieces: 0 } })
    await open()
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    await pickZone(70)
    const val = (id: string) => (screen.getByTestId(id) as HTMLInputElement).value
    // project A: typed values, a hand-typed size only, a cleared Use box
    type(screen.getByTestId('margin-12'), '10')
    type(screen.getByTestId('kerf-12'), '3')
    type(screen.getByTestId('spacing-5'), '1')
    type(screen.getByTestId('cut-feed-12'), '2500')
    const row = () => screen.getByTestId('stock-HY370-5')
    fireEvent.click(within(row()).getByLabelText('Edit stock sizes of HY370 5 mm'))
    for (let i = 0; i < 3; i++) fireEvent.click(within(row()).getByLabelText('Remove size 1 of HY370 5 mm'))
    fireEvent.click(within(row()).getByText('Add size'))
    type(within(row()).getByLabelText('Size 1 width (mm) for HY370 5 mm'), '2000')
    type(within(row()).getByLabelText('Size 1 length (mm) for HY370 5 mm'), '8000')
    fireEvent.click(within(row()).getByText('Done'))
    fireEvent.click(within(screen.getByTestId('stock-HY370-12')).getByLabelText('Use 1,524 × 6,000 for HY370 12 mm'))
    const typed = () => [val('margin-12'), val('kerf-12'), val('spacing-5'), val('cut-feed-12')]
    // another zone of the same project: everything stays (CPP-ST-003 rule)
    fireEvent.change(screen.getByLabelText('Zone'), { target: { value: '71' } })
    expect(typed()).toEqual(['10', '3', '1', '2500'])
    expect(row().textContent).toContain('2,000 × 8,000')
    // another project: back to the start values
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: '8' } })
    expect(typed()).toEqual(['12.5', '2.5', '7.5', '2200'])
    expect(row().textContent).toContain('1,524 × 6,0001,480 × 6,0001,480 × 5,900')
    expect(row().textContent).not.toContain('2,000 × 8,000')
    expect((within(screen.getByTestId('stock-HY370-12')).getByLabelText('Use 1,524 × 6,000 for HY370 12 mm') as HTMLInputElement).checked).toBe(true)
    // project B's files, same grade + thickness: Ready on the pilot sizes, never on project A's typed size
    drop([nc('SP-1.nc1')])
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    expect(row().textContent).not.toContain('2,000 × 8,000')
  })

  it('CPP-ST-059: a group with a too-big mark shows Plan incomplete and the list of marks', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    const big = (mark: string, sizeX: number, sizeY: number) => ({ mark, qty: 1, sizeX, sizeY, tried: [{ widthMm: 1524, lengthMm: 6000 }] })
    vi.spyOn(api, 'nestPlateGroup').mockImplementation(async r => ({
      ...res(r.grade!, r.thicknessMm, 1, 2, 9, 1),
      tooBig: r.thicknessMm === 5 ? [big('TB-1', 9000, 1200), big('TB-2', 25000, 6000)] : [],
    }))
    await open()
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await screen.findByTestId('incomplete-HY370|5')
    expect(screen.getByTestId('incomplete-HY370|5').textContent).toBe('Plan incomplete')
    openResult('HY370-5')
    expect(screen.getByTestId('too-big-list-HY370-5').textContent).toBe('Too big for every checked and suggested size:TB-1 · 9,000 × 1,200 mm · 1 pcsTB-2 · 25,000 × 6,000 mm · 1 pcs')
  })

  it('CPP-ST-043: sizes used before are read once (GET only) when step 2 opens; a tick adds the size to the group and clears only its result', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    const used = vi.mocked(api.getPlateUsedSizes).mockResolvedValue([{ grade: 'HY370', thicknessMm: 5, widthMm: 1524, lengthMm: 12000, plates: 7 }])
    const writes = [vi.spyOn(apiClient, 'post'), vi.spyOn(apiClient, 'patch'), vi.spyOn(apiClient, 'put'), vi.spyOn(apiClient, 'delete')]
    const nest = vi.spyOn(api, 'nestPlateGroup').mockImplementation(async r => res(r.grade!, r.thicknessMm, 1, 2, 9, 1))
    await open()
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await waitFor(() => expect(screen.getByTestId('result-total').textContent).toContain('Total, all groups'))
    const row = screen.getByTestId('stock-HY370-5')
    fireEvent.click(within(row).getByLabelText('Edit stock sizes of HY370 5 mm'))
    const box = await within(row).findByLabelText('Size used before 1,524 × 12,000 for HY370 5 mm')
    expect(within(row).getByTestId('used-1524x12000').textContent).toBe('1,524 × 12,000 · 7 plates')
    fireEvent.click(box)
    fireEvent.click(within(row).getByText('Done'))
    expect(row.textContent).toContain('1,524 × 12,000')
    const cleared = () => ['HY370-5', 'HY370-12', 'SM520-16'].filter(isCleared)
    expect(cleared()).toEqual(['HY370-5'])
    // the 12 mm group has no past uploads
    fireEvent.click(within(screen.getByTestId('stock-HY370-12')).getByLabelText('Edit stock sizes of HY370 12 mm'))
    expect(screen.getByTestId('stock-HY370-12').textContent).toContain('No Plate uploads for this grade and thickness yet')
    // new files: not read again
    drop([nc('SP-1.nc1')])
    await waitFor(() => expect(api.readPlateNc).toHaveBeenCalledTimes(2))
    expect(used).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await waitFor(() => expect(nest.mock.calls.length).toBeGreaterThanOrEqual(6))
    // the only POSTs are parse (mocked) and nest (mocked): nothing went to the server, nothing was written
    for (const w of writes) expect(w).not.toHaveBeenCalled()
  })

  it('Run waits while the BOM is being read: a run cannot use the NC1 quantities by mistake', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    let came: (v: api.PlateBomResult) => void = () => {}
    vi.spyOn(api, 'getPlateBom').mockReturnValue(new Promise(res => { came = res }))
    await open()
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    await pickZone()
    await waitFor(() => expect(screen.getByTestId('run-reason').textContent).toBe('Wait for the BOM quantities'))
    expect((screen.getByRole('button', { name: /Run nesting/ }) as HTMLButtonElement).disabled).toBe(true)
    came({ zone: { id: 70, code: 'Z05', label: 'Test zone 5' }, revisions: [{ subZone: null, revision: 1 }], rows: [], shapes: { rows: 0, pieces: 0 } })
    await waitFor(() => expect(screen.queryByTestId('run-reason')).toBeNull())
  })

  it('ST-005: a plate row opens its 2D view with the NC1 outline joined by mark key; an edge margin change closes it', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    const geo = { outer: [{ x: 0, y: 0, r: 0 }, { x: 320, y: 0, r: 0 }, { x: 320, y: 145, r: 0 }, { x: 0, y: 145, r: 0 }], inner: [], holes: [{ x: 50, y: 70, d: 18 }] }
    vi.spyOn(api, 'readPlateNc').mockResolvedValue({ ...RESULT, parts: RESULT.parts.map(p => (p.mark === 'SP-2' ? { ...p, geometry: geo } : p)) })
    vi.spyOn(api, 'nestPlateGroup').mockImplementation(async r => {
      const base = res(r.grade!, r.thicknessMm, 1, 2, 9, 1)
      // the server may write the mark differently: the join ignores case and spaces (markKey)
      return { ...base, parts: [{ mark: 'sp- 2', qty: 2, netAreaM2: 0.045, box: { minX: 0, minY: 0, sizeX: 320, sizeY: 145 } }],
        plates: base.plates.map(p => ({ ...p, marks: [{ mark: 'sp- 2', pcs: 2 }], placements: [{ mark: 'sp- 2', x: 15, y: 15, rotation: 0 as const }, { mark: 'sp- 2', x: 15, y: 175, rotation: 90 as const }] })) }
    })
    render(<PlateTestPanel />)
    drop([nc('SP-1.nc1')])
    await screen.findByTestId('plate-settings')
    expand()
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await waitFor(() => expect(screen.getByTestId('result-total').textContent).toContain('Total, all groups'))
    openResult('HY370-5')
    fireEvent.click(screen.getByTestId('view-HY370-5-1'))
    const pv = screen.getByRole('dialog', { name: 'Plate 1 · HY370 · 5 mm' })
    const pieces = within(pv).getAllByTestId(/^part-/)
    expect(pieces).toHaveLength(2)
    expect(within(pv).queryByTestId('plate-missing')).toBeNull()
    expect(pieces[0].getAttribute('d')).toBe('M0,0 L320,0 L320,145 L0,145 L0,0 Z M41,70 A9 9 0 1 0 59,70 A9 9 0 1 0 41,70 Z')
    expect(within(pv).getByText('Edge margin 12.5 mm + kerf 2.5 mm')).toBeTruthy()
    type(screen.getByTestId('margin-5'), '10')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('QA D1: a refused value turns the border red; after a good value it is the normal grey solid border again', async () => {
    await open()
    const k = screen.getByTestId('kerf-12') as HTMLInputElement
    type(k, '-1')
    expect(k.style.borderColor).toBe('var(--color-ssi-400)')
    type(k, '4')
    expect([k.style.borderWidth, k.style.borderStyle, k.style.borderColor]).toEqual(['1px', 'solid', 'var(--color-chrome-200)'])
  })

  it('reviewer L1: groups read after the kerf table arrived get their kerf, even when that read started before it', async () => {
    let kerfsCame: (v: cpApi.CuttingPlanKerf[]) => void = () => {}
    vi.mocked(cpApi.getKerfs).mockReturnValue(new Promise(res => { kerfsCame = res }))
    let secondCame: (v: api.PlateParseResult) => void = () => {}
    const first = { ...RESULT, parts: RESULT.parts.slice(0, 1), groups: RESULT.groups.slice(0, 1) }
    vi.spyOn(api, 'readPlateNc').mockResolvedValueOnce(first).mockReturnValueOnce(new Promise(res => { secondCame = res }))
    render(<PlateTestPanel />)
    drop([nc('SP-2.nc1')])
    await screen.findByTestId('plate-settings')
    expand()
    drop([nc('SP-1.nc1')]) // its read is still out when the kerf table comes
    kerfsCame(KERFS)
    await waitFor(() => expect((screen.getByTestId('kerf-5') as HTMLInputElement).value).toBe('2.5'))
    secondCame(RESULT)
    await waitFor(() => expect((screen.getByTestId('kerf-16') as HTMLInputElement).value).toBe('2.5'))
    expect((screen.getByTestId('kerf-12') as HTMLInputElement).value).toBe('2.5')
  })

  it('reviewer L2: a non-400 error for a group cleared while it ran is dropped too', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    let fail: (e: unknown) => void = () => {}
    vi.spyOn(api, 'nestPlateGroup')
      .mockReturnValueOnce(new Promise((_res, rej) => { fail = rej }))
      .mockImplementation(async r => res(r.grade!, r.thicknessMm, 1, 2, 9, 1))
    await open()
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await screen.findAllByText('Nesting…') // the result line and the running group's badge
    fireEvent.click(within(screen.getByTestId('stock-HY370-5')).getByLabelText('Use 1,480 × 6,000 for HY370 5 mm')) // clears HY370 5 mm
    fail(new AxiosError('boom', '500', undefined, undefined, { status: 500, data: { message: 'Server fell over' } } as AxiosResponse))
    await waitFor(() => expect(screen.getByTestId('result-total').textContent).toContain('Total, 2 of 3 groups'))
    expect(screen.queryByText('Server fell over')).toBeNull()
    expect(isCleared('HY370-5')).toBe(true)
  })

  it('a network error on every group: one toast, results unchanged, Run ready again', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    vi.spyOn(api, 'nestPlateGroup').mockRejectedValue(new Error('Network Error'))
    await open()
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('plate-result')).toBeNull() // the result card stays on its hint line, no table
    expect(screen.getByTestId('plate-result-totals').textContent).toContain('press Run nesting to see the plates to cut')
    expect((screen.getByRole('button', { name: /Run nesting/ }) as HTMLButtonElement).disabled).toBe(false)
  })

  // CPP-ST-036: limits checked before sending (CPP-D-49 a), qty 0 left out (CPP-D-01), a DTO 400 in words. Synthetic marks.
  it('CPP-ST-036: a mark over 10,000 pcs is not sent and says why; qty 0 is listed; a DTO 400 has no field path; the card counts the job', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    vi.spyOn(api, 'readPlateNc').mockResolvedValue({ ...RESULT, parts: [part('SYN-HUGE', 'HY370', 5, 999999), part('SYN-0', 'HY370', 12, 0), part('SYN-1', 'HY370', 12, 4), part('SP-10', 'SM520', 16, 2)],
      groups: [{ ...RESULT.groups[0], pieces: 999999 }, { ...RESULT.groups[1], parts: 2, pieces: 4 }, RESULT.groups[2]] })
    const nest = vi.spyOn(api, 'nestPlateGroup')
      .mockResolvedValueOnce(res('HY370', 12, 1, 4, 9.144, 0.18))
      .mockRejectedValueOnce(new AxiosError('bad', '400', undefined, undefined, { status: 400, data: { message: ['parts.0.qty must not be greater than 10000'] } } as AxiosResponse))
    render(<PlateTestPanel />)
    drop([nc('SP-1.nc1')])
    await screen.findByTestId('plate-settings')
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await waitFor(() => expect(nest).toHaveBeenCalledTimes(2))
    await screen.findByTestId('plate-result-totals')
    expect(nest.mock.calls.map(c => `${c[0].grade}|${c[0].thicknessMm}`)).toEqual(['HY370|12', 'SM520|16'])
    expect(nest.mock.calls[0][0].parts.map(p => p.mark)).toEqual(['SYN-1'])
    expect(screen.getByTestId('result-group-HY370-5').textContent).toContain('Not run')
    for (const t of ['HY370-5', 'HY370-12', 'SM520-16']) openResult(t) // layout C: the reasons are in the opened groups
    expect(screen.getByTestId('blocked-HY370-5').textContent).toBe('SYN-HUGE: 999,999 pcs is over the limit of 10,000 pcs per markFix the quantity in the NC1 file or the BOM, then run again.')
    expect(screen.getByTestId('skipped-HY370-12').textContent).toBe('SYN-0: qty 0 - not nested')
    expect(screen.getByTestId('error-SM520-16').textContent).toBe('Error')
    const sm = screen.getByTestId('group-body-SM520-16').textContent!
    expect(sm).toContain('SM520 · 16 mm: could not nest this group. Check its values in step 2.')
    expect(sm).not.toContain('parts.')
    expect(screen.getByTestId('plate-result-totals').textContent).toContain('4 of 1,000,005')
    expect(screen.getByTestId('plate-result-totals').textContent).toContain('2 of 3 groups have no result')
    // only groups with no result: molten-600, as the Total row
    expect((screen.getByText('· 4 of 1,000,005 pcs') as HTMLElement).style.color).toBe('var(--color-molten-600)')
  })

  // CPP-ST-039: the per-size edge margin in the stock editor; a change clears only that group (AC5)
  it('CPP-ST-039: a size margin is typed and checked, sent only for that size, shown in the summary; changing it clears only its group', async () => {
    vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
    const nest = vi.spyOn(api, 'nestPlateGroup').mockImplementation(async r => res(r.grade!, r.thicknessMm, 1, 2, 9, 1))
    await open()
    await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
    expect(screen.getByTestId('plate-settings').textContent).not.toContain('unless the size has its own')
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await waitFor(() => expect(screen.getByTestId('result-total').textContent).toContain('Total, all groups'))
    const row = screen.getByTestId('stock-HY370-5')
    fireEvent.click(within(row).getByLabelText('Edit stock sizes of HY370 5 mm'))
    expect(within(row).getByTestId('stock-edit-head').textContent).toBe('UseWidth × Length (mm)Edge margin (mm)')
    expect(tipOf('About edge margin of a size for HY370 5 mm')).toBe("Leave empty to use this thickness's Edge margin. Type a smaller value for a narrow strip the factory cuts close to the edge.")
    const m1 = within(row).getByLabelText('Size 1 edge margin (mm) for HY370 5 mm') as HTMLInputElement
    expect(m1.placeholder).toBe('12.5')
    type(m1, '501')
    expect(within(row).getByRole('alert').textContent).toBe('Must be 500 or less')
    expect(m1.value).toBe('')
    expect(screen.getByTestId('result-total').textContent).toContain('Total, all groups') // a refused value clears nothing
    type(m1, '2.5')
    // AC5: only this group's result is cleared
    await waitFor(() => expect(screen.getByTestId('result-total').textContent).toContain('Total, 2 of 3 groups'))
    fireEvent.click(within(row).getByText('Done'))
    expect(row.textContent).toContain('1,524 × 6,000 · edge 2.5')
    nest.mockClear()
    fireEvent.click(screen.getByRole('button', { name: /Run nesting/ }))
    await waitFor(() => expect(nest).toHaveBeenCalledTimes(3))
    expect(nest.mock.calls[0][0].stock).toEqual([{ widthMm: 1524, lengthMm: 6000, marginMm: 2.5 }, { widthMm: 1480, lengthMm: 6000 }, { widthMm: 1480, lengthMm: 5900 }])
    expect(nest.mock.calls[0][0].marginMm).toBe(12.5)
  })

  // CPP-ST-037: no NC1 mark in the zone's BOM. Synthetic project, zones and marks (CPP-D-12).
  describe('CPP-ST-037: zone probably wrong', () => {
    const bomOf = (marks: string[]): api.PlateBomResult => ({ zone: { id: 70, code: 'Z05', label: 'Test zone 5' }, revisions: [{ subZone: null, revision: 1 }], rows: marks.map(m => ({ mark: m, profile: 'PL5', grade: 'HY370', thicknessMm: 5, qty: 3 })), shapes: { rows: 0, pieces: 0 } })
    const runBtn = () => screen.getByRole('button', { name: /Run nesting/ }) as HTMLButtonElement
    const start = async (bom: api.PlateBomResult | ((z: number) => api.PlateBomResult)) => {
      vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
      vi.spyOn(api, 'getPlateBom').mockImplementation(async (_p, z) => (typeof bom === 'function' ? bom(z) : bom))
      await open()
      await pickZone()
    }

    it('none matched: the warning names the count and the zone, first in the box; Run is off with its reason; the tick turns Run on and keeps the lists', async () => {
      await start(bomOf(['OTHER-1', 'OTHER-2']))
      const box = await screen.findByTestId('plate-warnings')
      await waitFor(() => expect(within(box).getByTestId('plate-no-match')).toBeTruthy())
      expect(within(box).getByTestId('plate-no-match').textContent).toBe('None of the 3 NC1 marks is in the BOM of zone Z05 · Test zone 5. The zone may be wrong.Use NC1 quantities')
      expect(box.firstElementChild).toBe(within(box).getByTestId('plate-no-match'))
      await waitFor(() => expect(screen.getAllByText('Ready')).toHaveLength(3))
      expect(screen.getByTestId('run-reason').textContent).toBe('Check the zone, or tick Use NC1 quantities')
      expect(runBtn().disabled).toBe(true)
      fireEvent.click(screen.getByLabelText('Use NC1 quantities'))
      expect(screen.queryByTestId('run-reason')).toBeNull()
      expect(runBtn().disabled).toBe(false)
      expect(box.textContent).toContain('No NC file: 2 marks - not nested')
      expect(box.textContent).toContain('Not in the BOM: 3 marks - NC1 qty kept')
      expect(screen.getByTestId('plate-parts').textContent).toContain('30 pcs') // NC1 24 + 4 + 2
    })

    it('a zone change clears the tick and checks the new BOM; one match gives no warning and Run follows the usual rules', async () => {
      await start(z => (z === 70 ? bomOf(['OTHER-1']) : bomOf(['sp - 2', 'OTHER-1'])))
      fireEvent.click(await screen.findByLabelText('Use NC1 quantities'))
      await pickZone(71)
      await waitFor(() => expect(screen.queryByTestId('plate-no-match')).toBeNull())
      await waitFor(() => expect(runBtn().disabled).toBe(false))
      await pickZone(70)
      await waitFor(() => expect((screen.getByLabelText('Use NC1 quantities') as HTMLInputElement).checked).toBe(false))
      expect(screen.getByTestId('run-reason').textContent).toContain('Check the zone, or tick Use NC1 quantities')
    })

    it('a zone with no BOM: the no-BOM note shows, not this warning; one NC1 mark: the singular text', async () => {
      await start({ ...bomOf([]), revisions: [] })
      await waitFor(() => expect(screen.getByTestId('plate-bom-status').textContent).toContain('No BOM for this zone. The NC1 quantities are used.'))
      expect(screen.queryByTestId('plate-no-match')).toBeNull()
      cleanupAll()
      vi.mocked(cpApi.getKerfs).mockResolvedValue(KERFS)
      vi.spyOn(api, 'readPlateNc').mockResolvedValue({ ...RESULT, parts: [part('SP-2', 'HY370', 5, 24)], groups: [RESULT.groups[0]] })
      vi.spyOn(api, 'getPlateBom').mockResolvedValue(bomOf(['OTHER-1']))
      render(<PlateTestPanel />)
      drop([nc('SP-2.nc1')])
      await screen.findByTestId('plate-settings')
      await pickZone()
      await waitFor(() => { openWarnings(); expect(screen.getByTestId('plate-no-match').textContent).toBe('The NC1 mark is not in the BOM of zone Z05 · Test zone 5. The zone may be wrong.Use NC1 quantities') })
    })
  })
})
