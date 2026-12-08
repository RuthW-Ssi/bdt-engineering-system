import type { FabStageDef } from '../api/projectProgress'
import { FIELD_LABEL } from '../components/progress/fieldLabels'

// Stage names by `stage:<id>` for whatever project is open (2026-12-08) —
// filled by useFabStages, read by every place that labels a progress field.
const stageNames = new Map<string, string>()
// Labels are read during render: anything drawn before the stages arrive
// re-renders through useStageLabels (useSyncExternalStore on these two).
const listeners = new Set<() => void>()
let version = 0
export const subscribeStageLabels = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
export const stageLabelsVersion = () => version

export function setStageLabels(stages: FabStageDef[]): void {
  stageNames.clear()
  for (const s of stages) stageNames.set(`stage:${s.id}`, s.active ? s.name : `${s.name} (removed)`)
  version++
  listeners.forEach(fn => fn())
}

export function fieldLabel(field: string): string {
  return stageNames.get(field) ?? FIELD_LABEL[field] ?? (field.startsWith('stage:') ? 'Fab stage' : field)
}

// The stage keys a row carries, in the project's stage order.
export function stageKeysOf(row: object): `stage:${number}`[] {
  return Object.keys(row).filter(k => /^stage:[1-9]\d*$/.test(k)) as `stage:${number}`[]
}
