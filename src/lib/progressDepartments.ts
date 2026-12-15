import type { ProgressPhaseDef } from '../api/projectProgress'

// Which department may edit a phase comes from the API (`can_edit` on each
// phase, backend canEditPhase: admin, BCD, or a department the phase lists).
// This file only words it for the screen (2026-12-14, was GROUP_DEPARTMENTS).

// "BCD, BDP" — BCD always edits, so it is always listed first.
export const editableByText = (phase: Pick<ProgressPhaseDef, 'departments'>) => ['BCD', ...phase.departments].join(', ')

// Note shown next to a phase header when the user can't edit that phase
// (rendered with a trailing red "*"), null when they can.
export function lockedNote(phase: Pick<ProgressPhaseDef, 'departments' | 'can_edit'>): string | null {
  return phase.can_edit ? null : `Editable by ${['BCD', ...phase.departments].join(' / ')} only`
}

// Save / Apply is worth showing when at least one phase is editable.
export const canEditAnyPhase = (phases: Pick<ProgressPhaseDef, 'can_edit'>[]) => phases.some(p => p.can_edit)
