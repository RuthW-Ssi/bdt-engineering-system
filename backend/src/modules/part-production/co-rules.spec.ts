import {
  CO_TRANSITIONS, coCode, defaultRemnants, fitCheck, normGrade, plateCode, plateWeightKg, remnantSizeError, reserveDecision,
  tagQty, transitionError, CO_STATUSES, CoAction,
} from './co-rules'

const nesting = { quality: 'SS400', thick_mm: '12', width_mm: '1524', length_mm: '6096' }
const plate = { grade: 'SS400', thick_mm: '12.00', width_mm: '1524', length_mm: '6096' }

describe('co-rules', () => {
  it('codes from id', () => {
    expect(coCode(45)).toBe('CO-000045')
    expect(plateCode(123)).toBe('BP-000123')
  })

  describe('transition table', () => {
    // every (action, status) pair: exactly the plan's arrows are allowed
    const allowed: Record<CoAction, string[]> = {
      reserve: ['DRAFT'], release: ['RESERVED', 'ISSUED'], issue: ['RESERVED'], cut: ['ISSUED'], delete: ['DRAFT'],
    }
    for (const action of Object.keys(allowed) as CoAction[]) {
      for (const status of CO_STATUSES) {
        const ok = allowed[action].includes(status)
        it(`${action} from ${status} → ${ok ? 'allowed' : '409'}`, () => {
          if (ok) expect(transitionError(action, status)).toBeNull()
          else expect(transitionError(action, status)).toMatch(`Cannot ${action}`)
        })
      }
    }
    it('targets', () => {
      expect(CO_TRANSITIONS.reserve.to).toBe('RESERVED')
      expect(CO_TRANSITIONS.release.to).toBe('DRAFT')
      expect(CO_TRANSITIONS.issue.to).toBe('ISSUED')
      expect(CO_TRANSITIONS.cut.to).toBe('CUT')
    })
    it('CUT is final', () => {
      for (const a of Object.keys(allowed) as CoAction[]) expect(transitionError(a, 'CUT')).not.toBeNull()
    })
  })

  describe('fit check', () => {
    it('exact fit has no problems; bigger plate or rotated plate fits', () => {
      expect(fitCheck(plate, nesting)).toEqual([])
      expect(fitCheck({ ...plate, width_mm: 2438, length_mm: 6096 }, nesting)).toEqual([])
      expect(fitCheck({ ...plate, width_mm: 6096, length_mm: 1524 }, nesting)).toEqual([])
    })
    it('grade is normalised', () => {
      expect(normGrade(' ss-400 ')).toBe('SS400')
      expect(fitCheck({ ...plate, grade: 'ss 400' }, nesting)).toEqual([])
    })
    it('thickness mismatch is never overridable', () => {
      const p = fitCheck({ ...plate, thick_mm: 10 }, nesting)
      expect(p).toEqual([expect.objectContaining({ field: 'thickness', overridable: false })])
      const d = reserveDecision(p, 'supervisor said OK')
      expect(d.ok).toBe(false)
    })
    it('nesting without thickness cannot be reserved', () => {
      expect(reserveDecision(fitCheck(plate, { ...nesting, thick_mm: null }), 'long enough reason').ok).toBe(false)
    })
    it('grade and size problems need an override reason of ≥ 5 characters', () => {
      const p = fitCheck({ ...plate, grade: 'SM490', width_mm: 1500 }, nesting)
      expect(p.map(x => x.field)).toEqual(['grade', 'size'])
      expect(p.every(x => x.overridable)).toBe(true)
      expect(reserveDecision(p, undefined).ok).toBe(false)
      expect(reserveDecision(p, '  ok  ').ok).toBe(false)
      expect(reserveDecision(p, ' higher grade ok ')).toEqual({ ok: true, override: 'higher grade ok' })
    })
    it('no problems → no override stored even if a reason is sent', () => {
      expect(reserveDecision([], 'some reason')).toEqual({ ok: true, override: null })
    })
  })

  describe('remnants', () => {
    const rows = [{ length_mm: '2000', width_mm: '1524', count: 3 }, { length_mm: null, width_mm: '10', count: 1 }]
    it('splits the nesting remnant count over its plates (ceil) and skips rows without size', () => {
      expect(defaultRemnants(rows, 3)).toEqual([{ length_mm: 2000, width_mm: 1524 }])
      expect(defaultRemnants(rows, 1)).toHaveLength(3)
      expect(defaultRemnants([{ length_mm: 500, width_mm: 400, count: 1 }], 3)).toHaveLength(1)
      expect(defaultRemnants([{ length_mm: 500, width_mm: 400, count: null }], null)).toHaveLength(1)
    })
    it('remnant must fit inside the parent plate', () => {
      expect(remnantSizeError(plate, [{ length_mm: 1524, width_mm: 2000 }])).toBeNull()
      expect(remnantSizeError(plate, [{ length_mm: 7000, width_mm: 100 }])).toMatch('bigger than the plate')
      expect(remnantSizeError(plate, [{ length_mm: 0, width_mm: 100 }])).toMatch('greater than 0')
    })
    it('weight', () => {
      expect(plateWeightKg(12, 1524, 2000)).toBe(287.122)
    })
  })

  it('tag qty = nested per plate, none when missing', () => {
    expect(tagQty(4)).toBe(4)
    expect(tagQty(0)).toBe(0)
    expect(tagQty(null)).toBe(0)
  })
})
