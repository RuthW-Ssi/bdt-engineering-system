import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AxiosError, type AxiosResponse } from 'axios'
import { toast } from 'sonner'
import { vi } from 'vitest'
import { PlateTestPanel } from './PlateTestPanel'
import * as api from '../../api/cutting-plan-plate-test'
import type { PlatePart } from '../../api/cutting-plan-plate-test'

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const part = (mark: string, grade: string | null, t: number, qty: number, holes: PlatePart['holes'] = []): PlatePart => ({
  mark, file: `${mark}.nc1`, grade, profile: `PL${t}`, thicknessMm: t, lengthMm: 320, widthMm: 145, qty, unitWeightKgM2: t * 7.85,
  areaM2: 0.0464, weightKg: 0.0464 * t * 7.85, cutLengthMm: 1206.46, holes, cutouts: 0, geometry: { outer: [], inner: [], holes: [] },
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

describe('PlateTestPanel', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.mocked(toast.error).mockClear() })

  it('starts empty: drop zone and one hint line, no table', () => {
    render(<PlateTestPanel />)
    expect(screen.getByText('Each file becomes one row, grouped by grade and thickness.')).toBeTruthy()
    expect(screen.queryByTestId('plate-parts')).toBeNull()
  })

  it('one row per part, grouped by grade + thickness, and the left-out files named with their reason', async () => {
    const read = vi.spyOn(api, 'readPlateNc').mockResolvedValue(RESULT)
    render(<PlateTestPanel />)
    drop([nc('SP-1.nc1'), nc('SP-2.nc1'), nc('SP-10.nc1'), nc('broken.nc1'), nc('plan.dxf')])
    await screen.findByTestId('plate-parts')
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

    const warn = screen.getByTestId('plate-warnings')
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
    const warn = screen.getByTestId('plate-warnings').textContent
    expect(warn).toContain('big.nc1 - File exceeds 16 KB (70 KB)')
    expect(warn).toContain('big.dxf - Unsupported format .dxf') // a wrong type keeps its own reason, even when big
    expect(screen.getByText('No plate parts read. Check the files listed above.')).toBeTruthy()
    expect(screen.queryByTestId('plate-totals')).toBeNull()
  })

  it('only non-plate NC files dropped: nothing listed, so "No plate files found." instead of "Check the files listed above."', async () => {
    vi.spyOn(api, 'readPlateNc').mockResolvedValue({ files: 0, parts: [], groups: [], warnings: [] })
    render(<PlateTestPanel />)
    drop([nc('angle.nc1'), nc('beam.nc1')])
    await waitFor(() => expect(screen.getByText('No plate files found.')).toBeTruthy())
    expect(screen.queryByText('No plate parts read. Check the files listed above.')).toBeNull()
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
})
