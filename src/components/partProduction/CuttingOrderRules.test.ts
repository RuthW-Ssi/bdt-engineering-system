import { AxiosError, type AxiosResponse } from 'axios'
import { buildCutBody, isFitMismatchError, isValidOverrideReason, normalizeLabels, prefillRemnants, visibleActions } from './CuttingOrderRules'
import { chunkLabels, labelsPerPage } from './PartTagLabelLayout'

const both = { update: true, delete: true }
const err = (status: number, data: unknown) => new AxiosError('x', 'E', undefined, undefined, { status, data } as AxiosResponse)

describe('visibleActions', () => {
  it('shows only the actions of the current status', () => {
    expect(visibleActions('DRAFT', both)).toEqual(['reserve', 'delete'])
    expect(visibleActions('RESERVED', both)).toEqual(['issue', 'release'])
    expect(visibleActions('ISSUED', both)).toEqual(['cut', 'release'])
    expect(visibleActions('CUT', both)).toEqual([])
  })
  it('hides actions without permission', () => {
    expect(visibleActions('DRAFT', { update: true, delete: false })).toEqual(['reserve'])
    expect(visibleActions('ISSUED', { update: false, delete: true })).toEqual([])
  })
})

describe('override reason', () => {
  it('needs at least 5 characters', () => {
    expect(isValidOverrideReason('abcd')).toBe(false)
    expect(isValidOverrideReason('  abcd  ')).toBe(false)
    expect(isValidOverrideReason('abcde')).toBe(true)
  })
  it('detects a fit mismatch answer', () => {
    expect(isFitMismatchError(err(409, { code: 'FIT_MISMATCH' }))).toBe(true)
    expect(isFitMismatchError(err(422, { message: 'grade differs: override_reason required' }))).toBe(true)
    expect(isFitMismatchError(err(409, { message: 'Plate already reserved' }))).toBe(false)
    expect(isFitMismatchError(err(500, { code: 'FIT_MISMATCH' }))).toBe(false)
    expect(isFitMismatchError(new Error('boom'))).toBe(false)
  })
})

describe('cut remnants', () => {
  it('prefills one row per physical remnant', () => {
    expect(prefillRemnants([{ length_mm: '1200.00', width_mm: 800, count: 2 }, { length_mm: 500, width_mm: 300 }]))
      .toEqual([{ length_mm: '1200', width_mm: '800' }, { length_mm: '1200', width_mm: '800' }, { length_mm: '500', width_mm: '300' }])
    expect(prefillRemnants(undefined)).toEqual([])
  })
  it('sends no_remnant, valid rows, or an error', () => {
    expect(buildCutBody(true, [{ length_mm: 'x', width_mm: '' }])).toEqual({ ok: true, body: { no_remnant: true } })
    expect(buildCutBody(false, [{ length_mm: '1200', width_mm: '800' }])).toEqual({ ok: true, body: { remnants: [{ length_mm: 1200, width_mm: 800 }] } })
    expect(buildCutBody(false, [{ length_mm: '1200', width_mm: '0' }]).ok).toBe(false)
  })
})

describe('labels', () => {
  it('fits 36 labels per A4 page and chunks', () => {
    expect(labelsPerPage).toBe(36)
    expect(chunkLabels(Array.from({ length: 80 }, (_, i) => i)).map(p => p.length)).toEqual([36, 36, 8])
  })
  it('accepts an array or an object response', () => {
    const l = { id: 1, qr: 'data:', part_mark: 'P1', project: 'X', co_code: 'CO-1', tag_part: 1, qty: 2 }
    expect(normalizeLabels([l])).toHaveLength(1)
    expect(normalizeLabels({ labels: [l] })).toHaveLength(1)
    expect(normalizeLabels(undefined)).toEqual([])
  })
})
