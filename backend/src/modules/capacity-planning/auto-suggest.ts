// Capacity Planning — auto-suggest (plan §4.5), pure. Fills in-house by priority until a stage's monthly capacity is
// used, the rest goes out (vendor left unassigned). Deterministic: same input → same rows.
import { CalcDecision, CalcLine, CalcResult, pickPeriod } from './capacity-calc'

export const PRIORITY_RULES = ['GP_DESC', 'THBT_DESC', 'MANUAL'] as const

export interface SuggestOptions {
  stage_ids?: number[] // default: every stage that has capacity
  keep_manual: boolean
  priority_rule: string
}
export interface SuggestRow { line_id: number; stage_id: number; period: string; inhouse_pct: number; vendor_id: null; origin: 'AUTO' }

const desc = (a: number | null, b: number | null) => (b ?? -Infinity) - (a ?? -Infinity)

// §4.5 step 1: rank asc (nulls last) → FIRM before TARGET → rule → line_no
export function orderLines(lines: CalcLine[], calc: CalcResult, rule: string): CalcLine[] {
  const thbt = new Map(calc.lines.map(l => [l.id, l.thb_per_ton]))
  return [...lines].sort((a, b) =>
    (a.priority_rank ?? Infinity) - (b.priority_rank ?? Infinity) ||
    (a.firmness === 'FIRM' ? 0 : 1) - (b.firmness === 'FIRM' ? 0 : 1) ||
    (rule === 'GP_DESC' ? desc(a.gp_pct, b.gp_pct) || desc(thbt.get(a.id) ?? null, thbt.get(b.id) ?? null) : 0) ||
    (rule === 'THBT_DESC' ? desc(thbt.get(a.id) ?? null, thbt.get(b.id) ?? null) : 0) ||
    a.line_no - b.line_no)
}

// Percent is floored to 4 decimals (column DECIMAL(7,4)) so the stored row never plans above capacity.
const floorPct = (take: number, load: number) => (take >= load ? 100 : Math.floor(take / load * 1e6) / 1e4)

export function autoSuggest(lines: CalcLine[], calc: CalcResult, decisions: CalcDecision[], opt: SuggestOptions) {
  const stages = calc.stages.filter(s =>
    opt.stage_ids ? opt.stage_ids.includes(s.stage_id) : Object.values(s.months).some(m => m.capacity != null))
  const manual = decisions.filter(d => d.origin === 'MANUAL')
  const manualPairs = new Set(opt.keep_manual ? manual.map(d => `${d.line_id}:${d.stage_id}`) : [])
  const ordered = orderLines(lines, calc, opt.priority_rule)
  const byId = new Map(calc.lines.map(l => [l.id, l]))
  const rows: SuggestRow[] = []

  for (const s of stages) {
    for (const m of calc.months) {
      const cap = s.months[m].capacity
      if (cap == null) continue
      let remaining = cap
      // step 2: manual pairs keep their own in-house load first and are not touched
      for (const l of ordered) {
        if (!manualPairs.has(`${l.id}:${s.stage_id}`)) continue
        const load = byId.get(l.id)?.stages[s.code]?.months[m]?.load ?? 0
        const d = pickPeriod(manual.filter(x => x.line_id === l.id && x.stage_id === s.stage_id), m)
        remaining -= load * (d ? d.inhouse_pct : 100) / 100
      }
      // step 3: walk the ordered lines
      for (const l of ordered) {
        if (manualPairs.has(`${l.id}:${s.stage_id}`)) continue
        const load = byId.get(l.id)?.stages[s.code]?.months[m]?.load ?? 0
        if (!(load > 0)) continue
        const pct = floorPct(Math.max(0, Math.min(load, remaining)), load)
        remaining -= load * pct / 100
        rows.push({ line_id: l.id, stage_id: s.stage_id, period: m, inhouse_pct: pct, vendor_id: null, origin: 'AUTO' })
      }
    }
  }
  // step 4 (caller): delete AUTO rows (and MANUAL rows too when !keep_manual) of these stages, insert `rows`
  return { stage_ids: stages.map(s => s.stage_id), rows }
}

// Decisions as they will be after applying the suggestion (used for dry-run totals and by the service).
export function mergeSuggestion(decisions: CalcDecision[], res: { stage_ids: number[]; rows: SuggestRow[] }, keepManual: boolean): CalcDecision[] {
  const kept = decisions.filter(d => !res.stage_ids.includes(d.stage_id) || (keepManual && d.origin === 'MANUAL'))
  return [...kept, ...res.rows]
}
