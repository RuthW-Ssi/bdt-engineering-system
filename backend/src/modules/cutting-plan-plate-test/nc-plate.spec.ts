import { parseNcDetail } from '../bom-upload/nc-parser'
import { HALF_CIRCLE, ncText, SET, SET_FILES, setText } from './__fixtures__/synthetic-plates'
import { blocks, loop, loopArea, PlatePart, readPlate, REASON, round } from './nc-plate'

// All NC1 text here is synthetic (CPP-D-12, 2026-12-01): no customer files in the repo. The 17-plate set and the
// half-circle plate are built in __fixtures__/synthetic-plates.ts; every expected number below is worked out from
// that geometry (rectangle w x h, shoelace for the other outlines, π x d per hole, unit weight = t x 7.85).
const read = (name: string) => setText(name.replace(/\.nc1$/, ''))
const part = (name: string, content = read(name)): PlatePart => {
  const r = readPlate(name, content)
  if (!('part' in r)) throw new Error(`${name}: ${'reason' in r ? r.reason : 'not a plate'}`)
  return r.part
}
const reason = (name: string, content: string) => {
  const r = readPlate(name, content)
  return 'reason' in r ? r.reason : null
}

// TC-00 (CPP-ST-001): mark, grade, t, length x width, qty, area m², weight kg, cut mm, holes [dia, count][]
const TC00: [string, string, number, number, number, number, number, number, number, [number, number][]][] = [
  ['SP-1', 'HY370', 12, 320, 145, 4, 0.0464, 4.371, 1206.46, [[22, 4]]], // 2 x (320 + 145) + 4π x 22
  ['SP-2', 'HY370', 5, 123, 54.5, 24, 0.006704, 0.263, 355.0, []],
  ['SP-3', 'HY370', 12, 235, 200, 2, 0.047, 4.427, 1146.46, [[22, 4]]],
  ['SP-4', 'HY370', 12, 240, 200, 2, 0.0472, 4.446, 1133.03, [[22, 4]]], // 240 x 200 less a 40 x 40 / 2 chamfer
  ['SP-5', 'HY370', 8, 295, 224, 2, 0.06608, 4.15, 1264.19, [[18, 4]]],
  ['SP-6', 'HY370', 5, 123, 69.1, 2, 0.008499, 0.334, 384.2, []],
  ['SP-7', 'HY370', 8, 245, 75, 4, 0.018375, 1.154, 753.1, [[18, 2]]],
  ['SP-8', 'HY370', 5, 120, 120, 2, 0.0144, 0.565, 480.0, []],
  ['SP-9', 'HY370', 5, 123, 29, 2, 0.003567, 0.14, 304.0, []],
  ['SP-10', 'SM520', 16, 400, 210, 2, 0.070013, 8.794, 1807.45, [[27, 8]]], // 6-point outline, shoelace
  ['SP-11', 'SM520', 16, 390, 210, 1, 0.068275, 8.575, 1789.36, [[27, 8]]],
  ['SP-12', 'SM520', 16, 380, 205, 1, 0.06605, 8.296, 1766.08, [[27, 8]]],
  ['SP-13', 'SM520', 16, 395, 205, 1, 0.068475, 8.6, 1792.78, [[27, 8]]],
  ['SP-14', 'HY370', 8, 220, 220, 2, 0.0484, 3.04, 993.1, [[18, 2]]],
  ['SP-15', 'HY370', 12, 245, 145, 8, 0.035525, 3.346, 918.23, [[22, 2]]],
  ['SP-16', 'HY370', 12, 145, 90, 8, 0.01305, 1.229, 608.23, [[22, 2]]],
  ['SP-17', 'HY370', 5, 300, 150, 8, 0.045, 1.766, 900.0, []],
]

// Synthetic NC1 text: SP-17-style header (PL5, 300 x 150), then the given blocks
const header = (o: { code?: string; profile?: string; comments?: number } = {}) => [
  'ST', ...Array(o.comments ?? 1).fill('** syn.nc1'), '  00T100-1', '  SYN', '  8', '  SYN', '  HY370', '  1', `  ${o.profile ?? 'PL5'}`, `  ${o.code ?? 'B'}`,
  '     300.00', '     150.00', '       5.00', '       5.00', '       5.00', '       0.00', '     39.250', '      0.000', '0', '0', '0', '0',
]
const rows = (pts: number[][]) => pts.map(([x, y, r = 0]) => `  ${x.toFixed(2)} ${y.toFixed(2)} ${r.toFixed(2)} 0.00 0.00 0.00 0.00`)
const AK = ['AK', ...rows([[0, 0], [300, 0], [300, 150], [0, 150], [0, 0]])]
const nc = (...blocksIn: string[][]) => [...header(), ...blocksIn.flat(), 'EN'].join('\r\n')
/** A 1e100 mm square, 1e100 mm thick, with a matching unit weight: 7.85e294 kg a piece. */
const hugePlate = (qty: number, mark = 'SYN') => {
  const h = header()
  h[5] = `  ${mark}` // header piece mark
  h[7] = `  ${qty}`
  h.splice(10, 7, '  1e100', '  1e100', '  1e100', '  1e100', '  1e100', '  0.00', '  7.85e100')
  return [...h, 'AK', ...rows([[0, 0], [1e100, 0], [1e100, 1e100], [0, 1e100], [0, 0]]), 'EN'].join('\r\n')
}

describe('readPlate — the 17-plate synthetic set (TC-00, TC-04..06, TC-10)', () => {
  const files = SET_FILES.map(f => f.name)

  it('reads all 17 files into 17 parts with no warning', () => {
    expect(files).toHaveLength(17)
    expect(SET).toHaveLength(17)
    expect(files.map(f => readPlate(f, read(f))).filter(r => 'reason' in r)).toEqual([])
  })

  it.each(TC00)('%s matches TC-00', (mark, grade, t, len, wid, qty, area, weight, cut, holes) => {
    const p = part(`${mark}.nc1`)
    expect(p.mark).toBe(mark)
    expect(p.grade).toBe(grade)
    expect(p.profile).toBe(`PL${t}`)
    expect(p.thicknessMm).toBe(t)
    expect(p.lengthMm).toBeCloseTo(len, 2)
    expect(p.widthMm).toBeCloseTo(wid, 2)
    expect(p.qty).toBe(qty)
    expect(Math.abs(p.areaM2 - area)).toBeLessThanOrEqual(0.000005)
    expect(Math.abs(p.weightKg - weight)).toBeLessThanOrEqual(0.01)
    expect(Math.abs(p.cutLengthMm - cut)).toBeLessThanOrEqual(0.5)
    expect(p.holes.map(h => [h.diameterMm, h.count])).toEqual(holes)
    expect(p.cutouts).toBe(0)
    expect(p.unitWeightKgM2).toBeCloseTo(t * 7.85, 3)
  })

  it('SP-1: gross area, 4 x Ø22 IK circles at the hole centres (TC-04)', () => {
    const p = part('SP-1.nc1')
    expect(p.areaM2).toBeCloseTo(0.0464, 6)
    expect(p.weightKg).toBeCloseTo(0.0464 * 94.2, 3)
    expect(p.cutLengthMm).toBeCloseTo(2 * (320 + 145) + 4 * Math.PI * 22, 1)
    expect(p.geometry.holes.map(h => [h.x, h.y, h.d])).toEqual([[35, 40, 22], [95, 40, 22], [35, 105, 22], [95, 105, 22]])
    expect(p.geometry.outer).toHaveLength(5)
    expect(p.geometry.inner).toEqual([])
  })

  it('hole counts over the set: 56 holes, Ø18 x 8, Ø22 x 16, Ø27 x 32 (TC-10)', () => {
    const all = files.map(f => part(f))
    const total = new Map<number, number>()
    for (const p of all) for (const h of p.holes) total.set(h.diameterMm, (total.get(h.diameterMm) ?? 0) + h.count)
    expect(Object.fromEntries(total)).toEqual({ 18: 8, 22: 16, 27: 32 })
    expect(all.reduce((n, p) => n + p.qty, 0)).toBe(75)
  })

  it('both readers read the same numbers: outline less every IK loop = parseNcDetail area', () => {
    for (const f of files) {
      const lines = read(f).split('\n').map(l => l.trimEnd())
      const outer = loopArea(loop(blocks(lines, 'AK')[0]))
      const inner = blocks(lines, 'IK').map(r => Math.max(0, loopArea(loop(r)))).reduce((s, a) => s + a, 0)
      expect(Math.abs((outer - inner) / 1e6 - parseNcDetail(f, read(f)).areaM2!)).toBeLessThan(1e-6)
    }
  })
})

describe('readPlate — IK circles vs cut-outs (TC-11, synthetic)', () => {
  it('a square IK is a cut-out: no hole, area taken off, its edge is cut', () => {
    const p = part('ik-rect.nc1', nc(['IK', ...rows([[100, 50], [150, 50], [150, 100], [100, 100], [100, 50]])], AK))
    expect(p.holes).toEqual([])
    expect(p.cutouts).toBe(1)
    expect(p.geometry.inner).toHaveLength(1)
    expect(p.areaM2).toBeCloseTo((300 * 150 - 50 * 50) / 1e6, 9)
    expect(p.cutLengthMm).toBeCloseTo(1100, 2)
  })

  it.each([
    ['two arcs with different r', [[100, 86, 11], [100, 64, 12], [100, 86]]],
    ['a chord that is not 2r', [[100, 80, 11], [100, 64, 11], [100, 80]]],
    ['opposite r signs', [[100, 86, 11], [100, 64, -11], [100, 86]]],
  ])('%s is a cut-out, not a hole', (_name, pts) => {
    const p = part('syn.nc1', nc(['IK', ...rows(pts as number[][])], AK))
    expect(p.holes).toEqual([])
    expect(p.cutouts).toBe(1)
  })

  it('a circle of 4 quarter-arcs is one hole', () => {
    const p = part('syn.nc1', nc(['IK', ...rows([[100, 86, 11], [89, 75, 11], [100, 64, 11], [111, 75, 11], [100, 86]])], AK))
    expect(p.holes).toEqual([{ diameterMm: 22, count: 1 }])
    expect(p.geometry.holes[0]).toEqual({ x: 100, y: 75, d: 22 })
    expect(p.cutouts).toBe(0)
    expect(p.areaM2).toBeCloseTo(0.045, 9)
  })

  it('an uneven circle (¼ + ¼ + ½) is one hole, centred right', () => {
    const p = part('syn.nc1', nc(['IK', ...rows([[100, 86, 11], [89, 75, 11], [100, 64, 11], [100, 86]])], AK))
    expect(p.holes).toEqual([{ diameterMm: 22, count: 1 }])
    expect(p.geometry.holes[0]).toEqual({ x: 100, y: 75, d: 22 })
    expect(p.cutouts).toBe(0)
    expect(p.areaM2).toBeCloseTo(0.045, 9)
  })

  it('a star of inward arcs (4 x r = -11) is a cut-out, not a hole', () => {
    const p = part('syn.nc1', nc(['IK', ...rows([[100, 86, -11], [89, 75, -11], [100, 64, -11], [111, 75, -11], [100, 86]])], AK))
    expect(p.holes).toEqual([])
    expect(p.cutouts).toBe(1)
  })

  it('two half-arcs with r = -11 are one hole: π x 22 added to the cut, area unchanged', () => {
    const p = part('syn.nc1', nc(['IK', ...rows([[100, 86, -11], [100, 64, -11], [100, 86]])], AK))
    expect(p.holes).toEqual([{ diameterMm: 22, count: 1 }])
    expect(p.geometry.holes[0]).toEqual({ x: 100, y: 75, d: 22 })
    expect(p.cutouts).toBe(0)
    expect(p.areaM2).toBeCloseTo(0.045, 9)
    expect(p.cutLengthMm).toBeCloseTo(900 + Math.PI * 22, 2)
  })

  it('BO Ø22 + IK Ø22 = 2 x Ø22, and neither changes the area', () => {
    const p = part('syn.nc1', nc(['BO', '  v 50.00s 50.00 22.00 0.00'], ['IK', ...rows([[100, 86, 11], [100, 64, 11], [100, 86]])], AK))
    expect(p.holes).toEqual([{ diameterMm: 22, count: 2 }])
    expect(p.areaM2).toBeCloseTo(0.045, 9)
    expect(p.cutLengthMm).toBeCloseTo(900 + 2 * Math.PI * 22, 2)
  })

  // CPP-ST-004 AC6: % nesting uses the NET area (outline less cut-outs and holes); the gross areaM2 above stays as it is
  it('net area: outline less a cut-out and every hole (BO, IK, half-arcs with r < 0); the gross area is unchanged', () => {
    const p = part('syn.nc1', nc(
      ['BO', '  v 50.00s 50.00 22.00 0.00'],
      ['IK', ...rows([[100, 86, 11], [100, 64, 11], [100, 86]])],
      ['IK', ...rows([[200, 86, -11], [200, 64, -11], [200, 86]])],
      ['IK', ...rows([[230, 50], [260, 50], [260, 80], [230, 80], [230, 50]])],
    AK))
    const hole = Math.PI * 11 ** 2
    expect(p.areaM2).toBeCloseTo((300 * 150 - 900) / 1e6, 9)
    expect(p.netAreaM2).toBeCloseTo((300 * 150 - 900 - 3 * hole) / 1e6, 6)
  })

  it('net area of SP-1 (4 x Ø22 IK): gross 0.0464 less 4 x 380.13 mm²', () => {
    expect(part('SP-1.nc1').netAreaM2).toBeCloseTo((46400 - 4 * Math.PI * 11 ** 2) / 1e6, 6)
  })

  // 2026-12-01 (CPP-ST-001 fix, QA on real data): a concave half circle written in 2-decimal coordinates has a half
  // chord a little longer than |r|, and was read as a straight line (a real plate came out +22 % heavy). HALF_CIRCLE
  // has r = -75 and a half chord of 75.0042 mm. Shoelace of its 6 points = 63,932.635 mm², straight perimeter
  // 1,146.845 mm, chord 150.008 mm.
  it('a concave half circle in 2-decimal coordinates (half chord 0.0042 mm > |r|) is cut away, not read as straight', () => {
    const text = ncText(HALF_CIRCLE)
    const p = part('SP-A7.nc1', text)
    expect(p.areaM2).toBeCloseTo((63932.635 - (Math.PI * 75 ** 2) / 2) / 1e6, 6) // 0.055097
    expect(p.weightKg).toBeCloseTo(4.325, 3) // x 78.5 kg/m²; read as a straight line it was 5.019 kg (+16 %)
    expect(p.cutLengthMm).toBeCloseTo(1146.845 - 150.008 + Math.PI * 75 + 4 * Math.PI * 22, 1) // 1508.92
    expect(p.holes).toEqual([{ diameterMm: 22, count: 4 }]) // BO rows
    expect(p.geometry.holes.map(h => [h.x, h.y])).toEqual([[50, 50], [250, 50], [275, 150], [280, 250]])
    expect(p.cutouts).toBe(0)
    expect(p.geometry.outer[3]).toEqual({ x: 219.65, y: 250.14, r: -75 })
    const lines = text.split('\n').map(l => l.trimEnd())
    expect(loopArea(loop(blocks(lines, 'AK')[0])) / 1e6).toBeCloseTo(parseNcDetail('SP-A7.nc1', text).areaM2!, 9) // both readers agree
  })

  it('an AK with an arc gives the same area as parseNcDetail', () => {
    const text = nc(['AK', ...rows([[0, 0], [300, 0], [300, 130, -20], [280, 150], [0, 150], [0, 0]])])
    expect(part('syn.nc1', text).areaM2).toBeCloseTo(parseNcDetail('syn.nc1', text).areaM2!, 6)
  })
})

describe('readPlate — files left out (TC-13)', () => {
  const px2 = read('SP-2.nc1')
  const px1 = read('SP-1.nc1')
  it.each([
    ['no-st.nc1', px2.replace(/^ST\r?\n/, ''), REASON.noStEn],
    ['no-en.nc1', px2.replace(/EN\r?\n?$/, ''), REASON.noStEn],
    ['empty.nc1', '', REASON.noStEn],
    ['readme.nc1', 'hello', REASON.noStEn],
    ['no-ak.nc1', px1.replace(/AK\r?\n[\s\S]*?(?=EN)/, ''), REASON.noAk],
    ['two-comments.nc1', nc(AK).replace('** syn.nc1', '** syn.nc1\r\n** second'), REASON.header],
    ['SP-1.dxf', px1, REASON.notNc],
    ['no-length.nc1', nc(AK).replace('     300.00', '       0.00'), REASON.noSize],
    ['no-thickness.nc1', nc(AK).replaceAll('       5.00', '       0.00'), REASON.noSize],
    ['no-unit-weight.nc1', nc(AK).replace('     39.250', '      0.000'), REASON.noUnitWeight],
    ['long-line.nc1', nc(AK).replace('  SYN', `  ${'1'.repeat(201)}`), REASON.longLine],
    ['long-token.nc1', nc(['AK', `  ${'9'.repeat(5000)}x 0.00 0.00`, ...AK.slice(1)]), REASON.longLine],
    ['huge-ak-x.nc1', read('SP-17.nc1').replace(/(AK\r?\n[^\n]*\n)([^\n]*)/, '$1  1e200 0.00 0.00 0.00 0.00 0.00 0.00'), REASON.outOfRange], // one far point, finite
    ['huge-weight.nc1', nc(AK).replace('     39.250', '1e307'), REASON.unitWeight(39.25, 5)],
    ['uw-1e307.nc1', px2.replace('     39.250', '  1e307'), REASON.unitWeight(39.25, 5)], // QA r2: group total overflowed
    ['uw-80-on-t12.nc1', px1.replace('     94.200', '     80.000'), REASON.unitWeight(94.2, 12)], // mildly wrong
    ['uw-2.5pc-high.nc1', px1.replace('     94.200', '     96.555'), REASON.unitWeight(94.2, 12)],
    ['uw-negative-zero.nc1', nc(AK).replace('     39.250', '-1.000'), REASON.noUnitWeight],
    // thickness and unit weight agree but are absurd: weight x qty would push a group sum towards Infinity
    ['huge-t-qty.nc1', hugePlate(1e7 * 10), REASON.outOfRange],
    ['huge.nc1', nc(['AK', ...rows([[0, 0], [1e200, 0], [1e200, 1e200], [0, 1e200], [0, 0]])]), REASON.outOfRange], // toFixed writes 1e+200,
  ])('%s is left out with a reason', (name, content, why) => {
    expect(reason(name, content)).toBe(why)
  })

  // Tao 2026-12-01: NC files that are not plates are dropped silently (no reason, no warning). CPP-D-09: header code B is
  // not enough, the profile must start with PL or PLT; Tekla writes unrolled pipes and couplings with code B.
  it.each([
    ['shape-shs.nc1', [...header({ code: 'M', profile: 'SHS125x125x3.2' }), 'EN'].join('\n')],
    ['shape-l.nc1', [...header({ code: 'L', profile: 'L50X50X5' }), 'EN'].join('\n')],
    ['shape-rod.nc1', [...header({ code: 'M', profile: 'ROD 20' }), 'EN'].join('\n')],
    ['pipe-code-b.nc1', nc(AK).replace('  PL5\r', '  PIPE 139.8X5\r')],
    ['coupling-code-b.nc1', nc(AK).replace('  PL5\r', '  COUPLING 50A\r')],
    ['rod-code-b.nc1', nc(AK).replace('  PL5\r', '  ROD 20\r')],
    ['l-code-b.nc1', nc(AK).replace('  PL5\r', '  L50X50X5\r')],
    ['flat-bar-code-b.nc1', nc(AK).replace('  PL5\r', '  FB50*5\r')],
    ['no-profile-code-b.nc1', nc(AK).replace('  PL5\r', '  \r')],
  ])('%s is not a plate: dropped, no part and no reason', (name, content) => {
    expect(readPlate(name, content)).toEqual({ nonPlate: true })
  })

  it.each(['PL5', 'PLT5', 'pl5', 'Plt5', '  PL5  ', 'PLATE5'])('profile %p starts with PL / PLT: read as a plate (CPP-D-09)', profile => {
    expect(part('syn.nc1', nc(AK).replace('  PL5\r', `  ${profile}\r`)).profile).toBe(profile.trim())
  })

  it('the unit weight message names the expected value', () => {
    expect(REASON.unitWeight(94.2, 12)).toBe('Unit weight does not match the thickness (expected about 94.2 kg/m² for 12 mm) - check the NC1 header')
  })

  it('a unit weight within 2 % of thickness x 7.85 is read', () => {
    expect(part('SP-1.nc1', px1.replace('     94.200', '     95.900')).unitWeightKgM2).toBe(95.9) // +1.8 %
    expect(part('SP-1.nc1', px1.replace('     94.200', '     92.500')).unitWeightKgM2).toBe(92.5) // -1.8 %
  })

  it('a plate just under the per-mark limit is read and its numbers are finite', () => {
    const p = part('huge-t.nc1', hugePlate(1e7))
    expect(p.weightKg * p.qty).toBeLessThan(Number.MAX_VALUE / 1e6)
    expect([p.areaM2, p.weightKg, p.cutLengthMm].every(Number.isFinite)).toBe(true)
  })

  it('round() never overflows: a value too big for decimals comes back as it is', () => {
    expect(round(1.23456, 3)).toBe(1.235)
    expect(round(-1.23456, 2)).toBe(-1.23)
    expect(round(1e306, 3)).toBe(1e306) // 1e306 * 1000 is Infinity
    expect(round(Number.MAX_VALUE, 6)).toBe(Number.MAX_VALUE)
  })

  it('reads a .nc file too', () => {
    expect(part('SP-1.nc', px1).mark).toBe('SP-1')
  })

  it('takes the mark from the header piece mark, so a renamed file keeps it', () => {
    expect(part('renamed copy.nc1', px1)).toMatchObject({ mark: 'SP-1', file: 'renamed copy.nc1' })
  })

  it('falls back to the file name when the header has no piece mark', () => {
    const lines = px1.split('\n')
    lines[5] = '  ' // header [3], after ST and the comment line
    expect(part('SP-1-copy.nc1', lines.join('\n')).mark).toBe('SP-1-copy')
  })

  it('a UTF-8 BOM at the start is ignored', () => {
    expect(part('SP-1.nc1', `\uFEFF${px1}`).mark).toBe('SP-1')
  })
})

// CPP-ST-038: BO slots. Synthetic lines in the layout of a real Tekla slot row: x, y, d, depth with 'l', then a, b, angle.
describe('readPlate BO slots (CPP-ST-038)', () => {
  const PLATE = { mark: 'SYN-S', grade: 'HY370', t: 10, qty: 1, outline: [[0, 0], [200, 0], [200, 200], [0, 200]] as [number, number][] }
  const row = (x: number, y: number, d: number, tail: string) => `  v ${x.toFixed(2).padStart(10)}s${y.toFixed(2).padStart(11)}${d.toFixed(2).padStart(11)}${tail}`
  /** a 200 x 200 plate with the given BO rows */
  const withBo = (...rows: string[]) => ncText(PLATE).replace('\r\nEN', ['', 'BO', ...rows, 'EN'].join('\r\n'))
  const slot = (a: number, b: number, deg: number, d = 20, x = 40, y = 50) =>
    row(x, y, d, `      0.00l${a.toFixed(2).padStart(10)}${b.toFixed(2).padStart(11)}${deg.toFixed(2).padStart(11)}`)
  const plain = part('SYN-S.nc1', ncText(PLATE))
  const read = (...rows: string[]) => part('SYN-S.nc1', withBo(...rows))
  const holeMm2 = Math.PI * 10 ** 2
  const close = (a: number, b: number, tol: number) => expect(Math.abs(a - b)).toBeLessThanOrEqual(tol)

  it('a only (30 0 0): second end at (70, 50); net less π·10² + 20 x 30; cut + π·20 + 60; summary slot 30', () => {
    const p = read(slot(30, 0, 0))
    expect(p.geometry.holes).toEqual([{ x: 40, y: 50, d: 20, slot: { dx: 30, dy: 0 } }])
    close(p.netAreaM2, plain.netAreaM2 - (holeMm2 + 600) / 1e6, 1e-6)
    close(p.cutLengthMm, plain.cutLengthMm + Math.PI * 20 + 60, 0.01)
    expect(p.holes).toEqual([{ diameterMm: 20, count: 1, slotMm: 30 }])
    expect([p.areaM2, p.weightKg]).toEqual([plain.areaM2, plain.weightKg]) // gross area and weight unchanged
  })

  it('b only (0 30 0): along y, second end at (40, 80); same area and cut length', () => {
    const a = read(slot(30, 0, 0))
    const p = read(slot(0, 30, 0))
    expect(p.geometry.holes[0].slot).toEqual({ dx: 0, dy: 30 })
    expect([p.netAreaM2, p.cutLengthMm]).toEqual([a.netAreaM2, a.cutLengthMm])
  })

  it('with an angle: (30 0 90) = (0 30 0); (0 30 90) points to -x; (30 0 30) ends at (65.981, 65.000)', () => {
    expect(read(slot(30, 0, 90)).geometry.holes[0].slot).toEqual({ dx: 0, dy: 30 })
    expect(read(slot(0, 30, 90)).geometry.holes[0].slot).toEqual({ dx: -30, dy: 0 })
    const s = read(slot(30, 0, 30)).geometry.holes[0]
    expect([round(s.x + s.slot!.dx, 3), round(s.y + s.slot!.dy, 3)]).toEqual([65.981, 65])
    expect(read(slot(30, 0, 30)).netAreaM2).toBe(read(slot(30, 0, 0)).netAreaM2) // the angle does not change L
  })

  it('a slot of length 0 (0 0 0 after the l) is a plain round hole', () => {
    const p = read(slot(0, 0, 0))
    expect(p.geometry.holes).toEqual([{ x: 40, y: 50, d: 20 }])
    expect(p.holes).toEqual([{ diameterMm: 20, count: 1 }])
    expect(p).toEqual(read(row(40, 50, 20, '')))
  })

  it('one slot and one round hole of the same d: listed apart, round first; each cut once', () => {
    const p = read(slot(30, 0, 0), slot(30, 0, 0, 20, 120, 50), row(100, 150, 20, ''), row(150, 150, 18, ''))
    expect(p.holes).toEqual([{ diameterMm: 18, count: 1 }, { diameterMm: 20, count: 1 }, { diameterMm: 20, count: 2, slotMm: 30 }])
    close(p.cutLengthMm, plain.cutLengthMm + Math.PI * (20 * 3 + 18) + 2 * 60, 0.01)
  })

  it('the benchmark example on a synthetic plate (80 x 100, d 26, 29 0 0): net 0.006715 m², slot cut 139.68 mm', () => {
    const small = { ...PLATE, outline: [[0, 0], [100, 0], [100, 80], [0, 80]] as [number, number][] }
    const text = ncText(small).replace('\r\nEN', ['', 'BO', slot(29, 0, 0, 26, 35.5, 40), 'EN'].join('\r\n'))
    const p = part('SYN-S.nc1', text)
    expect(p.netAreaM2).toBe(0.006715) // 8,000 - (π·13² + 26 x 29) = 6,715.07 mm²
    close(p.cutLengthMm - 360, 139.68, 0.01) // outline 2 x (100 + 80) = 360
    expect(p.holes).toEqual([{ diameterMm: 26, count: 1, slotMm: 29 }])
  })

  it('a file with no slot reads exactly as before (no slot key, no summary change)', () => {
    const p = read(row(40, 50, 20, ''), row(100, 100, 22, ''))
    expect(JSON.stringify(p.geometry.holes)).toBe('[{"x":40,"y":50,"d":20},{"x":100,"y":100,"d":22}]')
    expect(p.holes).toEqual([{ diameterMm: 20, count: 1 }, { diameterMm: 22, count: 1 }])
  })
})
