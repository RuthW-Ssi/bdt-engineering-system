import type { FabStageDef, FabStageInput, FabPreset } from '../../api/projectProgress'

// Plain helpers behind the Fab stages modal (react-refresh wants component
// files to export components only).

export interface Row { key: string; id?: number; name: string; weight: string }

let keySeq = 0
export const nextKey = () => `r${++keySeq}`

export const stagesToRows = (stages: FabStageDef[]): Row[] =>
  stages.filter(s => s.active).sort((a, b) => a.seq - b.seq).map(s => ({ key: nextKey(), id: s.id, name: s.name, weight: String(s.weight) }))

export const presetToRows = (preset: FabPreset): Row[] =>
  [...preset.items].sort((a, b) => a.seq - b.seq).map(i => ({ key: nextKey(), name: i.name, weight: String(i.weight) }))

export const rowsToInput = (rows: Row[]): FabStageInput[] =>
  rows.map(r => ({ ...(r.id != null ? { id: r.id } : {}), name: r.name.trim(), weight: Number(r.weight) || 0 }))

export const rowsTotal = (rows: Row[]) => rows.reduce((sum, r) => sum + (Number(r.weight) || 0), 0)

// What stops a save: '' when the list is fine.
export function rowsProblem(rows: Row[]): '' | 'empty' | 'name' | 'duplicate' | 'total' {
  if (!rows.length) return 'empty'
  const names = rows.map(r => r.name.trim().toLowerCase())
  if (names.some(n => !n)) return 'name'
  if (names.some((n, i) => names.indexOf(n) !== i)) return 'duplicate'
  return rowsTotal(rows) === 100 ? '' : 'total'
}

export function splitEvenly(rows: Row[]): Row[] {
  if (!rows.length) return rows
  const base = Math.floor(100 / rows.length)
  const rest = 100 - base * rows.length
  return rows.map((r, i) => ({ ...r, weight: String(base + (i < rest ? 1 : 0)) }))
}
