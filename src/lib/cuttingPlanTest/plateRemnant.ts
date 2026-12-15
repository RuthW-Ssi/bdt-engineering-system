// CP-Plate-Test remnants and scrap-of-cut lines (CPP-ST-012 + ST-014, REQ-009; 2026-12-02). Types and text only.
// CPP-ST-033: the maths moved to the backend (backend/src/modules/cutting-plan-plate-test/plate-remnant.ts), so the nester
// scores off-cut with the SAME rule. The page sends the rule with every nest request and reads `plate.leftover`.
//
// Rules in force:
// - CPP-D-08 b: one strip outside the nest extent, then empty rectangles inside the nest extent. % used is not changed.
// - CPP-D-10 b: Remnant gap, Min short side, Min long side are inputs; legacy defaults 18 / 106 / 1,000 mm.
// - CPP-D-26 a: the cut lines only cut remnants off the plate; throw-away scrap is not cut into small pieces.
// - CPP-D-27 a: a remnant is a rectangle or a trapezoid; the slanted edge may take any angle that follows the last parts.
// - Clearance from every part box to a remnant edge (= the cut line) = Remnant gap + kerf (same spirit as CPP-D-19 b).
// - Remnants reach the plate edge (the edge margin band goes with them).
// - CPP-D-32 b: of the ways to cut a plate, the one with the biggest single remnant piece wins (not the most total area);
//   further remnants are kept only where they do not reduce that piece.
// - CPP-D-33 a: two remnants are a kerf apart (they are cut apart for real); no shared edge with zero gap.
//
// Frame: as ST-004 (origin lower-left, x along the length L, y along the width W, mm). Checks are on part boxes, so a real
// outline is at least as far from a remnant as shown. The true-shape story must move this to polygons.

export interface RemnantRule { gapMm: number; minShortMm: number; minLongMm: number; slantMm: number; minAreaM2: number }
export const LEGACY_REMNANT: RemnantRule = { gapMm: 18, minShortMm: 106, minLongMm: 1000, slantMm: 10, minAreaM2: 0.4 } // CPP-ST-058 (CPP-D-108): 0.4 m² = the smallest legacy remnants
/** Steel plate weight per m² for each mm of thickness (7,850 kg/m³), the NC1 unit weight rule. */
export const KG_PER_M2_PER_MM = 7.85

export type P = { x: number; y: number }
export interface Remnant {
  no: number // R1, R2 … on this plate: the strip first, then inside rectangles biggest first
  kind: 'strip' | 'inside'
  shape: 'rectangle' | 'trapezoid'
  pts: P[] // counter-clockwise, plate frame
  widthMm: number; lengthMm: number // bounding size, width <= length
  sidesMm: [number, number] | null // trapezoid only: its two parallel sides, short first
  acrossMm: number | null // trapezoid only: distance between the parallel sides
  areaM2: number; weightKg: number
}
export interface CutLine { a: P; b: P; remnant: number }
export interface PlateLeftover {
  remnants: Remnant[]
  cuts: CutLine[] // scrap-of-cut lines: remnant edges that are not the plate edge, each cut once
  remnantAreaM2: number; remnantKg: number // for ONE plate
  scrapAreaM2: number; scrapKg: number // plate - parts (net) - remnants, ONE plate
  kgPerM2: number
  cutMm: number // total length of the cut lines, ONE plate
}

// CPP-D-31 b: default slant tolerance in Run settings (10 mm); the rule's slantMm is the input
export const SLANT_MIN_MM = 10

const mm = (v: number) => Math.round(v).toLocaleString('en-US')
/** One remnant's size in mm: width × length, or a trapezoid's two parallel sides × the distance between them. */
export const remnantText = (r: Remnant) => (r.shape === 'trapezoid' && r.sidesMm && r.acrossMm != null
  ? `${mm(r.sidesMm[0])}–${mm(r.sidesMm[1])} × ${mm(r.acrossMm)}`
  : `${mm(r.widthMm)} × ${mm(r.lengthMm)}`)

/**
 * CPP-ST-058 (CPP-D-116 a): steel used of ONE plate in m² = plate area minus the kept rectangular remnants. The one display helper;
 * the backend plate-cut.ts steelUsedM2 has the same formula. No leftover = the whole plate.
 */
export const steelUsedM2 = (plate: { plateAreaM2: number; leftover?: PlateLeftover }) =>
  plate.plateAreaM2 - (plate.leftover?.remnants.filter(r => r.shape === 'rectangle').reduce((a, r) => a + r.areaM2, 0) ?? 0)
