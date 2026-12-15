import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import {
  ProgressStagesService, canEditConfig, planApply, planSummary, presetToDesired, validateConfig,
  type Drop, type NormPhase, type PhaseInput,
} from './progress-stages.service'
import { loadProjectConfig } from './progress-store'

// Named progress-stage presets (wiki project-progress-stages-plan) — the only
// place phases and stages are edited. A project uses one preset; saving a
// preset re-applies it to every project that uses it (match by name, data
// kept). Deleting a preset leaves projects with the config they have.
// `from` on a phase / stage = its name before this edit, so a rename maps to a rename in each project.
export interface PresetDto { name: string; phases: PhaseInput[] }
export interface PresetOut {
  id: number; name: string; used_by: number; projects: string[]
  phases: { name: string; seq: number; has_dates: boolean; departments: string[]; legacy_key: string | null; color: string
    stages: { name: string; input_type: string; weight: number; seq: number; status_values: string[]; status_done: string | null }[] }[]
}

const PRESET_INCLUDE = { phases: { orderBy: { seq: 'asc' as const } }, items: { orderBy: { seq: 'asc' as const } } }

function toOut(preset: Prisma.fab_stage_presetGetPayload<{ include: typeof PRESET_INCLUDE }>, projects: string[]): PresetOut {
  return {
    id: preset.id, name: preset.name, used_by: projects.length, projects,
    phases: preset.phases.map(p => ({
      name: p.name, seq: p.seq, has_dates: p.has_dates, departments: p.departments, legacy_key: p.legacy_key, color: p.color,
      stages: preset.items.filter(i => i.phase_id === p.id).map(i => ({
        name: i.name, input_type: i.input_type, weight: i.weight, seq: i.seq, status_values: i.status_values, status_done: i.status_done,
      })),
    })),
  }
}

@Injectable()
export class ProgressPresetsService {
  constructor(private readonly prisma: PrismaService, private readonly stages: ProgressStagesService) {}

  async list(role: string | null): Promise<{ presets: PresetOut[]; can_edit: boolean }> {
    const [presets, linked] = await Promise.all([
      this.prisma.fab_stage_preset.findMany({ orderBy: { name: 'asc' }, include: PRESET_INCLUDE }),
      this.prisma.project.findMany({ where: { fab_stage_preset_id: { not: null } }, orderBy: { project_code: 'asc' }, select: { project_code: true, fab_stage_preset_id: true } }),
    ])
    return {
      presets: presets.map(p => toOut(p, linked.filter(l => l.fab_stage_preset_id === p.id).map(l => l.project_code))),
      can_edit: canEditConfig(role),
    }
  }

  // Before saving a preset: per project that uses it, what changes and the marks at 100% that would drop.
  async previewUpdate(id: number, dto: PresetDto) {
    await this.findOrThrow(id)
    const { phases } = await this.validate(dto, id)
    const projects: ({ code: string; dropping: Drop[] } & ReturnType<typeof planSummary>)[] = []
    for (const p of await this.linkedProjects(this.prisma, id)) {
      const plan = planApply(await loadProjectConfig(this.prisma, p.id), phases)
      projects.push({ code: p.project_code, ...planSummary(plan), dropping: await this.stages.dropsFor(this.prisma, p.id, plan) })
    }
    return { projects }
  }

  async create(dto: PresetDto, userId: number, role: string | null): Promise<PresetOut> {
    if (!canEditConfig(role)) throw new ForbiddenException('Only admin / BCD can change presets')
    const { name, phases } = await this.validate(dto)
    const id = await this.prisma.$transaction(async tx => {
      const created = await tx.fab_stage_preset.create({ data: { name, create_uid: userId, write_uid: userId } })
      await this.writePhases(tx, created.id, phases)
      return created.id
    })
    return toOut(await this.prisma.fab_stage_preset.findUniqueOrThrow({ where: { id }, include: PRESET_INCLUDE }), [])
  }

  // Saves the preset and re-applies it to every project using it, in one
  // transaction — a failure anywhere changes nothing.
  async update(id: number, dto: PresetDto, userId: number, role: string | null): Promise<PresetOut> {
    if (!canEditConfig(role)) throw new ForbiddenException('Only admin / BCD can change presets')
    const before = await this.findOrThrow(id)
    const { name, phases } = await this.validate(dto, id)
    return this.prisma.$transaction(async tx => {
      // Update the preset row FIRST: it row-locks the preset, so a second save
      // waits here and then replaces this save's phases instead of adding to them.
      await tx.fab_stage_preset.update({ where: { id }, data: { name, write_uid: userId, write_date: new Date() } })
      await tx.progress_preset_phase.deleteMany({ where: { preset_id: id } }) // items cascade
      await this.writePhases(tx, id, phases)
      // Read inside the lock: a project linked meanwhile is re-applied too.
      const linked = await this.linkedProjects(tx, id)
      for (const p of linked) {
        await this.stages.writeConfig(tx, p.id, phases, userId, { id, name, before: before.name, action: 'preset_update' })
      }
      const saved = await tx.fab_stage_preset.findUniqueOrThrow({ where: { id }, include: PRESET_INCLUDE })
      return toOut(saved, linked.map(p => p.project_code))
    })
  }

  async remove(id: number, role: string | null): Promise<{ deleted: true }> {
    if (!canEditConfig(role)) throw new ForbiddenException('Only admin / BCD can change presets')
    await this.findOrThrow(id)
    await this.prisma.fab_stage_preset.delete({ where: { id } }) // phases + items cascade; projects keep their own copy
    return { deleted: true }
  }

  private async writePhases(tx: Prisma.TransactionClient, presetId: number, phases: NormPhase[]) {
    for (const [i, p] of phases.entries()) {
      const phase = await tx.progress_preset_phase.create({
        data: { preset_id: presetId, name: p.name, seq: i + 1, has_dates: p.has_dates, departments: p.departments, legacy_key: p.legacy_key, color: p.color },
      })
      await tx.fab_stage_preset_item.createMany({
        data: p.stages.map((s, j) => ({
          preset_id: presetId, phase_id: phase.id, name: s.name, weight: s.weight, seq: j + 1,
          input_type: s.input_type, status_values: s.status_values, status_done: s.status_done,
        })),
      })
    }
  }

  private linkedProjects(db: Prisma.TransactionClient | PrismaService, presetId: number) {
    return db.project.findMany({ where: { fab_stage_preset_id: presetId }, orderBy: { project_code: 'asc' }, select: { id: true, project_code: true } })
  }

  private async findOrThrow(id: number) {
    const preset = await this.prisma.fab_stage_preset.findUnique({ where: { id } })
    if (!preset) throw new NotFoundException(`Preset ${id} not found`)
    return preset
  }

  // Name 1–80 chars, unique case-insensitive; phases follow the config rules.
  private async validate(dto: PresetDto, selfId?: number) {
    const name = typeof dto?.name === 'string' ? dto.name.trim() : ''
    if (!name) throw new BadRequestException('A preset needs a name')
    if (name.length > 80) throw new BadRequestException('Preset name is too long (max 80)')
    const phases = validateConfig(dto?.phases)
    const others = await this.prisma.fab_stage_preset.findMany({ select: { id: true, name: true } })
    if (others.some(p => p.id !== selfId && p.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new ConflictException('A preset with this name already exists')
    }
    return { name, phases }
  }
}

export { presetToDesired }
