import { stripCustomerFields, isHiddenCustomerKey } from './strip-customer-fields'

describe('stripCustomerFields', () => {
  it.each([
    'weight_kg', 'total_weight_kg', 'NetWeight', 'fab_plan_finish_date', 'plan_load_date', 'start_date',
    'target_handover', 'target_start', 'target_end', 'due_date', 'create_date', 'write_date', 'date',
    'deleted_at', 'createdAt', 'changedAt', 'fab_plan_breakdown', 'schedule_progress', 'window_start',
    'elapsed_days', 'total_days',
    // Progress stages: phase dates, kg_over, held_kg and friends
    'phase:1:plan', 'phase:12:actual', 'kg_over', 'kg_over_count', 'held_kg', 'held_by_stage',
  ])('hides %s', (k) => expect(isHiddenCustomerKey(k)).toBe(true))

  it.each(['update', 'can_update', 'id', 'name', 'project_code', 'pct', 'status', 'qty', 'mark', 'state', 'format', 'stage:3', 'phase_pct', 'phase:x:plan', 'phase:1:other', 'combined_pct', 'status_phase_id'])(
    'keeps %s',
    (k) => expect(isHiddenCustomerKey(k)).toBe(false),
  )

  it('strips recursively through arrays and nested objects', () => {
    const input = {
      zones: [{ id: 1, pct: 50, total_weight_kg: 900, rows: [{ mark: 'A1', weight_kg: 10, fab_plan_finish_date: 'x' }] }],
      Quantities: { Length: '60 mm', NetWeight: '0.2' },
    }
    expect(stripCustomerFields(input)).toEqual({
      zones: [{ id: 1, pct: 50, rows: [{ mark: 'A1' }] }],
      Quantities: { Length: '60 mm' },
    })
  })

  it('passes primitives and null through', () => {
    expect(stripCustomerFields(null)).toBeNull()
    expect(stripCustomerFields(5)).toBe(5)
  })
})

describe('stripCustomerFields — progress stages', () => {
  it('removes phase dates, kg_over, kg_over_count, held_kg, held_by_stage and weight_kg from a row / rollup', () => {
    const row = {
      mark: 'A1', weight_kg: 120, 'stage:1': 40, 'stage:3': 80, 'phase:1:plan': '2026-12-01', 'phase:1:actual': null,
      kg_over: { 3: 10 }, phase_pct: { 1: 40, 2: 66 },
    }
    expect(stripCustomerFields(row, new Set(['stage:3']))).toEqual({ mark: 'A1', 'stage:1': 40, phase_pct: { 1: 40, 2: 66 } })
    const rollup = { assembly_count: 3, total_weight_kg: 900, kg_over_count: 1, phases: [{ phase_id: 2, pct: 50, held_kg: 70, held_by_stage: [{ stage_id: 3, kg: 70 }], plan_breakdown: [] }] }
    expect(stripCustomerFields(rollup)).toEqual({ assembly_count: 3, phases: [{ phase_id: 2, pct: 50 }] })
  })

  it('hides a kg stage value (a weight under another name) only for the keys it is given; pct / pcs / status stay', () => {
    const row = { 'stage:1': 40, 'stage:3': 80, 'stage:4': 2, 'stage:5': 'Done' }
    expect(stripCustomerFields(row, new Set(['stage:3']))).toEqual({ 'stage:1': 40, 'stage:4': 2, 'stage:5': 'Done' })
    expect(stripCustomerFields(row)).toEqual(row) // no kg keys passed → nothing extra is hidden
  })

  it('a Date value is passed through untouched', () => {
    const d = new Date('2026-12-01')
    expect(stripCustomerFields({ created_at: d, keep: d })).toEqual({ keep: d })
  })
})
