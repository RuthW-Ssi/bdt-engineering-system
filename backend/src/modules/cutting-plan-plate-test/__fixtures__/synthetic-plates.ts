// Synthetic Tekla NC1 plate files for the CP-Plate-Test specs (CPP-D-12, 2026-12-01): no customer files in the repo.
// The text follows the layout of a real Tekla export (CRLF, ST + one '**' comment line, 16 header lines, IK / AK / BO
// blocks, EN), so the specs test the same reading paths the real files did. Marks and orders are invented.

/** Contour point x, y and optional r (a non-zero r makes the segment that starts here an arc). */
export type Pt = [number, number, number?]
export interface Hole { x: number; y: number; d: number }
export interface SynPlate {
  mark: string
  grade: string
  t: number
  qty: number
  outline: Pt[] // open: the builder repeats the first point to close it, as Tekla does
  ik?: Hole[] // holes written as IK circles (two half-arcs, like Tekla)
  bo?: Hole[] // holes written as BO rows
  profile?: string // default `PL${t}`
  lengthMm?: number // default: outline bounding box
  widthMm?: number
  order?: string
}

const f = (v: number, w: number, dp = 2) => v.toFixed(dp).padStart(w)
const TAIL = '       0.00       0.00       0.00       0.00'
const row = ([x, y, r = 0]: Pt, i: number, face: string) =>
  i === 0 ? `  v ${f(x, 10)}${face}${f(y, 11)}${f(r, 11)}${TAIL}` : `    ${f(x, 10)} ${f(y, 11)}${f(r, 11)}${TAIL}`

/** IK block of a round hole: two half-arcs of radius d/2 and the closing point, as Tekla writes it. */
const ikCircle = ({ x, y, d }: Hole) => ['IK', ...([[x, y + d / 2, d / 2], [x, y - d / 2, d / 2], [x, y + d / 2]] as Pt[]).map((p, i) => row(p, i, 's'))]

export function ncText(p: SynPlate): string {
  const xs = p.outline.map(q => q[0])
  const ys = p.outline.map(q => q[1])
  const length = p.lengthMm ?? Math.max(...xs) - Math.min(...xs)
  const width = p.widthMm ?? Math.max(...ys) - Math.min(...ys)
  const lines = [
    'ST', `** ${p.mark}.nc1`, `  ${p.order ?? '00T100-1'}`, `  ${p.mark}`, '  1', `  ${p.mark}`, `  ${p.grade}`, `  ${p.qty}`,
    `  ${p.profile ?? `PL${p.t}`}`, '  B',
    f(length, 11), f(width, 11), f(p.t, 11), f(p.t, 11), f(p.t, 11), f(0, 11), f(p.t * 7.85, 11, 3), f(1, 11, 3),
    f(0, 11, 3), f(0, 11, 3), f(0, 11, 3), f(0, 11, 3),
    '', '', '', '',
    ...(p.ik ?? []).flatMap(ikCircle),
    'AK', ...[...p.outline, [p.outline[0][0], p.outline[0][1]] as Pt].map((q, i) => row(q, i, 'u')),
    ...(p.bo?.length ? ['BO', ...p.bo.map(b => `  v ${f(b.x, 10)}s${f(b.y, 11)}${f(b.d, 11)}`)] : []),
    'EN',
  ]
  return lines.join('\r\n')
}

const rect = (l: number, w: number): Pt[] => [[0, 0], [l, 0], [l, w], [0, w]]
const holes = (d: number, ...xy: [number, number][]): Hole[] => xy.map(([x, y]) => ({ x, y, d }))
const ROW27 = holes(27, [50, 60], [50, 125], [135, 60], [135, 125], [245, 60], [245, 125], [330, 60], [300, 140])

/**
 * 17 synthetic plates in 4 groups (grade + thickness): HY370 5 mm (5 marks, 38 pcs), HY370 8 mm (3, 8),
 * HY370 12 mm (5, 24), SM520 16 mm (4, 5). 56 holes, all IK circles: Ø18 x 8, Ø22 x 16, Ø27 x 32. 75 pieces.
 */
export const SET: SynPlate[] = [
  { mark: 'SP-1', grade: 'HY370', t: 12, qty: 4, outline: rect(320, 145), ik: holes(22, [35, 40], [95, 40], [35, 105], [95, 105]) },
  { mark: 'SP-2', grade: 'HY370', t: 5, qty: 24, outline: rect(123, 54.5) },
  { mark: 'SP-3', grade: 'HY370', t: 12, qty: 2, outline: rect(235, 200), ik: holes(22, [40, 40], [195, 40], [40, 160], [195, 160]) },
  // 40 x 40 chamfer on one corner
  { mark: 'SP-4', grade: 'HY370', t: 12, qty: 2, outline: [[0, 0], [240, 0], [240, 160], [200, 200], [0, 200]], ik: holes(22, [40, 40], [200, 40], [40, 160], [150, 160]) },
  { mark: 'SP-5', grade: 'HY370', t: 8, qty: 2, outline: rect(295, 224), ik: holes(18, [40, 40], [255, 40], [40, 184], [255, 184]) },
  { mark: 'SP-6', grade: 'HY370', t: 5, qty: 2, outline: rect(123, 69.1) },
  { mark: 'SP-7', grade: 'HY370', t: 8, qty: 4, outline: rect(245, 75), ik: holes(18, [40, 37.5], [205, 37.5]) },
  { mark: 'SP-8', grade: 'HY370', t: 5, qty: 2, outline: rect(120, 120) },
  { mark: 'SP-9', grade: 'HY370', t: 5, qty: 2, outline: rect(123, 29) },
  // 6-point outlines with 8 x Ø27
  { mark: 'SP-10', grade: 'SM520', t: 16, qty: 2, outline: [[0, 0], [400, 0], [400, 100], [300, 210], [185, 175], [0, 175]], ik: ROW27 },
  { mark: 'SP-11', grade: 'SM520', t: 16, qty: 1, outline: [[0, 0], [390, 0], [390, 100], [295, 210], [185, 175], [0, 175]], ik: ROW27 },
  { mark: 'SP-12', grade: 'SM520', t: 16, qty: 1, outline: [[0, 0], [380, 0], [380, 100], [290, 205], [185, 175], [0, 175]], ik: ROW27 },
  { mark: 'SP-13', grade: 'SM520', t: 16, qty: 1, outline: [[0, 0], [395, 0], [395, 95], [300, 205], [185, 175], [0, 175]], ik: ROW27 },
  { mark: 'SP-14', grade: 'HY370', t: 8, qty: 2, outline: rect(220, 220), ik: holes(18, [60, 110], [160, 110]) },
  { mark: 'SP-15', grade: 'HY370', t: 12, qty: 8, outline: rect(245, 145), ik: holes(22, [60, 72.5], [185, 72.5]) },
  { mark: 'SP-16', grade: 'HY370', t: 12, qty: 8, outline: rect(145, 90), ik: holes(22, [40, 45], [105, 45]) },
  { mark: 'SP-17', grade: 'HY370', t: 5, qty: 8, outline: rect(300, 150) },
]

export const SET_FILES = SET.map(p => ({ name: `${p.mark}.nc1`, text: ncText(p) }))
export const setText = (mark: string) => {
  const hit = SET_FILES.find(s => s.name === `${mark}.nc1`)
  if (!hit) throw new Error(`no synthetic plate ${mark}`)
  return hit.text
}

/**
 * A PL10 plate with a concave exact half circle (r = -75, centre (159.75, 205), chord at 37°) whose end points are
 * written with 2 decimals: half the chord comes out 0.0042 mm longer than |r|. Before 2026-12-01 such a segment was
 * read as a straight line. Plus 4 x Ø22 BO holes.
 */
export const HALF_CIRCLE: SynPlate = {
  mark: 'SP-A7',
  order: '00T200-1',
  grade: 'HY370',
  t: 10,
  qty: 2,
  outline: [[0, 0], [300, 0], [300, 320], [219.65, 250.14, -75], [99.85, 159.86], [0, 170]],
  bo: holes(22, [50, 50], [250, 50], [275, 150], [280, 250]),
}
