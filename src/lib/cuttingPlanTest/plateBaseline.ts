import type { PlateBaseline, PlateNestResult } from '../../api/cutting-plan-plate-test'

// CP-Plate-Test (CPP-ST-006, CPP-D-67 a): our % nesting on the legacy basis of the uploaded nesting_percent:
// net part area ÷ (plate area − area of the remnants kept on that plate) × 100. No kept remnant = the whole plate.
// Remnants = plate.leftover (the existing remnant rule); usedLengthMm is not used here. Pure, no rounding.
const base = (p: PlateNestResult['plates'][number]) => (p.widthMm * p.lengthMm) / 1e6 - (p.leftover?.remnantAreaM2 ?? 0)

export function usedPct(r: PlateNestResult): { group: number | null; plates: { no: number; pct: number | null }[] } {
  let net = 0
  let den = 0
  const plates = r.plates.map(p => {
    const b = base(p)
    net += p.netAreaM2 * p.repeat
    den += b * p.repeat
    return { no: p.no, pct: b > 0 ? (p.netAreaM2 / b) * 100 : null }
  })
  return { group: r.plates.length > 0 && den > 0 ? (net / den) * 100 : null, plates }
}

/** Exact grade string and === thickness; a group with no grade has no baseline. */
export function baselineFor(list: PlateBaseline[], grade: string | null, thicknessMm: number): PlateBaseline | null {
  if (grade == null) return null
  return list.find(b => b.grade === grade && b.thicknessMm === thicknessMm) ?? null
}
