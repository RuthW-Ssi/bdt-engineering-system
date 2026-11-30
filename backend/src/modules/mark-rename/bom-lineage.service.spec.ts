import { BomLineageService, changedAfterCutoff, lineRowResolver, newLineageCache, type CurrentRow } from './bom-lineage.service'

// In-memory fake: evaluates the `where` shapes the service sends (equality,
// not/lt/gt/gte/lte/in, nested relation objects, `some`, OR).
type Rec = Record<string, any>
function matches(rec: Rec, where: Rec | undefined, rel: (rec: Rec, key: string) => any): boolean {
  if (!where) return true
  return Object.entries(where).every(([k, cond]) => {
    if (k === 'OR') return (cond as Rec[]).some(c => matches(rec, c, rel))
    if (k === 'AND') return (cond as Rec[]).every(c => matches(rec, c, rel))
    if (k === 'NOT') return !matches(rec, cond, rel)
    const v = k in rec ? rec[k] : rel(rec, k)
    if (cond !== null && typeof cond === 'object' && !Array.isArray(cond)) {
      if ('some' in cond) return (v as Rec[]).some(x => matches(x, cond.some, rel))
      const ops = ['not', 'lt', 'gt', 'gte', 'lte', 'in']
      if (Object.keys(cond).every(o => ops.includes(o))) {
        return Object.entries(cond).every(([o, x]) => {
          if (o === 'not') return v !== x
          if (o === 'lt') return v < (x as number)
          if (o === 'gt') return v > (x as number)
          if (o === 'gte') return v >= (x as number)
          if (o === 'lte') return v <= (x as number)
          return (x as unknown[]).includes(v)
        })
      }
      return v != null && matches(v, cond, rel)
    }
    return v === cond
  })
}

function fakeDb(data: { dispatches: Rec[]; assemblies: Rec[]; renames?: Rec[] }) {
  const renames = data.renames ?? []
  const dispatchOf = (id: number) => data.dispatches.find(d => d.id === id)
  const rel = (rec: Rec, key: string) => {
    if (key === 'dispatch') return dispatchOf(rec.dispatch_id)
    if (key === 'assemblies') return data.assemblies.filter(a => a.dispatch_id === rec.id)
    return undefined
  }
  const withDispatch = (a: Rec) => ({ ...a, dispatch: dispatchOf(a.dispatch_id) })
  const sortBy = (rows: Rec[], orderBy: any) => {
    const o = Array.isArray(orderBy) ? orderBy[0] : orderBy
    if (!o) return rows
    const [k, dir] = Object.entries(o)[0] as [string, string]
    return [...rows].sort((a, b) => (dir === 'desc' ? b[k] - a[k] : a[k] - b[k]))
  }
  return {
    bom_assembly: {
      findUnique: jest.fn(async ({ where }: any) => { const a = data.assemblies.find(x => x.id === where.id); return a ? withDispatch(a) : null }),
      findUniqueOrThrow: jest.fn(async ({ where }: any) => {
        const a = data.assemblies.find(x => x.id === where.id)!
        return { rev: 0, name: null, length_mm: null, width_mm: null, height_mm: null, weight_kg: null, surface_area_m2: null, ...a,
          assembly_parts: (a.parts ?? []).map((m: string) => ({ qty: 1, part: { part_mark: m, profile: 'PL10', grade: null, length_mm: 100, weight_kg: 1 } })) }
      }),
      findMany: jest.fn(async ({ where, orderBy }: any) => sortBy(data.assemblies.filter(a => matches(a, where, rel)), orderBy).map(withDispatch)),
    },
    bom_dispatch: {
      findUnique: jest.fn(async ({ where }: any) => dispatchOf(where.id) ?? null),
      findMany: jest.fn(async ({ where, orderBy }: any) => sortBy(data.dispatches.filter(d => matches(d, where, rel)), orderBy)),
    },
    bom_mark_rename: {
      findMany: jest.fn(async ({ where, orderBy }: any) => sortBy(renames.filter(r => matches(r, where, rel)), orderBy).map(r => ({ ...r, dispatch: dispatchOf(r.dispatch_id) }))),
    },
    bom_assembly_part: { findMany: jest.fn(async () => []) },
  }
}

const Z = { project_id: 1, zone_id: 2, sub_zone_id: null }
const D = (id: number, source: string, revision: number, extra: Rec = {}) => ({ id, ...Z, status: 'ready', source, revision, upload_mode: 'combined', ...extra })
const A = (id: number, dispatch_id: number, assembly_mark: string, status = 'ACTIVE', extra: Rec = {}) => ({ id, dispatch_id, assembly_mark, status, slot: null, qty: '2.000', ...extra })
const R = (id: number, dispatch_id: number, from_mark: string, to_mark: string, kind = 'ASSEMBLY') => ({ id, ...Z, dispatch_id, kind, from_mark, to_mark })
const scope = { projectId: 1, zoneId: 2, subZoneId: null }
const svc = new BomLineageService()

describe('BomLineageService.successorOf', () => {
  it('rev-0 pre-shop row → mo_owned', async () => {
    const db = fakeDb({ dispatches: [D(1, 'PRE_SHOP', 0)], assemblies: [A(10, 1, 'RF10')] })
    await expect(svc.successorOf(db as any, 10)).resolves.toEqual({ kind: 'mo_owned' })
  })

  it('active row → current', async () => {
    const db = fakeDb({ dispatches: [D(1, 'BOM_UPLOAD', 1)], assemblies: [A(10, 1, 'RF10')] })
    await expect(svc.successorOf(db as any, 10)).resolves.toEqual({ kind: 'current' })
  })

  it('inactive pre-shop rev1 row, rev2 has same mark → replaced', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'PRE_SHOP', 1), D(2, 'PRE_SHOP', 2)],
      assemblies: [A(10, 1, 'RF10', 'INACTIVE'), A(20, 2, 'RF10')],
    })
    await expect(svc.successorOf(db as any, 10)).resolves.toEqual({
      kind: 'replaced', row: { id: 20, assembly_mark: 'RF10', slot: null, dispatch_id: 2, source: 'PRE_SHOP', qty: 2 }, renameIds: [],
    })
  })

  // Security review 2026-11-30 F-1: one successor lookup per row per request
  it('with a cache, the same row is looked up once; without one, every call reads', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'PRE_SHOP', 1), D(2, 'PRE_SHOP', 2)],
      assemblies: [A(10, 1, 'RF10', 'INACTIVE'), A(20, 2, 'RF10')],
    })
    const cache = newLineageCache()
    const [a, b] = await Promise.all([svc.successorOf(db as any, 10, cache), svc.successorOf(db as any, 10, cache)])
    expect(a).toBe(b)
    expect(db.bom_assembly.findUnique).toHaveBeenCalledTimes(1)
    await svc.successorOf(db as any, 10)
    expect(db.bom_assembly.findUnique).toHaveBeenCalledTimes(2)
  })

  it('inactive row, rename RF10→RF18 recorded on the Full shop → replaced, renamedFrom RF10', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'PRE_SHOP', 1), D(2, 'BOM_UPLOAD', 1)],
      assemblies: [A(10, 1, 'RF10', 'INACTIVE'), A(20, 2, 'RF18')],
      renames: [R(7, 2, 'RF10', 'RF18')],
    })
    await expect(svc.successorOf(db as any, 10)).resolves.toEqual({
      kind: 'replaced', row: { id: 20, assembly_mark: 'RF18', slot: null, dispatch_id: 2, source: 'BOM_UPLOAD', qty: 2 }, renamedFrom: 'RF10', renameIds: [7],
    })
  })

  it('inactive row, nothing current → gone', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'BOM_UPLOAD', 1), D(2, 'BOM_UPLOAD', 2)],
      assemblies: [A(10, 1, 'RF10', 'INACTIVE'), A(20, 2, 'RF11')],
    })
    await expect(svc.successorOf(db as any, 10)).resolves.toEqual({ kind: 'gone' })
  })

  it('multi-hop RF10→RF18→RF20: furthest current hop wins, every pair id kept', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'BOM_UPLOAD', 1), D(2, 'BOM_UPLOAD', 2), D(3, 'BOM_UPLOAD', 3)],
      assemblies: [A(10, 1, 'RF10', 'INACTIVE'), A(20, 2, 'RF18', 'INACTIVE'), A(30, 3, 'RF20')],
      renames: [R(7, 2, 'RF10', 'RF18'), R(8, 3, 'RF18', 'RF20')],
    })
    const s = await svc.successorOf(db as any, 10)
    expect(s).toMatchObject({ kind: 'replaced', row: { id: 30 }, renamedFrom: 'RF10', renameIds: [7, 8] })
  })

  it('a renamed-away name reused by another piece is not the successor', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'BOM_UPLOAD', 1), D(2, 'BOM_UPLOAD', 2)],
      assemblies: [A(10, 1, 'RF10', 'INACTIVE'), A(20, 2, 'RF18'), A(21, 2, 'RF10')],
      renames: [R(7, 2, 'RF10', 'RF18')],
    })
    await expect(svc.successorOf(db as any, 10)).resolves.toMatchObject({ kind: 'replaced', row: { id: 20 } })
  })

  it('chain RF10→RF18 with RF18 no longer current and RF10 current again → replaced by RF10', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'BOM_UPLOAD', 1), D(2, 'BOM_UPLOAD', 2), D(3, 'BOM_UPLOAD', 3)],
      assemblies: [A(10, 1, 'RF10', 'INACTIVE'), A(20, 2, 'RF18', 'INACTIVE'), A(30, 3, 'RF10')],
      renames: [R(7, 2, 'RF10', 'RF18')],
    })
    await expect(svc.successorOf(db as any, 10)).resolves.toEqual({
      kind: 'replaced', row: { id: 30, assembly_mark: 'RF10', slot: null, dispatch_id: 3, source: 'BOM_UPLOAD', qty: 2 }, renameIds: [],
    })
  })

  it('Separate: same mark in the other slot is not the successor; MO pre-shop renames are ignored', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'BOM_UPLOAD', 1, { upload_mode: 'separate' }), D(2, 'BOM_UPLOAD', 2, { upload_mode: 'separate' }), D(3, 'PRE_SHOP', 0)],
      assemblies: [A(10, 1, 'RF10', 'INACTIVE', { slot: 'MAIN' }), A(20, 2, 'RF10', 'ACTIVE', { slot: 'ACC' }), A(30, 3, 'RF99')],
      renames: [R(9, 3, 'RF10', 'RF99')],
    })
    await expect(svc.successorOf(db as any, 10)).resolves.toEqual({ kind: 'gone' })
  })
})

describe('BomLineageService.currentZoneBom', () => {
  it('Separate: MAIN Full shop + ACC pre-shop → allFullShop false', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'BOM_UPLOAD', 1, { upload_mode: 'separate' }), D(2, 'PRE_SHOP', 1, { upload_mode: 'separate' })],
      assemblies: [A(10, 1, 'C1', 'ACTIVE', { slot: 'MAIN' }), A(20, 2, 'a1', 'ACTIVE', { slot: 'ACC' })],
    })
    const r = await svc.currentZoneBom(db as any, scope)
    expect(r).toMatchObject({ allFullShop: false, empty: false })
    expect(r.rows.map(x => x.id)).toEqual([10, 20])
  })

  it('Separate, MAIN Full shop only (no ACC rows) → allFullShop false', async () => {
    const db = fakeDb({ dispatches: [D(1, 'BOM_UPLOAD', 1, { upload_mode: 'separate' })], assemblies: [A(10, 1, 'C1', 'ACTIVE', { slot: 'MAIN' })] })
    await expect(svc.currentZoneBom(db as any, scope)).resolves.toMatchObject({ allFullShop: false, empty: false })
  })

  it('Separate, MAIN + ACC Full shop → true', async () => {
    const sep = { upload_mode: 'separate' }
    const db = fakeDb({
      dispatches: [D(1, 'BOM_UPLOAD', 1, sep), D(2, 'BOM_UPLOAD', 1, sep)],
      assemblies: [A(10, 1, 'C1', 'ACTIVE', { slot: 'MAIN' }), A(20, 2, 'a1', 'ACTIVE', { slot: 'ACC' })],
    })
    await expect(svc.currentZoneBom(db as any, scope)).resolves.toMatchObject({ allFullShop: true })
  })

  it('only rev-0 rows → empty true', async () => {
    const db = fakeDb({ dispatches: [D(1, 'PRE_SHOP', 0)], assemblies: [A(10, 1, 'RF10')] })
    await expect(svc.currentZoneBom(db as any, scope)).resolves.toEqual({ rows: [], allFullShop: false, empty: true })
  })

  it('all Full shop → allFullShop true; error dispatches, inactive rows and other zones left out', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'BOM_UPLOAD', 1), D(2, 'BOM_UPLOAD', 2, { status: 'error' }), D(3, 'BOM_UPLOAD', 1, { zone_id: 9 })],
      assemblies: [A(10, 1, 'C1'), A(11, 1, 'C2', 'INACTIVE'), A(20, 2, 'C3'), A(30, 3, 'C4')],
    })
    const r = await svc.currentZoneBom(db as any, scope)
    expect(r.rows.map(x => x.id)).toEqual([10])
    expect(r.allFullShop).toBe(true)
  })
})

describe('BomLineageService.isNewInVersion', () => {
  const row = (over: Partial<CurrentRow> = {}): CurrentRow => ({ id: 20, assembly_mark: 'RF10', slot: null, dispatch_id: 2, source: 'BOM_UPLOAD', qty: 2, ...over })

  it('no previous version → null', async () => {
    const db = fakeDb({ dispatches: [D(1, 'PRE_SHOP', 0), D(2, 'BOM_UPLOAD', 1)], assemblies: [A(10, 1, 'RF10'), A(20, 2, 'RF10')] })
    await expect(svc.isNewInVersion(db as any, row())).resolves.toBeNull()
  })

  it('mark in previous pre-shop → false', async () => {
    const db = fakeDb({ dispatches: [D(1, 'PRE_SHOP', 1), D(2, 'BOM_UPLOAD', 1)], assemblies: [A(10, 1, 'RF10', 'INACTIVE'), A(20, 2, 'RF10')] })
    await expect(svc.isNewInVersion(db as any, row())).resolves.toBe(false)
  })

  it('brand new mark → true', async () => {
    const db = fakeDb({ dispatches: [D(1, 'PRE_SHOP', 1), D(2, 'BOM_UPLOAD', 1)], assemblies: [A(10, 1, 'RF10', 'INACTIVE'), A(21, 2, 'RF30')] })
    await expect(svc.isNewInVersion(db as any, row({ id: 21, assembly_mark: 'RF30' }))).resolves.toBe(true)
  })

  it('renamed RF10→RF18 with RF10 in previous → false', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'PRE_SHOP', 1), D(2, 'BOM_UPLOAD', 1)],
      assemblies: [A(10, 1, 'RF10', 'INACTIVE'), A(20, 2, 'RF18')],
      renames: [R(7, 2, 'RF10', 'RF18')],
    })
    await expect(svc.isNewInVersion(db as any, row({ assembly_mark: 'RF18' }))).resolves.toBe(false)
  })

  it('Separate: the previous version is the latest one holding rows of the same slot', async () => {
    const sep = { upload_mode: 'separate' }
    const db = fakeDb({
      dispatches: [D(1, 'PRE_SHOP', 1, sep), D(2, 'BOM_UPLOAD', 1, sep), D(3, 'BOM_UPLOAD', 2, sep)],
      assemblies: [A(10, 1, 'a1', 'ACTIVE', { slot: 'ACC' }), A(20, 2, 'C1', 'INACTIVE', { slot: 'MAIN' }), A(30, 3, 'C1', 'ACTIVE', { slot: 'MAIN' }), A(31, 3, 'C2', 'ACTIVE', { slot: 'MAIN' })],
    })
    await expect(svc.isNewInVersion(db as any, row({ id: 30, assembly_mark: 'C1', slot: 'MAIN', dispatch_id: 3 }))).resolves.toBe(false)
    await expect(svc.isNewInVersion(db as any, row({ id: 31, assembly_mark: 'C2', slot: 'MAIN', dispatch_id: 3 }))).resolves.toBe(true)
    // MAIN's first BOM version: the pre-shop before it only holds ACC rows
    await expect(svc.isNewInVersion(db as any, row({ id: 20, assembly_mark: 'C1', slot: 'MAIN', dispatch_id: 2 }))).resolves.toBeNull()
  })
})

describe('BomLineageService.diffRows', () => {
  it('a part pair confirmed between the two versions reads as a rename; a later one does not count', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'BOM_UPLOAD', 1), D(2, 'BOM_UPLOAD', 2), D(3, 'BOM_UPLOAD', 3)],
      assemblies: [A(10, 1, 'RF10', 'INACTIVE', { parts: ['p3', 'p5'] }), A(20, 2, 'RF10', 'INACTIVE', { parts: ['p4', 'p6'] })],
      renames: [R(7, 2, 'p3', 'p4', 'PART'), R(8, 3, 'p5', 'p6', 'PART')],
    })
    const d = await svc.diffRows(db as any, 10, 20)
    expect(d.renamed).toBe(true)
    expect(d.parts).toEqual([
      { action: 'change', part_mark: 'p3', changes: [{ field: 'ชื่อ', from: 'p3', to: 'p4' }] },
      { action: 'remove', part_mark: 'p5', changes: [] },
      { action: 'add', part_mark: 'p6', changes: [], part: expect.objectContaining({ part_mark: 'p6' }) },
    ])
  })
})

// Final-review fix wave: cutoff times (ruling 16) and the per-call memo (ruling 22)
describe('BomLineageService — cutoff + cache', () => {
  const t = (d: number) => new Date(Date.UTC(2026, 10, d))

  it('supersededAt = the next BOM version of the slot; the cutoff compares the row\'s own supersession', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'BOM_UPLOAD', 1, { uploaded_at: t(10) }), D(2, 'PRE_SHOP', 0, { uploaded_at: t(12) }), D(3, 'BOM_UPLOAD', 2, { uploaded_at: t(15) }), D(4, 'BOM_UPLOAD', 3, { uploaded_at: t(20) })],
      assemblies: [A(10, 1, 'RF10', 'INACTIVE'), A(11, 1, 'RF7', 'INACTIVE'), A(12, 2, 'X', 'ACTIVE'), A(30, 3, 'RF10', 'INACTIVE'), A(40, 4, 'RF10')],
    })
    const s = await svc.successorOf(db as any, 10)
    expect(s).toMatchObject({ kind: 'replaced', row: { id: 40 } }) // R3, uploaded t(20)
    // the cutoff compares R's own first supersession (dispatch 3, t15), not R3's t20
    // RF7 dropped: the MO pre-shop rev 0 (dispatch 2) is no BOM version → dispatch 3
    await expect(svc.supersededAt(db as any, 11)).resolves.toEqual(t(15))
    await expect(changedAfterCutoff(svc, db as any, 10, s, t(14))).resolves.toBe(true)
    await expect(changedAfterCutoff(svc, db as any, 10, s, t(16))).resolves.toBe(false)
    await expect(changedAfterCutoff(svc, db as any, 11, { kind: 'gone' }, t(16))).resolves.toBe(false)
    await expect(changedAfterCutoff(svc, db as any, 11, { kind: 'gone' }, null)).resolves.toBe(true)
    await expect(changedAfterCutoff(svc, db as any, 11, { kind: 'current' }, null)).resolves.toBe(false)
  })

  it('a cache reads a zone\'s BOM and renames once across lookups', async () => {
    const db = fakeDb({
      dispatches: [D(1, 'BOM_UPLOAD', 1), D(2, 'BOM_UPLOAD', 2)],
      assemblies: [A(10, 1, 'RF10', 'INACTIVE'), A(11, 1, 'RF11', 'INACTIVE'), A(20, 2, 'RF10'), A(21, 2, 'RF11')],
    })
    const cache = newLineageCache()
    await svc.successorOf(db as any, 10, cache)
    await svc.successorOf(db as any, 11, cache)
    expect(db.bom_assembly.findMany).toHaveBeenCalledTimes(1)
    expect(db.bom_mark_rename.findMany).toHaveBeenCalledTimes(1)
  })
})

// Live test bug 1 (2026-11-27): a WO mark left on a replaced row counts for the
// MO line now on its successor; anything else maps to itself.
describe('lineRowResolver', () => {
  it('maps a superseded row to the line row that replaced it; line rows, gone rows and non-line successors map to themselves', async () => {
    const succ: Record<number, unknown> = {
      100: { kind: 'replaced', row: { id: 200 } }, // → line row
      101: { kind: 'gone' },
      102: { kind: 'replaced', row: { id: 999 } }, // successor has no line
    }
    const lineage = { successorOf: jest.fn(async (_db: unknown, id: number) => succ[id] ?? { kind: 'current' }) }
    const rowOf = await lineRowResolver(lineage as any, {} as any, [100, 100, 101, 102, 200], [200, 300])
    expect([rowOf(100), rowOf(101), rowOf(102), rowOf(200), rowOf(300)]).toEqual([200, 101, 102, 200, 300])
    // one lookup per distinct non-line row
    expect(lineage.successorOf.mock.calls.map(c => c[1])).toEqual([100, 101, 102])
  })
})
