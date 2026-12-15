import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { PLATE_NEST_MAX } from './dto/nest-plate.dto'

// CP-Plate-Test (CPP-ST-057, CPP-D-112 a, REQ-025): the plate remnants of the Plate tab register that match one grade + thickness,
// for step 2's "Remnants from register". Read only: 2 queries (findMany + groupBy), nothing is created, reserved or marked used.
// The register rules are copied from CuttingPlanMaterialService.remnants(), not imported (charter: no shared code with the real Plate tab).

export interface PlateRegisterRemnant {
  id: number
  offcutNo: string
  widthMm: number | null
  lengthMm: number | null
  areaM2: number | null
  available: number
  projectCode: string | null
  zoneCode: string | null
  /** null = can be picked; else why it is greyed */
  reason: string | null
}

const fmt = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })
const num = (v: { toString(): string } | null | undefined) => (v == null ? null : Number(v.toString()))
const byKey = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })

/**
 * Is the register row a plain rectangle we can nest on? The register keeps no shape, so area_m2 must match width x length
 * within max(1 %, 0.05 m²) (L3 team call, same as ST-056: the register stores area_m2 to 1 decimal, so 178 x 8,100 = 1.442 is stored
 * as 1.4 and must pass). The 1e-9 keeps an exact edge (0.950 of 1.000) on the passing side.
 */
export function rectCheck(r: { widthMm: number | null; lengthMm: number | null; areaM2: number | null }): string | null {
  const { widthMm: w0, lengthMm: l0, areaM2: a } = r
  if (w0 == null || l0 == null || a == null || !(w0 > 0) || !(l0 > 0) || !(a > 0)) return 'No size in the register'
  const w = Math.min(w0, l0)
  const l = Math.max(w0, l0)
  const lw = (w * l) / 1e6
  if (Math.abs(a - lw) > Math.max(0.01 * lw, 0.05) + 1e-9) return `Not a rectangle: ${a.toFixed(3)} m² vs ${fmt(w)} x ${fmt(l)} = ${lw.toFixed(3)} m². The register does not keep the shape.`
  if (w > PLATE_NEST_MAX.stockWidthMm || l > PLATE_NEST_MAX.stockLengthMm) return 'Too big for this page'
  return null
}

@Injectable()
export class PlateRemnantsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(grade: string | null | undefined, thicknessMm: number): Promise<PlateRegisterRemnant[]> {
    const g = grade?.trim().toUpperCase()
    if (!g) return []
    const rows = await this.prisma.cutting_plan_remnant.findMany({
      where: { upload: { plan_type: 'PLATE' }, nesting: { thick_mm: { gte: thicknessMm - 0.005, lte: thicknessMm + 0.005 } } },
      select: {
        id: true, plate_number: true, length_mm: true, width_mm: true, area_m2: true, count: true, upload_id: true,
        nesting: { select: { quality: true } },
        upload: { select: { project: { select: { project_code: true } }, zone: { select: { code: true } } } },
      },
    })
    const kept = rows.filter(r => r.nesting?.quality?.trim().toUpperCase() === g)
    if (!kept.length) return []
    const used = await this.prisma.cutting_plan_remnant_use.groupBy({ by: ['source_id'], where: { source: 'PLATE', source_id: { in: kept.map(r => r.id) } }, _sum: { qty: true } })
    const usedOf = new Map(used.map(u => [u.source_id, u._sum.qty ?? 0]))
    const out: PlateRegisterRemnant[] = []
    for (const r of kept) {
      const available = (r.count ?? 1) - (usedOf.get(r.id) ?? 0)
      if (available < 1) continue
      const row = {
        id: r.id,
        offcutNo: r.plate_number ?? `P${r.upload_id}-${r.id}`,
        widthMm: num(r.width_mm),
        lengthMm: num(r.length_mm),
        areaM2: num(r.area_m2),
        available,
        projectCode: r.upload?.project?.project_code ?? null,
        zoneCode: r.upload?.zone?.code ?? null,
      }
      out.push({ ...row, reason: rectCheck(row) })
    }
    return out.sort((a, b) => Number(a.reason !== null) - Number(b.reason !== null) || byKey(a.offcutNo, b.offcutNo) || a.id - b.id)
  }
}
