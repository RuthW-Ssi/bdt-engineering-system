import { Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { gradeKey, thicknessKey } from './plate-baseline'

export interface PlateSpUpload { id: number; version: string; revision: string; lot: string | null; description: string | null; createDate: string; plates: number }
export interface PlateSpPlate { widthMm: number; lengthMm: number; count: number; nestAreaM2: number; nestingPct: number; cutLengthMm: number | null; technology: string | null }
export interface PlateSpGroup {
  grade: string; thicknessMm: number
  plates: PlateSpPlate[]
  marks: { mark: string; nested: number }[]
  remnants: { widthMm: number; lengthMm: number; areaM2: number; count: number }[]
}
export interface PlateSpUploadData { id: number; groups: PlateSpGroup[] }

const num = (v: { toString(): string } | null | undefined) => (v == null ? 0 : Number(v.toString()) || 0)

// CP-Plate-Test (CPP-ST-034, CPP-D-05 a, CPP-D-60 a): the figures of the Plate uploads of one zone (Smart Production), for the
// comparison on step 3. Read only: findMany with select over the existing cutting-plan tables; nothing is created, changed or
// deleted; no new table. One upload per call: the client keeps each reply per upload id and adds the ticked uploads up. No
// judgement here: raw figures per grade + thickness (the keys of plate-baseline.ts). A row with no count is one plate.
@Injectable()
export class PlateSpService {
  constructor(private readonly prisma: PrismaService) {}

  async uploads(projectId: number, zoneId: number): Promise<PlateSpUpload[]> {
    const rows = await this.prisma.cutting_plan_upload.findMany({
      where: { plan_type: 'PLATE', project_id: projectId, zone_id: zoneId },
      select: { id: true, version: true, revision: true, lot: true, description: true, create_date: true, nestings: { select: { count: true } } },
      orderBy: { create_date: 'desc' },
    })
    return rows.map(r => ({
      id: r.id, version: r.version, revision: r.revision, lot: r.lot, description: r.description,
      createDate: r.create_date.toISOString(),
      plates: r.nestings.reduce((s, x) => s + (x.count ?? 1), 0),
    }))
  }

  async upload(id: number): Promise<PlateSpUploadData> {
    const up = await this.prisma.cutting_plan_upload.findMany({ where: { id, plan_type: 'PLATE' }, select: { id: true } })
    if (up.length === 0) throw new NotFoundException(`Plate upload ${id} not found`)
    const nestings = await this.prisma.cutting_plan_nesting.findMany({
      where: { upload_id: id },
      select: {
        id: true, quality: true, thick_mm: true, width_mm: true, length_mm: true, count: true, area_m2: true, nesting_percent: true, cut_length_mm: true, technology: true,
        order_parts: { select: { drawing_part_no_version_no: true, nested: true } },
        remnants: { select: { width_mm: true, length_mm: true, area_m2: true, count: true } },
      },
      orderBy: { id: 'asc' },
    })
    const groups = new Map<string, PlateSpGroup>()
    for (const n of nestings) {
      const grade = gradeKey(n.quality)
      if (!grade || n.thick_mm == null) continue
      const thicknessMm = thicknessKey(n.thick_mm)
      const k = `${grade}|${thicknessMm}`
      const g = groups.get(k) ?? { grade, thicknessMm, plates: [], marks: [], remnants: [] }
      const a = num(n.width_mm)
      const b = num(n.length_mm)
      g.plates.push({
        widthMm: Math.min(a, b), lengthMm: Math.max(a, b), count: n.count ?? 1, nestAreaM2: num(n.area_m2), nestingPct: num(n.nesting_percent),
        cutLengthMm: n.cut_length_mm == null ? null : num(n.cut_length_mm), technology: n.technology,
      })
      for (const o of n.order_parts) {
        const mark = (o.drawing_part_no_version_no ?? '').trim()
        if (mark && o.nested != null) g.marks.push({ mark, nested: o.nested })
      }
      for (const r of n.remnants) {
        const w = num(r.width_mm)
        const l = num(r.length_mm)
        g.remnants.push({ widthMm: Math.min(w, l), lengthMm: Math.max(w, l), areaM2: num(r.area_m2), count: r.count ?? 1 })
      }
      groups.set(k, g)
    }
    return { id, groups: [...groups.values()].sort((x, y) => x.grade.localeCompare(y.grade) || x.thicknessMm - y.thicknessMm) }
  }
}
