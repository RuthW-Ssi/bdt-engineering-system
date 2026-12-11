import { BadRequestException } from '@nestjs/common'
import type { RevEdit } from './mark-rev'
import { plainToInstance } from 'class-transformer'
import { validateSync } from 'class-validator'
import { SaveRenamesDto } from './dto/rename.dto'
import { KeepDto } from './dto/keep.dto'
import { ManualPartsDto } from './dto/manual-part.dto'
import type { ManualPartInput } from './manual-parts'
import type { RenamePairInput } from './mark-rename.service'

/** Multipart fields of preview + upload. bom_files: separate mode's 6 lists + a Main and an Acc Dispatch Note. */
export const UPLOAD_FILE_FIELDS = [{ name: 'bom_files', maxCount: 8 }, { name: 'nc_files', maxCount: 1500 }]

/** Multipart field of the later NC upload (bom/nc, bom/nc/preview): same limit as the upload's NC files. */
export const NC_FILE_FIELDS = [{ name: 'nc_files', maxCount: 1500 }]
/** .nc1 files are small: 2 MB each on the later-NC routes (the upload keeps its own 20 MB limit). */
export const NC_LATER_FILE_MAX_BYTES = 2 * 1024 * 1024

/** `dispatch_id` of the later-NC routes: digits only, else 400. */
export function parseDispatchIdField(raw: unknown): number {
  const s = String(raw ?? '').trim()
  if (!/^\d+$/.test(s)) throw new BadRequestException('dispatch_id must be a valid integer')
  return Number(s)
}

/** `base_dispatch_id` of the NC save: required (the preview's version), digits only. */
export function parseRequiredBaseField(raw: unknown): number {
  if (raw === undefined || raw === null || String(raw).trim() === '') throw new BadRequestException('base_dispatch_id is required')
  const s = String(raw).trim()
  if (!/^\d+$/.test(s)) throw new BadRequestException('base_dispatch_id must be a valid integer')
  return Number(s)
}

/** The later-NC routes take .nc1 files only. */
export function assertNc1Names(names: string[]): void {
  const bad = names.filter(n => !/\.nc1$/i.test(n))
  if (bad.length) throw new BadRequestException(`Only .nc1 files are accepted: ${bad.slice(0, 5).join(', ')}`)
}

/** Largest NC1 file taken (CPP-T01 security #5). Real Tekla NC1 files are 1–6 KB; 64 KB leaves room and keeps junk out. */
export const NC1_MAX_BYTES = 64 * 1024

/** Every NC file of a request, before any read or write: .nc1 name, name ≤ 255 characters, size ≤ 64 KB. Else 400. */
export function assertNcUploadFiles(files: { originalname: string; buffer: Buffer }[]): void {
  assertNc1Names(files.map(f => f.originalname))
  const long = files.find(f => f.originalname.length > 255)
  if (long) throw new BadRequestException(`NC file name too long (over 255 characters): ${long.originalname.slice(0, 40)}…`)
  const big = files.filter(f => f.buffer.length > NC1_MAX_BYTES)
  if (big.length) {
    throw new BadRequestException(`NC1 files must be 64 KB or less: ${big.slice(0, 5).map(f => `${f.originalname} (${Math.ceil(f.buffer.length / 1024)} KB)`).join(', ')}${big.length > 5 ? ` and ${big.length - 5} more` : ''}`)
  }
}

/** `revs` multipart field: the review table's confirmed revs as JSON text. */
export function parseRevsField(raw: unknown): RevEdit[] {
  if (raw == null || raw === '') return []
  let v: unknown
  try { v = JSON.parse(String(raw)) } catch { throw new BadRequestException('revs: อ่านค่าไม่ได้') }
  const ok = Array.isArray(v) && v.every(x => x != null && typeof x === 'object' && typeof (x as RevEdit).mark === 'string' && typeof (x as RevEdit).rev === 'number')
  if (!ok) throw new BadRequestException('revs: ค่าที่ส่งมาไม่ถูกต้อง')
  return (v as RevEdit[]).map(x => ({ mark: x.mark, rev: x.rev }))
}

/** `base_dispatch_id`: what preview compared against. undefined = caller sent nothing (no stale check). */
export function parseBaseField(raw: unknown): number | null | undefined {
  if (raw === undefined) return undefined
  if (raw === '' || raw === 'null') return null
  const n = Number(raw)
  if (!Number.isInteger(n)) throw new BadRequestException('base_dispatch_id: ต้องเป็นตัวเลข')
  return n
}

/** `renames` (QA-05, 2026-11-30): the review page's rename pairs, paired on the
 *  new version BEFORE the MO sync so the MO History reads "renamed", not
 *  "removed" then "renamed". Same shape and limits as POST /dispatches/:id/renames. */
export function parseRenamesField(raw: unknown): RenamePairInput[] {
  if (raw == null || raw === '') return []
  let v: unknown
  try { v = JSON.parse(String(raw)) } catch { throw new BadRequestException('renames: อ่านค่าไม่ได้') }
  const dto = plainToInstance(SaveRenamesDto, { renames: v })
  if (!Array.isArray(v) || validateSync(dto).length > 0) throw new BadRequestException('renames: ค่าที่ส่งมาไม่ถูกต้อง')
  return dto.renames.map(r => ({ kind: r.kind, from_mark: r.from_mark, to_mark: r.to_mark, ...(r.keep ? { keep: r.keep } : {}) }))
}

/** `keep` (2026-12-10): marks the review keeps instead of deleting — { assemblies: [...], parts: [...] } as JSON text. */
export function parseKeepField(raw: unknown): KeepDto {
  const none = { assemblies: [], parts: [] }
  if (raw == null || raw === '') return none
  let v: unknown
  try { v = JSON.parse(String(raw)) } catch { throw new BadRequestException('keep: อ่านค่าไม่ได้') }
  if (v == null || typeof v !== 'object' || Array.isArray(v)) throw new BadRequestException('keep: ค่าที่ส่งมาไม่ถูกต้อง')
  const dto = plainToInstance(KeepDto, { assemblies: [], parts: [], ...(v as object) })
  if (validateSync(dto, { whitelist: true }).length > 0) throw new BadRequestException('keep: ค่าที่ส่งมาไม่ถูกต้อง')
  return { assemblies: dto.assemblies, parts: dto.parts }
}

/** `manual_parts` (2026-12-10): parts entered by hand for marks the Part List lacks — JSON list of rows. Shape and limits only;
 *  the service checks the marks against what the files need. */
export function parseManualPartsField(raw: unknown): ManualPartInput[] {
  if (raw == null || raw === '') return []
  let v: unknown
  try { v = JSON.parse(String(raw)) } catch { throw new BadRequestException('manual_parts: อ่านค่าไม่ได้') }
  const dto = plainToInstance(ManualPartsDto, { rows: v })
  if (!Array.isArray(v) || validateSync(dto, { whitelist: true, forbidUnknownValues: true }).length > 0) throw new BadRequestException('manual_parts: ค่าที่ส่งมาไม่ถูกต้อง')
  return dto.rows.map(r => ({
    part_mark: r.part_mark, profile: r.profile,
    ...(r.grade ? { grade: r.grade } : {}),
    ...(r.length_mm != null ? { length_mm: r.length_mm } : {}),
    weight_kg: r.weight_kg, qty: r.qty,
    ...(r.description ? { description: r.description } : {}),
  }))
}
