import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import * as crypto from 'crypto'
import { PrismaService } from '../../prisma/prisma.service'
import { FileStorageService } from '../file-storage/file-storage.service'
import { inBatches } from '../cutting-plan/cutting-plan.service'
import { ncStorageKeys } from './nc-storage-key'
import { assertNcUploadFiles } from './upload-body'
import { reviewHeadId, ncProfileMismatches, requiresNcFile } from './bom-upload.service'
import type { NcFileInput, NcProfileMismatch } from './bom-upload.service'
import { mergeNc, readNcFiles, assertNcHavePart } from './nc-merge'
import type { NcMergeRow, NcRead } from './nc-merge'

/**
 * Upload NC files later (BDT-D-02, 2026-12-10, wiki features/bom-nc-later-plan): fills NC data into the zone's
 * existing ACTIVE part rows. Not a new BOM version: rev unchanged, no new dispatch, no MO / WO decision (the
 * MO sync is deliberately NOT called). Existing MO Part lines keep their stored qty.
 */
const NEWER_BOM_MESSAGE = 'A newer BOM exists — open the latest version'

type Db = PrismaService | Prisma.TransactionClient
const FIELDS = ['qty', 'grade', 'profile', 'length_mm', 'weight_kg'] as const
type Field = typeof FIELDS[number]
const DECIMALS: Partial<Record<Field, number>> = { qty: 3, length_mm: 2, weight_kg: 3 }

export interface NcChange { field: Field; old: string | number | null; new: string | number | null }
export type NcFillKind = 'fills_missing' | 'replaces' | 'same'
export interface NcFillRow { mark: string; file: string; kind: NcFillKind; changes: NcChange[] }
export interface NcFillPreview {
  base_dispatch_id: number
  rows: NcFillRow[]
  thickness_mismatches: NcProfileMismatch[]
  warnings: string[]
  nc_status_after: { have: number; need: number; missing: string[] }
}

interface PartRow { id: number; dispatch_id: number; part_mark: string; profile: string | null; grade: string | null; qty: Prisma.Decimal | null; length_mm: Prisma.Decimal | null; weight_kg: Prisma.Decimal | null; attributes: Prisma.JsonValue }
interface RowWrite { id: number; changes: NcChange[]; wasMissing: boolean; file: string; attributes: Prisma.JsonValue }

const num = (v: Prisma.Decimal | number | null | undefined): number | null => (v == null ? null : Number(v))
const round = (field: Field, v: string | number | null | undefined): string | number | null => {
  if (v == null) return null
  const dp = DECIMALS[field]
  return dp == null ? v : Number((v as number).toFixed(dp))
}
const attrsOf = (a: Prisma.JsonValue): Record<string, unknown> => (a && typeof a === 'object' && !Array.isArray(a) ? { ...(a as Record<string, unknown>) } : {})

@Injectable()
export class NcFillService {
  constructor(private readonly prisma: PrismaService, private readonly storage: FileStorageService) {}

  async preview(files: NcFileInput[], dispatchId: number): Promise<NcFillPreview> {
    assertNcUploadFiles(files)
    return (await this.plan(this.prisma, files, dispatchId)).preview
  }

  async save(files: NcFileInput[], dispatchId: number, baseDispatchId: number | null, uid: number, userName: string) {
    assertNcUploadFiles(files)
    if (baseDispatchId !== dispatchId) throw new ConflictException(NEWER_BOM_MESSAGE)
    const at = new Date().toISOString()
    // The NC1 files are stored like the BOM upload stores them (CPP-ST-046): checks first, then the files (I/O outside
    // the transaction), then the rows. Keys are unique to this request, so the cleanup on failure deletes only them.
    const pre = await this.plan(this.prisma, files, dispatchId)
    const stored = this.storedFiles(files, pre.reads, pre.keyDir, pre.revision)
    const saved: string[] = []
    try {
      await inBatches(stored, 8, async f => {
        saved.push(f.storage_key)
        await this.storage.putObject(f.storage_key, f.buffer, 'application/octet-stream')
      })
      return await this.write(files, dispatchId, uid, userName, at, stored)
    } catch (err) {
      await inBatches(saved, 8, async key => { try { await this.storage.delete(key) } catch { /* best effort */ } })
      throw err
    }
  }

  private storedFiles(files: NcFileInput[], reads: Map<string, NcRead>, keyDir: string, revision: number) {
    const list = [...reads].map(([mark, r]) => ({ mark, file: files.find(f => f.originalname === r.file)! }))
    const keys = ncStorageKeys(keyDir, list.map(l => l.file.originalname), revision)
    return list.map(({ mark, file }, i) => ({
      mark, buffer: file.buffer, original_filename: file.originalname, storage_key: keys[i],
      file_size_bytes: file.buffer.length, file_checksum_sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'),
    }))
  }

  private write(files: NcFileInput[], dispatchId: number, uid: number, userName: string, at: string, stored: ReturnType<NcFillService['storedFiles']>) {
    return this.prisma.$transaction(async tx => {
      // Same row lock as the BOM upload transaction: the two cannot interleave. Re-check under the lock.
      await tx.$queryRaw`SELECT id FROM bom_dispatch WHERE id = ${dispatchId} FOR UPDATE`
      const { preview, writes, dispatchesOf } = await this.plan(tx, files, dispatchId) // re-checks head + ACTIVE rows (plan reads them fresh)
      const now = new Date()
      // chunks of 100 queued together: the round trips overlap, so 1500 rows stay far inside the timeout on a slow DB
      for (let i = 0; i < writes.length; i += 100) {
        await Promise.all(writes.slice(i, i + 100).map(w => {
          const attrs = attrsOf(w.attributes)
          delete attrs.nc_missing
          const history = Array.isArray(attrs.nc_history) ? attrs.nc_history : []
          attrs.nc_history = [...history, { file: w.file, at, by: { id: uid, name: userName }, changes: w.changes }]
          const data: Prisma.bom_partUncheckedUpdateInput = { attributes: attrs as Prisma.InputJsonObject, write_uid: uid, write_date: now }
          for (const c of w.changes) (data as Record<string, unknown>)[c.field] = c.new
          return tx.bom_part.update({ where: { id: w.id }, data })
        }))
      }
      // bom_nc_file: the file is stored for every dispatch that holds an ACTIVE row of the mark (CP-Plate-Test reads it
      // through the row's dispatch). Several rows may share one key; a later file of the same mark is a newer row (higher id).
      const ncRows = stored.flatMap(f => (dispatchesOf.get(f.mark) ?? []).map(d => ({
        dispatch_id: d, part_mark: f.mark, original_filename: f.original_filename, storage_key: f.storage_key,
        file_size_bytes: f.file_size_bytes, file_checksum_sha256: f.file_checksum_sha256,
      })))
      if (ncRows.length) await tx.bom_nc_file.createMany({ data: ncRows, skipDuplicates: true })
      return { updated: writes.length, rows: preview.rows, nc_status_after: preview.nc_status_after }
    }, { timeout: 30000 })
  }

  /** Reads + checks + merges, no writes. The save runs it inside its transaction. */
  private async plan(db: Db, files: NcFileInput[], dispatchId: number): Promise<{ preview: NcFillPreview; writes: RowWrite[]; reads: Map<string, NcRead>; dispatchesOf: Map<string, number[]>; keyDir: string; revision: number }> {
    const d = await db.bom_dispatch.findUnique({
      where: { id: dispatchId },
      select: { id: true, project_id: true, zone_id: true, sub_zone_id: true, source: true, revision: true, project: { select: { project_code: true } }, zone: { select: { code: true } }, sub_zone: { select: { code: true } } },
    })
    if (!d) throw new NotFoundException(`Dispatch ${dispatchId} not found`)
    if (d.source !== 'BOM_UPLOAD') throw new BadRequestException('NC files can only be added to a BOM upload')
    const scope = { projectId: d.project_id, zoneId: d.zone_id, subZoneId: d.sub_zone_id }
    if ((await reviewHeadId(db, scope)) !== dispatchId) throw new ConflictException(NEWER_BOM_MESSAGE)

    const reads = readNcFiles(files)
    const rows: PartRow[] = await db.bom_part.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: d.project_id, zone_id: d.zone_id, sub_zone_id: d.sub_zone_id, source: 'BOM_UPLOAD' } },
      select: { id: true, dispatch_id: true, part_mark: true, profile: true, grade: true, qty: true, length_mm: true, weight_kg: true, attributes: true },
      orderBy: { id: 'asc' },
    })
    assertNcHavePart(reads, new Set(rows.map(r => r.part_mark)))

    const byMark = new Map<string, PartRow[]>()
    for (const r of rows) byMark.set(r.part_mark, [...(byMark.get(r.part_mark) ?? []), r])
    const dispatchesOf = new Map([...reads.keys()].map(m => [m, [...new Set((byMark.get(m) ?? []).map(r => r.dispatch_id))]]))
    const warnings: string[] = []
    const writes: RowWrite[] = []
    const out: NcFillRow[] = []
    const rank: Record<NcFillKind, number> = { fills_missing: 2, replaces: 1, same: 0 }
    for (const [mark, { nc, file }] of reads) {
      let best: NcFillRow | null = null
      for (const r of byMark.get(mark) ?? []) {
        const old: NcMergeRow = { profile: r.profile, grade: r.grade, qty: num(r.qty), length_mm: num(r.length_mm), weight_kg: num(r.weight_kg) }
        const merged = mergeNc(old, nc)
        if ((merged.qty ?? 0) <= 0) { // a later fill never zeroes a quantity
          merged.qty = old.qty
          warnings.push(`${mark}: NC file ${file} has qty ${nc.qty} — kept qty ${old.qty ?? '-'}`)
        }
        const changes: NcChange[] = []
        for (const f of FIELDS) {
          const a = round(f, old[f]), b = round(f, merged[f])
          if (b != null && a !== b) changes.push({ field: f, old: a, new: b })
        }
        const wasMissing = attrsOf(r.attributes).nc_missing === true
        const kind: NcFillKind = wasMissing ? 'fills_missing' : changes.length ? 'replaces' : 'same'
        if (kind !== 'same') writes.push({ id: r.id, changes, wasMissing, file, attributes: r.attributes })
        if (!best || rank[kind] > rank[best.kind] || (rank[kind] === rank[best.kind] && !best.changes.length)) best = { mark, file, kind, changes }
      }
      if (best) out.push(best)
    }

    const filled = new Set(reads.keys())
    const need = new Map<string, boolean>() // mark → still missing
    for (const r of rows) {
      if (!requiresNcFile({ part_mark: r.part_mark, profile: r.profile ?? undefined })) continue
      const still = attrsOf(r.attributes).nc_missing === true && !filled.has(r.part_mark)
      need.set(r.part_mark, (need.get(r.part_mark) ?? false) || still)
    }
    const missing = [...need].filter(([, m]) => m).map(([m]) => m).sort()
    return {
      writes, reads, dispatchesOf,
      keyDir: `bom/${d.project?.project_code}/${d.zone?.code}/${d.sub_zone ? `${d.sub_zone.code}/` : ''}`,
      revision: d.revision,
      preview: {
        base_dispatch_id: dispatchId,
        rows: out,
        thickness_mismatches: ncProfileMismatches(rows.map(r => ({ part_mark: r.part_mark, profile: r.profile ?? undefined })), new Map([...reads].map(([m, r]) => [m, r.nc]))),
        warnings,
        nc_status_after: { have: need.size - missing.length, need: need.size, missing },
      },
    }
  }
}
