import { describe, expect, it } from 'vitest'
import { defaultSortQty, missingReasonText, sortQtyError } from './kitLabels'

describe('kit labels', () => {
  it('words each missing reason with the CO it stands on', () => {
    expect(missingReasonText({ code: 'WAITING_PLATE', co_code: 'CO-000045' })).toBe('Waiting for plate on CO-000045')
    expect(missingReasonText({ code: 'ON_CO_RESERVED', co_id: 7 })).toBe('On CO-000007 (plate reserved)')
    expect(missingReasonText({ code: 'ON_CO_ISSUED', co_code: 'CO-000002' })).toBe('On CO-000002 (plate issued)')
    expect(missingReasonText({ code: 'NOT_NESTED' })).toBe('Not nested')
  })
  it('defaults the sorted qty to the tag qty until something was recorded', () => {
    expect(defaultSortQty(5, 0)).toBe(5)
    expect(defaultSortQty(5, 3)).toBe(3)
  })
  it('keeps the sorted qty within 0..qty', () => {
    expect(sortQtyError(0, 5)).toBeNull()
    expect(sortQtyError(5, 5)).toBeNull()
    expect(sortQtyError(6, 5)).not.toBeNull()
    expect(sortQtyError(-1, 5)).not.toBeNull()
    expect(sortQtyError(1.5, 5)).not.toBeNull()
  })
})
