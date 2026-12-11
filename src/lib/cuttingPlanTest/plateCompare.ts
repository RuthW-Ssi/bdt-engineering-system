import type { PlateNestMode, PlateNestResult, PlateSpGroup, PlateSpUploadData } from '../../api/cutting-plan-plate-test'
import { markKey } from '../../components/cuttingPlanTest/plate-qty'
import { gradeKey, MAX_STOCK_SIZES } from '../../components/cuttingPlanTest/plate-setup'
import { plateSplit } from './plateSplit'

// CPP-ST-034: our nest result next to the Plate uploads Smart Production made for the same parts (CPP-D-60 a: the ticked
// uploads are added together into one set). Pure functions, no I/O. Areas in m².
//   Plate area = sum of width x length x count (whole sheets)
//   Parts      = nest area x nesting % (the Plate tab's "plate weight x nesting %")
//   Remnants   = recorded remnants with short side >= Min short side and long side >= Min long side (CPP-D-42 b); the rest are Scrap
//   Loss       = cut length x kerf, only when every plate of the group has a cut length; else not reported (Scrap too)
//   Scrap + Loss = plate area - Parts - counted Remnants (no cut length needed), the same formula on both sides (CPP-D-58 a)
// Verdict (CPP-D-40, CPP-D-41): Most parts is judged on plate area, Most parts + remnants on Scrap + Loss.

export interface CompareRule { minShortMm: number; minLongMm: number }
export interface OurRun { grade: string | null; thicknessMm: number; result: PlateNestResult; cutMm?: (mark: string) => number | undefined }
export interface Figures { plates: number; plateAreaM2: number; partsM2: number; remnantsM2: number; scrapM2: number | null; lossM2: number | null; scrapLossM2: number }
export type Verdict = 'win' | 'tie' | 'lose'

/** Thickness match, as the stock sizes of step 2 (CPP-ST-043). */
export const SAME_THICKNESS_MM = 0.01
/** Verdict band: within +-0.5% of Smart Production is a tie. */
export const TIE_BAND = 0.005
/** Equal within this many m² when the Smart Production figure is 0. */
export const ZERO_EPS_M2 = 0.0001

export interface SpSize { widthMm: number; lengthMm: number; plates: number }
export interface GroupCompare {
  key: string // our group key: grade|thickness
  grade: string | null
  thicknessMm: number
  ours: Figures & { remnantPieces: number }
  sp: Figures & { movedPieces: number; remnantPieces: number }
  oursDeciding: number
  spDeciding: number
  /** null when the group is not like-for-like (no verdict, left out of the total) */
  verdict: Verdict | null
  /** the differing marks, one line each; empty = like-for-like */
  differing: string[]
  spSizes: SpSize[]
}
export interface Comparison {
  mode: PlateNestMode
  groups: GroupCompare[]
  onlyOurs: string[] // group labels
  onlySp: string[]
  total: { ours: number; sp: number; verdict: Verdict; groups: number } | null
  counts: { win: number; tie: number; lose: number; notLike: number }
  movedPieces: number
}

const fmt = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })
const label = (grade: string | null, t: number) => `${grade ?? 'No grade'} · ${fmt(t)} mm`
const sameGroup = (a: { grade: string | null; thicknessMm: number }, b: { grade: string | null; thicknessMm: number }) =>
  gradeKey(a.grade) !== '' && gradeKey(a.grade) === gradeKey(b.grade) && Math.abs(a.thicknessMm - b.thicknessMm) <= SAME_THICKNESS_MM

/** The figure that decides: plate area (Most parts) or Scrap + Loss (Most parts + remnants). */
export const decidingOf = (mode: PlateNestMode, f: Figures) => (mode === 'parts-offcut' ? f.scrapLossM2 : f.plateAreaM2)

/**
 * CPP-D-41: d = (ours - SP) / SP; below -0.5% win, above +0.5% lose, else tie (exactly 0.5% is a tie).
 * SP figure 0: the band is not used; equal (within 0.0001 m²) = tie, otherwise the lower figure wins.
 */
export function verdictOf(ours: number, sp: number): Verdict {
  if (Math.abs(sp) < ZERO_EPS_M2) return Math.abs(ours - sp) <= ZERO_EPS_M2 ? 'tie' : ours < sp ? 'win' : 'lose'
  const d = (ours - sp) / sp
  const eps = 1e-9 // float noise: 0.5% worked out in binary must still be a tie
  return d < -TIE_BAND - eps ? 'win' : d > TIE_BAND + eps ? 'lose' : 'tie'
}

/** Put the ticked uploads together: per group (grade upper case without spaces, thickness within 0.01 mm) every plate, mark and remnant. */
export function combineUploads(uploads: PlateSpUploadData[]): PlateSpGroup[] {
  const out: PlateSpGroup[] = []
  for (const u of uploads) {
    for (const g of u.groups) {
      const had = out.find(x => sameGroup(x, g))
      if (had) { had.plates.push(...g.plates); had.marks.push(...g.marks); had.remnants.push(...g.remnants) }
      else out.push({ grade: g.grade, thicknessMm: g.thicknessMm, plates: [...g.plates], marks: [...g.marks], remnants: [...g.remnants] })
    }
  }
  return out
}

export interface DuplicateMark { mark: string; grade: string | null; thicknessMm: number; uploadIds: number[] }

/** CPP-D-73 b: marks (same grade, thickness, mark) that sit in more than one ticked upload. Only a warning; the sums are not changed. */
export function duplicateMarks(uploads: PlateSpUploadData[]): DuplicateMark[] {
  const seen = new Map<string, DuplicateMark>()
  for (const u of uploads) {
    for (const g of u.groups) {
      for (const m of g.marks) {
        if (!(m.nested > 0)) continue
        const k = `${gradeKey(g.grade)}|${Math.round(g.thicknessMm / SAME_THICKNESS_MM)}|${markKey(m.mark)}`
        const had = seen.get(k)
        if (!had) seen.set(k, { mark: m.mark, grade: g.grade, thicknessMm: g.thicknessMm, uploadIds: [u.id] })
        else if (!had.uploadIds.includes(u.id)) had.uploadIds.push(u.id)
      }
    }
  }
  return [...seen.values()].filter(d => d.uploadIds.length > 1)
}

function oursFigures(run: OurRun): GroupCompare['ours'] {
  const r = run.result
  const plateAreaM2 = r.totals.plateAreaM2
  const partsM2 = r.totals.netAreaM2
  let remnantsM2 = 0
  let remnantPieces = 0
  let scrap: number | null = 0
  let loss: number | null = 0
  for (const p of r.plates) {
    remnantsM2 += (p.leftover?.remnantAreaM2 ?? 0) * p.repeat
    remnantPieces += (p.leftover?.remnants.length ?? 0) * p.repeat
    const s = plateSplit(p, r.kerfMm, p.leftover ?? null, run.cutMm).rest
    if (s && scrap != null && loss != null) { scrap += s.scrapM2 * p.repeat; loss += s.lossM2 * p.repeat } else { scrap = null; loss = null }
  }
  return { plates: r.totals.plates, plateAreaM2, partsM2, remnantsM2, scrapM2: scrap, lossM2: loss, scrapLossM2: Math.max(0, plateAreaM2 - partsM2 - remnantsM2), remnantPieces }
}

/** Smart Production's figures of a combined group. Loss needs a cut length on every plate and our kerf; else Loss and Scrap stay null. */
function spFigures(g: PlateSpGroup, rule: CompareRule, kerfMm: number): GroupCompare['sp'] {
  let plates = 0
  let plateAreaM2 = 0
  let partsM2 = 0
  let cutKnown = g.plates.length > 0
  let cutMm = 0
  for (const p of g.plates) {
    plates += p.count
    plateAreaM2 += (p.widthMm * p.lengthMm * p.count) / 1e6
    partsM2 += p.nestAreaM2 * (p.nestingPct / 100) * p.count
    if (p.cutLengthMm == null) cutKnown = false
    else cutMm += p.cutLengthMm * p.count
  }
  let remnantsM2 = 0
  let remnantPieces = 0
  let movedPieces = 0
  for (const r of g.remnants) {
    if (Math.min(r.widthMm, r.lengthMm) >= rule.minShortMm && Math.max(r.widthMm, r.lengthMm) >= rule.minLongMm) { remnantsM2 += r.areaM2 * r.count; remnantPieces += r.count }
    else movedPieces += r.count
  }
  const scrapLossM2 = Math.max(0, plateAreaM2 - partsM2 - remnantsM2)
  const lossM2 = cutKnown ? (cutMm * kerfMm) / 1e6 : null
  const scrapM2 = lossM2 == null ? null : Math.max(0, scrapLossM2 - lossM2)
  return { plates, plateAreaM2, partsM2, remnantsM2, scrapM2, lossM2, scrapLossM2, remnantPieces, movedPieces }
}

/** Marks that differ: missing on a side, different quantity, too big or not placed on our side. */
function differingMarks(run: OurRun, g: PlateSpGroup): string[] {
  const r = run.result
  const lines: string[] = []
  const bad = new Set<string>()
  for (const t of r.tooBig) { bad.add(markKey(t.mark)); lines.push(`${t.mark}: too big on our side`) }
  for (const u of r.unplaced) if (!bad.has(markKey(u.mark))) { bad.add(markKey(u.mark)); lines.push(`${u.mark}: not placed on our side`) }
  const ours = new Map<string, { mark: string; qty: number }>()
  for (const p of r.parts) if (p.qty > 0) ours.set(markKey(p.mark), { mark: p.mark, qty: (ours.get(markKey(p.mark))?.qty ?? 0) + p.qty })
  const sp = new Map<string, { mark: string; qty: number }>()
  for (const m of g.marks) if (m.nested > 0) sp.set(markKey(m.mark), { mark: m.mark, qty: (sp.get(markKey(m.mark))?.qty ?? 0) + m.nested })
  for (const [k, o] of ours) {
    if (bad.has(k)) continue
    const s = sp.get(k)
    if (!s) lines.push(`${o.mark}: not in the picked uploads`)
    else if (s.qty !== o.qty) lines.push(`${o.mark}: ours ${o.qty.toLocaleString('en-US')} pcs, Smart Production ${s.qty.toLocaleString('en-US')} pcs`)
  }
  for (const [k, s] of sp) if (!ours.has(k) && !bad.has(k)) lines.push(`${s.mark}: not in our parts`)
  return lines
}

/** Distinct Smart Production plate sizes of a group, width <= length, most plates first (then width, then length). */
export function spSizesOf(g: PlateSpGroup): SpSize[] {
  const m = new Map<string, SpSize>()
  for (const p of g.plates) {
    const widthMm = Math.min(p.widthMm, p.lengthMm)
    const lengthMm = Math.max(p.widthMm, p.lengthMm)
    const k = `${widthMm}x${lengthMm}`
    const s = m.get(k) ?? { widthMm, lengthMm, plates: 0 }
    s.plates += p.count
    m.set(k, s)
  }
  return [...m.values()].sort((a, b) => b.plates - a.plates || a.widthMm - b.widthMm || a.lengthMm - b.lengthMm)
}

/**
 * CPP-D-61 b: up to 6 sizes all go in. More: the 5 used on the most plates plus the largest by area; when the largest is
 * already among the 5, the 6 used on the most plates. `leftOut` names the sizes not filled, each with its plate count.
 */
export function pickStockSizes(sizes: SpSize[]): { picked: SpSize[]; leftOut: SpSize[] } {
  if (sizes.length <= MAX_STOCK_SIZES) return { picked: sizes, leftOut: [] }
  const area = (s: SpSize) => s.widthMm * s.lengthMm
  const largest = sizes.reduce((best, s) => (area(s) > area(best) ? s : best), sizes[0]) // sizes are most plates first: a tie keeps the one with more plates
  const top = sizes.slice(0, MAX_STOCK_SIZES - 1)
  const picked = top.includes(largest) ? sizes.slice(0, MAX_STOCK_SIZES) : [...top, largest]
  return { picked, leftOut: sizes.filter(s => !picked.includes(s)) }
}

export function compareRuns(mode: PlateNestMode, runs: OurRun[], uploads: PlateSpUploadData[], rule: CompareRule): Comparison {
  const spGroups = combineUploads(uploads)
  const used = new Set<PlateSpGroup>()
  const groups: GroupCompare[] = []
  const onlyOurs: string[] = []
  for (const run of runs) {
    const g = spGroups.find(x => sameGroup(x, run))
    if (!g) { onlyOurs.push(label(run.grade, run.thicknessMm)); continue }
    used.add(g)
    const ours = oursFigures(run)
    const sp = spFigures(g, rule, run.result.kerfMm)
    const differing = differingMarks(run, g)
    const oursDeciding = decidingOf(mode, ours)
    const spDeciding = decidingOf(mode, sp)
    groups.push({
      key: `${run.grade ?? ''}|${run.thicknessMm}`, grade: run.grade, thicknessMm: run.thicknessMm, ours, sp, oursDeciding, spDeciding,
      verdict: differing.length ? null : verdictOf(oursDeciding, spDeciding), differing, spSizes: spSizesOf(g),
    })
  }
  const onlySp = spGroups.filter(g => !used.has(g)).map(g => label(g.grade, g.thicknessMm))
  const like = groups.filter(g => g.verdict != null)
  const counts = {
    win: like.filter(g => g.verdict === 'win').length, tie: like.filter(g => g.verdict === 'tie').length, lose: like.filter(g => g.verdict === 'lose').length,
    notLike: groups.length - like.length,
  }
  const sum = (f: (g: GroupCompare) => number) => like.reduce((s, g) => s + f(g), 0)
  const total = like.length ? { ours: sum(g => g.oursDeciding), sp: sum(g => g.spDeciding), groups: like.length, verdict: 'tie' as Verdict } : null
  if (total) total.verdict = verdictOf(total.ours, total.sp)
  return { mode, groups, onlyOurs, onlySp, total, counts, movedPieces: groups.reduce((s, g) => s + g.sp.movedPieces, 0) }
}
