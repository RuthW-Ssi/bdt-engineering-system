import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { phaseFieldOf, stageIdOf, type PhaseDef } from './progress-store'

// Which department may edit which part of a mark's progress (wiki
// project-progress-stages-plan §5). Each phase lists the extra departments
// that may edit its stage values and its dates; "admin" (exact) and BCD edit
// every phase. This sits on top of the project-tracking:update module
// permission, not instead of it. History:
//   2026-09-29: first per-section version (Payment = BCD, Transport = BSC,
//   Erection = BTC). 2026-12-03: BCD edits every section.
//   2026-12-14: sections became the project's phases; the departments are
//   stored on the phase (progress_preset_phase → project_progress_phase).

const norm = (role: string | null | undefined) => (role ?? '').trim().toUpperCase()
export const normDepartment = norm

// admin (exact literal) and BCD edit every phase; others only phases that list their department.
// Admin must be the exact literal 'admin', the same test as the permission guard
// (permission-map.ts / admin.guard.ts), so 'Admin' or 'admin ' is NOT admin here
// either (security F-002, 2026-09-29). Department names match leniently (trim + case).
export function canEditPhase(role: string | null | undefined, phase: { departments: readonly string[] }): boolean {
  if (role === 'admin') return true
  const r = norm(role)
  return r === 'BCD' || phase.departments.includes(r)
}

// Departments a preset may list: trim + upper, A-Z 0-9 _ -, not ADMIN, BCD dropped (implicit), no repeats.
export function cleanDepartments(input: unknown): string[] {
  if (input == null) return []
  if (!Array.isArray(input)) throw new BadRequestException('departments must be a list')
  const out: string[] = []
  for (const raw of input) {
    const d = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
    if (!/^[A-Z0-9_-]{1,20}$/.test(d)) throw new BadRequestException(`Invalid department: ${String(raw).slice(0, 20)}`)
    if (d === 'ADMIN') throw new BadRequestException('ADMIN cannot be listed as a department')
    if (d !== 'BCD' && !out.includes(d)) out.push(d)
  }
  return out
}

// The phase a field belongs to: stage:<id> through its stage, phase:<id>:… directly,
// the old `payment_status` through the payment phase. Anything else → null.
export function phaseOfField(field: string, config: PhaseDef[]): PhaseDef | null {
  const stageId = stageIdOf(field)
  if (stageId != null) return config.find(p => p.stages.some(s => s.id === stageId)) ?? null
  const ph = phaseFieldOf(field)
  if (ph) return config.find(p => p.id === ph.phaseId) ?? null
  if (field === 'payment_status') return config.find(p => p.legacy_key === 'payment') ?? null
  return null
}

// `changedFields` must be the fields whose value actually changes (the
// change-log diff); a field resent unchanged is not an edit. Admin may change
// anything; for everyone else an unknown field is denied (fail closed).
export function assertCanEditFields(role: string | null | undefined, changedFields: string[], config: PhaseDef[]): void {
  if (role === 'admin') return
  const denied = new Map<string, PhaseDef | null>()
  for (const f of changedFields) {
    const phase = phaseOfField(f, config)
    if (phase && canEditPhase(role, phase)) continue
    denied.set(phase ? String(phase.id) : f, phase)
  }
  if (!denied.size) return
  const dept = (role ?? '').trim() || '(none)'
  const parts = [...denied.values()].map(p => (p ? `${p.name} (only ${[...p.departments, 'BCD'].join(' / ')})` : 'unknown section (admin only)'))
  throw new ForbiddenException(`Department ${dept} cannot edit: ${[...new Set(parts)].join(', ')}`)
}
