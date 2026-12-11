import { render as rtlRender, screen, waitFor, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlateCompare, SP_ROW_TIP, SP_UPLOADS_TIP } from './PlateCompare'
import * as api from '../../api/cutting-plan-plate-test'
import type { PlateNestResult } from '../../api/cutting-plan-plate-test'

// CPP-ST-034: the compare card. Synthetic data only (CPP-D-12).
vi.mock('../../api/cutting-plan-plate-test', async orig => ({ ...(await orig<typeof api>()), getPlateSpUploads: vi.fn(), getPlateSpUpload: vi.fn() }))

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
const wrap = (ui: React.ReactElement) => <QueryClientProvider client={client}>{ui}</QueryClientProvider>
const render = (ui: React.ReactElement) => { const v = rtlRender(wrap(ui)); return { ...v, rerender: (next: React.ReactElement) => v.rerender(wrap(next)) } }
const G = { grade: 'TG1', thicknessMm: 8 }
const RESULT = {
  ...G, spacingMm: 10, marginMm: 10, kerfMm: 2,
  parts: [{ mark: 'P-1', qty: 10, netAreaM2: 1, box: { minX: 0, minY: 0, sizeX: 1, sizeY: 1 } }],
  plates: [{ no: 1, widthMm: 1500, lengthMm: 6000, repeat: 2, pieces: 5, plateAreaM2: 9, netAreaM2: 7.25, nestingPct: 80, usedLengthMm: 5000, marks: [{ mark: 'P-1', pcs: 5 }], placements: [],
    leftover: { remnants: [{ no: 1 }], cuts: [], remnantAreaM2: 0.9, remnantKg: 0, scrapAreaM2: 0, scrapKg: 0, kgPerM2: 62.8, cutMm: 0 } }],
  totals: { plates: 2, pieces: 10, plateAreaM2: 18, netAreaM2: 14.5, nestingPct: 80, stockMix: [] }, tooBig: [], unplaced: [], cutShort: false,
} as unknown as PlateNestResult
const UPLOADS = [
  { id: 1, version: '2', revision: '1', lot: 'A', description: null, createDate: '2026-10-12T00:00:00Z', plates: 2 },
  { id: 2, version: '1', revision: '0', lot: null, description: 'ทดสอบ', createDate: '2026-09-03T00:00:00Z', plates: 1 },
]
const plate = (count: number, area: number, pct: number, cut: number | null) => ({ widthMm: 1500, lengthMm: 6000, count, nestAreaM2: area, nestingPct: pct, cutLengthMm: cut, technology: null })
const DATA: Record<number, api.PlateSpUploadData> = {
  1: { id: 1, groups: [{ grade: 'TG1', thicknessMm: 8, plates: [plate(2, 8, 80, 30000)], marks: [{ mark: 'P-1', nested: 6 }], remnants: [{ widthMm: 400, lengthMm: 1500, areaM2: 0.6, count: 1 }, { widthMm: 100, lengthMm: 500, areaM2: 0.05, count: 3 }] }] },
  2: { id: 2, groups: [{ grade: 'TG1', thicknessMm: 8, plates: [plate(1, 8, 75, null)], marks: [{ mark: 'P-1', nested: 4 }], remnants: [] }] },
}
const base = { projectId: 1, zoneId: 2, groups: [G], remnant: { minShortMm: 106, minLongMm: 1000 }, onUseSizes: vi.fn() }
const withResult = { 'TG1|8': { result: RESULT } }

afterEach(() => { client.clear(); vi.mocked(api.getPlateSpUploads).mockReset(); vi.mocked(api.getPlateSpUpload).mockReset() })

async function pickBoth() {
  vi.mocked(api.getPlateSpUploads).mockResolvedValue(UPLOADS)
  vi.mocked(api.getPlateSpUpload).mockImplementation(async id => DATA[id])
  const view = render(<PlateCompare {...base} mode="most-parts" results={withResult} />)
  await screen.findByTestId('compare-picker')
  fireEvent.click(screen.getByTestId('compare-pick-all'))
  return view
}

describe('PlateCompare (CPP-ST-034)', () => {
  it('no result yet: the picker is not offered, one line says why', () => {
    render(<PlateCompare {...base} mode="most-parts" results={{}} />)
    expect(screen.getByText('Run nesting first, then pick the uploads.')).toBeTruthy()
    expect(api.getPlateSpUploads).not.toHaveBeenCalled()
  })

  it('a zone with no upload says No matching upload', async () => {
    vi.mocked(api.getPlateSpUploads).mockResolvedValue([])
    render(<PlateCompare {...base} mode="most-parts" results={withResult} />)
    expect((await screen.findAllByText('No matching upload')).length).toBeGreaterThan(0) // layout C: the folded line and the body
    expect(screen.getByTestId('plate-compare-summary').textContent).toContain('No matching upload')
  })

  it('picker lines, Pick all and "{k} of {n} picked · combined"; ticking reads each upload once', async () => {
    await pickBoth()
    expect(screen.getByText('2 of 2 picked · combined')).toBeTruthy()
    expect(screen.getByText('v2 rev 1 · A · 12 Oct 2026 · 2 plates')).toBeTruthy()
    expect(screen.getByText('v1 rev 0 · ทดสอบ · 03 Sep 2026 · 1 plate')).toBeTruthy()
    await screen.findByTestId('compare-summary')
    expect(vi.mocked(api.getPlateSpUpload)).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByTestId('compare-upload-2'))
    expect(screen.getByText('1 of 2 picked · combined')).toBeTruthy()
    expect(vi.mocked(api.getPlateSpUpload)).toHaveBeenCalledTimes(2) // untick fetches nothing
  })

  it('Most parts: judged on plate area, total, chip, counts, group rows, moved remnants', async () => {
    await pickBoth()
    await screen.findByTestId('compare-summary')
    expect(screen.getByText('Most parts · judged on plate area')).toBeTruthy()
    expect(screen.getByTestId('compare-total').textContent).toBe('Total plate area: ours 18.00 m² · Smart Production 27.00 m² · −33.3%')
    expect(screen.getByTestId('compare-total-verdict').textContent).toBe('Win')
    expect(screen.getByTestId('compare-counts').textContent).toBe('1 win · 0 tie · 0 lose · 0 not like-for-like (left out)')
    expect(screen.getByText('Ours · Most parts')).toBeTruthy()
    expect(screen.getByText('3 Smart Production remnants under 106 × 1,000 mm counted as scrap')).toBeTruthy()
    expect(screen.getByText('3 Smart Production remnants counted as scrap in all')).toBeTruthy()
    expect(screen.getByText('– not reported')).toBeTruthy() // upload 2 has no cut length
    expect(screen.queryByText('Scrap + Loss (m²)')).toBeNull()
  })

  it('Most parts + remnants: judged on scrap + loss, extra column, still a verdict with SP Loss not reported', async () => {
    vi.mocked(api.getPlateSpUploads).mockResolvedValue(UPLOADS)
    vi.mocked(api.getPlateSpUpload).mockImplementation(async id => DATA[id])
    render(<PlateCompare {...base} mode="parts-offcut" results={withResult} />)
    await screen.findByTestId('compare-picker')
    fireEvent.click(screen.getByTestId('compare-pick-all'))
    await screen.findByTestId('compare-summary')
    expect(screen.getByText('Most parts + remnants · judged on scrap + loss')).toBeTruthy()
    expect(screen.getByTestId('compare-total').textContent).toBe('Total scrap + loss: ours 1.70 m² · Smart Production 7.60 m² · −77.6%')
    expect(screen.getByText('Scrap + Loss (m²)')).toBeTruthy()
    expect(screen.queryByText('No verdict')).toBeNull()
    expect(screen.getByTestId('compare-verdict-TG1-8').textContent).toBe('Win')
  })

  it('Use upload plate sizes: sets the stock (most plates first) and says to run again', async () => {
    const onUseSizes = vi.fn()
    vi.mocked(api.getPlateSpUploads).mockResolvedValue(UPLOADS)
    vi.mocked(api.getPlateSpUpload).mockImplementation(async id => DATA[id])
    const { rerender } = render(<PlateCompare {...base} onUseSizes={onUseSizes} mode="most-parts" results={withResult} />)
    await screen.findByTestId('compare-picker')
    fireEvent.click(screen.getByTestId('compare-pick-all'))
    fireEvent.click(await screen.findByTestId('compare-use-sizes-TG1-8'))
    expect(onUseSizes).toHaveBeenCalledWith('TG1|8', [{ widthMm: 1500, lengthMm: 6000, use: true }])
    rerender(<PlateCompare {...base} onUseSizes={onUseSizes} mode="most-parts" results={{}} />) // the page clears the group's result on a stock change
    expect(screen.getByText("Stock set to the uploads' 1 size. Run nesting again.")).toBeTruthy()
  })

  it('more than 6 sizes: 6 are filled and the sizes left out are named with their plate counts', async () => {
    const sizes = [[1500, 6000, 9], [1500, 3000, 8], [1200, 3000, 7], [1000, 2000, 6], [1000, 1000, 5], [900, 900, 4], [2000, 12000, 1], [800, 800, 2]]
    const onUseSizes = vi.fn()
    vi.mocked(api.getPlateSpUploads).mockResolvedValue([UPLOADS[0]])
    vi.mocked(api.getPlateSpUpload).mockResolvedValue({ id: 1, groups: [{ grade: 'TG1', thicknessMm: 8, marks: [{ mark: 'P-1', nested: 10 }], remnants: [], plates: sizes.map(([w, l, k]) => ({ ...plate(k, 8, 80, null), widthMm: w, lengthMm: l })) }] })
    const { rerender } = render(<PlateCompare {...base} onUseSizes={onUseSizes} mode="most-parts" results={withResult} />)
    await screen.findByTestId('compare-picker')
    fireEvent.click(screen.getByTestId('compare-upload-1'))
    fireEvent.click(await screen.findByTestId('compare-use-sizes-TG1-8'))
    expect(onUseSizes.mock.calls[0][1]).toHaveLength(6)
    rerender(<PlateCompare {...base} onUseSizes={onUseSizes} mode="most-parts" results={{}} />)
    expect(screen.getByText("Stock set to 6 of the uploads' 8 sizes. Run nesting again. Left out: 900 × 900 (4 plates) · 800 × 800 (2 plates).")).toBeTruthy()
  })

  it('same mark in two picked uploads: one warning block; none when only one is picked', async () => {
    await pickBoth()
    const box = await screen.findByTestId('compare-duplicates')
    expect(box.textContent).toBe('Same mark in more than one picked uploadP-1 (TG1 8 mm): v2 rev 1, v1 rev 0If one upload replaces another, untick the old one.')
    fireEvent.click(screen.getByTestId('compare-upload-2'))
    await waitFor(() => expect(screen.queryByTestId('compare-duplicates')).toBeNull())
  })

  it('a mark that differs: Not like-for-like chip, the lines, and the group is left out of the total', async () => {
    vi.mocked(api.getPlateSpUploads).mockResolvedValue([UPLOADS[0]])
    vi.mocked(api.getPlateSpUpload).mockImplementation(async id => DATA[id])
    render(<PlateCompare {...base} mode="most-parts" results={withResult} />)
    await screen.findByTestId('compare-picker')
    fireEvent.click(screen.getByTestId('compare-upload-1')) // SP nested 6, ours 10
    await screen.findByTestId('compare-summary')
    expect(screen.getByTestId('compare-verdict-TG1-8').textContent).toBe('Not like-for-like')
    expect(screen.getByText('P-1: ours 10 pcs, Smart Production 6 pcs')).toBeTruthy()
    expect(screen.getByText('Left out of the total.')).toBeTruthy()
    expect(screen.getByTestId('compare-total').textContent).toBe('No like-for-like group to total')
    expect(screen.getByTestId('compare-counts').textContent).toBe('0 win · 0 tie · 0 lose · 1 not like-for-like (left out)')
  })

  it('one upload fails: it is named on its own, the other still counts', async () => {
    vi.mocked(api.getPlateSpUploads).mockResolvedValue(UPLOADS)
    vi.mocked(api.getPlateSpUpload).mockImplementation(async id => { if (id === 2) throw new Error('boom'); return DATA[id] })
    render(<PlateCompare {...base} mode="most-parts" results={withResult} />)
    await screen.findByTestId('compare-picker')
    fireEvent.click(screen.getByTestId('compare-pick-all'))
    expect(await screen.findByText('Could not read v1 rev 0: boom. Untick it or try again.')).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId('compare-summary')).toBeTruthy())
  })

  it('result cleared after a run: Run nesting again to compare', async () => {
    vi.mocked(api.getPlateSpUploads).mockResolvedValue(UPLOADS)
    const { rerender } = render(<PlateCompare {...base} mode="most-parts" results={withResult} />)
    await screen.findByTestId('compare-picker')
    rerender(<PlateCompare {...base} mode="most-parts" results={{}} />)
    expect(await screen.findByText('Run nesting again to compare')).toBeTruthy()
  })

  it('the two ⓘ texts say what they should', async () => {
    await pickBoth()
    await screen.findByTestId('compare-summary')
    const fold = screen.getByRole('button', { name: /Compare with Smart Production/ })
    if (fold.getAttribute('aria-expanded') !== 'true') fireEvent.click(fold) // layout C: a tooltip shows only when the section is open
    fireEvent.mouseEnter(screen.getByLabelText('About Smart Production uploads'))
    expect(screen.getByRole('tooltip').textContent).toBe(SP_UPLOADS_TIP)
    fireEvent.mouseLeave(screen.getByLabelText('About Smart Production uploads'))
    fireEvent.mouseEnter(screen.getByLabelText('About Smart Production remnants'))
    expect(screen.getByRole('tooltip').textContent).toBe(SP_ROW_TIP)
  })
})
