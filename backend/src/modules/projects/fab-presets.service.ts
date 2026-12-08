import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { FabStagesService, canEditStages, presetRows, stageChanges, validateStageList, type StageInput } from './fab-stages.service'
import { loadProjectStages } from './progress-store'

// Named fabrication stage lists (2026-12-08, wiki project-fab-stages-plan) —
// the only place stages are edited. A project uses one preset; saving a
// preset re-applies it to every project that uses it (match by name, data
// kept). Deleting a preset leaves projects with the stages they have.
// `from` = the item's name before this edit, so a rename maps to a rename in each project.
export interface PresetDto { name: string; items: (StageInput & { from?: string })[] }
export interface PresetOut { id: number; name: string; items: { name: string; weight: number; seq: number }[]; used_by: number; projects: string[] }


@Injectable()
export class FabPresetsService {
  constructor(private readonly prisma: PrismaService, private readonly stages: FabStagesService) {}

  async list(role: string | null): Promise<{ presets: PresetOut[]; can_edit: boolean }> {
    const [presets, linked] = await Promise.all([
      this.prisma.fab_stage_preset.findMany({
        orderBy: { name: 'asc' },
        select: { id: true, name: true, items: { orderBy: { seq: 'asc' }, select: { name: true, weight: true, seq: true } } },
      }),
      this.prisma.project.findMany({ where: { fab_stage_preset_id: { not: null } }, orderBy: { project_code: 'asc' }, select: { project_code: true, fab_stage_preset_id: true } }),
    ])
    return {
      presets: presets.map(p => {
        const projects = linked.filter(l => l.fab_stage_preset_id === p.id).map(l => l.project_code)
        return { ...p, used_by: projects.length, projects }
      }),
      can_edit: canEditStages(role),
    }
  }

  // Before saving a preset: per project that uses it, the marks at 100% that would drop.
  async previewUpdate(id: number, dto: PresetDto) {
    await this.findOrThrow(id)
    const { items, renames } = await this.validate(dto, id)
    const linked = await this.linkedProjects(this.prisma, id)
    const projects: ({ code: string; dropping: Awaited<ReturnType<FabStagesService['dropsFor']>> } & ReturnType<typeof stageChanges>)[] = []
    for (const p of linked) {
      const current = await loadProjectStages(this.prisma, p.id)
      const rows = presetRows(items, current, renames)
      projects.push({ code: p.project_code, ...stageChanges(rows, current), dropping: await this.stages.dropsFor(this.prisma, p.id, rows) })
    }
    return { projects }
  }

  async create(dto: PresetDto, userId: number, role: string | null): Promise<PresetOut> {
    if (!canEditStages(role)) throw new ForbiddenException('Only admin / BCD can change presets')
    const { name, items } = await this.validate(dto)
    const created = await this.prisma.fab_stage_preset.create({
      data: { name, create_uid: userId, write_uid: userId, items: { create: items } },
      select: { id: true, name: true, items: { orderBy: { seq: 'asc' }, select: { name: true, weight: true, seq: true } } },
    })
    return { ...created, used_by: 0, projects: [] }
  }

  // Saves the preset and re-applies it to every project using it, in one
  // transaction — a failure anywhere changes nothing.
  async update(id: number, dto: PresetDto, userId: number, role: string | null): Promise<PresetOut> {
    if (!canEditStages(role)) throw new ForbiddenException('Only admin / BCD can change presets')
    const before = await this.findOrThrow(id)
    const { name, items, renames } = await this.validate(dto, id)
    return this.prisma.$transaction(async tx => {
      // Update the preset row FIRST: it row-locks the preset, so a second save
      // waits here and then replaces this save's items instead of adding to them.
      await tx.fab_stage_preset.update({ where: { id }, data: { name, write_uid: userId, write_date: new Date() } })
      await tx.fab_stage_preset_item.deleteMany({ where: { preset_id: id } })
      await tx.fab_stage_preset_item.createMany({ data: items.map(i => ({ ...i, preset_id: id })) })
      // Read inside the lock: a project linked meanwhile is re-applied too.
      const linked = await this.linkedProjects(tx, id)
      for (const p of linked) {
        const rows = presetRows(items, await loadProjectStages(tx, p.id), renames)
        await this.stages.writeList(tx, p.id, rows, userId, { id, name, before: before.name, action: 'preset_update' })
      }
      return { id, name, items, used_by: linked.length, projects: linked.map(p => p.project_code) }
    })
  }

  async remove(id: number, role: string | null): Promise<{ deleted: true }> {
    if (!canEditStages(role)) throw new ForbiddenException('Only admin / BCD can change presets')
    await this.findOrThrow(id)
    await this.prisma.fab_stage_preset.delete({ where: { id } }) // items cascade; projects keep their own copy
    return { deleted: true }
  }

  private linkedProjects(db: Prisma.TransactionClient | PrismaService, presetId: number) {
    return db.project.findMany({ where: { fab_stage_preset_id: presetId }, orderBy: { project_code: 'asc' }, select: { id: true, project_code: true } })
  }

  private async findOrThrow(id: number) {
    const preset = await this.prisma.fab_stage_preset.findUnique({ where: { id } })
    if (!preset) throw new NotFoundException(`Preset ${id} not found`)
    return preset
  }

  // Name 1–80 chars, unique case-insensitive; stages follow the project-list rules.
  private async validate(dto: PresetDto, selfId?: number) {
    const name = typeof dto?.name === 'string' ? dto.name.trim() : ''
    if (!name) throw new BadRequestException('A preset needs a name')
    if (name.length > 80) throw new BadRequestException('Preset name is too long (max 80)')
    if (!Array.isArray(dto?.items)) throw new BadRequestException('A preset needs a list of stages')
    const rows = validateStageList({ stages: dto.items.map(i => ({ name: i?.name, weight: i?.weight })) })
    const others = await this.prisma.fab_stage_preset.findMany({ select: { id: true, name: true } })
    if (others.some(p => p.id !== selfId && p.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new ConflictException('A preset with this name already exists')
    }
    // Renames in this edit: old name → new name (the item's `from`).
    const renames = new Map<string, string>()
    for (const it of dto.items) {
      const from = typeof it?.from === 'string' ? it.from.trim() : ''
      const to = typeof it?.name === 'string' ? it.name.trim() : ''
      if (from && to && from.toLowerCase() !== to.toLowerCase()) renames.set(from, to)
    }
    return { name, items: rows.map((r, i) => ({ name: r.name.trim(), weight: r.weight, seq: i + 1 })), renames }
  }
}
