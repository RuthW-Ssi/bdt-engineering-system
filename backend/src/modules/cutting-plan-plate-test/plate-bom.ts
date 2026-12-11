import { Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { markKey, PLATE_PROFILE } from './nc-plate'

export interface PlateBomRow { mark: string; profile: string; grade: string | null; thicknessMm: number | null; qty: number }
export interface PlateBomRevision { subZone: string | null; revision: number } // one per BOM upload the rows come from
export interface PlateBomResult {
  zone: { id: number; code: string; label: string }
  revisions: PlateBomRevision[] // empty: the zone has no BOM parts
  rows: PlateBomRow[] // plate marks only
  shapes: { rows: number; pieces: number } // non-plate part marks, counted, not kept
}

// 'PL10*200', 'PLT12', 'PL 10X200' -> 10 / 12 / 10; anything else -> null
const thickness = (profile: string) => {
  const m = /^PLT?\s*(\d+(?:\.\d+)?)/i.exec(profile)
  return m ? Number(m[1]) : null
}
const num = (v: { toString(): string } | null) => (v == null ? 0 : Number(v.toString()))

// CP-Plate-Test (CPP-ST-002, CPP-D-22 a): plate quantities straight from the zone's BOM, in place of a Part List file. Read only.
// The zone's current BOM = its ACTIVE part rows of full-shop uploads (BOM_UPLOAD): each new upload of a zone / sub-zone (or of
// one slot in separate mode) turns the rows it replaces INACTIVE, so the ACTIVE rows are the latest revision (CPP-D-24 default).
// Pre-shop and BIM placeholder rows are not a Tekla BOM and are left out. Sub-zones: every sub-zone (and the zone itself) has
// its own upload chain; their rows are added up, so the zone's quantity is the sum over its sub-zones. Same plate rule as the
// NC reader (CPP-D-09); the same mark on several rows is summed, the first row's grade and thickness are kept.
@Injectable()
export class PlateBomService {
  constructor(private readonly prisma: PrismaService) {}

  async plates(projectId: number, zoneId: number): Promise<PlateBomResult> {
    const zone = await this.prisma.project_zone.findFirst({
      where: { id: zoneId, project_id: projectId, active: true, is_placeholder: false },
      select: { id: true, code: true, label: true },
    })
    if (!zone) throw new NotFoundException(`Zone ${zoneId} not found in project ${projectId}`)
    const parts = await this.prisma.bom_part.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: projectId, zone_id: zoneId, source: 'BOM_UPLOAD' } },
      select: { part_mark: true, profile: true, grade: true, qty: true, dispatch: { select: { id: true, revision: true, sub_zone: { select: { code: true, name: true } } } } },
      orderBy: { id: 'asc' },
    })
    const revisions = new Map<string, PlateBomRevision>()
    const rows = new Map<string, PlateBomRow>()
    const shapes = { rows: 0, pieces: 0 }
    const shapeMarks = new Set<string>()
    for (const p of parts) {
      const subZone = p.dispatch.sub_zone ? p.dispatch.sub_zone.code || p.dispatch.sub_zone.name : null
      revisions.set(`${subZone ?? ''}|${p.dispatch.revision}`, { subZone, revision: p.dispatch.revision })
      const profile = (p.profile ?? '').trim()
      const qty = num(p.qty)
      const key = markKey(p.part_mark)
      if (!PLATE_PROFILE.test(profile)) {
        if (!shapeMarks.has(key)) { shapeMarks.add(key); shapes.rows++ }
        shapes.pieces += qty
        continue
      }
      const row = rows.get(key)
      if (row) row.qty += qty
      else rows.set(key, { mark: p.part_mark.trim(), profile, grade: p.grade?.trim() || null, thicknessMm: thickness(profile), qty })
    }
    const byMark = (a: { mark: string }, b: { mark: string }) => a.mark.localeCompare(b.mark, 'en', { numeric: true })
    return {
      zone,
      revisions: [...revisions.values()].sort((a, b) => (a.subZone ?? '').localeCompare(b.subZone ?? '', 'en', { numeric: true }) || a.revision - b.revision),
      rows: [...rows.values()].filter(r => r.qty > 0).sort(byMark), // a mark with no quantity (null / 0) cannot be nested
      shapes,
    }
  }
}
