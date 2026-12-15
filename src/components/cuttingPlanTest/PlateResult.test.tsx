import { fireEvent, render, screen, within } from '@testing-library/react'
import { PlateResult } from './PlateResult'
import type { PlateNestResult } from '../../api/cutting-plan-plate-test'

// CPP-ST-007 AC2: machine time in each plate row and in the group and job Total rows. Synthetic, box-only pieces.
const GROUP = { grade: 'HY370', thicknessMm: 12, pieces: 3 }
const K = 'HY370|12'
const res = (): PlateNestResult => ({
  grade: 'HY370', thicknessMm: 12, spacingMm: 9.5, marginMm: 10, kerfMm: 3,
  parts: [
    { mark: 'A-1', qty: 4, netAreaM2: 0.08, box: { minX: 0, minY: 0, sizeX: 4000, sizeY: 1000 } },
    { mark: 'B-2', qty: 1, netAreaM2: 0.03, box: { minX: 0, minY: 0, sizeX: 300, sizeY: 100 } },
  ],
  plates: [
    { no: 1, widthMm: 1524, lengthMm: 6000, repeat: 2, pieces: 1, plateAreaM2: 9.144, netAreaM2: 0.08, nestingPct: 1, usedLengthMm: 4000,
      marks: [{ mark: 'A-1', pcs: 1 }], placements: [{ mark: 'A-1', x: 0, y: 0, rotation: 0 }] },
    { no: 2, widthMm: 1524, lengthMm: 6000, repeat: 1, pieces: 2, plateAreaM2: 9.144, netAreaM2: 0.11, nestingPct: 1, usedLengthMm: 4000,
      marks: [{ mark: 'A-1', pcs: 1 }, { mark: 'B-2', pcs: 1 }], placements: [{ mark: 'A-1', x: 0, y: 0, rotation: 0 }, { mark: 'B-2', x: 4100, y: 0, rotation: 0 }] },
  ],
  totals: { plates: 3, pieces: 4, plateAreaM2: 27.432, netAreaM2: 0.27, nestingPct: 1, stockMix: [] },
  tooBig: [], unplaced: [], cutShort: false,
})
const M12 = { cutFeedMmMin: 2200, rapidFeedMmMin: 10000, pierceMin: 0.1 }
const mc = (cut: number | null) => ({ byThickness: { 12: { ...M12, cutFeedMmMin: cut } }, marking: false })
const view = (r: PlateNestResult, machine: ReturnType<typeof mc>) =>
  <PlateResult groups={[GROUP]} results={{ [K]: { result: r } }} running={null} geometry={new Map()} machine={machine} />
// layout C (Tao 2026-12-11): a group row opens to its plate rows; the plate's own machine time is in the View dialog
const openGroup = () => fireEvent.click(screen.getByTestId('result-group-HY370-12'))
const onePlate = (): PlateNestResult => { const r = res(); r.plates = [r.plates[0]]; return r }

describe('PlateResult machine time (CPP-ST-007, layout C)', () => {
  it('the group table ends with Not nested; the machine time is in the opened group\'s Total row', () => {
    render(view(res(), mc(2200)))
    const ths = screen.getAllByRole('columnheader').filter(h => h.textContent)
    expect(ths.map(h => h.textContent)).toEqual(['Group', 'Plates', '% used', 'Steel used', 'Remnants', 'Not nested'])
    expect(screen.queryByTestId('result-total-machine-HY370-12')).toBeNull()
    openGroup()
    expect(screen.getByTestId('result-total-machine-HY370-12').textContent).toMatch(/^[\d,.]+ min$/)
  })

  it('Total = plate rows x repeat: one 4,000 x 1,000 outline, 2 plates = (10,000 / 2,200 + 0.1) x 2 = 9.3 min', () => {
    render(view(onePlate(), mc(2200)))
    openGroup()
    expect(screen.getByTestId('result-total-machine-HY370-12').textContent).toBe('9.3 min')
  })

  it('a machine change updates the minutes (no new run)', () => {
    const r = onePlate()
    const { rerender } = render(view(r, mc(2200)))
    openGroup()
    rerender(view(r, mc(1100)))
    expect(screen.getByTestId('result-total-machine-HY370-12').textContent).toBe('18.4 min') // (10,000 / 1,100 + 0.1) x 2 = 18.38
  })

  it('an empty cut feed, or a plate whose path cannot be worked out: no minutes', () => {
    const { unmount } = render(view(res(), mc(null)))
    openGroup()
    expect(screen.getByTestId('result-total-machine-HY370-12').textContent).toBe('')
    unmount()
    const r = res()
    r.plates[1].placements[1].mark = 'Z-9' // not in result.parts
    render(view(r, mc(2200)))
    openGroup()
    expect(screen.getByTestId('result-total-machine-HY370-12').textContent).toBe('')
  })
})

// CPP-ST-058 (CPP-D-116 a): Steel used = plate area minus the rectangular remnants, m² and kg, in the plate row and in both Total rows
describe('PlateResult Steel used (CPP-ST-058)', () => {
  const rem = (no: number, areaM2: number) => ({ no, kind: 'strip' as const, shape: 'rectangle' as const, pts: [], widthMm: 1, lengthMm: 1, sidesMm: null, acrossMm: null, areaM2, weightKg: 0 })
  const lo = (r: ReturnType<typeof rem>[]) => ({ remnants: r, cuts: [], remnantAreaM2: r.reduce((a, x) => a + x.areaM2, 0), remnantKg: 0, scrapAreaM2: 0, scrapKg: 0, kgPerM2: 94.2, cutMm: 0 })
  const withLeftover = (): PlateNestResult => {
    const r = res()
    r.plates[0].leftover = lo([rem(1, 3.81), rem(2, 1.834)]) // repeat 2: (9.144 - 5.644) x 2 = 7.00 m²
    r.plates[1].leftover = lo([rem(1, 2)]) // repeat 1: 7.144 m²
    return r
  }
  it('header, a row with 2 rectangles (x repeat, 12 mm x 7.85 kg/m²), the group Total and the job Total; the info text', () => {
    render(view(withLeftover(), mc(2200)))
    openGroup()
    fireEvent.mouseEnter(screen.getByLabelText('About steel used')) // the plate table's header (the group table's is "… in the table")
    expect(screen.getByRole('tooltip').textContent).toBe('Plate area minus kept remnants (≥ 0.4 m², ≥ 106 × 1,000 mm)')
    expect(screen.getByTestId('steel-HY370-12-1').textContent).toBe('7.00 m²659 kg')
    expect(screen.getByTestId('steel-HY370-12-2').textContent).toBe('7.14 m²673 kg')
    expect(screen.getByTestId('result-total-steel-HY370-12').textContent).toBe('14.14 m²1,332 kg')
    expect(screen.getByTestId('result-total-steel').textContent).toBe('14.14 m²1,332 kg')
  })
  it('no leftover on the plates: dashes, no Steel used figure', () => {
    render(view(res(), mc(2200)))
    openGroup()
    expect(screen.getByTestId('steel-HY370-12-1').textContent).toBe('-')
    expect(screen.getByTestId('result-total-steel').textContent).toBe('-')
  })
})

describe('PlateResult Plan incomplete and added sizes (CPP-ST-059)', () => {
  it('an added size: the warning copy exactly, and the Added badge on its plate only', () => {
    const r = res()
    r.plates[1] = { ...r.plates[1], added: true }
    r.added = [{ widthMm: 1500, lengthMm: 6000, marks: ['A-1', 'B-2'] }]
    render(view(r, mc(2200)))
    expect(screen.getByTestId('added-group-HY370-12')).toBeTruthy() // ⓘ on the group row
    openGroup()
    expect(screen.getByTestId('added-HY370|12-0').textContent).toBe('Added stock size 1,500 x 6,000 mm for A-1, B-2: too big for every checked size')
    expect(within(screen.getByTestId('added-badge-HY370-12-2')).getByLabelText('About added size')).toBeTruthy() // an ⓘ, no word
    expect(screen.queryByTestId('added-badge-HY370-12-1')).toBeNull()
    expect(screen.queryByTestId('incomplete-HY370|12')).toBeNull()
  })
  it('too-big mark: Plan incomplete with the mark, size and pcs', () => {
    const r = { ...res(), tooBig: [{ mark: 'X-9', qty: 2, sizeX: 9500, sizeY: 400, tried: [{ widthMm: 1524, lengthMm: 6000 }] }] }
    render(view(r, mc(2200)))
    expect(screen.getByTestId('incomplete-HY370|12').textContent).toBe('Plan incomplete')
    openGroup()
    expect(screen.getByTestId('too-big-list-HY370-12').textContent).toBe('Too big for every checked and suggested size:X-9 · 9,500 × 400 mm · 2 pcs')
  })
  it('unplaced at the time limit: Plan incomplete with the mark, size (from parts) and pcs', () => {
    const r = { ...res(), cutShort: true, unplaced: [{ mark: 'A-1', qty: 3 }] }
    render(view(r, mc(2200)))
    expect(screen.getByTestId('incomplete-HY370|12').textContent).toBe('Plan incomplete')
    openGroup()
    expect(screen.getByTestId('unplaced-list-HY370-12').textContent).toBe('Stopped at the time limit:A-1 · 4,000 × 1,000 mm · 3 pcs')
  })
})

// CPP-ST-057: a plate cut from a register remnant
describe('PlateResult remnant plates (CPP-ST-057)', () => {
  it("the size cell reads '500 × 2,000' with a Remnant R-001 badge; the mix line adds how many plates came from remnants", () => {
    const r = res()
    r.plates = [{ ...r.plates[0], no: 1, widthMm: 500, lengthMm: 2000, repeat: 1, remnant: { id: 1, offcutNo: 'R-001' } }, { ...r.plates[1], no: 2, repeat: 1 }]
    r.totals = { ...r.totals, plates: 2, stockMix: [{ widthMm: 1524, lengthMm: 6000, plates: 1 }], remnantPlates: 1 }
    render(view(r, mc(2200)))
    openGroup()
    expect(screen.getByTestId('size-cell-HY370-12-1').textContent).toBe('500 × 2,000Remnant R-001')
    expect(screen.getByTestId('size-cell-HY370-12-2').textContent).toBe('1,524 × 6,000')
    expect(screen.getByTestId('result-total-HY370-12').textContent).toContain('1,524 × 6,000 · 1 plate · 1 from remnants')
  })
})
