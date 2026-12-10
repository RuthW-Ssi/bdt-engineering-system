// Per-mark BOM rev helpers (2026-10-26, wiki features/bom-mark-revision-plan.md).

import type { KeepChoice, MarkDiffDto, PartReviewRowDto, RevReviewRowDto, RevSource } from '../../api/dispatches'

export type RevMove = { from: number; to: number }

/** "Rev 1 → 2", or "Rev 1 → 2 · ข้อมูล BOM ไม่เปลี่ยน" when only the rev moved. */
export function revMoveText(rev: RevMove | null, dataSame: boolean): string | null {
  if (!rev) return null
  return `Rev ${rev.from} → ${rev.to}${dataSame ? ' · ข้อมูล BOM ไม่เปลี่ยน' : ''}`
}

/** The REV_UP move out of a WO bom-version status, if any. */
export function revUpOf(bom: { delta_types: string[]; delta_details: Record<string, unknown> | null } | null | undefined): RevMove | null {
  const r = (bom?.delta_details as { rev?: RevMove } | null)?.rev
  return bom?.delta_types.includes('REV_UP') && r ? { from: r.from, to: r.to } : null
}

export const MARK_FIELD_LABEL: Record<string, string> = { qty: 'ชุด', name: 'Name', length_mm: 'L', width_mm: 'W', height_mm: 'H', weight_kg: 'kg/ชุด', surface_area_m2: 'area/ชุด' }
export const PART_FIELD_LABEL: Record<string, string> = { qty: 'จำนวน/ชุด', description: 'Description', profile: 'Profile', grade: 'Grade', length_mm: 'L', weight_kg: 'kg/ชิ้น' }
export const REV_SOURCE_LABEL: Record<RevSource, string> = { DISPATCH_NOTE: 'rev จาก Dispatch Note', CARRIED: 'rev เดิม', NEW: 'mark ใหม่', MANUAL: 'กำหนด rev เอง' }
export const showValue = (v: string | number | null | undefined) => (v == null || v === '' ? '—' : String(v))

/** One plain line per change: "L 650 → 700", "เพิ่ม part p2", "part p1: Profile A → B". */
export function diffLines(d: MarkDiffDto | null): string[] {
  const g = diffGroups(d)
  return [...g.assembly, ...g.part]
}

/** The diff split into the mark's own fields and its parts — each folds on its own in the review (2026-11-23, Tao).
 *  Both fold by default; the folded lines are `assemblySummary` and `partSummary` ("เพิ่ม 1 · ลบ 16"). */
export function diffGroups(d: MarkDiffDto | null): { assembly: string[]; part: string[]; assemblySummary: string; partSummary: string } {
  if (!d) return { assembly: [], part: [], assemblySummary: '', partSummary: '' }
  return {
    // folded line names the fields that changed, e.g. "W · kg/ชุด · area/ชุด"
    assemblySummary: d.fields.map(c => MARK_FIELD_LABEL[c.field] ?? c.field).join(' · '),
    assembly: d.fields.map(c => `${MARK_FIELD_LABEL[c.field] ?? c.field} ${showValue(c.old)} → ${showValue(c.new)}`),
    part: [
      ...d.parts_added.map(p => `เพิ่ม part ${p.part_mark}`),
      ...d.parts_removed.map(p => `ลบ part ${p.part_mark}`),
      ...d.parts_changed.map(p => `part ${p.part_mark}: ${p.changes.map(c => `${PART_FIELD_LABEL[c.field] ?? c.field} ${showValue(c.old)} → ${showValue(c.new)}`).join(', ')}`),
    ],
    partSummary: [d.parts_added.length && `เพิ่ม ${d.parts_added.length}`, d.parts_removed.length && `ลบ ${d.parts_removed.length}`, d.parts_changed.length && `เปลี่ยน ${d.parts_changed.length}`].filter(Boolean).join(' · '),
  }
}

/** The review table's "ผล" cell. */
export function rowResult(r: RevReviewRowDto, hasDn: boolean): string {
  if (r.warning === 'CHANGED_NO_REV_UP') {
    if (r.in_dn) return '⚠ ข้อมูลเปลี่ยน แต่ Dispatch Note ไม่ได้ขึ้น rev — ตรวจ rev ใหม่'
    return hasDn ? '⚠ ข้อมูลเปลี่ยน แต่ไม่มีใน Dispatch Note — ตรวจ rev ใหม่' : '⚠ ข้อมูลเปลี่ยน — ตรวจ rev ใหม่'
  }
  if (r.warning === 'REV_UP_NO_CHANGE') return '⚠ rev ขึ้นแต่ข้อมูลไม่เปลี่ยน'
  if (r.warning === 'DN_REV_LOWER') return `⚠ Dispatch Note บอก rev ${r.dn_rev} ต่ำกว่า rev ปัจจุบัน`
  if (r.kind === 'added') return 'mark ใหม่'
  if (r.kind === 'removed') return 'ถูกลบออกจาก BOM'
  return r.kind === 'changed' ? 'ข้อมูลเปลี่ยน' : 'ไม่เปลี่ยน'
}

/** Second ⚠ line: DN STATUS cancelled while the mark is still in the Tekla lists. The lists win —
 *  a real cancel is fixed in Tekla, never by deleting here (Tao 2026-10-27). */
export const cancelledNote = (r: RevReviewRowDto): string | null =>
  r.dn_cancelled_in_files ? '⚠ Dispatch Note บอกว่ายกเลิก แต่ยังมีในไฟล์ Tekla — ถ้ายกเลิกจริง ให้ลบใน Tekla แล้วอัปโหลดใหม่' : null

/** Rename hint line (server pairs a new and a removed mark that look like one piece). Pairing itself stays after save. */
export function renameNote(r: RevReviewRowDto): string | null {
  if (!r.rename_hint) return null
  if (r.kind === 'added') return `อาจเปลี่ยน mark จาก ${r.rename_hint}`
  return r.kind === 'removed' ? `อาจเปลี่ยนเป็น ${r.rename_hint}` : null
}

/** Review order: a hinted removed row moves right under its new mark; everything else keeps its order. */
export function orderReviewRows<T extends Pick<RevReviewRowDto, 'mark' | 'kind' | 'rename_hint'>>(rows: T[]): T[] {
  const moved = new Map(rows.filter(r => r.kind === 'removed' && r.rename_hint).map(r => [r.rename_hint!, r]))
  const out: T[] = []
  for (const r of rows) {
    if (r.kind === 'removed' && r.rename_hint && rows.some(a => a.kind === 'added' && a.mark === r.rename_hint)) continue
    out.push(r)
    const m = r.kind === 'added' ? moved.get(r.mark) : undefined
    if (m && m.rename_hint === r.mark) out.push(m)
  }
  return out
}

/** "เดิม 2BR10 ← BR10" under a renamed mark (BOM page); null when it was never renamed. */
export const formerMarksText = (marks: string[] | undefined): string | null => (marks?.length ? `เดิม ${marks.join(' ← ')}` : null)

/** A BOM upload's name everywhere in the UI: "v.2" (Tao 2026-10-27; was "อัปโหลดครั้งที่ n"). */
export const uploadLabel = (n: number | string | null | undefined): string => `v.${n ?? '—'}`

/** Same rules as the server (backend mark-rev.ts finalizeRevs). */
export function revError(r: RevReviewRowDto, text: string): string | null {
  const t = text.trim()
  if (!/^\d+$/.test(t)) return 'ใส่เลข rev'
  const n = Number(t)
  if (n > 999) return 'rev สูงสุด 999'
  if (r.prev_rev != null && n < r.prev_rev) return `ต่ำกว่า Rev เดิม (${r.prev_rev}) ไม่ได้`
  // changed data must raise the rev (WO alerts only on a rev rise)
  if (r.kind === 'changed' && r.prev_rev != null && n <= r.prev_rev) return `ข้อมูลของ mark นี้เปลี่ยน ต้องใส่ rev มากกว่า ${r.prev_rev}`
  return null
}

// ── A missing mark is deleted, renamed or kept — the user says which, before save (2026-11-23, Tao; keep 2026-12-10) ──
/** a Set of marks, or the Map `autoKeptParts` returns */
type MarkSet = { has(mark: string): boolean; keys(): IterableIterator<string> }
export type MissingDecision = 'delete' | 'keep' | { rename: string }

/** Removed marks the uploaded Dispatch Note still lists (not cancelled) — the Assembly List may be an incomplete export. */
export function removedStillInDn(rows: Pick<RevReviewRowDto, 'mark' | 'kind' | 'in_dn' | 'dn_cancelled_in_files'>[]): string[] {
  return rows.filter(r => r.kind === 'removed' && r.in_dn && !r.dn_cancelled_in_files).map(r => r.mark)
}

/** Removed parts a kept assembly uses: kept with it, no question asked. part mark → the kept assemblies that use it. */
export function autoKeptParts(parts: Pick<PartReviewRowDto, 'mark' | 'kind' | 'used_by'>[], assemblyDecisions: Record<string, MissingDecision>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const p of parts) {
    if (p.kind !== 'removed') continue
    const by = (p.used_by ?? []).filter(a => assemblyDecisions[a] === 'keep')
    if (by.length) out.set(p.mark, by)
  }
  return out
}

/** Removed marks with no decision yet — save stays disabled while any are left. `autoKept` rows need none. */
export function missingDecisions(rows: Pick<RevReviewRowDto, 'mark' | 'kind'>[], decisions: Record<string, MissingDecision>, autoKept: MarkSet = new Set()): string[] {
  return rows.filter(r => r.kind === 'removed' && !decisions[r.mark] && !autoKept.has(r.mark)).map(r => r.mark)
}

/** Renames to send; a part kept with its assembly never counts as renamed. */
export function renamesFrom(decisions: Record<string, MissingDecision>, autoKept: MarkSet = new Set()): { from_mark: string; to_mark: string }[] {
  return Object.entries(decisions).flatMap(([from, d]) => (typeof d === 'object' && !autoKept.has(from) ? [{ from_mark: from, to_mark: d.rename }] : []))
}

/** The `keep` field of the upload: marks chosen เก็บไว้, plus the parts that came along with a kept assembly. */
export function keepFrom(assemblyDecisions: Record<string, MissingDecision>, partDecisions: Record<string, MissingDecision>, autoKept: MarkSet = new Set()): KeepChoice {
  const kept = (d: Record<string, MissingDecision>) => Object.entries(d).filter(([, v]) => v === 'keep').map(([m]) => m)
  return { assemblies: kept(assemblyDecisions), parts: [...new Set([...kept(partDecisions).filter(m => !autoKept.has(m)), ...autoKept.keys()])] }
}
