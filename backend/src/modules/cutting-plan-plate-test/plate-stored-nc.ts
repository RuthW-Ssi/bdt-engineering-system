import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common'
import { createHash } from 'crypto'
import { PrismaService } from '../../prisma/prisma.service'
import { FileStorageService } from '../file-storage/file-storage.service'
import { inBatches } from '../cutting-plan/cutting-plan.service'
import { CuttingPlanPlateTestService, ncFileName, PLATE_NC_MAX_BYTES, PLATE_NC_MAX_FILES, PlateParseResult } from './cutting-plan-plate-test.service'
import { markKey, PLATE_PROFILE } from './nc-plate'

export interface PlateStoredNcResult extends PlateParseResult { stored: { files: number; missing: string[] } }

const byMark = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })

// CP-Plate-Test (CPP-ST-047, CPP-D-83 / D-84): the plate parts of a zone read from the NC1 files stored at BOM upload (bom_nc_file),
// parsed by the same parser as the file drop. Read only: findMany / findFirst and getObject, nothing is written.
// Which file: for each ACTIVE plate row of the zone's BOM_UPLOAD dispatches, the file of THAT row's dispatch with exactly the same
// part mark (the BOM upload's ncMap rule: file name less .nc1 = Part List mark). Several files for one row (NC upload later, or a
// carried copy) → the newest (highest id). Same mark (markKey) in several sub-zones: the file of the highest dispatch_id.
@Injectable()
export class PlateStoredNcService {
  private readonly logger = new Logger(PlateStoredNcService.name)
  constructor(private readonly prisma: PrismaService, private readonly storage: FileStorageService, private readonly parser: CuttingPlanPlateTestService) {}

  // Zone ids of the project whose current BOM (ACTIVE rows of BOM_UPLOAD dispatches) has stored NC1 files; for the zone dropdown tag. Read only.
  async zonesWithStored(projectId: number): Promise<{ zone_ids: number[] }> {
    const rows = await this.prisma.bom_dispatch.findMany({
      where: { project_id: projectId, source: 'BOM_UPLOAD', nc_files: { some: {} }, parts: { some: { status: 'ACTIVE' } } },
      select: { zone_id: true },
    })
    return { zone_ids: [...new Set(rows.map(r => r.zone_id))].sort((a, b) => a - b) }
  }

  async read(projectId: number, zoneId: number): Promise<PlateStoredNcResult> {
    const zone = await this.prisma.project_zone.findFirst({ where: { id: zoneId, project_id: projectId, active: true, is_placeholder: false }, select: { id: true } })
    if (!zone) throw new NotFoundException(`Zone ${zoneId} not found in project ${projectId}`)
    const rows = (await this.prisma.bom_part.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: projectId, zone_id: zoneId, source: 'BOM_UPLOAD' } },
      select: { part_mark: true, profile: true, dispatch_id: true },
    })).filter(r => PLATE_PROFILE.test((r.profile ?? '').trim()))
    const dispatchIds = [...new Set(rows.map(r => r.dispatch_id))]
    const files = dispatchIds.length
      ? await this.prisma.bom_nc_file.findMany({
        where: { dispatch_id: { in: dispatchIds } },
        select: { dispatch_id: true, part_mark: true, original_filename: true, storage_key: true, file_size_bytes: true, file_checksum_sha256: true },
        orderBy: { id: 'asc' },
      })
      : []
    const fileOf = new Map<string, (typeof files)[number]>() // `${dispatch_id}|${part_mark}`, exact like ncMap
    for (const f of files) fileOf.set(`${f.dispatch_id}|${f.part_mark}`, f) // id asc: the newest wins
    const markText = new Map<string, string>() // markKey -> mark as in the BOM
    const chosenOf = new Map<string, (typeof files)[number]>()
    for (const r of rows) {
      const key = markKey(r.part_mark)
      if (!markText.has(key)) markText.set(key, r.part_mark.trim())
      const f = fileOf.get(`${r.dispatch_id}|${r.part_mark}`)
      const cur = chosenOf.get(key)
      if (f && (!cur || f.dispatch_id > cur.dispatch_id)) chosenOf.set(key, f)
    }
    const missing = [...markText].filter(([k]) => !chosenOf.has(k)).map(([, m]) => m).sort(byMark)
    const chosen = [...chosenOf].sort(([a], [b]) => byMark(markText.get(a)!, markText.get(b)!)).map(([, f]) => f)
    if (chosen.length > PLATE_NC_MAX_FILES) {
      throw new BadRequestException(`This zone's BOM has ${chosen.length.toLocaleString('en-US')} stored NC1 plate files; up to ${PLATE_NC_MAX_FILES.toLocaleString('en-US')} can be read at once. Drop up to ${PLATE_NC_MAX_FILES.toLocaleString('en-US')} NC1 files by hand.`)
    }
    const empty: PlateParseResult = { files: 0, nonPlate: 0, parts: [], groups: [], warnings: [] }
    if (!chosen.length) return { ...empty, stored: { files: 0, missing } }

    const readWarnings: PlateParseResult['warnings'] = []
    const toRead: (typeof chosen) = []
    for (const f of chosen) {
      if (f.file_size_bytes > PLATE_NC_MAX_BYTES) readWarnings.push({ file: ncFileName(f.original_filename), reason: `File exceeds 16 KB (${Math.ceil(f.file_size_bytes / 1024)} KB)` })
      else toRead.push(f)
    }
    const results: ({ buffer: Buffer } | { reason: string })[] = new Array(toRead.length)
    await inBatches(toRead.map((f, i) => ({ f, i })), 8, async ({ f, i }) => {
      let buffer: Buffer
      try {
        buffer = await this.storage.getObject(f.storage_key)
      } catch (e) {
        const code = (e as { code?: unknown } | null)?.code
        if (code === 'ENOENT' || code === 404) results[i] = { reason: 'Stored file is missing' }
        else {
          this.logger.warn(`Could not read stored NC1 ${f.storage_key}: ${(e as Error)?.message ?? 'unknown error'}`)
          results[i] = { reason: 'Could not read the stored file' }
        }
        return
      }
      if (createHash('sha256').update(buffer).digest('hex') !== f.file_checksum_sha256) results[i] = { reason: 'Stored file changed since the BOM upload' }
      else results[i] = { buffer }
    })
    const ok: { originalname: string; buffer: Buffer }[] = []
    toRead.forEach((f, i) => {
      const r = results[i]
      if ('buffer' in r) ok.push({ originalname: f.original_filename, buffer: r.buffer })
      else readWarnings.push({ file: ncFileName(f.original_filename), reason: r.reason })
    })
    const parsed = ok.length ? this.parser.parse(ok) : empty
    return { ...parsed, files: parsed.files + readWarnings.length, warnings: [...readWarnings, ...parsed.warnings], stored: { files: chosen.length, missing } }
  }
}
