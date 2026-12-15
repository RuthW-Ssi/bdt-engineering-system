import type { ProgressPhaseDef, ProgressZoneRow } from '../../api/projectProgress'

// Colours of the progress phases. Every phase carries ONE user-chosen colour
// (preset editor, `color` #RRGGBB); the lighter "in progress" shade is derived
// from it. The phase's own colour is the "complete" (dark) shade.

export const NOTSTART_COLOR = '#C7CBD1'
export const DONE_COLOR = '#2E9E5F'

// Standard preset's phase colours (the 3D hexes from before colours were a setting).
export const STANDARD_PHASE_COLORS = ['#D48A0F', '#2E9E9E', '#2F6DB5', '#6A4FC7'] as const

// Standard's phases keep exactly the in-progress shades the 3D view had before
// colours became a setting (pixel-verified against the model then); any other
// colour gets a derived tint.
const STANDARD_LIGHT: Record<string, string> = {
  '#D48A0F': '#F2C14E', // Fabrication
  '#2F6DB5': '#85B4E6', // Transportation
  '#6A4FC7': '#9C8CE0', // Erection
}

function mixWithWhite(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16)
  const ch = (shift: number) => {
    const v = (n >> shift) & 255
    return Math.round(v + (255 - v) * amount).toString(16).padStart(2, '0')
  }
  return `#${ch(16)}${ch(8)}${ch(0)}`.toUpperCase()
}

export const isHexColor = (v: string) => /^#[0-9A-Fa-f]{6}$/.test(v)

// dark = the phase colour itself (phase complete, waiting); light = in progress.
export function phaseShades(color: string): { light: string; dark: string } {
  const dark = isHexColor(color) ? color.toUpperCase() : '#8E8E8E'
  return { dark, light: STANDARD_LIGHT[dark] ?? mixWithWhite(dark, 0.45) }
}

export const phaseColorOf = (phase: Pick<ProgressPhaseDef, 'color'>, shade: 'light' | 'dark'): string => phaseShades(phase.color)[shade]

// The phases a row/pill/chip is drawn for: active, with at least one active
// stage, in the project's order.
export const livePhaseList = (phases: ProgressPhaseDef[]): ProgressPhaseDef[] =>
  phases.filter(p => p.active && p.stages.some(s => s.active)).sort((a, b) => a.seq - b.seq || a.id - b.id)

// Each phase's first letter (upper case); two letters when two phases would
// share one ("Fabrication" + "Finishing" → Fa, Fi). Shown with the phase name
// as a hover tooltip wherever phases are listed in a row.
export function phaseLetters(phases: Pick<ProgressPhaseDef, 'id' | 'name'>[]): Map<number, string> {
  const first = (name: string) => (name.trim().charAt(0) || '?').toUpperCase()
  const clash = new Map<string, number>()
  for (const p of phases) clash.set(first(p.name), (clash.get(first(p.name)) ?? 0) + 1)
  return new Map(phases.map(p => {
    const t = p.name.trim()
    const one = first(t)
    const two = one + t.charAt(1).toLowerCase()
    return [p.id, (clash.get(one) ?? 0) > 1 && t.length > 1 ? two : one]
  }))
}

// Single baseline colour of a row when no pill filter is active — a piece can
// have several phases passed at once (Payment is parallel, not sequential), so
// this picks the FURTHEST phase in the project's order that is passed, with that
// phase's own dark/light shade. Shared between desktop (ProjectProgress.tsx) and
// mobile (MobileBimCard) so the two never drift.
export function defaultPhaseColor(r: Pick<ProgressZoneRow, 'phases'>, phases: ProgressPhaseDef[]): string {
  const live = livePhaseList(phases)
  for (let i = live.length - 1; i >= 0; i--) {
    const state = r.phases?.[live[i].id]
    if (state?.passed) return phaseColorOf(live[i], state.shade)
  }
  return NOTSTART_COLOR
}

// Words for a row's overall status: Not Start, the furthest phase it is in, or Done.
export function statusLabelOf(r: Pick<ProgressZoneRow, 'status' | 'status_phase_id'>, phases: ProgressPhaseDef[]): string {
  if (r.status === 'done') return 'Done'
  if (r.status === 'progress') return phases.find(p => p.id === r.status_phase_id)?.name ?? 'In progress'
  return 'Not Start'
}

// A phase's rollup % out of a rollup's phases list (0 when the phase is not in it).
export const rolledPct = (rollup: { phases: { phase_id: number; pct: number }[] } | undefined | null, phaseId: number): number =>
  rollup?.phases.find(x => x.phase_id === phaseId)?.pct ?? 0
