import { apiClient } from './client'
import type { PlateLeftover, RemnantRule } from '../lib/cuttingPlanTest/plateRemnant'

// CP-Plate-Test (CPP-ST-001, 2026-11-30): test bench for our own plate cutting plans, nothing is stored
export const PLATE_NC_MAX_FILES = 500 // same caps as the backend (POST cutting-plan-test/plate/parse)
export const PLATE_NC_MAX_BYTES = 16 * 1024

/** NC contour point: a non-zero r makes the segment that starts here an arc of radius |r|; the sign gives the bulge side. */
export interface PlateV { x: number; y: number; r: number }
/** A hole: centre (x, y), diameter d. A slot (CPP-ST-038): (x, y) = first end centre, slot = vector to the second end centre. */
export interface PlateHole { x: number; y: number; d: number; slot?: { dx: number; dy: number } }
export interface PlatePart {
  mark: string; file: string; grade: string | null; profile: string | null
  thicknessMm: number; lengthMm: number; widthMm: number
  qty: number // NC header qty
  unitWeightKgM2: number
  areaM2: number; weightKg: number // per piece, gross (holes not taken off)
  netAreaM2: number // per piece, net: outline less cut-outs and holes (CPP-ST-004, % used)
  cutLengthMm: number // per piece
  holes: { diameterMm: number; count: number; slotMm?: number }[] // diameter ascending; slots (slotMm = slot length) after the round holes of the same d
  cutouts: number
  geometry: { outer: PlateV[]; inner: PlateV[][]; holes: PlateHole[] }
  outerMm?: { widthMm: number; lengthMm: number } // CPP-ST-040: NC1 outline box before any turn, arcs included, width <= length
  // CPP-ST-035: narrowest-box turn found by the parse (null: nothing gets narrower); the client applies it (plateTurn.ts)
  square?: { deg: number; narrowingMm: number; boxMm: { widthMm: number; lengthMm: number } } | null
  turnDeg?: number // set by the client: the turn applied to geometry (0 or absent = as the NC1 draws it)
}
export interface PlateGroup { grade: string | null; thicknessMm: number; parts: number; pieces: number; areaM2: number; weightKg: number | null } // null: a part's weight is unknown (shows "-")
// nonPlate (CPP-ST-040): valid NC files that are not plates (L, ROD, PIPE ...), skipped and counted only
export interface PlateParseResult { files: number; nonPlate?: number; parts: PlatePart[]; groups: PlateGroup[]; warnings: { file: string; reason: string }[] }

export function readPlateNc(files: File[]): Promise<PlateParseResult> {
  const form = new FormData()
  for (const f of files) form.append('files', f)
  return apiClient.post('/cutting-plan-test/plate/parse', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
}

// CPP-ST-002 (CPP-D-22 a): plate marks of one zone from its current BOM, read only (GET cutting-plan-test/plate/bom).
// revisions: one per BOM upload the rows come from (a sub-zone, or Main / Acc in separate mode); empty = the zone has no BOM parts.
export interface PlateBomRow { mark: string; profile: string; grade: string | null; thicknessMm: number | null; qty: number }
export interface PlateBomResult {
  zone: { id: number; code: string; label: string }
  revisions: { subZone: string | null; revision: number }[]
  rows: PlateBomRow[]
  shapes: { rows: number; pieces: number } // non-plate part marks, not used
}

export function getPlateBom(projectId: number, zoneId: number): Promise<PlateBomResult> {
  return apiClient.get('/cutting-plan-test/plate/bom', { params: { project_id: projectId, zone_id: zoneId } }).then(r => r.data)
}

// CPP-ST-047 (CPP-D-83): the same parts read from the NC1 files stored with the zone's BOM (GET cutting-plan-test/plate/bom-nc), read only.
// stored.files = stored files chosen (0: none stored, drop the files by hand); stored.missing = BOM plate marks with no stored file.
export interface PlateStoredNcResult extends PlateParseResult { stored: { files: number; missing: string[] } }

export function getPlateStoredNc(projectId: number, zoneId: number): Promise<PlateStoredNcResult> {
  return apiClient.get('/cutting-plan-test/plate/bom-nc', { params: { project_id: projectId, zone_id: zoneId } }).then(r => r.data)
}

// CPP-D-90 c: zone ids of a project whose current BOM has stored NC1 files (GET cutting-plan-test/plate/bom-nc/zones), read only.
export function getPlateStoredNcZones(projectId: number): Promise<{ zone_ids: number[] }> {
  return apiClient.get('/cutting-plan-test/plate/bom-nc/zones', { params: { project_id: projectId } }).then(r => r.data)
}

// CPP-ST-004: nest one grade + thickness group (POST cutting-plan-test/plate/nest). The client runs the groups one after another.
// CPP-ST-032: what the plan aims for; screen names 'Most parts' / 'Most parts + remnants' (plate-setup.ts NEST_MODES)
export type PlateNestMode = 'most-parts' | 'parts-offcut' | 'experimental' // experimental: mode 3, a try-out (Tao 2026-12-11)
export interface PlateNestRequest {
  mode?: PlateNestMode // absent = most-parts
  remnant?: RemnantRule // CPP-ST-033: the page always sends it; the reply then carries `leftover` on every plate (both modes)
  grade: string | null; thicknessMm: number; spacingMm: number; marginMm: number; kerfMm: number
  stock: { widthMm: number; lengthMm: number; marginMm?: number }[] // checked sizes only; marginMm only when the size has its own (CPP-ST-039)
  // CPP-ST-059 (CPP-D-110, D-117 a): sizes a mark that fits no checked size may be added on; not checked sizes (up to 12)
  suggestedStock?: { widthMm: number; lengthMm: number }[]
  // CPP-ST-057 (CPP-D-112 a): remnants picked from the register (up to 20); sent only when a pick has count > 0; not counted in the 6 sizes
  remnantStock?: { id: number; offcutNo: string; widthMm: number; lengthMm: number; count: number }[]
  parts: { mark: string; qty: number; netAreaM2: number; outer: PlateV[] }[]
}
// Plate origin = lower-left corner, x along the plate length, y along its width (mm). A placement = turn the NC1 outline
// counter-clockwise by rotation, then move it so that its turned box's lower-left corner sits at (x, y).
export interface PlateNestPlate {
  no: number; widthMm: number; lengthMm: number
  marginMm?: number // only when this size had its own edge margin (CPP-ST-039); else the result's marginMm
  repeat: number // plates with this layout; the numbers below are for ONE plate
  pieces: number; plateAreaM2: number; netAreaM2: number; nestingPct: number; usedLengthMm: number
  marks: { mark: string; pcs: number }[]
  // paired (CPP-ST-048): turn the outline by parts[].pair.turnDeg, use pair.box as its box, then rotation and (x, y).
  // rotation: degrees counter-clockwise, any angle on a shaped plate; box only for an angle that is not a right angle = the box of the turned outline
  placements: { mark: string; x: number; y: number; rotation: number; paired?: true; box?: { minX: number; minY: number; sizeX: number; sizeY: number } }[]
  shaped?: true // true-shape pass: pieces placed by their real outlines (boxes may overlap)
  leftover?: PlateLeftover // CPP-ST-033: remnants, cut lines and scrap of ONE plate, worked out by the server (only when `remnant` was sent)
  added?: true // CPP-ST-059: this plate is on a size added for marks too big for every checked size
  remnant?: { id: number; offcutNo: string } // CPP-ST-057: this plate is cut from a register remnant, not a stock plate
}
export interface PlateNestResult {
  grade: string | null; thicknessMm: number; spacingMm: number; marginMm: number; kerfMm: number
  parts: { mark: string; qty: number; netAreaM2: number; box: { minX: number; minY: number; sizeX: number; sizeY: number }; pair?: { turnDeg: number; box: { minX: number; minY: number; sizeX: number; sizeY: number } } }[]
  plates: PlateNestPlate[]
  totals: { plates: number; pieces: number; plateAreaM2: number; netAreaM2: number; nestingPct: number; stockMix: { widthMm: number; lengthMm: number; plates: number }[]; remnantPlates?: number /* CPP-ST-057: plates cut from register remnants, counted in plates; stockMix lists stock sizes only */ }
  tooBig: { mark: string; qty: number; sizeX: number; sizeY: number; tried: { widthMm: number; lengthMm: number; marginMm?: number }[] }[]
  unplaced: { mark: string; qty: number }[] // left off a partial plan (the time limit ran out before any full plan)
  cutShort: boolean
  added?: { widthMm: number; lengthMm: number; marks: string[] }[] // CPP-ST-059: sizes added for marks too big for every checked size (marks = those marks; D-120 a: other marks may sit on the plates too)
  suggestion?: PlateNestSuggestion // CPP-D-121 b: a longer size that would let pairs fit and use less steel; a suggestion only, not used in this plan
}
export interface PlateNestSuggestion { widthMm: number; lengthMm: number; steelSavedKg: number }

export function nestPlateGroup(req: PlateNestRequest): Promise<PlateNestResult> {
  return apiClient.post('/cutting-plan-test/plate/nest', req).then(r => r.data)
}

// CPP-ST-043 (CPP-D-47 b): plate sizes used in past Plate uploads per grade + thickness, read only (GET cutting-plan-test/plate/used-sizes).
// Width <= length; plates = sum of count (no count = 1 plate); most plates first. Read once when step 2 opens.
export interface PlateUsedSize { grade: string; thicknessMm: number; widthMm: number; lengthMm: number; plates: number }

// CPP-ST-057 (CPP-D-112 a): plate remnants of the Plate tab register for one grade + thickness, read only. reason null = can be picked.
export interface PlateRegisterRemnant {
  id: number; offcutNo: string; widthMm: number | null; lengthMm: number | null; areaM2: number | null; available: number
  projectCode: string | null; zoneCode: string | null; reason: string | null
}
export function getPlateRemnants(grade: string | null, thicknessMm: number): Promise<PlateRegisterRemnant[]> {
  return apiClient.get('/cutting-plan-test/plate/remnants', { params: { ...(grade ? { grade } : {}), thickness_mm: thicknessMm } }).then(r => r.data)
}

export function getPlateUsedSizes(): Promise<PlateUsedSize[]> {
  return apiClient.get('/cutting-plan-test/plate/used-sizes').then(r => r.data)
}

// CPP-ST-006 (CPP-D-05 a): % nesting of the plates already uploaded in the Plate tab, per grade + thickness, read only
// (GET cutting-plan-test/plate/nesting-baseline). Median and middle half (p25-p75) of nesting_percent; plates = sum of count.
export interface PlateBaseline { grade: string; thicknessMm: number; plates: number; medianPct: number; p25Pct: number; p75Pct: number }

export function getPlateBaseline(): Promise<PlateBaseline[]> {
  return apiClient.get('/cutting-plan-test/plate/nesting-baseline').then(r => r.data)
}

// CPP-ST-034 (CPP-D-60 a): the Plate uploads of a zone (Smart Production) and the raw figures of one upload, read only
// (GET cutting-plan-test/plate/sp-uploads, sp-uploads/:id). One upload per call; the page adds the ticked ones together.
export interface PlateSpUpload { id: number; version: string; revision: string; lot: string | null; description: string | null; createDate: string; plates: number }
export interface PlateSpPlate { widthMm: number; lengthMm: number; count: number; nestAreaM2: number; nestingPct: number; cutLengthMm: number | null; technology: string | null }
export interface PlateSpGroup {
  grade: string; thicknessMm: number
  plates: PlateSpPlate[]
  marks: { mark: string; nested: number }[]
  remnants: { widthMm: number; lengthMm: number; areaM2: number; count: number }[]
}
export interface PlateSpUploadData { id: number; groups: PlateSpGroup[] }

export function getPlateSpUploads(projectId: number, zoneId: number): Promise<PlateSpUpload[]> {
  return apiClient.get('/cutting-plan-test/plate/sp-uploads', { params: { project_id: projectId, zone_id: zoneId } }).then(r => r.data)
}

export function getPlateSpUpload(id: number): Promise<PlateSpUploadData> {
  return apiClient.get(`/cutting-plan-test/plate/sp-uploads/${id}`).then(r => r.data)
}
