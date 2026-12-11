import { BadRequestException } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { parseNcDetail } from './nc-parser'
import type { NcDetail } from './nc-parser'

/** The columns an NC file fills. Part List rows use `undefined`, DB rows use `null` for "empty". */
export interface NcMergeRow {
  profile?: string | null
  grade?: string | null
  qty?: number | null
  length_mm?: number | null
  weight_kg?: number | null
}

const isPlateProfile = (profile: string | null | undefined) => (profile ?? '').trim().toUpperCase().startsWith('PL')

/**
 * The one place an NC file is merged into a part row (BOM upload and the later NC fill, 2026-12-10).
 * qty: NC is canonical. grade / length: NC, else old. Profile: the Part List value wins when not
 * empty (2026-11-25: NC says "PL16" for a "PL16x200" plate). Weight: a plate keeps the Part List
 * per-piece weight (the NC weight line is kg/m², not per piece — 2026-10-06), else the weight computed
 * from the NC contour; other profiles take the NC weight.
 * BDT-D-05 carry-forward goes through here too: the previous row's values are wrapped by ncDetailOfRow.
 */
export function mergeNc<R extends NcMergeRow>(row: R, nc: NcDetail): R {
  const profile = row.profile?.trim() ? row.profile : nc.profileBase ?? row.profile
  return {
    ...row,
    qty: nc.qty,
    grade: nc.grade ?? row.grade,
    profile,
    length_mm: nc.lengthMm ?? row.length_mm,
    weight_kg: isPlateProfile(profile)
      ? row.weight_kg ?? nc.pieceWeightKg ?? row.weight_kg
      : nc.weightKg ?? row.weight_kg,
  }
}

export interface NcRead { nc: NcDetail; file: string }

/** Parse the NC files of one request, one per mark (exact mark match). The same file twice (same bytes) keeps
 *  one; two files with the same mark but different bytes block (NC_DUPLICATE, 2026-12-10). */
export function readNcFiles(ncFiles: { buffer: Buffer; originalname: string }[]): Map<string, NcRead> {
  const out = new Map<string, NcRead>()
  const bytes = new Map<string, Buffer>()
  for (const f of ncFiles) {
    const nc = parseNcDetail(f.originalname, f.buffer.toString('utf-8'))
    const prev = out.get(nc.partMark)
    if (prev) {
      if (bytes.get(nc.partMark)!.equals(f.buffer)) continue
      const files = [prev.file, f.originalname]
      throw new BadRequestException({
        message: `Two different NC files for the same part ${nc.partMark}: ${files.join(', ')} — keep one and try again`,
        code: 'NC_DUPLICATE', files,
      })
    }
    out.set(nc.partMark, { nc, file: f.originalname })
    bytes.set(nc.partMark, f.buffer)
  }
  return out
}

/** NC_NO_PART (BDT-D-03): files whose mark is not in `marks` block the request. */
export function assertNcHavePart(reads: Map<string, NcRead>, marks: Set<string>): void {
  const files = [...reads.entries()].filter(([m]) => !marks.has(m)).map(([, r]) => r.file)
  if (!files.length) return
  throw new BadRequestException({
    message: `NC files with no matching part in the Part List: ${files.join(', ')} — remove them and try again`,
    code: 'NC_NO_PART', files,
  })
}

/** Where a part's NC values came from when the upload had no NC file for it (BDT-D-05). */
export interface NcCarriedFrom {
  dispatch_id: number; upload_label: string; nc_history: unknown[]
  /** The row the values were copied from (its stored NC1 file is pointed at too); dispatch_id above is the first origin. */
  source_dispatch_id?: number
}

/** The previous version's row as an NcDetail, so the carry-forward runs through mergeNc like a real NC file. */
export function ncDetailOfRow(
  partMark: string,
  row: { grade: string | null; qty: Prisma.Decimal | number | null; length_mm: Prisma.Decimal | number | null; weight_kg: Prisma.Decimal | number | null },
): NcDetail {
  const n = (v: Prisma.Decimal | number | null) => (v == null ? null : Number(v))
  return {
    partMark, grade: row.grade, qty: n(row.qty) ?? 0, profileBase: null, lengthMm: n(row.length_mm), weightKg: n(row.weight_kg),
    orderNo: null, code: null, widthMm: null, thicknessMm: null, unitWeight: null, areaM2: null, pieceWeightKg: n(row.weight_kg), cutLengthMm: null, holes: [],
  } as NcDetail
}
