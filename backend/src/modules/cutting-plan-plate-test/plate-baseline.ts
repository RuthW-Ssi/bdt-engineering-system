import { Injectable } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'

export interface PlateBaseline { grade: string; thicknessMm: number; plates: number; medianPct: number; p25Pct: number; p75Pct: number }

const num = (v: { toString(): string }) => Number(v.toString())
const round2 = (v: number) => Math.round(v * 100) / 100

/** The grade key of an uploaded plate row: trimmed, exact and case-sensitive (SM520 and SM520B are two keys); '' = skip. */
export const gradeKey = (q: string | null | undefined): string => (q ?? '').trim()
/** The thickness key: the stored Decimal as a number (3.20 -> 3.2). */
export const thicknessKey = (t: { toString(): string }): number => num(t)

/**
 * Linear interpolation between closest ranks over the plates (Postgres percentile_cont, numpy default).
 * `sorted` = (value, plates) pairs sorted by value; x(k) is the k-th plate value, found by walking the cumulative weights.
 */
export function weightedQuantile(sorted: { v: number; w: number }[], q: number): number {
  const total = sorted.reduce((s, p) => s + p.w, 0)
  const at = (k: number) => {
    let cum = 0
    for (const p of sorted) {
      cum += p.w
      if (k < cum) return p.v
    }
    return sorted[sorted.length - 1].v
  }
  const h = (total - 1) * q
  const lo = Math.floor(h)
  const hi = Math.ceil(h)
  const a = at(lo)
  return a + (h - lo) * (at(hi) - a)
}

// CP-Plate-Test (CPP-ST-006, CPP-D-05 a): the % nesting of plates already uploaded in the Plate tab, per grade + thickness
// (median and middle half), to put next to our figure. Read only: one findMany over the existing cutting-plan table, nothing
// is created, changed or deleted; no new table. A row = `count ?? 1` plates (count <= 0 skipped, the ST-043 rule); the
// value is nesting_percent as stored, no range filter. About 3,200 rows on dev: one call, no pagination.
@Injectable()
export class PlateBaselineService {
  constructor(private readonly prisma: PrismaService) {}

  async baseline(): Promise<PlateBaseline[]> {
    const rows = await this.prisma.cutting_plan_nesting.findMany({
      where: { upload: { plan_type: 'PLATE' }, quality: { not: null }, thick_mm: { not: null }, nesting_percent: { not: null } },
      select: { quality: true, thick_mm: true, nesting_percent: true, count: true },
    })
    const byKey = new Map<string, { grade: string; thicknessMm: number; pairs: Map<number, number> }>()
    for (const r of rows) {
      const grade = gradeKey(r.quality)
      if (!grade || r.thick_mm == null || r.nesting_percent == null) continue
      const w = r.count ?? 1
      if (!(w > 0)) continue
      const thicknessMm = thicknessKey(r.thick_mm)
      const v = num(r.nesting_percent)
      if (!Number.isFinite(thicknessMm) || !Number.isFinite(v)) continue
      const k = `${grade}|${thicknessMm}`
      const g = byKey.get(k) ?? { grade, thicknessMm, pairs: new Map<number, number>() }
      g.pairs.set(v, (g.pairs.get(v) ?? 0) + w)
      byKey.set(k, g)
    }
    return [...byKey.values()]
      .map(g => {
        const sorted = [...g.pairs.entries()].map(([v, w]) => ({ v, w })).sort((a, b) => a.v - b.v)
        return {
          grade: g.grade, thicknessMm: g.thicknessMm, plates: sorted.reduce((s, p) => s + p.w, 0),
          medianPct: round2(weightedQuantile(sorted, 0.5)), p25Pct: round2(weightedQuantile(sorted, 0.25)), p75Pct: round2(weightedQuantile(sorted, 0.75)),
        }
      })
      .sort((a, b) => a.grade.localeCompare(b.grade) || a.thicknessMm - b.thicknessMm)
  }
}
