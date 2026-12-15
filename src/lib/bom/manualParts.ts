import type { ManualPartInput, ManualPartPrefillDto } from '../../api/dispatches'

/**
 * BDT-D-08 (Tao 2026-12-10, b): Length is required on a manual part that has no NC file. One flag: set it to false
 * and Length becomes optional with an amber "Length empty" hint. The backend has its own copy
 * (backend/src/modules/bom-upload/manual-parts.ts MANUAL_LENGTH_REQUIRED) — change both together.
 */
export const MANUAL_LENGTH_REQUIRED = true

/** What the user types, as text. */
export interface ManualEdit { profile: string; grade: string; length: string; weight: string; qty: string; description: string }
export type ManualErrors = Partial<Record<keyof ManualEdit, string>>

const text = (v: string | number | null) => (v == null ? '' : String(v))

export const editOf = (p: ManualPartPrefillDto): ManualEdit => ({
  profile: text(p.profile), grade: text(p.grade), length: text(p.length_mm), weight: text(p.weight_kg), qty: text(p.qty), description: text(p.description),
})

const decimals = (s: string) => (s.split('.')[1] ?? '').length

/** Errors of one row. NC-owned fields (qty, grade, length when an NC file exists) are read-only and never invalid. */
export function errorsOf(e: ManualEdit, p: ManualPartPrefillDto, lengthRequired = MANUAL_LENGTH_REQUIRED): ManualErrors {
  const err: ManualErrors = {}
  const profile = e.profile.trim()
  if (!profile) err.profile = 'Profile is required'
  else if (profile.length > 60) err.profile = 'Too long (max 60)'
  const w = e.weight.trim()
  if (!(w !== '' && Number.isFinite(Number(w)) && Number(w) > 0)) err.weight = 'Weight must be more than 0'
  else if (decimals(w) > 3) err.weight = 'Max 3 decimals'
  else if (Number(w) >= 1_000_000_000) err.weight = 'Too large'
  if (e.description.trim().length > 200) err.description = 'Too long (max 200)'
  if (p.nc_file) return err
  const q = e.qty.trim()
  if (!(/^\d+$/.test(q) && Number(q) >= 1 && Number(q) <= 1_000_000)) err.qty = 'Qty must be a whole number, 1 or more'
  if (e.grade.trim().length > 20) err.grade = 'Too long (max 20)'
  const l = e.length.trim()
  if (l === '') { if (lengthRequired) err.length = 'Length is required' }
  else if (!(Number.isFinite(Number(l)) && Number(l) > 0)) err.length = 'Length must be more than 0'
  else if (decimals(l) > 2) err.length = 'Max 2 decimals'
  else if (Number(l) >= 100_000_000) err.length = 'Too large'
  return err
}

export function inputOf(e: ManualEdit, p: ManualPartPrefillDto): ManualPartInput {
  const length = e.length.trim()
  const grade = e.grade.trim()
  const description = e.description.trim()
  return {
    part_mark: p.part_mark, profile: e.profile.trim(),
    ...(grade ? { grade } : {}),
    ...(length ? { length_mm: Number(length) } : {}),
    weight_kg: Number(e.weight), qty: Number(e.qty),
    ...(description ? { description } : {}),
  }
}

const FIELD_LABEL: Record<string, string> = { profile: 'Profile', grade: 'Grade', length_mm: 'Length', weight_kg: 'Weight/pc', qty: 'Qty', description: 'Description' }
const show = (v: string | number | null) => (v == null || v === '' ? '—' : String(v))

/** One line of the Manual chip tooltip: "Length: — → 1200". */
export function manualChangeText(c: { field: string; old: string | number | null; new: string | number | null }): string {
  return `${FIELD_LABEL[c.field] ?? c.field}: ${show(c.old)} → ${show(c.new)}`
}
