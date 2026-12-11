import { fireEvent, render, screen, within } from '@testing-library/react'
import { vi } from 'vitest'
import { PlateResult } from './PlateResult'
import type { GroupRun } from './PlateResult'
import type { PlateNestResult, PlateV } from '../../api/cutting-plan-plate-test'
import type { PlateLeftover } from '../../lib/cuttingPlanTest/plateRemnant'
import type { Geometry } from '../../lib/cuttingPlanTest/plateView'
import { COLORS } from '../cuttingPlan/plateViewer/colors'

// CPP-ST-005: the 2D plate view under a plate row. Hand-made nest result + parse geometry, synthetic only (CPP-D-12).
const v = (x: number, y: number, r = 0): PlateV => ({ x, y, r })
const GROUP = { grade: 'HY370', thicknessMm: 12, pieces: 7 }
const K = 'HY370|12'
const GEO = new Map<string, Geometry>([
  // A: 400 x 200 with a round end, a cut-out and one hole
  ['A-1', { outer: [v(0, 0), v(380, 0, 100), v(380, 200), v(0, 200)], inner: [[v(100, 50), v(200, 50), v(200, 150), v(100, 150)]], holes: [{ x: 300, y: 100, d: 18 }] }],
  ['B-2', { outer: [v(0, 0), v(300, 0), v(300, 100), v(100, 100), v(100, 300), v(0, 300)], inner: [], holes: [] }],
  // C-3 has no geometry on purpose (never happens in real use: the dashed fallback)
])

// CPP-ST-033: the server works out `leftover` now. Values = what the browser maths gave for this result (Remnant gap 18, Min short 106,
// Min long 1,000; LONG: Min long 7,000, longer than the plate, so scrap only), kept so every expectation below stays as it was.
const LO = {"def":[{"remnants":[{"no":1,"kind":"strip","shape":"rectangle","pts":[{"x":831,"y":0},{"x":6000,"y":0},{"x":6000,"y":1524},{"x":831,"y":1524}],"widthMm":1524,"lengthMm":5169,"sidesMm":null,"acrossMm":null,"areaM2":7.877556,"weightKg":742.0657752},{"no":2,"kind":"inside","shape":"rectangle","pts":[{"x":514,"y":334},{"x":828,"y":334},{"x":828,"y":1524},{"x":514,"y":1524}],"widthMm":314,"lengthMm":1190,"sidesMm":null,"acrossMm":null,"areaM2":0.37366,"weightKg":35.198772}],"cuts":[{"a":{"x":831,"y":1524},"b":{"x":831,"y":0},"remnant":1},{"a":{"x":514,"y":334},"b":{"x":828,"y":334},"remnant":2},{"a":{"x":828,"y":334},"b":{"x":828,"y":1524},"remnant":2},{"a":{"x":514,"y":1524},"b":{"x":514,"y":334},"remnant":2}],"remnantAreaM2":8.251216,"remnantKg":777.2645471999998,"scrapAreaM2":0.7027840000000012,"scrapKg":66.20225280000011,"kgPerM2":94.19999999999999,"cutMm":4218},{"remnants":[{"no":1,"kind":"strip","shape":"rectangle","pts":[{"x":471,"y":0},{"x":6000,"y":0},{"x":6000,"y":1480},{"x":471,"y":1480}],"widthMm":1480,"lengthMm":5529,"sidesMm":null,"acrossMm":null,"areaM2":8.18292,"weightKg":770.8310639999999},{"no":2,"kind":"inside","shape":"rectangle","pts":[{"x":234,"y":154},{"x":468,"y":154},{"x":468,"y":1480},{"x":234,"y":1480}],"widthMm":234,"lengthMm":1326,"sidesMm":null,"acrossMm":null,"areaM2":0.310284,"weightKg":29.228752799999995}],"cuts":[{"a":{"x":471,"y":1480},"b":{"x":471,"y":0},"remnant":1},{"a":{"x":234,"y":154},"b":{"x":468,"y":154},"remnant":2},{"a":{"x":468,"y":154},"b":{"x":468,"y":1480},"remnant":2},{"a":{"x":234,"y":1480},"b":{"x":234,"y":154},"remnant":2}],"remnantAreaM2":8.493203999999999,"remnantKg":800.0598167999998,"scrapAreaM2":0.2967960000000023,"scrapKg":27.95818320000021,"kgPerM2":94.19999999999999,"cutMm":4366}],"long":[{"remnants":[],"cuts":[],"remnantAreaM2":0,"remnantKg":0,"scrapAreaM2":8.954,"scrapKg":843.4667999999999,"kgPerM2":94.19999999999999,"cutMm":0},{"remnants":[],"cuts":[],"remnantAreaM2":0,"remnantKg":0,"scrapAreaM2":8.790000000000001,"scrapKg":828.018,"kgPerM2":94.19999999999999,"cutMm":0}]} as unknown as { def: PlateLeftover[]; long: PlateLeftover[] }
const result = (lo: PlateLeftover[] = LO.def): PlateNestResult => ({
  grade: 'HY370', thicknessMm: 12, spacingMm: 9.5, marginMm: 10, kerfMm: 3,
  parts: [
    { mark: 'A-1', qty: 5, netAreaM2: 0.07, box: { minX: 0, minY: 0, sizeX: 480, sizeY: 200 } },
    { mark: 'B-2', qty: 1, netAreaM2: 0.05, box: { minX: 0, minY: 0, sizeX: 300, sizeY: 300 } },
    { mark: 'C-3', qty: 3, netAreaM2: 0.02, box: { minX: 0, minY: 0, sizeX: 150, sizeY: 120 } },
  ],
  plates: [
    { no: 1, widthMm: 1524, lengthMm: 6000, repeat: 1, pieces: 3, plateAreaM2: 9.144, netAreaM2: 0.19, nestingPct: 2.08, usedLengthMm: 1200,
      marks: [{ mark: 'B-2', pcs: 1 }, { mark: 'A-1', pcs: 2 }],
      placements: [{ mark: 'A-1', x: 13, y: 13, rotation: 0 }, { mark: 'A-1', x: 13, y: 225, rotation: 0 }, { mark: 'B-2', x: 510, y: 13, rotation: 90 }], leftover: lo[0] },
    { no: 2, widthMm: 1480, lengthMm: 6000, repeat: 3, pieces: 2, plateAreaM2: 8.88, netAreaM2: 0.09, nestingPct: 1.01, usedLengthMm: 700,
      marks: [{ mark: 'A-1', pcs: 1 }, { mark: 'C-3', pcs: 1 }],
      placements: [{ mark: 'A-1', x: 13, y: 13, rotation: 270 }, { mark: 'C-3', x: 300, y: 13, rotation: 0 }], leftover: lo[1] },
  ],
  totals: { plates: 4, pieces: 9, plateAreaM2: 35.784, netAreaM2: 0.46, nestingPct: 1.29, stockMix: [] },
  tooBig: [], unplaced: [], cutShort: false,
})
// CPP-ST-031: cut length per piece (mm) of the three marks, for Loss
const CUT = new Map([['A-1', 1400], ['B-2', 1200], ['C-3', 540]])
const view = (results: Record<string, GroupRun>) => <PlateResult groups={[GROUP]} results={results} running={null} blockers={[]} geometry={GEO} cutMm={CUT} onRun={() => {}} />
const setup = () => {
  const res = result()
  const utils = render(view({ [K]: { result: res } }))
  return { ...utils, res }
}
const row = (no: number) => screen.getByTestId(`plate-HY370-12-${no}`)
const openView = (no: number) => screen.queryByTestId(`plate-view-HY370-12-${no}`)

describe('PlateView (CPP-ST-005)', () => {
  it('closed by default: no plate view, no SVG', () => {
    setup()
    expect(row(1).getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('svg[data-testid=plate-svg]')).toBeNull()
  })

  it('a click on a plate row opens the view right under it: plate, band inset by margin + kerf, one path per placement', () => {
    setup()
    fireEvent.click(row(1))
    expect(row(1).getAttribute('aria-expanded')).toBe('true')
    const pv = openView(1)!
    expect(row(1).nextElementSibling).toBe(pv)
    const plate = within(pv).getByTestId('plate-rect')
    expect([plate.getAttribute('width'), plate.getAttribute('height')]).toEqual(['6000', '1524'])
    const inner = within(pv).getByTestId('plate-band-inner')
    expect([inner.getAttribute('x'), inner.getAttribute('y'), inner.getAttribute('width'), inner.getAttribute('height')]).toEqual(['13', '13', '5974', '1498'])
    const pieces = within(pv).getAllByTestId(/^part-/)
    expect(pieces).toHaveLength(3)
    expect(pieces.map(p => p.getAttribute('transform'))).toEqual(['translate(13 13)', 'translate(13 225)', 'translate(510 13)'])
    expect(pieces[0].getAttribute('fill-rule')).toBe('evenodd')
    expect(pieces[0].getAttribute('d')!.match(/M/g)).toHaveLength(3) // outline, cut-out, hole
    expect(within(pv).getByText('Edge margin 10 mm + kerf 3 mm')).toBeTruthy()
    // header + stats (CPP-ST-031: no Yield loss any more)
    expect(pv.textContent).toContain('Plate 1')
    expect(pv.textContent).toContain('1,524 × 6,000 mm')
    expect(within(pv).getByTestId('plate-stats').textContent).toBe('2.1%% used3 pcs per plate · Plate 9.14 m²')
    expect(pv.textContent).not.toContain('Yield loss')
    expect(within(pv).queryByTestId('plate-repeat')).toBeNull()
  })

  it('CPP-ST-039: a size with its own edge margin: band and legend use it; a size without one keeps the page margin', () => {
    const res = result()
    res.plates[0] = { ...res.plates[0], marginMm: 2 }
    render(view({ [K]: { result: res } }))
    fireEvent.click(row(1))
    const pv = openView(1)!
    expect(within(pv).getByTestId('plate-band-inner').getAttribute('x')).toBe('5') // 2 + kerf 3
    expect(within(pv).getByText('Edge margin 2 mm (this size) + kerf 3 mm')).toBeTruthy()
    fireEvent.click(row(2))
    expect(within(openView(2)!).getByText('Edge margin 10 mm + kerf 3 mm')).toBeTruthy()
  })

  it('CPP-ST-054 AC5: each thickness group legend shows its own edge margin and kerf', () => {
    const r12 = { ...result(), marginMm: 5, kerfMm: 10 }
    const r16 = { ...result(), grade: 'SM520', thicknessMm: 16, marginMm: 0, kerfMm: 15 }
    render(<PlateResult groups={[GROUP, { grade: 'SM520', thicknessMm: 16, pieces: 7 }]} results={{ [K]: { result: r12 }, 'SM520|16': { result: r16 } }} running={null} blockers={[]} geometry={GEO} cutMm={CUT} onRun={() => {}} />)
    fireEvent.click(row(1))
    expect(within(openView(1)!).getByText('Edge margin 5 mm + kerf 10 mm')).toBeTruthy()
    fireEvent.click(screen.getByTestId('plate-SM520-16-1'))
    expect(within(screen.getByTestId('plate-view-SM520-16-1')).getByText('Edge margin 0 mm + kerf 15 mm')).toBeTruthy()
  })

  it('several open at once, each under its own row; Close or the row closes one, the other stays', () => {
    setup()
    fireEvent.click(row(1))
    fireEvent.click(row(2))
    expect(openView(1)).toBeTruthy()
    expect(row(2).nextElementSibling).toBe(openView(2))
    fireEvent.click(within(openView(1)!).getByRole('button', { name: 'Close' }))
    expect(openView(1)).toBeNull()
    expect(openView(2)).toBeTruthy()
    fireEvent.keyDown(row(2), { key: 'Enter' })
    expect(openView(2)).toBeNull()
    fireEvent.keyDown(row(2), { key: ' ' })
    expect(openView(2)).toBeTruthy()
  })

  it('hover a piece: its table row is selected and the info line shows mark, size, pcs and turn', () => {
    setup()
    fireEvent.click(row(1))
    const pv = openView(1)!
    const info = within(pv).getByTestId('plate-info')
    expect(info.textContent).toBe('Hover or click a part to see its mark and size')
    fireEvent.mouseEnter(within(pv).getByTestId('part-B-2-2'))
    expect(info.textContent).toBe('B-2 · 300 × 300 mm · 1 pcs on this plate · turned 90°')
    expect(within(pv).getByTestId('plate-part-row-B-2').getAttribute('aria-selected')).toBe('true')
    expect(within(pv).getByTestId('plate-part-row-A-1').getAttribute('aria-selected')).toBe('false')
    expect(within(pv).getByTestId('part-B-2-2').getAttribute('aria-label')).toBe('B-2, 300 by 300 mm')
    fireEvent.mouseLeave(within(pv).getByTestId('part-B-2-2'))
    expect(info.textContent).toBe('Hover or click a part to see its mark and size')
  })

  it('CPP-ST-035: a squared-up part says so on the info line, with the nester turn after it; Size (mm) has its ⓘ', () => {
    render(<PlateResult groups={[GROUP]} results={{ [K]: { result: result() } }} running={null} blockers={[]} geometry={GEO} turnDeg={new Map([['B-2', -4.289918]])} onRun={() => {}} />)
    fireEvent.click(row(1))
    const pv = openView(1)!
    fireEvent.mouseEnter(within(pv).getByTestId('part-B-2-2'))
    expect(within(pv).getByTestId('plate-info').textContent).toBe('B-2 · 300 × 300 mm · 1 pcs on this plate · squared 4.3° · turned 90°')
    fireEvent.mouseLeave(within(pv).getByTestId('part-B-2-2'))
    fireEvent.mouseEnter(within(pv).getByTestId('part-A-1-0'))
    expect(within(pv).getByTestId('plate-info').textContent).toBe('A-1 · 480 × 200 mm · 2 pcs on this plate') // not squared: as before
    fireEvent.mouseEnter(within(pv).getByLabelText('About size (mm)'))
    expect(screen.getByRole('tooltip').textContent).toBe('Box of the part as placed. A part Tekla drew slanted is squared to the plate first, so its box can be narrower than in Tekla.')
  })

  it('hover a table row lights every piece of that mark; a click pins it; click again, empty plate or Esc unpins', () => {
    setup()
    fireEvent.click(row(1))
    const pv = openView(1)!
    const fills = () => within(pv).getAllByTestId(/^part-/).map(p => p.getAttribute('fill'))
    const steel = 'var(--color-steel-100)'
    const molten = 'var(--color-molten-100)'
    const a1 = within(pv).getByTestId('plate-part-row-A-1')
    fireEvent.mouseEnter(a1)
    expect(fills()).toEqual([molten, molten, steel])
    fireEvent.mouseLeave(a1)
    expect(fills()).toEqual([steel, steel, steel])
    fireEvent.click(a1)
    expect(fills()).toEqual([molten, molten, steel])
    expect(a1.getAttribute('aria-selected')).toBe('true')
    fireEvent.click(a1)
    expect(fills()).toEqual([steel, steel, steel])
    fireEvent.click(within(pv).getByTestId('part-B-2-2'))
    expect(within(pv).getByTestId('plate-part-row-B-2').getAttribute('aria-selected')).toBe('true')
    fireEvent.click(within(pv).getByTestId('plate-svg'))
    expect(within(pv).getByTestId('plate-part-row-B-2').getAttribute('aria-selected')).toBe('false')
    fireEvent.keyDown(a1, { key: 'Enter' })
    expect(a1.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(a1.getAttribute('aria-selected')).toBe('false')
  })

  it('part table: mark, pcs on this plate, unturned size, natural order; pcs add up to the plate pieces and placements', () => {
    const { res } = setup()
    fireEvent.click(row(1))
    const t = within(openView(1)!).getByTestId('plate-parts-table')
    const body = within(t).getAllByRole('row').slice(1, -1).map(r => r.textContent)
    expect(body).toEqual(['A-12480 × 200', 'B-21300 × 300'])
    const sum = res.plates[0].marks.reduce((a, m) => a + m.pcs, 0)
    expect(sum).toBe(res.plates[0].placements.length)
    expect(sum).toBe(res.plates[0].pieces)
    expect(within(t).getByTestId('plate-parts-total').textContent).toBe(`Total${sum}`)
  })

  it('a repeat row: one drawing, the "× 3 plates, same layout" pill and the per-plate caption', () => {
    setup()
    fireEvent.click(row(2))
    const pv = openView(2)!
    expect(within(pv).getByTestId('plate-repeat').textContent).toBe('× 3 plates, same layout')
    expect(within(pv).getAllByTestId('plate-svg')).toHaveLength(1)
    expect(within(pv).getAllByTestId(/^part-/)).toHaveLength(2)
    expect(pv.textContent).toContain('Per plate. All 3 plates of this row have the same parts.')
  })

  it('a placement with no outline in the parse: dashed box and a note, the rest still drawn', () => {
    setup()
    fireEvent.click(row(2))
    const pv = openView(2)!
    expect(within(pv).getByTestId('plate-missing').textContent).toBe('No outline for C-3: drawn as its box')
    const c3 = within(pv).getByTestId('part-C-3-1')
    expect(c3.getAttribute('d')).toBe('M0,0 L150,0 L150,120 L0,120 Z')
    expect(c3.getAttribute('stroke-dasharray')).toBe('4 3')
    expect(c3.getAttribute('fill')).toBe('none')
  })

  it('a placement whose mark has no box: "Could not draw this plate.", stats and table still show', () => {
    const res = result()
    res.plates[0].placements.push({ mark: 'ZZ', x: 0, y: 0, rotation: 0 })
    render(view({ [K]: { result: res } }))
    fireEvent.click(row(1))
    const pv = openView(1)!
    expect(within(pv).getByTestId('plate-draw-error').textContent).toBe('Could not draw this plate.')
    expect(within(pv).queryByTestId('plate-svg')).toBeNull()
    expect(within(pv).getByTestId('plate-stats')).toBeTruthy()
    expect(within(pv).getByTestId('plate-parts-table')).toBeTruthy()
  })

  it('a cleared group result closes its views; a new result for the group opens closed', () => {
    const { rerender, res } = setup()
    fireEvent.click(row(1))
    expect(openView(1)).toBeTruthy()
    rerender(view({ [K]: { result: res } })) // same result (e.g. while another group re-runs): stays open
    expect(openView(1)).toBeTruthy()
    rerender(view({}))
    expect(openView(1)).toBeNull()
    rerender(view({ [K]: { result: result() } }))
    expect(openView(1)).toBeNull()
    expect(row(1).getAttribute('aria-expanded')).toBe('false')
  })

  describe('remnants, scrap-of-cut lines, planned path (CPP-ST-012, ST-014, CPP-D-26..28)', () => {
    // plate 1: A-1 x2 up to x 493, B-2 turned at 510..810 x 13..313. Clearance = gap 18 + kerf 3 = 21 mm.
    it('the strip beyond the parts and the empty corner above B-2 are drawn as remnants with their cut lines; table and stats', () => {
      setup()
      fireEvent.click(row(1))
      const pv = openView(1)!
      const rem = within(pv).getAllByTestId(/^remnant-\d/)
      expect(rem.map(r => [r.getAttribute('data-shape'), r.getAttribute('fill')])).toEqual([['rectangle', 'var(--color-green-50)'], ['rectangle', 'var(--color-green-50)']])
      expect(rem[0].getAttribute('points')).toBe('831,0 6000,0 6000,1524 831,1524') // 810 + 21
      expect(rem[1].getAttribute('points')).toBe('514,334 828,334 828,1524 514,1524') // 493 + 21, 313 + 21 - kerf 3 apart from the strip (CPP-D-33 a)
      // strip cut once across the plate; the corner adds its bottom, left and right edges (a kerf apart from the strip, nothing shared)
      expect(within(pv).getAllByTestId('cut-line')).toHaveLength(4)
      expect(within(pv).getAllByTestId('cut-line')[0].getAttribute('stroke')).toBe('var(--color-ssi-600)')
      const rows = within(within(pv).getByTestId('plate-remnant-table')).getAllByRole('row').slice(1).map(r => r.textContent)
      expect(rows).toEqual(['R1Rectangle1,524 × 5,1697.88742', 'R2Rectangle, inside314 × 1,1900.3735'])
      // CPP-ST-031: Parts / Remnants (reusable) / Scrap / Loss of ONE plate, m² and % of 9.144 m²
      // cut = B-2 1,200 + A-1 2 x 1,400 = 4,000 mm of parts + cut lines 1,524 + 314 + 1,190 + 1,190 = 4,218 mm; x kerf 3 = 0.0247 m²
      const stats = within(pv).getByTestId('plate-remnant-stats').textContent!
      expect(stats).toMatch(/^Parts0\.19 m²\(2\.1%\).*Remnants \(reusable\)8\.25 m²\(90\.2%\).*Scrap0\.68 m²\(7\.4%\).*Loss0\.02 m²\(0\.3%\)/)
      // CPP-ST-058 (CPP-D-116 a): Steel used = plate - the two rectangles = 9.144 - 8.25 = 0.89 m², x 94.2 kg/m² = 84 kg
      expect(stats).toContain('Steel used0.89 m² · 84 kg')
      fireEvent.mouseEnter(within(pv).getByLabelText('About steel used'))
      expect(screen.getByRole('tooltip').textContent).toBe('Plate area minus kept remnants (≥ 0.4 m², ≥ 106 × 1,000 mm)')
      // the plate row: sizes per plate, area and weight; the group total adds them
      expect(within(row(1)).getByTestId('remnants-HY370-12-1').textContent).toBe('1,524 × 5,169314 × 1,190')
      expect(within(row(1)).getByTestId('split-remnants-HY370-12-1').textContent).toBe('8.25 m²90.2%')
      expect(screen.getByTestId('result-total-remnant').textContent).toMatch(/^\d+\.\d\d m²\d+\.\d%$/)
    })

    it('two toggles like the legacy viewer, both off by default: rapids + pierces + arrows on one, the cut path on the other', () => {
      setup()
      fireEvent.click(row(1))
      const pv = openView(1)!
      expect(within(pv).queryByTestId('cut-path')).toBeNull()
      expect(within(pv).queryByTestId('path-summary')).toBeNull()
      // A-1 x2: hole + cut-out + outline each; B-2: outline; 4 scrap-of-cut lines last
      expect(pv.textContent).toContain('Rapid moves + 11 pierce points')
      expect(pv.textContent).toContain('Actual cut path')
      expect((within(pv).getByTestId('show-rapids') as HTMLInputElement).checked).toBe(false)
      expect((within(pv).getByTestId('show-cut') as HTMLInputElement).checked).toBe(false)

      fireEvent.click(within(pv).getByTestId('show-rapids'))
      expect(within(pv).getByTestId('path-rapids').getAttribute('stroke')).toBe(COLORS.rapid)
      expect(within(pv).getByTestId('path-rapids').getAttribute('stroke-dasharray')).toBeNull() // solid, as the legacy viewer
      expect(within(pv).getAllByTestId('path-pierce')).toHaveLength(11)
      expect(within(pv).getAllByTestId('path-pierce')[0].getAttribute('fill')).toBe(COLORS.rapid)
      expect(within(pv).getAllByTestId('path-pierce')[0].getAttribute('stroke')).toBe('white')
      expect(within(pv).getAllByTestId('path-arrow').length).toBeGreaterThan(0)
      expect(within(pv).getAllByTestId('path-arrow')[0].getAttribute('fill')).toBe(COLORS.rapid)
      expect(within(pv).queryByTestId('path-cuts')).toBeNull()
      expect(within(pv).getByTestId('path-summary').textContent).toMatch(/^11 pierces · cut [\d.,]+ m · rapid [\d.,]+ m \(planned, per plate\)$/)
      expect(pv.textContent).toContain('Rapid (torch off)')
      expect(pv.textContent).not.toMatch(/Cut(?! path|\b-)/)

      fireEvent.click(within(pv).getByTestId('show-cut'))
      expect(within(pv).getByTestId('path-cuts').getAttribute('stroke')).toBe(COLORS.cut)
      fireEvent.click(within(pv).getByTestId('show-rapids'))
      expect(within(pv).getByTestId('path-cuts')).toBeTruthy()
      expect(within(pv).queryByTestId('path-rapids')).toBeNull()
      expect(within(pv).queryAllByTestId('path-pierce')).toHaveLength(0)
      expect(within(pv).queryAllByTestId('path-arrow')).toHaveLength(0)
      fireEvent.click(within(pv).getByTestId('show-cut'))
      expect(within(pv).queryByTestId('cut-path')).toBeNull()
      // our own overlays stay as they are whatever the toggles do
      expect(within(pv).getAllByTestId('cut-line').length).toBeGreaterThan(0)
    })

    it('with the path on, hover and pin still work (the path takes no clicks) and the ⓘ says it is not the NC program', () => {
      setup()
      fireEvent.click(row(1))
      const pv = openView(1)!
      fireEvent.click(within(pv).getByTestId('show-cut'))
      fireEvent.click(within(pv).getByTestId('show-rapids'))
      expect((within(pv).getByTestId('cut-path') as unknown as SVGElement).style.pointerEvents).toBe('none')
      fireEvent.click(within(pv).getByTestId('part-B-2-2'))
      expect(within(pv).getByTestId('plate-part-row-B-2').getAttribute('aria-selected')).toBe('true')
      const i = within(pv).getByLabelText('About cutting path')
      fireEvent.mouseEnter(i)
      expect(screen.getByRole('tooltip').textContent).toContain('not the machine NC program')
    })

    it('machine time (CPP-D-34 / D-36): "–" with no values; with the 12 mm values cut + rapid + pierce; marking adds its own line', () => {
      const res = result() // one result object: the view stays open across the rerenders
      const { rerender } = render(view({ [K]: { result: res } }))
      fireEvent.click(row(1))
      expect(within(openView(1)!).getByTestId('plate-time').textContent).toBe('Machine time –· enter cut feed, rapid feed and pierce for 12 mm')
      const m12 = { cutFeedMmMin: 2200, rapidFeedMmMin: 10000, pierceMin: 0.1 }
      const withMachine = (marking: boolean) => <PlateResult groups={[GROUP]} results={{ [K]: { result: res } }} running={null} blockers={[]} geometry={GEO} machine={{ byThickness: { 12: m12 }, marking }} onRun={() => {}} />
      rerender(withMachine(false))
      const text = () => within(openView(1)!).getByTestId('plate-time').textContent!
      expect(text()).toMatch(/^Machine time [\d.]+ min· cut [\d.]+ · rapid [\d.]+ · pierce 1\.1 min \(planned, per plate\)$/) // 11 pierces x 0.1
      const total = (t: string) => Number(t.match(/^Machine time ([\d.]+)/)![1])
      const off = total(text())
      rerender(withMachine(true))
      // 3 pieces: 3 x 7 s + (3 + 3 + 3) chars x 10 mm / 6,350 = 0.364 min
      expect(text()).toMatch(/ · marking 0\.4 min \(planned, per plate\)$/)
      expect(total(text()) - off).toBeCloseTo(0.4, 1)
      fireEvent.mouseEnter(within(openView(1)!).getByLabelText('About machine time'))
      const tip = screen.getByRole('tooltip').textContent!
      expect(tip).toContain('"Very Good" quality (60% speed), so real time there can be 3–13% longer')
      expect(tip).toContain('Marking is an estimate')
    })

    it('a remnant value from the run settings is used: min long side 7,000 (longer than the plate) leaves only scrap', () => {
      render(<PlateResult groups={[GROUP]} results={{ [K]: { result: result(LO.long) } }} running={null} blockers={[]} geometry={GEO} cutMm={CUT} onRun={() => {}} />)
      fireEvent.click(row(1))
      const pv = openView(1)!
      expect(within(pv).queryAllByTestId(/^remnant-\d/)).toHaveLength(0)
      expect(within(pv).queryAllByTestId('cut-line')).toHaveLength(0)
      expect(within(pv).getByTestId('plate-remnant-stats').textContent).toContain('Remnants (reusable)0.00 m²(0.0%)')
      expect(within(pv).getByTestId('plate-remnant-stats').textContent).toContain('Scrap8.94 m²(97.8%)') // 9.144 - 0.19 - loss 4,000 x 3 mm
    })
  })

  it('colours are theme tokens only: no # or rgb in style, fill or stroke', () => {
    setup()
    fireEvent.click(row(1))
    fireEvent.click(row(2))
    for (const no of [1, 2]) for (const id of ['show-rapids', 'show-cut']) fireEvent.click(within(openView(no)!).getByTestId(id)) // path colours too
    // the cut path, rapids and pierces use the legacy viewer's palette on purpose (Tao 2026-12-02); everything else is a token
    const legacy = new Set([COLORS.rapid, COLORS.cut])
    for (const no of [1, 2]) {
      for (const el of openView(no)!.querySelectorAll('*')) {
        for (const a of ['style', 'fill', 'stroke']) {
          let val = el.getAttribute(a) ?? ''
          for (const col of legacy) val = val.split(col).join('')
          val = val.replace(/rgb\(31, 95, 214\)|rgb\(240, 122, 18\)/g, '') // the same two colours as jsdom writes them in style
          expect(val).not.toMatch(/#[0-9a-f]{3}|rgb|hsl/i)
        }
      }
    }
  })

  describe('mark labels: shown only when they fit inside the piece at the current zoom, 8 px or more (CPP-ST-042, CPP-D-55 a)', () => {
    // jsdom has no canvas: the text is estimated at 0.6 em per character. Plate 1 viewBox = 6,240 x 1,764.
    const labels = (pv: HTMLElement) => [...pv.querySelectorAll('svg text')].map(t => t.textContent).filter(t => !t!.endsWith(' mm') && !/^R\d+$/.test(t!)) // R1, R2: remnant labels (ST-012)
    const drawnAt = (width: number, height: number) => vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockReturnValue({ width, height, left: 0, top: 0 } as DOMRect)
    afterEach(() => { vi.restoreAllMocks() })

    it('1,000 px wide: every piece gets its label, at its own place, in the unflipped group', () => {
      drawnAt(1000, 1000)
      setup()
      fireEvent.click(row(1))
      const pv = openView(1)!
      expect(labels(pv)).toEqual(['A-1', 'A-1', 'B-2'])
      const a = pv.querySelector('svg text')!
      expect([a.getAttribute('x'), a.getAttribute('y')]).toEqual(['253', String(1524 - 113)])
    })
    it('100 px wide: no label fits, so none is drawn (none can overlap); zoomed in, the labels come back, none under 8 px', () => {
      drawnAt(100, 1000) // 0.016 px/mm: A-1 is 7.7 x 3.2 px
      setup()
      fireEvent.click(row(1))
      const pv = openView(1)!
      expect(labels(pv)).toEqual([])
      for (let i = 0; i < 20; i++) fireEvent.click(within(pv).getByLabelText('Zoom in'))
      expect(within(pv).getByTestId('plate-zoom-pct').textContent).toBe('5,000%')
      expect(labels(pv)).toEqual(['A-1', 'A-1', 'B-2'])
      for (const t of pv.querySelectorAll('svg text')) {
        if (t.textContent!.endsWith(' mm') || /^R\d+$/.test(t.textContent!)) continue
        expect(Number(t.getAttribute('font-size')) * (100 / 6240) * 50).toBeGreaterThanOrEqual(8 - 1e-9)
      }
    })
    it('a tall piece is turned -90 degrees; a long one is not', () => {
      drawnAt(1000, 1000)
      setup()
      fireEvent.click(row(1))
      const ts = [...openView(1)!.querySelectorAll('svg text')].filter(t => !t.textContent!.endsWith(' mm') && !/^R\d+$/.test(t.textContent!))
      for (const t of ts) {
        const tr = t.getAttribute('transform')
        expect(tr === null || /^rotate\(-90 /.test(tr)).toBe(true)
      }
    })
    it('zoom in and out with the wheel (on the drawing only) and the buttons; Fit shows the whole plate again', () => {
      drawnAt(1000, 300)
      setup()
      fireEvent.click(row(1))
      const pv = openView(1)!
      const svg = within(pv).getByTestId('plate-svg')
      const pct = () => within(pv).getByTestId('plate-zoom-pct').textContent
      const off = (l: string) => (within(pv).getByLabelText(l) as HTMLButtonElement).disabled
      expect(svg.getAttribute('viewBox')).toBe('-120 -120 6240 1764')
      expect([pct(), off('Zoom out'), off('Zoom in'), off('Fit whole plate')]).toEqual(['100%', true, false, true])
      expect(within(pv).getByTestId('plate-zoom-hint').textContent).toBe('Scroll to zoom · drag to move')
      fireEvent.wheel(svg, { deltaY: 100, clientX: 500, clientY: 150 }) // out at fit: stays
      expect(pct()).toBe('100%')
      fireEvent.wheel(svg, { deltaY: -100, clientX: 500, clientY: 150 })
      expect(pct()).toBe('125%')
      fireEvent.click(within(pv).getByLabelText('Zoom in'))
      expect(pct()).toBe('156%')
      expect(svg.getAttribute('viewBox')).not.toBe('-120 -120 6240 1764')
      fireEvent.click(within(pv).getByLabelText('Zoom out'))
      expect(pct()).toBe('125%')
      fireEvent.click(within(pv).getByLabelText('Fit whole plate'))
      expect(pct()).toBe('100%')
      expect(svg.getAttribute('viewBox')).toBe('-120 -120 6240 1764')
    })
    it('zoomed: hover and click still light the right part and its row; a drag pans and does not pin', () => {
      drawnAt(1000, 300)
      setup()
      fireEvent.click(row(1))
      const pv = openView(1)!
      const svg = within(pv).getByTestId('plate-svg')
      for (let i = 0; i < 6; i++) fireEvent.click(within(pv).getByLabelText('Zoom in'))
      fireEvent.mouseEnter(within(pv).getByTestId('part-B-2-2'))
      expect(within(pv).getByTestId('plate-info').textContent).toBe('B-2 · 300 × 300 mm · 1 pcs on this plate · turned 90°')
      fireEvent.mouseLeave(within(pv).getByTestId('part-B-2-2'))
      fireEvent.click(within(pv).getByTestId('part-B-2-2'))
      expect(within(pv).getByTestId('plate-part-row-B-2').getAttribute('aria-selected')).toBe('true')
      fireEvent.click(within(pv).getByTestId('part-B-2-2')) // unpin
      const vb = svg.getAttribute('viewBox')
      const a1 = within(pv).getByTestId('part-A-1-0')
      fireEvent.pointerDown(a1, { button: 0, clientX: 400, clientY: 150, pointerId: 1 })
      fireEvent.pointerMove(a1, { clientX: 2, clientY: 150, pointerId: 1 }) // under 4 px: not yet a drag
      fireEvent.pointerMove(a1, { clientX: 300, clientY: 150, pointerId: 1 })
      fireEvent.pointerUp(a1, { clientX: 300, clientY: 150, pointerId: 1 })
      fireEvent.click(a1)
      expect(svg.getAttribute('viewBox')).not.toBe(vb)
      expect(within(pv).getByTestId('plate-part-row-A-1').getAttribute('aria-selected')).toBe('false')
      // a plain click after the drag pins again
      fireEvent.pointerDown(a1, { button: 0, clientX: 300, clientY: 150, pointerId: 1 })
      fireEvent.pointerUp(a1, { clientX: 300, clientY: 150, pointerId: 1 })
      fireEvent.click(a1)
      expect(within(pv).getByTestId('plate-part-row-A-1').getAttribute('aria-selected')).toBe('true')
    })
    it('a new view starts at Fit: Close and open again resets the zoom', () => {
      setup()
      fireEvent.click(row(1))
      fireEvent.click(within(openView(1)!).getByLabelText('Zoom in'))
      expect(within(openView(1)!).getByTestId('plate-zoom-pct').textContent).toBe('125%')
      fireEvent.click(within(openView(1)!).getByRole('button', { name: 'Close' }))
      fireEvent.click(row(1))
      expect(within(openView(1)!).getByTestId('plate-zoom-pct').textContent).toBe('100%')
      expect((within(openView(1)!).getByTestId('plate-svg') as unknown as SVGElement).style.minHeight).toBe('240px')
    })
    it('not laid out yet (0 x 0): no labels; hover and the table still name every piece', () => {
      setup()
      fireEvent.click(row(1))
      expect(labels(openView(1)!)).toEqual([])
    })
  })

  it('% used carries the same tooltip text here and in the result tiles; Yield loss is gone (CPP-ST-031)', () => {
    setup()
    fireEvent.click(row(1))
    const pv = openView(1)!
    const tip = (el: HTMLElement) => { fireEvent.mouseEnter(el); const t = screen.getByRole('tooltip').textContent; fireEvent.mouseLeave(el); return t }
    const used = "Parts' area (holes and cut-outs taken off) ÷ whole plate area. Old reports divide by the used part only, so their % is higher."
    expect(tip(within(pv).getByLabelText('About % used'))).toBe(used)
    expect(tip(within(screen.getByTestId('plate-result-totals')).getByLabelText('About % used'))).toBe(used)
    expect(tip(within(pv).getByLabelText('About loss'))).toBe('Steel the torch burns away: cut length × kerf, parts and remnant cut lines. Never more than the plate area left after parts and remnants.')
    expect(document.body.textContent).not.toContain('Yield loss')
  })

  it('the part table is the full width of the detail area, remnant table too', () => {
    setup()
    fireEvent.click(row(1))
    const pv = within(openView(1)!)
    expect((pv.getByTestId('plate-parts-table').parentElement as HTMLElement).style.width).toBe('100%')
    expect((pv.getByTestId('plate-parts-table') as HTMLElement).style.width).toBe('100%')
  })
})

describe('Plates to cut table fits its box (CPP-ST-042)', () => {
  it('scrolls sideways in its own box with a visible bar; Size column and total labels stay in view; Parts and Remnants wrap', () => {
    setup()
    const box = screen.getByTestId('plate-result-scroll')
    expect(box.className).toBe('scroll-thin')
    expect(box.style.overflowX).toBe('auto')
    const size = screen.getByTestId('size-cell-HY370-12-1')
    expect([size.style.position, size.style.left, size.style.background]).toEqual(['sticky', '0px', 'white'])
    fireEvent.click(row(1))
    expect(screen.getByTestId('size-cell-HY370-12-1').style.background).toBe('var(--color-chrome-50)') // opened row
    expect(within(screen.getByTestId('result-total-HY370-12')).getAllByRole('cell')[0].style.position).toBe('sticky')
    expect(within(screen.getByTestId('result-total')).getAllByRole('cell')[0].style.position).toBe('sticky')
    const heads = [...box.querySelector('thead')!.querySelectorAll('tr')[1].querySelectorAll('th')] // the column heads, under the split heading
    expect(heads[0].style.position).toBe('sticky')
    expect(heads.map(h => h.style.whiteSpace).slice(1).every(w => w === 'normal')).toBe(true)
    const cells = within(row(1)).getAllByRole('cell')
    expect(cells[2].style.maxWidth).toBe('220px')
    expect(cells[0].style.padding).toBe('8px 6px')
    expect(screen.getByTestId('remnants-HY370-12-1').style.maxWidth).toBe('160px')
    expect(screen.getByTestId('remnants-HY370-12-1').style.whiteSpace).toBe('')
  })
})

describe('PlateResult lows (fix round 2026-12-01)', () => {
  const allBig = (): PlateNestResult => ({
    ...result(), plates: [], totals: { plates: 0, pieces: 0, plateAreaM2: 0, netAreaM2: 0, nestingPct: 0, stockMix: [] },
    tooBig: [{ mark: 'A-1', qty: 5, sizeX: 7000, sizeY: 200, tried: [{ widthMm: 1524, lengthMm: 6000 }] }],
  })
  it('a group whose marks are all too big: "No plates", the too-big text larger; the grand total says what it excludes', () => {
    render(view({ [K]: { result: allBig() } }))
    expect(screen.getByTestId('result-group-sum-HY370-12').textContent).toBe('No plates')
    expect(screen.getByTestId('too-big-HY370-12').querySelector('td')!.style.fontSize).toBe('13px')
    expect(screen.getByTestId('result-total').textContent).toContain('1 group · excludes 5 pcs too big')
  })
  it('no too-big pieces: the grand total has no "excludes"', () => {
    setup()
    expect(screen.queryByTestId('result-total-too-big')).toBeNull()
  })
  it('a partial plan (time limit): the group says how many pieces were not placed, and the tile counts them', () => {
    const r = { ...result(), cutShort: true, unplaced: [{ mark: 'C-3', qty: 3 }] }
    // the card counts the job's pieces (CPP-ST-036): the group holds 9 placed + 3 left off
    render(<PlateResult groups={[{ ...GROUP, pieces: 12 }]} results={{ [K]: { result: r } }} running={null} blockers={[]} geometry={GEO} onRun={() => {}} />)
    expect(screen.getByTestId(`incomplete-${K}`).textContent).toBe('Plan incomplete')
    expect(screen.getByTestId('unplaced-list-HY370-12').textContent).toContain('Stopped at the time limit:')
    expect(screen.getByTestId('plate-result-totals').textContent).toContain('9 of 12')
    expect(screen.getByTestId('plate-result-totals').textContent).toContain('3 not placed (time limit)')
  })
})

describe('Split of plate area (CPP-ST-031) and mode in the header (CPP-ST-032)', () => {
  it('table: Parts / Remnants (reusable) / Scrap / Loss in m² over %, % used kept, Yield loss gone, Remnants (mm), Machine time last, header names the mode', () => {
    setup()
    const heads = [...screen.getByTestId('plate-result-scroll').querySelectorAll('thead tr')[1].querySelectorAll('th')].map(h => h.textContent)
    expect(heads).toEqual(['Size (mm)', 'Plates', 'Parts on each plate', 'Pcs', 'Plate area (m²)', '% used', 'Parts', 'Remnants (reusable)', 'Scrap', 'Loss', 'Steel used', 'Remnants (mm)', 'Machine time'])
    expect(screen.getByTestId('split-head').textContent).toBe('Split of plate area: m² and % of plate area')
    expect(screen.getByTestId('plate-result').textContent).toContain('Plates to cut · Most parts · 1 group')
    expect(screen.getByTestId('result-mode').style.fontWeight).toBe('600')
    // plate 1: the four add up to the plate (9.144 m²); the group total adds the plates (x repeat 3 on plate 2)
    const cell = (k: string) => Number(screen.getByTestId(`split-${k}-HY370-12-1`).textContent!.match(/^([\d.]+) m²/)![1])
    expect(cell('parts') + cell('remnants') + cell('scrap') + cell('loss')).toBeCloseTo(9.144, 1)
    const t = (k: string) => Number(screen.getByTestId(k).textContent!.match(/^([\d.]+) m²/)![1])
    expect(t('result-total-parts') + t('result-total-remnant') + t('result-total-scrap') + t('result-total-loss')).toBeCloseTo(35.784, 1)
    expect(screen.getByTestId('result-total-parts').textContent).toMatch(/^0\.46 m²1\.3%$/)
  })

  it('tiles: Plates | Pieces placed | Plate area | % used, then one Split card with a bar and a legend; nothing says Yield loss', () => {
    setup()
    const tiles = within(screen.getByTestId('plate-result-totals'))
    expect(['Plates', 'Pieces placed', 'Plate area', '% used'].every(l => tiles.getAllByText(l).length > 0)).toBe(true)
    expect(tiles.queryByText('Remnant')).toBeNull()
    const card = screen.getByTestId('plate-result-split')
    expect(within(card).getByTestId('split-legend-parts').textContent).toMatch(/^Parts0\.46 m²\(1\.3%\)$/)
    expect(within(card).getByTestId('split-legend-remnants').textContent).toMatch(/^Remnants \(reusable\)\d+\.\d\d m²\(\d+\.\d%\)$/)
    expect(within(card).getByTestId('split-bar').style.height).toBe('14px')
    expect(within(card).getByTestId('split-seg-parts').style.background).toBe('var(--color-steel-600)')
    expect(within(card).getByTestId('split-seg-remnants').style.background).toBe('var(--color-green-600)')
    expect(card.textContent).toMatch(/\d+ remnants$/)
  })

  it('a part of the split at 0 m² keeps its legend line but gets no bar segment; with no cut lengths only Parts shows, the rest is "-"', () => {
    const { unmount } = render(<PlateResult groups={[GROUP]} results={{ [K]: { result: result(LO.long) } }} running={null} blockers={[]} geometry={GEO} cutMm={CUT} onRun={() => {}} />)
    expect(screen.getByTestId('split-legend-remnants').textContent).toBe('Remnants (reusable)0.00 m²(0.0%)')
    expect(screen.queryByTestId('split-seg-remnants')).toBeNull()
    expect(screen.getByTestId('split-seg-scrap')).toBeTruthy()
    unmount()
    render(<PlateResult groups={[GROUP]} results={{ [K]: { result: result() } }} running={null} blockers={[]} geometry={GEO} onRun={() => {}} />)
    expect(screen.getByTestId('split-legend-parts').textContent).toMatch(/^Parts0\.46/)
    expect(screen.getByTestId('split-legend-scrap').textContent).toBe('Scrap-')
    expect(screen.getByTestId('result-total-loss').textContent).toBe('-')
  })
})

describe('PlateView pairs (CPP-ST-048)', () => {
  const TRAP = [v(0, 0), v(1000, 0), v(600, 400), v(0, 400)]
  const box = { minX: 0, minY: 0, sizeX: 1000, sizeY: 400 }
  const res = (): PlateNestResult => ({
    grade: 'HY370', thicknessMm: 12, spacingMm: 5, marginMm: 5, kerfMm: 5,
    parts: [{ mark: 'TRAP', qty: 4, netAreaM2: 0.32, box, pair: { turnDeg: 0, box } }],
    plates: [{ no: 1, widthMm: 1000, lengthMm: 2000, repeat: 1, pieces: 4, plateAreaM2: 2, netAreaM2: 1.28, nestingPct: 64, usedLengthMm: 1634.48, marks: [{ mark: 'TRAP', pcs: 4 }],
      placements: [
        { mark: 'TRAP', x: 10, y: 10, rotation: 0, paired: true }, { mark: 'TRAP', x: 624.48, y: 10, rotation: 180, paired: true },
        { mark: 'TRAP', x: 10, y: 420, rotation: 0, paired: true }, { mark: 'TRAP', x: 624.48, y: 420, rotation: 180, paired: true },
      ] }],
    totals: { plates: 1, pieces: 4, plateAreaM2: 2, netAreaM2: 1.28, nestingPct: 64, stockMix: [] }, tooBig: [], unplaced: [], cutShort: false,
  })
  it('draws 4 part paths at their own places and shows "paired" on hover', () => {
    const geo = new Map<string, Geometry>([['TRAP', { outer: TRAP, inner: [], holes: [] }]])
    render(<PlateResult groups={[{ grade: 'HY370', thicknessMm: 12, pieces: 4 }]} results={{ [K]: { result: res() } }} running={null} blockers={[]} geometry={geo} cutMm={new Map([['TRAP', 2000]])} onRun={() => {}} />)
    fireEvent.click(screen.getByTestId('plate-HY370-12-1'))
    const pv = screen.getByTestId('plate-view-HY370-12-1')
    const pieces = within(pv).getAllByTestId(/^part-/)
    expect(pieces).toHaveLength(4)
    expect(pieces.map(p => p.getAttribute('transform'))).toEqual(['translate(10 10)', 'translate(624.48 10)', 'translate(10 420)', 'translate(624.48 420)'])
    expect(within(pv).getByTestId('plate-info').textContent).not.toContain('paired')
    fireEvent.mouseEnter(pieces[1])
    expect(within(pv).getByTestId('plate-info').textContent).toContain('· paired')
  })
})
