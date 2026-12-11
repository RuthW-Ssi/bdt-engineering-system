import type { PlateBomResult, PlateBomRow, PlateGroup, PlatePart } from '../../api/cutting-plan-plate-test'
import { groupKey } from './plate-setup'

// CP-Plate-Test (CPP-ST-002): merge the NC1 parts with the zone's BOM quantities (CPP-D-01 a: the BOM quantity is nested; CPP-D-22 a).
// Pure: no server call. Marks match ignoring case and spaces (the backend has the same one-line rule, nc-plate.ts markKey).
export const markKey = (mark: string) => mark.replace(/\s+/g, '').toUpperCase()

export type PlateQtyPart = PlatePart & { ncQty: number; bomQty: number | null } // qty = the quantity used (nested)
export type GradeThickness = { grade: string | null; thicknessMm: number | null }
export type PlateQtyWarning =
  | { kind: 'qty'; mark: string; ncQty: number; bomQty: number }
  | { kind: 'noNc'; mark: string; bomQty: number }
  | { kind: 'notInBom'; mark: string; ncQty: number }
  | { kind: 'gradeThickness'; mark: string; nc: GradeThickness; bom: GradeThickness }

const byMark = (a: { mark: string }, b: { mark: string }) => a.mark.localeCompare(b.mark, 'en', { numeric: true })
const byGroup = (a: { grade: string | null; thicknessMm: number }, b: { grade: string | null; thicknessMm: number }) =>
  (a.grade == null ? 1 : 0) - (b.grade == null ? 1 : 0) || (a.grade ?? '').localeCompare(b.grade ?? '') || a.thicknessMm - b.thicknessMm
const gradeKey = (g: string | null) => (g ?? '').trim().toUpperCase()

export function applyBom(ncParts: PlatePart[], bom: PlateBomRow[] | null) {
  const list = new Map((bom ?? []).map(r => [markKey(r.mark), r]))
  const warnings: PlateQtyWarning[] = []
  const seen = new Set<string>()
  const parts: PlateQtyPart[] = ncParts.map(p => {
    const key = markKey(p.mark)
    const row = list.get(key)
    seen.add(key)
    if (!bom) return { ...p, ncQty: p.qty, bomQty: null }
    if (!row) { warnings.push({ kind: 'notInBom', mark: p.mark, ncQty: p.qty }); return { ...p, ncQty: p.qty, bomQty: null } }
    if (row.qty !== p.qty) warnings.push({ kind: 'qty', mark: p.mark, ncQty: p.qty, bomQty: row.qty })
    // the NC1 grade and thickness stand; a blank BOM grade or thickness is not a difference
    if ((row.grade != null && gradeKey(row.grade) !== gradeKey(p.grade)) || (row.thicknessMm != null && row.thicknessMm !== p.thicknessMm)) {
      warnings.push({ kind: 'gradeThickness', mark: p.mark, nc: { grade: p.grade, thicknessMm: p.thicknessMm }, bom: { grade: row.grade, thicknessMm: row.thicknessMm } })
    }
    return { ...p, qty: row.qty, ncQty: p.qty, bomQty: row.qty }
  })
  for (const [key, row] of list) if (!seen.has(key)) warnings.push({ kind: 'noNc', mark: row.mark, bomQty: row.qty })
  warnings.sort(byMark)

  const groups = new Map<string, PlateGroup>()
  for (const p of parts) {
    const key = groupKey(p)
    const g = groups.get(key) ?? { grade: p.grade, thicknessMm: p.thicknessMm, parts: 0, pieces: 0, areaM2: 0, weightKg: 0 }
    g.parts += 1; g.pieces += p.qty; g.areaM2 += p.areaM2 * p.qty
    // one part with no weight (null, NaN, overflow) makes the group weight unknown: null shows "-", it is not counted as 0
    const w = g.weightKg == null || !Number.isFinite(p.weightKg) ? NaN : g.weightKg + p.weightKg * p.qty // null * qty would be 0
    g.weightKg = Number.isFinite(w) ? w : null
    groups.set(key, g)
  }
  // CPP-ST-037: BOM plate rows and NC1 parts, but not one mark in both: the zone is probably wrong
  const noMatch = !!bom?.length && ncParts.length > 0 && ncParts.every(p => !list.has(markKey(p.mark)))
  return { parts, groups: [...groups.values()].sort(byGroup), warnings, noMatch }
}

// "BOM rev 3"; Main + Acc uploads (separate mode) "BOM rev 3, 4"; sub-zones "BOM rev 2 (SZ-A) · rev 4 (SZ-B)"
export function bomRevLabel(revs: PlateBomResult['revisions']) {
  if (revs.every(r => r.subZone == null)) return `BOM rev ${revs.map(r => r.revision).join(', ')}`
  return `BOM ${revs.map(r => `rev ${r.revision} (${r.subZone ?? 'zone'})`).join(' · ')}`
}
