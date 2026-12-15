import type { ProgressPhaseDef } from '../api/projectProgress'
import { FIELD_LABEL } from '../components/progress/fieldLabels'

// Stage names by `stage:<id>` and date names by `phase:<id>:plan|actual` for
// whatever project is open (2026-12-14) — filled by useProgressStages, read by
// every place that labels a progress field.
const names = new Map<string, string>()
// Labels are read during render: anything drawn before the stages arrive
// re-renders through useStageLabels (useSyncExternalStore on these two).
const listeners = new Set<() => void>()
let version = 0
export const subscribeStageLabels = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
export const stageLabelsVersion = () => version

export function setStageLabels(phases: ProgressPhaseDef[]): void {
  names.clear()
  for (const p of phases) {
    const hidden = !p.active ? ' (hidden)' : ''
    for (const s of p.stages) names.set(`stage:${s.id}`, s.active && p.active ? s.name : `${s.name} (hidden)`)
    names.set(`phase:${p.id}:plan`, `${p.name} plan${hidden}`)
    names.set(`phase:${p.id}:actual`, `${p.name} actual${hidden}`)
  }
  version++
  listeners.forEach(fn => fn())
}

export function fieldLabel(field: string): string {
  return names.get(field) ?? FIELD_LABEL[field] ?? (field.startsWith('stage:') ? 'Stage' : field.startsWith('phase:') ? 'Phase date' : field)
}

// The stage keys a row carries.
export function stageKeysOf(row: object): `stage:${number}`[] {
  return Object.keys(row).filter(k => /^stage:[1-9]\d*$/.test(k)) as `stage:${number}`[]
}
