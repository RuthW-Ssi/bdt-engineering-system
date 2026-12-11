import type { PlateNestPlate } from '../../api/cutting-plan-plate-test'
import type { PlateLeftover } from './plateRemnant'

// CPP-ST-031: how ONE nested plate splits into Parts, Remnants (reusable), Scrap and Loss, in m². Same four words as the
// Plate tab (PlanSummary). Parts + Remnants + Scrap + Loss = the plate area.
//   Parts    = net part area (outline less holes and inner cut-outs), netAreaM2 of the nest result
//   Remnants = kept remnants by the browser rule (plateRemnant.ts)
//   Loss     = total cut length x kerf: part cut lengths (every piece) plus the remnant cut lines, at most the plate left after Parts and Remnants
//   Scrap    = plate area - Parts - Remnants - Loss (never below 0; Loss is limited so the four always add up)
export interface PlateSplit {
  partsM2: number
  /** null when the remnants were not worked out or a mark has no cut length: Remnants, Scrap and Loss are not shown then */
  rest: { remnantsM2: number; scrapM2: number; lossM2: number; remnantCount: number } | null
}

const len = (c: { a: { x: number; y: number }; b: { x: number; y: number } }) => Math.hypot(c.b.x - c.a.x, c.b.y - c.a.y)

/** cutMm: part cut length per piece (mm) by mark key, from the parse reply. keyOf: the mark key rule of the page. */
export function plateSplit(plate: PlateNestPlate, kerfMm: number, leftover: PlateLeftover | null, cutMm: ((mark: string) => number | undefined) | undefined): PlateSplit {
  const partsM2 = plate.netAreaM2
  if (!leftover || !cutMm) return { partsM2, rest: null }
  let cut = 0
  for (const m of plate.marks) {
    const one = cutMm(m.mark)
    if (one == null || !Number.isFinite(one)) return { partsM2, rest: null }
    cut += one * m.pcs
  }
  for (const l of leftover.cuts) cut += len(l)
  // audit 2026-12-09: the four parts must add up to the plate. The cut length x kerf can be more than the plate left after Parts and
  // Remnants (many small parts: the kerf of neighbouring contours is counted twice, and the part outline already sits inside the plate).
  // Loss is then limited to what is left, and Scrap is 0; before this, Scrap was clamped to 0 and the sum went above the plate.
  const room = Math.max(0, plate.plateAreaM2 - partsM2 - leftover.remnantAreaM2)
  const lossM2 = Math.min((cut * kerfMm) / 1e6, room)
  const scrapM2 = room - lossM2
  return { partsM2, rest: { remnantsM2: leftover.remnantAreaM2, scrapM2, lossM2, remnantCount: leftover.remnants.length } }
}

// CPP-ST-031: the ⓘ texts and token colours of the split, shared by the result card and the plate view
export const SPLIT_TIPS = {
  parts: 'Net part area: outline less holes and cut-outs.',
  remnants: 'Leftover kept for stock: at least Min short side × Min long side, and Remnant gap + kerf from every part. Not counted in % used.',
  scrap: 'Plate area less parts, remnants and loss: thrown away.',
  loss: 'Steel the torch burns away: cut length × kerf, parts and remnant cut lines. Never more than the plate area left after parts and remnants.',
  steel: 'Plate area minus kept remnants (≥ 0.4 m², ≥ 106 × 1,000 mm)',
}
// swatches of the split (token colours); parts and remnants match the 2D view fills
export const SPLIT_COLORS = { parts: 'steel-600', remnants: 'green-600', scrap: 'chrome-200', loss: 'molten-400', steel: 'chrome-600' } as const
