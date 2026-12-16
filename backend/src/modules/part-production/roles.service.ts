import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { markKey } from '../cutting-plan-plate-test/nc-plate'
import { isBuRole, PartRole, RoleSource, suggestRoles } from './bu-role-suggest'
import { KIT_DISPATCH_SOURCES } from './kit.service'
import { KIT_ISSUE_STATUS, PP_KIT_LOCK } from './kit-issue-rules'
import { logPpChanges, PP_ENTITY, PpChange } from './pp-history'
import type { PutRolesDto } from './dto/role.dto'

// Part Production P2 — web / flange part roles per assembly (plan p2-dev-plan.md §3 Roles). Suggestions are computed
// on read (bu-role-suggest.ts) and stored only when the planner confirms (AUTO = accepted suggestion, MANUAL = set by
// hand). Keyed by names (project, zone, assembly mark, part mark — compared with markKey) because BOM rows are
// re-created per upload. A role cannot change once a non-void kit issue (Kit-BU or Kit-FIT) exists for the assembly (409):
// a role moves a plate between the two stage kits, so either issue would stop matching its kit.
@Injectable()
export class RolesService {
  constructor(private readonly prisma: PrismaService) {}

  private async zoneAssemblies(projectId: number, zoneId: number) {
    const zone = await this.prisma.project_zone.findFirst({ where: { id: zoneId, project_id: projectId }, select: { id: true, code: true, label: true } })
    if (!zone) throw new NotFoundException(`Zone ${zoneId} of project ${projectId} not found`)
    const assemblies = await this.prisma.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: projectId, zone_id: zoneId, source: { in: KIT_DISPATCH_SOURCES } } },
      select: {
        id: true, assembly_mark: true, name: true, qty: true,
        assembly_parts: { where: { part: { status: 'ACTIVE' } }, select: { qty: true, part: { select: { part_mark: true, profile: true, length_mm: true } } } },
      },
      orderBy: { assembly_mark: 'asc' },
    })
    return { zone, assemblies }
  }

  /** Assemblies of a zone with their plate parts: stored role (if any) + suggestion + whether roles are locked. */
  async list(projectId: number, zoneId: number) {
    const { zone, assemblies } = await this.zoneAssemblies(projectId, zoneId)
    const [stored, kitIssues] = await Promise.all([
      this.prisma.pp_part_role.findMany({ where: { project_id: projectId, zone_id: zoneId }, select: { id: true, assembly_mark: true, part_mark: true, role: true, source: true, write_date: true } }),
      this.prisma.pp_kit_issue.findMany({ where: { project_id: projectId, zone_id: zoneId, status: KIT_ISSUE_STATUS.ISSUED }, select: { assembly_mark: true } }),
    ])
    const storedOf = new Map(stored.map(r => [`${markKey(r.assembly_mark)}|${markKey(r.part_mark)}`, r]))
    const locked = new Set(kitIssues.map(i => markKey(i.assembly_mark)))
    const rows = assemblies.map(a => {
      const s = suggestRoles(a.assembly_parts.map(ap => ({ part_mark: ap.part.part_mark, profile: ap.part.profile, length_mm: ap.part.length_mm == null ? null : Number(ap.part.length_mm), qty_per_set: Number(ap.qty) })))
      const ak = markKey(a.assembly_mark)
      const parts = s.parts.map(p => {
        const r = storedOf.get(`${ak}|${p.key}`)
        return { part_mark: p.part_mark, width_mm: p.width_mm, length_mm: p.length_mm, qty_per_set: p.qty_per_set, long: p.long, suggested_role: p.role, role: (r?.role ?? null) as PartRole | null, source: (r?.source ?? null) as RoleSource | null }
      })
      return {
        assembly_id: a.id, assembly_mark: a.assembly_mark, name: a.name, qty: a.qty == null ? null : Number(a.qty),
        confidence: s.confidence, reason: s.reason, locked: locked.has(ak),
        confirmed: parts.some(p => p.role != null),
        has_bu: parts.some(p => isBuRole(p.role)),
        parts,
      }
    })
    return {
      zone,
      counts: { assemblies: rows.length, high: rows.filter(r => r.confidence === 'high').length, confirmed: rows.filter(r => r.confirmed).length, with_bu: rows.filter(r => r.has_bu).length },
      assemblies: rows,
    }
  }

  /** Upsert roles (items) and/or accept every high-confidence suggestion of the zone that has no stored role yet.
   *  One tx under the project's kit lock, so a role cannot change while a kit is being issued. */
  async put(dto: PutRolesDto, uid: number) {
    const { project_id: projectId, zone_id: zoneId } = dto
    const { assemblies } = await this.zoneAssemblies(projectId, zoneId)
    const asmMarks = new Map(assemblies.map(a => [markKey(a.assembly_mark), a]))
    // Wanted rows, keyed by assembly|part markKey.
    const wanted = new Map<string, { assembly_mark: string; part_mark: string; role: PartRole; source: RoleSource }>()
    for (const it of dto.items ?? []) {
      const a = asmMarks.get(markKey(it.assembly_mark))
      if (!a) throw new BadRequestException(`Assembly ${it.assembly_mark} is not an ACTIVE assembly of this zone`)
      const pk = markKey(it.part_mark)
      const part = a.assembly_parts.find(ap => markKey(ap.part.part_mark) === pk)
      if (!part) throw new BadRequestException(`Part ${it.part_mark} is not a part of assembly ${a.assembly_mark}`)
      wanted.set(`${markKey(a.assembly_mark)}|${pk}`, { assembly_mark: a.assembly_mark.trim(), part_mark: part.part.part_mark.trim(), role: it.role as PartRole, source: (it.source ?? 'MANUAL') as RoleSource })
    }

    return this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(${PP_KIT_LOCK}::int, ${projectId}::int)) l`
      const stored = await tx.pp_part_role.findMany({ where: { project_id: projectId, zone_id: zoneId }, select: { id: true, assembly_mark: true, part_mark: true, role: true, source: true } })
      const storedOf = new Map(stored.map(r => [`${markKey(r.assembly_mark)}|${markKey(r.part_mark)}`, r]))
      if (dto.accept_suggestions) {
        const confirmed = new Set(stored.map(r => markKey(r.assembly_mark)))
        for (const a of assemblies) {
          const ak = markKey(a.assembly_mark)
          if (confirmed.has(ak)) continue
          const s = suggestRoles(a.assembly_parts.map(ap => ({ part_mark: ap.part.part_mark, profile: ap.part.profile, length_mm: ap.part.length_mm == null ? null : Number(ap.part.length_mm), qty_per_set: Number(ap.qty) })))
          if (s.confidence !== 'high') continue
          for (const p of s.parts) {
            const k = `${ak}|${p.key}`
            if (!wanted.has(k)) wanted.set(k, { assembly_mark: a.assembly_mark.trim(), part_mark: p.part_mark, role: p.role, source: 'AUTO' })
          }
        }
      }
      const changed = [...wanted].filter(([k, w]) => storedOf.get(k)?.role !== w.role)
      if (!changed.length) return { changed: 0, created: 0, updated: 0 }
      const touched = [...new Set(changed.map(([, w]) => w.assembly_mark))]
      const issued = await tx.pp_kit_issue.findMany({ where: { project_id: projectId, zone_id: zoneId, status: KIT_ISSUE_STATUS.ISSUED }, select: { assembly_mark: true } })
      const locked = new Set(issued.map(i => markKey(i.assembly_mark)))
      const lockedHit = touched.filter(m => locked.has(markKey(m)))
      if (lockedHit.length) throw new ConflictException(`Roles of ${lockedHit.join(', ')} cannot change: a Kit-BU / Kit-FIT has been issued (void it first)`)

      const history: PpChange[] = []
      let created = 0, updated = 0
      for (const [k, w] of changed) {
        const had = storedOf.get(k)
        if (had) {
          await tx.pp_part_role.update({ where: { id: had.id }, data: { role: w.role, source: w.source, write_uid: uid } })
          history.push({ entity: PP_ENTITY.ROLE, entityId: had.id, field: 'role', oldValue: had.role, newValue: w.role })
          updated++
        } else {
          const row = await tx.pp_part_role.create({ data: { project_id: projectId, zone_id: zoneId, assembly_mark: w.assembly_mark, part_mark: w.part_mark, role: w.role, source: w.source, create_uid: uid, write_uid: uid }, select: { id: true } })
          history.push({ entity: PP_ENTITY.ROLE, entityId: row.id, field: 'role', oldValue: null, newValue: `${w.role} (${w.source}) ${w.assembly_mark}/${w.part_mark}` })
          created++
        }
      }
      await logPpChanges(tx, uid, history)
      return { changed: changed.length, created, updated }
    })
  }
}
