// CAP-* std values from the rate register (cost_rate), plan §3.7 / CP-05. Pure: the service loads the rows.
// Matching is on rate_type + product_type + process (rate_code is only a label; its 20-char limit forces short codes).
import { CapRate, PRODUCT_TYPES, STAGE_PROFILES, findRate, shareRate, stageHasShares } from './capacity-calc'

export const CAP_PREFIX = 'CAP-'

export interface RateRow {
  id?: number
  rate_code: string
  version: number
  product_type: string
  process: string
  rate_type: string
  uom: string
  value: unknown // Prisma Decimal
  basis: string
  source_ref: string | null
  status: string
  effective_from: Date
  effective_to: Date | null
}

const day = (d: Date) => d.toISOString().slice(0, 10)

// Rates in effect on `asOf`: APPROVED from ≤ asOf, or RETIRED with an end date covering asOf (a RETIRED row without an
// end date is a draft that never took effect). Highest version per code wins.
export function effectiveRates(rows: RateRow[], asOf: Date): CapRate[] {
  const d = day(asOf)
  const best = new Map<string, RateRow>()
  for (const r of rows) {
    if (!r.rate_code.startsWith(CAP_PREFIX) || day(r.effective_from) > d) continue
    const ok = r.status === 'APPROVED' || (r.status === 'RETIRED' && r.effective_to != null && day(r.effective_to) >= d)
    if (!ok) continue
    const cur = best.get(r.rate_code)
    if (!cur || r.version > cur.version) best.set(r.rate_code, r)
  }
  return [...best.values()]
    .sort((a, b) => a.rate_code.localeCompare(b.rate_code))
    .map(r => ({
      rate_code: r.rate_code, version: r.version, product_type: r.product_type, process: r.process, rate_type: r.rate_type,
      uom: r.uom, value: Number(r.value), basis: r.basis, source_ref: r.source_ref, effective_from: day(r.effective_from),
    }))
}

export interface MissingRate { rate_type: string; product_type: string; process: string }

// What the module expects to find. A stage with no share rate at all (paint today) only reports that it has none.
export function missingRates(rates: CapRate[], stageCodes: string[]): MissingRate[] {
  const out: MissingRate[] = []
  const need = (rate_type: string, process: string, product_type = 'ALL') => {
    if (!findRate(rates, rate_type, process, product_type)) out.push({ rate_type, product_type, process })
  }
  need('HOURS_PER_SHIFT', 'ALL'); need('WORK_DAYS', 'ALL')
  for (const s of stageCodes) {
    if (!stageHasShares(rates, s)) { out.push({ rate_type: 'STAGE_SHARE', product_type: '*', process: s }); continue }
    for (const p of STAGE_PROFILES) if (!shareRate(rates, p, s)) out.push({ rate_type: 'STAGE_SHARE', product_type: p, process: s })
    if (!findRate(rates, 'MAX_CAPACITY', s) && !findRate(rates, 'THROUGHPUT', s)) out.push({ rate_type: 'THROUGHPUT|MAX_CAPACITY', product_type: 'ALL', process: s })
  }
  for (const t of PRODUCT_TYPES) need('THB_PER_TON', 'ALL', t)
  return out
}

export interface PrefillRow {
  stage_id: number
  period: 'ALL'
  method: 'RATE' | 'DIRECT'
  rate_kg_h: number | null
  machines: number | null
  shifts: number | null
  hours_per_shift: number | null
  work_days: number | null
  utilization: number | null
  direct_ton: number | null
  basis: string
  source_ref: string
}
const tag = (r: CapRate) => `${r.rate_code} v${r.version}`

// Capacity rows built from approved rates, 1 shift. MAX_CAPACITY → DIRECT; else THROUGHPUT × hours × days × machines ×
// utilization (machines / utilization rates optional: a missing one is left null, so capacity stays unknown until set).
export function prefillCapacity(stages: Array<{ id: number; code: string }>, rates: CapRate[]): PrefillRow[] {
  const hrs = findRate(rates, 'HOURS_PER_SHIFT', 'ALL')
  const days = findRate(rates, 'WORK_DAYS', 'ALL')
  const rows: PrefillRow[] = []
  for (const s of stages) {
    const max = findRate(rates, 'MAX_CAPACITY', s.code)
    if (max) {
      rows.push({
        stage_id: s.id, period: 'ALL', method: 'DIRECT', rate_kg_h: null, machines: null, shifts: null, hours_per_shift: null,
        work_days: null, utilization: null, direct_ton: max.value, basis: max.basis, source_ref: tag(max),
      })
      continue
    }
    const thr = findRate(rates, 'THROUGHPUT', s.code)
    if (!thr) continue
    const mch = findRate(rates, 'MACHINES', s.code)
    const utl = findRate(rates, 'UTILIZATION', s.code)
    rows.push({
      stage_id: s.id, period: 'ALL', method: 'RATE', rate_kg_h: thr.value, machines: mch?.value ?? null, shifts: 1,
      hours_per_shift: hrs?.value ?? null, work_days: days?.value ?? null, utilization: utl?.value ?? null, direct_ton: null,
      // weakest basis wins: one ASSUMPTION factor makes the row an assumption
      basis: [thr, mch, utl, hrs, days].some(r => r?.basis === 'ASSUMPTION') ? 'ASSUMPTION' : thr.basis,
      source_ref: [thr, mch, utl, hrs, days].filter(Boolean).map(r => tag(r as CapRate)).join(', ').slice(0, 255),
    })
  }
  return rows
}
