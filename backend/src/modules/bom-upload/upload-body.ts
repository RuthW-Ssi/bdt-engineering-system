import { BadRequestException } from '@nestjs/common'
import type { RevEdit } from './mark-rev'
import { plainToInstance } from 'class-transformer'
import { validateSync } from 'class-validator'
import { SaveRenamesDto } from './dto/rename.dto'
import type { RenamePairInput } from './mark-rename.service'

/** Multipart fields of preview + upload. bom_files: separate mode's 6 lists + a Main and an Acc Dispatch Note. */
export const UPLOAD_FILE_FIELDS = [{ name: 'bom_files', maxCount: 8 }, { name: 'nc_files', maxCount: 1500 }]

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
