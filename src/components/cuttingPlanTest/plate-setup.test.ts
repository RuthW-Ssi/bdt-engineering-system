import type { CuttingPlanKerf } from '../../api/cutting-plan'
import {
  applySuggestions, checkPickCount, checkValue, clearResults, DEFAULT_MODE, emptyConfig, emptyMachineConfig, fillMachine, fillSuggested, GAS_MACHINE, groupRequest, groupStatus, machineTime, markingMm,
  modeName, NEST_MAX, NEST_MODES, overCaps, partGapOf, pilotStock, precheckGroup, putSize, rederiveFromTypedKerf, suggestedSizes, refusedText, runBlockers, suggestedMachine, syncGroups, syncMachine, tipText, usedSizesFor,
} from './plate-setup'
import type { PlateConfig } from './plate-setup'

// CPP-ST-003 step 2 state. Synthetic kerf rows only (CPP-D-12).
const sizes = (s: { widthMm: number; lengthMm: number; use: boolean }[]) => s.map(x => `${x.widthMm}x${x.lengthMm}${x.use ? '' : ' off'}`)
const PL = 'Plasma [PlainCuttingUnit]'
const row = (thick: string | number, kerf: number, technology = PL): CuttingPlanKerf =>
  ({ id: 1, technology, thick_mm: thick, kerf_mm: kerf, write_user: { id: 1, name: 'Test User' }, write_date: '2026-11-26T03:00:00.000Z' })
const G = (grade: string | null, thicknessMm: number) => ({ grade, thicknessMm })
const ready = (cfg: PlateConfig, ts: number[], margin = 10) => ({
  ...cfg, byThickness: Object.fromEntries(ts.map(t => [t, { marginMm: margin, spacingMm: 10, kerfMm: 3 }])),
})

describe('pilotStock (TC-01)', () => {
  it('HY370 5 / 8 / 12 give their pilot sizes in order, each checked', () => {
    expect(sizes(pilotStock('HY370', 5))).toEqual(['1524x6000', '1480x6000', '1480x5900'])
    expect(sizes(pilotStock('HY370', 8))).toEqual(['1480x9000', '1524x9000', '1524x6000'])
    expect(sizes(pilotStock('HY370', 12))).toEqual(['1524x6000', '1219x13500', '1219x6000'])
    expect(pilotStock('HY370', 12).every(s => s.use)).toBe(true)
  })
  it("'hy370 ' matches HY370; 16 mm of any grade (or none) gives the t16 list", () => {
    expect(sizes(pilotStock('hy370 ', 5))).toEqual(['1524x6000', '1480x6000', '1480x5900'])
    for (const g of ['SM520', 'HY370', 'SM520B', null]) expect(sizes(pilotStock(g, 16))).toEqual(['1480x6000', '1480x9530', '1460x9530'])
  })
  it('no pilot sizes: HY370 10, SM520 12, SM520 5, SM520B 20, HY370 12.5', () => {
    for (const [g, t] of [['HY370', 10], ['SM520', 12], ['SM520', 5], ['SM520B', 20], ['HY370', 12.5]] as const) expect(pilotStock(g, t)).toEqual([])
  })
})

describe('checkValue (TC-02, TC-03)', () => {
  it.each(['spacing', 'margin', 'kerf'] as const)('%s: 0 and 2.5 accepted, empty is null, -1 / abc / 1..2 refused', f => {
    expect(checkValue(f, '0')).toEqual({ ok: true, value: 0 })
    expect(checkValue(f, '2.5')).toEqual({ ok: true, value: 2.5 })
    expect(checkValue(f, '')).toEqual({ ok: true, value: null })
    for (const raw of ['-1', 'abc', '1..2']) expect(checkValue(f, raw)).toEqual({ ok: false, message: 'Enter a number, 0 or more' })
  })
  it('caps: spacing 201, margin 501, kerf 21', () => {
    expect(checkValue('spacing', '201')).toEqual({ ok: false, message: 'Must be 200 or less' })
    expect(checkValue('margin', '501')).toEqual({ ok: false, message: 'Must be 500 or less' })
    expect(checkValue('kerf', '21')).toEqual({ ok: false, message: 'Must be 20 or less' })
  })
  it.each(['stockWidth', 'stockLength', 'cutFeed', 'rapidFeed', 'pierce'] as const)('%s: 0 and -1 refused "Must be more than 0"', f => {
    expect(checkValue(f, '0')).toEqual({ ok: false, message: 'Must be more than 0' })
    expect(checkValue(f, '-1')).toEqual({ ok: false, message: 'Must be more than 0' })
  })
  it('over the cap: width 5001, length 20001, feed 100001, pierce 10.1; pierce 0.10 accepted', () => {
    expect(checkValue('stockWidth', '5001')).toEqual({ ok: false, message: 'Must be 5,000 or less' })
    expect(checkValue('stockLength', '20001')).toEqual({ ok: false, message: 'Must be 20,000 or less' })
    expect(checkValue('cutFeed', '100001')).toEqual({ ok: false, message: 'Must be 100,000 or less' })
    expect(checkValue('pierce', '10.1')).toEqual({ ok: false, message: 'Must be 10 or less' })
    expect(checkValue('pierce', '0.10')).toEqual({ ok: true, value: 0.1 })
  })
})

describe('putSize (TC-05)', () => {
  const list = [{ widthMm: 1524, lengthMm: 6000, use: true }]
  it('6000 x 1524 is refused after normalising; 3000 x 1500 is saved as 1500 x 3000, checked', () => {
    expect(putSize(list, -1, 6000, 1524)).toBe('Already in the list')
    expect(putSize(list, -1, 3000, 1500)).toEqual([...list, { widthMm: 1500, lengthMm: 3000, use: true }])
  })
  it('an edit keeps the Use box; editing a size to itself is not a duplicate', () => {
    const l = [{ widthMm: 1524, lengthMm: 6000, use: false }]
    expect(putSize(l, 0, 6000, 1524)).toEqual([{ widthMm: 1524, lengthMm: 6000, use: false }])
    expect(putSize(l, 0, 1500, 3100)).toEqual([{ widthMm: 1500, lengthMm: 3100, use: false }])
  })
  it('a 7th size is refused, unchecked sizes count; a normalised width over 5,000 is refused', () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ widthMm: 1000, lengthMm: 2000 + i, use: i % 2 === 0 }))
    expect(putSize(six, -1, 1500, 3000)).toBe('Up to 6 sizes')
    expect(putSize(list, -1, 6000, 5500)).toBe('Must be 5,000 or less')
  })
})

describe('runBlockers and status (TC-06)', () => {
  it('in order: thickness lines (edge margin, spacing, kerf), stock lines; empty when all set; 0 counts as set', () => {
    const groups = [G('HY370', 12), G('SM520', 16)]
    let cfg = syncGroups(emptyConfig(), groups)
    cfg = { ...cfg, stock: { ...cfg.stock, 'SM520|16': [], 'HY370|12': cfg.stock['HY370|12'].map(s => ({ ...s, use: false })) }, byThickness: { 12: { marginMm: 5, spacingMm: 9.5, kerfMm: null }, 16: { marginMm: null, spacingMm: null, kerfMm: null } } }
    expect(runBlockers(groups, cfg)).toEqual(['12 mm: enter kerf', '16 mm: enter edge margin, part spacing and kerf', 'HY370 · 12 mm: check at least one stock size', 'SM520 · 16 mm: enter a stock size']) // stock lines in the group order
    expect(groupStatus(groups[0], cfg)).toBe('Needs a checked size')
    expect(groupStatus(groups[1], cfg)).toBe('Needs a stock size')
    const ok = { ...syncGroups(emptyConfig(), groups), byThickness: { 12: { marginMm: 0, spacingMm: 0, kerfMm: 0 }, 16: { marginMm: 0, spacingMm: 0, kerfMm: 0 } } }
    expect(runBlockers(groups, ok)).toEqual([])
    expect(groupStatus(groups[0], ok)).toBe('Ready')
    expect(runBlockers(groups, { ...ok, byThickness: { ...ok.byThickness, 12: { marginMm: 0, spacingMm: null, kerfMm: 1 } } })).toEqual(['12 mm: enter part spacing'])
    expect(groupStatus(groups[0], { ...ok, byThickness: { ...ok.byThickness, 12: { marginMm: 0, spacingMm: 1, kerfMm: null } } })).toBe('Needs kerf for 12 mm')
  })
})

describe('CPP-ST-054 blockers and request per thickness', () => {
  it('AC7: an empty 12 mm margin gives its own line; all three empty at 5 mm gives one line', () => {
    const groups = [G('HY370', 12), G('HY370', 5)]
    const cfg = { ...syncGroups(emptyConfig(), groups), byThickness: { 12: { marginMm: null, spacingMm: 1, kerfMm: 1 }, 5: { marginMm: null, spacingMm: null, kerfMm: null } } }
    expect(runBlockers(groups, cfg)).toEqual(['5 mm: enter edge margin, part spacing and kerf', '12 mm: enter edge margin'])
    expect(groupStatus(groups[0], cfg)).toBe('Needs edge margin for 12 mm')
  })
  it('AC6: the 12 mm and 16 mm groups send marginMm 5 and 0', () => {
    const groups = [G('HY370', 12), G('SM520', 16)]
    const cfg = applySuggestions(syncGroups(emptyConfig(), groups), [row(12, 10), row(16, 15)])
    expect(groups.map(g => groupRequest(g, cfg, []).marginMm)).toEqual([5, 0])
  })
})

describe('groupRequest (TC-07, ST-004 TC-18)', () => {
  it('both 16 mm grades send the 16 mm edge margin, spacing and kerf; unchecked sizes are left out', () => {
    const groups = [G('HY370', 16), G('SM520', 16)]
    let cfg = syncGroups(emptyConfig(), groups)
    cfg = { ...cfg, byThickness: { 16: { marginMm: 10, spacingMm: 10, kerfMm: 3.5 } } }
    cfg.stock['HY370|16'] = cfg.stock['HY370|16'].map((s, i) => ({ ...s, use: i !== 1 }))
    const parts = [{ mark: 'A', qty: 2, netAreaM2: 0.1, grade: 'HY370', thicknessMm: 16, geometry: { outer: [] } }, { mark: 'B', qty: 1, netAreaM2: 0.1, grade: 'SM520', thicknessMm: 16, geometry: { outer: [] } }]
    const a = groupRequest(groups[0], cfg, parts)
    const b = groupRequest(groups[1], cfg, parts)
    expect([a.kerfMm, a.spacingMm, a.marginMm, b.kerfMm, b.spacingMm, b.marginMm]).toEqual([3.5, 10, 10, 3.5, 10, 10])
    expect(a.stock).toEqual([{ widthMm: 1480, lengthMm: 6000 }, { widthMm: 1460, lengthMm: 9530 }])
    expect(a.parts.map(p => p.mark)).toEqual(['A'])
    expect(b.stock).toHaveLength(3)
  })
})

describe('suggestedSizes and suggestedStock (CPP-ST-059, CPP-D-117 a)', () => {
  const sz = (l: { widthMm: number; lengthMm: number }[]) => l.map(x => `${x.widthMm}x${x.lengthMm}`)
  it('pilot sizes first, then fill sizes of the thickness, each size once, any grade', () => {
    expect(sz(suggestedSizes('HY370', 5))).toEqual(['1524x6000', '1480x6000', '1480x5900'])
    expect(sz(suggestedSizes('SM520', 9))).toEqual(['1524x6000', '1480x6000'])
    expect(sz(suggestedSizes('HY370', 7))).toEqual(['1524x6000'])
  })
  it('sizes used before for the same grade and thickness join the end; other grade or thickness do not; width <= length', () => {
    const used = [
      { grade: 'hy 370', thicknessMm: 5, widthMm: 1500, lengthMm: 9500, plates: 4 },
      { grade: 'HY370', thicknessMm: 5, widthMm: 1524, lengthMm: 6000, plates: 9 },
      { grade: 'SM520', thicknessMm: 5, widthMm: 1500, lengthMm: 12000, plates: 2 },
      { grade: 'HY370', thicknessMm: 8, widthMm: 1500, lengthMm: 12000, plates: 2 },
    ]
    expect(sz(suggestedSizes('HY370', 5, used))).toEqual(['1524x6000', '1480x6000', '1480x5900', '1500x9500'])
  })
  it('groupRequest carries suggestedStock, at most 12 sizes', () => {
    const groups = [G('HY370', 5)]
    const cfg = syncGroups(emptyConfig(), groups)
    const used = Array.from({ length: 20 }, (_, i) => ({ grade: 'HY370', thicknessMm: 5, widthMm: 1400 + i, lengthMm: 9000, plates: 1 }))
    expect(sz(groupRequest(groups[0], cfg, []).suggestedStock!)).toEqual(['1524x6000', '1480x6000', '1480x5900'])
    expect(groupRequest(groups[0], cfg, [], undefined, used).suggestedStock).toHaveLength(NEST_MAX.suggestedSizes)
  })
})

describe('clearResults (TC-08, ST-004 TC-23)', () => {
  const res = { 'HY370|12': 1, 'SM520|12': 2, 'HY370|5': 3 }
  it('setup (Fill) or new parts: all; a 12 mm spacing or kerf: both 12 mm groups; a stock / Use change: that group; machine: none', () => {
    expect(clearResults(res, { kind: 'setup' })).toEqual({})
    expect(clearResults(res, { kind: 'parts' })).toEqual({})
    expect(clearResults(res, { kind: 'thickness', thicknessMm: 12 })).toEqual({ 'HY370|5': 3 })
    expect(clearResults(res, { kind: 'group', key: 'HY370|5' })).toEqual({ 'HY370|12': 1, 'SM520|12': 2 })
    expect(clearResults(res, { kind: 'machine' })).toBe(res)
  })
  it('CPP-ST-012: a remnant value change clears every result', () => {
    expect(clearResults(res, { kind: 'remnant' })).toEqual({})
  })
})

// CPP-ST-032
describe('nesting mode (CPP-ST-032)', () => {
  it('opens on Most parts (CPP-D-38 a); the screen names; both modes are ready (CPP-ST-033)', () => {
    expect(DEFAULT_MODE).toBe('most-parts')
    expect(NEST_MODES.map(m => [m.id, m.name, m.sub, m.ready])).toEqual([['most-parts', 'Most parts', 'least steel used', true], ['parts-offcut', 'Most parts + remnants', 'least scrap', true], ['experimental', 'Experimental', 'try-out', true]]) // mode 3 added 2026-12-11
    expect(modeName('parts-offcut')).toBe('Most parts + remnants')
  })
  it('a mode change clears every result', () => {
    expect(clearResults({ 'HY370|12': 1, 'HY370|5': 2 }, { kind: 'mode' })).toEqual({})
  })
  it('CPP-ST-033: groupRequest always carries the remnant rule, in both modes', () => {
    const cfg = emptyConfig()
    expect(groupRequest({ grade: 'HY370', thicknessMm: 12 }, { ...cfg, remnant: { gapMm: 18, minShortMm: 106, minLongMm: 1000, slantMm: 10, minAreaM2: 0.4 } }, []).remnant).toEqual({ gapMm: 18, minShortMm: 106, minLongMm: 1000, slantMm: 10, minAreaM2: 0.4 })
  })
  it('groupRequest carries the mode when given and leaves it out when not', () => {
    const groups = [G('HY370', 16)]
    const cfg = syncGroups(emptyConfig(), groups)
    const parts = [{ mark: 'A', qty: 2, netAreaM2: 0.1, grade: 'HY370', thicknessMm: 16, geometry: { outer: [] } }]
    expect(groupRequest(groups[0], cfg, parts, 'most-parts').mode).toBe('most-parts')
    expect('mode' in groupRequest(groups[0], cfg, parts)).toBe(false)
  })
  it('a 400 for an unknown mode reads in plain words, starting with the group name', () => {
    expect(refusedText(G('HY370', 12), ['mode must be one of the following values: most-parts, parts-offcut'])).toBe('HY370 · 12 mm: nesting mode not known. Reload the page.')
  })
})

describe('remnant values (CPP-ST-012, CPP-D-10 b)', () => {
  it('start at the legacy 18 / 106 / 1,000 mm; gap may be 0, a side may not; negative or text refused', () => {
    expect(emptyConfig().remnant).toEqual({ gapMm: 18, minShortMm: 106, minLongMm: 1000, slantMm: 10, minAreaM2: 0.4 }) // CPP-ST-058: Min remnant area 0.4 m²
    expect(checkValue('remnantArea', '0')).toEqual({ ok: true, value: 0 })
    expect(checkValue('remnantArea', '0.4')).toEqual({ ok: true, value: 0.4 })
    expect(checkValue('remnantArea', '100.1')).toEqual({ ok: false, message: 'Must be 100 or less' })
    expect(checkValue('remnantArea', '-1').ok).toBe(false)
    expect(checkValue('remnantGap', '0')).toEqual({ ok: true, value: 0 })
    expect(checkValue('remnantGap', '-1')).toEqual({ ok: false, message: 'Enter a number, 0 or more' })
    expect(checkValue('remnantSide', 'abc')).toEqual({ ok: false, message: 'Must be more than 0' })
    expect(checkValue('remnantSide', '0')).toEqual({ ok: false, message: 'Must be more than 0' })
    expect(checkValue('remnantSlant', '0')).toEqual({ ok: true, value: 0 }) // CPP-D-31 b: slant tolerance, 0 allowed
    expect(checkValue('remnantSlant', '-1')).toEqual({ ok: false, message: 'Enter a number, 0 or more' })
    expect(checkValue('remnantSlant', 'abc')).toEqual({ ok: false, message: 'Enter a number, 0 or more' })
    expect(checkValue('remnantSlant', '')).toEqual({ ok: true, value: null })
    expect(checkValue('remnantSide', '20001')).toEqual({ ok: false, message: 'Must be 20,000 or less' })
  })
  it('an emptied value keeps Run off', () => {
    const groups = [G('HY370', 12)]
    const ok = { ...syncGroups(emptyConfig(), groups), byThickness: { 12: { marginMm: 0, spacingMm: 0, kerfMm: 0 } } }
    expect(runBlockers(groups, ok)).toEqual([])
    expect(runBlockers(groups, { ...ok, remnant: { gapMm: null, minShortMm: 106, minLongMm: null, slantMm: 10, minAreaM2: 0.4 } })).toEqual(['Enter remnant gap and min long side'])
    expect(runBlockers(groups, { ...ok, remnant: { ...ok.remnant, slantMm: null } })).toEqual(['Enter slant tolerance'])
    expect(runBlockers(groups, { ...ok, remnant: { ...ok.remnant, minAreaM2: null } })).toEqual(['Enter min remnant area']) // CPP-ST-058
  })
})

describe('syncGroups', () => {
  it('a group that stays keeps its edits; a new group gets its pilot sizes; a gone group and thickness are removed', () => {
    let cfg = syncGroups(emptyConfig(), [G('HY370', 5), G('HY370', 12)])
    cfg = { ...cfg, stock: { ...cfg.stock, 'HY370|5': [{ widthMm: 1500, lengthMm: 3000, use: true }] }, edited: { 'kerf-12': true, 'margin-12': true, 'margin-5': true } }
    const next = syncGroups(cfg, [G('HY370', 5), G('SM520', 16)])
    expect(sizes(next.stock['HY370|5'])).toEqual(['1500x3000'])
    expect(sizes(next.stock['SM520|16'])).toEqual(['1480x6000', '1480x9530', '1460x9530'])
    expect(next.stock['HY370|12']).toBeUndefined()
    expect(Object.keys(next.byThickness)).toEqual(['5', '16'])
    expect(next.edited).toEqual({ 'margin-5': true })
  })
})

describe('suggestions (TC-09 .. TC-12, PO update 3)', () => {
  it('partGap: 5, 10, 12, 14, 16, 25 hit; 20 gives 10, not 15; 4, 11, 15 give none', () => {
    expect([5, 10, 12, 14, 16, 25, 20].map(partGapOf)).toEqual([10, 10, 12, 12, 15, 15, 10])
    expect([4, 11, 15].map(partGapOf)).toEqual([null, null, null])
  })
  it('TC-09: kerf from the Plasma row of the exact thickness; another technology or 12.5 mm is not used; 8 mm stays empty', () => {
    const groups = [G('HY370', 8), G('HY370', 12)]
    const cfg = applySuggestions(syncGroups(emptyConfig(), groups), [row('12', 3), row('12', 2, 'Gas'), row('12.5', 4)])
    expect(cfg.byThickness[12].kerfMm).toBe(3)
    expect(cfg.byThickness[8]).toEqual({ marginMm: null, spacingMm: null, kerfMm: null })
    expect(runBlockers(groups, ready(cfg, [8, 12], 10))).toEqual([])
    expect(runBlockers(groups, cfg)).toContain('8 mm: enter edge margin, part spacing and kerf')
  })
  it('spacing = legacy gap - kerf; margin = 15 - kerf; the ⓘ names the source, who and when', () => {
    const cfg = applySuggestions(syncGroups(emptyConfig(), [G('HY370', 5), G('HY370', 12), G('SM520', 16)]), [row(5, 2.5), row(12, 2.5), row(16, 2.5)])
    expect(cfg.byThickness).toEqual({ 5: { marginMm: 12.5, spacingMm: 7.5, kerfMm: 2.5 }, 12: { marginMm: 12.5, spacingMm: 9.5, kerfMm: 2.5 }, 16: { marginMm: 12.5, spacingMm: 12.5, kerfMm: 2.5 } })
    expect(tipText('K.', cfg, 'kerf-12', 2.5)).toBe('K. Kerf table, Plasma [PlainCuttingUnit], 12 mm, set by Test User on 2026-11-26. You can change it.')
    expect(tipText('S.', cfg, 'spacing-12', 9.5)).toBe('S. Legacy nesting files, median per thickness: 12 mm total gap - 2.5 mm kerf. You can change it.')
    expect(tipText('M.', cfg, 'margin-12', 12.5)).toBe('M. Legacy nesting files: 15 mm total edge gap - 2.5 mm kerf of 12 mm. You can change it.')
  })
  it('CPP-ST-054 AC1: each thickness gets 15 mm minus its own kerf (12 mm kerf 10 gives 5, 16 mm kerf 15 gives 0); no kerf gives no margin', () => {
    const cfg = applySuggestions(syncGroups(emptyConfig(), [G('HY370', 12), G('SM520', 16), G('HY370', 11)]), [row(12, 10), row(16, 15)])
    expect(cfg.byThickness[12].marginMm).toBe(5)
    expect(cfg.byThickness[16].marginMm).toBe(0)
    expect(cfg.byThickness[11]).toEqual({ marginMm: null, spacingMm: null, kerfMm: null })
  })
  it('CPP-ST-054 AC2: kerf 16 gives margin 0, never below 0, and the tip says so; kerf exactly 15 gives 0 with the normal text', () => {
    const cfg = applySuggestions(syncGroups(emptyConfig(), [G('SM520', 20), G('SM520', 16)]), [row(20, 16), row(16, 15)])
    expect(cfg.byThickness[20].marginMm).toBe(0)
    expect(cfg.sugg['margin-20'].text).toBe('Legacy nesting files: 15 mm total edge gap - 16 mm kerf of 20 mm is below 0, so 0 mm. You can change it.')
    expect(cfg.byThickness[16].marginMm).toBe(0)
    expect(cfg.sugg['margin-16'].text).toBe('Legacy nesting files: 15 mm total edge gap - 15 mm kerf of 16 mm. You can change it.')
  })
  it('CPP-ST-060: 20 mm kerf 15, gap 10 gives spacing 0 (never empty), tip says the kerf covers the gap', () => {
    const cfg = applySuggestions(syncGroups(emptyConfig(), [G('SM520', 20)]), [row(20, 15)])
    expect(cfg.byThickness[20]).toEqual({ marginMm: 0, spacingMm: 0, kerfMm: 15 })
    expect(cfg.sugg['spacing-20'].text).toContain('the kerf already covers the gap')
  })
  it('CPP-D-122: 16 mm with no kerf row gets kerf 15, margin 0, spacing 0 and a tip saying it is not from the table; 11 mm stays empty', () => {
    const cfg = applySuggestions(syncGroups(emptyConfig(), [G('SM520', 16), G('HY370', 11)]), [row(12, 2.5)])
    expect(cfg.byThickness[16]).toEqual({ marginMm: 0, spacingMm: 0, kerfMm: 15 })
    expect(cfg.sugg['kerf-16'].text).toBe('No 16 mm row in the kerf table: 15 mm used (CPP-D-122). Change it if the factory says otherwise.')
    expect(cfg.byThickness[11]).toEqual({ marginMm: null, spacingMm: null, kerfMm: null })
  })
  it('CPP-ST-054 AC4: tip text of the 12 mm edge margin with kerf 10', () => {
    const cfg = applySuggestions(syncGroups(emptyConfig(), [G('HY370', 12)]), [row(12, 10)])
    expect(tipText('M.', cfg, 'margin-12', 5)).toBe('M. Legacy nesting files: 15 mm total edge gap - 10 mm kerf of 12 mm. You can change it.')
  })
  it('CPP-ST-054 AC3: a typed 12 mm margin stays through a late kerf fetch and a new thickness; 16 mm still gets its suggestion', () => {
    let cfg = syncGroups(emptyConfig(), [G('HY370', 12)])
    cfg = { ...cfg, byThickness: { 12: { marginMm: 8, spacingMm: null, kerfMm: null } }, edited: { 'margin-12': true } }
    cfg = applySuggestions(cfg, [row(12, 10), row(16, 15)])
    expect(cfg.byThickness[12].marginMm).toBe(8)
    cfg = applySuggestions(syncGroups(cfg, [G('HY370', 12), G('SM520', 16)]), [row(12, 10), row(16, 15)])
    expect(cfg.byThickness[12].marginMm).toBe(8)
    expect(cfg.byThickness[16].marginMm).toBe(0)
    expect(tipText('M.', cfg, 'margin-12', 8)).toContain('Suggested value: 5 mm')
  })
  it('TC-10: a typed kerf is not overwritten by a late fetch or a re-drop; a new thickness gets its suggestion', () => {
    const groups = [G('HY370', 12)]
    let cfg = syncGroups(emptyConfig(), groups)
    cfg = { ...cfg, byThickness: { 12: { marginMm: null, spacingMm: null, kerfMm: 2.5 } }, edited: { 'kerf-12': true } }
    cfg = applySuggestions(cfg, [row(12, 3), row(16, 3.5)])
    expect(cfg.byThickness[12].kerfMm).toBe(2.5)
    expect(tipText('K.', cfg, 'kerf-12', 2.5)).toContain('Suggested value: 3 mm')
    cfg = applySuggestions(syncGroups(cfg, [G('HY370', 12), G('SM520', 16)]), [row(12, 3), row(16, 3.5)])
    expect(cfg.byThickness[12].kerfMm).toBe(2.5)
    expect(cfg.byThickness[16]).toEqual({ marginMm: 11.5, spacingMm: 11.5, kerfMm: 3.5 })
  })
  it('a kerf change does not move the spacing or margin', () => {
    let cfg = applySuggestions(syncGroups(emptyConfig(), [G('HY370', 12)]), [row(12, 2.5)])
    cfg = { ...cfg, byThickness: { 12: { ...cfg.byThickness[12], kerfMm: 4 } }, edited: { 'kerf-12': true } }
    cfg = applySuggestions(syncGroups(cfg, [G('HY370', 12), G('HY370', 16)]), [row(12, 2.5), row(16, 5)])
    expect(cfg.byThickness[12].spacingMm).toBe(9.5)
    expect(cfg.byThickness[12].marginMm).toBe(12.5)
  })
  it('TC-11: a fetch error (or not loaded yet) leaves every value empty', () => {
    const cfg = syncGroups(emptyConfig(), [G('HY370', 12)])
    expect(applySuggestions(cfg, 'error')).toBe(cfg)
    expect(applySuggestions(cfg, undefined)).toBe(cfg)
  })
  it('a field with no suggestion keeps the plain tooltip', () => {
    expect(tipText('Plain.', emptyConfig(), 'kerf-12', null)).toBe('Plain.')
  })
})

describe('fillSuggested (REQ-010)', () => {
  const groups = [G('HY370', 5), G('SM520', 6), G('SM520', 9), G('SM520', 10), G('SM520', 20), G('SM520', 25), G('SM520', 16)]
  const empty = (): PlateConfig => ({ ...emptyConfig(), stock: {}, byThickness: Object.fromEntries([5, 6, 9, 10, 20, 25, 16].map(t => [t, { marginMm: null, spacingMm: null, kerfMm: null }])), remnant: { gapMm: null, minShortMm: null, minLongMm: null, slantMm: null, minAreaM2: null } })
  const kerfs = [5, 6, 9, 10, 20, 25, 16].map(t => row(t, 2.5))

  it('gives groups with no sizes the pilot sizes of their thickness, Use ticked, other thickness 1524 x 6000', () => {
    const r = fillSuggested(empty(), groups, kerfs)
    const at = (g: string | null, t: number) => sizes(r.cfg.stock[`${g ?? ''}|${t}`])
    expect(at('HY370', 5)).toEqual(['1524x6000', '1480x6000', '1480x5900'])
    expect(at('SM520', 6)).toEqual(['1524x6400', '1524x6000'])
    expect(at('SM520', 9)).toEqual(['1524x6000', '1480x6000'])
    expect(at('SM520', 10)).toEqual(['1480x6000', '1524x6000'])
    expect(at('SM520', 20)).toEqual(['1524x8000', '1524x12100'])
    expect(at('SM520', 16)).toEqual(['1480x6000', '1480x9530', '1460x9530'])
    expect(at('SM520', 25)).toEqual(['1524x6000'])
    expect(r.groups).toBe(7)
  })

  it('audit 2026-12-09: 16 mm has no kerf table row but a kerf typed by hand: Fill gives edge margin max(0, 15 - kerf); a typed or edited margin stays', () => {
    const noRow = kerfs.filter(k => Number(k.thick_mm) !== 16)
    const byT = (m: number | null, k: number | null) => ({ ...empty().byThickness, 16: { marginMm: m, spacingMm: null, kerfMm: k } })
    const a = fillSuggested({ ...empty(), byThickness: byT(null, 15) }, [G('SM520', 16)], noRow)
    expect(a.cfg.byThickness[16].marginMm).toBe(0)
    const b = fillSuggested({ ...empty(), byThickness: byT(null, 10) }, [G('SM520', 16)], noRow)
    expect(b.cfg.byThickness[16].marginMm).toBe(5)
    const c = fillSuggested({ ...empty(), byThickness: byT(null, null) }, [G('SM520', 16)], noRow)
    expect(c.cfg.byThickness[16]).toMatchObject({ marginMm: 0, kerfMm: 15 }) // CPP-D-122 a: no row, so kerf 15 and margin 15 - 15
    const d = fillSuggested({ ...empty(), byThickness: byT(7, 15) }, [G('SM520', 16)], noRow)
    expect(d.cfg.byThickness[16].marginMm).toBe(7)
    const e = fillSuggested({ ...empty(), byThickness: byT(null, 15), edited: { 'margin-16': true } }, [G('SM520', 16)], noRow)
    expect(e.cfg.byThickness[16].marginMm).toBeNull()
  })

  it('fills empty fields only, never a value or size list already set', () => {
    const cfg = { ...empty(), stock: { 'HY370|5': [{ widthMm: 1000, lengthMm: 2000, use: false }] }, remnant: { gapMm: 30, minShortMm: null, minLongMm: null, slantMm: null, minAreaM2: null }, byThickness: { ...empty().byThickness, 5: { marginMm: 7, spacingMm: 4, kerfMm: null } } }
    const r = fillSuggested(cfg, [G('HY370', 5)], kerfs)
    expect(sizes(r.cfg.stock['HY370|5'])).toEqual(['1000x2000 off'])
    expect(r.groups).toBe(0)
    expect(r.cfg.byThickness[5]).toEqual({ marginMm: 7, spacingMm: 4, kerfMm: 2.5 })
    expect(r.cfg.remnant.gapMm).toBe(30)
    expect(r.cfg.remnant.minShortMm).not.toBeNull()
  })

  it('fills a cleared spacing from its suggestion; no kerf table means no spacing / kerf / margin', () => {
    const r1 = fillSuggested(empty(), [G('HY370', 5)], kerfs)
    expect(r1.cfg.byThickness[5]).toEqual({ marginMm: 12.5, spacingMm: 7.5, kerfMm: 2.5 })
    const r2 = fillSuggested(empty(), [G('HY370', 5)], undefined)
    expect(r2.cfg.byThickness[5]).toEqual({ marginMm: null, spacingMm: null, kerfMm: null })
    expect(sizes(r2.cfg.stock['HY370|5']).length).toBe(3)
  })

  it('CPP-ST-054 AC7 + ST-060 AC6: Fill suggested fills only the empty margins; a typed 7 stays, a typed-then-cleared 16 mm margin stays empty', () => {
    const base = syncGroups(emptyConfig(), [G('HY370', 12), G('SM520', 16)])
    const cfg: PlateConfig = { ...base, byThickness: { 12: { marginMm: 7, spacingMm: 1, kerfMm: 10 }, 16: { marginMm: null, spacingMm: 1, kerfMm: 15 } }, edited: { 'margin-12': true, 'margin-16': true } } // 16 mm was typed, then cleared
    const r = fillSuggested(cfg, [], [row(12, 10), row(16, 15)])
    expect(r.cfg.byThickness[12].marginMm).toBe(7)
    expect(r.cfg.byThickness[16].marginMm).toBeNull() // ST-060: an emptied value is never filled again
  })

  it('returns the same cfg when there is nothing to fill', () => {
    const first = fillSuggested(empty(), groups, kerfs).cfg
    const again = fillSuggested(first, groups, kerfs)
    expect(again.cfg).toBe(first)
    expect(again.groups + again.fields).toBe(0)
  })
})

describe('machine values per thickness (CPP-D-34 a / D-35 a)', () => {
  it('exact thickness only: 10 / 3.2 / 30 mm give their legacy values; 7, 11 and 45 mm give none (no interpolation)', () => {
    expect(suggestedMachine(10)).toEqual({ cutFeedMmMin: 2680, rapidFeedMmMin: 10000, pierceMin: 0.1 })
    expect(suggestedMachine(3.2)).toEqual({ cutFeedMmMin: 5776, rapidFeedMmMin: 10000, pierceMin: 0.1 })
    expect(suggestedMachine(30)).toEqual({ cutFeedMmMin: 1290, rapidFeedMmMin: 10000, pierceMin: 0.11 })
    // 8 mm is faster than 6 mm in the real data: a straight line between them would be wrong
    expect(suggestedMachine(8)!.cutFeedMmMin).toBeGreaterThan(suggestedMachine(6)!.cutFeedMmMin!)
    for (const t of [7, 11, 45]) expect(suggestedMachine(t)).toBeNull()
    // Gas is kept apart and not used (no Plasma / Gas choice yet): 20 mm suggests the Plasma values
    expect(GAS_MACHINE[20]).toEqual({ cutFeedMmMin: 400, rapidFeedMmMin: 6000, pierceMin: 0.5 })
    expect(suggestedMachine(20)!.cutFeedMmMin).toBe(2170)
  })

  it('syncMachine: a new thickness gets its values (empty when none), a kept one keeps the user\'s values, a gone one is dropped', () => {
    const m = syncMachine(emptyMachineConfig(), [G('HY370', 12), G('SS400', 12), G('HY370', 7)])
    expect(m.byThickness).toEqual({ 12: { cutFeedMmMin: 2200, rapidFeedMmMin: 10000, pierceMin: 0.1 }, 7: { cutFeedMmMin: null, rapidFeedMmMin: null, pierceMin: null } })
    expect(m.marking).toBe(false)
    const typed = { ...m, marking: true, byThickness: { ...m.byThickness, 12: { cutFeedMmMin: 2500, rapidFeedMmMin: 10000, pierceMin: 0.1 } } }
    const next = syncMachine(typed, [G('HY370', 12), G('HY370', 10)])
    expect(next.byThickness).toEqual({ 12: { cutFeedMmMin: 2500, rapidFeedMmMin: 10000, pierceMin: 0.1 }, 10: { cutFeedMmMin: 2680, rapidFeedMmMin: 10000, pierceMin: 0.1 } })
    expect(next.marking).toBe(true)
  })

  it('fillMachine: fills only empty fields of a thickness that has a suggestion; nothing to fill gives the same object', () => {
    const m = { marking: false, byThickness: { 12: { cutFeedMmMin: null, rapidFeedMmMin: 9000, pierceMin: null }, 7: { cutFeedMmMin: null, rapidFeedMmMin: null, pierceMin: null } } }
    const f = fillMachine(m)
    expect(f.fields).toBe(2)
    expect(f.machine.byThickness).toEqual({ 12: { cutFeedMmMin: 2200, rapidFeedMmMin: 9000, pierceMin: 0.1 }, 7: { cutFeedMmMin: null, rapidFeedMmMin: null, pierceMin: null } })
    const again = fillMachine(f.machine)
    expect(again.machine).toBe(f.machine)
    expect(again.fields).toBe(0)
  })
})

describe('machineTime (legacy formula, CPP-D-36 b marking)', () => {
  const m12 = suggestedMachine(12)!
  const m10 = suggestedMachine(10)!
  it('legacy plate 222-B5-12-3: 165.6 m cut, 114.2 m rapid, 627 starts at 12 mm = 149.4 min', () => {
    const t = machineTime({ cutMm: 165600, rapidMm: 114200, pierces: 627 }, m12, null)!
    expect(t.cutMin).toBeCloseTo(75.27, 2)
    expect(t.rapidMin).toBeCloseTo(11.42, 2)
    expect(t.pierceMin).toBeCloseTo(62.7, 6)
    expect(t.markMin).toBeNull()
    expect(Math.abs(t.totalMin - 149.4)).toBeLessThan(0.05)
  })

  it('legacy plate 205-Z0-10-1: 226.0 m cut, 84.1 m rapid, 419 starts at 10 mm = 134.7 min (printed rows rounded to 0.1)', () => {
    const t = machineTime({ cutMm: 226000, rapidMm: 84100, pierces: 419 }, m10, null)!
    expect(Math.abs(t.totalMin - 134.7)).toBeLessThan(0.1)
  })

  it('a missing value (or no values for the thickness) gives no time', () => {
    const path = { cutMm: 1000, rapidMm: 1000, pierces: 1 }
    expect(machineTime(path, { ...m12, pierceMin: null }, null)).toBeNull()
    expect(machineTime(path, { ...m12, cutFeedMmMin: null }, null)).toBeNull()
    expect(machineTime(path, undefined, null)).toBeNull()
  })

  it('marking on: 7 s per piece + 10 mm per character (spaces not counted) at 6,350 mm/min, added to the total', () => {
    expect(markingMm('A-1')).toBe(30)
    expect(markingMm('B 22')).toBe(30)
    const path = { cutMm: 22000, rapidMm: 10000, pierces: 10 }
    const off = machineTime(path, m12, null)!
    const on = machineTime(path, m12, ['A-1', 'A-1', 'B 22'])!
    // 3 x 7 s = 0.35 min; 90 mm / 6,350 = 0.014173 min
    expect(on.markMin).toBeCloseTo(0.35 + 90 / 6350, 6)
    expect(on.totalMin - off.totalMin).toBeCloseTo(on.markMin!, 9)
    expect(off.totalMin).toBeCloseTo(10 + 1 + 1, 9) // 22,000 / 2,200 + 10,000 / 10,000 + 10 x 0.1
  })
})

// CPP-ST-036 (CPP-D-49 a): 10,000 pcs per mark and per group, checked before a group is sent. Synthetic marks only.
describe('precheckGroup and refusedText (CPP-ST-036)', () => {
  const g = G('HY370', 12)
  const p = (mark: string, qty: number, grade = 'HY370', thicknessMm = 12) => ({ mark, qty, grade, thicknessMm })
  it('the limits are 10,000 pcs per mark and per group (and 12 suggested sizes, CPP-ST-059)', () => { expect(NEST_MAX).toEqual({ qty: 10000, pieces: 10000, suggestedSizes: 12 }) })
  it('a mark over 10,000 pcs: not sent, named with its quantity', () => {
    expect(precheckGroup(g, [p('SYN-HUGE', 999999), p('SYN-1', 2)])).toEqual({ blocked: ['SYN-HUGE: 999,999 pcs is over the limit of 10,000 pcs per mark'], notes: [] })
  })
  it('a group over 10,000 pcs: not sent; exactly 10,000 is sent; other groups do not count', () => {
    expect(precheckGroup(g, [p('SYN-1', 6000), p('SYN-2', 6000)]).blocked).toEqual(['HY370 · 12 mm: 12,000 pcs is over the limit of 10,000 pcs per group'])
    expect(precheckGroup(g, [p('SYN-1', 6000), p('SYN-2', 4000), p('SYN-3', 9000, 'SM520')]).blocked).toBeNull()
    expect(precheckGroup(g, [p('SYN-1', 7310)]).blocked).toBeNull()
  })
  it('qty 0: listed, not sent, the rest of the group runs; nothing left = not sent', () => {
    expect(precheckGroup(g, [p('SYN-0', 0), p('SYN-1', 2)])).toEqual({ blocked: null, notes: ['SYN-0: qty 0 - not nested'] })
    expect(precheckGroup(g, [p('SYN-0', 0), p('SYN-00', 0)])).toEqual({ blocked: ['SYN-0: qty 0 - not nested', 'SYN-00: qty 0 - not nested'], notes: [] })
  })
  it('a 400 starts with the group name; a plain reason is shown, raw DTO text (field paths) never', () => {
    expect(refusedText(g, ['parts.2.qty must not be greater than 10000'])).toBe('HY370 · 12 mm: could not nest this group. Check its values in step 2.')
    expect(refusedText(g, 'SYN-1: the net area is larger than its outline')).toBe('HY370 · 12 mm: SYN-1: the net area is larger than its outline')
    expect(refusedText(G(null, 8), undefined)).toBe('No grade · 8 mm: could not nest this group. Check its values in step 2.')
  })
})

// CPP-ST-039 (CPP-D-48 a): a size's own edge margin goes in the request only when it was typed
describe('groupRequest with a size margin (CPP-ST-039)', () => {
  it('sends marginMm on the size that has one, not on the others; the thickness margin stays', () => {
    const g = G('SM520', 25)
    const cfg: PlateConfig = { ...emptyConfig(), byThickness: { 25: { marginMm: 12.5, spacingMm: 7.5, kerfMm: 2.5 } },
      stock: { 'SM520|25': [{ widthMm: 300, lengthMm: 1200, use: true, marginMm: 2.5 }, { widthMm: 1524, lengthMm: 6000, use: true }, { widthMm: 1500, lengthMm: 6000, use: false, marginMm: 1 }] } }
    const r = groupRequest(g, cfg, [{ mark: 'SYN-1', qty: 1, netAreaM2: 0.08, grade: 'SM520', thicknessMm: 25, geometry: { outer: [] } }])
    expect(r.marginMm).toBe(12.5)
    expect(r.stock).toEqual([{ widthMm: 300, lengthMm: 1200, marginMm: 2.5 }, { widthMm: 1524, lengthMm: 6000 }])
    expect('marginMm' in r.stock[1]).toBe(false)
  })
})

describe('square up value (CPP-ST-035, CPP-D-62 a)', () => {
  it('starts at 20 mm; 0 to 5,000 accepted; negative / text and over 5,000 refused like the remnant fields', () => {
    expect(emptyConfig().squareMm).toBe(20)
    expect(checkValue('square', '0')).toEqual({ ok: true, value: 0 })
    expect(checkValue('square', '5000')).toEqual({ ok: true, value: 5000 })
    expect(checkValue('square', '-1')).toEqual({ ok: false, message: 'Enter a number, 0 or more' })
    expect(checkValue('square', 'abc')).toEqual({ ok: false, message: 'Enter a number, 0 or more' })
    expect(checkValue('square', '5000.01')).toEqual({ ok: false, message: 'Must be 5,000 or less' })
  })
  it('empty: Run asks for it; Fill suggested values puts 20 back and counts it', () => {
    const cfg: PlateConfig = { ...emptyConfig(), squareMm: null }
    expect(runBlockers([], cfg)).toEqual(['Enter square up value'])
    const r = fillSuggested(cfg, [], undefined)
    expect(r.cfg.squareMm).toBe(20)
    expect(r.fields).toBe(1)
    expect(runBlockers([], { ...cfg, squareMm: 20 })).toEqual([])
  })
  it('a change clears every nest result', () => {
    expect(clearResults({ 'HY370|5': 1, 'HY370|12': 2 }, { kind: 'square' })).toEqual({})
  })
})

// CPP-ST-043 (CPP-D-47 b): synthetic grades and sizes (CPP-D-12)
describe('usedSizesFor / overCaps', () => {
  const u = (grade: string, thicknessMm: number, widthMm: number, lengthMm: number, plates: number) => ({ grade, thicknessMm, widthMm, lengthMm, plates })
  it('joins grades upper-case with spaces removed, thickness within 0.01 mm; one line per size, plates added; most plates first', () => {
    const list = [u('TG 1', 8, 1500, 9000, 2), u('tg1', 8.004, 1500, 9000, 3), u('TG1', 8.02, 1500, 6000, 99), u('TG1', 8, 1200, 6000, 5), u('TG2', 8, 1000, 2000, 7)]
    expect(usedSizesFor({ grade: 'TG1', thicknessMm: 8 }, list)).toEqual([{ widthMm: 1200, lengthMm: 6000, plates: 5 }, { widthMm: 1500, lengthMm: 9000, plates: 5 }])
  })
  it('a group with no grade gets no size', () => {
    expect(usedSizesFor({ grade: null, thicknessMm: 8 }, [u('TG1', 8, 1500, 9000, 2)])).toEqual([])
  })
  it('over the stock caps (5,000 x 20,000 mm)', () => {
    expect([overCaps({ widthMm: 5000, lengthMm: 20000 }), overCaps({ widthMm: 5001, lengthMm: 6000 }), overCaps({ widthMm: 1500, lengthMm: 20001 })]).toEqual([false, true, true])
  })
})

// CPP-ST-057 (CPP-D-112 a): remnants picked from the register, page state only
describe('remnant picks (CPP-ST-057)', () => {
  const G12 = { grade: 'HY370', thicknessMm: 12 }
  const pick = { id: 1, offcutNo: 'R-001', widthMm: 500, lengthMm: 2000, count: 2 }
  const withPicks = (picks: typeof pick[]) => ({ ...syncGroups(emptyConfig(), [G12]), remnantPicks: { 'HY370|12': picks } })
  it('checkPickCount: empty is 0, whole numbers 0..available, a higher number is refused', () => {
    expect(checkPickCount('', 2)).toEqual({ ok: true, value: 0 })
    expect(checkPickCount('2', 2)).toEqual({ ok: true, value: 2 })
    expect(checkPickCount('3', 2)).toEqual({ ok: false, message: 'Only 2 available' })
    expect(checkPickCount('1.5', 2)).toEqual({ ok: false, message: 'Only 2 available' })
    expect(checkPickCount('-1', 2)).toEqual({ ok: false, message: 'Only 2 available' })
  })
  it('the request carries remnantStock only for picks with count > 0, and not in stock', () => {
    const cfg = withPicks([pick, { ...pick, id: 2, offcutNo: 'R-002', count: 0 }])
    const req = groupRequest(G12, cfg, [])
    expect(req.remnantStock).toEqual([pick])
    expect(req.stock.length).toBeLessThanOrEqual(6)
    expect(groupRequest(G12, withPicks([]), [])).not.toHaveProperty('remnantStock')
    expect(groupRequest(G12, withPicks([{ ...pick, count: 0 }]), [])).not.toHaveProperty('remnantStock')
  })
  it('syncGroups drops the picks of a group that is gone and keeps the others', () => {
    const cfg = withPicks([pick])
    expect(syncGroups(cfg, [G12]).remnantPicks['HY370|12']).toEqual([pick])
    expect(syncGroups(cfg, [{ grade: 'HY370', thicknessMm: 8 }]).remnantPicks).toEqual({})
  })
  it('another project starts with no picks (emptyConfig)', () => { expect(emptyConfig().remnantPicks).toEqual({}) })
})

// CPP-ST-060: the fill runs by itself (the Fill click is gone); the result must not change
describe('auto fill (CPP-ST-060)', () => {
  const TS = [5, 6, 8, 9, 10, 16, 20]
  const groups = TS.map(t => G('HY370', t))
  const kerfs = TS.map(t => row(t, 2.5))
  const load = (cfg: PlateConfig, ks = kerfs) => fillSuggested(syncGroups(cfg, groups), groups, ks).cfg
  const part = (t: number) => ({ grade: 'HY370', thicknessMm: t, mark: `P-${t}`, qty: 2, netAreaM2: 0.1, geometry: { outer: [{ x: 0, y: 0, r: 0 }, { x: 10, y: 0, r: 0 }, { x: 10, y: 10, r: 0 }] } })

  it('AC2: the 7-thickness job is filled on load with the values the Fill click gave', () => {
    const cfg = load(emptyConfig())
    const spacing: Record<number, number> = { 5: 7.5, 6: 7.5, 8: 7.5, 9: 7.5, 10: 7.5, 16: 12.5, 20: 7.5 }
    for (const t of TS) expect(cfg.byThickness[t]).toEqual({ marginMm: 12.5, spacingMm: spacing[t], kerfMm: 2.5 })
    expect(cfg.remnant).toEqual({ gapMm: 18, minShortMm: 106, minLongMm: 1000, slantMm: 10, minAreaM2: 0.4 })
    expect(cfg.squareMm).toBe(20)
    expect(sizes(cfg.stock['HY370|6'])).toEqual(['1524x6400', '1524x6000'])
    expect(sizes(cfg.stock['HY370|20'])).toEqual(['1524x8000', '1524x12100'])
    expect(sizes(cfg.stock['HY370|5'])).toEqual(['1524x6000', '1480x6000', '1480x5900']) // pilot sizes stay
    expect(Object.values(syncMachine(emptyMachineConfig(), groups).byThickness).every(m => m.cutFeedMmMin != null)).toBe(true)
  })

  it('AC9: every group request after the auto fill is deep-equal to the one after the old path (syncGroups + applySuggestions, then Fill)', () => {
    const parts = TS.map(part)
    const auto = load(emptyConfig())
    const oldPath = fillSuggested(applySuggestions(syncGroups(emptyConfig(), groups), kerfs), groups, kerfs).cfg
    for (const g of groups) expect(groupRequest(g, auto, parts, 'most-parts')).toEqual(groupRequest(g, oldPath, parts, 'most-parts'))
    // and both are the explicit expected body
    const b = groupRequest(groups[5], auto, parts, 'most-parts')
    expect([b.mode, b.spacingMm, b.marginMm, b.kerfMm, b.remnant]).toEqual(['most-parts', 12.5, 12.5, 2.5, { gapMm: 18, minShortMm: 106, minLongMm: 1000, slantMm: 10, minAreaM2: 0.4 }])
    expect(b.stock.map(s => `${s.widthMm}x${s.lengthMm}`)).toEqual(['1480x6000', '1480x9530', '1460x9530'])
  })

  it('AC5 + L3 2026-12-11: at 16 mm (no table row) kerf 15 is auto-filled (CPP-D-122); a typed kerf 3.2 works out the auto-filled margin and spacing again: 11.8', () => {
    const noRow = kerfs.filter(k => Number(k.thick_mm) !== 16)
    const cfg = load(emptyConfig(), noRow)
    expect(cfg.byThickness[16]).toEqual({ marginMm: 0, spacingMm: 0, kerfMm: 15 })
    const typed = { ...cfg, byThickness: { ...cfg.byThickness, 16: { ...cfg.byThickness[16], kerfMm: 3.2 } }, edited: { ...cfg.edited, 'kerf-16': true as const } }
    const after = fillSuggested(rederiveFromTypedKerf(typed, 16), [], noRow).cfg
    expect(after.byThickness[16]).toEqual({ marginMm: 11.8, spacingMm: 11.8, kerfMm: 3.2 })
    expect(after.sugg['margin-16'].value).toBe(11.8)
  })

  it('L3 2026-12-11: a typed margin or spacing never changes when a kerf is typed; other thicknesses and an untyped kerf are left alone', () => {
    const noRow = kerfs.filter(k => Number(k.thick_mm) !== 16)
    const cfg = load(emptyConfig(), noRow)
    const typed = { ...cfg, byThickness: { ...cfg.byThickness, 16: { marginMm: 4, spacingMm: 0, kerfMm: 3.2 } }, edited: { ...cfg.edited, 'kerf-16': true as const, 'margin-16': true as const } }
    expect(rederiveFromTypedKerf(typed, 16).byThickness[16]).toEqual({ marginMm: 4, spacingMm: 11.8, kerfMm: 3.2 })
    const at5 = { ...cfg, byThickness: { ...cfg.byThickness, 5: { ...cfg.byThickness[5], kerfMm: 3.2 } }, edited: { ...cfg.edited, 'kerf-5': true as const } }
    expect(rederiveFromTypedKerf(at5, 5)).toBe(at5) // ST-054: a table thickness keeps its suggestions
    expect(rederiveFromTypedKerf(cfg, 16)).toBe(cfg) // kerf not typed
  })

  it('AC6: a typed or emptied value is never filled again (late kerf reply, new drop, empty remnant or square)', () => {
    const base = load(emptyConfig())
    const typed: PlateConfig = { ...base, byThickness: { ...base.byThickness, 12: { marginMm: 8, spacingMm: 9.5, kerfMm: 2.5 } }, edited: { 'margin-12': true } }
    expect(fillSuggested(syncGroups(typed, [...groups, G('HY370', 12)]), [], [...kerfs, row(12, 2.5)]).cfg.byThickness[12].marginMm).toBe(8)
    const emptied: PlateConfig = { ...base, byThickness: { ...base.byThickness, 5: { ...base.byThickness[5], spacingMm: null } }, remnant: { ...base.remnant, gapMm: null }, squareMm: null, edited: { 'spacing-5': true, 'remnant-gapMm': true, square: true } }
    const again = fillSuggested(syncGroups(emptied, groups), [], kerfs).cfg
    expect([again.byThickness[5].spacingMm, again.remnant.gapMm, again.squareMm]).toEqual([null, null, null])
    expect(Object.keys(syncGroups(emptied, groups).edited).sort()).toEqual(['remnant-gapMm', 'spacing-5', 'square']) // page-wide keys survive a sync
  })

  it('a group the user emptied keeps no stock when only groups that are new are passed', () => {
    const cfg = { ...load(emptyConfig()), stock: { ...load(emptyConfig()).stock, 'HY370|6': [] } }
    expect(fillSuggested(cfg, [], kerfs).cfg.stock['HY370|6']).toEqual([])
  })
  it('bug 2026-12-09: a kerf reply after remnant and square-up are filled still fills margin, spacing and kerf', () => {
    const early = fillSuggested(syncGroups(emptyConfig(), groups), groups, undefined).cfg // remnant, square and stock filled, kerf table not here yet
    expect(early.byThickness[5]).toEqual({ marginMm: null, spacingMm: null, kerfMm: null })
    const late = fillSuggested(early, groups, kerfs)
    expect(late.cfg).not.toBe(early)
    expect(late.fields).toBe(TS.length * 3)
    for (const t of TS) expect(late.cfg.byThickness[t]).toEqual({ marginMm: 12.5, spacingMm: t === 16 ? 12.5 : 7.5, kerfMm: 2.5 })
  })

  it('bug 2026-12-09: a typed kerf fills margin = max(0, 15 - kerf) and spacing = total gap - kerf', () => {
    const noRow = kerfs.filter(k => Number(k.thick_mm) !== 16)
    const base = load(emptyConfig(), noRow)
    // as the page does it: the typed kerf first works out the auto-filled margin and spacing again (L3 2026-12-11), then the fill
    const typeKerf = (k: number) => fillSuggested(rederiveFromTypedKerf({ ...base, byThickness: { ...base.byThickness, 16: { ...base.byThickness[16], kerfMm: k } }, edited: { ...base.edited, 'kerf-16': true as const } }, 16), [], noRow).cfg.byThickness[16]
    expect(typeKerf(10)).toEqual({ marginMm: 5, spacingMm: 5, kerfMm: 10 })
    expect(typeKerf(20)).toEqual({ marginMm: 0, spacingMm: 0, kerfMm: 20 }) // gap 15 - 20 < 0: both floor at 0 (CPP-ST-060: the kerf covers the gap)
  })
  it('a typed kerf at a thickness with a table row fills an empty margin and spacing from the typed kerf, typed ones stay', () => {
    const base = load(emptyConfig())
    const emptyMS = { ...base, byThickness: { ...base.byThickness, 5: { marginMm: null, spacingMm: null, kerfMm: 10 } }, sugg: {}, edited: { ...base.edited, 'kerf-5': true as const } }
    expect(fillSuggested(emptyMS, [], kerfs).cfg.byThickness[5]).toEqual({ marginMm: 5, spacingMm: 0, kerfMm: 10 }) // 5 mm: total gap 10, so spacing 10 - 10 = 0
    const typedM = { ...emptyMS, byThickness: { ...emptyMS.byThickness, 5: { marginMm: 9, spacingMm: null, kerfMm: 10 } }, edited: { ...emptyMS.edited, 'margin-5': true as const } }
    expect(fillSuggested(typedM, [], kerfs).cfg.byThickness[5].marginMm).toBe(9)
  })
})
