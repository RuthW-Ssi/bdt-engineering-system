import { BadRequestException, Injectable } from '@nestjs/common'
import { PlatePart, readPlate, REASON, round, markKey } from './nc-plate'
import { boxOf, nestPlates, PlateNestError, PlateNestResult } from './plate-nester'
import { nestExperimental } from './plate-experimental'
import { Square, squareAngle } from './plate-turn'
import { PLATE_NEST_MAX, PlateNestDto } from './dto/nest-plate.dto'

export interface PlateGroup { grade: string | null; thicknessMm: number; parts: number; pieces: number; areaM2: number; weightKg: number }
// CPP-ST-040: outerMm = the NC1 outline box before any turn, arcs included (boxOf, the box the nester and the 2D view
// use), width <= length, 2 dp. lengthMm / widthMm stay the NC1 header values.
// CPP-ST-035: square = the narrowest-box turn (null: nothing gets narrower); the part itself comes back unturned.
export type ParsedPart = PlatePart & { outerMm: { widthMm: number; lengthMm: number }; square: Square | null }
// files = NC files that are plates or broken plates; nonPlate = valid NC files that are not plates (L, ROD, PIPE ...),
// dropped from the parts and shown only as a count (CPP-D-09, CPP-ST-040)
export interface PlateParseResult { files: number; nonPlate: number; parts: ParsedPart[]; groups: PlateGroup[]; warnings: { file: string; reason: string }[] }

// CPP-ST-047: the drop caps, shared with the stored-NC1 read (the stored path accepts exactly what the drop accepts)
export const PLATE_NC_MAX_FILES = 500
export const PLATE_NC_MAX_BYTES = 16 * 1024
export const ncFileName = (originalname: string) => Buffer.from(originalname, 'latin1').toString('utf8') // multer reads multipart names as latin1

const byMark = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })
// grade A-Z (no grade last), then thickness small to large
const byGroup = (a: { grade: string | null; thicknessMm: number }, b: { grade: string | null; thicknessMm: number }) =>
  (a.grade == null ? 1 : 0) - (b.grade == null ? 1 : 0) || (a.grade ?? '').localeCompare(b.grade ?? '') || a.thicknessMm - b.thicknessMm

// CP-Plate-Test (CPP-ST-001): NC1 plate files in, one part per readable file out. Nothing is stored.
@Injectable()
export class CuttingPlanPlateTestService {
  parse(files: { originalname: string; buffer: Buffer }[] | undefined): PlateParseResult {
    if (!files?.length) throw new BadRequestException('NC1 files are required')
    const parts: ParsedPart[] = []
    const warnings: PlateParseResult['warnings'] = []
    const seen = new Set<string>()
    let nonPlate = 0
    for (const f of files) {
      const file = ncFileName(f.originalname)
      const r = readPlate(file, f.buffer.toString('utf8'))
      if ('nonPlate' in r) { nonPlate++; continue }
      if ('reason' in r) { warnings.push({ file, reason: r.reason }); continue }
      if (seen.has(markKey(r.part.mark))) { warnings.push({ file, reason: REASON.duplicate }); continue }
      seen.add(markKey(r.part.mark))
      const b = boxOf(r.part.geometry.outer)
      const [widthMm, lengthMm] = [round(b.sizeX, 2), round(b.sizeY, 2)].sort((x, y) => x - y)
      parts.push({ ...r.part, outerMm: { widthMm, lengthMm }, square: squareAngle(r.part.geometry.outer) })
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
      nonPlate,
      parts,
      groups: [...groups.values()].sort(byGroup).map(g => ({ ...g, areaM2: round(g.areaM2, 6), weightKg: round(g.weightKg, 3) })),
      warnings,
    }
  }

  // CPP-ST-004: nest one grade + thickness group on its checked stock sizes. Nothing is stored. Bad input is a 400; a
  // result that fails its own check is a 500 (never a wrong plan).
  /** extra nester options; specs set a small shapeBudget here so a request test stays fast. Never set in the app. */
  nestOpts: { shapeBudget?: number } = {}

  async nest(dto: PlateNestDto): Promise<PlateNestResult> {
    const pieces = dto.parts.reduce((s, p) => s + p.qty, 0)
    if (pieces > PLATE_NEST_MAX.pieces) throw new BadRequestException(`Too many pieces in one group: ${pieces.toLocaleString('en-US')} (up to ${PLATE_NEST_MAX.pieces.toLocaleString('en-US')})`)
    const seen = new Set<string>()
    for (const p of dto.parts) {
      const key = markKey(p.mark)
      if (seen.has(key)) throw new BadRequestException(`Mark ${p.mark} is sent twice`)
      seen.add(key)
      const b = boxOf(p.outer)
      if (!(b.sizeX > 0 && b.sizeY > 0)) throw new BadRequestException(`${p.mark}: the outline has no width`)
      if (!(p.netAreaM2 > 0)) throw new BadRequestException(`${p.mark}: no area left after its holes and cut-outs (net area ${p.netAreaM2} m²); check its NC1 file`)
      if (p.netAreaM2 * 1e6 > b.sizeX * b.sizeY + 1) throw new BadRequestException(`${p.mark}: the net area is larger than its outline`)
    }
    // CPP-ST-032: the mode is passed on in opts, not in the input, so the reply is not touched. CPP-ST-033: parts-offcut
    // without the remnant rule is a 400 (PlateNestError from the nester).
    const mode = dto.mode ?? 'most-parts'
    const { mode: _mode, ...rest } = dto
    try {
      const input = { ...rest, grade: dto.grade ?? null }
      // mode 3 has its own entry point so later work on it never touches modes 1 and 2
      return await (mode === 'experimental' ? nestExperimental(input, this.nestOpts) : nestPlates(input, { ...this.nestOpts, mode }))
    } catch (e) {
      if (e instanceof PlateNestError) throw new BadRequestException(e.message)
      throw e
    }
  }
}
