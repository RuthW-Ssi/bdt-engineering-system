// Money fields of capacity planning (plan §5, R1-11): only for callers who also hold costs:view. One helper, applied to
// every response (including snapshot, compare and history).
export const MONEY_KEYS = ['value_mb_total', 'value_mb_plan', 'gp_pct', 'monthly_revenue', 'thb_per_ton', 'file_thb_per_ton', 'carried_mb'] as const
const MONEY = new Set<string>(MONEY_KEYS)

export function stripMoney<T>(v: T): T {
  if (Array.isArray(v)) return v.map(stripMoney) as T
  if (v == null || typeof v !== 'object' || v instanceof Date) return v
  const o = v as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [k, x] of Object.entries(o)) if (!MONEY.has(k)) out[k] = stripMoney(x)
  if (o.rate_type === 'THB_PER_TON' && 'value' in out) out.value = null // THB/t rate row
  // change-log rows: field "<object id>.<column>"
  if (typeof o.field === 'string' && MONEY.has(o.field.split('.').pop()!)) { out.old_value = null; out.new_value = null }
  return out as T
}

// Rounding happens only here, at the API edge (3 decimals).
export function round3<T>(v: T): T {
  if (typeof v === 'number') return (Number.isFinite(v) ? Math.round(v * 1000) / 1000 : v) as T
  if (Array.isArray(v)) return v.map(round3) as T
  if (v == null || typeof v !== 'object' || v instanceof Date) return v
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, round3(x)])) as T
}
