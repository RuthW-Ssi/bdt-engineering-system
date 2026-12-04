import { apiClient } from './client'

// CP-Plate-Test (CPP-ST-001, 2026-11-30): test bench for our own plate cutting plans, nothing is stored
export const PLATE_NC_MAX_FILES = 500 // same caps as the backend (POST cutting-plan-test/plate/parse)
export const PLATE_NC_MAX_BYTES = 16 * 1024

/** NC contour point: a non-zero r makes the segment that starts here an arc of radius |r|; the sign gives the bulge side. */
export interface PlateV { x: number; y: number; r: number }
export interface PlatePart {
  mark: string; file: string; grade: string | null; profile: string | null
  thicknessMm: number; lengthMm: number; widthMm: number
  qty: number // NC header qty
  unitWeightKgM2: number
  areaM2: number; weightKg: number // per piece, gross (holes not taken off)
  cutLengthMm: number // per piece
  holes: { diameterMm: number; count: number }[] // diameter ascending
  cutouts: number
  geometry: { outer: PlateV[]; inner: PlateV[][]; holes: { x: number; y: number; d: number }[] }
}
export interface PlateGroup { grade: string | null; thicknessMm: number; parts: number; pieces: number; areaM2: number; weightKg: number }
export interface PlateParseResult { files: number; parts: PlatePart[]; groups: PlateGroup[]; warnings: { file: string; reason: string }[] }

export function readPlateNc(files: File[]): Promise<PlateParseResult> {
  const form = new FormData()
  for (const f of files) form.append('files', f)
  return apiClient.post('/cutting-plan-test/plate/parse', form, { headers: { 'Content-Type': 'multipart/form-data' } }).then(r => r.data)
}
