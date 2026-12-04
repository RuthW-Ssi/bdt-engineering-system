import { BadRequestException, Injectable } from '@nestjs/common'
import { PlatePart, readPlate, REASON, round } from './nc-plate'

export interface PlateGroup { grade: string | null; thicknessMm: number; parts: number; pieces: number; areaM2: number; weightKg: number }
// files = NC files that are plates or broken plates; non-plate NC files are dropped silently and not counted
export interface PlateParseResult { files: number; parts: PlatePart[]; groups: PlateGroup[]; warnings: { file: string; reason: string }[] }

const byMark = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })
// grade A-Z (no grade last), then thickness small to large
const byGroup = (a: { grade: string | null; thicknessMm: number }, b: { grade: string | null; thicknessMm: number }) =>
  (a.grade == null ? 1 : 0) - (b.grade == null ? 1 : 0) || (a.grade ?? '').localeCompare(b.grade ?? '') || a.thicknessMm - b.thicknessMm

// CP-Plate-Test (CPP-ST-001): NC1 plate files in, one part per readable file out. Nothing is stored.
@Injectable()
export class CuttingPlanPlateTestService {
  parse(files: { originalname: string; buffer: Buffer }[] | undefined): PlateParseResult {
    if (!files?.length) throw new BadRequestException('NC1 files are required')
    const parts: PlatePart[] = []
    const warnings: PlateParseResult['warnings'] = []
    const seen = new Set<string>()
    let nonPlate = 0
    for (const f of files) {
      const file = Buffer.from(f.originalname, 'latin1').toString('utf8') // multer reads multipart names as latin1
      const r = readPlate(file, f.buffer.toString('utf8'))
      if ('nonPlate' in r) { nonPlate++; continue }
      if ('reason' in r) { warnings.push({ file, reason: r.reason }); continue }
      if (seen.has(r.part.mark)) { warnings.push({ file, reason: REASON.duplicate }); continue }
      seen.add(r.part.mark)
      parts.push(r.part)
    }
    parts.sort((a, b) => byGroup(a, b) || byMark(a.mark, b.mark))

    const groups = new Map<string, PlateGroup>()
    for (const p of parts) {
      const key = `${p.grade ?? ''}|${p.thicknessMm}`
      const g = groups.get(key) ?? { grade: p.grade, thicknessMm: p.thicknessMm, parts: 0, pieces: 0, areaM2: 0, weightKg: 0 }
      g.parts += 1
      g.pieces += p.qty
      g.areaM2 += p.areaM2 * p.qty
      g.weightKg += p.weightKg * p.qty
      groups.set(key, g)
    }
    return {
      files: files.length - nonPlate,
      parts,
      groups: [...groups.values()].sort(byGroup).map(g => ({ ...g, areaM2: round(g.areaM2, 6), weightKg: round(g.weightKg, 3) })),
      warnings,
    }
  }
}
