import type { InputType, PhaseDateKey, ProgressPhaseDef, ProgressStageDef, ProgressZoneRow, UpdateAssemblyProgressPayload } from '../../api/projectProgress'

// Field lists/labels/helpers shared between ProgressAssemblyTable's inline
// accordion + bulk-edit panel, ProgressEditForm.tsx's ProgressEditFields and the
// mobile form — one set of definitions instead of copies drifting apart. A row's
// form is its project's phases (from useProgressStages): each phase's active
// stages, then its Plan / Actual dates when it has them (2026-12-14).
// Plain constants/functions only, no components — react-refresh/only-
// export-components requires a components-only file for Fast Refresh to
// work, hence the split from ProgressEditForm.tsx.

export const dateInput: React.CSSProperties = {
  font: 'inherit', fontFamily: 'IBM Plex Mono, ui-monospace, monospace', fontSize: 11.5,
  color: '#1A1A1A', background: 'white', border: '1px solid #E0E0E0', borderRadius: 6,
  padding: '5px 7px', boxSizing: 'border-box',
}
export const numInput: React.CSSProperties = {
  ...dateInput, width: '100%', textAlign: 'right',
}

export const NO_STAGES_MESSAGE = 'Progress stages not set up yet — ask admin or BCD to pick a preset under Progress stages.'
export const WAITS_FOR_WEIGHT = '% waits for BOM weight'

// Backend @db.Date values arrive as ISO datetimes — <input type="date"> wants YYYY-MM-DD.
export const toInputDate = (v: string | null) => (v ? v.slice(0, 10) : '')

// Mirrors the server's clamps so what you see staged is what gets stored —
// the real sheet has "50"-for-0.5 typo entries, clamping is the design.
export const clampPct = (v: number) => Math.min(100, Math.max(0, Math.round(v)))
export const clampPcs = (v: number, qty: number | null) =>
  Math.min(Math.max(1, Math.round(qty ?? 1)), Math.max(0, Math.round(v)))

// Phases the form shows: active, with at least one active stage, in order.
export const livePhases = (phases: ProgressPhaseDef[]): ProgressPhaseDef[] =>
  phases.filter(p => p.active && p.stages.some(s => s.active)).sort((a, b) => a.seq - b.seq)
export const activeStagesOf = (p: ProgressPhaseDef): ProgressStageDef[] => p.stages.filter(s => s.active).sort((a, b) => a.seq - b.seq)

// A phase with a kg stage on a mark with no weight: no % yet, the header shows the kg typed instead.
export const hasWeight = (weightKg: number | null) => !!weightKg && weightKg > 0
export function waitsForWeight(p: ProgressPhaseDef, weightKg: number | null): boolean {
  return !hasWeight(weightKg) && activeStagesOf(p).some(s => s.input_type === 'kg')
}
export const fmtKg = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 3 })
export function waitingText(p: ProgressPhaseDef, draft: Record<string, unknown>): string {
  const kg = activeStagesOf(p).filter(s => s.input_type === 'kg')
  const total = kg.reduce((a, s) => a + Number(draft[`stage:${s.id}`] ?? 0), 0)
  return `${fmtKg(total)} kg ${kg.length === 1 ? kg[0].name.toLowerCase() : 'entered'} · ${WAITS_FOR_WEIGHT}`
}

export const stageKeyOf = (s: { id: number }) => `stage:${s.id}` as const
export const dateKeyOf = (p: { id: number }, which: 'plan' | 'actual') => `phase:${p.id}:${which}` as PhaseDateKey

// Date labels: the migrated Transportation phase keeps its load wording, others say finish.
export function dateLabels(p: Pick<ProgressPhaseDef, 'legacy_key'>): { plan: string; actual: string } {
  return p.legacy_key === 'transport'
    ? { plan: 'Plan load date', actual: 'Actual load date' }
    : { plan: 'Plan finish', actual: 'Actual finish' }
}

// Every field the form covers for these phases: stage values, then the dates of phases that have them.
export const editFieldsOf = (phases: ProgressPhaseDef[]): string[] =>
  livePhases(phases).flatMap(p => [...activeStagesOf(p).map(stageKeyOf), ...(p.has_dates ? [dateKeyOf(p, 'plan'), dateKeyOf(p, 'actual')] : [])])

export function rowToDraft(r: ProgressZoneRow, phases: ProgressPhaseDef[]): UpdateAssemblyProgressPayload {
  const row = r as unknown as Record<string, unknown>
  return Object.fromEntries(editFieldsOf(phases).map(f => [f, row[f] ?? null])) as unknown as UpdateAssemblyProgressPayload
}

// Only send fields that actually changed vs. the row as loaded — keeps the
// partial-update semantics (omitted = unchanged) instead of re-writing every field.
// An emptied number box counts as 0.
export function diffDraft(draft: UpdateAssemblyProgressPayload, original: ProgressZoneRow, phases: ProgressPhaseDef[]): UpdateAssemblyProgressPayload {
  const payload: Record<string, unknown> = {}
  const d = draft as Record<string, unknown>
  const o = original as unknown as Record<string, unknown>
  for (const f of editFieldsOf(phases)) {
    const v = d[f] === '' ? 0 : d[f]
    if (v !== o[f] && !(v == null && o[f] == null)) payload[f] = v
  }
  return payload as UpdateAssemblyProgressPayload
}

// ── Live phase % in the form header (same rule as the server's computePhasePct) ──
export function stageFraction(s: ProgressStageDef, value: unknown, qty: number | null, weightKg: number | null): number {
  const n = Number(value ?? 0)
  const type: InputType = s.input_type
  if (type === 'pct') return clampPct(n) / 100
  if (type === 'pcs') { const q = Math.max(1, Math.round(qty ?? 1)); return Math.min(Math.max(0, n), q) / q }
  if (type === 'kg') { const w = weightKg ?? 0; return w > 0 ? Math.min(Math.max(0, n), w) / w : 0 }
  return s.status_done != null && value === s.status_done ? 1 : 0
}
export function phasePct(p: ProgressPhaseDef, draft: Record<string, unknown>, qty: number | null, weightKg: number | null): number {
  const sum = activeStagesOf(p).reduce((a, s) => a + stageFraction(s, draft[stageKeyOf(s)], qty, weightKg) * s.weight, 0)
  return Math.round(sum * 100) / 100
}

export const groupHeader: React.CSSProperties = {
  fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em',
  color: '#C8202A', borderBottom: '1px solid #F3C9CB', paddingBottom: 4, marginBottom: 10,
}
