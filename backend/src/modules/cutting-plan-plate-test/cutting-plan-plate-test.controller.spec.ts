import { INestApplication, ValidationPipe } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { Test } from '@nestjs/testing'
import * as request from 'supertest'
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard'
import { PermissionGuard } from '../../common/guards/permission.guard'
import { PERMISSION_KEY } from '../../common/decorators/permission.decorator'
import { CuttingPlanPlateTestController } from './cutting-plan-plate-test.controller'
import { CuttingPlanPlateTestService } from './cutting-plan-plate-test.service'
import { PlateBomService } from './plate-bom'
import { PlateSizesService } from './plate-sizes'
import { PlateBaselineService } from './plate-baseline'
import { PlateSpService } from './plate-sp'
import { PlateStoredNcService } from './plate-stored-nc'
import { PlateRemnantsService } from './plate-remnants'
import { nestPlates } from './plate-nester'

const SPEC_NEST_OPTS = { shapeBudget: 20_000_000 }
const BOM_REPLY = { zone: { id: 70, code: 'Z05', label: 'Zone 5' }, revisions: [{ subZone: null, revision: 2 }], rows: [], shapes: { rows: 0, pieces: 0 } }
const bom = { plates: jest.fn(async () => BOM_REPLY) }
const STORED_REPLY = { files: 0, nonPlate: 0, parts: [], groups: [], warnings: [], stored: { files: 0, missing: ['T-1'] } }
const storedNc = { read: jest.fn(async () => STORED_REPLY), zonesWithStored: jest.fn(async () => ({ zone_ids: [70] })) }
const SIZES_REPLY = [{ grade: 'HY370', thicknessMm: 8, widthMm: 1500, lengthMm: 9000, plates: 4 }]
const sizes = { usedSizes: jest.fn(async () => SIZES_REPLY) }
const BASELINE_REPLY = [{ grade: 'HY370', thicknessMm: 8, plates: 4, medianPct: 90, p25Pct: 85, p75Pct: 95 }]
const baseline = { baseline: jest.fn(async () => BASELINE_REPLY) }
const REMNANTS_REPLY = [{ id: 1, offcutNo: 'R-001', widthMm: 500, lengthMm: 2000, areaM2: 1, available: 1, projectCode: 'P-TEST', zoneCode: 'Z1', reason: null }]
const remnants = { list: jest.fn(async () => REMNANTS_REPLY) }

// Multipart limits of POST /cutting-plan-test/plate/parse (guards bypassed, real multer + real service)
describe('CuttingPlanPlateTestController multipart limits', () => {
  let app: INestApplication
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [CuttingPlanPlateTestController], providers: [CuttingPlanPlateTestService, { provide: PlateBomService, useValue: bom }, { provide: PlateSizesService, useValue: sizes }, { provide: PlateBaselineService, useValue: baseline }, { provide: PlateSpService, useValue: {} }, { provide: PlateStoredNcService, useValue: storedNc }, { provide: PlateRemnantsService, useValue: remnants }] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate: () => true })
      .overrideGuard(PermissionGuard).useValue({ canActivate: () => true })
      .compile()
    app = mod.createNestApplication()
    await app.init()
  })
  afterAll(() => app.close())

  const post = () => request(app.getHttpServer()).post('/cutting-plan-test/plate/parse')
  const withFiles = (n: number, size = 10) => {
    const r = post()
    for (let i = 0; i < n; i++) r.attach('files', Buffer.alloc(size, 'a'), `f${i}.nc1`)
    return r
  }

  it('500 files: 200, each left out with a reason', async () => {
    const res = await withFiles(500)
    expect(res.status).toBe(201)
    expect(res.body.files).toBe(500)
  })
  it('501 files: 400', async () => { expect((await withFiles(501)).status).toBe(400) })
  it('one text field: 400', async () => { expect((await withFiles(1).field('x', 'y')).status).toBe(400) })
  it('a file of 16 KB + 1: 413', async () => { expect((await withFiles(1, 16 * 1024 + 1)).status).toBe(413) })

  // CPP-ST-002: GET bom (service mocked; PlateBomService has its own spec)
  describe('GET bom', () => {
    const get = (q: string) => request(app.getHttpServer()).get(`/cutting-plan-test/plate/bom${q}`)
    beforeEach(() => bom.plates.mockClear())
    it('project_id + zone_id: 200 with the service reply', async () => {
      const res = await get('?project_id=7&zone_id=70')
      expect(res.status).toBe(200)
      expect(res.body).toEqual(BOM_REPLY)
      expect(bom.plates).toHaveBeenCalledWith(7, 70)
    })
    it.each(['', '?project_id=7', '?zone_id=70', '?project_id=x&zone_id=70', '?project_id=7&zone_id=1.5'])('a missing or non-integer id (%s): 400, the BOM is not read', async q => {
      expect((await get(q)).status).toBe(400)
      expect(bom.plates).not.toHaveBeenCalled()
    })
    it('guards in place: JWT + permission cutting-plan view; no upload route for a Part List any more', () => {
      expect(Reflect.getMetadata(PERMISSION_KEY, CuttingPlanPlateTestController.prototype.bomPlates)).toEqual({ module: 'cutting-plan', action: 'view' })
      expect(Object.getOwnPropertyNames(CuttingPlanPlateTestController.prototype)).not.toContain('partList')
    })
  })
})

// CPP-ST-043: GET used-sizes (service mocked; PlateSizesService has its own spec)
describe('CuttingPlanPlateTestController GET used-sizes', () => {
  let app: INestApplication
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [CuttingPlanPlateTestController], providers: [CuttingPlanPlateTestService, { provide: PlateBomService, useValue: bom }, { provide: PlateSizesService, useValue: sizes }, { provide: PlateBaselineService, useValue: baseline }, { provide: PlateSpService, useValue: {} }, { provide: PlateStoredNcService, useValue: storedNc }, { provide: PlateRemnantsService, useValue: remnants }] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate: () => true })
      .overrideGuard(PermissionGuard).useValue({ canActivate: () => true })
      .compile()
    app = mod.createNestApplication()
    await app.init()
  })
  afterAll(() => app.close())
  it('200 with the service reply; guards JWT + permission cutting-plan view', async () => {
    const res = await request(app.getHttpServer()).get('/cutting-plan-test/plate/used-sizes')
    expect(res.status).toBe(200)
    expect(res.body).toEqual(SIZES_REPLY)
    expect(Reflect.getMetadata(PERMISSION_KEY, CuttingPlanPlateTestController.prototype.usedSizes)).toEqual({ module: 'cutting-plan', action: 'view' })
    expect(Reflect.getMetadata(GUARDS_METADATA, CuttingPlanPlateTestController)).toEqual([JwtAuthGuard, PermissionGuard])
  })
})

// CPP-ST-006: GET nesting-baseline (service mocked; PlateBaselineService has its own spec)
describe('CuttingPlanPlateTestController GET nesting-baseline', () => {
  let app: INestApplication
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [CuttingPlanPlateTestController], providers: [CuttingPlanPlateTestService, { provide: PlateBomService, useValue: bom }, { provide: PlateSizesService, useValue: sizes }, { provide: PlateBaselineService, useValue: baseline }, { provide: PlateSpService, useValue: {} }, { provide: PlateStoredNcService, useValue: storedNc }, { provide: PlateRemnantsService, useValue: remnants }] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate: () => true })
      .overrideGuard(PermissionGuard).useValue({ canActivate: () => true })
      .compile()
    app = mod.createNestApplication()
    await app.init()
  })
  afterAll(() => app.close())
  it('200 with the service reply; permission cutting-plan view', async () => {
    const res = await request(app.getHttpServer()).get('/cutting-plan-test/plate/nesting-baseline')
    expect(res.status).toBe(200)
    expect(res.body).toEqual(BASELINE_REPLY)
    expect(Reflect.getMetadata(PERMISSION_KEY, CuttingPlanPlateTestController.prototype.nestingBaseline)).toEqual({ module: 'cutting-plan', action: 'view' })
  })
})

// CPP-ST-004: POST /cutting-plan-test/plate/nest — DTO validation with the app's ValidationPipe settings (main.ts)
describe('CuttingPlanPlateTestController POST nest', () => {
  let app: INestApplication
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [CuttingPlanPlateTestController], providers: [CuttingPlanPlateTestService, { provide: PlateBomService, useValue: bom }, { provide: PlateSizesService, useValue: sizes }, { provide: PlateBaselineService, useValue: baseline }, { provide: PlateSpService, useValue: {} }, { provide: PlateStoredNcService, useValue: storedNc }, { provide: PlateRemnantsService, useValue: remnants }] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate: () => true })
      .overrideGuard(PermissionGuard).useValue({ canActivate: () => true })
      .compile()
    mod.get(CuttingPlanPlateTestService).nestOpts = SPEC_NEST_OPTS // a small shape pass budget: request tests stay fast (CPP-D-132 a)
    app = mod.createNestApplication()
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false, transform: true }))
    await app.init()
  })
  afterAll(() => app.close())

  const sq = (mark: string, side: number, qty: number, net = (side * side) / 1e6) => ({
    mark, qty, netAreaM2: net, outer: [{ x: 0, y: 0, r: 0 }, { x: side, y: 0, r: 0 }, { x: side, y: side, r: 0 }, { x: 0, y: side, r: 0 }],
  })
  // story TC-08 qty 12: A 1000 x 2000 + B 1000 x 1100, S0 values
  const body = (over: Record<string, unknown> = {}) => ({
    grade: 'HY370', thicknessMm: 12, spacingMm: 5, marginMm: 5, kerfMm: 5,
    stock: [{ widthMm: 1000, lengthMm: 2000 }, { widthMm: 1000, lengthMm: 1100 }], parts: [sq('SQ485', 485, 12)], ...over,
  })
  const post = (b: unknown) => request(app.getHttpServer()).post('/cutting-plan-test/plate/nest').send(b as object)

  it('TC-21: the TC-08 qty 12 body: 200, A + B, 91.05 %', async () => {
    const res = await post(body())
    expect(res.status).toBe(200)
    expect(res.body.totals).toMatchObject({ plates: 2, pieces: 12, plateAreaM2: 3.1, nestingPct: 91.05 })
  })
  it('TC-13 G1 body: 200 with tooBig BIG and 1 plate; all too big: 200, no plates', async () => {
    const res = await post(body({ stock: [{ widthMm: 1000, lengthMm: 2000 }], parts: [sq('BIG', 1500, 2), sq('SQ485', 485, 8)] }))
    expect(res.status).toBe(200)
    expect(res.body.tooBig.map((t: { mark: string }) => t.mark)).toEqual(['BIG'])
    expect(res.body.totals.plates).toBe(1)
    const all = await post(body({ parts: [sq('BIG', 2500, 1)] }))
    expect(all.status).toBe(200)
    expect(all.body.plates).toEqual([])
  })
  it.each<[string, Record<string, unknown>]>([
    ['negative kerf', { kerfMm: -1 }],
    ['kerf over 20', { kerfMm: 21 }],
    ['no stock', { stock: [] }],
    ['7 sizes', { stock: Array.from({ length: 7 }, (_, i) => ({ widthMm: 1000, lengthMm: 1000 + i })) }],
    ['a stock width of 0', { stock: [{ widthMm: 0, lengthMm: 2000 }] }],
    ['qty 0', { parts: [sq('A', 100, 0)] }],
    ['an outline of 2 points', { parts: [{ ...sq('A', 100, 1), outer: [{ x: 0, y: 0, r: 0 }, { x: 1, y: 1, r: 0 }] }] }],
    ['over 500 parts', { parts: Array.from({ length: 501 }, (_, i) => sq(`P${i}`, 10, 1)) }],
    ['a coordinate over 1e6', { parts: [{ ...sq('A', 100, 1), outer: [{ x: 0, y: 0, r: 0 }, { x: 2e6, y: 0, r: 0 }, { x: 0, y: 5, r: 0 }] }] }],
  ])('400: %s', async (_n, over) => { expect((await post(body(over))).status).toBe(400) })
  it('400 with a message: net area larger than the outline box, over 10,000 pieces, a mark sent twice', async () => {
    const big = await post(body({ parts: [sq('A', 100, 1, 0.02)] }))
    expect([big.status, big.body.message]).toEqual([400, 'A: the net area is larger than its outline'])
    const many = await post(body({ parts: [sq('A', 10, 5100), sq('B', 10, 4901)] }))
    expect([many.status, many.body.message]).toEqual([400, 'Too many pieces in one group: 10,001 (up to 10,000)'])
    const twice = await post(body({ parts: [sq('a 1', 10, 1), sq('A1', 10, 1)] }))
    expect([twice.status, twice.body.message]).toEqual([400, 'Mark A1 is sent twice'])
  })
  // CPP-ST-036 (CPP-D-49 a): 10,000 pcs per mark and per group
  it('limits: one mark of 10,000 pcs and a group of 10,000 pcs run (200); a mark of 10,001 pcs is a 400', async () => {
    const one = await post(body({ stock: [{ widthMm: 1500, lengthMm: 6000 }], parts: [sq('SYN-1', 20, 10000)] }))
    expect([one.status, one.body.totals?.pieces]).toEqual([200, 10000])
    const group = await post(body({ stock: [{ widthMm: 1500, lengthMm: 6000 }], parts: [sq('SYN-1', 20, 6000), sq('SYN-2', 30, 4000)] }))
    expect([group.status, group.body.totals?.pieces]).toEqual([200, 10000])
    const over = await post(body({ parts: [sq('SYN-1', 20, 10001)] }))
    expect([over.status, over.body.message]).toEqual([400, ['parts.0.qty must not be greater than 10000']])
  }, 30_000) // the box nester alone takes ~7 s on two 10,000-piece groups
  // CPP-ST-039 (CPP-D-48 a): a stock size may carry its own edge margin
  it('stock marginMm: optional, 0 to 500; the same size twice with two margins is a 400', async () => {
    const ok = await post(body({ stock: [{ widthMm: 1000, lengthMm: 2000, marginMm: 0 }] }))
    expect(ok.status).toBe(200)
    expect(ok.body.plates[0].marginMm).toBe(0)
    for (const m of [-1, 501, 'x']) expect((await post(body({ stock: [{ widthMm: 1000, lengthMm: 2000, marginMm: m }] }))).status).toBe(400)
    const twice = await post(body({ stock: [{ widthMm: 1000, lengthMm: 2000, marginMm: 2.5 }, { widthMm: 2000, lengthMm: 1000, marginMm: 4 }] }))
    expect([twice.status, twice.body.message]).toEqual([400, 'Size 1,000 x 2,000 is listed twice with different edge margins'])
  })
  it('400 with a readable message (not a DTO error) for a part with no net area left (reviewer L7)', async () => {
    for (const net of [0, -0.001]) {
      const res = await post(body({ parts: [sq('A', 100, 1, net)] }))
      expect(res.status).toBe(400)
      expect(res.body.message).toBe(`A: no area left after its holes and cut-outs (net area ${net} m²); check its NC1 file`)
    }
  })
  // CPP-ST-032: nesting mode. No mode and most-parts answer exactly what nestPlates (the code before this story) answers.
  it('mode: none and most-parts give the same reply as nestPlates called directly; unknown is a 400', async () => {
    const direct = JSON.parse(JSON.stringify(await nestPlates({ ...body(), grade: 'HY370' } as never, SPEC_NEST_OPTS)))
    const none = await post(body())
    const most = await post(body({ mode: 'most-parts' }))
    expect([none.status, most.status]).toEqual([200, 200])
    expect(none.body).toEqual(direct)
    expect(most.body).toEqual(direct)
    const bad = await post(body({ mode: 'xyz' }))
    expect([bad.status, bad.body.message]).toEqual([400, ['mode must be one of the following values: most-parts, parts-offcut, experimental']])
  })
  // CPP-ST-033: Most parts + remnants needs the remnant rule; the DTO holds its caps
  it('parts-offcut: 400 without remnant; with it 200 and leftover on every plate; remnant caps in the DTO', async () => {
    const rule = { gapMm: 18, minShortMm: 106, minLongMm: 1000, slantMm: 10 }
    const none = await post(body({ mode: 'parts-offcut' }))
    expect([none.status, none.body.message]).toEqual([400, 'Most parts + remnants needs the remnant values'])
    const ok = await post(body({ mode: 'parts-offcut', remnant: rule }))
    expect(ok.status).toBe(200)
    for (const p of ok.body.plates) expect(p.leftover).toBeDefined()
    const plain = await post(body())
    expect(plain.body.plates[0].leftover).toBeUndefined()
    expect((await post(body({ remnant: rule }))).body.plates[0].leftover).toBeDefined()
    expect((await post(body({ remnant: { ...rule, gapMm: 501 } }))).status).toBe(400)
    expect((await post(body({ remnant: { ...rule, slantMm: 1001 } }))).status).toBe(400)
    expect((await post(body({ remnant: { ...rule, minLongMm: 20001 } }))).status).toBe(400)
  })
  // CPP-ST-058 (CPP-D-108): Min remnant area is optional (absent = 0.4 m2), 0 is allowed, caps 0 and 100
  it('remnant.minAreaM2: absent ok, 0 ok, 0.4 ok, -0.1 and 100.1 refused', async () => {
    const rule = { gapMm: 18, minShortMm: 106, minLongMm: 1000, slantMm: 10 }
    expect((await post(body({ remnant: rule }))).status).toBe(200)
    expect((await post(body({ remnant: { ...rule, minAreaM2: 0 } }))).status).toBe(200)
    expect((await post(body({ remnant: { ...rule, minAreaM2: 0.4 } }))).status).toBe(200)
    expect((await post(body({ remnant: { ...rule, minAreaM2: -0.1 } }))).status).toBe(400)
    expect((await post(body({ remnant: { ...rule, minAreaM2: 100.1 } }))).status).toBe(400)
  })
  it('guards in place: JWT + permission cutting-plan view on the nest route', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, CuttingPlanPlateTestController)).toEqual([JwtAuthGuard, PermissionGuard])
    expect(Reflect.getMetadata(PERMISSION_KEY, CuttingPlanPlateTestController.prototype.nest)).toEqual({ module: 'cutting-plan', action: 'view' })
  })
  // CPP-ST-047: GET bom-nc (service mocked; PlateStoredNcService has its own spec)
  describe('GET bom-nc', () => {
    const get = (q: string) => request(app.getHttpServer()).get(`/cutting-plan-test/plate/bom-nc${q}`)
    beforeEach(() => storedNc.read.mockClear())
    it('project_id + zone_id: 200 with the service reply', async () => {
      const res = await get('?project_id=7&zone_id=70')
      expect(res.status).toBe(200)
      expect(res.body).toEqual(STORED_REPLY)
      expect(storedNc.read).toHaveBeenCalledWith(7, 70)
    })
    it('a missing id: 400, nothing is read', async () => {
      expect((await get('?project_id=7')).status).toBe(400)
      expect(storedNc.read).not.toHaveBeenCalled()
    })
    it('GET bom-nc/zones: 200 with the zone ids; project_id is required; permission cutting-plan view', async () => {
      const res = await request(app.getHttpServer()).get('/cutting-plan-test/plate/bom-nc/zones?project_id=7')
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ zone_ids: [70] })
      expect(storedNc.zonesWithStored).toHaveBeenCalledWith(7)
      expect((await request(app.getHttpServer()).get('/cutting-plan-test/plate/bom-nc/zones')).status).toBe(400)
      expect(Reflect.getMetadata(PERMISSION_KEY, CuttingPlanPlateTestController.prototype.bomNcZones)).toEqual({ module: 'cutting-plan', action: 'view' })
    })
    it('permission cutting-plan view', () => {
      expect(Reflect.getMetadata(PERMISSION_KEY, CuttingPlanPlateTestController.prototype.bomNc)).toEqual({ module: 'cutting-plan', action: 'view' })
    })
  })
})

// CPP-ST-057: GET remnants (service mocked; PlateRemnantsService has its own spec) and remnantStock on POST nest
describe('CuttingPlanPlateTestController remnants (CPP-ST-057)', () => {
  let app: INestApplication
  beforeAll(async () => {
    const mod = await Test.createTestingModule({ controllers: [CuttingPlanPlateTestController], providers: [CuttingPlanPlateTestService, { provide: PlateBomService, useValue: bom }, { provide: PlateSizesService, useValue: sizes }, { provide: PlateBaselineService, useValue: baseline }, { provide: PlateSpService, useValue: {} }, { provide: PlateStoredNcService, useValue: storedNc }, { provide: PlateRemnantsService, useValue: remnants }] })
      .overrideGuard(JwtAuthGuard).useValue({ canActivate: () => true })
      .overrideGuard(PermissionGuard).useValue({ canActivate: () => true })
      .compile()
    mod.get(CuttingPlanPlateTestService).nestOpts = SPEC_NEST_OPTS // a small shape pass budget: request tests stay fast (CPP-D-132 a)
    app = mod.createNestApplication()
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false, transform: true }))
    await app.init()
  })
  afterAll(() => app.close())
  beforeEach(() => remnants.list.mockClear())

  const get = (q: string) => request(app.getHttpServer()).get(`/cutting-plan-test/plate/remnants${q}`)
  it('GET: 200 with the service reply; guards JWT + permission cutting-plan view', async () => {
    const res = await get('?grade=HY370&thickness_mm=12')
    expect(res.status).toBe(200)
    expect(res.body).toEqual(REMNANTS_REPLY)
    expect(remnants.list).toHaveBeenCalledWith('HY370', 12)
    expect(Reflect.getMetadata(PERMISSION_KEY, CuttingPlanPlateTestController.prototype.registerRemnants)).toEqual({ module: 'cutting-plan', action: 'view' })
    expect(Reflect.getMetadata(GUARDS_METADATA, CuttingPlanPlateTestController)).toEqual([JwtAuthGuard, PermissionGuard])
  })
  it.each(['', '?grade=HY370', '?thickness_mm=abc', '?thickness_mm=0', '?thickness_mm=201'])('GET: thickness_mm missing or bad (%s) is a 400', async q => {
    expect((await get(q)).status).toBe(400)
    expect(remnants.list).not.toHaveBeenCalled()
  })

  const sq = (mark: string, side: number, qty: number) => ({ mark, qty, netAreaM2: (side * side) / 1e6, outer: [{ x: 0, y: 0, r: 0 }, { x: side, y: 0, r: 0 }, { x: side, y: side, r: 0 }, { x: 0, y: side, r: 0 }] })
  const rem = (id: number, over: Record<string, unknown> = {}) => ({ id, offcutNo: `R-${id}`, widthMm: 500, lengthMm: 2000, count: 1, ...over })
  const nestBody = (over: Record<string, unknown> = {}) => ({
    grade: 'HY370', thicknessMm: 12, spacingMm: 5, marginMm: 5, kerfMm: 5,
    stock: Array.from({ length: 6 }, (_, i) => ({ widthMm: 1000, lengthMm: 2000 + i * 100 })), parts: [sq('SQ100', 100, 4)], ...over,
  })
  const post = (b: unknown) => request(app.getHttpServer()).post('/cutting-plan-test/plate/nest').send(b as object)
  it('POST nest: 6 stock sizes + 3 remnants is 200 (remnants are outside the 6 sizes)', async () => {
    const res = await post(nestBody({ remnantStock: [rem(1), rem(2), rem(3)] }))
    expect(res.status).toBe(200)
    expect(res.body.plates.some((p: { remnant?: unknown }) => p.remnant)).toBe(true)
  })
  it.each<[string, Record<string, unknown>]>([
    ['21 remnants', { remnantStock: Array.from({ length: 21 }, (_, i) => rem(i + 1)) }],
    ['count 0', { remnantStock: [rem(1, { count: 0 })] }],
    ['count 51', { remnantStock: [rem(1, { count: 51 })] }],
    ['id 0', { remnantStock: [rem(0)] }],
    ['no offcut no.', { remnantStock: [rem(1, { offcutNo: undefined })] }],
  ])('POST nest: %s is a 400', async (_n, over) => { expect((await post(nestBody(over))).status).toBe(400) })
  it('POST nest: 20 remnants of count 50 is accepted by the DTO', async () => {
    const res = await post(nestBody({ remnantStock: Array.from({ length: 20 }, (_, i) => rem(i + 1, { count: 50 })) }))
    expect(res.status).toBe(200)
  })
})

// CPP-T01 security #6: at most NEST_MAX_RUNNING (2) nest runs at once per instance; one more gets 429, a slot frees when a run ends
describe('POST nest: concurrent runs per instance', () => {
  it('a 3rd run while 2 are busy → 429 "Nesting is busy, try again"; after one ends a new run starts; a failed run frees its slot', async () => {
    const { NEST_MAX_RUNNING } = require('./cutting-plan-plate-test.controller')
    expect(NEST_MAX_RUNNING).toBe(2)
    const ends: (() => void)[] = []
    const svc = { nest: jest.fn(() => new Promise(res => ends.push(() => res({ ok: true })))) }
    const ctl = new CuttingPlanPlateTestController(svc as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)
    const a = ctl.nest({} as never)
    const b = ctl.nest({} as never)
    await expect(ctl.nest({} as never)).rejects.toMatchObject({ status: 429, message: 'Nesting is busy, try again' })
    expect(svc.nest).toHaveBeenCalledTimes(2)
    ends[0]()
    await expect(a).resolves.toEqual({ ok: true })
    const c = ctl.nest({} as never)
    expect(svc.nest).toHaveBeenCalledTimes(3)
    ends[1](); ends[2]()
    await Promise.all([b, c])
    svc.nest.mockImplementationOnce(() => Promise.reject(new Error('boom')))
    await expect(ctl.nest({} as never)).rejects.toThrow('boom')
    const d = ctl.nest({} as never), e = ctl.nest({} as never) // both slots free again
    expect(svc.nest).toHaveBeenCalledTimes(6)
    ends[3](); ends[4]()
    await Promise.all([d, e])
  })
})
