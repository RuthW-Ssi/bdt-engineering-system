import { vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ManualPartsDialog } from './ManualPartsDialog'
import { errorsOf, editOf, inputOf, manualChangeText } from '../../lib/bom/manualParts'
import type { ManualPartPrefillDto } from '../../api/dispatches'

const row = (o: Partial<ManualPartPrefillDto> = {}): ManualPartPrefillDto => ({
  part_mark: 'p10', slot: null, profile: 'PL10x100', grade: 'SS400', length_mm: null, weight_kg: 1.5, qty: 36, description: null, used_by: ['DF1 ×2'], conflicts: [], nc_file: null, ...o,
})

function renderDialog(rows: ManualPartPrefillDto[], isBusy = false) {
  const onCancel = vi.fn()
  const onContinue = vi.fn()
  render(<ManualPartsDialog rows={rows} isBusy={isBusy} onCancel={onCancel} onContinue={onContinue} />)
  return { onCancel, onContinue }
}
const continueBtn = () => screen.getByRole('button', { name: /Continue/ })

describe('ManualPartsDialog (BDT-D-08 = required)', () => {
  it('shows the prefilled row; Length empty → "Length is required" and Continue is disabled', () => {
    renderDialog([row()])
    expect(screen.getByText('p10')).toBeInTheDocument()
    expect(screen.getByText('DF1 ×2')).toBeInTheDocument()
    expect(screen.getByLabelText('Profile p10')).toHaveValue('PL10x100')
    expect(screen.getByText('Length is required')).toBeInTheDocument()
    expect(continueBtn()).toBeDisabled()
  })
  it('a Length enables Continue; it sends the rows (trimmed, numbers)', () => {
    const { onContinue } = renderDialog([row({ description: null })])
    fireEvent.change(screen.getByLabelText('Length p10'), { target: { value: '1200.5' } })
    fireEvent.change(screen.getByLabelText('Description p10'), { target: { value: ' bolt ' } })
    expect(continueBtn()).toBeEnabled()
    fireEvent.click(continueBtn())
    expect(onContinue).toHaveBeenCalledWith([{ part_mark: 'p10', profile: 'PL10x100', grade: 'SS400', length_mm: 1200.5, weight_kg: 1.5, qty: 36, description: 'bolt' }])
  })
  it('messages: Profile is required, Weight must be more than 0, whole Qty, Too long (max 60)', () => {
    renderDialog([row({ length_mm: 100 })])
    fireEvent.change(screen.getByLabelText('Profile p10'), { target: { value: '  ' } })
    expect(screen.getByText('Profile is required')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Profile p10'), { target: { value: 'x'.repeat(61) } })
    expect(screen.getByText('Too long (max 60)')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Weight p10'), { target: { value: '0' } })
    expect(screen.getByText('Weight must be more than 0')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Qty p10'), { target: { value: '1.5' } })
    expect(screen.getByText('Qty must be a whole number, 1 or more')).toBeInTheDocument()
    expect(continueBtn()).toBeDisabled()
  })
  it('an NC file: Qty, Grade, Length are read-only "from NC" and Length is not required', () => {
    const { onContinue } = renderDialog([row({ nc_file: 'p10.nc1', length_mm: 200, qty: 5 })])
    expect(screen.getByLabelText('Qty p10')).toBeDisabled()
    expect(screen.getByLabelText('Grade p10')).toBeDisabled()
    expect(screen.getByLabelText('Length p10')).toBeDisabled()
    expect(screen.getAllByText('from NC')).toHaveLength(3)
    expect(screen.getByText('p10.nc1')).toBeInTheDocument()
    fireEvent.click(continueBtn())
    expect(onContinue).toHaveBeenCalledWith([expect.objectContaining({ part_mark: 'p10', qty: 5, length_mm: 200 })])
  })
  it('conflicts show an amber row note; Slot column only in Separate', () => {
    renderDialog([row({ conflicts: ['profile: PL8 / PL10'], slot: 'ACC' })])
    expect(screen.getByText(/Assembly Part List rows disagree/)).toBeInTheDocument()
    expect(screen.getByText(/profile: PL8 \/ PL10/)).toBeInTheDocument()
    expect(screen.getByText('Slot')).toBeInTheDocument()
    expect(screen.getByText('Acc')).toBeInTheDocument()
  })
  it('Cancel upload calls onCancel; busy disables both buttons', () => {
    const { onCancel } = renderDialog([row({ length_mm: 1 })])
    fireEvent.click(screen.getByText('Cancel upload'))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
  it('busy disables Cancel upload and Continue', () => {
    renderDialog([row({ length_mm: 1 })], true)
    expect(screen.getByText('Cancel upload')).toBeDisabled()
    expect(continueBtn()).toBeDisabled()
  })
})

describe('manualParts lib — flag both ways', () => {
  it('lengthRequired=false: empty Length is fine; a bad one is still an error', () => {
    const p = row()
    expect(errorsOf(editOf(p), p, true).length).toBe('Length is required')
    expect(errorsOf(editOf(p), p, false).length).toBeUndefined()
    expect(errorsOf({ ...editOf(p), length: '-1' }, p, false).length).toBe('Length must be more than 0')
    expect(errorsOf({ ...editOf(p), length: '1.234' }, p, false).length).toBe('Max 2 decimals')
    expect(inputOf(editOf(p), p).length_mm).toBeUndefined()
  })
  it('manualChangeText reads "Length: — → 1200"', () => {
    expect(manualChangeText({ field: 'length_mm', old: null, new: 1200 })).toBe('Length: — → 1200')
  })
})
