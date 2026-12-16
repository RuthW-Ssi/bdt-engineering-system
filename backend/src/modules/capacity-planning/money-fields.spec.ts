import { round3, stripMoney } from './money-fields'

describe('stripMoney / round3', () => {
  it('drops money keys at any depth, nulls THB/t rate values and money change-log values', () => {
    const v = {
      lines: [{ id: 1, tons_plan: 5, value_mb_plan: 9, gp_pct: 0.1, monthly_revenue: { '2027-01': 1 }, thb_per_ton: 76554 }],
      rates: [{ rate_type: 'THB_PER_TON', value: 76554 }, { rate_type: 'THROUGHPUT', value: 927 }],
      history: [{ field: 'L5.gp_pct', old_value: '0.1', new_value: '0.2' }, { field: 'L5.name', old_value: 'a', new_value: 'b' }],
      at: new Date(0),
    }
    expect(stripMoney(v)).toEqual({
      lines: [{ id: 1, tons_plan: 5 }],
      rates: [{ rate_type: 'THB_PER_TON', value: null }, { rate_type: 'THROUGHPUT', value: 927 }],
      history: [{ field: 'L5.gp_pct', old_value: null, new_value: null }, { field: 'L5.name', old_value: 'a', new_value: 'b' }],
      at: new Date(0),
    })
  })
  it('rounds numbers to 3 decimals, keeps null / strings / dates', () => {
    expect(round3({ a: 1.23456, b: [2.0004, null, 'x'], d: new Date(0) })).toEqual({ a: 1.235, b: [2, null, 'x'], d: new Date(0) })
  })
})
