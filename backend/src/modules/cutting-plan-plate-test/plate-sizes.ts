import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

export interface PlateUsedSize { grade: string; thicknessMm: number; widthMm: number; lengthMm: number; plates: number }

const num = (v: { toString(): string }) => Number(v.toString())

// CP-Plate-Test (CPP-ST-043, CPP-D-47 b): the plate sizes used in past Plate uploads, per grade + thickness, so the user can
// tick real factory sizes into a group's stock. Read only: one findMany over the existing cutting-plan tables, nothing is
// created, changed or deleted; no new table. A size is width <= length (a plate written either way round is one size);
// plates = sum of count, a row with no count is one plate (as the Plate tab counts them, planSummary.ts). Rows missing
// the grade, thickness, width or length are left out. Order: most plates first, then width, then length.
// About 3,200 plate rows on dev: one call when step 2 opens, kept for the page; no pagination or index needed.
@Injectable()
export class PlateSizesService {
  constructor(private readonly prisma: PrismaService) {}

  async usedSizes(): Promise<PlateUsedSize[]> {
    const rows = await this.prisma.cutting_plan_nesting.findMany({
      where: { upload: { plan_type: 'PLATE' }, quality: { not: null }, thick_mm: { not: null }, width_mm: { not: null }, length_mm: { not: null } },
      select: { quality: true, thick_mm: true, width_mm: true, length_mm: true, count: true },
    })
    const out = new Map<string, PlateUsedSize>()
    for (const r of rows) {
      const grade = r.quality?.trim()
      if (!grade || r.thick_mm == null || r.width_mm == null || r.length_mm == null) continue
      const t = num(r.thick_mm)
      const a = num(r.width_mm)
      const b = num(r.length_mm)
      if (!(t > 0 && a > 0 && b > 0)) continue
      const widthMm = Math.min(a, b)
      const lengthMm = Math.max(a, b)
      const k = `${grade}|${t}|${widthMm}|${lengthMm}`
      const s = out.get(k) ?? { grade, thicknessMm: t, widthMm, lengthMm, plates: 0 }
      s.plates += r.count ?? 1
      out.set(k, s)
    }
    return [...out.values()].filter(s => s.plates > 0).sort((x, y) => y.plates - x.plates || x.widthMm - y.widthMm || x.lengthMm - y.lengthMm)
  }
}
