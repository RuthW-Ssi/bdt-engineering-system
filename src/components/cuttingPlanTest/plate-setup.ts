import type { PlateNestMode, PlateNestRequest, PlateUsedSize } from '../../api/cutting-plan-plate-test'
import type { CuttingPlanKerf } from '../../api/cutting-plan'
import type { RemnantRule } from '../../lib/cuttingPlanTest/plateRemnant'
import { LEGACY_REMNANT } from '../../lib/cuttingPlanTest/plateRemnant'
import { SQUARE_SUGGESTED_MM } from '../../lib/cuttingPlanTest/plateTurn'

// CP-Plate-Test step 2 (CPP-ST-003, 2026-12-01): stock plate sizes per grade + thickness, edge margin, part
// spacing and kerf per thickness, machine values. Pure: page state only, nothing is saved, nothing is written back.

export const groupKey = (g: { grade: string | null; thicknessMm: number }) => `${g.grade ?? ''}|${g.thicknessMm}`
export const groupLabel = (g: { grade: string | null; thicknessMm: number }) => `${g.grade ?? 'No grade'} · ${fmt(g.thicknessMm)} mm`
const fmt = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })

// marginMm: this size's own edge margin (CPP-ST-039, CPP-D-48 a); absent = the page edge margin
export interface StockSize { widthMm: number; lengthMm: number; use: boolean; marginMm?: number }
export interface Suggestion { value: number; text: string } // text: where the value came from (the ⓘ)
export interface PlateConfig {
  stock: Record<string, StockSize[]> // by group key
  byThickness: Record<number, { marginMm: number | null; spacingMm: number | null; kerfMm: number | null }> // edge margin, part spacing and kerf, shared by every grade of that thickness (CPP-ST-054)
  edited: Record<string, true> // fields the user changed: 'margin-12', 'spacing-12', 'kerf-12', 'remnant-gapMm', 'square'; a suggestion never overwrites them (ST-060: nor does the auto fill refill an emptied one)
  sugg: Record<string, Suggestion> // same keys
  // CPP-ST-012 (CPP-D-10 b): one set for every group, starts at the legacy values, editable, never saved
  remnant: { gapMm: number | null; minShortMm: number | null; minLongMm: number | null; slantMm: number | null; minAreaM2: number | null }
  // CPP-ST-035 (CPP-D-62 a): a slanted part is squared up only when that makes it at least this much narrower; one value
  // for every group, suggested 20 mm, editable, never saved. 0 = turn whenever it gets narrower.
  squareMm: number | null
  // CPP-ST-057 (CPP-D-112 a): register remnants picked per group, with the count to use; page state, never saved
  remnantPicks: Record<string, RemnantPick[]>
}
export interface RemnantPick { id: number; offcutNo: string; widthMm: number; lengthMm: number; count: number }
export const emptyConfig = (): PlateConfig => ({ stock: {}, byThickness: {}, edited: {}, sugg: {}, remnant: { ...LEGACY_REMNANT }, squareMm: SQUARE_SUGGESTED_MM, remnantPicks: {} })

/** CPP-ST-057: the count typed for a remnant. '' = 0; whole numbers 0..available; anything else is refused. */
export function checkPickCount(raw: string, available: number): { ok: true; value: number } | { ok: false; message: string } {
  const t = raw.trim()
  if (t === '') return { ok: true, value: 0 }
  if (!/^\d+$/.test(t)) return { ok: false, message: `Only ${available} available` }
  const n = Number(t)
  return n <= available ? { ok: true, value: n } : { ok: false, message: `Only ${available} available` }
}
export interface Machine { cutFeedMmMin: number | null; rapidFeedMmMin: number | null; pierceMin: number | null }
export const EMPTY_MACHINE: Machine = { cutFeedMmMin: null, rapidFeedMmMin: null, pierceMin: null }
const mc = (cutFeedMmMin: number, pierceMin: number, rapidFeedMmMin: number): Machine => ({ cutFeedMmMin, rapidFeedMmMin, pierceMin })
// Machine values per thickness (CPP-D-34 a, Tao 2026-12-02): the "Basic Cutting" feed and start time and the "Rapid" feed as
// printed in the legacy plate PDFs' Machine times (devsecops read all 3,179 PDFs, 2026-12-02, /tmp/cpp-feed/per_thickness.txt).
// Exact thickness only, never interpolated: feed is not monotonic (8 mm cuts faster than 6 mm in the real data).
// CPP-D-35 a: normal speed for every line; "Very Good" lines (60 % speed) on 20-40 mm plates are not counted.
export const PLASMA_MACHINE: Record<number, Machine> = {
  3: mc(6145, 0.1, 10000), 3.2: mc(5776, 0.1, 10000), 5: mc(3670, 0.1, 10000), 6: mc(3045, 0.1, 10000), 8: mc(3360, 0.1, 10000),
  9: mc(3020, 0.1, 10000), 10: mc(2680, 0.1, 10000), 12: mc(2200, 0.1, 10000), 14: mc(1843, 0.1, 10000), 16: mc(1665, 0.1, 10000),
  20: mc(2170, 0.1, 10000), 25: mc(1685, 0.1, 10000), 28: mc(1445, 0.1, 10000), 30: mc(1290, 0.11, 10000), 32: mc(1135, 0.12, 10000),
  35: mc(1135, 0.12, 10000), 40: mc(1160, 0.13, 10000),
}
// ponytail: Gas values kept but not used: the setup has no Plasma / Gas choice (the kerf is Plasma only, KERF_TECHNOLOGY);
// upgrade = a technology picker that switches between PLASMA_MACHINE and GAS_MACHINE (and the kerf row)
export const GAS_MACHINE: Record<number, Machine> = { 20: mc(400, 0.5, 6000), 25: mc(360, 0.7, 6000) }
export const MACHINE_SOURCE = 'Legacy plate reports, Machine times, Basic Cutting (Plasma)'
/** The suggested machine values of this exact thickness, or null (no guess from the nearest thickness). */
export const suggestedMachine = (t: number): Machine | null => PLASMA_MACHINE[t] ?? null
/** Machine values per thickness + the marking switch (CPP-D-36 b). Page state only, never saved. */
export interface MachineConfig { byThickness: Record<number, Machine>; marking: boolean }
export const emptyMachineConfig = (): MachineConfig => ({ byThickness: {}, marking: false })

// Pilot stock sizes, width x length mm: REQ-001 Q1, Tao 2026-11-30 ("นำร่องไปก่อน"), the most-used sizes in the existing
// plate uploads. Pilot values, to be replaced by real sizes from users. '*|16' = 16 mm of any grade. No other defaults.
export const PILOT_STOCK: Record<string, [number, number][]> = {
  'HY370|5': [[1524, 6000], [1480, 6000], [1480, 5900]],
  'HY370|8': [[1480, 9000], [1524, 9000], [1524, 6000]],
  'HY370|12': [[1524, 6000], [1219, 13500], [1219, 6000]],
  '*|16': [[1480, 6000], [1480, 9530], [1460, 9530]],
}
export function pilotStock(grade: string | null, thicknessMm: number): StockSize[] {
  const g = (grade ?? '').trim().toUpperCase()
  const hit = PILOT_STOCK[`${g}|${thicknessMm}`] ?? PILOT_STOCK[`*|${thicknessMm}`] ?? []
  return hit.map(([widthMm, lengthMm]) => ({ widthMm, lengthMm, use: true }))
}

// "Fill suggested values" (REQ-010, Tao 2026-12-02): pilot sizes by thickness for a group that has none, any grade.
// 5/8/12/16 mm: Tao's pilot sizes above (REQ-001 Q1). 6/9/10/20 mm: sizes from the legacy Plate uploads, given to Tao
// 2026-12-02. Any other thickness: FILL_STOCK_OTHER. Pilot values, not the factory's real stock.
export const FILL_STOCK_BY_THICKNESS: Record<number, [number, number][]> = {
  5: PILOT_STOCK['HY370|5'], 8: PILOT_STOCK['HY370|8'], 12: PILOT_STOCK['HY370|12'], 16: PILOT_STOCK['*|16'],
  6: [[1524, 6400], [1524, 6000]],
  9: [[1524, 6000], [1480, 6000]],
  10: [[1480, 6000], [1524, 6000]],
  20: [[1524, 8000], [1524, 12100]],
}
export const FILL_STOCK_OTHER: [number, number][] = [[1524, 6000]]

// Legacy TOTAL gaps (kerf included as drawn): measured on the legacy plate nesting DXFs, median per thickness, 2026-12-01
// (devsecops, 2,900 files; Tao "ตามนั้นเลย"). First match wins, so 20 mm hits its own row before 16+.
export const SUGGESTED_GAPS = {
  partGap: [
    { minT: 5, maxT: 10, gapMm: 10 },
    { minT: 12, maxT: 14, gapMm: 12 },
    { minT: 20, maxT: 20, gapMm: 10 },
    { minT: 16, maxT: Infinity, gapMm: 15 },
  ],
  edgeGapMm: 15,
  source: 'Legacy nesting files, median per thickness',
}
export const partGapOf = (t: number) => SUGGESTED_GAPS.partGap.find(r => t >= r.minT && t <= r.maxT)?.gapMm ?? null
// CPP-D-20 a: the kerf suggestion comes from this technology's row of the Plate tab kerf table (read only)
export const KERF_TECHNOLOGY = 'Plasma [PlainCuttingUnit]'

// Input caps: they guard the input, they are not factory values. The backend DTO (nest-plate.dto.ts) has the same numbers.
export const CAPS = { stockWidth: 5000, stockLength: 20000, spacing: 200, margin: 500, kerf: 20, cutFeed: 100000, rapidFeed: 100000, pierce: 10, remnantGap: 500, remnantSide: 20000, remnantSlant: 1000, remnantArea: 100, square: 5000 } as const
export const MAX_STOCK_SIZES = 6
// Nest limits (CPP-D-49 a, Tao 2026-12-02): pieces per mark and per group. The backend DTO (PLATE_NEST_MAX.qty / .pieces)
// holds the same numbers. CPP-ST-040 uses this constant for its step 1 lines.
export const NEST_MAX = { qty: 10_000, pieces: 10_000, suggestedSizes: 12 } as const // suggestedSizes: backend PLATE_NEST_MAX.suggestedSizes (CPP-ST-059)
export type Field = keyof typeof CAPS
const ZERO_OK: Field[] = ['spacing', 'margin', 'kerf', 'remnantGap', 'remnantSlant', 'remnantArea', 'square']

export type Check = { ok: true; value: number | null } | { ok: false; message: string }
/** One typed value, on blur. Empty is allowed (null) and blocks Run. */
export function checkValue(field: Field, raw: string): Check {
  const t = raw.trim()
  if (!t) return { ok: true, value: null }
  const zeroOk = ZERO_OK.includes(field)
  const bad = zeroOk ? 'Enter a number, 0 or more' : 'Must be more than 0'
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return { ok: false, message: bad } // '-1', 'abc', '1..2', '1e3'
  const v = Number(t)
  if (!Number.isFinite(v) || (!zeroOk && v === 0)) return { ok: false, message: bad }
  if (v > CAPS[field]) return { ok: false, message: `Must be ${CAPS[field].toLocaleString('en-US')} or less` }
  return { ok: true, value: v }
}

/** A size typed longer side first is kept as width <= length. */
export const normalise = (a: number, b: number) => ({ widthMm: Math.min(a, b), lengthMm: Math.max(a, b) })
/**
 * Add a size (i = -1) or change size i. Returns the new list, or the message that refuses it. Duplicates are checked after
 * normalising; the cap of 6 counts every size, checked or not.
 */
export function putSize(list: StockSize[], i: number, a: number, b: number): StockSize[] | string {
  const s = normalise(a, b)
  if (s.widthMm > CAPS.stockWidth) return `Must be ${CAPS.stockWidth.toLocaleString('en-US')} or less`
  if (s.lengthMm > CAPS.stockLength) return `Must be ${CAPS.stockLength.toLocaleString('en-US')} or less`
  if (list.some((x, k) => k !== i && x.widthMm === s.widthMm && x.lengthMm === s.lengthMm)) return 'Already in the list'
  if (i < 0) return list.length >= MAX_STOCK_SIZES ? `Up to ${MAX_STOCK_SIZES} sizes` : [...list, { ...s, use: true }]
  return list.map((x, k) => (k === i ? { ...s, use: x.use } : x))
}

type G = { grade: string | null; thicknessMm: number }

// CPP-ST-043 (CPP-D-47 b): the sizes used in past Plate uploads that belong to one group. Grades join upper-case with spaces
// removed ("hy 370" = "HY370"); thickness equal within 0.01 mm. The same size under two spellings is one line, plates
// added up. Most plates first, then width, then length. A group with no grade gets none. Only sizes from the data.
export interface UsedSize { widthMm: number; lengthMm: number; plates: number }
export const gradeKey = (g: string | null) => (g ?? '').toUpperCase().replace(/\s+/g, '')
export function usedSizesFor(g: G, list: PlateUsedSize[]): UsedSize[] {
  const k = gradeKey(g.grade)
  if (!k) return []
  const out = new Map<string, UsedSize>()
  for (const s of list) {
    if (gradeKey(s.grade) !== k || Math.abs(s.thicknessMm - g.thicknessMm) > 0.01) continue
    const key = `${s.widthMm}x${s.lengthMm}`
    const had = out.get(key)
    if (had) had.plates += s.plates
    else out.set(key, { widthMm: s.widthMm, lengthMm: s.lengthMm, plates: s.plates })
  }
  return [...out.values()].sort((a, b) => b.plates - a.plates || a.widthMm - b.widthMm || a.lengthMm - b.lengthMm)
}
/**
 * CPP-ST-059 (CPP-D-110, D-117 a): the sizes the nester may add for a mark that fits no checked size, in this order: the pilot sizes
 * of the group, the fill sizes of its thickness, then the sizes used before for the same grade and thickness (`used`, Setup's
 * "Sizes used before"). Width <= length, each size once, sizes over the page caps left out, at most NEST_MAX.suggestedSizes.
 */
export function suggestedSizes(grade: string | null, thicknessMm: number, used: PlateUsedSize[] = []): { widthMm: number; lengthMm: number }[] {
  const out = new Map<string, { widthMm: number; lengthMm: number }>()
  const add = (a: number, b: number) => {
    const s = { widthMm: Math.min(a, b), lengthMm: Math.max(a, b) }
    if (overCaps(s)) return
    const k = `${s.widthMm}x${s.lengthMm}`
    if (!out.has(k)) out.set(k, s)
  }
  for (const s of pilotStock(grade, thicknessMm)) add(s.widthMm, s.lengthMm)
  for (const [w, l] of FILL_STOCK_BY_THICKNESS[thicknessMm] ?? FILL_STOCK_OTHER) add(w, l)
  for (const s of usedSizesFor({ grade, thicknessMm }, used)) add(s.widthMm, s.lengthMm)
  return [...out.values()].slice(0, NEST_MAX.suggestedSizes)
}
/** A size this page cannot take (over the stock caps): listed, but it cannot be ticked. */
export const overCaps = (s: { widthMm: number; lengthMm: number }) => s.widthMm > CAPS.stockWidth || s.lengthMm > CAPS.stockLength
const thicknesses = (groups: G[]) => [...new Set(groups.map(g => g.thicknessMm))].sort((a, b) => a - b)

/** A new NC1 drop: new groups get their pilot sizes, groups that stay keep the user's edits, gone ones are removed. */
export function syncGroups(cfg: PlateConfig, groups: G[]): PlateConfig {
  const stock: PlateConfig['stock'] = {}
  for (const g of groups) stock[groupKey(g)] = cfg.stock[groupKey(g)] ?? pilotStock(g.grade, g.thicknessMm)
  const byThickness: PlateConfig['byThickness'] = {}
  const ts = thicknesses(groups)
  for (const t of ts) byThickness[t] = cfg.byThickness[t] ?? { marginMm: null, spacingMm: null, kerfMm: null }
  // a thickness that is gone forgets its edits, so it gets its suggestions again if it comes back
  // ST-060: 'remnant-*' and 'square' are page-wide edits, they stay while any group is there
  const keep = (k: string) => k.startsWith('remnant-') || k === 'square' || ts.includes(Number(k.split('-')[1]))
  const pick = <T,>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).filter(([k]) => keep(k)))
  const remnantPicks = Object.fromEntries(Object.entries(cfg.remnantPicks ?? {}).filter(([k]) => k in stock)) // a gone group forgets its picks
  return { ...cfg, stock, byThickness, edited: pick(cfg.edited), sugg: pick(cfg.sugg), remnantPicks }
}

/** A new NC1 drop: a new thickness gets its suggested values (empty when there is none), a kept one keeps the user's values. */
export function syncMachine(m: MachineConfig, groups: G[]): MachineConfig {
  const byThickness: MachineConfig['byThickness'] = {}
  for (const t of thicknesses(groups)) byThickness[t] = m.byThickness[t] ?? { ...(suggestedMachine(t) ?? EMPTY_MACHINE) }
  return { ...m, byThickness }
}

/** "Fill suggested values" for the machine: only empty fields of a thickness that has a suggestion. */
export function fillMachine(m: MachineConfig): { machine: MachineConfig; fields: number } {
  let fields = 0
  const byThickness: MachineConfig['byThickness'] = {}
  for (const [k, v] of Object.entries(m.byThickness)) {
    const s = suggestedMachine(Number(k))
    const n = { ...v }
    if (s) for (const f of Object.keys(n) as (keyof Machine)[]) if (n[f] == null && s[f] != null) { n[f] = s[f]; fields++ }
    byThickness[Number(k)] = n
  }
  return fields ? { machine: { ...m, byThickness }, fields } : { machine: m, fields: 0 }
}

// Marking (CPP-D-36 b): one start per piece, 7 s each, then the mark text at the marking feed. Start time and feed as printed
// in the legacy PDFs ("Marking text": 0.12 min per start = 7 s, ~6,350 mm/min).
// ponytail: the stroke length is a guess: 5 mm tall characters x 2 character heights of stroke each = 10 mm per character
// (spaces not counted). Legacy PDFs show a median of only ~8.8 mm marked per start, so they likely mark a shorter text than
// the full mark; upgrade = tune MARK_STROKE_MM_PER_CHAR (or the text) once the factory says what is marked
export const MARK_START_MIN = 7 / 60
export const MARK_FEED_MM_MIN = 6350
export const MARK_STROKE_MM_PER_CHAR = 5 * 2
export const markingMm = (mark: string) => mark.replace(/\s/g, '').length * MARK_STROKE_MM_PER_CHAR

export interface MachineTime { cutMin: number; rapidMin: number; pierceMin: number; markMin: number | null; totalMin: number }
/**
 * Legacy formula: cut length / cut feed + rapid length / rapid feed + starts x pierce time (checked on plates 222-B5-12-3 and
 * 205-Z0-10-1), plus marking when `marks` is given (one mark per piece; null = marking off). Null when a value is empty.
 */
export function machineTime(path: { cutMm: number; rapidMm: number; pierces: number }, m: Machine | undefined, marks: string[] | null): MachineTime | null {
  if (m?.cutFeedMmMin == null || m.rapidFeedMmMin == null || m.pierceMin == null) return null
  const cutMin = path.cutMm / m.cutFeedMmMin
  const rapidMin = path.rapidMm / m.rapidFeedMmMin
  const pierceMin = path.pierces * m.pierceMin
  const markMin = marks ? marks.length * MARK_START_MIN + marks.reduce((a, x) => a + markingMm(x), 0) / MARK_FEED_MM_MIN : null
  return { cutMin, rapidMin, pierceMin, markMin, totalMin: cutMin + rapidMin + pierceMin + (markMin ?? 0) }
}

export type KerfSource = CuttingPlanKerf[] | 'error' | undefined // undefined: not loaded yet
const day = (iso: string) => (iso ?? '').slice(0, 10)
/** CPP-D-122 (Tao 2026-12-09): 16 mm has no kerf table row, so it is suggested 15 mm (same as 20 mm). Other thicknesses with no row keep the warning. */
export const NO_ROW_KERF = { thicknessMm: 16, kerfMm: 15 } as const

/** The kerf table row of the chosen technology and the exact thickness (no nearest-thickness guess). */
export function kerfRow(rows: CuttingPlanKerf[], t: number) {
  return rows.find(r => r.technology === KERF_TECHNOLOGY && Number(r.thick_mm) === t && Number.isFinite(Number(r.kerf_mm)))
}
const r2 = (v: number) => Math.round(v * 100) / 100

/**
 * Fill the suggestions: only fields that are empty and that the user has not edited. A suggestion that is already known
 * is never moved (a kerf change does not move the spacing or margin). Filling a suggestion is not a change for clearing.
 */
export function applySuggestions(cfg: PlateConfig, kerfs: KerfSource): PlateConfig {
  if (!Array.isArray(kerfs)) return cfg
  const next: PlateConfig = { ...cfg, byThickness: { ...cfg.byThickness }, sugg: { ...cfg.sugg } }
  const fill = (key: string, s: Suggestion, empty: boolean, set: () => void) => {
    if (!next.sugg[key]) next.sugg[key] = s
    if (empty && !cfg.edited[key] && next.sugg[key] === s) set()
  }
  for (const t of Object.keys(next.byThickness).map(Number)) {
    const row = kerfRow(kerfs, t)
    if (!row && t !== NO_ROW_KERF.thicknessMm) continue
    const k = row ? Number(row.kerf_mm) : NO_ROW_KERF.kerfMm
    const v = next.byThickness[t]
    fill(`kerf-${t}`, { value: k, text: row ? `Kerf table, ${KERF_TECHNOLOGY}, ${fmt(t)} mm, set by ${row.write_user?.name ?? 'unknown'} on ${day(row.write_date)}. You can change it.` : `No ${fmt(t)} mm row in the kerf table: ${fmt(k)} mm used (CPP-D-122). Change it if the factory says otherwise.` },
      v.kerfMm == null, () => { next.byThickness[t] = { ...next.byThickness[t], kerfMm: k } })
    const ke = v.kerfMm ?? k // the kerf in use: a typed one beats the table (ST-054)
    const rawMargin = r2(SUGGESTED_GAPS.edgeGapMm - ke)
    const margin = Math.max(0, rawMargin)
    fill(`margin-${t}`, { value: margin, text: `Legacy nesting files: ${fmt(SUGGESTED_GAPS.edgeGapMm)} mm total edge gap - ${fmt(ke)} mm kerf of ${fmt(t)} mm${rawMargin >= 0 ? '' : ' is below 0, so 0 mm'}. You can change it.` },
      v.marginMm == null, () => { next.byThickness[t] = { ...next.byThickness[t], marginMm: margin } })
    const gap = partGapOf(t)
    if (gap != null) {
      const sp = Math.max(0, r2(gap - ke)) // kerf at or above the total gap: spacing 0, the gap is the kerf itself (CPP-ST-060)
      fill(`spacing-${t}`, { value: sp, text: `${SUGGESTED_GAPS.source}: ${fmt(gap)} mm total gap - ${fmt(ke)} mm kerf${gap - ke >= 0 ? '' : ' is below 0, so 0 mm: the kerf already covers the gap'}. You can change it.` },
        v.spacingMm == null, () => { next.byThickness[t] = { ...next.byThickness[t], spacingMm: sp } })
    }
  }
  return next
}

/**
 * L3 call 2026-12-11 (CPP-D-122 follow-up): at 16 mm (no kerf table row) the auto-filled kerf 15 gives margin 0 and spacing 0. When
 * the user then types a kerf, a margin or spacing that was auto-filled (not typed: not in `edited`) is worked out again from the
 * typed kerf: margin = max(0, 15 - kerf), spacing = total part gap - kerf (0 when below). Typed values never change.
 * Other thicknesses keep the ST-054 rule: a known suggestion is not moved by a kerf change.
 */
export function rederiveFromTypedKerf(cfg: PlateConfig, t: number): PlateConfig {
  const v = cfg.byThickness[t]
  if (t !== NO_ROW_KERF.thicknessMm || !v || v.kerfMm == null || !cfg.edited[`kerf-${t}`]) return cfg
  const ke = v.kerfMm
  const n = { ...v }
  const sugg = { ...cfg.sugg }
  if (!cfg.edited[`margin-${t}`]) {
    const raw = r2(SUGGESTED_GAPS.edgeGapMm - ke)
    n.marginMm = Math.max(0, raw)
    sugg[`margin-${t}`] = { value: n.marginMm, text: `Legacy nesting files: ${fmt(SUGGESTED_GAPS.edgeGapMm)} mm total edge gap - ${fmt(ke)} mm kerf of ${fmt(t)} mm${raw >= 0 ? '' : ' is below 0, so 0 mm'}. You can change it.` }
  }
  const gap = partGapOf(t)
  if (!cfg.edited[`spacing-${t}`] && gap != null) {
    n.spacingMm = Math.max(0, r2(gap - ke))
    sugg[`spacing-${t}`] = { value: n.spacingMm, text: `${SUGGESTED_GAPS.source}: ${fmt(gap)} mm total gap - ${fmt(ke)} mm kerf${gap - ke >= 0 ? '' : ' is below 0, so 0 mm: the kerf already covers the gap'}. You can change it.` }
  }
  return { ...cfg, byThickness: { ...cfg.byThickness, [t]: n }, sugg }
}

/** The ⓘ text: what the value does, then where its suggestion came from, then the suggested value once it was changed. */
export function tipText(base: string, cfg: PlateConfig, key: string, value: number | null): string {
  const s = cfg.sugg[key]
  if (!s) return base
  return `${base} ${s.text}${cfg.edited[key] && value !== s.value ? ` Suggested value: ${fmt(s.value)} mm` : ''}`
}

/** One line per thing that keeps Run off; empty = ready. */
export function runBlockers(groups: G[], cfg: PlateConfig): string[] {
  const out: string[] = []
  const rem = cfg.remnant
  const missRem = [rem.gapMm == null && 'remnant gap', rem.minShortMm == null && 'min short side', rem.minLongMm == null && 'min long side', rem.slantMm == null && 'slant tolerance', rem.minAreaM2 == null && 'min remnant area'].filter(Boolean)
  if (missRem.length) out.push(`Enter ${missRem.join(' and ')}`)
  if (cfg.squareMm == null) out.push('Enter square up value')
  for (const t of thicknesses(groups)) {
    const v = cfg.byThickness[t] ?? { marginMm: null, spacingMm: null, kerfMm: null }
    const miss = [v.marginMm == null && 'edge margin', v.spacingMm == null && 'part spacing', v.kerfMm == null && 'kerf'].filter(Boolean)
    if (miss.length) out.push(`${fmt(t)} mm: enter ${miss.length > 1 ? `${miss.slice(0, -1).join(', ')} and ${miss[miss.length - 1]}` : miss[0]}`)
  }
  for (const g of groups) {
    const s = cfg.stock[groupKey(g)] ?? []
    if (!s.length) out.push(`${groupLabel(g)}: enter a stock size`)
    else if (!s.some(x => x.use)) out.push(`${groupLabel(g)}: check at least one stock size`)
  }
  return out
}

/** The group's status line in the stock table. */
export function groupStatus(g: G, cfg: PlateConfig): string {
  const s = cfg.stock[groupKey(g)] ?? []
  if (!s.length) return 'Needs a stock size'
  if (!s.some(x => x.use)) return 'Needs a checked size'
  const v = cfg.byThickness[g.thicknessMm]
  if (v?.kerfMm == null) return `Needs kerf for ${fmt(g.thicknessMm)} mm`
  if (v.spacingMm == null) return `Needs spacing for ${fmt(g.thicknessMm)} mm`
  if (v.marginMm == null) return `Needs edge margin for ${fmt(g.thicknessMm)} mm`
  return 'Ready'
}

/** ST-004 request of one group: checked sizes only; spacing and kerf of its thickness; its edge margin. */
type ReqPart = G & { mark: string; qty: number; netAreaM2: number; geometry: { outer: { x: number; y: number; r: number }[] } }
export function groupRequest(g: G, cfg: PlateConfig, parts: ReqPart[], mode?: PlateNestMode, used?: PlateUsedSize[]): PlateNestRequest {
  const v = cfg.byThickness[g.thicknessMm]
  const picks = (cfg.remnantPicks?.[groupKey(g)] ?? []).filter(p => p.count > 0).map(({ id, offcutNo, widthMm, lengthMm, count }) => ({ id, offcutNo, widthMm, lengthMm, count }))
  return {
    ...(mode ? { mode } : {}),
    remnant: cfg.remnant as RemnantRule, // Run is off while a value is empty, so all four are numbers here
    grade: g.grade,
    thicknessMm: g.thicknessMm,
    spacingMm: v?.spacingMm ?? 0,
    marginMm: v?.marginMm ?? 0,
    kerfMm: v?.kerfMm ?? 0,
    // a size's own margin is sent only when typed (CPP-ST-039)
    stock: (cfg.stock[groupKey(g)] ?? []).filter(s => s.use).map(({ widthMm, lengthMm, marginMm }) => (marginMm != null ? { widthMm, lengthMm, marginMm } : { widthMm, lengthMm })),
    suggestedStock: suggestedSizes(g.grade, g.thicknessMm, used),
    ...(picks.length ? { remnantStock: picks } : {}),
    parts: parts.filter(p => groupKey(p) === groupKey(g) && p.qty > 0).map(p => ({ mark: p.mark, qty: p.qty, netAreaM2: p.netAreaM2, outer: p.geometry.outer })),
  }
}

const int = (v: number) => v.toLocaleString('en-US')
/**
 * CPP-ST-036: what Run checks before a group is sent. notes = marks with no quantity (not sent, the rest runs); blocked =
 * the lines of a group that is not sent at all: every mark over NEST_MAX.qty, else the group over NEST_MAX.pieces, else
 * (every mark has qty 0) the qty 0 lines. null = the group is sent.
 */
export function precheckGroup(g: G, parts: (G & { mark: string; qty: number })[]): { blocked: string[] | null; notes: string[] } {
  const q = qtyLines(g, parts)
  if (q.overMark.length) return { blocked: q.overMark, notes: q.zero }
  if (q.overGroup) return { blocked: [q.overGroup], notes: q.zero }
  if (!q.pieces) return { blocked: q.zero, notes: [] }
  return { blocked: null, notes: q.zero }
}

/**
 * CPP-ST-040 / ST-036: the quantity lines of one group, from the used qty (BOM qty when applied). The step 1 warnings
 * and the Run pre-check both read this, so the two never disagree. zero = marks with no quantity; overMark = marks over
 * NEST_MAX.qty; overGroup = the group's pieces (marks with a quantity) over NEST_MAX.pieces, else null.
 */
export function qtyLines(g: G, parts: (G & { mark: string; qty: number })[]): { zero: string[]; overMark: string[]; overGroup: string | null; pieces: number } {
  const mine = parts.filter(p => groupKey(p) === groupKey(g))
  const send = mine.filter(p => p.qty > 0)
  const pieces = send.reduce((a, p) => a + p.qty, 0)
  return {
    zero: mine.filter(p => !(p.qty > 0)).map(p => `${p.mark}: qty ${int(p.qty)} - not nested`),
    overMark: send.filter(p => p.qty > NEST_MAX.qty).map(p => `${p.mark}: ${int(p.qty)} pcs is over the limit of ${int(NEST_MAX.qty)} pcs per mark`),
    overGroup: pieces > NEST_MAX.pieces ? `${groupLabel(g)}: ${int(pieces)} pcs is over the limit of ${int(NEST_MAX.pieces)} pcs per group` : null,
    pieces,
  }
}

/**
 * CPP-ST-036 AC8: a 400 on a group, in words, starting with the group name. A plain message (one string, written by the
 * service) is shown; a list of DTO messages is raw class-validator text with field paths ("parts.2.qty must not be ..."),
 * so it is never shown. The global ValidationPipe is unchanged.
 */
export function refusedText(g: G, message: unknown): string {
  const label = groupLabel(g)
  if (typeof message === 'string' && message.trim()) return `${label}: ${message}`
  // CPP-ST-032: the one DTO message that is shown, in plain words (the page only sends known modes)
  if (Array.isArray(message) && message.some(m => typeof m === 'string' && m.startsWith('mode '))) return `${label}: nesting mode not known. Reload the page.`
  return `${label}: could not nest this group. Check its values in step 2.`
}

/** CPP-ST-032 (CPP-D-38 a): the page opens on Most parts. Names are the designer's; `ready` false = shown disabled. */
export const DEFAULT_MODE: PlateNestMode = 'most-parts'
export const NEST_MODES: { id: PlateNestMode; name: string; sub: string; ready: boolean; tip?: string }[] = [
  { id: 'most-parts', name: 'Most parts', sub: 'least steel used', ready: true },
  { id: 'parts-offcut', name: 'Most parts + remnants', sub: 'least scrap', ready: true },
  // mode 3 (Tao 2026-12-11): a try-out; the result page shows it as Most parts (steel used, remnants by the 2 cuts)
  { id: 'experimental', name: 'Experimental', sub: 'try-out', ready: true, tip: 'Tries new layouts to beat Smart Production. Slower, and results may change between versions.' },
]
export const modeName = (m: PlateNestMode) => NEST_MODES.find(x => x.id === m)?.name ?? m

export type Change = { kind: 'mode' } | { kind: 'setup' } | { kind: 'remnant' } | { kind: 'square' } | { kind: 'thickness'; thicknessMm: number } | { kind: 'group'; key: string } | { kind: 'machine' } | { kind: 'parts' }
/** Which group results a change clears (ST-004 AC7). */
export function clearResults<T>(results: Record<string, T>, change: Change): Record<string, T> {
  if (change.kind === 'machine') return results
  if (change.kind === 'mode' || change.kind === 'setup' || change.kind === 'remnant' || change.kind === 'square' || change.kind === 'parts') return {}
  const keep = (k: string) => (change.kind === 'group' ? k !== change.key : Number(k.split('|').pop()) !== change.thicknessMm)
  return Object.fromEntries(Object.entries(results).filter(([k]) => keep(k)))
}

/**
 * CPP-ST-060: the fields that are empty, by their test id, in screen order (nesting values first, machine values last).
 * `nest` keeps Run off; `machine` only drives the machine time. While the kerf table loads, margin / spacing / kerf are not
 * reported (nothing is known yet).
 */
export function settingsGaps(cfg: PlateConfig, machine: MachineConfig, kerfLoading: boolean, withSquare = true): { nest: string[]; machine: string[] } {
  const nest: string[] = []
  const mach: string[] = []
  const ts = Object.keys(cfg.byThickness).map(Number).sort((a, b) => a - b)
  if (!kerfLoading) {
    for (const t of ts) {
      const v = cfg.byThickness[t]
      if (v.marginMm == null) nest.push(`margin-${t}`)
      if (v.spacingMm == null) nest.push(`spacing-${t}`)
      if (v.kerfMm == null) nest.push(`kerf-${t}`)
    }
  }
  const r = cfg.remnant
  if (r.gapMm == null) nest.push('remnant-gap')
  if (r.minShortMm == null) nest.push('remnant-min-short')
  if (r.minLongMm == null) nest.push('remnant-min-long')
  if (r.minAreaM2 == null) nest.push('remnant-min-area')
  if (r.slantMm == null) nest.push('remnant-slant')
  if (withSquare && cfg.squareMm == null) nest.push('square-mm')
  for (const t of ts) {
    const m = machine.byThickness[t] ?? EMPTY_MACHINE
    if (m.cutFeedMmMin == null) mach.push(`cut-feed-${t}`)
    if (m.rapidFeedMmMin == null) mach.push(`rapid-feed-${t}`)
    if (m.pierceMin == null) mach.push(`pierce-${t}`)
  }
  return { nest, machine: mach }
}

/**
 * REQ-010 / CPP-ST-060: the auto fill (it was the "Fill suggested values" click). Groups with no stock size get the pilot
 * sizes of their thickness (Use ticked); empty spacing, kerf, edge margin, remnant and square-up fields get their suggested
 * value, unless the user typed or emptied them (`edited`). A value or size list that is already there is never changed.
 * `groups` = groups that got sizes; `fields` = fields that got a value. Nothing changed: the same cfg comes back.
 */
export function fillSuggested(cfg: PlateConfig, groups: G[], kerfs: KerfSource): { cfg: PlateConfig; groups: number; fields: number } {
  const next = applySuggestions(cfg, kerfs)
  const out: PlateConfig = { ...next, stock: { ...next.stock }, byThickness: { ...next.byThickness }, remnant: { ...next.remnant } }
  let nGroups = 0
  let nFields = 0
  for (const g of groups) {
    const k = groupKey(g)
    if ((out.stock[k] ?? []).length) continue
    const list = FILL_STOCK_BY_THICKNESS[g.thicknessMm] ?? FILL_STOCK_OTHER
    out.stock[k] = list.map(([widthMm, lengthMm]) => ({ widthMm, lengthMm, use: true }))
    nGroups++
  }
  const sugg = (key: string) => out.sugg[key]?.value
  for (const t of Object.keys(out.byThickness).map(Number)) {
    const v = out.byThickness[t]
    const kf = sugg(`kerf-${t}`)
    let mg = sugg(`margin-${t}`)
    let sp = sugg(`spacing-${t}`)
    // audit 2026-12-09: a thickness with no kerf table row (16 mm) has no margin suggestion, but a kerf typed by hand gives the same rule: max(0, 15 - kerf)
    // CPP-ST-060 AC5: and the same for the spacing: total part gap - kerf
    const kerfNow = v.kerfMm ?? kf
    if (kerfNow != null) {
      if (mg == null && v.marginMm == null && !out.edited[`margin-${t}`]) {
        const raw = r2(SUGGESTED_GAPS.edgeGapMm - kerfNow)
        mg = Math.max(0, raw)
        out.sugg = { ...out.sugg, [`margin-${t}`]: { value: mg, text: `Legacy nesting files: ${fmt(SUGGESTED_GAPS.edgeGapMm)} mm total edge gap - ${fmt(kerfNow)} mm kerf of ${fmt(t)} mm${raw >= 0 ? '' : ' is below 0, so 0 mm'}. You can change it.` } }
      }
      const gap = partGapOf(t)
      if (sp == null && v.spacingMm == null && !out.edited[`spacing-${t}`] && gap != null) {
        sp = Math.max(0, r2(gap - kerfNow))
        out.sugg = { ...out.sugg, [`spacing-${t}`]: { value: sp, text: `${SUGGESTED_GAPS.source}: ${fmt(gap)} mm total gap - ${fmt(kerfNow)} mm kerf${gap - kerfNow >= 0 ? '' : ' is below 0, so 0 mm: the kerf already covers the gap'}. You can change it.` } }
      }
    }
    // applySuggestions already filled some of these in `next`; count them so the fill is kept (CPP-ST-060 bug 2026-12-09)
    const v0 = cfg.byThickness[t]
    if (v0) {
      if (v0.marginMm == null && v.marginMm != null) nFields++
      if (v0.spacingMm == null && v.spacingMm != null) nFields++
      if (v0.kerfMm == null && v.kerfMm != null) nFields++
    }
    const n = { ...v }
    if (v.marginMm == null && mg != null && !out.edited[`margin-${t}`]) { n.marginMm = mg; nFields++ }
    if (v.spacingMm == null && sp != null && !out.edited[`spacing-${t}`]) { n.spacingMm = sp; nFields++ }
    if (v.kerfMm == null && kf != null && !out.edited[`kerf-${t}`]) { n.kerfMm = kf; nFields++ }
    out.byThickness[t] = n
  }
  for (const f of Object.keys(out.remnant) as (keyof PlateConfig['remnant'])[]) {
    if (out.remnant[f] == null && LEGACY_REMNANT[f] != null && !out.edited[`remnant-${f}`]) { out.remnant[f] = LEGACY_REMNANT[f]; nFields++ }
  }
  if (out.squareMm == null && !out.edited.square) { out.squareMm = SQUARE_SUGGESTED_MM; nFields++ }
  return nGroups + nFields === 0 ? { cfg, groups: 0, fields: 0 } : { cfg: out, groups: nGroups, fields: nFields }
}
