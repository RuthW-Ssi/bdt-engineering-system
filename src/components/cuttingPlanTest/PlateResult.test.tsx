import { fireEvent, render, screen, within } from '@testing-library/react'
import { vi } from 'vitest'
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
const view = (r: PlateNestResult, machine: ReturnType<typeof mc>, onRun = () => {}) =>
  <PlateResult groups={[GROUP]} results={{ [K]: { result: r } }} running={null} blockers={[]} geometry={new Map()} machine={machine} onRun={onRun} />
const lines = (id: string) => [...screen.getByTestId(id).querySelectorAll('div')].map(d => d.textContent)
const minOf = (id: string) => Number(lines(id)[0]!.replace(' min', '').replace(/,/g, ''))

describe('PlateResult machine time column (CPP-ST-007)', () => {
  it('header Machine time is the last column and has the info text', () => {
    render(view(res(), mc(2200)))
    const ths = screen.getAllByRole('columnheader').filter(h => h.textContent)
    const last = ths[ths.length - 1]
    expect(last.textContent).toBe('Machine time')
    fireEvent.mouseEnter(within(last).getByLabelText('About machine time'))
    expect(screen.getByRole('tooltip').textContent).toBe('Planned time to cut all plates of this row: cut length ÷ cut feed + rapid length ÷ rapid feed + pierces × pierce time, plus marking when it is on. Uses the machine values of this thickness in step 2; change them and the time updates, no new run. - means a machine value is empty.')
  })

  it('a row shows three lines; row x repeat; group Total = rows; job Total = groups', () => {
    render(view(res(), mc(2200)))
    const r1 = lines('machine-HY370-12-1')
    expect(r1[0]).toMatch(/^[\d,.]+ min$/)
    expect(r1[1]).toMatch(/^cut [\d,.]+ m · rapid [\d,.]+ m$/)
    expect(r1[2]).toBe('2 pierces') // one outline per plate x repeat 2
    expect(lines('machine-HY370-12-2')[2]).toBe('2 pierces')
    // plate 1 alone: 4,000 x 1,000 box outline = 10,000 mm cut, no rapid, 1 pierce -> 10,000/2,200 + 0.1 = 4.6455 min; x2 = 9.291
    expect(r1[0]).toBe('9.3 min')
    expect(r1[1]).toBe('cut 20.0 m · rapid 0.0 m')
    const sum = minOf('machine-HY370-12-1') + minOf('machine-HY370-12-2')
    expect(Math.abs(minOf('result-total-machine-HY370-12') - sum)).toBeLessThan(0.15)
    expect(lines('result-total-machine-HY370-12')[2]).toBe('4 pierces')
    expect(lines('result-total-machine')).toEqual(lines('result-total-machine-HY370-12'))
  })

  it('a machine change updates the numbers and does not run nesting again', () => {
    const onRun = vi.fn()
    const r = res()
    const { rerender } = render(view(r, mc(2200), onRun))
    const before = lines('machine-HY370-12-1')[0]
    rerender(view(r, mc(1100), onRun))
    const after = lines('machine-HY370-12-1')[0]
    expect(after).not.toBe(before)
    expect(after).toBe('18.4 min') // (10,000 / 1,100 + 0.1) x 2 = 18.38
    expect(onRun).not.toHaveBeenCalled()
  })

  it('an empty cut feed: line 1 is a dash in the rows and both Total rows, lengths still shown', () => {
    render(view(res(), mc(null)))
    for (const id of ['machine-HY370-12-1', 'machine-HY370-12-2', 'result-total-machine-HY370-12', 'result-total-machine']) {
      const l = lines(id)
      expect(l[0]).toBe('-')
      expect(l[1]).toMatch(/^cut [\d,.]+ m · rapid/)
    }
  })

  it('a plate whose path cannot be worked out shows a dash in the row and in both Total rows', () => {
    const r = res()
    r.plates[1].placements[1].mark = 'Z-9' // not in result.parts
    render(view(r, mc(2200)))
    expect(screen.getByTestId('machine-HY370-12-2').textContent).toBe('-')
    expect(screen.getByTestId('result-total-machine-HY370-12').textContent).toBe('-')
    expect(screen.getByTestId('result-total-machine').textContent).toBe('-')
    expect(lines('machine-HY370-12-1')[0]).toBe('9.3 min')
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
    const th = screen.getAllByRole('columnheader').find(h => h.textContent === 'Steel used')!
    fireEvent.mouseEnter(within(th).getByLabelText('About steel used'))
    expect(screen.getByRole('tooltip').textContent).toBe('Plate area minus kept remnants (≥ 0.4 m², ≥ 106 × 1,000 mm)')
    expect(screen.getByTestId('steel-HY370-12-1').textContent).toBe('7.00 m²659 kg')
    expect(screen.getByTestId('steel-HY370-12-2').textContent).toBe('7.14 m²673 kg')
    expect(screen.getByTestId('result-total-steel-HY370-12').textContent).toBe('14.14 m²1,332 kg')
    expect(screen.getByTestId('result-total-steel').textContent).toBe('14.14 m²1,332 kg')
  })
  it('no leftover on the plates: dashes, no Steel used figure', () => {
    render(view(res(), mc(2200)))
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
    expect(screen.getByTestId('added-HY370|12-0').textContent).toBe('Added stock size 1,500 x 6,000 mm for A-1, B-2: too big for every checked size')
    expect(screen.getByTestId('added-badge-HY370-12-2').textContent).toBe('Added')
    expect(screen.queryByTestId('added-badge-HY370-12-1')).toBeNull()
    expect(screen.queryByTestId('incomplete-HY370|12')).toBeNull()
  })
  it('too-big mark: Plan incomplete with the mark, size and pcs', () => {
    const r = { ...res(), tooBig: [{ mark: 'X-9', qty: 2, sizeX: 9500, sizeY: 400, tried: [{ widthMm: 1524, lengthMm: 6000 }] }] }
    render(view(r, mc(2200)))
    expect(screen.getByTestId('incomplete-HY370|12').textContent).toBe('Plan incomplete')
    expect(screen.getByTestId('too-big-list-HY370-12').textContent).toBe('Too big for every checked and suggested size:X-9 · 9,500 × 400 mm · 2 pcs')
  })
  it('unplaced at the time limit: Plan incomplete with the mark, size (from parts) and pcs', () => {
    const r = { ...res(), cutShort: true, unplaced: [{ mark: 'A-1', qty: 3 }] }
    render(view(r, mc(2200)))
    expect(screen.getByTestId('incomplete-HY370|12').textContent).toBe('Plan incomplete')
    expect(screen.getByTestId('unplaced-list-HY370-12').textContent).toBe('Stopped at the time limit:A-1 · 4,000 × 1,000 mm · 3 pcs')
  })
})

// CPP-ST-057: a plate cut from a register remnant
describe('PlateResult remnant plates (CPP-ST-057)', () => {
  it("the size cell reads 'Remnant R-001 · 500 × 2,000'; the mix line adds how many plates came from remnants", () => {
    const r = res()
    r.plates = [{ ...r.plates[0], no: 1, widthMm: 500, lengthMm: 2000, repeat: 1, remnant: { id: 1, offcutNo: 'R-001' } }, { ...r.plates[1], no: 2, repeat: 1 }]
    r.totals = { ...r.totals, plates: 2, stockMix: [{ widthMm: 1524, lengthMm: 6000, plates: 1 }], remnantPlates: 1 }
    render(view(r, mc(2200)))
    expect(screen.getByTestId('size-cell-HY370-12-1').textContent).toBe('Remnant R-001 · 500 × 2,000')
    expect(screen.getByTestId('size-cell-HY370-12-2').textContent).toBe('1,524 × 6,000')
    expect(screen.getByTestId('result-total-HY370-12').textContent).toContain('1,524 × 6,000 · 1 plate · 1 from remnants')
  })
})
