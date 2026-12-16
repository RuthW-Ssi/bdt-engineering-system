import * as XLSX from 'xlsx'
import { ConflictException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { CostsService } from './costs.service'

const HEADER = ['rate_id', 'product_type', 'process', 'workcenter / input', 'rate_type', 'uom', 'value', 'basis', 'source_period', 'source_ref', 'sample_size', 'version', 'effective_from', 'effective_to', 'status', 'changed_by', 'approved_by', 'change_note']
const line = (id: string, value: number, basis = 'ASSUMPTION', from = '2026-12-16') =>
  [id, 'ทุกชนิด', 'Plasma', 'CNC 01', 'cost per kg', 'THB/kg', value, basis, null, 'src', null, 'v1.2', from, null, 'APPROVED', null, null, null]
function file(rows: unknown[][], sheet = 'Rate register') {
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([HEADER, ...rows]), sheet)
  return { originalname: 'r.xlsx', buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer }
}

/** In-memory cost_rate table behind the few Prisma calls the rate block makes. */
function makePrisma() {
  const rows: any[] = []
  let seq = 0
  const match = (r: any, w: any) => Object.entries(w).every(([k, v]: [string, any]) =>
    v && typeof v === 'object' ? ('in' in v ? v.in.includes(r[k]) : 'not' in v ? r[k] !== v.not : true) : r[k] === v)
  const cost_rate = {
    findMany: jest.fn(async (a: any = {}) => rows.filter(r => !a.where || match(r, a.where)).sort((x, y) => x.version - y.version).map(r => ({ ...r }))),
    findUnique: jest.fn(async (a: any) => rows.find(r => r.id === a.where.id) ?? null),
    findUniqueOrThrow: jest.fn(async (a: any) => ({ ...rows.find(r => r.id === a.where.id) })),
    create: jest.fn(async (a: any) => { const r = { id: ++seq, approved_uid: null, effective_to: null, ...a.data }; rows.push(r); return r }),
    updateMany: jest.fn(async (a: any) => { const hit = rows.filter(r => match(r, a.where)); hit.forEach(r => Object.assign(r, a.data)); return { count: hit.length } }),
  }
  const $queryRaw = jest.fn(async () => []) // the FOR UPDATE lock on the rate_code family
  const prisma: any = { cost_rate, $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn({ cost_rate, $queryRaw })) }
  return { prisma, rows, cost_rate, $queryRaw }
}

describe('CostsService rate register', () => {
  it('first import inserts every rate as v1 DRAFT; the same file again inserts 0', async () => {
    const { prisma, rows } = makePrisma()
    const svc = new CostsService(prisma)
    const f = file([line('R001', 16.2462360121682), line('R002', 0.848364093204239)])
    expect(await svc.importRates(f, 3)).toEqual({ inserted: 2, unchanged: 0, errors: [] })
    expect(rows.map(r => [r.rate_code, r.version, r.status, r.changed_uid])).toEqual([['R001', 1, 'DRAFT', 3], ['R002', 1, 'DRAFT', 3]])
    expect(rows[1].value).toBe('0.848364')
    expect(await svc.importRates(f, 3)).toEqual({ inserted: 0, unchanged: 2, errors: [] })
    expect(rows).toHaveLength(2)
  })

  it('a changed value becomes v2 and the old row is untouched', async () => {
    const { prisma, rows } = makePrisma()
    const svc = new CostsService(prisma)
    await svc.importRates(file([line('R002', 0.848364)]), 1)
    const before = { ...rows[0] }
    expect(await svc.importRates(file([line('R002', 0.9, 'ACTUAL', '2027-01-01')]), 2)).toMatchObject({ inserted: 1, unchanged: 0 })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toEqual(before)
    expect(rows[1]).toMatchObject({ version: 2, status: 'DRAFT', basis: 'ACTUAL' })
  })

  it('a bad row rejects the whole file and inserts nothing', async () => {
    const { prisma, rows } = makePrisma()
    const out = await new CostsService(prisma).importRates(file([line('R001', 1), line('R002', 2, 'GUESS')]), 1)
    expect(out.inserted).toBe(0)
    expect(out.errors).toHaveLength(1)
    expect(rows).toHaveLength(0)
    expect((await new CostsService(prisma).importRates(file([line('R001', 1)], 'Other'), 1)).errors[0].message).toMatch(/Rate register/)
  })

  it('approving v2 retires the approved v1 the day before v2 starts', async () => {
    const { prisma, rows } = makePrisma()
    const svc = new CostsService(prisma)
    await svc.importRates(file([line('R002', 1)]), 1)
    await svc.approveRate(1, 9)
    await svc.importRates(file([line('R002', 2, 'ASSUMPTION', '2027-01-01')]), 1)
    const out = await svc.approveRate(2, 9)
    expect(out).toMatchObject({ status: 'APPROVED', approved_uid: 9, value: 2 })
    expect(rows[0]).toMatchObject({ status: 'RETIRED' })
    expect(rows[0].effective_to.toISOString().slice(0, 10)).toBe('2026-12-31')
  })

  it('approve refuses a row that is not DRAFT (409) and retires nothing', async () => {
    const { prisma, rows } = makePrisma()
    const svc = new CostsService(prisma)
    await svc.importRates(file([line('R001', 1)]), 1)
    await svc.approveRate(1, 9)
    await expect(svc.approveRate(1, 9)).rejects.toBeInstanceOf(ConflictException)
    expect(rows[0].status).toBe('APPROVED')
  })

  const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null

  it('approving v2 while v3 exists → 409 and no row changes', async () => {
    const { prisma, rows } = makePrisma()
    const svc = new CostsService(prisma)
    await svc.importRates(file([line('R001', 1, 'ASSUMPTION', '2026-12-01')]), 1)
    await svc.importRates(file([line('R001', 2, 'ASSUMPTION', '2027-01-01')]), 1)
    await svc.importRates(file([line('R001', 3, 'ASSUMPTION', '2027-02-01')]), 1)
    const before = rows.map(r => ({ ...r }))
    await expect(svc.approveRate(2, 9)).rejects.toBeInstanceOf(ConflictException)
    expect(rows).toEqual(before)
  })

  it('approving v3 with effective_from on or before the approved v2 → 409; v2 stays APPROVED', async () => {
    for (const from of ['2027-01-01', '2026-12-20']) {
      const { prisma, rows, $queryRaw } = makePrisma()
      const svc = new CostsService(prisma)
      await svc.importRates(file([line('R001', 1, 'ASSUMPTION', '2026-12-01')]), 1)
      await svc.importRates(file([line('R001', 2, 'ASSUMPTION', '2027-01-01')]), 1)
      await svc.approveRate(2, 9)
      await svc.importRates(file([line('R001', 3, 'ASSUMPTION', from)]), 1)
      await expect(svc.approveRate(3, 9)).rejects.toBeInstanceOf(ConflictException)
      expect(rows.find(r => r.version === 2).status).toBe('APPROVED')
      expect(rows.find(r => r.version === 3).status).toBe('DRAFT')
      expect($queryRaw).toHaveBeenCalled()
    }
  })

  it('happy path: v3 approved, v2 RETIRED the day before v3 starts, stale DRAFT v1 RETIRED without an end date', async () => {
    const { prisma, rows, $queryRaw } = makePrisma()
    const svc = new CostsService(prisma)
    await svc.importRates(file([line('R001', 1, 'ASSUMPTION', '2026-12-01')]), 1)
    await svc.importRates(file([line('R001', 2, 'ASSUMPTION', '2027-01-01')]), 1)
    // v1 left as DRAFT; approve v2 directly (it is the highest at this point)
    await svc.approveRate(2, 9)
    expect(rows[0]).toMatchObject({ status: 'RETIRED', effective_to: null })
    rows[0].status = 'DRAFT' // simulate a stale draft still around when v3 is approved
    await svc.importRates(file([line('R001', 3, 'ASSUMPTION', '2027-03-01')]), 1)
    const out = await svc.approveRate(3, 9)
    expect(out).toMatchObject({ status: 'APPROVED', version: 3 })
    const [v1, v2] = rows
    expect(v2.status).toBe('RETIRED')
    expect(day(v2.effective_to)).toBe('2027-02-28')
    expect(v2.effective_to.getTime()).toBeGreaterThanOrEqual(v2.effective_from.getTime())
    expect(v1).toMatchObject({ status: 'RETIRED', effective_to: null })
    expect($queryRaw.mock.calls[0].slice(1)).toEqual(['R001']) // parameterised, not interpolated
  })

  it('re-importing the same file with only effective_from changed inserts v+1', async () => {
    const { prisma, rows } = makePrisma()
    const svc = new CostsService(prisma)
    await svc.importRates(file([line('R001', 1, 'ASSUMPTION', '2026-12-16')]), 1)
    expect(await svc.importRates(file([line('R001', 1, 'ASSUMPTION', '2026-12-16')]), 1)).toMatchObject({ inserted: 0 })
    expect(await svc.importRates(file([line('R001', 1, 'ASSUMPTION', '2027-01-05')]), 1)).toMatchObject({ inserted: 1, unchanged: 0 })
    expect(rows.map(r => [r.version, day(r.effective_from)])).toEqual([[1, '2026-12-16'], [2, '2027-01-05']])
  })

  it('a unique-key clash (P2002) on create → 409, not 500', async () => {
    const { prisma, cost_rate } = makePrisma()
    cost_rate.create.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }))
    await expect(new CostsService(prisma).importRates(file([line('R001', 1)]), 1)).rejects.toBeInstanceOf(ConflictException)
  })
})
