import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../../prisma/prisma.service'
import { canEditStages, validateStageList, type StageInput } from './fab-stages.service'

// Named fabrication stage lists any project can start from (2026-12-08, wiki
// project-fab-stages-plan). Using one COPIES its stages into the project, so
// editing or deleting a preset never changes a project.
export interface PresetDto { name: string; items: StageInput[] }
export interface PresetOut { id: number; name: string; items: { name: string; weight: number; seq: number }[]; used_by: number }

const signature = (list: { name: string; weight: number }[]) => list.map(s => `${s.name.trim().toLowerCase()}:${s.weight}`).join('|')

@Injectable()
export class FabPresetsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(role: string | null): Promise<{ presets: PresetOut[]; can_edit: boolean }> {
    const [presets, stages] = await Promise.all([
      this.prisma.fab_stage_preset.findMany({
        orderBy: { name: 'asc' },
        select: { id: true, name: true, items: { orderBy: { seq: 'asc' }, select: { name: true, weight: true, seq: true } } },
      }),
      this.prisma.project_fab_stage.findMany({
        where: { active: true },
        orderBy: [{ project_id: 'asc' }, { seq: 'asc' }],
        select: { project_id: true, name: true, weight: true, seq: true },
      }),
    ])
    // "Used by" = projects whose current list is the same names + weights in
    // the same order — informational only (projects hold their own copy).
    const byProject = new Map<number, { name: string; weight: number; seq: number }[]>()
    for (const s of stages) byProject.set(s.project_id, [...(byProject.get(s.project_id) ?? []), s])
    const projectSigs = [...byProject.values()].map(list => signature([...list].sort((a, b) => a.seq - b.seq)))
    return {
      presets: presets.map(p => ({ ...p, used_by: projectSigs.filter(sig => sig === signature(p.items)).length })),
      can_edit: canEditStages(role),
    }
  }

  async create(dto: PresetDto, userId: number, role: string | null): Promise<PresetOut> {
    if (!canEditStages(role)) throw new ForbiddenException('Only admin / BCD can change presets')
    const { name, items } = await this.validate(dto)
    const created = await this.prisma.fab_stage_preset.create({
      data: { name, create_uid: userId, write_uid: userId, items: { create: items } },
      select: { id: true, name: true, items: { orderBy: { seq: 'asc' }, select: { name: true, weight: true, seq: true } } },
    })
    return { ...created, used_by: 0 }
  }

  async update(id: number, dto: PresetDto, userId: number, role: string | null): Promise<PresetOut> {
    if (!canEditStages(role)) throw new ForbiddenException('Only admin / BCD can change presets')
    await this.findOrThrow(id)
    const { name, items } = await this.validate(dto, id)
    return this.prisma.$transaction(async tx => {
      await tx.fab_stage_preset_item.deleteMany({ where: { preset_id: id } })
      const updated = await tx.fab_stage_preset.update({
        where: { id },
        data: { name, write_uid: userId, write_date: new Date(), items: { create: items } },
        select: { id: true, name: true, items: { orderBy: { seq: 'asc' }, select: { name: true, weight: true, seq: true } } },
      })
      return { ...updated, used_by: 0 }
    })
  }

  async remove(id: number, role: string | null): Promise<{ deleted: true }> {
    if (!canEditStages(role)) throw new ForbiddenException('Only admin / BCD can change presets')
    await this.findOrThrow(id)
    await this.prisma.fab_stage_preset.delete({ where: { id } }) // items cascade; projects keep their own copy
    return { deleted: true }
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
    const rows = validateStageList({ stages: (dto.items ?? []).map(i => ({ name: i?.name, weight: i?.weight })) })
    const others = await this.prisma.fab_stage_preset.findMany({ select: { id: true, name: true } })
    if (others.some(p => p.id !== selfId && p.name.trim().toLowerCase() === name.toLowerCase())) {
      throw new ConflictException('A preset with this name already exists')
    }
    return { name, items: rows.map((r, i) => ({ name: r.name.trim(), weight: r.weight, seq: i + 1 })) }
  }
}
