import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { canEditPhase, cleanDepartments } from './progress-department'
import { INPUT_TYPES, STAGE_ROWS_SELECT, buildView, computePhasePct, loadProjectConfig, type ConfigStage, type InputType, type PhaseDef } from './progress-store'

// A project's progress config: phases (Fabrication, Transportation, ...) each
// holding stages (2026-12-14, wiki project-progress-stages-plan). Read by
// everyone; changed only by admin / BCD applying a preset — the list itself is
// never edited inside a project.
export interface StageInput { name: string; input_type?: string; weight: number; status_values?: string[]; status_done?: string | null; from?: string }
export interface PhaseInput { name: string; has_dates?: boolean; departments?: string[]; legacy_key?: string | null; color?: string; from?: string; stages: StageInput[] }
export interface ApplyPresetDto { preset_id: number }

export interface NormStage { name: string; input_type: InputType; weight: number; status_values: string[]; status_done: string | null; from?: string }
export interface NormPhase { name: string; has_dates: boolean; departments: string[]; legacy_key: string | null; color: string; from?: string; stages: NormStage[] }

const LEGACY_KEYS = ['fabrication', 'transport', 'payment', 'erection']
export const DEFAULT_PHASE_COLOR = '#8E8E8E'
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/

export const canEditConfig = (role: string | null | undefined) => role === 'admin' || (role ?? '').trim().toUpperCase() === 'BCD'
const norm = (name: string) => name.trim().toLowerCase()

export interface PlanStage { desired: NormStage; match: ConfigStage | null }
export interface PlanPhase { desired: NormPhase; match: PhaseDef | null; stages: PlanStage[]; removedStages: ConfigStage[] }
export interface Plan { phases: PlanPhase[]; removedPhases: PhaseDef[] }
export interface Drop { phase: string; mark: string; zone: string; from: number; to: number }

@Injectable()
export class ProgressStagesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(projectCode: string, role: string | null) {
    const project = await this.findProjectOrThrow(projectCode)
    const preset = project.fab_stage_preset_id != null
      ? await this.prisma.fab_stage_preset.findUnique({ where: { id: project.fab_stage_preset_id } })
      : null
    const phases = await loadProjectConfig(this.prisma, project.id)
    return {
      preset: preset
        ? { id: preset.id, name: preset.name, changed_since_applied: !!project.fab_preset_applied_at && preset.write_date > project.fab_preset_applied_at }
        : null,
      phases: phases.map(p => ({ ...p, can_edit: canEditPhase(role, p) })),
      can_edit_config: canEditConfig(role),
    }
  }

  // "Use for this project", read-only: the marks the preset would drop below 100.
  async previewPreset(projectCode: string, dto: ApplyPresetDto) {
    const project = await this.findProjectOrThrow(projectCode)
    const preset = await this.findPresetOrThrow(dto?.preset_id)
    const plan = planApply(await loadProjectConfig(this.prisma, project.id), presetToDesired(preset))
    return { dropping: await this.dropsFor(this.prisma, project.id, plan) }
  }

  // "Use for this project": the preset's phases/stages matched by name (same
  // name keeps id and values); the project remembers the preset.
  async applyPreset(projectCode: string, dto: ApplyPresetDto, userId: number, role: string | null) {
    if (!canEditConfig(role)) throw new ForbiddenException('Only admin / BCD can change the progress stages')
    const project = await this.findProjectOrThrow(projectCode)
    const preset = await this.findPresetOrThrow(dto?.preset_id)
    const before = project.fab_stage_preset_id != null && project.fab_stage_preset_id !== preset.id
      ? (await this.prisma.fab_stage_preset.findUnique({ where: { id: project.fab_stage_preset_id } }))?.name ?? null
      : project.fab_stage_preset_id === preset.id ? preset.name : null
    await this.prisma.$transaction(tx => this.writeConfig(tx, project.id, presetToDesired(preset), userId, { id: preset.id, name: preset.name, before }))
    return this.list(projectCode, role)
  }

  // Marks of a project at 100% in a phase that the plan would drop below 100.
  async dropsFor(db: Prisma.TransactionClient | PrismaService, projectId: number, plan: Plan): Promise<Drop[]> {
    const assemblies = await db.bom_assembly.findMany({
      where: { status: 'ACTIVE', dispatch: { project_id: projectId } },
      orderBy: { assembly_mark: 'asc' },
      select: {
        assembly_mark: true, weight_kg: true, qty: true,
        stage_progress: STAGE_ROWS_SELECT,
        dispatch: { select: { zone: { select: { label: true } } } },
      },
    })
    const matchedPhases = new Map(plan.phases.filter(p => p.match).map(p => [p.match!.id, p]))
    const existing = await loadProjectConfig(db, projectId)
    const drops: Drop[] = []
    for (const a of assemblies) {
      const view = buildView(a.stage_progress, [])
      const meta = { qty: a.qty, weightKg: a.weight_kg }
      for (const phase of existing.filter(p => p.active)) {
        const stagesBefore = phase.stages.filter(s => s.active)
        if (!stagesBefore.length) continue
        const from = computePhasePct(stagesBefore, view, meta)
        if (from < 100) continue
        const planned = matchedPhases.get(phase.id)
        const to = planned
          ? computePhasePct(planned.stages.map(ps => ({
              id: ps.match?.id ?? -1, weight: ps.desired.weight, input_type: ps.desired.input_type, status_done: ps.desired.status_done, active: true,
            })), view, meta)
          : 0
        if (to < 100) drops.push({ phase: phase.name, mark: a.assembly_mark, zone: a.dispatch.zone.label, from, to })
      }
    }
    return drops
  }

  // Writes a project's whole config inside the caller's transaction: every
  // phase / stage add, rename, reorder, weight, remove and restore is logged.
  // `applied` also links the project to that preset (a preset edit re-applies through here).
  async writeConfig(tx: Prisma.TransactionClient, projectId: number, desired: NormPhase[], userId: number,
    applied?: { id: number; name: string; before: string | null; action?: 'apply_preset' | 'preset_update' }): Promise<PhaseDef[]> {
    // Same lock an Excel import takes before writing (review M6).
    await tx.$queryRaw`SELECT id FROM project WHERE id = ${projectId} FOR UPDATE`
    const existing = await loadProjectConfig(tx, projectId)
    const plan = planApply(existing, desired)
    const changes: { stage_id: number | null; phase_id: number | null; action: string; old_value: string | null; new_value: string | null }[] = []
    const now = new Date()
    const taken = new Set(existing.map(p => p.legacy_key).filter((k): k is string => !!k))

    for (const [i, pp] of plan.phases.entries()) {
      const seq = i + 1
      const d = pp.desired
      let phaseId: number
      if (!pp.match) {
        // A legacy key (fabrication, …) lives on one phase per project only.
        const legacy = d.legacy_key && !taken.has(d.legacy_key) ? d.legacy_key : null
        if (legacy) taken.add(legacy)
        const created = await tx.project_progress_phase.create({
          data: { project_id: projectId, name: d.name, seq, has_dates: d.has_dates, departments: d.departments, legacy_key: legacy, color: d.color, create_uid: userId, write_uid: userId },
        })
        phaseId = created.id
        changes.push({ stage_id: null, phase_id: phaseId, action: 'phase_add', old_value: null, new_value: d.name })
      } else {
        const m = pp.match
        phaseId = m.id
        if (!m.active) changes.push({ stage_id: null, phase_id: phaseId, action: 'phase_restore', old_value: null, new_value: d.name })
        if (m.active && m.name !== d.name) changes.push({ stage_id: null, phase_id: phaseId, action: 'phase_rename', old_value: m.name, new_value: d.name })
        if (m.active && m.seq !== seq) changes.push({ stage_id: null, phase_id: phaseId, action: 'phase_reorder', old_value: String(m.seq), new_value: String(seq) })
        if (m.active && m.has_dates !== d.has_dates) changes.push({ stage_id: null, phase_id: phaseId, action: 'phase_dates', old_value: m.has_dates ? 'on' : 'off', new_value: d.has_dates ? 'on' : 'off' })
        if (m.active && !sameList(m.departments, d.departments)) changes.push({ stage_id: null, phase_id: phaseId, action: 'phase_departments', old_value: deptLabel(m.departments), new_value: deptLabel(d.departments) })
        if (m.active && m.color.toLowerCase() !== d.color.toLowerCase()) changes.push({ stage_id: null, phase_id: phaseId, action: 'phase_color', old_value: m.color, new_value: d.color })
        const unchanged = m.active && m.name === d.name && m.seq === seq && m.has_dates === d.has_dates && sameList(m.departments, d.departments)
          && m.color.toLowerCase() === d.color.toLowerCase()
        if (!unchanged) {
          await tx.project_progress_phase.update({
            where: { id: m.id },
            data: { name: d.name, seq, has_dates: d.has_dates, departments: d.departments, color: d.color, active: true, write_uid: userId, write_date: now },
          })
        }
      }

      for (const [j, ps] of pp.stages.entries()) {
        const sseq = j + 1
        const sd = ps.desired
        const m = ps.match
        if (!m) {
          const created = await tx.project_fab_stage.create({
            data: {
              project_id: projectId, phase_id: phaseId, name: sd.name, weight: sd.weight, seq: sseq, input_type: sd.input_type,
              status_values: sd.status_values, status_done: sd.status_done, create_uid: userId, write_uid: userId,
            },
          })
          changes.push({ stage_id: created.id, phase_id: phaseId, action: 'add', old_value: null, new_value: sd.name })
          continue
        }
        if (!m.active) changes.push({ stage_id: m.id, phase_id: phaseId, action: 'restore', old_value: null, new_value: sd.name })
        if (m.active && m.name !== sd.name) changes.push({ stage_id: m.id, phase_id: phaseId, action: 'rename', old_value: m.name, new_value: sd.name })
        if (m.active && m.weight !== sd.weight) changes.push({ stage_id: m.id, phase_id: phaseId, action: 'weight', old_value: String(m.weight), new_value: String(sd.weight) })
        if (m.active && m.seq !== sseq) changes.push({ stage_id: m.id, phase_id: phaseId, action: 'reorder', old_value: String(m.seq), new_value: String(sseq) })
        const statusChanged = m.input_type === 'status' && (!sameList(m.status_values, sd.status_values) || m.status_done !== sd.status_done)
        if (m.active && statusChanged) changes.push({ stage_id: m.id, phase_id: phaseId, action: 'status_values', old_value: statusLabel(m), new_value: statusLabel(sd) })
        // A stage that did not change costs no round-trip (a preset save
        // re-applies to every linked project inside one transaction).
        if (m.active && m.name === sd.name && m.weight === sd.weight && m.seq === sseq && !statusChanged) continue
        await tx.project_fab_stage.update({
          where: { id: m.id },
          data: { name: sd.name, weight: sd.weight, seq: sseq, active: true, status_values: sd.status_values, status_done: sd.status_done, write_uid: userId, write_date: now },
        })
      }
      for (const s of pp.removedStages) {
        await tx.project_fab_stage.update({ where: { id: s.id }, data: { active: false, write_uid: userId, write_date: now } })
        changes.push({ stage_id: s.id, phase_id: phaseId, action: 'remove', old_value: s.name, new_value: null })
      }
    }

    for (const p of plan.removedPhases) {
      await tx.project_progress_phase.update({ where: { id: p.id }, data: { active: false, write_uid: userId, write_date: now } })
      await tx.project_fab_stage.updateMany({ where: { phase_id: p.id, active: true }, data: { active: false, write_uid: userId, write_date: now } })
      changes.push({ stage_id: null, phase_id: p.id, action: 'phase_remove', old_value: p.name, new_value: null })
    }

    if (applied) {
      await tx.project.update({ where: { id: projectId }, data: { fab_stage_preset_id: applied.id, fab_preset_applied_at: now } })
      changes.unshift({ stage_id: null, phase_id: null, action: applied.action ?? 'apply_preset', old_value: applied.before, new_value: applied.name })
    }
    if (changes.length) {
      await tx.project_fab_stage_change.createMany({ data: changes.map(c => ({ ...c, project_id: projectId, create_uid: userId })) })
    }
    return loadProjectConfig(tx, projectId)
  }

  // The config's own history (apply preset / phase and stage changes), newest first.
  async history(projectCode: string) {
    const project = await this.findProjectOrThrow(projectCode)
    const [changes, phases] = await Promise.all([
      // newest save first; within one save (same timestamp) in the order written, so "Used preset" leads its group
      this.prisma.project_fab_stage_change.findMany({ where: { project_id: project.id }, orderBy: [{ create_date: 'desc' }, { id: 'asc' }] }),
      loadProjectConfig(this.prisma, project.id),
    ])
    const stages = phases.flatMap(p => p.stages.map(s => ({ ...s, phase_id: p.id })))
    const users = await this.prisma.res_users.findMany({ where: { id: { in: [...new Set(changes.map(c => c.create_uid))] } }, select: { id: true, name: true } })
    const nameOf = new Map(users.map(u => [u.id, u.name]))
    return changes.map(c => {
      const stage = c.stage_id != null ? stages.find(s => s.id === c.stage_id) : undefined
      const phaseId = c.phase_id ?? stage?.phase_id ?? null
      return {
        id: c.id,
        action: c.action,
        phase: phaseId != null ? phases.find(p => p.id === phaseId)?.name ?? null : null,
        stage: stage?.name ?? null,
        old: c.old_value,
        new: c.new_value,
        by: nameOf.get(c.create_uid) ?? `#${c.create_uid}`,
        at: c.create_date,
      }
    })
  }

  private async findPresetOrThrow(id: unknown) {
    const preset = Number.isInteger(id)
      ? await this.prisma.fab_stage_preset.findUnique({
          where: { id: id as number },
          include: { phases: { orderBy: { seq: 'asc' } }, items: { orderBy: { seq: 'asc' } } },
        })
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

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i])
const deptLabel = (d: readonly string[]) => (d.length ? d.join(', ') : '(none)')
const statusLabel = (s: { status_values: readonly string[]; status_done: string | null }) =>
  `${s.status_values.join(', ')}${s.status_done ? ` (done: ${s.status_done})` : ''}`

// ── Plan: match a desired config against a project's current one ──
// Phase by name first (then the renamed-from name, then the same legacy key);
// stage by name AND same input type inside its phase. Same name with another
// type is a remove + add (old values stay on the hidden stage).
export function planApply(existing: PhaseDef[], desired: NormPhase[]): Plan {
  const takenPhase = new Set<number>()
  const matches: (PhaseDef | null)[] = desired.map(() => null)
  const find = (pred: (p: PhaseDef) => boolean) => {
    const c = existing.filter(p => !takenPhase.has(p.id) && pred(p))
    return c.find(p => p.active) ?? c[0] ?? null
  }
  desired.forEach((d, i) => { const m = find(p => norm(p.name) === norm(d.name)); if (m) { takenPhase.add(m.id); matches[i] = m } })
  desired.forEach((d, i) => {
    if (matches[i] || !d.from) return
    const m = find(p => p.active && norm(p.name) === norm(d.from!))
    if (m) { takenPhase.add(m.id); matches[i] = m }
  })
  // Keeps a renamed Fabrication / Erection phase tied to its old data (legacy readers need it).
  desired.forEach((d, i) => {
    if (matches[i] || !d.legacy_key) return
    const m = find(p => p.legacy_key === d.legacy_key)
    if (m) { takenPhase.add(m.id); matches[i] = m }
  })

  const phases: PlanPhase[] = desired.map((d, i) => {
    const m = matches[i]
    const pool = m ? m.stages : []
    const takenStage = new Set<number>()
    const pick = (pred: (s: ConfigStage) => boolean) => {
      const c = pool.filter(s => !takenStage.has(s.id) && pred(s))
      return c.find(s => s.active) ?? c[0] ?? null
    }
    const sm: (ConfigStage | null)[] = d.stages.map(() => null)
    d.stages.forEach((sd, k) => { const x = pick(s => norm(s.name) === norm(sd.name) && s.input_type === sd.input_type); if (x) { takenStage.add(x.id); sm[k] = x } })
    d.stages.forEach((sd, k) => {
      if (sm[k] || !sd.from) return
      const x = pick(s => s.active && norm(s.name) === norm(sd.from!) && s.input_type === sd.input_type)
      if (x) { takenStage.add(x.id); sm[k] = x }
    })
    return {
      desired: d,
      match: m,
      stages: d.stages.map((sd, k) => ({ desired: sd, match: sm[k] })),
      removedStages: pool.filter(s => s.active && !takenStage.has(s.id)),
    }
  })
  return { phases, removedPhases: existing.filter(p => p.active && !takenPhase.has(p.id)) }
}

// A preset row set as a desired config.
export function presetToDesired(preset: {
  phases: { id: number; name: string; seq: number; has_dates: boolean; departments: string[]; legacy_key: string | null; color: string }[]
  items: { phase_id: number; name: string; weight: number; seq: number; input_type: string; status_values: string[]; status_done: string | null }[]
}): NormPhase[] {
  return [...preset.phases].sort((a, b) => a.seq - b.seq).map(p => ({
    name: p.name, has_dates: p.has_dates, departments: p.departments, legacy_key: p.legacy_key, color: p.color,
    stages: preset.items.filter(i => i.phase_id === p.id).sort((a, b) => a.seq - b.seq).map(i => ({
      name: i.name, input_type: i.input_type as InputType, weight: i.weight, status_values: i.status_values, status_done: i.status_done,
    })),
  }))
}

// Shape + rules on a whole config: phase names 1–60 unique (case-insensitive);
// each phase ≥1 stage, stage names unique inside it, whole-number weights
// 0–100 totalling 100; a status stage has 2–10 unique values (≤40 chars) with
// status_done among them.
const MAX_PHASES = 20
const MAX_STAGES_PER_PHASE = 20
const MAX_DEPARTMENTS_PER_PHASE = 20

export function validateConfig(phases: unknown): NormPhase[] {
  if (!Array.isArray(phases) || !phases.length) throw new BadRequestException('A preset needs at least one phase')
  if (phases.length > MAX_PHASES) throw new BadRequestException(`A preset can have at most ${MAX_PHASES} phases`)
  const phaseNames = new Set<string>()
  const keys = new Set<string>()
  return (phases as PhaseInput[]).map(p => {
    const name = typeof p?.name === 'string' ? p.name.trim() : ''
    if (!name) throw new BadRequestException('Each phase needs a name')
    if (name.length > 60) throw new BadRequestException(`Phase name is too long (max 60): ${name.slice(0, 20)}…`)
    if (phaseNames.has(norm(name))) throw new BadRequestException(`Duplicate phase name: ${name}`)
    phaseNames.add(norm(name))
    const legacy = p.legacy_key == null || p.legacy_key === '' ? null : p.legacy_key
    if (legacy != null && (!LEGACY_KEYS.includes(legacy) || keys.has(legacy))) throw new BadRequestException(`Invalid phase key on ${name}`)
    if (legacy) keys.add(legacy)
    if (!Array.isArray(p.stages) || !p.stages.length) throw new BadRequestException(`Phase ${name} needs at least one stage`)
    if (p.stages.length > MAX_STAGES_PER_PHASE) throw new BadRequestException(`Phase ${name} can have at most ${MAX_STAGES_PER_PHASE} stages`)
    const stageNames = new Set<string>()
    let total = 0
    const stages = p.stages.map(s => {
      const sname = typeof s?.name === 'string' ? s.name.trim() : ''
      if (!sname) throw new BadRequestException(`Each stage in ${name} needs a name`)
      if (sname.length > 60) throw new BadRequestException(`Stage name is too long (max 60): ${sname.slice(0, 20)}…`)
      if (stageNames.has(norm(sname))) throw new BadRequestException(`Duplicate stage name in ${name}: ${sname}`)
      stageNames.add(norm(sname))
      if (!Number.isInteger(s.weight) || s.weight < 0 || s.weight > 100) throw new BadRequestException(`Weight of ${sname} must be a whole number from 0 to 100`)
      total += s.weight
      const input_type = (s.input_type ?? 'pct') as InputType
      if (!INPUT_TYPES.includes(input_type)) throw new BadRequestException(`Unknown input type on ${sname}`)
      let status_values: string[] = []
      let status_done: string | null = null
      if (input_type === 'status') {
        const vals = Array.isArray(s.status_values) ? s.status_values.map(v => (typeof v === 'string' ? v.trim() : '')) : []
        if (vals.length < 2 || vals.length > 10) throw new BadRequestException(`${sname}: a status needs 2 to 10 values`)
        if (vals.some(v => !v || v.length > 40)) throw new BadRequestException(`${sname}: each status value needs 1 to 40 characters`)
        if (new Set(vals.map(norm)).size !== vals.length) throw new BadRequestException(`${sname}: status values must be different`)
        const done = typeof s.status_done === 'string' ? s.status_done.trim() : ''
        if (!vals.includes(done)) throw new BadRequestException(`${sname}: pick which value means done`)
        status_values = vals
        status_done = done
      }
      const from = typeof s.from === 'string' && s.from.trim() ? s.from.trim() : undefined
      return { name: sname, input_type, weight: s.weight, status_values, status_done, ...(from ? { from } : {}) }
    })
    if (total !== 100) throw new BadRequestException(`Weights in ${name} must add up to 100 (now ${total})`)
    const from = typeof p.from === 'string' && p.from.trim() ? p.from.trim() : undefined
    if (p.color != null && (typeof p.color !== 'string' || !HEX_COLOR.test(p.color))) throw new BadRequestException(`Colour of ${name} must look like #RRGGBB`)
    const color = (p.color ?? DEFAULT_PHASE_COLOR).toUpperCase()
    const departments = cleanDepartments(p.departments)
    if (departments.length > MAX_DEPARTMENTS_PER_PHASE) throw new BadRequestException(`Phase ${name} can list at most ${MAX_DEPARTMENTS_PER_PHASE} departments`)
    return { name, has_dates: p.has_dates === true, departments, legacy_key: legacy, color, ...(from ? { from } : {}), stages }
  })
}

// What a plan does to a project, for the preset-edit confirm.
export function planSummary(plan: Plan) {
  return {
    phases_added: plan.phases.filter(p => !p.match).map(p => p.desired.name),
    phases_removed: plan.removedPhases.map(p => p.name),
    stages_added: plan.phases.flatMap(p => p.stages.filter(s => !s.match).map(s => `${p.desired.name} › ${s.desired.name}`)),
    stages_hidden: plan.phases.flatMap(p => p.removedStages.map(s => `${p.desired.name} › ${s.name}`)),
  }
}
