import { parseNcDetail, parseNcFile } from './nc-parser'

// Synthetic DSTV NC1 files (same layout as Tekla's export — see wiki
// features/mo-part-round3-impl-plan §A). No customer files committed.
function nc(opts: { mark?: string; code?: string; profile?: string; qty?: number; length?: number; height?: number; t?: number; unit?: number; blocks?: string }) {
  const { mark = 'X-p1', code = 'B', profile = 'PL10', qty = 2, length = 300, height = 200, t = 10, unit = 78.5, blocks = '' } = opts
  return [
    'ST',
    `** ${mark}.nc1`,
    '  00X999-1', `  ${mark}`, '  2008', `  ${mark}`, '  HY370', `  ${qty}`, `  ${profile}`, `  ${code}`,
    `     ${length.toFixed(2)}`, `     ${height.toFixed(2)}`, `      ${t.toFixed(2)}`, `      ${t.toFixed(2)}`, `      ${t.toFixed(2)}`,
    '       0.00', `     ${unit.toFixed(3)}`, '      1.000', '      0.000', '      0.000', '      0.000', '      0.000',
    '', '',
    blocks,
    'EN',
  ].join('\n')
}

const RECT = [
  'AK',
  '  v       0.00u      0.00       0.00',
  '        300.00s      0.00       0.00',
  '        300.00     200.00       0.00',
  '          0.00     200.00       0.00',
  '          0.00       0.00       0.00',
].join('\n')
const HOLES = ['BO', '  v      60.02s     54.98      22.00', '  v     190.02s     55.11      22.00'].join('\n')
const INNER = ['IK', '  v     100.00     50.00       0.00', '        150.00     50.00       0.00', '        150.00    100.00       0.00', '        100.00    100.00       0.00', '        100.00     50.00       0.00'].join('\n')

describe('parseNcDetail — plates', () => {
  // Tekla's Part List weight is the gross plate (holes NOT deducted) — checked
  // on 671 real plates, median error 0.09% with this rule.
  it('computes gross area from the contour (holes not deducted), piece weight, cut length and hole groups', () => {
    const d = parseNcDetail('X-p1.nc1', nc({ blocks: `${RECT}\n${HOLES}` }))
    expect(d.partMark).toBe('X-p1')
    expect(d.orderNo).toBe('00X999-1')
    expect(d.code).toBe('B')
    expect(d.qty).toBe(2)
    expect(d.widthMm).toBe(200)
    expect(d.thicknessMm).toBe(10)
    expect(d.unitWeight).toBe(78.5)
    expect(d.areaM2).toBeCloseTo(0.06, 6)
    expect(d.pieceWeightKg).toBeCloseTo(0.06 * 78.5, 4)
    expect(d.cutLengthMm).toBeCloseTo(1000 + 2 * Math.PI * 22, 2)
    expect(d.holes).toEqual([{ diameter_mm: 22, count: 2 }])
  })

  it('subtracts inner contours (IK) from the area and adds their perimeter to the cut length', () => {
    const d = parseNcDetail('X-p1.nc1', nc({ blocks: `${RECT}\n${INNER}` }))
    expect(d.areaM2).toBeCloseTo(0.06 - 0.0025, 6)
    expect(d.cutLengthMm).toBeCloseTo(1000 + 200, 2)
    expect(d.holes).toEqual([])
  })

  it('follows arcs: a radius on a contour point bulges the segment that starts there (full circle r=100)', () => {
    const circle = ['AK', '  v       0.00u    100.00     100.00', '        200.00     100.00     100.00', '          0.00     100.00       0.00'].join('\n')
    const d = parseNcDetail('X-p2.nc1', nc({ length: 200, height: 200, blocks: circle }))
    expect(d.areaM2).toBeCloseTo(Math.PI * 0.01, 6)
    expect(d.cutLengthMm).toBeCloseTo(2 * Math.PI * 100, 2)
  })

  it('a negative radius cuts a notch: rectangle minus a half-disc', () => {
    const notch = ['AK', '  v       0.00u      0.00       0.00', '        300.00      0.00       0.00', '        300.00    200.00       0.00',
      '        200.00    200.00     -50.00', '        100.00    200.00       0.00', '          0.00    200.00       0.00', '          0.00      0.00       0.00'].join('\n')
    const d = parseNcDetail('X-p3.nc1', nc({ blocks: notch }))
    expect(d.areaM2).toBeCloseTo(0.06 - (Math.PI * 0.05 ** 2) / 2, 6)
  })

  // 2026-12-01 (CPP-ST-001 fix): coordinates and r have 2 decimals, so on an exact half circle half the chord can be
  // a little longer than |r| (worst case ~0.012 mm). Within ARC_TOL_MM (0.015) it is read as a half circle.
  // notch(x) = a 300 x 200 plate with a -50 half circle on the top edge from (200, 200) to (x, 200)
  const notch = (x: string) => ['AK', '  v       0.00u      0.00       0.00', '        300.00      0.00       0.00', '        300.00    200.00       0.00',
    '        200.00    200.00     -50.00', `        ${x}    200.00       0.00`, '          0.00    200.00       0.00', '          0.00      0.00       0.00'].join('\n')

  it('a half circle whose half chord is 0.002 mm longer than |r| (2-decimal rounding) is still a half circle', () => {
    const d = parseNcDetail('X-p4.nc1', nc({ blocks: notch('99.996') }))
    expect(d.areaM2).toBeCloseTo(0.06 - (Math.PI * 0.05 ** 2) / 2, 6)
    expect(d.cutLengthMm).toBeCloseTo(899.996 + Math.PI * 50, 2) // 300 + 200 + 100 + 99.996 + 200 straight, + π x 50
  })

  it('edge of the tolerance: half chord 0.014 mm longer than |r| is a half circle, 0.016 mm is a straight line', () => {
    const arc = parseNcDetail('X-p6.nc1', nc({ blocks: notch('99.972') })) // chord 100.028, half 50.014
    expect(arc.areaM2).toBeCloseTo(0.06 - (Math.PI * 0.05 ** 2) / 2, 6)
    expect(arc.cutLengthMm).toBeCloseTo(899.972 + Math.PI * 50, 2)
    const straight = parseNcDetail('X-p7.nc1', nc({ blocks: notch('99.968') })) // chord 100.032, half 50.016
    expect(straight.areaM2).toBeCloseTo(0.06, 6)
    expect(straight.cutLengthMm).toBeCloseTo(1000, 2)
  })

  it('a gap well beyond rounding (half chord 0.05 mm longer than |r|) stays a straight line, as before', () => {
    const d = parseNcDetail('X-p5.nc1', nc({ blocks: notch(' 99.90') }))
    expect(d.areaM2).toBeCloseTo(0.06, 6)
    expect(d.cutLengthMm).toBeCloseTo(1000, 2)
  })

  // Synthetic plate shaped like the real case QA found (CPP-ST-001): a concave half circle r = -75 on a 37° chord,
  // centre (159.75, 205), end points rounded to 2 decimals: half chord 75.0042 > 75. Shoelace of the 6 points =
  // 63,932.635 mm², straight perimeter 1,146.845 mm, chord 150.008 mm. Before the fix it was read as a straight line:
  // 5.019 kg instead of 4.325 kg (+16 %), and the cut short by π x 75 - 150.008 mm.
  it('a slanted half circle in 2-decimal coordinates is cut away (area, weight, cut length)', () => {
    const ak = ['AK',
      '  v       0.00u      0.00       0.00', '        300.00       0.00       0.00', '        300.00     320.00       0.00',
      '        219.65     250.14     -75.00', '         99.85     159.86       0.00', '          0.00     170.00       0.00',
      '          0.00       0.00       0.00'].join('\n')
    const bo = ['BO', '  v      50.00s     50.00      22.00', '  v     250.00s     50.00      22.00', '  v     275.00s    150.00      22.00', '  v     280.00s    250.00      22.00'].join('\n')
    const d = parseNcDetail('X-px7.nc1', nc({ mark: 'X-px7', length: 300, height: 320, blocks: `${ak}\n${bo}` }))
    expect(d.areaM2).toBeCloseTo((63932.635 - (Math.PI * 75 ** 2) / 2) / 1e6, 6) // 0.055097
    expect(d.pieceWeightKg).toBeCloseTo(4.325, 3)
    expect(d.cutLengthMm).toBeCloseTo(1146.845 - 150.008 + Math.PI * 75 + 4 * Math.PI * 22, 1) // 1508.92
    expect(d.holes).toEqual([{ diameter_mm: 22, count: 4 }])
  })

  it('returns nulls (no throw) for a plate file without a contour', () => {
    const d = parseNcDetail('X-p1.nc1', nc({}))
    expect(d.areaM2).toBeNull()
    expect(d.pieceWeightKg).toBeNull()
    expect(d.cutLengthMm).toBeNull()
  })
})

describe('parseNcDetail — sections', () => {
  it('piece weight = kg/m × length; no area', () => {
    const d = parseNcDetail('X-c1.nc1', nc({ mark: 'X-c1', code: 'I', profile: 'H200X100X5.5X8', qty: 1, length: 6000, unit: 30.7, blocks: RECT }))
    expect(d.pieceWeightKg).toBeCloseTo(184.2, 3)
    expect(d.areaM2).toBeNull()
    expect(d.widthMm).toBeNull()
  })
})

describe('parseNcFile (unchanged contract)', () => {
  it('still returns the original six fields', () => {
    expect(parseNcFile('X-p1.nc1', nc({ blocks: RECT }))).toEqual({
      partMark: 'X-p1', grade: 'HY370', qty: 2, profileBase: 'PL10', lengthMm: 300, weightKg: 78.5,
    })
  })
})
