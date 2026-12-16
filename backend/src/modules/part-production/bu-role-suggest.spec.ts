import { plateWidth, suggestRoles } from './bu-role-suggest'

const pl = (part_mark: string, profile: string, length_mm: number | null, qty_per_set = 1) => ({ part_mark, profile, length_mm, qty_per_set })
const roles = (r: ReturnType<typeof suggestRoles>) => Object.fromEntries(r.parts.map(p => [p.part_mark, p.role]))

describe('bu-role-suggest', () => {
  it('plateWidth reads Tekla plate profiles (larger of the two numbers)', () => {
    expect(plateWidth('PL12*200')).toBe(200)
    expect(plateWidth('PL 10x400')).toBe(400)
    expect(plateWidth('PLT300*16')).toBe(300)
    expect(plateWidth('PL12')).toBeNull()
    expect(plateWidth(null)).toBeNull()
  })

  it('1 web + 2 flange marks (0X225 CA1-1 shape): high, widest single long plate is the web', () => {
    const r = suggestRoles([
      pl('D1-w1', 'PL8*300', 4083), pl('D1-f1', 'PL12*150', 4083.26), pl('D1-f2', 'PL12*150', 4071),
      pl('D1-s1', 'PL10*140', 280, 4), // stiffener: short → FIT
      { part_mark: 'B1', profile: 'H200x100', length_mm: 4100, qty_per_set: 1 }, // not a plate: not listed
    ])
    expect(r.confidence).toBe('high')
    expect(roles(r)).toEqual({ 'D1-w1': 'WEB', 'D1-f1': 'FLANGE', 'D1-f2': 'FLANGE', 'D1-s1': 'FIT' })
  })

  it('one flange mark ×2 (0X225 FR1 shape): high, even when the flanges are wider than the web', () => {
    const r = suggestRoles([pl('w4', 'PL6*240', 8356), pl('f5', 'PL10*300', 8356, 2), pl('p1', 'PL10*100', 200, 2)])
    expect(r.confidence).toBe('high')
    expect(roles(r)).toEqual({ w4: 'WEB', f5: 'FLANGE', p1: 'FIT' })
  })

  it('same mark on two rows adds up (2 × 1 = flange pair)', () => {
    const r = suggestRoles([pl('w', 'PL8*400', 5000), pl('f', 'PL12*200', 5000), pl(' F ', 'PL12*200', 5000)])
    expect(r.confidence).toBe('high')
    expect(r.parts.map(p => [p.part_mark, p.role, p.qty_per_set])).toEqual([['w', 'WEB', 1], ['f', 'FLANGE', 2]])
  })

  it('ambiguous: three equally wide single long plates → low (web not unique)', () => {
    const r = suggestRoles([pl('a', 'PL10*200', 3000), pl('b', 'PL10*200', 3000), pl('c', 'PL10*200', 3000)])
    expect(r.confidence).toBe('low')
    expect(r.reason).toMatch(/Web not wider/)
  })

  it('ambiguous: a fourth long plate → low (4 long pieces per set)', () => {
    const r = suggestRoles([pl('w', 'PL8*400', 5000), pl('f1', 'PL12*200', 5000), pl('f2', 'PL12*200', 5000), pl('x', 'PL6*100', 4900)])
    expect(r.confidence).toBe('low')
    expect(roles(r)).toMatchObject({ w: 'WEB', f1: 'FLANGE', f2: 'FLANGE', x: 'FIT' })
  })

  it('no suggestion: no single long plate / no 2 flange pieces / no lengths / no plates', () => {
    expect(suggestRoles([pl('a', 'PL10*200', 3000, 2), pl('b', 'PL10*100', 3000, 2)]).confidence).toBe('none')
    expect(suggestRoles([pl('w', 'PL10*300', 3000), pl('f', 'PL10*200', 3000, 3)]).confidence).toBe('none')
    expect(suggestRoles([pl('w', 'PL10*300', null), pl('f', 'PL10*200', null, 2)]).confidence).toBe('none')
    expect(suggestRoles([{ part_mark: 'b', profile: 'H300x150', length_mm: 3000, qty_per_set: 1 }]).confidence).toBe('none')
    expect(roles(suggestRoles([pl('a', 'PL10*200', 3000, 2)]))).toEqual({ a: 'FIT' })
  })
})
