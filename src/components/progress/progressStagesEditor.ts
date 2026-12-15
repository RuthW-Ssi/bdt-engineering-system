import type { InputType, ProgressPhaseDef, ProgressPreset, PresetInputPhase } from '../../api/projectProgress'

// Plain helpers behind the Progress stages modal (react-refresh wants component
// files to export components only).

// `orig` = the name a row was loaded with, to tell a rename from a new row.
export interface StageRow {
  key: string; name: string; input_type: InputType; weight: string
  status_values: string[]; status_done: string | null; orig?: string
}
export interface PhaseRow {
  key: string; name: string; has_dates: boolean; departments: string[]; legacy_key: string | null; color: string
  open: boolean; stages: StageRow[]; orig?: string
}

export const DEFAULT_PHASE_COLOR = '#8E8E8E'

let keySeq = 0
export const nextKey = () => `r${++keySeq}`

export const INPUT_TYPE_LABEL: Record<InputType, string> = { pct: '% (percent)', pcs: 'pcs (count)', status: 'status (list)', kg: 'weight (kg)' }
export const DEFAULT_STATUS = { values: ['Not started', 'Done'], done: 'Done' }

export const newStage = (): StageRow => ({ key: nextKey(), name: '', input_type: 'pct', weight: '0', status_values: [], status_done: null })
export const newPhase = (): PhaseRow => ({ key: nextKey(), name: '', has_dates: false, departments: [], legacy_key: null, color: DEFAULT_PHASE_COLOR, open: true, stages: [newStage()] })

const stageToRow = (s: { name: string; input_type: InputType; weight: number; status_values: string[]; status_done: string | null }, orig: boolean): StageRow => ({
  key: nextKey(), name: s.name, input_type: s.input_type, weight: String(s.weight),
  status_values: s.status_values, status_done: s.status_done, ...(orig ? { orig: s.name } : {}),
})

export const presetToRows = (preset: ProgressPreset): PhaseRow[] =>
  [...preset.phases].sort((a, b) => a.seq - b.seq).map((p, i) => ({
    key: nextKey(), name: p.name, has_dates: p.has_dates, departments: p.departments, legacy_key: p.legacy_key, color: p.color, open: i === 0, orig: p.name,
    stages: [...p.stages].sort((a, b) => a.seq - b.seq).map(s => stageToRow(s, true)),
  }))

// Phases of the open project as read-only rows (removed phases / stages left out).
export const phasesToRows = (phases: ProgressPhaseDef[]): PhaseRow[] =>
  phases.filter(p => p.active).sort((a, b) => a.seq - b.seq).map(p => ({
    key: nextKey(), name: p.name, has_dates: p.has_dates, departments: p.departments, legacy_key: p.legacy_key, color: p.color, open: true,
    stages: p.stages.filter(s => s.active).sort((a, b) => a.seq - b.seq).map(s => stageToRow(s, false)),
  }))

const renamed = (orig: string | undefined, name: string) => orig != null && orig.trim().toLowerCase() !== name.trim().toLowerCase()

// A preset's rows as saved: a renamed phase / stage carries its old name in `from`.
export const rowsToInput = (rows: PhaseRow[]): PresetInputPhase[] =>
  rows.map(p => ({
    name: p.name.trim(), has_dates: p.has_dates, departments: p.departments, legacy_key: p.legacy_key, color: p.color,
    ...(renamed(p.orig, p.name) ? { from: p.orig!.trim() } : {}),
    stages: p.stages.map(s => ({
      name: s.name.trim(), input_type: s.input_type, weight: Number(s.weight) || 0,
      status_values: s.input_type === 'status' ? s.status_values : [], status_done: s.input_type === 'status' ? s.status_done : null,
      ...(renamed(s.orig, s.name) ? { from: s.orig!.trim() } : {}),
    })),
  }))

export const stagesTotal = (stages: StageRow[]) => stages.reduce((sum, s) => sum + (Number(s.weight) || 0), 0)

// How a zone's total for this phase is weighted across marks (shown under the phase total).
export const rollupBasis = (stages: StageRow[]) =>
  stages.length > 0 && stages.every(s => s.input_type === 'pcs') ? 'Zone total weighted by pieces' : 'Zone total weighted by weight'

// What stops a save: '' when the list is fine.
export function rowsProblem(rows: PhaseRow[]): string {
  if (!rows.length) return 'Add at least one phase.'
  const names = rows.map(p => p.name.trim().toLowerCase())
  if (names.some(n => !n)) return 'Every phase needs a name.'
  if (names.some((n, i) => names.indexOf(n) !== i)) return 'Two phases have the same name.'
  for (const p of rows) {
    if (!p.stages.length) return `${p.name.trim()} needs at least one stage.`
    const sn = p.stages.map(s => s.name.trim().toLowerCase())
    if (sn.some(n => !n)) return `Every stage in ${p.name.trim()} needs a name.`
    if (sn.some((n, i) => sn.indexOf(n) !== i)) return `Two stages in ${p.name.trim()} have the same name.`
    if (stagesTotal(p.stages) !== 100) return `${p.name.trim()} weights must add up to 100.`
    for (const s of p.stages) {
      if (s.input_type !== 'status') continue
      const v = s.status_values.map(x => x.trim().toLowerCase())
      if (v.length < 2 || v.length > 10) return `${s.name.trim()} needs 2 to 10 status values.`
      if (new Set(v).size !== v.length) return `${s.name.trim()} has a repeated status value.`
      if (!s.status_done || !s.status_values.includes(s.status_done)) return `Pick which ${s.name.trim()} value means done.`
    }
  }
  return ''
}

export function splitEvenly(stages: StageRow[]): StageRow[] {
  if (!stages.length) return stages
  const base = Math.floor(100 / stages.length)
  const rest = 100 - base * stages.length
  return stages.map((s, i) => ({ ...s, weight: String(base + (i < rest ? 1 : 0)) }))
}

// Departments a phase can add (BCD and admin always edit, so BCD is not offered).
export const phaseDepartmentOptions = (all: readonly string[], chosen: string[]) => all.filter(d => d !== 'BCD' && !chosen.includes(d))

export const editableByText = (departments: string[]) => ['BCD', ...departments].join(', ')

// Marks that would drop, counted per phase for the confirm.
export function dropsByPhase(drops: { phase: string }[]): [string, number][] {
  const out = new Map<string, number>()
  for (const d of drops) out.set(d.phase, (out.get(d.phase) ?? 0) + 1)
  return [...out]
}
