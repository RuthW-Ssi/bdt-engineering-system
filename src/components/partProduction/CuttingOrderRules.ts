import { isAxiosError } from 'axios'
import type { CoStatus, CuttingOrderRemnantPlan, TagLabel, TagLabelsResponse } from '../../api/pp-cutting-orders'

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

// The reserve call answers a fit mismatch (grade / width / length) with an error that asks for an override reason.
// ponytail: the exact error shape is settled in WP3; accept a FIT_MISMATCH code or a message that names the override.
export function isFitMismatchError(err: unknown): boolean {
  if (!isAxiosError(err) || !err.response) return false
  const { status, data } = err.response
  if (status !== 409 && status !== 422 && status !== 400) return false
  const code = typeof data?.code === 'string' ? data.code : ''
  if (/FIT_MISMATCH/i.test(code)) return true
  const msg = Array.isArray(data?.message) ? data.message.join(' ') : String(data?.message ?? '')
  return /override/i.test(msg)
}

export interface RemnantDraft { length_mm: string; width_mm: string }

// Prefill from the plan's remnants, one row per physical remnant (the backend sends them already expanded by count; expand here if it did not).
export function prefillRemnants(planned: CuttingOrderRemnantPlan[] | undefined): RemnantDraft[] {
  const rows: RemnantDraft[] = []
  for (const r of planned ?? []) {
    const n = Math.max(1, Number(r.count ?? 1) || 1)
    for (let i = 0; i < n; i++) rows.push({ length_mm: String(Number(r.length_mm)), width_mm: String(Number(r.width_mm)) })
  }
  return rows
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

export function normalizeLabels(res: TagLabelsResponse | TagLabel[] | undefined): TagLabel[] {
  if (!res) return []
  return Array.isArray(res) ? res : res.labels ?? res.tags ?? []
}
