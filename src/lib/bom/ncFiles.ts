// NC file list helpers shared by Upload BOM and Update BOM (2026-12-10, wiki features/bom-nc-later-plan)

/** Add dropped files to the list: one file per name, a later file with the same name replaces the earlier one. */
export function addNcFiles(prev: File[], accepted: File[]): File[] {
  const byName = new Map(prev.map(f => [f.name, f]))
  for (const f of accepted) byName.set(f.name, f)
  return [...byName.values()]
}

/** BDT-D-03: the server blocks NC files whose mark is not in the Part List and lists them. */
export function ncNoPartOf(err: unknown): { message: string; files: string[] } | null {
  const data = (err as { response?: { data?: { code?: string; message?: unknown; files?: unknown } } })?.response?.data
  if (data?.code !== 'NC_NO_PART' || !Array.isArray(data.files)) return null
  return { message: String(data.message ?? ''), files: data.files.map(String) }
}

const FIELD_LABEL: Record<string, string> = { qty: 'qty', grade: 'grade', profile: 'profile', length_mm: 'length', weight_kg: 'weight' }
const show = (v: string | number | null) => (v == null || v === '' ? '–' : String(v))

/** One change of the NC fill, e.g. `qty 4 → 6`. */
export function ncChangeText(c: { field: string; old: string | number | null; new: string | number | null }): string {
  return `${FIELD_LABEL[c.field] ?? c.field} ${show(c.old)} → ${show(c.new)}`
}
