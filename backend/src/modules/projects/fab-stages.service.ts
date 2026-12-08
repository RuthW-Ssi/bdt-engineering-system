import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { computeFabPct, loadProjectStages, toView, type StageDef } from './progress-store'

// A project's fabrication stage list (2026-12-08, wiki project-fab-stages-plan):
// read by everyone; changed only by admin / BCD applying a preset (option ข) —
// the list itself is never edited in the project.
export interface StageInput { id?: number; name: string; weight: number }
export interface SaveStagesDto { stages: StageInput[] }
export interface ApplyPresetDto { preset_id: number }

export const canEditStages = (role: string | null | undefined) => role === 'admin' || (role ?? '').trim().toUpperCase() === 'BCD'
const norm = (name: string) => name.trim().toLowerCase()

@Injectable()
export class FabStagesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(projectCode: string, role: string | null) {
    const project = await this.findProjectOrThrow(projectCode)
    const preset = project.fab_stage_preset_id != null
      ? await this.prisma.fab_stage_preset.findUnique({ where: { id: project.fab_stage_preset_id } })
      : null
    return {
      stages: await loadProjectStages(this.prisma, project.id),
      can_edit: canEditStages(role),
      // Which preset the stages came from; flagged when it was edited after being applied.
      preset: preset
        ? { id: preset.id, name: preset.name, changed_since_applied: !!project.fab_preset_applied_at && preset.write_date > project.fab_preset_applied_at }
        : null,
    }
  }

  // "Use for this project", read-only: the marks the preset would drop below 100.
  async previewPreset(projectCode: string, dto: ApplyPresetDto) {
    const project = await this.findProjectOrThrow(projectCode)
    const preset = await this.findPresetOrThrow(dto?.preset_id)
    return this.preview(projectCode, { stages: presetRows(preset.items, await loadProjectStages(this.prisma, project.id)) })
  }

  // "Use for this project": the preset's list, matched by name (same-name
  // stages keep their id and progress), and the project remembers the preset.
  async applyPreset(projectCode: string, dto: ApplyPresetDto, userId: number, role: string | null): Promise<StageDef[]> {
    if (!canEditStages(role)) throw new ForbiddenException('Only admin / BCD can change the fabrication stages')
    const project = await this.findProjectOrThrow(projectCode)
    const preset = await this.findPresetOrThrow(dto?.preset_id)
    const current = await loadProjectStages(this.prisma, project.id)
    const before = project.fab_stage_preset_id != null && project.fab_stage_preset_id !== preset.id
      ? (await this.prisma.fab_stage_preset.findUnique({ where: { id: project.fab_stage_preset_id } }))?.name ?? null
      : project.fab_stage_preset_id === preset.id ? preset.name : null
    return this.save(projectCode, { stages: presetRows(preset.items, current) }, userId, role, { id: preset.id, name: preset.name, before })
  }

  // Marks at 100% today that the proposed list would drop below 100 — the
  // modal warns with these before saving (fab % recalculates at once).
  async preview(projectCode: string, dto: SaveStagesDto) {
    const project = await this.findProjectOrThrow(projectCode)
    return { dropping: await this.dropsFor(this.prisma, project.id, validateStageList(dto)) }
  }

  // Marks of a project at 100% today that a proposed list would drop below 100.
  async dropsFor(db: Prisma.TransactionClient | PrismaService, projectId: number, rows: StageInput[]) {
    const current = await loadProjectStages(db, projectId)
    const proposed = resolveIds(rows, current).map((r, i) => ({ id: r.id ?? -(i + 1), name: r.name, weight: r.weight, seq: i + 1, active: true, legacy_key: null }))
    const assemblies = await db.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: projectId } },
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
    return dropping
  }

  // Writes a whole list. Not exposed over HTTP (projects change stages only by
  // applying a preset); `applied` links the project to that preset.
  async save(projectCode: string, dto: SaveStagesDto, userId: number, role: string | null,
    applied?: { id: number; name: string; before: string | null }): Promise<StageDef[]> {
    if (!canEditStages(role)) throw new ForbiddenException('Only admin / BCD can change the fabrication stages')
    const project = await this.findProjectOrThrow(projectCode)
    const rows = validateStageList(dto)

    return this.prisma.$transaction(tx => this.writeList(tx, project.id, rows, userId, applied))
  }

  // Writes a project's whole list inside the caller's transaction: rename /
  // weight / reorder / add / remove / restore-by-name, each logged; `applied`
  // also links the project to that preset (a preset edit re-applies through here).
  async writeList(tx: Prisma.TransactionClient, projectId: number, rows: StageInput[], userId: number,
    applied?: { id: number; name: string; before: string | null; action?: 'apply_preset' | 'preset_update' }): Promise<StageDef[]> {
    // Same lock an Excel import takes before writing (review M6).
    await tx.$queryRaw`SELECT id FROM project WHERE id = ${projectId} FOR UPDATE`
    const existing = await loadProjectStages(tx, projectId)
    const resolved = resolveIds(rows, existing)
    const changes: { stage_id: number | null; action: string; old_value: string | null; new_value: string | null }[] = []
    const kept = new Set<number>()
    for (const [i, row] of resolved.entries()) {
      const seq = i + 1
      const name = row.name.trim()
      const before = row.id != null ? existing.find(s => s.id === row.id) : undefined
      if (!before) {
        const created = await tx.project_fab_stage.create({
          data: { project_id: projectId, name, weight: row.weight, seq, create_uid: userId, write_uid: userId },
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
      // A stage that did not change costs no round-trip (a preset save
      // re-applies to every linked project inside one transaction).
      if (before.active && before.name === name && before.weight === row.weight && before.seq === seq) continue
      await tx.project_fab_stage.update({
        where: { id: before.id },
        data: { name, weight: row.weight, seq, active: true, write_uid: userId, write_date: new Date() },
      })
    }
    const removed = existing.filter(s => s.active && !kept.has(s.id))
    if (removed.length) {
      await tx.project_fab_stage.updateMany({ where: { id: { in: removed.map(s => s.id) } }, data: { active: false, write_uid: userId, write_date: new Date() } })
      for (const s of removed) changes.push({ stage_id: s.id, action: 'remove', old_value: s.name, new_value: null })
    }
    if (applied) {
      await tx.project.update({ where: { id: projectId }, data: { fab_stage_preset_id: applied.id, fab_preset_applied_at: new Date() } })
      changes.unshift({ stage_id: null, action: applied.action ?? 'apply_preset', old_value: applied.before, new_value: applied.name })
    }
    if (changes.length) {
      await tx.project_fab_stage_change.createMany({ data: changes.map(c => ({ ...c, project_id: projectId, create_uid: userId })) })
    }
    return loadProjectStages(tx, projectId)
  }

  // The stage list's own history (apply preset / add / remove / …), newest first.
  async history(projectCode: string) {
    const project = await this.findProjectOrThrow(projectCode)
    const [changes, stages] = await Promise.all([
      // newest save first; within one save (same timestamp) in the order written, so "Used preset" leads its group
      this.prisma.project_fab_stage_change.findMany({ where: { project_id: project.id }, orderBy: [{ create_date: 'desc' }, { id: 'asc' }] }),
      loadProjectStages(this.prisma, project.id),
    ])
    const users = await this.prisma.res_users.findMany({ where: { id: { in: [...new Set(changes.map(c => c.create_uid))] } }, select: { id: true, name: true } })
    const nameOf = new Map(users.map(u => [u.id, u.name]))
    return changes.map(c => ({
      id: c.id,
      action: c.action,
      stage: c.stage_id != null ? stages.find(s => s.id === c.stage_id)?.name ?? null : null,
      old: c.old_value,
      new: c.new_value,
      by: nameOf.get(c.create_uid) ?? `#${c.create_uid}`,
      at: c.create_date,
    }))
  }

  private async findPresetOrThrow(id: unknown) {
    const preset = Number.isInteger(id)
      ? await this.prisma.fab_stage_preset.findUnique({ where: { id: id as number }, include: { items: { orderBy: { seq: 'asc' } } } })
      : null
    if (!preset) throw new NotFoundException(`Preset ${String(id)} not found`)
    return preset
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

// A preset's items as a list for this project: a stage the project already has
// (same name, case-insensitive) keeps its id — and so its progress.
// `renames` (old name → new name, from a preset edit) lets a renamed stage
// keep its id when the project still has it under the old name.
export function presetRows(items: { name: string; weight: number; seq: number }[], current: StageDef[], renames: Map<string, string> = new Map()): StageInput[] {
  const active = new Map(current.filter(s => s.active).map(s => [norm(s.name), s.id]))
  const fromOf = new Map([...renames].map(([from, to]) => [norm(to), norm(from)]))
  const taken = new Set<number>()
  return [...items].sort((a, b) => a.seq - b.seq).map(i => {
    let id = active.get(norm(i.name))
    if (id == null && fromOf.has(norm(i.name))) id = active.get(fromOf.get(norm(i.name))!)
    if (id == null || taken.has(id)) return { name: i.name, weight: i.weight }
    taken.add(id)
    return { id, name: i.name, weight: i.weight }
  })
}

// What a proposed list does to a project's current stages, for the confirm.
export function stageChanges(rows: StageInput[], current: StageDef[]) {
  const active = current.filter(s => s.active)
  const ids = new Set(rows.map(r => r.id).filter(id => id != null))
  return {
    added: rows.filter(r => r.id == null || !active.some(s => s.id === r.id)).map(r => r.name.trim()),
    hidden: active.filter(s => !ids.has(s.id)).map(s => s.name),
    renamed: rows.flatMap(r => {
      const was = active.find(s => s.id === r.id)
      return was && was.name !== r.name.trim() ? [{ from: was.name, to: r.name.trim() }] : []
    }),
  }
}
