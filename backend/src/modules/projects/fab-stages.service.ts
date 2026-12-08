import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { computeFabPct, loadProjectStages, toView, type StageDef } from './progress-store'

// A project's fabrication stage list (2026-12-08, wiki project-fab-stages-plan):
// read by everyone, saved by admin / BCD from the Fab stages modal.
export interface StageInput { id?: number; name: string; weight: number }
export interface SaveStagesDto { stages: StageInput[] }

export const canEditStages = (role: string | null | undefined) => role === 'admin' || (role ?? '').trim().toUpperCase() === 'BCD'
const norm = (name: string) => name.trim().toLowerCase()

@Injectable()
export class FabStagesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(projectCode: string, role: string | null) {
    const project = await this.findProjectOrThrow(projectCode)
    return { stages: await loadProjectStages(this.prisma, project.id), can_edit: canEditStages(role) }
  }

  // Marks at 100% today that the proposed list would drop below 100 — the
  // modal warns with these before saving (fab % recalculates at once).
  async preview(projectCode: string, dto: SaveStagesDto) {
    const project = await this.findProjectOrThrow(projectCode)
    const rows = validateStageList(dto)
    const current = await loadProjectStages(this.prisma, project.id)
    const proposed = resolveIds(rows, current).map((r, i) => ({ id: r.id ?? -(i + 1), name: r.name, weight: r.weight, seq: i + 1, active: true, legacy_key: null }))
    const assemblies = await this.prisma.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: project.id } },
      orderBy: { assembly_mark: 'asc' },
      select: { id: true, assembly_mark: true, progress: true, stage_progress: { select: { stage_id: true, pct: true } }, dispatch: { select: { zone: { select: { label: true } } } } },
    })
    const dropping: { mark: string; zone: string; from: number; to: number }[] = []
    for (const a of assemblies) {
      const view = toView(a.progress as unknown as Record<string, unknown> | null, a.stage_progress)
      const from = computeFabPct(view, current)
      const to = computeFabPct(view, proposed)
      if (from >= 100 && to < 100) dropping.push({ mark: a.assembly_mark, zone: a.dispatch.zone.label, from, to })
    }
    return { dropping }
  }

  async save(projectCode: string, dto: SaveStagesDto, userId: number, role: string | null): Promise<StageDef[]> {
    if (!canEditStages(role)) throw new ForbiddenException('Only admin / BCD can change the fabrication stages')
    const project = await this.findProjectOrThrow(projectCode)
    const rows = validateStageList(dto)

    return this.prisma.$transaction(async tx => {
      const existing = await loadProjectStages(tx, project.id)
      const resolved = resolveIds(rows, existing)
      const changes: { stage_id: number | null; action: string; old_value: string | null; new_value: string | null }[] = []
      const kept = new Set<number>()
      for (const [i, row] of resolved.entries()) {
        const seq = i + 1
        const name = row.name.trim()
        const before = row.id != null ? existing.find(s => s.id === row.id) : undefined
        if (!before) {
          const created = await tx.project_fab_stage.create({
            data: { project_id: project.id, name, weight: row.weight, seq, create_uid: userId, write_uid: userId },
          })
          kept.add(created.id)
          changes.push({ stage_id: created.id, action: 'add', old_value: null, new_value: name })
          continue
        }
        kept.add(before.id)
        if (!before.active) changes.push({ stage_id: before.id, action: 'restore', old_value: null, new_value: name })
        if (before.active && before.name !== name) changes.push({ stage_id: before.id, action: 'rename', old_value: before.name, new_value: name })
        if (before.active && before.weight !== row.weight) changes.push({ stage_id: before.id, action: 'weight', old_value: String(before.weight), new_value: String(row.weight) })
        if (before.active && before.seq !== seq) changes.push({ stage_id: before.id, action: 'reorder', old_value: String(before.seq), new_value: String(seq) })
        await tx.project_fab_stage.update({
          where: { id: before.id },
          data: { name, weight: row.weight, seq, active: true, write_uid: userId, write_date: new Date() },
        })
      }
      for (const s of existing) {
        if (!s.active || kept.has(s.id)) continue
        await tx.project_fab_stage.update({ where: { id: s.id }, data: { active: false, write_uid: userId, write_date: new Date() } })
        changes.push({ stage_id: s.id, action: 'remove', old_value: s.name, new_value: null })
      }
      if (changes.length) {
        await tx.project_fab_stage_change.createMany({ data: changes.map(c => ({ ...c, project_id: project.id, create_uid: userId })) })
      }
      return loadProjectStages(tx, project.id)
    })
  }

  private async findProjectOrThrow(projectCode: string) {
    const project = await this.prisma.project.findUnique({ where: { project_code: projectCode } })
    if (!project) throw new NotFoundException(`Project ${projectCode} not found`)
    return project
  }
}

// Shape + rules on the whole list (not row by row, so a swap of two names
// in one save is fine): names 1–60 chars, unique case-insensitive; weights
// whole numbers 0–100 adding up to 100.
export function validateStageList(dto: SaveStagesDto): StageInput[] {
  const rows = Array.isArray(dto?.stages) ? dto.stages : null
  if (!rows) throw new BadRequestException('stages must be a list')
  const seen = new Map<string, string>()
  let total = 0
  for (const r of rows) {
    const name = typeof r?.name === 'string' ? r.name.trim() : ''
    if (!name) throw new BadRequestException('Each stage needs a name')
    if (name.length > 60) throw new BadRequestException(`Stage name is too long (max 60): ${name.slice(0, 20)}…`)
    if (seen.has(norm(name))) throw new BadRequestException(`Duplicate stage name: ${seen.get(norm(name))}`)
    seen.set(norm(name), name)
    if (!Number.isInteger(r.weight) || r.weight < 0 || r.weight > 100) throw new BadRequestException(`Weight of ${name} must be a whole number from 0 to 100`)
    if (r.id !== undefined && !Number.isInteger(r.id)) throw new BadRequestException('Unknown fabrication stage')
    total += r.weight
  }
  if (total !== 100) throw new BadRequestException(`Weights must add up to 100 (now ${total})`)
  return rows
}

// A row's stage id: its own id (must be this project's), else a REMOVED stage
// with the same name (restored, values kept), else none (a new stage).
function resolveIds(rows: StageInput[], existing: StageDef[]): StageInput[] {
  const ids = rows.map(r => r.id).filter((id): id is number => id != null)
  const claimed = new Set(ids)
  if (claimed.size !== ids.length) throw new BadRequestException('Unknown fabrication stage')
  for (const id of claimed) if (!existing.some(s => s.id === id)) throw new BadRequestException('Unknown fabrication stage')
  return rows.map(r => {
    if (r.id != null) return r
    const removed = existing.find(s => !s.active && norm(s.name) === norm(r.name) && !claimed.has(s.id))
    if (!removed) return r
    claimed.add(removed.id)
    return { ...r, id: removed.id }
  })
}
