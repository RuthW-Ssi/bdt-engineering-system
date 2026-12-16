import { round2 } from './cost-rollup'

// Level 2 draft: THB/kg per month and spreading a project's actual cost over
// lots by produced weight. Which process counts as "produced" is a UAT
// decision, so it is a parameter (default: Fit up & Weld = assembly done).

export interface OutputLine { period: string; lot: string; process: string; pcs: number; kg: number }
export const DEFAULT_BASIS = 'fit up'

/** Lower-cased basis key: explicit `basis`, else Fit up & Weld, else (no fit-up line) the heaviest process. */
export function basisOf(lines: OutputLine[], basis?: string): string {
  const key = (basis ?? '').trim().toLowerCase()
  if (key) return key
  // A project without Fit up & Weld (e.g. cut-only) falls back to its heaviest process.
  if (!lines.length || lines.some(l => l.process.toLowerCase().includes(DEFAULT_BASIS))) return DEFAULT_BASIS
  const kg = new Map<string, number>()
  for (const l of lines) kg.set(l.process, (kg.get(l.process) ?? 0) + l.kg)
  return [...kg].sort((a, b) => b[1] - a[1])[0][0].toLowerCase()
}

export function allocateByOutput(lines: OutputLine[], actualByPeriod: { period: string; actual: number }[], basis?: string) {
  const processes = [...new Set(lines.map(l => l.process))].sort()
  const key = basisOf(lines, basis)
  const isBasis = (p: string) => p.toLowerCase().includes(key)
  const actual = new Map(actualByPeriod.map(a => [a.period, a.actual]))
  const periods = [...new Set([...actual.keys(), ...lines.map(l => l.period)])].sort()

  const byPeriod = periods.map(period => {
    const own = lines.filter(l => l.period === period)
    const kgByProcess: Record<string, number> = {}
    for (const l of own) kgByProcess[l.process] = round2((kgByProcess[l.process] ?? 0) + l.kg)
    const basisKg = round2(own.filter(l => isBasis(l.process)).reduce((s, l) => s + l.kg, 0))
    const cost = actual.get(period) ?? 0
    return { period, actual: cost, kg_by_process: kgByProcess, basis_kg: basisKg, thb_per_kg: basisKg > 0 && cost ? round2(cost / basisKg) : null }
  })

  const lots = new Map<string, { lot: string; basis_kg: number; allocated: number }>()
  let unallocated = 0
  for (const p of byPeriod) {
    if (!p.actual) continue
    if (p.basis_kg <= 0) { unallocated += p.actual; continue }
    for (const l of lines.filter(x => x.period === p.period && isBasis(x.process))) {
      const name = l.lot || '(ไม่ระบุ lot)'
      const row = lots.get(name) ?? { lot: name, basis_kg: 0, allocated: 0 }
      row.basis_kg += l.kg
      row.allocated += (l.kg / p.basis_kg) * p.actual
      lots.set(name, row)
    }
  }
  // Overall THB/kg only over months that have both cost and basis weight.
  const matched = byPeriod.filter(p => p.actual && p.basis_kg > 0)
  const matchedKg = matched.reduce((s, p) => s + p.basis_kg, 0)
  const matchedCost = matched.reduce((s, p) => s + p.actual, 0)
  return {
    basis: key,
    processes,
    by_period: byPeriod,
    by_lot: [...lots.values()]
      .map(l => ({ lot: l.lot, basis_kg: round2(l.basis_kg), allocated: round2(l.allocated) }))
      .sort((a, b) => b.allocated - a.allocated),
    unallocated: round2(unallocated),
    total_basis_kg: round2(byPeriod.reduce((s, p) => s + p.basis_kg, 0)),
    thb_per_kg: matchedKg > 0 ? round2(matchedCost / matchedKg) : null,
  }
}
