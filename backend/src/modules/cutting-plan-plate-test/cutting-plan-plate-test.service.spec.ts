import { BadRequestException } from '@nestjs/common'
import { SET_FILES, setText } from './__fixtures__/synthetic-plates'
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
    expect(r.warnings).toEqual([{ file: 'readme.nc1', reason: REASON.noStEn }])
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
})
