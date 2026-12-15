import { BadRequestException } from '@nestjs/common'
import { ncText, SET_FILES, setText } from './__fixtures__/synthetic-plates'
import { CuttingPlanPlateTestService } from './cutting-plan-plate-test.service'
import { REASON } from './nc-plate'

// The 17-plate synthetic set (CPP-D-12: no customer files in the repo), see __fixtures__/synthetic-plates.ts
const sample = () => SET_FILES.map(f => ({ originalname: f.name, buffer: Buffer.from(f.text) }))
/** A 1e100 mm square, 1e100 mm thick, unit weight to match: 7.85e294 kg a piece (just under the per-mark limit at qty 1e7). */
const hugePlate = (qty: number, mark: string) => [
  'ST', '** syn.nc1', '  00T100-1', '  SYN', '  8', `  ${mark}`, '  HY370', `  ${qty}`, '  PL1e100', '  B',
  '  1e100', '  1e100', '  1e100', '  1e100', '  1e100', '  0.00', '  7.85e100', '  0.000', '0', '0', '0', '0',
  'AK', '  0.00 0.00 0.00', '  1e100 0.00 0.00', '  1e100 1e100 0.00', '  0.00 1e100 0.00', '  0.00 0.00 0.00', 'EN',
].join('\r\n')
const latin1 = (name: string) => Buffer.from(name, 'utf8').toString('latin1') // what multer gives for a UTF-8 name

describe('CuttingPlanPlateTestService.parse', () => {
  const svc = new CuttingPlanPlateTestService()

  it('no files: 400', () => {
    expect(() => svc.parse([])).toThrow(BadRequestException)
    expect(() => svc.parse(undefined)).toThrow('NC1 files are required')
  })

  it('the 17 synthetic files: 17 parts in grade / thickness / natural mark order, 4 groups (TC-16)', () => {
    const r = svc.parse(sample())
    expect(r.files).toBe(17)
    expect(r.warnings).toEqual([])
    expect(r.parts.map(p => p.mark)).toEqual([
      'SP-2', 'SP-6', 'SP-8', 'SP-9', 'SP-17',
      'SP-5', 'SP-7', 'SP-14',
      'SP-1', 'SP-3', 'SP-4', 'SP-15', 'SP-16',
      'SP-10', 'SP-11', 'SP-12', 'SP-13',
    ])
    expect(r.groups.map(g => [g.grade, g.thicknessMm, g.parts, g.pieces])).toEqual([
      ['HY370', 5, 5, 38], ['HY370', 8, 3, 8], ['HY370', 12, 5, 24], ['SM520', 16, 4, 5],
    ])
    // group totals = per piece x qty, summed
    for (const g of r.groups) {
      const mine = r.parts.filter(p => p.grade === g.grade && p.thicknessMm === g.thicknessMm)
      expect(g.areaM2).toBeCloseTo(mine.reduce((s, p) => s + p.areaM2 * p.qty, 0), 5)
      expect(g.weightKg).toBeCloseTo(mine.reduce((s, p) => s + p.weightKg * p.qty, 0), 2)
    }
    expect(r.groups.reduce((n, g) => n + g.pieces, 0)).toBe(75)
  })

  it('good + bad files: the good ones are parts, the bad ones are named in warnings', () => {
    const good = sample().slice(0, 3)
    const r = svc.parse([
      ...good,
      { originalname: 'readme.nc1', buffer: Buffer.from('hello') },
      { originalname: 'plan.dxf', buffer: Buffer.from('0\nSECTION') },
      { originalname: good[0].originalname, buffer: good[0].buffer },
    ])
    expect(r.files).toBe(6)
    expect(r.parts).toHaveLength(3)
    expect(r.warnings).toEqual([
      { file: 'readme.nc1', reason: REASON.noStEn },
      { file: 'plan.dxf', reason: REASON.notNc },
      { file: good[0].originalname, reason: REASON.duplicate },
    ])
  })

  it('non-plate NC files (PIPE / COUPLING / L / ROD, code B or not) are dropped: no part, no warning, not in files', () => {
    const px = setText('SP-1')
    const asProfile = (p: string) => Buffer.from(px.replace(/(\r?\n)\s*PL12\S*/, `$1  ${p}`))
    const shape = (p: string, code: string) => Buffer.from(px.replace(/(\r?\n)\s*PL12\S*/, `$1  ${p}`).replace(/(\r?\n)\s*B(\r?\n)/, `$1  ${code}$2`))
    const r = svc.parse([
      ...sample().slice(0, 2),
      { originalname: 'pipe.nc1', buffer: asProfile('PIPE 139.8X5') },
      { originalname: 'coupling.nc1', buffer: asProfile('COUPLING 50A') },
      { originalname: 'angle.nc1', buffer: shape('L50X50X5', 'L') },
      { originalname: 'rod.nc1', buffer: shape('ROD 20', 'M') },
      { originalname: 'readme.nc1', buffer: Buffer.from('hello') }, // not NC at all: still a warning
    ])
    expect(r.parts).toHaveLength(2)
    expect(r.files).toBe(3)
    expect(r.nonPlate).toBe(4) // CPP-ST-040: the count is returned, the files are not
    expect(r.warnings).toEqual([{ file: 'readme.nc1', reason: REASON.noStEn }])
  })

  it('CPP-ST-035: square is set for a slanted part and null for a square one; the part itself is not turned', () => {
    const t = (Math.PI * 5) / 180
    const slanted = ([[0, 0], [1000, 0], [1000, 100], [0, 100]] as [number, number][])
      .map(([x, y]) => [Math.round((x * Math.cos(t) - y * Math.sin(t)) * 100) / 100, Math.round((x * Math.sin(t) + y * Math.cos(t)) * 100) / 100] as [number, number])
    const text = ncText({ mark: 'X-5', grade: 'HY370', t: 6, qty: 1, outline: slanted })
    const [p] = svc.parse([{ originalname: 'X-5.nc1', buffer: Buffer.from(text) }]).parts
    expect(p.square!.deg).toBeCloseTo(-5, 2)
    expect(p.square!.boxMm.widthMm).toBeCloseTo(100, 1)
    expect(p.geometry.outer.slice(0, 4).map(q => [q.x, q.y])).toEqual(slanted) // as the NC1 draws it
    expect(p.outerMm.widthMm).toBeGreaterThan(186) // the NC1 box, before any turn
    const r = svc.parse(sample())
    expect(r.parts.map(x => x.square)).toEqual(r.parts.map(() => null)) // the 17 synthetic plates have no slanted outline
  })

  it('CPP-ST-040: no non-plate file gives nonPlate 0', () => {
    expect(svc.parse(sample()).nonPlate).toBe(0)
  })

  it('CPP-ST-040: outerMm is the outline box with arcs, not the header size; width <= length', () => {
    // 137.58 x 62.27 rectangle whose top side bulges 0.59 mm (r 4,011.0 on the 137.58 chord: sagitta
    // 4,011 - sqrt(4,011² - 68.79²) = 0.590 mm); the header keeps 137.58 x 62.27, as Tekla writes it
    const text = ncText({ mark: 'X-9', grade: 'HY370', t: 6, qty: 1, outline: [[0, 0], [137.58, 0], [137.58, 62.27, 4011], [0, 62.27]], lengthMm: 137.58, widthMm: 62.27 })
    const [p] = svc.parse([{ originalname: 'X-9.nc1', buffer: Buffer.from(text) }]).parts
    expect([p.lengthMm, p.widthMm]).toEqual([137.58, 62.27])
    expect(p.outerMm).toEqual({ widthMm: 62.86, lengthMm: 137.58 })
    // a plain rectangle: the box is the header size, smaller side first
    const [q] = svc.parse(sample()).parts.filter(x => x.mark === 'SP-1')
    expect(q.outerMm).toEqual({ widthMm: 145, lengthMm: 320 })
  })

  it('group totals stay finite: samples + bad files + 500 marks just under the per-mark limit in one group (QA r2)', () => {
    // QA r2: a 5 mm plate with unit weight 1e307 was read, and its group total overflowed to Infinity (null in JSON) when
    // rounded. readPlate now leaves such a file out and caps every per-mark total, so no group total can overflow.
    const px2 = setText('SP-2')
    const px17 = setText('SP-17')
    const bad = [
      { originalname: 'uw-1e307.nc1', buffer: Buffer.from(px2.replace('     39.250', '  1e307').replaceAll('SP-2', 'SP-UW')) },
      { originalname: 'nonfinite.nc1', buffer: Buffer.from(px17.replace(/(AK\r?\n[^\n]*\n)([^\n]*)/, '$1  1e200 0.00 0.00 0.00 0.00 0.00 0.00')) },
    ]
    const huge = Array.from({ length: 500 }, (_, i) => ({ originalname: `huge-${i}.nc1`, buffer: Buffer.from(hugePlate(1e7, `H${i}`)) }))
    const r = svc.parse([...sample(), ...bad, ...huge])
    expect(r.parts).toHaveLength(517)
    expect(r.warnings.map(w => w.file)).toEqual(['uw-1e307.nc1', 'nonfinite.nc1'])
    expect(r.warnings[0].reason).toBe(REASON.unitWeight(39.25, 5))
    expect(r.groups).toHaveLength(5)
    for (const g of r.groups) expect([g.parts, g.pieces, g.areaM2, g.weightKg].every(Number.isFinite)).toBe(true)
    // and JSON keeps them as numbers (an Infinity would turn into null)
    expect(JSON.parse(JSON.stringify(r.groups))).toEqual(r.groups)
  })

  it('a Thai file name sent as latin1 comes back as UTF-8', () => {
    const px1 = Buffer.from(setText('SP-1'))
    const r = svc.parse([
      { originalname: latin1('แผ่น-SP-1.nc1'), buffer: px1 },
      { originalname: latin1('ไม่มี-AK.nc1'), buffer: Buffer.from('hello') },
    ])
    expect(r.parts[0]).toMatchObject({ mark: 'SP-1', file: 'แผ่น-SP-1.nc1' }) // mark from the NC1 header
    expect(r.warnings[0].file).toBe('ไม่มี-AK.nc1')
  })

  it('the duplicate check ignores case and spaces: sp-1 after SP-1 is left out as a duplicate', () => {
    const text = setText('SP-1')
    const r = svc.parse([
      { originalname: 'a.nc1', buffer: Buffer.from(text) },
      { originalname: 'b.nc1', buffer: Buffer.from(text.replace(/SP-1/g, 'sp - 1')) },
    ])
    expect(r.parts.map(p => p.mark)).toEqual(['SP-1'])
    expect(r.warnings).toEqual([{ file: 'b.nc1', reason: REASON.duplicate }])
  })
})

// CPP-ST-004: the 17-plate synthetic set, nested per group on the pilot sizes (ST-003 design note) with the legacy total gaps
describe('CuttingPlanPlateTestService.nest', () => {
  const svc = new CuttingPlanPlateTestService()
  const PILOT: Record<string, [number, number][]> = {
    'HY370|5': [[1524, 6000], [1480, 6000], [1480, 5900]],
    'HY370|8': [[1480, 9000], [1524, 9000], [1524, 6000]],
    'HY370|12': [[1524, 6000], [1219, 13500], [1219, 6000]],
    '*|16': [[1480, 6000], [1480, 9530], [1460, 9530]],
  }
  it('every group of the SET passes the result check; plate area >= net area; 75 pieces placed; % uses the net area', async () => {
    const { parts, groups } = svc.parse(sample())
    let pieces = 0
    for (const g of groups) {
      const stock = (PILOT[`${g.grade}|${g.thicknessMm}`] ?? PILOT['*|16']).map(([widthMm, lengthMm]) => ({ widthMm, lengthMm }))
      const mine = parts.filter(p => p.grade === g.grade && p.thicknessMm === g.thicknessMm)
      const r = await svc.nest({ grade: g.grade, thicknessMm: g.thicknessMm, spacingMm: 7.5, marginMm: 12.5, kerfMm: 2.5, stock,
        parts: mine.map(p => ({ mark: p.mark, qty: p.qty, netAreaM2: p.netAreaM2, outer: p.geometry.outer })) })
      expect(r.tooBig).toEqual([])
      expect(r.totals.plates).toBeGreaterThanOrEqual(Math.ceil(r.totals.netAreaM2 / Math.max(...stock.map(s => (s.widthMm * s.lengthMm) / 1e6))))
      const net = mine.reduce((s, p) => s + p.netAreaM2 * p.qty, 0)
      expect(r.totals.netAreaM2).toBeCloseTo(net, 5)
      const gross = mine.reduce((s, p) => s + p.areaM2 * p.qty, 0)
      if (mine.some(p => p.holes.length)) expect(net).toBeLessThan(gross - 1e-6) // holes taken off
      else expect(net).toBeCloseTo(gross, 6) // HY370 5 mm has no holes
      pieces += r.totals.pieces
    }
    expect(pieces).toBe(75)
  })
  it('bad input from the nester is a 400', async () => {
    const outer = [{ x: 0, y: 0, r: 0 }, { x: 0, y: 0, r: 0 }, { x: 0, y: 0, r: 0 }]
    await expect(svc.nest({ grade: null, thicknessMm: 5, spacingMm: 0, marginMm: 0, kerfMm: 0, stock: [{ widthMm: 100, lengthMm: 100 }], parts: [{ mark: 'Z', qty: 1, netAreaM2: 0.000001, outer }] }))
      .rejects.toThrow(new BadRequestException('Z: the outline has no width'))
  })
  // CPP-ST-057: the service has no Prisma at all, so a run with remnants can read and write nothing; remnantStock reaches the nester
  it('CPP-ST-057: a run with remnantStock puts the parts on the remnant and keeps the service free of any DB handle', async () => {
    const outer = [{ x: 0, y: 0, r: 0 }, { x: 400, y: 0, r: 0 }, { x: 400, y: 400, r: 0 }, { x: 0, y: 400, r: 0 }]
    const r = await svc.nest({ grade: 'HY370', thicknessMm: 12, spacingMm: 5, marginMm: 5, kerfMm: 5, stock: [{ widthMm: 1500, lengthMm: 6000 }],
      remnantStock: [{ id: 1, offcutNo: 'R-001', widthMm: 500, lengthMm: 2000, count: 1 }], parts: [{ mark: 'A', qty: 2, netAreaM2: 0.16, outer }] })
    expect(r.plates[0].remnant).toEqual({ id: 1, offcutNo: 'R-001' })
    expect(Object.keys(svc)).toEqual(['nestOpts']) // only the spec-only nester options (CPP-D-132 a), no DB handle
  })
})
