import type { Prisma } from '@prisma/client'
import { ASM_FIELDS, ASM_SELECT, asmValues, valueText, type AsmValues } from '../manufacturing-orders/preshop/asm-fields'

// One assembly row vs the row that replaced it (2026-11-26, MO follows the
// BOM — wiki features/mo-bom-sync-plan.md, decision 12). Pure except
// loadAsmSnapshot. Labels are the ones src/lib/moHistory.ts parses
// (ASM_FIELD for the mark, PART_FIELD keys + "ชื่อ" for parts), so History
// written from a diff reads like the existing MO switch.

/** One part per set, field names as MO History's partText takes them. */
export interface PartSnap { part_mark: string; profile: string; grade: string; length_mm: number; qty: number; unit_weight_kg: number }
export interface AsmSnapshot extends AsmValues { id: number; dispatch_id: number; mark: string; qty: number; rev: number; parts: PartSnap[] }
export type FieldChange = { field: string; from: string; to: string }
export type PartChange = { action: 'add' | 'remove' | 'change'; part_mark: string; changes: FieldChange[]; part?: PartSnap }
export interface AssemblyDiff { identical: boolean; renamed: boolean; fields: FieldChange[]; parts: PartChange[] }

/** "p1 H300x300 SS400 L6000 ×1/ชุด 564 kg/ชิ้น" — the MO History part format. */
export const partLineText = (p: PartSnap) =>
  `${p.part_mark} ${p.profile}${p.grade ? ` ${p.grade}` : ''} L${p.length_mm} ×${p.qty}/ชุด ${p.unit_weight_kg} kg/ชิ้น`

const change = (field: string, from: string | number | null, to: string | number | null): FieldChange[] =>
  from === to ? [] : [{ field, from: valueText(from), to: valueText(to) }]
const orNull = (s: string) => s || null

/** `partRenames`: old part mark → its name in the new row (confirmed PART pairs). */
export function diffAssemblies(oldRow: AsmSnapshot, newRow: AsmSnapshot, partRenames: ReadonlyMap<string, string> = new Map()): AssemblyDiff {
  const a = asmValues(oldRow)
  const b = asmValues(newRow)
  const fields: FieldChange[] = [
    ...change('ชื่อ mark', oldRow.mark, newRow.mark),
    ...change('ชุด', oldRow.qty, newRow.qty),
    ...ASM_FIELDS.flatMap(f => change(f.label, a[f.key], b[f.key])),
    ...change('rev', oldRow.rev, newRow.rev),
  ]
  const after = new Map(newRow.parts.map(p => [p.part_mark, p]))
  const taken = new Set<string>()
  const parts: PartChange[] = []
  let partRenamed = false
  for (const p of oldRow.parts) {
    const target = partRenames.get(p.part_mark) ?? p.part_mark
    // a new part another old part already claimed → this one is a remove
    const q = taken.has(target) ? undefined : after.get(target)
    if (!q) { parts.push({ action: 'remove', part_mark: p.part_mark, changes: [] }); continue }
    taken.add(target)
    if (target !== p.part_mark) partRenamed = true
    const changes = [
      ...change('ชื่อ', p.part_mark, target),
      ...change('ต่อชุด', p.qty, q.qty),
      ...change('profile', p.profile, q.profile),
      ...change('grade', orNull(p.grade), orNull(q.grade)),
      ...change('L', p.length_mm, q.length_mm),
      ...change('kg', p.unit_weight_kg, q.unit_weight_kg),
    ]
    if (changes.length) parts.push({ action: 'change', part_mark: p.part_mark, changes })
  }
  for (const q of newRow.parts) if (!taken.has(q.part_mark)) parts.push({ action: 'add', part_mark: q.part_mark, changes: [], part: q })
  return { identical: !fields.length && !parts.length, renamed: oldRow.mark !== newRow.mark || partRenamed, fields, parts }
}

type SnapDb = { bom_assembly: Pick<Prisma.TransactionClient['bom_assembly'], 'findUniqueOrThrow'> }
const n = (v: unknown) => (v == null ? 0 : Number(v))

export async function loadAsmSnapshot(db: SnapDb, assemblyId: number): Promise<AsmSnapshot> {
  const r = await db.bom_assembly.findUniqueOrThrow({
    where: { id: assemblyId },
    select: {
      id: true, dispatch_id: true, assembly_mark: true, qty: true, rev: true, ...ASM_SELECT,
      assembly_parts: { orderBy: { sequence: 'asc' }, select: { qty: true, part: { select: { part_mark: true, profile: true, grade: true, length_mm: true, weight_kg: true } } } },
    },
  })
  return {
    id: r.id, dispatch_id: r.dispatch_id, mark: r.assembly_mark, qty: n(r.qty), rev: r.rev ?? 0, ...asmValues(r),
    parts: r.assembly_parts.map(ap => ({
      part_mark: ap.part.part_mark, profile: ap.part.profile ?? '', grade: ap.part.grade ?? '',
      length_mm: n(ap.part.length_mm), qty: n(ap.qty), unit_weight_kg: n(ap.part.weight_kg),
    })),
  }
}
