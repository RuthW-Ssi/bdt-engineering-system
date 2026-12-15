// Customers never see weights or any dates/schedule data (2026-09-30 decision, see wiki
// features/customer-user-scope). Stripped by key name, recursively, from every response
// served to a customer — so new fields following the same naming are hidden by default.
// Case-sensitive on purpose: `Date$` must not match "update"/"can_update".
const HIDDEN_KEY =
  /[Ww]eight|(^|_)dates?($|_)|Date$|_at$|[a-z]At$|^target_|^window_|_breakdown$|^schedule_progress$|_days$|^kg_over$|^kg_over_count$|^held_kg$|^held_by_stage$|^phase:\d+:(plan|actual)$/

export function isHiddenCustomerKey(key: string): boolean {
  return HIDDEN_KEY.test(key)
}

// Progress stages (2026-12-14): a phase's plan / actual dates travel as `phase:<id>:plan|actual` (hidden above,
// like the old date fields). A kg stage value (`stage:<id>`, e.g. kg of material paid) is a weight, but its key
// doesn't say so — the caller passes those keys in `extraHidden`. pct / pcs / status stage values stay visible,
// as loaded / erected pcs and the payment status were.
export function stripCustomerFields<T>(value: T, extraHidden?: ReadonlySet<string>): T {
  if (Array.isArray(value)) return value.map(v => stripCustomerFields(v, extraHidden)) as T
  if (value === null || typeof value !== 'object' || value instanceof Date) return value
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!isHiddenCustomerKey(k) && !extraHidden?.has(k)) out[k] = stripCustomerFields(v, extraHidden)
  }
  return out as T
}
