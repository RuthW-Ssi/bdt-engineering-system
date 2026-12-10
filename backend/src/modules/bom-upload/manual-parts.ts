import type { BomDocType } from './filename-classifier'
import { mergeNc } from './nc-merge'
import type { NcRead } from './nc-merge'
import type { ParsedBomFile, ParsedPart } from './xlsx-parser.service'

/**
 * Parts the Assembly Part List names but the Part List does not (2026-12-10, features/bom-manual-parts-plan):
 * the upload is blocked until the user enters them by hand. BDT-D-08 (Tao 2026-12-10, b): Length is required on a
 * manual part that has no NC file. One flag — flip it to make Length optional (the dialog has its own copy of this flag:
 * src/lib/bom/manualParts.ts).
 */
export const MANUAL_LENGTH_REQUIRED = true

type SlotName = 'MAIN' | 'ACC'

/** One manual part as the client sends it (the slot is set by the server). */
export interface ManualPartInput {
  part_mark: string
  profile: string
  grade?: string
  length_mm?: number
  weight_kg: number // per piece
  qty: number // total pieces for the zone
  description?: string
}

export interface ManualPartPrefill {
  part_mark: string
  slot: SlotName | null
  profile: string | null
  grade: string | null
  length_mm: number | null
  weight_kg: number | null
  qty: number
  description: string | null
  /** ["DF1 ×2", …] — the assemblies that use it and how many per assembly */
  used_by: string[]
  /** disagreeing Assembly Part List rows, e.g. "profile: PL8x75 / PL10x75" */
  conflicts: string[]
  nc_file: string | null
}

export interface ManualEntry {
  by: { id: number; name: string }
  at: string
  changes: { field: string; old: unknown; new: unknown }[]
}

export interface UploadGaps {
  /** Assembly Part List assemblies not in the Assembly List (Separate: MAIN ∪ ACC) — block, Cancel only */
  unmatchedAssemblyMarks: string[]
  /** Assembly Part List parts nothing covers (Part List ∪ manual ∪ zone parts) — block until entered */
  unmatchedPartMarks: string[]
  /** the same as unmatchedPartMarks but ignoring manual rows — the marks that need a manual row */
  needManual: string[]
  /** manual marks that are not in needManual */
  manualNotNeeded: string[]
  /** manual marks sent more than once */
  duplicates: string[]
}

const uniq = <T>(xs: T[]): T[] => [...new Set(xs)]

/**
 * The one rule behind preview and save. Part List = the file's rows (manual rows carry `manual: true` and are not
 * counted as the file) ∪ manual ∪ zone parts; zone parts (keep feature, rule 2) count only when a Part List file came.
 * No Part List file → every Assembly Part List part needs a manual row.
 */
export function uploadGaps(parsed: Map<BomDocType, ParsedBomFile>, zoneParts: Pick<ParsedPart, 'part_mark'>[], manualMarks: string[]): UploadGaps {
  const assemblyMarks = new Set((parsed.get('ASSEMBLY_LIST')?.assemblies ?? []).map(a => a.assembly_mark))
  const apl = parsed.get('ASSEMBLY_PART_LIST')?.assemblyParts ?? []
  const filePartList = (parsed.get('PART_LIST')?.parts ?? []).filter(p => !p.manual)
  const covered = new Set([...filePartList.map(p => p.part_mark), ...(filePartList.length ? zoneParts.map(p => p.part_mark) : [])])
  const manual = new Set(manualMarks)
  const needManual = uniq(apl.filter(j => !covered.has(j.part_mark)).map(j => j.part_mark))
  const need = new Set(needManual)
  return {
    unmatchedAssemblyMarks: uniq(apl.filter(j => !assemblyMarks.has(j.assembly_mark)).map(j => j.assembly_mark)),
    unmatchedPartMarks: needManual.filter(m => !manual.has(m)),
    needManual,
    manualNotNeeded: uniq(manualMarks.filter(m => !need.has(m))),
    duplicates: uniq(manualMarks.filter((m, i) => manualMarks.indexOf(m) !== i)),
  }
}

const num = (v: unknown): number | null => (v == null || v === '' ? null : Number(v))
const str = (v: unknown): string | null => { const s = v == null ? '' : String(v).trim(); return s ? s : null }

/** Distinct values of one field over the Assembly Part List rows; the first one wins, the rest are a conflict. */
function pick<T>(values: (T | undefined)[], label: string, conflicts: string[]): T | null {
  const seen = uniq(values.filter((v): v is T => v !== undefined && v !== null && String(v).trim() !== ''))
  if (seen.length > 1) conflicts.push(`${label}: ${seen.join(' / ')}`)
  return seen[0] ?? null
}

/**
 * One prefill row per mark that needs a manual row, in Assembly Part List order.
 * qty = Σ (Assembly List qty, missing → 1) × (row qty, missing → 1). profile / grade / weight: first row with a value.
 * An NC file for the mark goes through mergeNc, so qty, grade and length come from NC (BDT-D-03).
 * `slotOf`: the slot of each mark (Separate, same rule as a shared Part List); absent → null (Combined).
 */
export function manualPrefill(
  parsed: Map<BomDocType, ParsedBomFile>, needManual: string[], reads: Map<string, NcRead>, slotOf: Map<string, SlotName | null> = new Map(),
): ManualPartPrefill[] {
  const asmQty = new Map<string, number>()
  for (const a of parsed.get('ASSEMBLY_LIST')?.assemblies ?? []) if (!asmQty.has(a.assembly_mark)) asmQty.set(a.assembly_mark, a.qty ?? 1)
  const apl = parsed.get('ASSEMBLY_PART_LIST')?.assemblyParts ?? []
  return needManual.map(mark => {
    const rows = apl.filter(j => j.part_mark === mark)
    const conflicts: string[] = []
    const profile = pick(rows.map(r => r.profile), 'profile', conflicts)
    const grade = pick(rows.map(r => r.grade), 'grade', conflicts)
    const weight = pick(rows.map(r => r.weight_kg), 'weight', conflicts)
    const perAsm = new Map<string, number>()
    let qty = 0
    for (const r of rows) {
      qty += (asmQty.get(r.assembly_mark) ?? 1) * (r.qty ?? 1)
      perAsm.set(r.assembly_mark, (perAsm.get(r.assembly_mark) ?? 0) + (r.qty ?? 1))
    }
    let out = { profile, grade, qty: Math.round(qty * 1000) / 1000, length_mm: null as number | null, weight_kg: weight }
    const nc = reads.get(mark)
    if (nc) {
      const m = mergeNc({ profile: profile ?? undefined, grade: grade ?? undefined, qty: out.qty, length_mm: undefined as number | undefined, weight_kg: weight ?? undefined }, nc.nc)
      out = { profile: m.profile ?? null, grade: m.grade ?? null, qty: m.qty ?? out.qty, length_mm: m.length_mm ?? null, weight_kg: m.weight_kg ?? null }
    }
    return {
      part_mark: mark, slot: slotOf.get(mark) ?? null, ...out, description: null,
      used_by: [...perAsm].map(([a, q]) => `${a} ×${q}`), conflicts, nc_file: nc?.file ?? null,
    }
  })
}

/** Manual rows that break a rule the DTO cannot see: Length is required without an NC file (BDT-D-08 flag). */
export function manualMissingLength(rows: ManualPartInput[], ncMarks: Set<string>, required = MANUAL_LENGTH_REQUIRED): string[] {
  return required ? rows.filter(r => r.length_mm == null && !ncMarks.has(r.part_mark)).map(r => r.part_mark) : []
}

/** The manual rows as Part List rows (every downstream step treats them like file rows). */
export function manualToParts(rows: ManualPartInput[], slotOf: Map<string, SlotName | null> = new Map()): ParsedPart[] {
  return rows.map(r => ({
    part_mark: r.part_mark, description: str(r.description) ?? undefined, profile: r.profile.trim(), grade: str(r.grade) ?? undefined,
    qty: r.qty, length_mm: r.length_mm ?? undefined, weight_kg: r.weight_kg, slot: slotOf.get(r.part_mark) ?? null, manual: true,
  }))
}

const FIELDS = ['profile', 'grade', 'length_mm', 'weight_kg', 'qty', 'description'] as const

/**
 * `bom_part.attributes.manual_entry` of each manual mark: who and when, plus what the user changed against the server's
 * own prefill (never the client's). Fields an NC file owns (qty, grade, length) are not the user's to change — not listed.
 */
export function manualEntryAttrs(rows: ManualPartInput[], prefill: ManualPartPrefill[], by: { id: number; name: string }, at: string): Map<string, ManualEntry> {
  const base = new Map(prefill.map(p => [p.part_mark, p]))
  const out = new Map<string, ManualEntry>()
  for (const r of rows) {
    const p = base.get(r.part_mark)
    const changes: ManualEntry['changes'] = []
    for (const f of FIELDS) {
      if (p?.nc_file && (f === 'qty' || f === 'grade' || f === 'length_mm')) continue
      const isNum = f === 'length_mm' || f === 'weight_kg' || f === 'qty'
      const now = isNum ? num(r[f]) : str(r[f])
      const was = isNum ? num(p?.[f]) : str(p?.[f])
      if (now !== was) changes.push({ field: f, old: was, new: now })
    }
    out.set(r.part_mark, { by, at, changes })
  }
  return out
}
