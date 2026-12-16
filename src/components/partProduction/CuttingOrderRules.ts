import { isAxiosError } from 'axios'
import type { CoStatus, RemnantSize } from '../../api/pp-cutting-orders'

export type CoAction = 'reserve' | 'release' | 'issue' | 'cut' | 'delete'
export type PermAction = 'update' | 'delete'

// Which actions are shown for a status; an action also needs its permission (cut/sort need update, delete needs delete).
export function visibleActions(status: CoStatus, can: Record<PermAction, boolean>): CoAction[] {
  const byStatus: Record<CoStatus, CoAction[]> = {
    DRAFT: ['reserve', 'delete'],
    RESERVED: ['issue', 'release'],
    ISSUED: ['cut', 'release'],
    CUT: [],
  }
  return byStatus[status].filter(a => (a === 'delete' ? can.delete : can.update))
}

export const OVERRIDE_MIN = 5
export const isValidOverrideReason = (v: string) => v.trim().length >= OVERRIDE_MIN

// The reserve call answers a grade/size-only mismatch with 400 { code: 'FIT_MISMATCH', message, problems }.
// A thickness mismatch has no code (it can never be overridden), so it shows as a plain error.
export function isFitMismatchError(err: unknown): boolean {
  if (!isAxiosError(err) || !err.response) return false
  const { status, data } = err.response
  return status === 400 && data?.code === 'FIT_MISMATCH'
}

export interface RemnantDraft { length_mm: string; width_mm: string }

// Prefill from the backend's planned_remnants (already one row per physical remnant of this plate).
export function prefillRemnants(planned: RemnantSize[] | undefined): RemnantDraft[] {
  return (planned ?? []).map(r => ({ length_mm: String(Number(r.length_mm)), width_mm: String(Number(r.width_mm)) }))
}

export function buildCutBody(noRemnant: boolean, rows: RemnantDraft[]):
  { ok: true; body: { no_remnant: true } | { remnants: { length_mm: number; width_mm: number }[] } } | { ok: false; error: string } {
  if (noRemnant) return { ok: true, body: { no_remnant: true } }
  const out: { length_mm: number; width_mm: number }[] = []
  for (const [i, r] of rows.entries()) {
    const l = Number(r.length_mm), w = Number(r.width_mm)
    if (!(l > 0) || !(w > 0)) return { ok: false, error: `Remnant ${i + 1}: length and width must be greater than 0` }
    out.push({ length_mm: l, width_mm: w })
  }
  return { ok: true, body: { remnants: out } }
}

export const coCode = (id: number) => `CO-${String(id).padStart(6, '0')}`
