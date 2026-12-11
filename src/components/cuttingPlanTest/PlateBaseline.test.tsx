import { render as rtlRender, screen, waitFor, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PlateBaseline, BASELINE_TIP, OUR_TIP } from './PlateBaseline'
import * as api from '../../api/cutting-plan-plate-test'
import type { PlateNestResult } from '../../api/cutting-plan-plate-test'

// CPP-ST-006: the compare card. Synthetic data only (CPP-D-12).
vi.mock('../../api/cutting-plan-plate-test', async orig => ({ ...(await orig<typeof api>()), getPlateBaseline: vi.fn() }))

const render = (ui: React.ReactElement) => rtlRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>)
const G1 = { grade: 'HY370', thicknessMm: 8 }
const G2 = { grade: 'SM520', thicknessMm: 16 }
const res = (g: { grade: string; thicknessMm: number }): PlateNestResult => ({
  ...g, spacingMm: 0, marginMm: 0, kerfMm: 0, parts: [],
  plates: [
    { no: 1, widthMm: 1000, lengthMm: 2000, repeat: 2, netAreaM2: 1.5, plateAreaM2: 2, nestingPct: 75, usedLengthMm: 2000, pieces: 1, marks: [], placements: [] },
    { no: 2, widthMm: 1524, lengthMm: 12000, repeat: 1, netAreaM2: 9, plateAreaM2: 18.288, nestingPct: 49, usedLengthMm: 12000, pieces: 1, marks: [], placements: [] },
  ],
  totals: { plates: 3, pieces: 2, plateAreaM2: 0, netAreaM2: 0, nestingPct: 0, stockMix: [] }, tooBig: [], unplaced: [], cutShort: false,
})
const results = { 'HY370|8': { result: res(G1) }, 'SM520|16': { result: res(G2) } }
const BASE = [{ grade: 'HY370', thicknessMm: 8, plates: 1234, medianPct: 90.04, p25Pct: 85, p75Pct: 95, }]

afterEach(() => vi.mocked(api.getPlateBaseline).mockReset())

describe('PlateBaseline card (CPP-ST-006)', () => {
  it('matched group: median, middle half, plate count; unmatched: the no-plates line; headers and row label', async () => {
    vi.mocked(api.getPlateBaseline).mockResolvedValue(BASE)
    render(<PlateBaseline groups={[G1, G2]} results={results} />)
    await screen.findByText('90.0%')
    expect(screen.getByText('Compare with uploaded plates')).toBeTruthy()
    expect(screen.getByText('85.0–95.0%')).toBeTruthy()
    expect(screen.getByText('1,234')).toBeTruthy()
    expect(screen.getAllByText('No uploaded plates to compare')).toHaveLength(1)
    expect(screen.getByText('Uploaded plates, same grade and thickness')).toBeTruthy()
    expect(screen.getByText('Our % nesting (plate less kept remnants)')).toBeTruthy()
    expect(screen.getByText('Group / plate')).toBeTruthy()
    expect(screen.getAllByText('Row 1 · 1,000 × 2,000 mm · 2 plates').length).toBe(2)
    expect(screen.getAllByText('Row 2 · 1,524 × 12,000 mm · 1 plate').length).toBe(2)
    // our figures: row 1 = 1.5 / 2.0, group = (1.5x2 + 9) / (2x2 + 18.288)
    expect(screen.getAllByText('75.0%').length).toBe(2)
  })

  it('both ⓘ texts say what they should', async () => {
    vi.mocked(api.getPlateBaseline).mockResolvedValue(BASE)
    render(<PlateBaseline groups={[G1]} results={results} />)
    await screen.findByText('90.0%')
    fireEvent.click(screen.getByRole('button', { name: /Compare with uploaded plates/ })) // layout C: folded; a tooltip shows only when open
    fireEvent.mouseEnter(screen.getByLabelText('About uploaded plates'))
    expect(screen.getByRole('tooltip').textContent).toBe(BASELINE_TIP)
    expect(BASELINE_TIP).toContain('include remnant-size plates')
    expect(BASELINE_TIP).toContain('Few plates make a weak comparison')
    fireEvent.mouseEnter(screen.getByLabelText('About our % nesting'))
    expect(screen.getAllByRole('tooltip').map(t => t.textContent)).toContain(OUR_TIP)
    expect(OUR_TIP).not.toContain('last part')
  })

  it('loading shows Reading uploaded plates…, our figure at once', () => {
    vi.mocked(api.getPlateBaseline).mockReturnValue(new Promise(() => {}))
    render(<PlateBaseline groups={[G1]} results={results} />)
    expect(screen.getByTestId('plate-baseline-summary').textContent).toBe('Reading uploaded plates…') // layout C: the folded line says it too
    expect(screen.getAllByText('Reading uploaded plates…')).toHaveLength(2)
    expect(screen.getAllByText('75.0%').length).toBe(1)
  })

  it('a rejected query shows the read-failed line and still our figure', async () => {
    vi.mocked(api.getPlateBaseline).mockRejectedValue(new Error('down'))
    render(<PlateBaseline groups={[G1]} results={results} />)
    await screen.findByText('Could not read the uploaded plates. Reload the page to try again.')
    expect(screen.getAllByText('75.0%').length).toBe(1)
    expect(screen.queryByText('No uploaded plates to compare')).toBeNull()
  })

  it('no group with a result: the card is not shown and nothing is read', () => {
    const { container } = render(<PlateBaseline groups={[G1]} results={{}} />)
    expect(container.innerHTML).toBe('')
    expect(api.getPlateBaseline).not.toHaveBeenCalled()
  })

  it('no green, red or amber token in the card (the read-failed line apart)', async () => {
    vi.mocked(api.getPlateBaseline).mockResolvedValue(BASE)
    render(<PlateBaseline groups={[G1, G2]} results={results} />)
    await screen.findByText('90.0%')
    await waitFor(() => expect(screen.getByTestId('plate-baseline')).toBeTruthy())
    expect(screen.getByTestId('plate-baseline').innerHTML).not.toMatch(/green-|ssi-|molten-|red|amber/)
  })
})
