// Part Production P1 — Cutting Order rules (pure, no Prisma): codes, transition table, plate fit check, remnant sizes.
// Plan: part-production/p1-dev-plan.md §3.

export const CO_STATUS = { DRAFT: 'DRAFT', RESERVED: 'RESERVED', ISSUED: 'ISSUED', CUT: 'CUT' } as const
export type CoStatus = (typeof CO_STATUS)[keyof typeof CO_STATUS]
export const CO_STATUSES: CoStatus[] = ['DRAFT', 'RESERVED', 'ISSUED', 'CUT']

export const PLATE_STATUS = { AVAILABLE: 'AVAILABLE', RESERVED: 'RESERVED', ISSUED: 'ISSUED', CONSUMED: 'CONSUMED', WITHDRAWN: 'WITHDRAWN' } as const

// Location codes live in locations.ts (P2); re-exported here so P1 imports keep working.
export { LOCATION } from './locations'

export const coCode = (id: number) => `CO-${String(id).padStart(6, '0')}`
export const plateCode = (id: number) => `BP-${String(id).padStart(6, '0')}`

export type CoAction = 'reserve' | 'release' | 'issue' | 'cut' | 'delete'

/** CO transitions: DRAFT→RESERVED→ISSUED→CUT; release returns RESERVED/ISSUED to DRAFT; only DRAFT can be deleted; CUT is final. */
export const CO_TRANSITIONS: Record<CoAction, { from: CoStatus[]; to: CoStatus | null }> = {
  reserve: { from: ['DRAFT'], to: 'RESERVED' },
  release: { from: ['RESERVED', 'ISSUED'], to: 'DRAFT' },
  issue: { from: ['RESERVED'], to: 'ISSUED' },
  cut: { from: ['ISSUED'], to: 'CUT' },
  delete: { from: ['DRAFT'], to: null },
}

/** null when `action` is allowed from `status`, else the message for a 409. */
export function transitionError(action: CoAction, status: string): string | null {
  const t = CO_TRANSITIONS[action]
  if ((t.from as string[]).includes(status)) return null
  return `Cannot ${action} a Cutting Order that is ${status} (allowed from ${t.from.join(' / ')})`
}

/** Plate status a CO action moves the plate to (reserve/issue/cut/release). */
export const PLATE_AFTER: Record<'reserve' | 'issue' | 'cut' | 'release', string> = {
  reserve: PLATE_STATUS.RESERVED,
  issue: PLATE_STATUS.ISSUED,
  cut: PLATE_STATUS.CONSUMED,
  release: PLATE_STATUS.AVAILABLE,
}

/** Grade compare key: upper case, letters and digits only ("ss 400" = "SS400", "SM-490A" = "SM490A"). */
export const normGrade = (g: string | null | undefined) => (g ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')

type Num = number | string | { toString(): string } | null | undefined
const num = (v: Num): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v.toString())
  return Number.isFinite(n) ? n : null
}

export const THICK_TOL_MM = 0.005

export interface FitPlate { grade: string; thick_mm: Num; width_mm: Num; length_mm: Num }
export interface FitNesting { quality: string | null; thick_mm: Num; width_mm: Num; length_mm: Num }
export interface FitProblem { field: 'thickness' | 'grade' | 'size'; message: string; overridable: boolean }

/**
 * Can this plate carry this nesting? Thickness must equal (never overridable, also when the nesting has none);
 * grade (normalised) must equal and the plate must be at least the nesting's sheet W × L (either orientation) —
 * those two can be overridden with a reason.
 */
export function fitCheck(plate: FitPlate, nesting: FitNesting): FitProblem[] {
  const out: FitProblem[] = []
  const pt = num(plate.thick_mm)
  const nt = num(nesting.thick_mm)
  if (nt === null) out.push({ field: 'thickness', message: 'The nesting has no thickness, the plate cannot be checked', overridable: false })
  else if (pt === null || Math.abs(pt - nt) > THICK_TOL_MM) out.push({ field: 'thickness', message: `Thickness ${pt ?? '?'} mm ≠ nesting ${nt} mm`, overridable: false })

  const ng = normGrade(nesting.quality)
  if (!ng) out.push({ field: 'grade', message: 'The nesting has no grade', overridable: true })
  else if (normGrade(plate.grade) !== ng) out.push({ field: 'grade', message: `Grade ${plate.grade} ≠ nesting ${nesting.quality}`, overridable: true })

  const nw = num(nesting.width_mm)
  const nl = num(nesting.length_mm)
  const pw = num(plate.width_mm) ?? 0
  const pl = num(plate.length_mm) ?? 0
  if (nw === null || nl === null) out.push({ field: 'size', message: 'The nesting has no sheet size', overridable: true })
  else if (!fitsInside(Math.min(nw, nl), Math.max(nw, nl), Math.min(pw, pl), Math.max(pw, pl))) {
    out.push({ field: 'size', message: `Plate ${pw} × ${pl} mm is smaller than the nesting sheet ${nw} × ${nl} mm`, overridable: true })
  }
  return out
}

const fitsInside = (shortNeed: number, longNeed: number, shortHave: number, longHave: number) =>
  shortNeed <= shortHave + 1e-9 && longNeed <= longHave + 1e-9

export const OVERRIDE_MIN = 5

/** The reserve decision: problems that block, and whether the override reason is needed/used. */
export function reserveDecision(problems: FitProblem[], overrideReason: string | null | undefined):
  { ok: true; override: string | null } | { ok: false; message: string } {
  const hard = problems.filter(p => !p.overridable)
  if (hard.length) return { ok: false, message: hard.map(p => p.message).join('; ') + ' (thickness cannot be overridden)' }
  if (!problems.length) return { ok: true, override: null }
  const reason = overrideReason?.trim() ?? ''
  if (reason.length < OVERRIDE_MIN) {
    return { ok: false, message: `${problems.map(p => p.message).join('; ')}. Give an override reason (at least ${OVERRIDE_MIN} characters) to reserve anyway.` }
  }
  return { ok: true, override: reason }
}

export interface RemnantSize { length_mm: number; width_mm: number }

/**
 * Default remnants of ONE plate from the nesting's cutting_plan_remnant rows. The register treats remnant.count as the
 * number for the whole nesting (all `count` plates), so a plate gets ceil(remnant.count / nesting.count) of each row.
 * ponytail: per-plate split is an assumption (plan open question 1/7 style) — when remnant.count = 1 or = nesting.count
 * both readings agree; the operator can always send the real remnants in the cut body.
 */
export function defaultRemnants(rows: { length_mm: Num; width_mm: Num; count: number | null }[], nestingCount: number | null): RemnantSize[] {
  const plates = Math.max(1, nestingCount ?? 1)
  const out: RemnantSize[] = []
  for (const r of rows) {
    const l = num(r.length_mm)
    const w = num(r.width_mm)
    if (l === null || w === null || !(l > 0) || !(w > 0)) continue
    const n = Math.ceil(Math.max(1, r.count ?? 1) / plates)
    for (let i = 0; i < n; i++) out.push({ length_mm: l, width_mm: w })
  }
  return out
}

/** null when every remnant fits inside the parent plate (either orientation), else the message for a 400. */
export function remnantSizeError(parent: { width_mm: Num; length_mm: Num }, remnants: RemnantSize[]): string | null {
  const pw = num(parent.width_mm) ?? 0
  const pl = num(parent.length_mm) ?? 0
  for (const r of remnants) {
    if (!(r.length_mm > 0) || !(r.width_mm > 0)) return 'Remnant sizes must be greater than 0'
    if (!fitsInside(Math.min(r.width_mm, r.length_mm), Math.max(r.width_mm, r.length_mm), Math.min(pw, pl), Math.max(pw, pl))) {
      return `Remnant ${r.width_mm} × ${r.length_mm} mm is bigger than the plate ${pw} × ${pl} mm`
    }
  }
  return null
}

/** Steel plate weight in kg: thk × W × L × 7.85e-6, 3 decimals. */
export const plateWeightKg = (thickMm: number, widthMm: number, lengthMm: number) =>
  Math.round(thickMm * widthMm * lengthMm * 7.85e-6 * 1000) / 1000

/** Plate parts nested per plate (plan open question 1: order_part.nested is per plate). Parts with none get no tag. */
export const tagQty = (nested: number | null | undefined) => (nested && nested > 0 ? nested : 0)
