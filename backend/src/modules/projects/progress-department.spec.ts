import { ForbiddenException, BadRequestException } from '@nestjs/common'
import { assertCanEditFields, canEditPhase, cleanDepartments, phaseOfField } from './progress-department'
import { standardConfig } from './progress-test-fixtures'

const config = standardConfig()
const fab = config[0]

describe('canEditPhase', () => {
  it.each([
    ['admin', true], ['Admin', false], ['admin ', false],
    ['BCD', true], [' bcd ', true],
    ['BDP', true], ['bdp', true],
    ['BSC', false], ['BTE', false], ['', false], [null, false], [undefined, false],
  ])('role %p on Fabrication (BDP) → %p', (role, expected) => {
    expect(canEditPhase(role as string | null | undefined, fab)).toBe(expected)
  })

  it('a phase with no departments is BCD / admin only', () => {
    expect(canEditPhase('BDP', config[1])).toBe(false)
    expect(canEditPhase('BCD', config[1])).toBe(true)
  })
})

describe('phaseOfField / assertCanEditFields', () => {
  it('maps stage and date fields to their phase, and the old payment_status to the payment phase', () => {
    expect(phaseOfField('stage:2', config)?.id).toBe(1)
    expect(phaseOfField('phase:3:actual', config)?.id).toBe(3)
    expect(phaseOfField('payment_status', config)?.id).toBe(2)
    expect(phaseOfField('stage:99', config)).toBeNull()
    expect(phaseOfField('stage:012', config)).toBeNull()
  })

  it('allows an owner its own phase fields and dates', () => {
    expect(() => assertCanEditFields('BDP', ['stage:1', 'phase:1:plan'], config)).not.toThrow()
    expect(() => assertCanEditFields('BSC', ['stage:4', 'phase:3:actual'], config)).not.toThrow()
  })

  it('BCD edits every phase', () => {
    expect(() => assertCanEditFields('BCD', ['stage:1', 'stage:3', 'phase:4:plan'], config)).not.toThrow()
  })

  it('rejects another department, naming the allowed ones', () => {
    expect(() => assertCanEditFields('BDP', ['stage:5'], config)).toThrow(ForbiddenException)
    expect(() => assertCanEditFields('BDP', ['stage:5'], config)).toThrow(/BTC \/ BCD/)
  })

  it('fails closed on an unknown field for everyone but admin', () => {
    expect(() => assertCanEditFields('BCD', ['stage:99'], config)).toThrow(ForbiddenException)
    expect(() => assertCanEditFields('BCD', ['mystery'], config)).toThrow(ForbiddenException)
    expect(() => assertCanEditFields('admin', ['stage:99'], config)).not.toThrow()
  })

  it('"Admin" is not admin', () => {
    expect(() => assertCanEditFields('Admin', ['stage:1'], config)).toThrow(ForbiddenException)
  })
})

describe('cleanDepartments', () => {
  it('trims, upper-cases, drops BCD and repeats', () => {
    expect(cleanDepartments([' bdp ', 'BDP', 'bcd', 'BSC'])).toEqual(['BDP', 'BSC'])
  })
  it('rejects ADMIN and bad names', () => {
    expect(() => cleanDepartments(['admin'])).toThrow(BadRequestException)
    expect(() => cleanDepartments(['a b'])).toThrow(BadRequestException)
    expect(() => cleanDepartments('BDP')).toThrow(BadRequestException)
  })
})
