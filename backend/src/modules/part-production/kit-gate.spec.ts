import { evaluateGate, gateMode, gateNote, holdsSets, needOf, voidGateError, GateMarkInput } from './kit-gate'

const mark = (over: Partial<GateMarkInput> = {}): GateMarkInput => ({ assembly_mark: 'A1', need: 2, issued: 2, released: 0, kit_status: 'ISSUED', ...over })

describe('kit gate rules (pure)', () => {
  describe('matrix: mode × short / enough × NA', () => {
    const cases: [string, 'OFF' | 'WARN' | 'BLOCK', GateMarkInput, string, number][] = [
      ['OFF, short', 'OFF', mark({ issued: 0 }), 'OFF', 1],
      ['OFF, enough', 'OFF', mark(), 'OFF', 0],
      ['WARN, short', 'WARN', mark({ issued: 1 }), 'WARN', 1],
      ['WARN, enough', 'WARN', mark(), 'PASS', 0],
      ['WARN, NA kit', 'WARN', mark({ issued: 0, kit_status: 'NA' }), 'PASS', 0],
      ['BLOCK, short', 'BLOCK', mark({ issued: 1 }), 'BLOCK', 1],
      ['BLOCK, enough', 'BLOCK', mark(), 'PASS', 0],
      ['BLOCK, NA kit', 'BLOCK', mark({ issued: 0, kit_status: 'NA' }), 'PASS', 0],
      ['BLOCK, assembly not in kit scope', 'BLOCK', mark({ issued: 0, kit_status: 'NO_KIT' }), 'PASS', 0],
    ]
    it.each(cases)('%s', (_n, mode, m, result, shortages) => {
      const e = evaluateGate(mode, 'BU', [m])
      expect(e.result).toBe(result)
      // OFF still reports which marks are short (preview), but the result never blocks.
      expect(e.shortages).toHaveLength(shortages)
    })
  })

  it('counts sets already released to other WOs of the operation', () => {
    // 3 issued, 2 already released elsewhere → 1 left; a WO needing 2 is short, needing 1 passes
    expect(evaluateGate('BLOCK', 'FIT', [mark({ issued: 3, released: 2, need: 2 })]).shortages).toEqual([{ assembly_mark: 'A1', need: 2, issued: 3, released: 2 }])
    expect(evaluateGate('BLOCK', 'FIT', [mark({ issued: 3, released: 2, need: 1 })]).result).toBe('PASS')
  })

  it('one short mark blocks the whole WO; marks listed with short flags', () => {
    const e = evaluateGate('BLOCK', 'BU', [mark(), mark({ assembly_mark: 'B1', issued: 0 })])
    expect(e.result).toBe('BLOCK')
    expect(e.marks.map(m => m.short)).toEqual([false, true])
  })

  it('needOf = ceil(qty_planned), junk → 0', () => {
    expect(needOf('2.000')).toBe(2)
    expect(needOf(1.2)).toBe(2)
    expect(needOf(null)).toBe(0)
    expect(needOf(-1)).toBe(0)
    expect(needOf({ toString: () => '3' })).toBe(3)
  })

  it('holdsSets: released statuses; ON_HOLD only after a release; NOT_STARTED / CANCELLED never', () => {
    const d = new Date()
    expect(holdsSets({ status: 'RELEASED', released_at: d })).toBe(true)
    expect(holdsSets({ status: 'DONE', released_at: d })).toBe(true)
    expect(holdsSets({ status: 'ON_HOLD', released_at: d })).toBe(true)
    expect(holdsSets({ status: 'ON_HOLD', released_at: null })).toBe(false)
    expect(holdsSets({ status: 'NOT_STARTED', released_at: null })).toBe(false)
    expect(holdsSets({ status: 'CANCELLED', released_at: d })).toBe(false)
  })

  it('gateMode defaults to OFF', () => {
    expect(gateMode(undefined)).toBe('OFF')
    expect(gateMode('bogus')).toBe('OFF')
    expect(gateMode('BLOCK')).toBe('BLOCK')
  })

  it('voidGateError: refuses only when issued − sets drops below the worst operation', () => {
    expect(voidGateError('BU', 'A1', 2, 1, [])).toBeNull()
    expect(voidGateError('BU', 'A1', 2, 1, [{ op: 'OP-000', released: 1 }])).toBeNull()
    expect(voidGateError('BU', 'A1', 2, 1, [{ op: 'OP-000', released: 1 }, { op: 'OP-001', released: 2 }])).toMatch(/drop to 1 .* 2 set\(s\) .* OP-001/)
  })

  it('gateNote lists shortages and the override reason', () => {
    const e = evaluateGate('BLOCK', 'FIT', [mark({ issued: 0 })])
    expect(gateNote(e)).toBe('Kit gate BLOCK (Kit-FIT): released with kit shortage — A1 need 2, issued 0, released 0')
    expect(gateNote(e, 'urgent erection')).toMatch(/^Kit gate OVERRIDE \(BLOCK, Kit-FIT\): urgent erection — A1/)
  })
})
