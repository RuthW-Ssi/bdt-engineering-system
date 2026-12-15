import { describe, it, expect } from 'vitest'
import { canEditAnyPhase, editableByText, lockedNote } from './progressDepartments'

describe('editableByText', () => {
  it('lists BCD first, then the phase departments', () => {
    expect(editableByText({ departments: ['BDP'] })).toBe('BCD, BDP')
    expect(editableByText({ departments: [] })).toBe('BCD')
    expect(editableByText({ departments: ['BSC', 'BTC'] })).toBe('BCD, BSC, BTC')
  })
})

describe('lockedNote', () => {
  it('no note when the user can edit the phase', () => {
    expect(lockedNote({ departments: ['BDP'], can_edit: true })).toBeNull()
  })
  it('a locked phase names who can edit it, BCD first', () => {
    expect(lockedNote({ departments: ['BTC'], can_edit: false })).toBe('Editable by BCD / BTC only')
    expect(lockedNote({ departments: [], can_edit: false })).toBe('Editable by BCD only')
  })
})

describe('canEditAnyPhase', () => {
  it('true when at least one phase is editable', () => {
    expect(canEditAnyPhase([{ can_edit: false }, { can_edit: true }])).toBe(true)
    expect(canEditAnyPhase([{ can_edit: false }])).toBe(false)
    expect(canEditAnyPhase([])).toBe(false)
  })
})
