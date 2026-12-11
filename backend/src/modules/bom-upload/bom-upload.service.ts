import {
  Injectable, Logger, NotFoundException, BadRequestException, ConflictException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import * as crypto from 'crypto'
import { PrismaService } from '../../prisma/prisma.service'
import { FileStorageService } from '../file-storage/file-storage.service'
import { XlsxParserService, ParsedBomFile, ParsedAssemblyPart, ParsedPart } from './xlsx-parser.service'
import { BomMatchingService } from './bom-matching.service'
import { BomDiffService, groupToIds, slotAwareWhere } from './bom-diff.service'
import { uploadNumbersOf } from './upload-number'
import { parseDispatchNoteRevs } from '../manufacturing-orders/mo-part/dispatch-note-parser'
import { assertZoneMode } from './zone-mode'
import { MoBomSyncService } from '../manufacturing-orders/mo-bom-sync.service'
import { afterBomChange } from './after-bom-change'
import { decideParts, decideRevs, fillMissingParts, keepPlan, partConflicts, type PartConflict, finalizeRevs, partLine, reviewRows, snapshot, snapshotsFromUpload, type DnRev, type PartReviewRow, type PrevMark, type PrevPart, type RevDecision, type KeepChoice, type RevEdit, type RevRow } from './mark-rev'
import { MarkRenameService, type RenamePairInput } from './mark-rename.service'
import { SEPARATE_DOC_TYPES, dnSlotOf, isDispatchNote } from './filename-classifier'
import type { BomDocType } from './filename-classifier'
import { ncStorageKeys, copyStoredNc } from './nc-storage-key'
import { assertNcUploadFiles } from './upload-body'
import { inBatches } from '../cutting-plan/cutting-plan.service'
import { mergeNc, readNcFiles, assertNcHavePart, ncDetailOfRow } from './nc-merge'
import type { NcCarriedFrom, NcRead } from './nc-merge'
import { uploadGaps, manualPrefill, manualEntryAttrs, manualMissingLength, manualToParts, type ManualPartInput, type ManualPartPrefill, type ManualEntry } from './manual-parts'
import { aliasesOf } from '../mark-rename/mark-alias'
import type { NcDetail } from './nc-parser'
import type { QueryDispatchDto } from './dto/dispatch.dto'
import type { DispatchMappingDto } from './dto/mapping.dto'

const ALLOWED_MIMES = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
  'application/csv',
]
const MAX_BYTES = 50 * 1024 * 1024 // 50 MB

export interface FileInput {
  buffer: Buffer
  originalname: string
  mimetype: string
  size: number
  docType: BomDocType
}

export interface NcFileInput {
  buffer: Buffer
  originalname: string
}

export interface JunctionMismatch {
  assembly_mark: string
  part_mark: string
  assembly_found: boolean
  part_found: boolean
}

export interface UploadScope { projectId: number; zoneId: number; subZoneId: number | null }
export interface RevReview { base_dispatch_id: number | null; has_dn: boolean; rows: RevRow[]; parts: PartReviewRow[]; part_conflicts: PartConflict[]; nc_profile_mismatches: NcProfileMismatch[]; nc_missing: string[]; nc_carried: { mark: string; from: string }[]; nc_warnings: string[]; dn_only_marks: string[]; dn_warnings: string[] }
export interface UploadPreview { unmatchedAssemblyMarks: string[]; unmatchedPartMarks: string[]; manual_prefill: ManualPartPrefill[]; review: RevReview }
/** `partSlots`: the slots whose ACTIVE parts this upload supersedes — null = all (combined). */
interface Prepared { parsed: Map<BomDocType, ParsedBomFile>; dedupedParts: ParsedPart[]; partSlots: ('MAIN' | 'ACC')[] | null; ncMissing: string[]; ncCarried: Map<string, NcCarriedFrom>; ncWarnings: string[]; dn: { marks: DnRev[]; warnings: string[] } | null; ncProfileMismatches: NcProfileMismatch[]; reads: Map<string, NcRead>; sharedFrom: SlotName | null; manual: ManualPartInput[] }

type SlotName = 'MAIN' | 'ACC'
/** One Part List in a separate upload is shared by MAIN and ACC (2026-11-23, Tao): each part takes the slot of
 *  the assemblies that use it — the box it was dropped in when both slots (or none) use it. */
export function retagSharedParts<P extends { part_mark: string; slot?: SlotName | null }>(
  parts: P[], assemblies: { assembly_mark: string; slot?: SlotName | null }[], assemblyParts: { assembly_mark: string; part_mark: string }[], box: SlotName,
): P[] {
  const asmSlot = new Map(assemblies.map(a => [a.assembly_mark, a.slot ?? null]))
  const usedBy = new Map<string, Set<SlotName>>()
  for (const j of assemblyParts) {
    const slot = asmSlot.get(j.assembly_mark)
    if (!slot) continue
    if (!usedBy.has(j.part_mark)) usedBy.set(j.part_mark, new Set())
    usedBy.get(j.part_mark)!.add(slot)
  }
  return parts.map(p => {
    const u = usedBy.get(p.part_mark)
    return { ...p, slot: u && u.size === 1 ? [...u][0] : box }
  })
}

/** Slots an upload supersedes — null = all (combined). Same rule as the save's deactivation. */
/** What a Rev review was computed against: the newest Full shop or BOM-page pre-shop of the zone. A new one of
 *  either makes the preview stale (2026-11-25; was Full shop only). */
export async function reviewHeadId(db: Pick<PrismaService, 'bom_dispatch'> | Prisma.TransactionClient, scope: UploadScope): Promise<number | null> {
  const d = await db.bom_dispatch.findFirst({
    where: { project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId, OR: [{ source: 'BOM_UPLOAD' }, { source: 'PRE_SHOP', revision: { gte: 1 } }] },
    orderBy: { id: 'desc' },
    select: { id: true },
  })
  return d?.id ?? null
}

export function slotsTouchedOf(rows: { slot?: 'MAIN' | 'ACC' | null }[], uploadMode: 'combined' | 'separate'): ('MAIN' | 'ACC')[] | null {
  return uploadMode === 'combined' ? null : [...new Set(rows.map(r => r.slot).filter((s): s is 'MAIN' | 'ACC' => s != null))]
}

// "LPX"/"px"-marked parts are bought-in hardware (procured from an outside
// vendor), never fabricated in-house from plate — confirmed against SD3A
// PHASE 2, where they never have an NC file despite a "PL" profile.
const PROCURED_MARK_PATTERN = /(?:^|-)(?:lpx|px)\d/i

// NC1 files are CNC plate-cutting programs — confirmed against a real Tekla
// export (SD3A PHASE 2) that every in-house-fabricated part with a "PL"
// (plate) profile has one, while angle/pipe/round-bar/H-beam sections (cut by
// saw, not CNC) never do.

/** Plate thickness from "PL16x200" / "PL16" / "pl 10X150"; null if not a plate profile. */
const plateThickness = (profile: string | null | undefined): number | null => {
  const m = /^PL\s*(\d+(?:\.\d+)?)/i.exec((profile ?? '').trim())
  return m ? Number(m[1]) : null
}

export interface NcProfileMismatch { mark: string; part_list: string; nc: string }

/** Plates whose Part List thickness differs from the NC file's (2026-11-25, Tao). The Part List
 *  profile is kept either way; this only tells the user. Non-plates aren't compared: the two
 *  sources write their sizes in different formats. */
export function ncProfileMismatches(parts: Pick<ParsedPart, 'part_mark' | 'profile'>[], ncMap: Map<string, NcDetail>): NcProfileMismatch[] {
  const out = new Map<string, NcProfileMismatch>()
  for (const p of parts) {
    const nc = ncMap.get(p.part_mark)
    const a = plateThickness(p.profile), b = plateThickness(nc?.profileBase)
    if (a != null && b != null && a !== b && !out.has(p.part_mark)) out.set(p.part_mark, { mark: p.part_mark, part_list: p.profile!, nc: nc!.profileBase! })
  }
  return [...out.values()]
}

export function requiresNcFile(part: Pick<ParsedPart, 'profile' | 'part_mark'>): boolean {
  if (PROCURED_MARK_PATTERN.test(part.part_mark)) return false
  return (part.profile ?? '').trim().toUpperCase().startsWith('PL')
}

export function findMismatchedJunctions(
  assemblyParts: ParsedAssemblyPart[],
  assemblyMarks: Set<string>,
  partMarks: Set<string>,
): JunctionMismatch[] {
  const mismatches: JunctionMismatch[] = []
  for (const ap of assemblyParts) {
    const assembly_found = assemblyMarks.has(ap.assembly_mark)
    const part_found = partMarks.has(ap.part_mark)
    if (!assembly_found || !part_found) {
      mismatches.push({ assembly_mark: ap.assembly_mark, part_mark: ap.part_mark, assembly_found, part_found })
    }
  }
  return mismatches
}

/** `bom_part.attributes` of a part that took its NC values from the previous version (BDT-D-05). */
export function carriedAttributes(c: NcCarriedFrom) {
  return { nc_carried_from: { dispatch_id: c.dispatch_id, upload_label: c.upload_label }, ...(c.nc_history.length ? { nc_history: c.nc_history } : {}) } as Prisma.InputJsonObject
}

export interface NcFilled { mark: string; file: string; at: string; by: { id: number; name: string } | null; changes: { field: string; old: unknown; new: unknown }[] }
export interface NcCarried { mark: string; dispatch_id: number; upload_label: string }
export interface NcStatus { need: number; have: number; missing: string[]; carried: NcCarried[]; filled: NcFilled[] }

/** NC status of a BOM (2026-12-10, features/bom-nc-later-plan): parts that need NC, those flagged `nc_missing`
 *  (a row without the flag — legacy or filled — counts as having NC) and the fills made later, newest first. */
export function ncStatusOf(rows: { part_mark: string; profile: string | null; attributes: unknown }[]): NcStatus {
  const need = new Set<string>(), missing = new Set<string>()
  const filled = new Map<string, NcFilled>()
  const carried = new Map<string, NcCarried>()
  for (const r of rows) {
    const attrs = (r.attributes && typeof r.attributes === 'object' ? r.attributes : {}) as { nc_missing?: unknown; nc_history?: unknown; nc_carried_from?: { dispatch_id: number; upload_label: string } }
    for (const h of Array.isArray(attrs.nc_history) ? attrs.nc_history as NcFilled[] : []) {
      filled.set(`${r.part_mark}|${h.at}|${h.file}`, { mark: r.part_mark, file: h.file, at: h.at, by: h.by ?? null, changes: h.changes ?? [] })
    }
    if (!requiresNcFile({ part_mark: r.part_mark, profile: r.profile ?? undefined })) continue
    need.add(r.part_mark)
    if (attrs.nc_missing === true) missing.add(r.part_mark)
    else if (attrs.nc_carried_from) carried.set(r.part_mark, { mark: r.part_mark, ...attrs.nc_carried_from })
  }
  return {
    need: need.size, have: need.size - missing.size, missing: [...missing].sort(),
    carried: [...carried.values()].sort((a, b) => a.mark.localeCompare(b.mark)),
    filled: [...filled.values()].sort((a, b) => b.at.localeCompare(a.at)),
  }
}

/** `bom_part.attributes` of an uploaded row: nc_missing, or the carried NC origin, plus manual_entry (2026-12-10). {} → no attributes. */
function partAttributes(mark: string, prep: Pick<Prepared, 'ncMissing' | 'ncCarried'>, manualEntries: Map<string, ManualEntry>) {
  const attrs = {
    ...(prep.ncMissing.includes(mark) ? { nc_missing: true } : {}),
    ...(prep.ncCarried.has(mark) ? carriedAttributes(prep.ncCarried.get(mark)!) : {}),
    ...(manualEntries.has(mark) ? { manual_entry: manualEntries.get(mark)! } : {}),
  }
  return Object.keys(attrs).length ? { attributes: attrs as unknown as Prisma.InputJsonObject } : {}
}

/** `attributes.manual_entry` of a stored part, or null. */
export function manualEntryOf(attributes: unknown): ManualEntry | null {
  const m = attributes && typeof attributes === 'object' && !Array.isArray(attributes) ? (attributes as { manual_entry?: ManualEntry }).manual_entry : undefined
  return m ?? null
}

const STALE_PREVIEW_MESSAGE = 'มีคนอัปโหลด BOM ของ zone นี้ไปแล้วระหว่างที่ตรวจ — กดอัปโหลดใหม่อีกครั้ง'

@Injectable()
export class BomUploadService {
  private readonly logger = new Logger(BomUploadService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: FileStorageService,
    private readonly parser: XlsxParserService,
    private readonly matching: BomMatchingService,
    private readonly diffService: BomDiffService,
    private readonly moSync: MoBomSyncService,
    private readonly renames: MarkRenameService,
  ) {}

  // ─── Upload ──────────────────────────────────────────────────

  async upload(
    files: FileInput[],
    ncFiles: NcFileInput[],
    projectId: number,
    zoneId: number,
    subZoneId: number | null,
    uid: number,
    uploadMode: 'combined' | 'separate' = 'combined',
    opts: { revs?: RevEdit[]; baseDispatchId?: number | null; userName?: string; renames?: RenamePairInput[]; keep?: KeepChoice; manual?: ManualPartInput[] } = {},
  ) {
    // 1–2. Validate + parse everything (fail fast before any I/O) — same path as preview
    assertNcUploadFiles(ncFiles) // .nc1 name, ≤ 255 chars, ≤ 64 KB — before any read or write
    const scope: UploadScope = { projectId, zoneId, subZoneId }
    await this.assertNcComplete(scope)
    const prep = await this.carryNc(this.prepare(files, ncFiles, uploadMode, opts.manual ?? []), scope)
    const { parsed, dedupedParts } = prep
    const { zone, subZone } = await this.scopeOf({ projectId, zoneId, subZoneId })
    await assertZoneMode(this.prisma, { projectId, zoneId, subZoneId }, uploadMode)

    // 3. Per-mark revs (2026-10-26): recompute the review server-side, refuse a
    //    stale preview, then validate the user's edits — never trust the client.
    //    Keep (2026-12-10): a removed mark the user kept is copied into the new version; the
    //    rest is deleted as before. A kept assembly keeps its parts; a rule-2 part the user
    //    deletes is left out of the snapshots so its rev reflects the dropped link.
    const keep = opts.keep ?? { assemblies: [], parts: [] }
    const partBase = await this.loadPartBase(prep, scope)
    // Manual parts (2026-12-10): parts the Assembly Part List names that no list covers block the save — before any I/O
    const { gaps, prefill } = this.checkGaps(prep, partBase)
    if (gaps.unmatchedAssemblyMarks.length || gaps.unmatchedPartMarks.length) {
      throw new BadRequestException({
        code: 'APL_UNMATCHED',
        message: 'The Assembly Part List names assemblies or parts that are not in the other lists — fix the files or enter the parts manually',
        unmatched_assemblies: gaps.unmatchedAssemblyMarks, unmatched_parts: gaps.unmatchedPartMarks,
      })
    }
    assertNcHavePart(prep.reads, new Set((prep.parsed.get('PART_LIST')?.parts ?? []).map(p => p.part_mark)))
    const manualEntries = manualEntryAttrs(prep.manual, prefill, { id: uid, name: opts.userName ?? '' }, new Date().toISOString())
    const partRows = this.partReview(prep, uploadMode, partBase)
    const keptAsm = new Set(keep.assemblies)
    const keptPart = new Set([...keep.parts, ...partRows.filter(r => r.kind === 'removed' && r.used_by.some(a => keptAsm.has(a))).map(r => r.mark)])
    const dropped = new Set(partRows.filter(r => r.kind === 'removed' && !keptPart.has(r.mark)).map(r => r.mark))
    const { decision, baseDispatchId } = await this.decide(prep, uploadMode, scope, { zoneParts: this.zoneParts(partBase), skip: dropped })
    if (opts.baseDispatchId !== undefined && opts.baseDispatchId !== baseDispatchId) {
      throw new ConflictException(STALE_PREVIEW_MESSAGE)
    }
    const finalRevs = finalizeRevs(decision, opts.revs ?? [])
    const plan = keepPlan({ decision, partRows, keep, renames: opts.renames ?? [] })
    if (plan.errors.length) throw new BadRequestException(plan.errors.join(' · '))

    // 4. Save files to storage (outside the transaction — I/O first). Key is
    //    `bom/<project_code>/<zone_code>/[<subzone_code>/]<name>-rev<n>.<ext>`
    //    with n = the revision this upload will get (latest + 1). Read
    //    non-transactionally on purpose (keep the transaction short); a race
    //    can only make the filename disagree with bom_dispatch.revision.
    const latestForKey = await this.prisma.bom_dispatch.findFirst({
      where: { project_id: projectId, zone_id: zoneId, sub_zone_id: subZoneId },
      orderBy: { revision: 'desc' },
      select: { revision: true },
    })
    const revisionForKey = (latestForKey?.revision ?? 0) + 1

    const savedKeys: { docType: BomDocType; key: string; sha256: string }[] = []

    for (const f of files) {
      const sha256 = crypto.createHash('sha256').update(f.buffer).digest('hex')
      const dot = f.originalname.lastIndexOf('.')
      const base = dot > 0 ? f.originalname.slice(0, dot) : f.originalname
      const ext = dot > 0 ? f.originalname.slice(dot) : ''
      const subZoneSegment = subZone ? `${subZone.code}/` : ''
      const key = `bom/${zone.project.project_code}/${zone.code}/${subZoneSegment}${base}-rev${revisionForKey}${ext}`
      await this.storage.putObject(key, f.buffer, f.mimetype)
      savedKeys.push({ docType: f.docType, key, sha256 })
    }

    // 4b. NC1 files (CPP-ST-046), saved 8 at a time. Key goes into ncSaved BEFORE the write
    //     so a half-written file is cleaned too. Failure rule: before commit the NC files
    //     are deleted; after commit they stay with their bom_nc_file rows.
    const ncSaved: string[] = []
    let committed = false
    try {
      const ncKeys = ncStorageKeys(`bom/${zone.project.project_code}/${zone.code}/${subZone ? `${subZone.code}/` : ''}`, ncFiles.map(f => f.originalname), revisionForKey)
      const ncPlan = ncFiles.map((f, i) => ({
        f,
        key: ncKeys[i],
        sha256: crypto.createHash('sha256').update(f.buffer).digest('hex'),
      }))
      await inBatches(ncPlan, 8, async ({ f, key }) => {
        ncSaved.push(key)
        await this.storage.putObject(key, f.buffer, 'application/octet-stream')
      })

      // 5. Atomic transaction: dispatch + doc_revisions + assemblies + parts + junctions only
      //    Matching runs after commit to avoid long-running transaction timeouts over high-latency DBs.
      const asmList = parsed.get('ASSEMBLY_LIST')
      const asmPartList = parsed.get('ASSEMBLY_PART_LIST')

      const copiedFrom: number[] = [] // dispatches the kept rows were copied from — their paint / progress carry too
      const { dispatchId, assemblyIdByMark, partIdByMark } = await this.prisma.$transaction(async tx => {
        // Stale check again inside the transaction (the first one runs before the
        // file I/O): an upload that landed meanwhile makes the reviewed revs stale.
        const head = await reviewHeadId(tx, { projectId, zoneId, subZoneId })
        // Same row lock as the NC-later save (nc-fill.service): the two cannot interleave. The NC check re-runs under the lock.
        if (head != null) await tx.$queryRaw`SELECT id FROM bom_dispatch WHERE id = ${head} FOR UPDATE`
        if (opts.baseDispatchId !== undefined && head !== opts.baseDispatchId) throw new ConflictException(STALE_PREVIEW_MESSAGE)
        await this.assertNcComplete(scope, tx)
        const latest = await tx.bom_dispatch.findFirst({
          where: { project_id: projectId, zone_id: zoneId, sub_zone_id: subZoneId },
          orderBy: { revision: 'desc' },
          select: { revision: true },
        })
        const revision = (latest?.revision ?? 0) + 1 // unique per upload; users see the upload number (2026-10-26)

        // bom_dispatch
        const d = await tx.bom_dispatch.create({
          data: {
            project_id: projectId,
            zone_id: zoneId,
            sub_zone_id: subZoneId,
            status: 'pending',
            upload_mode: uploadMode,
            revision,
            create_uid: uid,
            write_uid: uid,
          },
        })

        // bom_doc_revision per file
        for (const { docType, key, sha256 } of savedKeys) {
          const f = files.find(x => x.docType === docType)!
          await tx.bom_doc_revision.create({
            data: {
              dispatch_id: d.id,
              doc_type: docType,
              original_filename: f.originalname,
              storage_key: key,
              file_size_bytes: BigInt(f.size),
              file_mime_type: f.mimetype,
              file_checksum_sha256: sha256,
              create_uid: uid,
            },
          })
        }

        if (ncPlan.length) {
          await tx.bom_nc_file.createMany({
            data: ncPlan.map(({ f, key, sha256 }) => ({
              dispatch_id: d.id,
              part_mark: f.originalname.replace(/\.nc1$/i, ''),
              original_filename: f.originalname,
              storage_key: key,
              file_size_bytes: f.buffer.length,
              file_checksum_sha256: sha256,
            })),
          })
        }

        // Deactivate whatever this upload's slot(s) supersede, BEFORE inserting
        // the new rows below — new rows default to status='ACTIVE', so running
        // this first means they can never accidentally match their own
        // deactivation query.
        // - combined mode: this upload IS the whole current truth for the
        //   group — wipe everything currently ACTIVE in scope.
        // - separate mode: only touch the slot(s) this upload actually
        //   contains (MAIN and/or ACC) — an Acc-only upload must never
        //   deactivate Main-slot rows, and vice versa (the bug this whole
        //   plan exists to fix).
        // Assemblies and parts are superseded independently: an
        // assembly-only re-upload must not touch part rows, and vice versa.
        // The scope has no source filter, so this also closes the zone's
        // BOM-page pre-shop — per slot, since pre-shop rows carry their slot
        // (2026-11-25): a MAIN-only Full shop leaves the ACC pre-shop in use.
        if (asmList?.assemblies.length) {
          const slotsTouched = slotsTouchedOf(asmList.assemblies, uploadMode)

          await tx.bom_assembly.updateMany({
            where: {
              status: 'ACTIVE',
              dispatch: { project_id: projectId, zone_id: zoneId, sub_zone_id: subZoneId },
              ...(slotsTouched ? { slot: { in: slotsTouched } } : {}),
            },
            data: { status: 'INACTIVE' },
          })
          // A mark of this upload still in the other slot's pre-shop (put there by hand) is replaced too — never ACTIVE twice (2026-11-25)
          if (slotsTouched) {
            await tx.bom_assembly.updateMany({
              where: { status: 'ACTIVE', assembly_mark: { in: asmList.assemblies.map(a => a.assembly_mark) }, dispatch: { project_id: projectId, zone_id: zoneId, sub_zone_id: subZoneId, source: 'PRE_SHOP', revision: { gte: 1 } } },
              data: { status: 'INACTIVE' },
            })
          }
        }

        if (dedupedParts.length) {
          const slotsTouched = prep.partSlots

          await tx.bom_part.updateMany({
            where: {
              status: 'ACTIVE',
              dispatch: { project_id: projectId, zone_id: zoneId, sub_zone_id: subZoneId },
              ...(slotsTouched ? { slot: { in: slotsTouched } } : {}),
            },
            data: { status: 'INACTIVE' },
          })
          if (slotsTouched) {
            await tx.bom_part.updateMany({
              where: { status: 'ACTIVE', part_mark: { in: dedupedParts.map(p => p.part_mark) }, dispatch: { project_id: projectId, zone_id: zoneId, sub_zone_id: subZoneId, source: 'PRE_SHOP', revision: { gte: 1 } } },
              data: { status: 'INACTIVE' },
            })
          }
        }

        // bom_assembly rows — batch insert, get IDs back in one round-trip
        const assemblyIdByMark = new Map<string, number>()
        if (asmList?.assemblies.length) {
          const rows = await tx.bom_assembly.createManyAndReturn({
            data: asmList.assemblies.map(a => ({
              dispatch_id: d.id,
              assembly_mark: a.assembly_mark,
              name: a.name,
              qty: a.qty,
              weight_kg: a.weight_kg,
              surface_area_m2: a.surface_area_m2,
              length_mm: a.length_mm,
              width_mm: a.width_mm,
              height_mm: a.height_mm,
              slot: a.slot ?? null,
              rev: finalRevs.get(a.assembly_mark)?.rev ?? 0,
              rev_source: finalRevs.get(a.assembly_mark)?.rev_source ?? 'NEW',
              dn_status: finalRevs.get(a.assembly_mark)?.dn_status ?? null,
              create_uid: uid,
              write_uid: uid,
            })),
          })
          for (const row of rows) assemblyIdByMark.set(row.assembly_mark, row.id)
        }

        // bom_part rows — batch insert, get IDs back in one round-trip (deduplicated via NC)
        const partIdByMark = new Map<string, number>()
        if (dedupedParts.length) {
          const rows = await tx.bom_part.createManyAndReturn({
            data: dedupedParts.map(p => ({
              dispatch_id: d.id,
              part_mark: p.part_mark,
              description: p.description,
              profile: p.profile,
              grade: p.grade,
              qty: p.qty,
              length_mm: p.length_mm,
              weight_kg: p.weight_kg,
              slot: p.slot ?? null,
              ...partAttributes(p.part_mark, prep, manualEntries),
              create_uid: uid,
              write_uid: uid,
            })),
          })
          for (const row of rows) partIdByMark.set(row.part_mark, row.id)
        }

        // Kept parts (2026-12-10): each removed part the user kept is copied into this version as an
        // ACTIVE row, every column as it was. Never matched or NC-checked — product_id is copied too.
        const zoneScope = { project_id: projectId, zone_id: zoneId, sub_zone_id: subZoneId }
        const partCopies = plan.partIds.length ? await tx.bom_part.findMany({ where: { id: { in: plan.partIds }, dispatch: zoneScope } }) : []
        const copyParts = partCopies.filter((p, i) => !partIdByMark.has(p.part_mark) && partCopies.findIndex(q => q.part_mark === p.part_mark) === i)
        if (copyParts.length) {
          const rows = await tx.bom_part.createManyAndReturn({
            data: copyParts.map(p => ({
              dispatch_id: d.id, part_mark: p.part_mark, description: p.description, profile: p.profile, grade: p.grade, qty: p.qty,
              length_mm: p.length_mm, weight_kg: p.weight_kg, attributes: p.attributes ?? {}, status: 'ACTIVE', slot: p.slot,
              product_id: p.product_id, match_status: p.match_status, create_uid: uid, write_uid: uid,
            })),
          })
          for (const row of rows) partIdByMark.set(row.part_mark, row.id)
        }
        // Stored NC1 of the parts that got their NC values from an earlier row (carried, BDT-D-05; or kept, 2026-12-10):
        // the new row points at that row's stored file — a copy of its bom_nc_file row, same storage key, no file copy.
        await copyStoredNc(tx, d.id, new Map([
          ...[...prep.ncCarried].map(([mark, c]) => [mark, c.source_dispatch_id] as const),
          ...copyParts.map(p => [p.part_mark, p.dispatch_id] as const),
        ].filter(([, src]) => src != null) as [string, number][])) // never a mark of this upload's NC files (NC_NO_PART / ncMissing)
        const keptAsmSrc = plan.asmIds.length
          ? await tx.bom_assembly.findMany({ where: { id: { in: plan.asmIds }, dispatch: zoneScope }, include: { assembly_parts: { include: { part: { select: { part_mark: true } } } } } })
          : []
        const copyAsm = keptAsmSrc.filter((a, i) => keptAsmSrc.findIndex(q => q.assembly_mark === a.assembly_mark) === i)

        // A part the junctions name that this upload's Part List lacks links to the zone's ACTIVE row of
        // that mark (a kept copy, or a row of a slot this upload does not replace). Only when a Part List came.
        const aplRows = asmPartList?.assemblyParts ?? []
        const wantMarks = new Set<string>([
          ...(dedupedParts.length ? aplRows.filter(j => assemblyIdByMark.has(j.assembly_mark)).map(j => j.part_mark) : []),
          ...copyAsm.flatMap(a => a.assembly_parts.map(ap => ap.part.part_mark)),
        ])
        const needFallback = [...wantMarks].filter(m => !partIdByMark.has(m))
        const fallbackId = new Map<string, number>()
        if (needFallback.length) {
          const rows = await tx.bom_part.findMany({ where: { status: 'ACTIVE', part_mark: { in: needFallback }, dispatch: zoneScope }, select: { id: true, part_mark: true }, orderBy: { id: 'desc' } })
          for (const r of rows) if (!fallbackId.has(r.part_mark)) fallbackId.set(r.part_mark, r.id)
        }
        const partIdOf = (mark: string) => partIdByMark.get(mark) ?? fallbackId.get(mark)

        // bom_assembly_part junctions — batch insert
        if (aplRows.length) {
          const assemblyMarks = new Set(assemblyIdByMark.keys())
          const partMarks = new Set([...partIdByMark.keys(), ...(dedupedParts.length ? fallbackId.keys() : [])])
          const mismatches = findMismatchedJunctions(aplRows, assemblyMarks, partMarks)
          const mismatchKeys = new Set(mismatches.map(m => `${m.assembly_mark}\0${m.part_mark}`))
          for (const m of mismatches) {
            this.logger.warn(
              `junction skipped — no match for assembly_mark="${m.assembly_mark}" (found=${m.assembly_found}), ` +
              `part_mark="${m.part_mark}" (found=${m.part_found})`,
            )
          }
          // bom_assembly_part has a unique (assembly_id, part_id) constraint —
          // a duplicate pair here (e.g. the same part legitimately re-listed
          // twice for one assembly in the source file, or two Assembly Part
          // List rows resolving to the same pair) would otherwise crash the
          // whole upload. Keep the first occurrence, log the rest.
          const seenPairs = new Set<string>()
          const junctions: { assembly_id: number; part_id: number; qty: number; sequence?: number; create_uid: number }[] = []
          for (const ap of aplRows) {
            if (mismatchKeys.has(`${ap.assembly_mark}\0${ap.part_mark}`)) continue
            const assembly_id = assemblyIdByMark.get(ap.assembly_mark)!
            const part_id = partIdOf(ap.part_mark)!
            const pairKey = `${assembly_id}\0${part_id}`
            if (seenPairs.has(pairKey)) {
              this.logger.warn(
                `junction duplicate skipped — assembly_mark="${ap.assembly_mark}" already linked to part_mark="${ap.part_mark}"`,
              )
              continue
            }
            seenPairs.add(pairKey)
            junctions.push({ assembly_id, part_id, qty: ap.qty ?? 1, sequence: ap.sequence, create_uid: uid })
          }
          if (junctions.length) await tx.bom_assembly_part.createMany({ data: junctions })
        }

        // Kept assemblies: copied as ACTIVE rows (rev, qty, size, weight, slot, product as they were) with their links.
        // Added to assemblyIdByMark after the junctions above so the uploaded Assembly Part List never links to them.
        if (copyAsm.length) {
          const rows = await tx.bom_assembly.createManyAndReturn({
            data: copyAsm.map(a => ({
              dispatch_id: d.id, assembly_mark: a.assembly_mark, name: a.name, qty: a.qty, weight_kg: a.weight_kg, surface_area_m2: a.surface_area_m2,
              length_mm: a.length_mm, width_mm: a.width_mm, height_mm: a.height_mm, attributes: a.attributes ?? {}, status: 'ACTIVE', slot: a.slot,
              rev: a.rev, rev_source: a.rev_source, dn_status: a.dn_status, product_id: a.product_id, match_status: a.match_status, create_uid: uid, write_uid: uid,
            })),
          })
          const newIdOf = new Map(rows.map(r => [r.assembly_mark, r.id]))
          const links = copyAsm.flatMap(a => a.assembly_parts.flatMap(ap => {
            const part_id = partIdOf(ap.part.part_mark)
            if (part_id == null) {
              this.logger.warn(`kept assembly ${a.assembly_mark}: part ${ap.part.part_mark} has no ACTIVE row — link not copied`)
              return []
            }
            return [{ assembly_id: newIdOf.get(a.assembly_mark)!, part_id, qty: ap.qty, sequence: ap.sequence, create_uid: uid }]
          }))
          if (links.length) await tx.bom_assembly_part.createMany({ data: links, skipDuplicates: true })
          for (const r of rows) assemblyIdByMark.set(r.assembly_mark, r.id)
          copiedFrom.push(...copyAsm.map(a => a.dispatch_id))
        }
        copiedFrom.push(...copyParts.map(p => p.dispatch_id))

        // A kept part's total qty (bom_part.qty = Part List total, pieces for the whole zone) follows the new version:
        // Σ over ACTIVE assemblies linking it of assembly qty × link qty (link qty = per set). Parts of this upload's
        // Part List / NC are never touched. No link left → keeps its old qty. (Tao 2026-12-10, option a)
        if (copyParts.length) {
          const copyIdBySource = new Map(copyParts.map(p => [p.id, partIdByMark.get(p.part_mark)!]))
          const targetOf = new Map<number, number>() // any row id of the part (copy or source) → the copy
          for (const [src, copy] of copyIdBySource) { targetOf.set(src, copy); targetOf.set(copy, copy) }
          const linked = await tx.bom_assembly_part.findMany({
            where: { part_id: { in: [...targetOf.keys()] }, assembly: { status: 'ACTIVE' } },
            select: { part_id: true, qty: true, assembly: { select: { qty: true } } },
          })
          const total = new Map<number, number>()
          for (const l of linked) {
            const copy = targetOf.get(l.part_id)!
            total.set(copy, (total.get(copy) ?? 0) + Number(l.assembly.qty ?? 0) * Number(l.qty))
          }
          for (const [copy, qty] of total) await tx.bom_part.update({ where: { id: copy }, data: { qty: Math.round(qty * 1000) / 1000 } })
        }

        // Determine initial status based on file presence (matching runs after commit)
        const asmTotal = (asmList?.assemblies.length ?? 0) + copyAsm.length
        const partTotal = dedupedParts.length + copyParts.length
        const status = asmTotal > 0 && partTotal > 0 ? 'complete' : asmTotal > 0 || partTotal > 0 ? 'partial' : 'pending'

        await tx.bom_dispatch.update({
          where: { id: d.id },
          data: {
            status,
            assembly_total: asmList ? asmTotal : null,
            part_total: partTotal || null,
            write_uid: uid,
          },
        })

        return { dispatchId: d.id, assemblyIdByMark, partIdByMark }
      }, { timeout: 30000 })
      committed = true

      // 5. Product matching — runs outside transaction to avoid timeout on high-latency DBs
      if (asmList?.assemblies.length) {
        const asmRows = asmList.assemblies.map(a => ({
          id: assemblyIdByMark.get(a.assembly_mark)!,
          assembly_mark: a.assembly_mark,
          name: a.name ?? '',
          weight_kg: a.weight_kg ?? null,
          surface_area_m2: a.surface_area_m2 ?? null,
        })).filter(r => r.id)
        await this.matching.matchAssemblies(this.prisma, asmRows, projectId, uid)
      }

      if (dedupedParts.length) {
        const partRows = dedupedParts.map(p => ({
          id: partIdByMark.get(p.part_mark)!,
          part_mark: p.part_mark,
          profile: p.profile ?? null,
          grade: p.grade ?? null,
          weight_kg: p.weight_kg ?? null,
          length_mm: p.length_mm ?? null,
        })).filter(r => r.id)
        await this.matching.matchParts(this.prisma, partRows, projectId, uid)
      }

      await this.matching.enforceStandardIntegrity(this.prisma, dispatchId, uid)

      // Auto-create custom products for all still-unmatched assemblies
      await this.matching.autoCreateCustomProducts(dispatchId, projectId, zoneId, uid)

      // Carry forward paint config from previous version (same zone)
      await this.carryForwardPaintConfig(dispatchId, projectId, zoneId, subZoneId, assemblyIdByMark, [...new Set(copiedFrom)])

      // Carry forward manual progress (Sprint 24) — same rationale as paint:
      // without this, every BOM re-upload silently wipes what users entered.
      await this.carryForwardProgress(dispatchId, projectId, zoneId, subZoneId, assemblyIdByMark, [...new Set(copiedFrom)])

      // WO BOM-Version Hold (T02) used to auto-flip an affected WO to ON_HOLD
      // here, post-commit. Multi-mark redesign (2026-09-17): hold is manual only
      // now (factory admin/manager action via POST /wo/:id/hold) — a BOM upload
      // never touches work_order state any more. See WorkOrdersService for the
      // per-mark warning/accept/remove-mark flow that replaces the old auto-hold.

      // Rename pairs from the review page (QA-05, 2026-11-30): paired BEFORE the MO
      // sync so the MO History says "renamed" once, not "removed" then "renamed".
      // A failed pairing never fails the upload — the user can pair on the BOM page.
      let renamesSaved: boolean | undefined
      if (opts.renames?.length) {
        try {
          await this.renames.pair(dispatchId, opts.renames, uid, opts.userName ?? `uid:${uid}`, { sync: false })
          renamesSaved = true
        } catch (err) {
          renamesSaved = false
          this.logger.warn(`Rename pairing after upload ${dispatchId} failed: ${err instanceof Error ? err.message : String(err)}`)
        }
      }

      // The zone's MO follows the BOM: sync after the commit, in its own transaction;
      // a sync failure is logged and never fails the upload.
      await afterBomChange(this.moSync, { projectId, zoneId, subZoneId }, opts.userName ?? `uid:${uid}`, this.logger)
      const saved = await this.findOne(dispatchId)
      return renamesSaved === undefined ? saved : { ...saved, renames_saved: renamesSaved }
    } catch (err) {
      // Before commit: delete this upload's files (BOM .xlsx and NC1). After commit the
      // bom_doc_revision / bom_nc_file rows stay, so their files stay too (CPP-D-87 a).
      if (!committed) {
        for (const { key } of savedKeys) {
          try { await this.storage.delete(key) } catch {}
        }
        await inBatches(ncSaved, 8, async key => {
          try { await this.storage.delete(key) } catch {}
        })
      }
      throw err
    }
  }

  // Parse every file, deriving one contract number per MAIN/ACC/combined group
  // from that group's Assembly List file and reusing it for the sibling
  // Assembly Part List / Part List files. Those sibling files sometimes omit
  // the contract-number preamble entirely, or spell it differently, so letting
  // each file re-extract it independently is unreliable — see xlsx-parser
  // .service.ts's peekContractNo/extractContractNo.
  private parseAllFiles(files: FileInput[]): Map<BomDocType, ParsedBomFile> {
    files = files.filter(f => !isDispatchNote(f.docType)) // read by prepare(), never by the Tekla list parser
    const groupOf = (docType: BomDocType): 'MAIN' | 'ACC' | 'COMBINED' =>
      docType.startsWith('MAIN_') ? 'MAIN' : docType.startsWith('ACC_') ? 'ACC' : 'COMBINED'
    const assemblyListTypeOf = (group: 'MAIN' | 'ACC' | 'COMBINED'): BomDocType =>
      group === 'MAIN' ? 'MAIN_ASSEMBLY_LIST' : group === 'ACC' ? 'ACC_ASSEMBLY_LIST' : 'ASSEMBLY_LIST'

    const contractNoByGroup = new Map<'MAIN' | 'ACC' | 'COMBINED', string>()
    for (const f of files) {
      const group = groupOf(f.docType)
      if (f.docType === assemblyListTypeOf(group)) {
        contractNoByGroup.set(group, this.parser.peekContractNo(f.buffer))
      }
    }

    const parsed = new Map<BomDocType, ParsedBomFile>()
    for (const f of files) {
      const contractNo = contractNoByGroup.get(groupOf(f.docType))
      parsed.set(f.docType, this.parser.parse(f.buffer, f.docType, contractNo))
    }
    return parsed
  }

  /** Returns the box of a shared Part List (only one slot sent one), else null. */
  private mergeSeparateDocTypes(parsed: Map<BomDocType, ParsedBomFile>): SlotName | null {
    const sharedFrom: SlotName | null = parsed.has('MAIN_PART_LIST') === parsed.has('ACC_PART_LIST') ? null : parsed.has('MAIN_PART_LIST') ? 'MAIN' : 'ACC'
    const merge = (mainKey: BomDocType, accKey: BomDocType, targetKey: BomDocType) => {
      const main = parsed.get(mainKey)
      const acc = parsed.get(accKey)
      if (!main && !acc) return
      parsed.set(targetKey, {
        docType: targetKey,
        // Tag each row with which slot it came from — downstream (insert +
        // supersession) needs this to scope an Acc-only re-upload so it never
        // deactivates Main-slot rows, and vice versa. Junction rows
        // (assemblyParts) don't get a slot — they inherit validity implicitly
        // via their assembly_id/part_id FKs.
        assemblies: [
          ...(main?.assemblies ?? []).map(a => ({ ...a, slot: 'MAIN' as const })),
          ...(acc?.assemblies ?? []).map(a => ({ ...a, slot: 'ACC' as const })),
        ],
        parts: [
          ...(main?.parts ?? []).map(p => ({ ...p, slot: 'MAIN' as const })),
          ...(acc?.parts ?? []).map(p => ({ ...p, slot: 'ACC' as const })),
        ],
        assemblyParts: [...(main?.assemblyParts ?? []), ...(acc?.assemblyParts ?? [])],
      })
      parsed.delete(mainKey)
      parsed.delete(accKey)
    }
    merge('MAIN_ASSEMBLY_LIST', 'ACC_ASSEMBLY_LIST', 'ASSEMBLY_LIST')
    merge('MAIN_ASSEMBLY_PART_LIST', 'ACC_ASSEMBLY_PART_LIST', 'ASSEMBLY_PART_LIST')
    merge('MAIN_PART_LIST', 'ACC_PART_LIST', 'PART_LIST')
    const partList = parsed.get('PART_LIST')
    if (sharedFrom && partList) {
      partList.parts = retagSharedParts(partList.parts, parsed.get('ASSEMBLY_LIST')?.assemblies ?? [], parsed.get('ASSEMBLY_PART_LIST')?.assemblyParts ?? [], sharedFrom)
    }
    return sharedFrom
  }

  /** Validate + parse every file the way save stores it (NC-merged parts). Shared by preview and upload. */
  private prepare(files: FileInput[], ncFiles: NcFileInput[], uploadMode: 'combined' | 'separate', manual: ManualPartInput[] = []): Prepared {
    this.validateFiles(files)
    const parsed = this.parseAllFiles(files)
    const sharedFrom = uploadMode === 'separate' ? this.mergeSeparateDocTypes(parsed) : null

    // Manual parts (2026-12-10) stand in for Part List rows: from here every step treats them like file rows
    if (manual.length) {
      const partList = parsed.get('PART_LIST') ?? { docType: 'PART_LIST' as const, assemblies: [], parts: [], assemblyParts: [] }
      const slots = this.slotMapOf(parsed, manual.map(r => r.part_mark), sharedFrom)
      parsed.set('PART_LIST', { ...partList, parts: [...partList.parts, ...manualToParts(manual, slots)] })
    }

    const reads = readNcFiles(ncFiles)
    const ncMap = new Map<string, NcDetail>([...reads].map(([m, r]) => [m, r.nc]))
    const rawPartList = parsed.get('PART_LIST')
    // "Part List" = this upload's deduped Part List parts (Separate: MAIN + ACC, or the one shared list)
    const uniquePartsByMark = new Map<string, ParsedPart>()
    for (const p of rawPartList?.parts ?? []) if (!uniquePartsByMark.has(p.part_mark)) uniquePartsByMark.set(p.part_mark, p)
    // An NC file of a part the Part List lacks but the Assembly Part List names is not "no part": the user can still
    // enter it by hand — the strict check runs again once the gaps are closed (preview / save).
    const aplPartMarks = (parsed.get('ASSEMBLY_PART_LIST')?.assemblyParts ?? []).map(j => j.part_mark)
    assertNcHavePart(reads, new Set([...uniquePartsByMark.keys(), ...aplPartMarks]))
    // Missing NC no longer blocks (BDT-D-01): the review lists it, the rows are flagged, NC comes later from the BOM page
    const ncMissing = [...uniquePartsByMark.values()].filter(p => requiresNcFile(p) && !ncMap.has(p.part_mark)).map(p => p.part_mark).sort()
    const dedupedParts = this.buildDedupedParts(rawPartList?.parts ?? [], ncMap)
    // a shared Part List stands for every slot this upload sends assemblies for, plus its own box
    const partSlots = uploadMode === 'combined' ? null : [...new Set([
      ...(slotsTouchedOf(dedupedParts, uploadMode) ?? []),
      ...(sharedFrom && dedupedParts.length ? [sharedFrom, ...(slotsTouchedOf(parsed.get('ASSEMBLY_LIST')?.assemblies ?? [], uploadMode) ?? [])] : []),
    ])]
    return { parsed, dedupedParts, partSlots, ncMissing, ncCarried: new Map(), ncWarnings: [], dn: this.readDispatchNotes(files), ncProfileMismatches: ncProfileMismatches(rawPartList?.parts ?? [], ncMap), reads, sharedFrom, manual }
  }

  /** BDT-D-05 (2026-12-10): a Part List part that needs NC but has no NC file in this upload takes the NC values of the
   *  zone's current ACTIVE row of the same mark (BOM_UPLOAD; same slot first), if that row has NC data. Runs before
   *  the review diff, so an unchanged part shows no change. No previous row, or one still `nc_missing` → stays missing. */
  private async carryNc(prep: Prepared, scope: UploadScope): Promise<Prepared> {
    if (!prep.ncMissing.length) return prep
    const prev = await this.prisma.bom_part.findMany({
      where: { status: 'ACTIVE', part_mark: { in: prep.ncMissing }, dispatch: { project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId, source: 'BOM_UPLOAD' } },
      select: { id: true, dispatch_id: true, part_mark: true, slot: true, profile: true, grade: true, qty: true, length_mm: true, weight_kg: true, attributes: true },
      orderBy: { id: 'desc' },
    })
    if (!prev.length) return prep
    const nos = await uploadNumbersOf(this.prisma, [...new Set(prev.map(r => r.dispatch_id))])
    const partListQty = new Map<string, number>()
    for (const p of prep.parsed.get('PART_LIST')?.parts ?? []) partListQty.set(p.part_mark, (partListQty.get(p.part_mark) ?? 0) + (p.qty ?? 0))
    const carried = new Map<string, NcCarriedFrom>()
    const warnings = [...prep.ncWarnings]
    const dedupedParts = prep.dedupedParts.map(p => {
      if (!prep.ncMissing.includes(p.part_mark)) return p
      const rows = prev.filter(r => r.part_mark === p.part_mark && (r.attributes as { nc_missing?: unknown } | null)?.nc_missing !== true)
      const row = rows.find(r => (r.slot ?? null) === (p.slot ?? null)) ?? rows[0]
      if (!row) return p
      const attrs = (row.attributes && typeof row.attributes === 'object' && !Array.isArray(row.attributes) ? row.attributes : {}) as { nc_carried_from?: { dispatch_id: number; upload_label: string }; nc_history?: unknown[] }
      const origin = attrs.nc_carried_from
      const from = origin ?? { dispatch_id: row.dispatch_id, upload_label: nos.has(row.dispatch_id) ? `v.${nos.get(row.dispatch_id)}` : `#${row.dispatch_id}` }
      carried.set(p.part_mark, { ...from, nc_history: Array.isArray(attrs.nc_history) ? attrs.nc_history : [], source_dispatch_id: row.dispatch_id })
      const qty = row.qty == null ? null : Number(row.qty)
      const plQty = partListQty.get(p.part_mark) ?? 0
      if (qty != null && plQty > 0 && plQty !== qty) warnings.push(`${p.part_mark}: Part List qty ${plQty}, NC (previous version) qty ${qty} — upload a new NC if the quantity changed`)
      return mergeNc(p, ncDetailOfRow(p.part_mark, row))
    })
    return { ...prep, dedupedParts, ncCarried: carried, ncWarnings: warnings, ncMissing: prep.ncMissing.filter(m => !carried.has(m)) }
  }

  /** Every Dispatch Note of the upload, merged; each row keeps its slot (MAIN / ACC / null = combined). */
  private readDispatchNotes(files: FileInput[]): Prepared['dn'] {
    const dnFiles = files.filter(f => isDispatchNote(f.docType))
    if (!dnFiles.length) return null
    const marks: DnRev[] = []
    const warnings: string[] = []
    for (const f of dnFiles) {
      const slot = dnSlotOf(f.docType)
      const r = parseDispatchNoteRevs(f.buffer)
      marks.push(...r.marks.map(m => ({ ...m, slot })))
      warnings.push(...(slot ? r.warnings.map(w => `Dispatch Note ${slot === 'MAIN' ? 'Main' : 'Acc'}: ${w}`) : r.warnings))
    }
    const inMain = new Set(marks.filter(m => m.slot === 'MAIN').map(m => m.mark))
    const both = marks.filter(m => m.slot === 'ACC' && inMain.has(m.mark)).map(m => m.mark)
    if (both.length) warnings.push(`${both.join(', ')}: อยู่ใน Dispatch Note ทั้ง Main และ Acc — ใช้ rev จาก Dispatch Note ของช่องที่ mark นั้นอยู่`)
    return { marks, warnings }
  }

  /** Slot of each mark: Separate takes the slot of the assemblies that use it, else the Part List's box (MAIN when none sent); Combined has none. */
  private slotMapOf(parsed: Map<BomDocType, ParsedBomFile>, marks: string[], sharedFrom: SlotName | null): Map<string, SlotName | null> {
    if (!parsed.get('ASSEMBLY_LIST')?.assemblies.some(a => a.slot)) return new Map()
    const tagged = retagSharedParts(marks.map(part_mark => ({ part_mark, slot: null as SlotName | null })), parsed.get('ASSEMBLY_LIST')?.assemblies ?? [], parsed.get('ASSEMBLY_PART_LIST')?.assemblyParts ?? [], sharedFrom ?? 'MAIN')
    return new Map(tagged.map(t => [t.part_mark, t.slot ?? null]))
  }

  /** The gaps of this upload (parts / assemblies nothing covers) and the manual prefill. A manual row nothing needs, a
   *  mark sent twice, or a missing Length (BDT-D-08) → 400 MANUAL_PARTS_INVALID. `zone parts` = rule 2 of the keep feature. */
  private checkGaps(prep: Prepared, partBase: Awaited<ReturnType<BomUploadService['loadPartBase']>>) {
    const gaps = uploadGaps(prep.parsed, this.zoneParts(partBase), prep.manual.map(r => r.part_mark))
    const missingLength = manualMissingLength(prep.manual, new Set(prep.reads.keys()))
    if (gaps.manualNotNeeded.length || gaps.duplicates.length || missingLength.length) {
      throw new BadRequestException({
        code: 'MANUAL_PARTS_INVALID',
        message: 'The manual parts do not match what the files need — reopen the manual parts form and try again',
        not_needed: gaps.manualNotNeeded, duplicates: gaps.duplicates, missing_length: missingLength,
      })
    }
    const prefill = manualPrefill(prep.parsed, gaps.needManual, prep.reads, this.slotMapOf(prep.parsed, gaps.needManual, prep.sharedFrom))
    return { gaps, prefill }
  }

  /** The zone's current BOM per mark (its ACTIVE real-upload rows) + which of them this upload removes.
   *  A slot with no Full shop yet takes the latest BOM-page pre-shop's rows instead (2026-11-25). */
  private async loadRevBase(scope: UploadScope, slots: ('MAIN' | 'ACC')[] | null, hasAssemblies: boolean, marks: string[] = []) {
    const dispatchScope = { project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId, source: 'BOM_UPLOAD' }
    const select = {
      id: true, assembly_mark: true, name: true, qty: true, length_mm: true, width_mm: true, height_mm: true, weight_kg: true, surface_area_m2: true, rev: true, slot: true,
      assembly_parts: { select: { qty: true, part: { select: { part_mark: true, description: true, profile: true, grade: true, length_mm: true, weight_kg: true } } } },
    } as const
    const [head, rows, pre] = await Promise.all([
      reviewHeadId(this.prisma, scope),
      this.prisma.bom_assembly.findMany({ where: { status: 'ACTIVE', dispatch: dispatchScope }, select }),
      this.preshopBase(scope, slots),
    ])
    // read by dispatch id, not ACTIVE: an earlier Full shop of the other slot may have closed some of them
    // + this upload's marks still ACTIVE in the pre-shop's other slot (the save closes them too)
    const preRows = pre ? await this.prisma.bom_assembly.findMany({
      where: { dispatch_id: pre.dispatchId, ...(pre.slots ? { OR: [{ slot: { in: pre.slots } }, { status: 'ACTIVE', assembly_mark: { in: marks } }] } : {}) }, select,
    }) : []
    const toPrev = (r: (typeof rows)[number], preshop: boolean): PrevMark => ({ ...snapshot(r, r.assembly_parts.map(ap => partLine(ap.part, ap.qty))), id: r.id, rev: r.rev, slot: r.slot, ...(preshop && { preshop: true }) })
    const previous: PrevMark[] = [...rows.map(r => toPrev(r, false)), ...preRows.map(r => toPrev(r, true))]
    // Same rule as the save's deactivation: no Assembly List → nothing removed;
    // separate mode → only the touched slot(s).
    const removable = (p: PrevMark) => hasAssemblies && (slots == null || (p.slot != null && (slots as string[]).includes(p.slot)))
    return { baseDispatchId: head, previous, removable }
  }

  /** The latest BOM-page pre-shop and the slots that still have no Full shop (combined: the zone has none). */
  private async preshopBase(scope: UploadScope, slots: ('MAIN' | 'ACC')[] | null): Promise<{ dispatchId: number; slots: ('MAIN' | 'ACC')[] | null } | null> {
    const zone = { project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId }
    const pre = await this.prisma.bom_dispatch.findFirst({
      where: { ...zone, source: 'PRE_SHOP', revision: { gte: 1 }, status: { not: 'error' } }, orderBy: { id: 'desc' }, select: { id: true },
    })
    if (!pre) return null
    if (slots == null) {
      const full = await this.prisma.bom_dispatch.findFirst({ where: { ...zone, source: 'BOM_UPLOAD' }, select: { id: true } })
      return full ? null : { dispatchId: pre.id, slots: null }
    }
    if (!slots.length) return null
    const onFull = await this.prisma.bom_assembly.findMany({ where: { dispatch: { ...zone, source: 'BOM_UPLOAD' }, slot: { in: slots } }, select: { slot: true }, distinct: ['slot'] })
    const open = slots.filter(s => !onFull.some(r => r.slot === s))
    return open.length ? { dispatchId: pre.id, slots: open } : null
  }

  private async decide(prep: Prepared, uploadMode: 'combined' | 'separate', scope: UploadScope, opts: { zoneParts?: ParsedPart[]; skip?: Set<string> } = {}): Promise<{ decision: RevDecision; baseDispatchId: number | null }> {
    const assemblies = prep.parsed.get('ASSEMBLY_LIST')?.assemblies ?? []
    const junctions = prep.parsed.get('ASSEMBLY_PART_LIST')
    const base = await this.loadRevBase(scope, slotsTouchedOf(assemblies, uploadMode), assemblies.length > 0, assemblies.map(a => a.assembly_mark))
    // Separate mode: each mark keeps its slot so it reads its own slot's Dispatch Note.
    const slotOf = new Map(assemblies.map(a => [a.assembly_mark, a.slot ?? null]))
    // Rule 2 (2026-12-10): a part the Assembly Part List names but the Part List lacks takes the zone's earlier data
    // (assuming it is kept) so the assembly does not look changed; `skip` = the ones the user deletes (save).
    const parts = junctions && prep.dedupedParts.length ? fillMissingParts(junctions.assemblyParts, prep.dedupedParts, opts.zoneParts ?? [], opts.skip) : prep.dedupedParts
    const current = snapshotsFromUpload(assemblies, junctions?.assemblyParts ?? [], parts).map(c => ({ ...c, slot: slotOf.get(c.mark) ?? null }))
    // No Assembly Part List, or no Part List to build the part lines from, in this
    // upload → parts can't be compared; compare assemblies only.
    const blankParts = !junctions || !prep.parsed.get('PART_LIST')
    const decision = decideRevs({ current, previous: base.previous, removable: base.removable, dn: prep.dn?.marks ?? null, uploadedParts: prep.dedupedParts, blankParts })
    return { decision, baseDispatchId: base.baseDispatchId }
  }

  /** The zone's current parts: its ACTIVE real-upload rows, plus the BOM-page pre-shop's rows of a slot with no Full shop yet (2026-11-25). */
  private async loadPartBase(prep: Prepared, scope: UploadScope) {
    const select = { id: true, part_mark: true, slot: true, description: true, profile: true, grade: true, length_mm: true, weight_kg: true, assembly_parts: { select: { assembly: { select: { assembly_mark: true, status: true, slot: true } } } } } as const
    const [full, pre] = await Promise.all([
      this.prisma.bom_part.findMany({ where: { status: 'ACTIVE', dispatch: { project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId, source: 'BOM_UPLOAD' } }, select }),
      this.preshopBase(scope, prep.partSlots),
    ])
    // first Full shop of a slot: that slot's pre-shop parts are the base too (2026-11-25)
    return pre ? [...full, ...await this.prisma.bom_part.findMany({
      where: { dispatch_id: pre.dispatchId, ...(pre.slots ? { OR: [{ slot: { in: pre.slots } }, { status: 'ACTIVE', part_mark: { in: prep.dedupedParts.map(p => p.part_mark) } }] } : {}) }, select,
    })] : full
  }

  /** The base rows as Part List rows — what a part the upload does not send still holds (rule 2, 2026-12-10). */
  private zoneParts(rows: Awaited<ReturnType<BomUploadService['loadPartBase']>>): ParsedPart[] {
    const num = (v: unknown) => (v == null ? undefined : Number(v))
    return rows.map(p => ({ part_mark: p.part_mark, description: p.description ?? undefined, profile: p.profile ?? undefined, grade: p.grade ?? undefined, length_mm: num(p.length_mm), weight_kg: num(p.weight_kg) }))
  }

  /** Parts this upload would remove (same supersede rule as save) and new parts — each gets a
   *  rename / delete / keep decision in the review, like marks (2026-11-23, Tao; keep 2026-12-10). */
  private partReview(prep: Prepared, uploadMode: 'combined' | 'separate', rows: Awaited<ReturnType<BomUploadService['loadPartBase']>>): PartReviewRow[] {
    const assemblies = prep.parsed.get('ASSEMBLY_LIST')?.assemblies ?? []
    const partSlots = prep.partSlots
    const asmSlots = slotsTouchedOf(assemblies, uploadMode)
    const asSlot = (v: string | null | undefined) => (v === 'MAIN' || v === 'ACC' ? v : null)
    // an assembly the save keeps: no Assembly List in this upload, or (separate) its slot isn't uploaded
    const kept = (a: { status: string; slot: string | null }) => a.status === 'ACTIVE' && (!assemblies.length || (asmSlots != null && !(asmSlots as string[]).includes(a.slot ?? '')))
    const previous: PrevPart[] = rows.map(p => ({
      id: p.id, mark: p.part_mark, slot: asSlot(p.slot), profile: p.profile, grade: p.grade,
      length_mm: p.length_mm == null ? null : Number(p.length_mm), weight_kg: p.weight_kg == null ? null : Number(p.weight_kg),
      used_by_kept_assembly: (p.assembly_parts ?? []).some(ap => kept(ap.assembly)),
      used_by: [...new Set((p.assembly_parts ?? []).filter(ap => ap.assembly.status === 'ACTIVE').map(ap => ap.assembly.assembly_mark))],
    }))
    const apl = prep.parsed.get('ASSEMBLY_PART_LIST')?.assemblyParts ?? []
    const aplUsedBy = new Map<string, string[]>()
    for (const j of apl) aplUsedBy.set(j.part_mark, [...new Set([...(aplUsedBy.get(j.part_mark) ?? []), j.assembly_mark])])
    return decideParts({
      previous,
      current: prep.dedupedParts.map(p => ({ ...p, slot: asSlot(p.slot) })),
      // same as the save: no Part List → nothing removed; separate → only the uploaded slot(s)
      removable: p => prep.dedupedParts.length > 0 && (partSlots == null || (p.slot != null && (partSlots as string[]).includes(p.slot))),
      referenced: new Set(apl.map(j => j.part_mark)),
      aplUsedBy,
    })
  }

  /** The zone must belong to the project and the sub-zone to the zone — the client's pairing is never trusted (2026-10-28). */
  private async scopeOf({ projectId, zoneId, subZoneId }: UploadScope) {
    const zone = await this.prisma.project_zone.findUnique({
      where: { id: zoneId },
      select: { code: true, project_id: true, project: { select: { project_code: true } } },
    })
    if (!zone || zone.project_id !== projectId) throw new BadRequestException('zone นี้ไม่ได้อยู่ใน project ที่เลือก')
    const subZone = subZoneId
      ? await this.prisma.sub_zone.findUnique({ where: { id: subZoneId }, select: { code: true, zone_id: true } })
      : null
    if (subZoneId && (!subZone || subZone.zone_id !== zoneId)) throw new BadRequestException('sub-zone นี้ไม่ได้อยู่ใน zone ที่เลือก')
    return { zone, subZone }
  }

  /** BDT-D-09 (Tao 2026-12-10): a new BOM revision cannot be uploaded while the zone's current BOM still has parts without NC
   *  (any slot — zone-wide). The first upload of a zone has no BOM yet, so it passes. Runs before any parsing or I/O. */
  private async assertNcComplete(scope: UploadScope, db: Pick<PrismaService, 'bom_part'> | Prisma.TransactionClient = this.prisma) {
    const rows = await db.bom_part.findMany({
      where: { status: 'ACTIVE', attributes: { path: ['nc_missing'], equals: true }, dispatch: { project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId, source: 'BOM_UPLOAD' } },
      select: { part_mark: true, attributes: true },
    })
    const parts = [...new Set(rows.filter(r => (r.attributes as { nc_missing?: unknown } | null)?.nc_missing === true).map(r => r.part_mark))].sort()
    if (!parts.length) return
    throw new ConflictException({ code: 'NC_INCOMPLETE', message: `Upload NC for these parts before uploading a new BOM revision: ${parts.join(', ')}`, parts })
  }

  /** Dry run (2026-10-26): junction check + the per-mark Rev review table. No DB writes. */
  async preview(files: FileInput[], ncFiles: NcFileInput[], uploadMode: 'combined' | 'separate', scope: UploadScope, manual: ManualPartInput[] = []): Promise<UploadPreview> {
    await this.assertNcComplete(scope)
    const prep = await this.carryNc(this.prepare(files, ncFiles, uploadMode, manual), scope)
    await this.scopeOf(scope)
    await assertZoneMode(this.prisma, scope, uploadMode)
    const partBase = await this.loadPartBase(prep, scope)
    const zoneParts = this.zoneParts(partBase)
    const { gaps, prefill } = this.checkGaps(prep, partBase)
    // gaps closed → every NC file must have a part (Part List or manual); until then the client blocks and offers manual entry
    if (!gaps.unmatchedAssemblyMarks.length && !gaps.unmatchedPartMarks.length) {
      assertNcHavePart(prep.reads, new Set((prep.parsed.get('PART_LIST')?.parts ?? []).map(p => p.part_mark)))
    }
    // preview assumes every removed part is kept; save recomputes with the user's choice
    const { decision, baseDispatchId } = await this.decide(prep, uploadMode, scope, { zoneParts })
    const parts = this.partReview(prep, uploadMode, partBase)
    return {
      unmatchedAssemblyMarks: gaps.unmatchedAssemblyMarks, unmatchedPartMarks: gaps.unmatchedPartMarks, manual_prefill: prefill,
      review: { base_dispatch_id: baseDispatchId, has_dn: decision.has_dn, rows: reviewRows(decision), parts, part_conflicts: partConflicts(prep.parsed.get('PART_LIST')?.parts ?? []), nc_profile_mismatches: prep.ncProfileMismatches, nc_missing: prep.ncMissing, nc_carried: [...prep.ncCarried].map(([mark, c]) => ({ mark, from: c.upload_label })), nc_warnings: prep.ncWarnings, dn_only_marks: decision.dn_only_marks, dn_warnings: prep.dn?.warnings ?? [] },
    }
  }

  // ─── List ─────────────────────────────────────────────────────

  async list(query: QueryDispatchDto) {
    const page = query.page ?? 1
    const limit = query.limit ?? 20
    const skip = (page - 1) * limit

    const where = {
      ...(query.project_id ? { project_id: query.project_id } : {}),
      ...(query.zone_id ? { zone_id: query.zone_id } : {}),
      ...(query.sub_zone_id ? { sub_zone_id: query.sub_zone_id } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.source ? { source: query.source } : {}),
      // MO-made pre-shop (PRE_SHOP, revision 0) belongs to the MO, not the BOM
      // page; BOM-page pre-shop is revision ≥ 1 (2026-11-23).
      NOT: { source: 'PRE_SHOP', revision: 0 },
    }

    const [total, items] = await Promise.all([
      this.prisma.bom_dispatch.count({ where }),
      this.prisma.bom_dispatch.findMany({
        where,
        skip,
        take: limit,
        orderBy: { uploaded_at: 'desc' },
        include: {
          zone: { select: { id: true, code: true, label: true } },
          sub_zone: { select: { id: true, name: true, code: true } },
          create_user: { select: { id: true, name: true } },
          doc_revisions: { select: { doc_type: true } },
          _count: { select: { nc_files: true } }, // stored NC1 files, read only
        },
      }),
    ])

    // Aggregate totals across the current page
    const assemblyTotal = items.reduce((s, d) => s + (d.assembly_total ?? 0), 0)
    const partTotal = items.reduce((s, d) => s + (d.part_total ?? 0), 0)

    const nos = await uploadNumbersOf(this.prisma, items.map(d => d.id))

    return {
      total,
      page,
      limit,
      pages: Math.ceil(total / limit),
      assembly_total: assemblyTotal,
      part_total: partTotal,
      items: items.map(d => this.toSummaryDto(d, nos.get(d.id) ?? null)),
    }
  }

  // ─── Detail ───────────────────────────────────────────────────

  async findOne(id: number) {
    const d = await this.prisma.bom_dispatch.findUnique({
      where: { id },
      include: {
        zone: { select: { id: true, code: true, label: true } },
        sub_zone: { select: { id: true, name: true, code: true } },
        create_user: { select: { id: true, name: true } },
        doc_revisions: { select: { doc_type: true } },
        _count: { select: { nc_files: true } }, // stored NC1 files, read only
      },
    })
    if (!d) throw new NotFoundException(`Dispatch ${id} not found`)

    // The "current BOM" for this zone/sub-zone is the effective Main + Acc
    // group as of this dispatch (see BomDiffService.resolveEffectiveGroup) —
    // not just this one dispatch's own rows. A Main-only or Acc-only upload
    // must still show whichever sibling slot is currently active, carried
    // forward from wherever it was last uploaded (possibly an earlier
    // revision), so the content view never silently drops half the BOM.
    // A pre-shop dispatch is its own whole content — the Main/Acc group walk
    // only follows real BOM uploads (2026-11-23).
    const preshop = d.source === 'PRE_SHOP'
    const effectiveGroup = preshop ? null : await this.diffService.resolveEffectiveGroup(
      d.project_id, d.zone_id, d.sub_zone_id, { lte: id },
    )
    const effectiveIds = effectiveGroup ? groupToIds(effectiveGroup) : [id]
    // `d` itself is always a member of the walked group (it's the highest
    // id within the `{ lte: id }` bound), so this can never genuinely be
    // empty here — the null branch below is defensive only, mirroring
    // BomDiffService's own handling of slotAwareWhere()'s null case.
    const markWhere = effectiveGroup ? slotAwareWhere(effectiveGroup) : { dispatch_id: id }

    const versionLabelById = await this.diffService.computeVersionLabels(effectiveIds)
    const nos = await uploadNumbersOf(this.prisma, [id])

    const [docRevisions, assemblies, orphans, partCount, renames, ncRows] = await Promise.all([
      // Doc revisions are dispatch-level, not mark-level — each one belongs
      // to exactly one dispatch, nothing to supersede — blind IN is correct.
      this.prisma.bom_doc_revision.findMany({
        where: { dispatch_id: { in: effectiveIds } },
        select: {
          id: true, dispatch_id: true, doc_type: true, original_filename: true,
          create_date: true, create_user: { select: { id: true, name: true } },
        },
        orderBy: { create_date: 'asc' },
      }),
      markWhere == null ? Promise.resolve([]) : this.prisma.bom_assembly.findMany({
        where: markWhere,
        orderBy: { assembly_mark: 'asc' },
        select: {
          id: true, dispatch_id: true, assembly_mark: true, name: true, qty: true,
          weight_kg: true, surface_area_m2: true, length_mm: true, width_mm: true, height_mm: true,
          match_status: true, rev: true, rev_source: true,
          product: { select: { id: true, product_code: true, product_type: true, product_kind: true, name: true } },
          assembly_parts: {
            orderBy: { sequence: 'asc' },
            select: {
              qty: true,
              part: {
                select: {
                  id: true, part_mark: true, description: true, profile: true, grade: true,
                  length_mm: true, weight_kg: true, match_status: true, attributes: true,
                  product: { select: { id: true, product_code: true, product_type: true, product_kind: true, name: true } },
                },
              },
            },
          },
        },
      }),
      // Parts with no assembly junction (orphans)
      markWhere == null ? Promise.resolve([]) : this.prisma.bom_part.findMany({
        where: { ...markWhere, assembly_parts: { none: {} } },
        orderBy: { part_mark: 'asc' },
        select: { id: true, dispatch_id: true, part_mark: true, description: true, profile: true, grade: true, length_mm: true, qty: true, weight_kg: true, match_status: true, attributes: true },
      }),
      markWhere == null ? Promise.resolve(0) : this.prisma.bom_part.count({ where: markWhere }),
      // Confirmed BOM renames (not pre-shop, same rule as MarkAliasService) → each mark's former names
      this.prisma.bom_mark_rename.findMany({
        where: { project_id: d.project_id, zone_id: d.zone_id, sub_zone_id: d.sub_zone_id, kind: 'ASSEMBLY', dispatch: { source: { not: 'PRE_SHOP' } } },
        select: { id: true, kind: true, from_mark: true, to_mark: true, dispatch_id: true },
        orderBy: [{ dispatch_id: 'asc' }, { id: 'asc' }],
      }),
      // NC status (2026-12-10): which parts of the effective group still lack an NC file — none for a pre-shop
      markWhere == null || preshop ? Promise.resolve([]) : this.prisma.bom_part.findMany({
        where: markWhere,
        select: { part_mark: true, profile: true, attributes: true },
      }),
    ])

    return {
      ...this.toSummaryDto(d, nos.get(id) ?? null),
      nc_status: preshop ? null : ncStatusOf(ncRows),
      assembly_count: assemblies.length,
      part_count: partCount,
      doc_revisions: docRevisions.map(r => ({
        id: r.id,
        dispatch_id: r.dispatch_id,
        doc_type: r.doc_type,
        filename: r.original_filename,
        uploaded_at: r.create_date.toISOString(),
        uploader: r.create_user,
      })),
      assemblies: assemblies.map(a => ({
        id: a.id,
        assembly_mark: a.assembly_mark,
        name: a.name ?? null,
        assembly_qty: Number(a.qty ?? 1),
        total_weight_kg: a.weight_kg ? Number(a.weight_kg) : null,
        surface_area_m2: a.surface_area_m2 ? Number(a.surface_area_m2) : null,
        length_mm: a.length_mm ? Number(a.length_mm) : null,
        width_mm: a.width_mm ? Number(a.width_mm) : null,
        height_mm: a.height_mm ? Number(a.height_mm) : null,
        match_status: a.match_status ?? null,
        rev: a.rev,
        rev_source: a.rev_source ?? null,
        // Tao 2026-10-27: a renamed mark shows its old name too
        former_marks: aliasesOf(renames, 'ASSEMBLY', a.assembly_mark, a.dispatch_id).slice(1).map(x => x.mark),
        product: a.product ?? null,
        version_label: versionLabelById.get(a.dispatch_id) ?? null,
        parts: a.assembly_parts.map(ap => ({
          id: ap.part.id,
          part_mark: ap.part.part_mark,
          description: ap.part.description ?? null,
          profile: ap.part.profile ?? null,
          grade: ap.part.grade ?? null,
          length_mm: ap.part.length_mm ? Number(ap.part.length_mm) : null,
          part_qty: Number(ap.qty),
          unit_weight_kg: ap.part.weight_kg ? Number(ap.part.weight_kg) : null,
          match_status: ap.part.match_status ?? null,
          product: ap.part.product ?? null,
          manual_entry: manualEntryOf(ap.part.attributes),
          version_label: versionLabelById.get(a.dispatch_id) ?? null, // a part reached through an assembly always belongs to that assembly's own dispatch
        })),
      })),
      orphan_parts: orphans.map(p => ({
        id: p.id,
        part_mark: p.part_mark,
        description: p.description ?? null,
        profile: p.profile ?? null,
        grade: p.grade ?? null,
        length_mm: p.length_mm ? Number(p.length_mm) : null,
        part_qty: Number(p.qty),
        unit_weight_kg: p.weight_kg ? Number(p.weight_kg) : null,
        match_status: p.match_status ?? null,
        manual_entry: manualEntryOf(p.attributes),
        version_label: versionLabelById.get(p.dispatch_id) ?? null,
      })),
    }
  }

  // ─── Mapping (Sprint 8 T-BE-1.8) ─────────────────────────────

  async getMapping(id: number): Promise<DispatchMappingDto> {
    const exists = await this.prisma.bom_dispatch.findUnique({ where: { id }, select: { id: true } })
    if (!exists) throw new NotFoundException(`Dispatch ${id} not found`)

    const [assemblies, parts] = await Promise.all([
      this.prisma.bom_assembly.findMany({
        where: { dispatch_id: id },
        orderBy: { assembly_mark: 'asc' },
        select: {
          id: true,
          assembly_mark: true,
          product_id: true,
          match_status: true,
          product: { select: { product_code: true, name: true } },
        },
      }),
      this.prisma.bom_part.findMany({
        where: { dispatch_id: id },
        orderBy: { part_mark: 'asc' },
        select: {
          id: true,
          part_mark: true,
          product_id: true,
          match_status: true,
          product: { select: { product_code: true, name: true } },
        },
      }),
    ])

    const countByStatus = (rows: Array<{ match_status: string | null }>, status: string) =>
      rows.filter(r => r.match_status === status).length
    const unmatched = (rows: Array<{ match_status: string | null }>) =>
      rows.filter(r => r.match_status === null).length

    const allRows = [...assemblies, ...parts]
    const summary = {
      total_assemblies: assemblies.length,
      total_parts: parts.length,
      MATCHED_STANDARD: countByStatus(allRows, 'MATCHED_STANDARD'),
      MATCHED_CUSTOM: countByStatus(allRows, 'MATCHED_CUSTOM'),
      UNMATCHED: unmatched(allRows),
    }

    return {
      dispatch_id: id,
      assemblies: assemblies.map(a => ({
        id: a.id,
        assembly_mark: a.assembly_mark,
        product_id: a.product_id,
        match_status: a.match_status,
        product_code: a.product?.product_code ?? null,
        product_name: a.product?.name ?? null,
      })),
      parts: parts.map(p => ({
        id: p.id,
        part_mark: p.part_mark,
        product_id: p.product_id,
        match_status: p.match_status,
        product_code: p.product?.product_code ?? null,
        product_name: p.product?.name ?? null,
      })),
      summary,
    }
  }

  // ─── Revisions ────────────────────────────────────────────────

  async getRevisions(id: number) {
    const exists = await this.prisma.bom_dispatch.findUnique({ where: { id }, select: { id: true } })
    if (!exists) throw new NotFoundException(`Dispatch ${id} not found`)

    const revisions = await this.prisma.bom_doc_revision.findMany({
      where: { dispatch_id: id },
      orderBy: { create_date: 'asc' },
      include: { create_user: { select: { id: true, name: true } } },
    })

    return revisions.map(r => ({
      id: r.id,
      dispatch_id: r.dispatch_id,
      doc_type: r.doc_type,
      filename: r.original_filename,
      uploaded_at: r.create_date.toISOString(),
      uploader: r.create_user,
    }))
  }

  async getLatestRevision(projectId: number, zoneId: number, subZoneId: number | null): Promise<{ revision: number | null }> {
    const latest = await this.prisma.bom_dispatch.findFirst({
      where: { project_id: projectId, zone_id: zoneId, sub_zone_id: subZoneId },
      orderBy: { revision: 'desc' },
      select: { revision: true },
    })
    return { revision: latest?.revision ?? null }
  }

  // ─── Helpers ─────────────────────────────────────────────────

  private toSummaryDto(d: {
    id: number
    project_id: number
    zone_id: number
    sub_zone_id: number | null
    status: string
    upload_mode: string
    revision: number
    source: string
    uploaded_at: Date
    assembly_total: number | null
    part_total: number | null
    zone: { id: number; code: string; label: string }
    sub_zone: { id: number; name: string; code: string | null } | null
    create_user: { id: number; name: string }
    doc_revisions?: { doc_type: string }[]
    _count?: { nc_files: number }
  }, uploadNo: number | null) {
    return {
      id: d.id,
      project_id: d.project_id,
      zone_id: d.zone_id,
      sub_zone_id: d.sub_zone_id,
      status: d.status,
      upload_mode: d.upload_mode,
      revision: d.revision,
      source: d.source,
      upload_no: uploadNo,
      doc_count: d.doc_revisions?.length ?? 0,
      nc_file_count: d._count?.nc_files ?? 0,
      uploaded_at: d.uploaded_at.toISOString(),
      zone: d.zone,
      sub_zone: d.sub_zone,
      uploader: d.create_user,
      assembly_count: d.assembly_total,
      part_count: d.part_total,
      total_weight_kg: null, // computed on demand in detail view if needed
    }
  }

  async saveAssemblyMatch(
    dispatchId: number,
    assignments: { assembly_id: number; match_status?: string | null; product_id?: number | null }[],
    uid: number,
  ): Promise<void> {
    const dispatch = await this.prisma.bom_dispatch.findUnique({ where: { id: dispatchId }, select: { id: true } })
    if (!dispatch) throw new NotFoundException(`Dispatch ${dispatchId} not found`)

    const rows = assignments.map(a =>
      Prisma.sql`(${a.assembly_id}, ${a.match_status ?? null}, ${a.product_id !== undefined ? (a.product_id ?? null) : null})`
    )
    await this.prisma.$executeRaw(Prisma.sql`
      UPDATE bom_assembly ba
      SET match_status = v.ms,
          product_id   = v.pid::int,
          write_uid    = ${uid},
          write_date   = now()
      FROM (VALUES ${Prisma.join(rows)}) AS v(aid, ms, pid)
      WHERE ba.id = v.aid::int
    `)
  }

  private buildDedupedParts(
    parts: ParsedBomFile['parts'],
    ncMap: Map<string, NcDetail>,
  ): ParsedBomFile['parts'] {
    const seen = new Set<string>()
    const result: ParsedBomFile['parts'] = []

    for (const p of parts) {
      if (seen.has(p.part_mark)) continue
      seen.add(p.part_mark)

      const nc = ncMap.get(p.part_mark)
      if (!nc) {
        result.push(p)
        continue
      }

      // Warn on qty mismatch (NC is canonical)
      const xlsQtySum = parts
        .filter(x => x.part_mark === p.part_mark)
        .reduce((s, x) => s + (x.qty ?? 0), 0)
      if (nc.qty !== xlsQtySum) {
        this.logger.warn(
          `part_mark=${p.part_mark}: NC qty=${nc.qty} ≠ Part List sum=${xlsQtySum} — using NC qty`,
        )
      }

      // Warn on grade mismatch
      if (nc.grade && p.grade && nc.grade !== p.grade) {
        this.logger.warn(
          `part_mark=${p.part_mark}: grade mismatch NC="${nc.grade}" vs BOM="${p.grade}" — using NC`,
        )
      }

      result.push(mergeNc(p, nc))
    }

    return result
  }

  private validateFiles(files: FileInput[]) {
    if (!files.length) throw new BadRequestException('At least one file is required')
    for (const f of files) {
      if (f.size > MAX_BYTES) {
        throw new BadRequestException(`File ${f.originalname} exceeds 50 MB limit`)
      }
      if (!ALLOWED_MIMES.includes(f.mimetype) && !f.originalname.match(/\.(xlsx|xls|csv)$/i)) {
        throw new BadRequestException(`File ${f.originalname} is not a valid Excel/CSV file`)
      }
    }
    const docTypes = files.map(f => f.docType)
    if (new Set(docTypes).size !== docTypes.length) {
      throw new BadRequestException('Duplicate doc_type — each type may only appear once per dispatch')
    }
    // The optional Dispatch Note (2026-10-26): one DISPATCH_NOTE in combined
    // mode, or one MAIN_ / ACC_DISPATCH_NOTE per slot in separate mode. The
    // duplicate check above already caps each type at one.
    const bomTypes = docTypes.filter(t => !isDispatchNote(t))
    if (!bomTypes.length) throw new BadRequestException('ต้องมีไฟล์ BOM อย่างน้อย 1 ไฟล์ — อัปโหลด Dispatch Note อย่างเดียวไม่ได้')
    const isSeparate = bomTypes.some(t => SEPARATE_DOC_TYPES.includes(t))
    const isCombined = bomTypes.some(t => !SEPARATE_DOC_TYPES.includes(t))
    if (isSeparate && isCombined) {
      throw new BadRequestException('Cannot mix combined and separate doc types in the same upload')
    }
    if (isSeparate && docTypes.includes('DISPATCH_NOTE')) throw new BadRequestException('โหมดแยก Main/Acc: ใส่ Dispatch Note ในช่อง Main หรือ Acc')
    if (docTypes.includes('MAIN_DISPATCH_NOTE') && !bomTypes.some(t => t.startsWith('MAIN_'))) throw new BadRequestException('ใส่ Dispatch Note ของ Main แล้ว แต่ไม่มีไฟล์ BOM ของ Main')
    if (docTypes.includes('ACC_DISPATCH_NOTE') && !bomTypes.some(t => t.startsWith('ACC_'))) throw new BadRequestException('ใส่ Dispatch Note ของ Acc แล้ว แต่ไม่มีไฟล์ BOM ของ Acc')
  }

  // ─── Paint carry-forward ──────────────────────────────────────

  private async carryForwardPaintConfig(
    dispatchId: number,
    projectId: number,
    zoneId: number,
    subZoneId: number | null,
    assemblyIdByMark: Map<string, number>,
    keptFrom: number[] = [],
  ): Promise<void> {
    if (!assemblyIdByMark.size) return

    const prev = await this.prisma.bom_dispatch.findFirst({
      where: {
        project_id: projectId,
        zone_id: zoneId,
        sub_zone_id: subZoneId,
        id: { not: dispatchId },
        status: { not: 'error' },
      },
      orderBy: { id: 'desc' },
      select: { id: true },
    })
    if (!prev) return

    // kept rows (2026-12-10) may come from an older version than the previous one — read theirs too, previous first
    const sources = [...new Set([prev.id, ...keptFrom])]
    const found = await this.prisma.mbom_assembly_paint.findMany({
      where: { dispatch_id: { in: sources } },
      select: {
        dispatch_id: true,
        paint_type: true,
        material_id: true,
        layers: true,
        assembly: { select: { assembly_mark: true } },
      },
    })

    const taken = new Set<string>()
    const prevConfigs = found.sort((a, b) => sources.indexOf(a.dispatch_id) - sources.indexOf(b.dispatch_id))
    const toCreate = prevConfigs
      .filter(pc => assemblyIdByMark.has(pc.assembly.assembly_mark) && !taken.has(pc.assembly.assembly_mark) && taken.add(pc.assembly.assembly_mark))
      .map(pc => ({
        dispatch_id: dispatchId,
        assembly_id: assemblyIdByMark.get(pc.assembly.assembly_mark)!,
        paint_type: pc.paint_type,
        material_id: pc.material_id,
        layers: pc.layers,
        write_date: new Date(),
      }))

    if (toCreate.length) {
      await this.prisma.mbom_assembly_paint.createMany({ data: toCreate })
      this.logger.log(`Paint carry-forward: ${toCreate.length} configs from dispatch ${prev.id} → ${dispatchId}`)
    }
  }

  // ─── Progress carry-forward (Sprint 24) ───────────────────────

  // Copies bom_assembly_progress rows from the previous dispatch's
  // assemblies onto this upload's new assembly rows, keyed by mark —
  // mirrors carryForwardPaintConfig above. The old rows stay attached to
  // the now-INACTIVE assemblies (harmless; every read path filters ACTIVE).
  //
  // BIM-first progress entry (2026-09) extension: also searches the
  // project's placeholder dispatch (bom_dispatch.source='BIM_PLACEHOLDER',
  // never zone-scoped since a placeholder assembly has no real zone yet) for
  // marks matching this upload. Matched placeholder assemblies get their
  // progress copied the same way, then flip to INACTIVE so they drop out of
  // the "Pending BOM" list — this is the ONE place placeholder rows ever get
  // deactivated (BIM re-uploads upsert them in place instead, see
  // ProgressPlaceholderService). Unmatched placeholder rows are untouched —
  // they stay ACTIVE for manual review, per the design doc.
  private async carryForwardProgress(
    dispatchId: number,
    projectId: number,
    zoneId: number,
    subZoneId: number | null,
    assemblyIdByMark: Map<string, number>,
    keptFrom: number[] = [],
  ): Promise<void> {
    if (!assemblyIdByMark.size) return

    const prev = await this.prisma.bom_dispatch.findFirst({
      where: {
        project_id: projectId,
        zone_id: zoneId,
        sub_zone_id: subZoneId,
        id: { not: dispatchId },
        status: { not: 'error' },
      },
      orderBy: { id: 'desc' },
      select: { id: true },
    })

    const placeholder = await this.prisma.bom_dispatch.findFirst({
      where: { project_id: projectId, source: 'BIM_PLACEHOLDER' },
      select: { id: true },
    })

    // The zone's BOM-page pre-shop too (2026-11-25): a Separate MAIN-only Full shop leaves the ACC pre-shop in use,
    // so the ACC Full shop's previous dispatch (the MAIN one) doesn't hold the ACC marks' progress.
    const preshop = await this.prisma.bom_dispatch.findFirst({
      where: { project_id: projectId, zone_id: zoneId, sub_zone_id: subZoneId, source: 'PRE_SHOP', revision: { gte: 1 }, status: { not: 'error' }, id: { not: dispatchId } },
      orderBy: { id: 'desc' },
      select: { id: true },
    })

    // priority on the same mark: previous dispatch, then pre-shop, then placeholder
    // + the versions kept rows were copied from (2026-12-10), last: a mark kept from an older version has its data there
    const sourceDispatchIds = [...new Set([prev?.id, preshop?.id, placeholder?.id, ...keptFrom].filter((id): id is number => id != null))]
    if (!sourceDispatchIds.length) return

    // Phase-tracking columns (Sprint 26). Pcs carry forward as absolute
    // counts — if a re-upload changes an assembly's qty, the service-side
    // clamp corrects on the next edit (same-mark qty churn is rare and
    // carry-forward has never re-validated). Fab stage values live in
    // bom_assembly_stage_progress (2026-12-08) and travel with their row.
    const srcAssembly = { select: { id: true, dispatch_id: true, assembly_mark: true, status: true } } as const
    const [prevProgress, prevStages] = await Promise.all([
      this.prisma.bom_assembly_progress.findMany({
        where: { assembly: { dispatch_id: { in: sourceDispatchIds } } },
        select: {
          fab_plan_finish_date: true,
          fab_actual_finish_date: true,
          plan_load_date: true,
          actual_load_date: true,
          loaded_pcs: true,
          erected_pcs: true,
          erection_plan_finish_date: true,
          erection_actual_finish_date: true,
          payment_status: true,
          write_uid: true,
          assembly: srcAssembly,
        },
      }),
      this.prisma.bom_assembly_stage_progress.findMany({
        where: { assembly: { dispatch_id: { in: sourceDispatchIds } } },
        select: { stage_id: true, pct: true, write_uid: true, assembly: srcAssembly },
      }),
    ])

    // A placeholder-sourced progress row whose assembly is already INACTIVE
    // means it was reconciled by an earlier upload — the placeholder dispatch
    // is never deleted (it's project-wide, permanent), so without this guard
    // it would keep matching on every future upload for this zone, colliding
    // with the SAME mark's current real progress and non-deterministically
    // overwriting it. prev-sourced rows are NOT filtered by status — prev's
    // own assemblies are legitimately INACTIVE at this point (deactivated
    // earlier in this same upload transaction) and that's exactly the
    // historical data this query must carry forward from.
    type Src = { id: number; dispatch_id: number; assembly_mark: string; status: string }
    const usable = (a: Src) => assemblyIdByMark.has(a.assembly_mark) && (a.dispatch_id !== placeholder?.id || a.status === 'ACTIVE')
    // One source assembly per mark — the highest-priority one holding any
    // data — so a mark's fixed fields and stage values come from the same place.
    const rank = (id: number) => sourceDispatchIds.indexOf(id)
    const sourceOf = new Map<string, Src>()
    for (const a of [...prevProgress.map(p => p.assembly), ...prevStages.map(p => p.assembly)].filter(usable)) {
      const cur = sourceOf.get(a.assembly_mark)
      if (!cur || rank(a.dispatch_id) < rank(cur.dispatch_id)) sourceOf.set(a.assembly_mark, a)
    }
    const chosen = (a: Src) => sourceOf.get(a.assembly_mark)?.id === a.id
    const toCreate = prevProgress.filter(p => chosen(p.assembly)).map(({ assembly, ...fields }) => ({
      assembly_id: assemblyIdByMark.get(assembly.assembly_mark)!,
      ...fields,
    }))
    const stagesToCreate = prevStages.filter(p => chosen(p.assembly)).map(p => ({
      assembly_id: assemblyIdByMark.get(p.assembly.assembly_mark)!,
      stage_id: p.stage_id,
      pct: p.pct,
      write_uid: p.write_uid,
    }))

    if (toCreate.length) await this.prisma.bom_assembly_progress.createMany({ data: toCreate, skipDuplicates: true })
    if (stagesToCreate.length) await this.prisma.bom_assembly_stage_progress.createMany({ data: stagesToCreate, skipDuplicates: true })
    if (sourceOf.size) {
      this.logger.log(`Progress carry-forward: ${sourceOf.size} marks (${toCreate.length} rows, ${stagesToCreate.length} stage values) from dispatch(es) ${sourceDispatchIds.join(',')} → ${dispatchId}`)
    }

    if (placeholder) {
      // Reviewed correction: determine matched placeholder assemblies from
      // bom_assembly directly (by mark), NOT from the progress-derived
      // `matched` list above. A placeholder assembly with no
      // bom_assembly_progress row (never touched by a user) would otherwise
      // never be discovered here and would linger ACTIVE in "Pending BOM"
      // forever even after its mark is superseded by real BOM.
      const placeholderAssemblies = await this.prisma.bom_assembly.findMany({
        where: { dispatch_id: placeholder.id, status: 'ACTIVE' },
        select: { id: true, assembly_mark: true },
      })
      const matchedPlaceholderAssemblyIds = placeholderAssemblies
        .filter(a => assemblyIdByMark.has(a.assembly_mark))
        .map(a => a.id)
      if (matchedPlaceholderAssemblyIds.length) {
        await this.prisma.bom_assembly.updateMany({
          where: { id: { in: matchedPlaceholderAssemblyIds } },
          data: { status: 'INACTIVE' },
        })
        this.logger.log(`Placeholder reconciliation: ${matchedPlaceholderAssemblyIds.length} assemblies deactivated on dispatch ${placeholder.id}`)
      }
    }
  }
}
