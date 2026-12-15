import { BadRequestException, ConflictException, NotFoundException, Logger } from '@nestjs/common'
import { BomUploadService, FileInput, NcFileInput, findMismatchedJunctions, requiresNcFile, ncProfileMismatches } from './bom-upload.service'
import { BomDiffService } from './bom-diff.service'
import * as XLSX from 'xlsx'
import type { XlsxParserService, ParsedBomFile } from './xlsx-parser.service'

// ── Mocks ─────────────────────────────────────────────────────────────────────

// `upload()`'s pre-transaction key-building step reads project/zone/sub-zone
// codes for the new GCS-shaped storage key — every prisma mock in this file
// that reaches that code path needs these, matching the zone_id=2/
// sub_zone_id=null the fixtures below use everywhere.
function zoneMocks() {
  return {
    project_zone: {
      findUnique: jest.fn().mockResolvedValue({ code: 'Z1', project_id: 1, project: { project_code: 'TEST' } }),
    },
    sub_zone: {
      findUnique: jest.fn().mockResolvedValue({ code: 'SZ1', zone_id: 2 }),
    },
  }
}

const NO_SYNC = { syncZone: jest.fn().mockResolvedValue({ moId: null, changed: false }) } as any
const NO_RENAMES = { pair: jest.fn() } as any

function makePrisma(overrides: Partial<ReturnType<typeof buildPrisma>> = {}) {
  return { ...buildPrisma(), ...overrides }
}

function buildPrisma() {
  let dispatchIdSeq = 1
  let rowIdSeq = 100

  const dispatch = { id: dispatchIdSeq++, project_id: 1, zone_id: 2, sub_zone_id: null, status: 'pending', uploaded_at: new Date(), assembly_total: null, part_total: null }

  return {
    $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => cb(buildInnerPrisma(dispatch, rowIdSeq))),
    bom_dispatch: {
      count: jest.fn().mockResolvedValue(1),
      findMany: jest.fn((args: any = {}) => {
        // findOne()'s revision-map lookup: where.id.in + select.revision
        if (args?.where?.id?.in && args?.select?.revision) {
          return Promise.resolve([{ id: 1, revision: 1 }])
        }
        // BomDiffService.resolveEffectiveGroup: where.id has lte/lt, doc_revisions selected
        if (args?.where?.id?.lte !== undefined || args?.where?.id?.lt !== undefined) {
          return Promise.resolve([makeDispatchRow()])
        }
        return Promise.resolve([makeDispatchRow()])
      }),
      findUnique: jest.fn().mockResolvedValue(makeDetailRow()),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    bom_doc_revision: {
      findMany: jest.fn().mockResolvedValue([makeRevisionRow()]),
    },
    bom_assembly: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    bom_part: {
      findMany: jest.fn().mockResolvedValue([]),
      count: jest.fn().mockResolvedValue(0),
    },
    bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
    ...zoneMocks(),
  }
}

function buildInnerPrisma(baseDispatch: any, seq: number) {
  let id = seq
  return {
    bom_dispatch: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ ...baseDispatch, id: id++ }),
      update: jest.fn(({ data }: any) => Promise.resolve({ ...baseDispatch, ...data })),
    },
    bom_doc_revision: { create: jest.fn().mockResolvedValue({ id: id++ }) },
    bom_nc_file: { createMany: jest.fn().mockResolvedValue({ count: 0 }), findMany: jest.fn().mockResolvedValue([]) },
    bom_assembly: {
      createManyAndReturn: jest.fn(({ data }: any) =>
        Promise.resolve((data as any[]).map((d: any) => ({ id: id++, ...d }))),
      ),
      // Pre-insert supersession step (Task 2) — a no-op fixture here since
      // most tests in this file only cover a single upload() call with
      // nothing pre-existing to deactivate. Multi-upload supersession
      // behavior is covered by its own describe block below, which uses a
      // stateful prisma mock instead of this one.
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue([]), // kept rows (2026-12-10)
    },
    bom_part: {
      createManyAndReturn: jest.fn(({ data }: any) =>
        Promise.resolve((data as any[]).map((d: any) => ({ id: id++, ...d }))),
      ),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]), // kept rows + fallback link targets (2026-12-10)
    },
    bom_assembly_part: { createMany: jest.fn().mockResolvedValue({ count: 0 }), findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  }
}

function makeDispatchRow(overrides: any = {}) {
  return {
    id: 1, project_id: 1, zone_id: 2, sub_zone_id: null, source: 'BOM_UPLOAD', revision: 1,
    status: 'complete', uploaded_at: new Date(),
    assembly_total: 2, part_total: 3,
    zone: { id: 2, code: 'Z1', label: 'Zone 1' },
    sub_zone: null,
    create_user: { id: 1, name: 'Admin' },
    doc_revisions: [{ doc_type: 'ASSEMBLY_LIST' }],
    ...overrides,
  }
}

function makeDetailRow() {
  return {
    ...makeDispatchRow(),
    doc_revisions: [
      { id: 10, dispatch_id: 1, doc_type: 'ASSEMBLY_LIST', original_filename: 'assembly_list.xlsx', create_date: new Date(), create_user: { id: 1, name: 'Admin' } },
    ],
    assemblies: [],
    _count: { assemblies: 2, parts: 3 },
  }
}

function makeRevisionRow() {
  return { id: 10, dispatch_id: 1, doc_type: 'ASSEMBLY_LIST', original_filename: 'assembly_list.xlsx', create_date: new Date(), create_user: { id: 1, name: 'Admin' } }
}

function makeStorage() {
  return {
    putObject: jest.fn().mockResolvedValue(undefined),
    delete: jest.fn().mockResolvedValue(undefined),
  }
}

function makeParser(parsed: Partial<ParsedBomFile> = {}): Pick<XlsxParserService, 'parse' | 'peekContractNo'> {
  return {
    parse: jest.fn().mockReturnValue({ ...defaultParsed(), ...parsed }),
    peekContractNo: jest.fn().mockReturnValue(''),
  }
}

function defaultParsed(): ParsedBomFile {
  return {
    docType: 'ASSEMBLY_LIST',
    assemblies: [{ assembly_mark: 'WH-CO-001', name: 'Col A', qty: 1, weight_kg: 500, surface_area_m2: 5 }],
    parts: [],
    assemblyParts: [],
  }
}

function makeMatching(overrides: Record<string, any> = {}) {
  return {
    matchAssemblies: jest.fn().mockResolvedValue(undefined),
    matchParts: jest.fn().mockResolvedValue(undefined),
    enforceStandardIntegrity: jest.fn().mockResolvedValue(undefined),
    autoCreateCustomProducts: jest.fn().mockResolvedValue(0),
    ...overrides,
  }
}

function makeDiffService(prisma: any) {
  return new BomDiffService(prisma)
}

function makeSvc(prismaOverrides: any = {}, parserResult: any = {}) {
  const prisma = makePrisma(prismaOverrides)
  return new BomUploadService(
    prisma as any,
    makeStorage() as any,
    makeParser(parserResult) as any,
    makeMatching() as any,
    makeDiffService(prisma) as any,
    NO_SYNC,
    NO_RENAMES,
  )
}

function makeFileInput(overrides: Partial<FileInput> = {}): FileInput {
  return {
    buffer: Buffer.from('fake-xlsx-content'),
    originalname: 'assembly_list.xlsx',
    mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    size: 1024,
    docType: 'ASSEMBLY_LIST',
    ...overrides,
  }
}

function makeNcInput(partMark: string, qty = 1): NcFileInput {
  const content = [
    'ST',
    `** ${partMark}.nc1`,
    '  CONTRACT',
    `  ${partMark}`,
    '  1',
    `  ${partMark}`,
    '  S275',
    `  ${qty}`,
    '  PL10',
    'B',
    '    1000.00',
    '     100.00',
    '      10.00',
    '       0.00',
    '       0.00',
    '       0.00',
    '      78.50',
  ].join('\n')
  return { buffer: Buffer.from(content), originalname: `${partMark}.nc1` }
}

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('findMismatchedJunctions', () => {
  it('returns empty array when all rows match', () => {
    const result = findMismatchedJunctions(
      [{ assembly_mark: 'A1', part_mark: 'P1', qty: 1, sequence: 1 }],
      new Set(['A1']),
      new Set(['P1']),
    )
    expect(result).toEqual([])
  })

  it('flags a row whose assembly_mark is not in the assembly set', () => {
    const result = findMismatchedJunctions(
      [{ assembly_mark: 'A9', part_mark: 'P1', qty: 1, sequence: 1 }],
      new Set(['A1']),
      new Set(['P1']),
    )
    expect(result).toEqual([{ assembly_mark: 'A9', part_mark: 'P1', assembly_found: false, part_found: true }])
  })

  it('flags a row whose part_mark is not in the part set', () => {
    const result = findMismatchedJunctions(
      [{ assembly_mark: 'A1', part_mark: 'P9', qty: 1, sequence: 1 }],
      new Set(['A1']),
      new Set(['P1']),
    )
    expect(result).toEqual([{ assembly_mark: 'A1', part_mark: 'P9', assembly_found: true, part_found: false }])
  })

  it('flags a row where neither mark matches', () => {
    const result = findMismatchedJunctions(
      [{ assembly_mark: 'A9', part_mark: 'P9', qty: 1, sequence: 1 }],
      new Set(['A1']),
      new Set(['P1']),
    )
    expect(result).toEqual([{ assembly_mark: 'A9', part_mark: 'P9', assembly_found: false, part_found: false }])
  })

  it('returns empty array for empty input', () => {
    expect(findMismatchedJunctions([], new Set(), new Set())).toEqual([])
  })
})

describe('requiresNcFile', () => {
  it('requires an NC file for a "PL" (plate) profile', () => {
    expect(requiresNcFile({ profile: 'PL16x220', part_mark: 'S1-CO1' })).toBe(true)
  })

  it('is case-insensitive on profile', () => {
    expect(requiresNcFile({ profile: 'pl16x220', part_mark: 'S1-CO1' })).toBe(true)
  })

  it('does not require an NC file for an angle profile', () => {
    expect(requiresNcFile({ profile: 'L50x50x5', part_mark: 'S1-FB1' })).toBe(false)
  })

  it('does not require an NC file for a round-bar profile', () => {
    expect(requiresNcFile({ profile: 'RODRB25', part_mark: 'S1-RB1' })).toBe(false)
  })

  it('does not require an NC file for a pipe profile', () => {
    expect(requiresNcFile({ profile: 'PIPE139.8x3.6', part_mark: 'S1-m1' })).toBe(false)
  })

  it('does not require an NC file when profile is missing', () => {
    expect(requiresNcFile({ profile: undefined, part_mark: 'S1-CO1' })).toBe(false)
  })

  it('does not require an NC file for a procured "LPX" mark, even with a "PL" profile', () => {
    expect(requiresNcFile({ profile: 'PL8x75', part_mark: 'S1-LPX1' })).toBe(false)
  })

  it('does not require an NC file for a procured "px" mark, even with a "PL" profile', () => {
    expect(requiresNcFile({ profile: 'PL5x72.5', part_mark: 'S1-px1' })).toBe(false)
  })

  it('is case-insensitive on the procured-mark pattern', () => {
    expect(requiresNcFile({ profile: 'PL8x75', part_mark: 'S1-lpx1' })).toBe(false)
  })

  it('does not false-positive on an ordinary "p"-prefixed mark that is not "px"', () => {
    expect(requiresNcFile({ profile: 'PL10x100', part_mark: 'S1-p6' })).toBe(true)
  })
})

describe('BomUploadService.upload()', () => {
  it('calls $transaction and writes file to storage', async () => {
    const prisma = makePrisma()
    const storage = makeStorage()
    const parser = makeParser()
    const svc = new BomUploadService(prisma as any, storage as any, parser as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)

    await svc.upload([makeFileInput()], [], 1, 2, null, 99)

    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(storage.putObject).toHaveBeenCalledTimes(1)
  })

  it('save calls syncZone with the zone scope and user login after commit', async () => {
    const prisma = makePrisma()
    const sync = { syncZone: jest.fn().mockImplementation(() => {
      expect(prisma.$transaction).toHaveBeenCalledTimes(1) // the upload's transaction already committed
      return Promise.resolve({ moId: 1, changed: true })
    }) }
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, sync as any, NO_RENAMES)
    await svc.upload([makeFileInput()], [], 1, 2, 4, 99, 'combined', { userName: 'tao' })
    expect(sync.syncZone).toHaveBeenCalledTimes(1)
    expect(sync.syncZone).toHaveBeenCalledWith({ projectId: 1, zoneId: 2, subZoneId: 4 }, 'tao')
  })

  it('syncZone throwing does not fail the upload', async () => {
    const prisma = makePrisma()
    const sync = { syncZone: jest.fn().mockRejectedValue(new Error('boom')) }
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, sync as any, NO_RENAMES)
    await expect(svc.upload([makeFileInput()], [], 1, 2, null, 99, 'combined', { userName: 'tao' })).resolves.toBeDefined()
    expect(sync.syncZone).toHaveBeenCalled()
  })

  // QA-05 (2026-11-30): review-page renames are paired BEFORE the one MO sync,
  // so the MO History says "renamed" — not "removed" then "renamed"
  it('renames: paired on the new version without its own sync, then one MO sync; renames_saved true', async () => {
    const prisma = makePrisma()
    const order: string[] = []
    const sync = { syncZone: jest.fn().mockImplementation(() => { order.push('sync'); return Promise.resolve({ moId: 1, changed: true }) }) }
    const renames = { pair: jest.fn().mockImplementation(() => { order.push('pair'); return Promise.resolve({}) }) }
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, sync as any, renames as any)
    const pairs = [{ kind: 'ASSEMBLY' as const, from_mark: 'RF21', to_mark: 'RF20' }]
    const res: any = await svc.upload([makeFileInput()], [], 1, 2, null, 99, 'combined', { userName: 'tao', renames: pairs })
    expect(order).toEqual(['pair', 'sync'])
    expect(renames.pair.mock.calls[0][1]).toEqual(pairs)
    expect(renames.pair.mock.calls[0][3]).toBe('tao')
    expect(renames.pair.mock.calls[0][4]).toEqual({ sync: false })
    expect(res.renames_saved).toBe(true)
  })

  it('renames: a failed pairing never fails the upload; the MO still syncs; renames_saved false', async () => {
    const prisma = makePrisma()
    const sync = { syncZone: jest.fn().mockResolvedValue({ moId: 1, changed: true }) }
    const renames = { pair: jest.fn().mockRejectedValue(new Error('stale')) }
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, sync as any, renames as any)
    const res: any = await svc.upload([makeFileInput()], [], 1, 2, null, 99, 'combined', { userName: 'tao', renames: [{ kind: 'ASSEMBLY', from_mark: 'A', to_mark: 'B' }] })
    expect(res.renames_saved).toBe(false)
    expect(sync.syncZone).toHaveBeenCalledTimes(1)
  })

  it('no renames: nothing paired, no renames_saved in the answer', async () => {
    const prisma = makePrisma()
    const renames = { pair: jest.fn() }
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, renames as any)
    const res: any = await svc.upload([makeFileInput()], [], 1, 2, null, 99, 'combined', { userName: 'tao' })
    expect(renames.pair).not.toHaveBeenCalled()
    expect(res).not.toHaveProperty('renames_saved')
  })

  // 2026-10-28: the client's project/zone/sub-zone pairing is never trusted.
  it('rejects a zone of another project — nothing stored, preview refused too', async () => {
    const prisma = makePrisma()
    prisma.project_zone.findUnique.mockResolvedValue({ code: 'Z9', project_id: 5, project: { project_code: 'OTHER' } })
    const storage = makeStorage()
    const svc = new BomUploadService(prisma as any, storage as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)

    await expect(svc.upload([makeFileInput()], [], 1, 2, null, 99)).rejects.toThrow(new BadRequestException('zone นี้ไม่ได้อยู่ใน project ที่เลือก'))
    await expect(svc.preview([makeFileInput()], [], 'combined', { projectId: 1, zoneId: 2, subZoneId: null })).rejects.toThrow(BadRequestException)
    expect(storage.putObject).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  // 2026-11-25: one upload type per zone, enforced on the server too.
  it('upload refuses separate on a combined zone — nothing stored', async () => {
    const prisma = makePrisma()
    prisma.bom_dispatch.findFirst.mockResolvedValue({ upload_mode: 'combined' })
    const storage = makeStorage()
    const svc = new BomUploadService(prisma as any, storage as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    await expect(svc.upload([makeFileInput()], [], 1, 2, null, 99, 'separate')).rejects.toThrow(new BadRequestException('Zone นี้เป็นแบบ Combined — เปลี่ยนแบบกลางทางไม่ได้'))
    expect(storage.putObject).not.toHaveBeenCalled()
  })

  it('preview refuses separate on a combined zone', async () => {
    const prisma = makePrisma()
    prisma.bom_dispatch.findFirst.mockResolvedValue({ upload_mode: 'combined' })
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    await expect(svc.preview([makeFileInput()], [], 'separate', { projectId: 1, zoneId: 2, subZoneId: null })).rejects.toThrow(new BadRequestException('Zone นี้เป็นแบบ Combined — เปลี่ยนแบบกลางทางไม่ได้'))
  })

  it('rejects a sub-zone of another zone', async () => {
    const prisma = makePrisma()
    prisma.sub_zone.findUnique.mockResolvedValue({ code: 'SZ9', zone_id: 7 })
    const storage = makeStorage()
    const svc = new BomUploadService(prisma as any, storage as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)

    await expect(svc.upload([makeFileInput()], [], 1, 2, 3, 99)).rejects.toThrow(new BadRequestException('sub-zone นี้ไม่ได้อยู่ใน zone ที่เลือก'))
    expect(storage.putObject).not.toHaveBeenCalled()
  })

  it('status is "complete" when both assemblies and parts parsed', async () => {
    const innerPrisma = buildInnerPrisma({ id: 1, project_id: 1, zone_id: 2, sub_zone_id: null, status: 'pending', uploaded_at: new Date(), assembly_total: null, part_total: null }, 100)
    let capturedUpdateData: any
    innerPrisma.bom_dispatch.update = jest.fn(({ data }: any) => {
      capturedUpdateData = data
      return Promise.resolve({ id: 1, ...data })
    })

    const prisma = {
      $transaction: jest.fn(async (cb: any) => cb(innerPrisma)),
      bom_dispatch: {
        findUnique: jest.fn().mockResolvedValue(makeDetailRow()),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn(({ select }: any = {}) =>
          select?.revision
            ? Promise.resolve([{ id: 1, revision: 1 }])
            : Promise.resolve([{ id: 1, doc_revisions: [{ doc_type: 'ASSEMBLY_LIST' }] }]),
        ),
      },
      bom_doc_revision: { findMany: jest.fn().mockResolvedValue([]) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([]) },
      bom_part: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
      ...zoneMocks(),
    }

    const parser = {
      peekContractNo: jest.fn().mockReturnValue(''),
      parse: jest.fn().mockImplementation((_buf: Buffer, docType: string) => {
        if (docType === 'ASSEMBLY_LIST') return { docType, assemblies: [{ assembly_mark: 'A1' }], parts: [], assemblyParts: [] }
        return { docType, assemblies: [], parts: [{ part_mark: 'P1' }], assemblyParts: [] }
      }),
    }

    const svc = new BomUploadService(prisma as any, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    await svc.upload(
      [makeFileInput({ docType: 'ASSEMBLY_LIST' }), makeFileInput({ docType: 'PART_LIST', originalname: 'part_list.xlsx' })],
      [makeNcInput('P1', 1)],
      1, 2, null, 1,
    )

    expect(capturedUpdateData.status).toBe('complete')
  })

  it('status is "partial" when only assemblies uploaded', async () => {
    const innerPrisma = buildInnerPrisma({ id: 1, project_id: 1, zone_id: 2, sub_zone_id: null, status: 'pending', uploaded_at: new Date(), assembly_total: null, part_total: null }, 200)
    let capturedStatus: string | undefined
    innerPrisma.bom_dispatch.update = jest.fn(({ data }: any) => {
      capturedStatus = data.status
      return Promise.resolve({ id: 1, ...data })
    })

    const prisma = {
      $transaction: jest.fn(async (cb: any) => cb(innerPrisma)),
      bom_dispatch: {
        findUnique: jest.fn().mockResolvedValue(makeDetailRow()),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn(({ select }: any = {}) =>
          select?.revision
            ? Promise.resolve([{ id: 1, revision: 1 }])
            : Promise.resolve([{ id: 1, doc_revisions: [{ doc_type: 'ASSEMBLY_LIST' }] }]),
        ),
      },
      bom_doc_revision: { findMany: jest.fn().mockResolvedValue([]) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([]) },
      bom_part: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
      ...zoneMocks(),
    }

    const parser = makeParser({ assemblies: [{ assembly_mark: 'A1' }], parts: [], assemblyParts: [] })
    const svc = new BomUploadService(prisma as any, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    await svc.upload([makeFileInput()], [], 1, 2, null, 1)

    expect(capturedStatus).toBe('partial')
  })

  it('waives the NC-file requirement for a non-plate profile part — upload succeeds with zero NC files', async () => {
    const innerPrisma = buildInnerPrisma({ id: 1, project_id: 1, zone_id: 2, sub_zone_id: null, status: 'pending', uploaded_at: new Date(), assembly_total: null, part_total: null }, 400)
    const prisma = {
      $transaction: jest.fn(async (cb: any) => cb(innerPrisma)),
      bom_dispatch: {
        findUnique: jest.fn().mockResolvedValue(makeDetailRow()),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn(({ select }: any = {}) =>
          select?.revision
            ? Promise.resolve([{ id: 1, revision: 1 }])
            : Promise.resolve([{ id: 1, doc_revisions: [{ doc_type: 'ASSEMBLY_LIST' }] }]),
        ),
      },
      bom_doc_revision: { findMany: jest.fn().mockResolvedValue([]) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([]) },
      bom_part: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
      ...zoneMocks(),
    }
    const parser = {
      peekContractNo: jest.fn().mockReturnValue(''),
      parse: jest.fn().mockImplementation((_buf: Buffer, docType: string) => {
        if (docType === 'ASSEMBLY_LIST') return { docType, assemblies: [{ assembly_mark: 'A1' }], parts: [], assemblyParts: [] }
        return { docType, assemblies: [], parts: [{ part_mark: 'P1', profile: 'L50x50x5' }], assemblyParts: [] }
      }),
    }
    const svc = new BomUploadService(prisma as any, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)

    await expect(svc.upload(
      [makeFileInput({ docType: 'ASSEMBLY_LIST' }), makeFileInput({ docType: 'PART_LIST', originalname: 'part_list.xlsx' })],
      [], // no NC files at all
      1, 2, null, 1,
    )).resolves.toBeDefined()
  })

  // NC is no longer required (BDT-D-01, 2026-12-10): a plate part without NC saves flagged, the review lists it
  describe('missing NC (BDT-D-01)', () => {
    const plateParser = (marks: string[] = ['P1']) => ({
      peekContractNo: jest.fn().mockReturnValue(''),
      parse: jest.fn().mockImplementation((_buf: Buffer, docType: string) => {
        if (docType === 'ASSEMBLY_LIST') return { docType, assemblies: [{ assembly_mark: 'A1' }], parts: [], assemblyParts: [] }
        return { docType, assemblies: [], parts: marks.map(m => ({ part_mark: m, profile: 'PL10x100' })), assemblyParts: [] }
      }),
    })
    const files = () => [makeFileInput({ docType: 'ASSEMBLY_LIST' }), makeFileInput({ docType: 'PART_LIST', originalname: 'part_list.xlsx' })]
    const build = (parser: any, inner?: any) => {
      const prisma: any = makePrisma()
      if (inner) prisma.$transaction = jest.fn(async (cb: any) => cb(inner))
      return new BomUploadService(prisma, makeStorage() as any, parser, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    }

    // BDT-D-09 (Tao 2026-12-10): no new revision while the zone's current BOM has parts without NC
    describe('NC must be complete before a new revision (BDT-D-09)', () => {
      const scope = { projectId: 1, zoneId: 2, subZoneId: null }
      const blocked = (rows: any[]) => {
        const prisma: any = makePrisma()
        prisma.bom_part = { findMany: jest.fn().mockResolvedValue(rows), count: jest.fn().mockResolvedValue(0) }
        const parser = plateParser(['P1'])
        const svc = new BomUploadService(prisma, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
        return { svc, prisma, parser }
      }
      const missing = [{ part_mark: 'ESB-LP2', attributes: { nc_missing: true } }, { part_mark: 'ESB-LP1', attributes: { nc_missing: true } }, { part_mark: 'ESB-LP1', attributes: { nc_missing: true } }]

      it('preview is refused with 409 NC_INCOMPLETE listing the parts, before any parsing', async () => {
        const { svc, parser } = blocked(missing)
        await expect(svc.preview(files(), [], 'combined', scope)).rejects.toMatchObject({ status: 409, response: { code: 'NC_INCOMPLETE', parts: ['ESB-LP1', 'ESB-LP2'], message: 'Upload NC for these parts before uploading a new BOM revision: ESB-LP1, ESB-LP2' } })
        expect(parser.parse).not.toHaveBeenCalled()
      })

      it('upload is refused the same way: nothing stored, no transaction', async () => {
        const { svc, prisma } = blocked(missing)
        const storage = (svc as any).storage
        await expect(svc.upload(files(), [], 1, 2, null, 99)).rejects.toMatchObject({ status: 409, response: { code: 'NC_INCOMPLETE' } })
        expect(storage.putObject).not.toHaveBeenCalled()
        expect(prisma.$transaction).not.toHaveBeenCalled()
      })

      it('asks only for ACTIVE rows of this zone (other zones and superseded rows never block)', async () => {
        const { svc, prisma } = blocked([])
        await svc.preview(files(), [], 'combined', scope)
        expect(prisma.bom_part.findMany.mock.calls[0][0].where).toEqual({ status: 'ACTIVE', attributes: { path: ['nc_missing'], equals: true }, dispatch: { project_id: 1, zone_id: 2, sub_zone_id: null, source: 'BOM_UPLOAD' } })
      })

      it('a zone with no BOM yet: the first upload with missing NC still saves', async () => {
        const { svc, prisma } = blocked([])
        await expect(svc.upload(files(), [], 1, 2, null, 99)).resolves.toBeDefined()
        expect(prisma.$transaction).toHaveBeenCalled()
      })
    })

    it('saves a plate part without NC and flags the row nc_missing', async () => {
      const inner = buildInnerPrisma({ id: 1, project_id: 1, zone_id: 2, sub_zone_id: null, status: 'pending', uploaded_at: new Date(), assembly_total: null, part_total: null }, 300)
      const svc = build(plateParser(['P1', 'P2']), inner)
      await svc.upload(files(), [makeNcInput('P2')], 1, 2, null, 1)
      const data = inner.bom_part.createManyAndReturn.mock.calls[0][0].data
      expect(data.find((r: any) => r.part_mark === 'P1').attributes).toEqual({ nc_missing: true })
      expect(data.find((r: any) => r.part_mark === 'P2').attributes).toBeUndefined()
    })

    it('preview lists the parts without NC, sorted', async () => {
      const svc = build(plateParser(['P2', 'P1', 'P3']))
      const r = await svc.preview(files(), [makeNcInput('P3')], 'combined', { projectId: 1, zoneId: 2, subZoneId: null })
      expect(r.review.nc_missing).toEqual(['P1', 'P2'])
    })

    it('does not list a part that needs no NC (px mark, section)', async () => {
      const parser = {
        peekContractNo: jest.fn().mockReturnValue(''),
        parse: jest.fn().mockImplementation((_b: Buffer, docType: string) => docType === 'ASSEMBLY_LIST'
          ? { docType, assemblies: [{ assembly_mark: 'A1' }], parts: [], assemblyParts: [] }
          : { docType, assemblies: [], parts: [{ part_mark: 'A-px1', profile: 'PL10' }, { part_mark: 'L1', profile: 'L50x50x5' }], assemblyParts: [] }),
      }
      const r = await build(parser).preview(files(), [], 'combined', { projectId: 1, zoneId: 2, subZoneId: null })
      expect(r.review.nc_missing).toEqual([])
    })

    it('blocks an NC file whose mark is not in the Part List (NC_NO_PART)', async () => {
      const svc = build(plateParser(['P1']))
      const err: any = await svc.preview(files(), [makeNcInput('P1'), makeNcInput('Z9'), makeNcInput('Z8')], 'combined', { projectId: 1, zoneId: 2, subZoneId: null }).catch(e => e)
      expect(err).toBeInstanceOf(BadRequestException)
      expect(err.getResponse()).toMatchObject({ code: 'NC_NO_PART', files: ['Z9.nc1', 'Z8.nc1'] })
      expect(err.getResponse().message).toBe('NC files with no matching part in the Part List: Z9.nc1, Z8.nc1 — remove them and try again')
    })

    it('Separate: an NC for a part of either Part List is fine, one in neither blocks', async () => {
      const parser = {
        peekContractNo: jest.fn().mockReturnValue(''),
        parse: jest.fn().mockImplementation((_b: Buffer, docType: string) => {
          if (docType === 'MAIN_PART_LIST') return { docType, assemblies: [], parts: [{ part_mark: 'M1', profile: 'PL10' }], assemblyParts: [] }
          if (docType === 'ACC_PART_LIST') return { docType, assemblies: [], parts: [{ part_mark: 'C1', profile: 'PL10' }], assemblyParts: [] }
          return { docType, assemblies: [{ assembly_mark: 'A1', slot: null }], parts: [], assemblyParts: [] }
        }),
      }
      const sep = [makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST' }), makeFileInput({ docType: 'MAIN_PART_LIST', originalname: 'm.xlsx' }), makeFileInput({ docType: 'ACC_PART_LIST', originalname: 'a.xlsx' })]
      const svc = build(parser)
      const scope = { projectId: 1, zoneId: 2, subZoneId: null }
      await expect(svc.preview(sep, [makeNcInput('M1'), makeNcInput('C1')], 'separate', scope)).resolves.toBeDefined()
      await expect(svc.preview(sep, [makeNcInput('M1'), makeNcInput('X1')], 'separate', scope)).rejects.toMatchObject({ response: { code: 'NC_NO_PART', files: ['X1.nc1'] } })
    })

    it('blocks NC files when the upload has no Part List (every NC is extra)', async () => {
      const parser = { peekContractNo: jest.fn().mockReturnValue(''), parse: jest.fn().mockReturnValue({ docType: 'ASSEMBLY_LIST', assemblies: [{ assembly_mark: 'A1' }], parts: [], assemblyParts: [] }) }
      await expect(build(parser).preview([makeFileInput()], [makeNcInput('P1')], 'combined', { projectId: 1, zoneId: 2, subZoneId: null }))
        .rejects.toMatchObject({ response: { code: 'NC_NO_PART', files: ['P1.nc1'] } })
    })

    it('keeps one of two identical NC files', async () => {
      const svc = build(plateParser(['P1']))
      const r = await svc.preview(files(), [makeNcInput('P1'), makeNcInput('P1')], 'combined', { projectId: 1, zoneId: 2, subZoneId: null })
      expect(r.review.nc_missing).toEqual([])
    })

    it('blocks two NC files with the same mark but different content (NC_DUPLICATE)', async () => {
      const svc = build(plateParser(['P1']))
      const other = { ...makeNcInput('P1', 5), originalname: 'P1-copy.nc1' }
      // same mark comes from the file name: use a name that gives the same mark
      other.originalname = 'P1.nc1'
      await expect(svc.preview(files(), [makeNcInput('P1', 1), other], 'combined', { projectId: 1, zoneId: 2, subZoneId: null }))
        .rejects.toMatchObject({ response: { code: 'NC_DUPLICATE', files: ['P1.nc1', 'P1.nc1'] } })
    })

    // BDT-D-05 (2026-12-10): a part without an NC file here takes the previous version's NC values
    describe('carry-forward from the previous version (BDT-D-05)', () => {
      const prevRow = (o: any = {}) => ({ id: 50, dispatch_id: 9, part_mark: 'P1', slot: null, profile: 'PL10x100', grade: 'SS400', qty: 10, length_mm: 100, weight_kg: 7.5, attributes: {}, ...o })
      const withPrev = (rows: any[], parser: any = plateParser(['P1']), inner?: any) => {
        const prisma: any = makePrisma()
        prisma.bom_part = { findMany: jest.fn().mockResolvedValue(rows), count: jest.fn().mockResolvedValue(0) }
        const dispatchFind = prisma.bom_dispatch.findMany
        prisma.bom_dispatch.findMany = jest.fn((a: any) => a?.select?.project_id && !a?.select?.revision ? Promise.resolve([{ id: 9, project_id: 1, zone_id: 2, sub_zone_id: null }]) : dispatchFind(a))
        if (inner) prisma.$transaction = jest.fn(async (cb: any) => cb(inner))
        return new BomUploadService(prisma, makeStorage() as any, parser, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
      }
      const scope = { projectId: 1, zoneId: 2, subZoneId: null }

      it('carries the previous NC values: not missing, shown as carried', async () => {
        const r = await withPrev([prevRow()]).preview(files(), [], 'combined', scope)
        expect(r.review.nc_missing).toEqual([])
        expect(r.review.nc_carried).toEqual([{ mark: 'P1', from: 'v.1' }])
        expect(r.review.nc_warnings).toEqual([])
      })

      it('saves the carried qty and nc_carried_from + nc_history on the new row', async () => {
        const inner = buildInnerPrisma({ id: 1, project_id: 1, zone_id: 2, sub_zone_id: null, status: 'pending', uploaded_at: new Date(), assembly_total: null, part_total: null }, 300)
        const hist = [{ file: 'P1.nc1', at: '2026-12-01T00:00:00.000Z', by: null, changes: [] }]
        await withPrev([prevRow({ attributes: { nc_history: hist } })], plateParser(['P1']), inner).upload(files(), [], 1, 2, null, 1)
        const row = inner.bom_part.createManyAndReturn.mock.calls[0][0].data.find((r: any) => r.part_mark === 'P1')
        expect(row.qty).toBe(10)
        expect(row.attributes).toEqual({ nc_carried_from: { dispatch_id: 9, upload_label: 'v.1' }, nc_history: hist })
      })

      it('points the new row at the stored NC1 of the row it copied from (dispatch 9, not the first origin 3): same key, no file copy', async () => {
        const inner = buildInnerPrisma({ id: 1, project_id: 1, zone_id: 2, sub_zone_id: null, status: 'pending', uploaded_at: new Date(), assembly_total: null, part_total: null }, 300)
        const stored = { dispatch_id: 9, part_mark: 'P1', original_filename: 'P1.nc1', storage_key: 'bom/P1/Z1/nc1/u1/P1-rev1.nc1', file_size_bytes: 10, file_checksum_sha256: 'h' }
        inner.bom_nc_file.findMany = jest.fn().mockResolvedValue([stored])
        const storage = makeStorage()
        const prisma: any = makePrisma()
        prisma.bom_part = { findMany: jest.fn().mockResolvedValue([prevRow({ attributes: { nc_carried_from: { dispatch_id: 3, upload_label: 'v.1' } } })]), count: jest.fn().mockResolvedValue(0) }
        const dispatchFind = prisma.bom_dispatch.findMany
        prisma.bom_dispatch.findMany = jest.fn((a: any) => a?.select?.project_id && !a?.select?.revision ? Promise.resolve([{ id: 9, project_id: 1, zone_id: 2, sub_zone_id: null }]) : dispatchFind(a))
        prisma.$transaction = jest.fn(async (cb: any) => cb(inner))
        const svc = new BomUploadService(prisma, storage as any, plateParser(['P1']) as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
        await svc.upload(files(), [], 1, 2, null, 1)
        expect(inner.bom_nc_file.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { dispatch_id: { in: [9] }, part_mark: { in: ['P1'] } } }))
        expect(inner.bom_nc_file.createMany).toHaveBeenCalledWith({ data: [{ ...stored, dispatch_id: 300 }], skipDuplicates: true })
        expect(storage.putObject.mock.calls.filter((c: any[]) => String(c[0]).endsWith('.nc1'))).toHaveLength(0)
      })

      it('a legacy row (no flags) counts as having NC', async () => {
        const r = await withPrev([prevRow({ attributes: null })]).preview(files(), [], 'combined', scope)
        expect(r.review.nc_carried).toHaveLength(1)
        expect(r.review.nc_missing).toEqual([])
      })

      it('a previous row that is still nc_missing blocks the new revision (BDT-D-09)', async () => {
        await expect(withPrev([prevRow({ attributes: { nc_missing: true } })]).preview(files(), [], 'combined', scope)).rejects.toMatchObject({ response: { code: 'NC_INCOMPLETE', parts: ['P1'] } })
      })

      it('a carried or filled previous row does not block (BDT-D-09)', async () => {
        const r = await withPrev([prevRow({ attributes: { nc_carried_from: { dispatch_id: 3, upload_label: 'v.1' } } }), prevRow({ id: 51, part_mark: 'P2', attributes: { nc_history: [{ file: 'P2.nc' }] } })]).preview(files(), [], 'combined', scope)
        expect(r.review.nc_missing).toEqual([])
      })

      it('no previous row: missing', async () => {
        const r = await withPrev([]).preview(files(), [], 'combined', scope)
        expect(r.review.nc_missing).toEqual(['P1'])
      })

      it('warns when the Part List qty differs from the carried qty', async () => {
        const parser = {
          peekContractNo: jest.fn().mockReturnValue(''),
          parse: jest.fn().mockImplementation((_b: Buffer, docType: string) => docType === 'ASSEMBLY_LIST'
            ? { docType, assemblies: [{ assembly_mark: 'A1' }], parts: [], assemblyParts: [] }
            : { docType, assemblies: [], parts: [{ part_mark: 'P1', profile: 'PL10x100', qty: 8 }], assemblyParts: [] }),
        }
        const r = await withPrev([prevRow()], parser).preview(files(), [], 'combined', scope)
        expect(r.review.nc_warnings).toEqual(['P1: Part List qty 8, NC (previous version) qty 10 — upload a new NC if the quantity changed'])
      })

      it('prefers the row of the same slot', async () => {
        const rows = [prevRow({ id: 51, slot: 'ACC', qty: 3 }), prevRow({ id: 50, slot: 'MAIN', qty: 10 })]
        const parser = {
          peekContractNo: jest.fn().mockReturnValue(''),
          parse: jest.fn().mockImplementation((_b: Buffer, docType: string) => docType === 'MAIN_PART_LIST'
            ? { docType, assemblies: [], parts: [{ part_mark: 'P1', profile: 'PL10x100', qty: 10 }], assemblyParts: [] }
            : { docType, assemblies: [{ assembly_mark: 'A1', slot: null }], parts: [], assemblyParts: [] }),
        }
        const sep = [makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST' }), makeFileInput({ docType: 'MAIN_PART_LIST', originalname: 'm.xlsx' })]
        const r = await withPrev(rows, parser).preview(sep, [], 'separate', scope)
        expect(r.review.nc_warnings).toEqual([])
      })
    })
  })

  // Mark prefixes no longer gate a BOM upload (2026-10-12): MO type replaced the
  // prefix, and marks like CELESTICA's "BUH1-3" have no Tekla-style prefix at all.
  it('accepts a BOM whose assembly marks have no registered prefix', async () => {
    const prisma = makePrisma()
    const parser = {
      peekContractNo: jest.fn().mockReturnValue(''),
      parse: jest.fn().mockReturnValue({ docType: 'ASSEMBLY_LIST', assemblies: [{ assembly_mark: 'BUH1-3', name: 'WEB' }], parts: [], assemblyParts: [] }),
    }
    const svc = new BomUploadService(prisma as any, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)

    await expect(svc.upload([makeFileInput()], [], 1, 2, null, 1)).resolves.toBeDefined()
    expect(prisma.$transaction).toHaveBeenCalled()
  })

  it('drops a duplicate (assembly, part) junction pair instead of crashing on the unique constraint, logging the drop', async () => {
    const innerPrisma = buildInnerPrisma({ id: 1, project_id: 1, zone_id: 2, sub_zone_id: null, status: 'pending', uploaded_at: new Date(), assembly_total: null, part_total: null }, 600)
    let capturedJunctions: any[] | undefined
    innerPrisma.bom_assembly_part.createMany = jest.fn(({ data }: any) => {
      capturedJunctions = data
      return Promise.resolve({ count: data.length })
    })

    const prisma = {
      $transaction: jest.fn(async (cb: any) => cb(innerPrisma)),
      bom_dispatch: {
        findUnique: jest.fn().mockResolvedValue(makeDetailRow()),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn(({ select }: any = {}) =>
          select?.revision
            ? Promise.resolve([{ id: 1, revision: 1 }])
            : Promise.resolve([{ id: 1, doc_revisions: [{ doc_type: 'ASSEMBLY_LIST' }] }]),
        ),
      },
      bom_doc_revision: { findMany: jest.fn().mockResolvedValue([]) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([]) },
      bom_part: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
      ...zoneMocks(),
    }

    // A1↔P1 listed twice (e.g. the same part legitimately re-listed for one
    // assembly in the source file, or two rows resolving to the same pair
    // via the Tekla missing-header recovery) — must not crash the upload.
    const parser = {
      peekContractNo: jest.fn().mockReturnValue(''),
      parse: jest.fn().mockImplementation((_buf: Buffer, docType: string) => {
        if (docType === 'ASSEMBLY_LIST') return { docType, assemblies: [{ assembly_mark: 'A1' }], parts: [], assemblyParts: [] }
        if (docType === 'PART_LIST') return { docType, assemblies: [], parts: [{ part_mark: 'P1' }], assemblyParts: [] }
        return {
          docType, assemblies: [], parts: [],
          assemblyParts: [
            { assembly_mark: 'A1', part_mark: 'P1', qty: 1, sequence: 1 },
            { assembly_mark: 'A1', part_mark: 'P1', qty: 1, sequence: 2 },
          ],
        }
      }),
    }

    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined as any)
    const svc = new BomUploadService(prisma as any, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    await svc.upload(
      [
        makeFileInput({ docType: 'ASSEMBLY_LIST' }),
        makeFileInput({ docType: 'PART_LIST', originalname: 'part_list.xlsx' }),
        makeFileInput({ docType: 'ASSEMBLY_PART_LIST', originalname: 'assembly_part_list.xlsx' }),
      ],
      [makeNcInput('P1', 1)],
      1, 2, null, 1,
    )

    expect(capturedJunctions).toHaveLength(1)
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('duplicate skipped'))
    warnSpy.mockRestore()
  })

  it('rolls back saved files when $transaction throws', async () => {
    const prisma = {
      $transaction: jest.fn().mockRejectedValue(new Error('DB down')),
      bom_dispatch: { findFirst: jest.fn().mockResolvedValue(null) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([]) },
      bom_part: { findMany: jest.fn().mockResolvedValue([]) },
      ...zoneMocks(),
    }
    const storage = makeStorage()
    const svc = new BomUploadService(prisma as any, storage as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)

    await expect(svc.upload([makeFileInput()], [], 1, 2, null, 1)).rejects.toThrow('DB down')
    expect(storage.delete).toHaveBeenCalledTimes(1)
  })

  it('throws BadRequestException when no files provided', async () => {
    const svc = makeSvc()
    await expect(svc.upload([], [], 1, 2, null, 1)).rejects.toThrow(BadRequestException)
  })

  it('throws BadRequestException when file exceeds 50 MB', async () => {
    const svc = makeSvc()
    const big: FileInput = makeFileInput({ size: 51 * 1024 * 1024 })
    await expect(svc.upload([big], [], 1, 2, null, 1)).rejects.toThrow(BadRequestException)
  })

  it('throws BadRequestException when duplicate doc_type provided', async () => {
    const svc = makeSvc()
    await expect(
      svc.upload(
        [makeFileInput({ docType: 'ASSEMBLY_LIST' }), makeFileInput({ docType: 'ASSEMBLY_LIST', originalname: 'assembly_list2.xlsx' })],
        [], 1, 2, null, 1,
      ),
    ).rejects.toThrow(BadRequestException)
  })

  it('accepts file with matching .xlsx extension even if MIME is octet-stream', async () => {
    const prisma = makePrisma()
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    const f = makeFileInput({ mimetype: 'application/octet-stream', originalname: 'assembly_list.xlsx' })

    // Should NOT throw — extension override
    await expect(svc.upload([f], [], 1, 2, null, 1)).resolves.toBeDefined()
  })

  it('merges MAIN_* and ACC_* doc types into combined assemblies before insert (separate mode)', async () => {
    const innerPrisma = buildInnerPrisma({ id: 1, project_id: 1, zone_id: 2, sub_zone_id: null, status: 'pending', uploaded_at: new Date(), assembly_total: null, part_total: null }, 400)
    let capturedAssemblies: any[] | undefined
    innerPrisma.bom_assembly.createManyAndReturn = jest.fn(({ data }: any) => {
      capturedAssemblies = data
      return Promise.resolve((data as any[]).map((d: any, i: number) => ({ id: 500 + i, ...d })))
    })

    const prisma = {
      $transaction: jest.fn(async (cb: any) => cb(innerPrisma)),
      bom_dispatch: {
        findUnique: jest.fn().mockResolvedValue(makeDetailRow()),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn(({ select }: any = {}) =>
          select?.revision
            ? Promise.resolve([{ id: 1, revision: 1 }])
            : Promise.resolve([{ id: 1, doc_revisions: [{ doc_type: 'MAIN_ASSEMBLY_LIST' }] }]),
        ),
      },
      bom_doc_revision: { findMany: jest.fn().mockResolvedValue([]) },
      bom_assembly: { findMany: jest.fn().mockResolvedValue([]) },
      bom_part: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
      bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
      ...zoneMocks(),
    }

    const parser = {
      peekContractNo: jest.fn().mockReturnValue(''),
      parse: jest.fn().mockImplementation((_buf: Buffer, docType: string) => {
        if (docType === 'MAIN_ASSEMBLY_LIST') return { docType, assemblies: [{ assembly_mark: 'M1' }], parts: [], assemblyParts: [] }
        if (docType === 'ACC_ASSEMBLY_LIST') return { docType, assemblies: [{ assembly_mark: 'A1' }], parts: [], assemblyParts: [] }
        if (docType === 'MAIN_PART_LIST') return { docType, assemblies: [], parts: [{ part_mark: 'P1' }], assemblyParts: [] }
        if (docType === 'ACC_PART_LIST') return { docType, assemblies: [], parts: [{ part_mark: 'P2' }], assemblyParts: [] }
        if (docType === 'MAIN_ASSEMBLY_PART_LIST') return { docType, assemblies: [], parts: [], assemblyParts: [{ assembly_mark: 'M1', part_mark: 'P1', qty: 1, sequence: 1 }] }
        return { docType, assemblies: [], parts: [], assemblyParts: [{ assembly_mark: 'A1', part_mark: 'P2', qty: 1, sequence: 1 }] }
      }),
    }

    const svc = new BomUploadService(prisma as any, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    await svc.upload(
      [
        makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST' }),
        makeFileInput({ docType: 'MAIN_ASSEMBLY_PART_LIST', originalname: 'main_assembly_part_list.xlsx' }),
        makeFileInput({ docType: 'MAIN_PART_LIST', originalname: 'main_part_list.xlsx' }),
        makeFileInput({ docType: 'ACC_ASSEMBLY_LIST', originalname: 'acc_assembly_list.xlsx' }),
        makeFileInput({ docType: 'ACC_ASSEMBLY_PART_LIST', originalname: 'acc_assembly_part_list.xlsx' }),
        makeFileInput({ docType: 'ACC_PART_LIST', originalname: 'acc_part_list.xlsx' }),
      ],
      [makeNcInput('P1', 1), makeNcInput('P2', 1)],
      1, 2, null, 1, 'separate',
    )

    expect(capturedAssemblies).toHaveLength(2)
    expect(capturedAssemblies!.map((a: any) => a.assembly_mark).sort()).toEqual(['A1', 'M1'])
  })

  // The old applyBomChangeHolds()/hold_summary auto-hold-on-upload tests that
  // lived here were removed with the trigger itself (multi-mark redesign,
  // 2026-09-17 — hold is now manual only, see WorkOrdersService.transition()
  // 'hold' and POST /wo/:id/hold). BomUploadService no longer depends on
  // WorkOrdersService at all.
})

describe('BomUploadService.list()', () => {
  it('returns paginated response with correct shape', async () => {
    const svc = makeSvc()
    const result = await svc.list({ page: 1, limit: 20 })

    expect(result).toMatchObject({ total: 1, page: 1, limit: 20, pages: 1 })
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toHaveProperty('id')
    expect(result.items[0]).toHaveProperty('zone')
    expect(result.items[0]).toHaveProperty('uploader')
  })

  it('calculates assembly_total and part_total from items', async () => {
    const base = makePrisma()
    const prisma = makePrisma({
      bom_dispatch: {
        ...base.bom_dispatch,
        count: jest.fn().mockResolvedValue(2),
        findMany: jest.fn().mockResolvedValue([
          makeDispatchRow({ assembly_total: 3, part_total: 5 }),
          makeDispatchRow({ id: 2, assembly_total: 1, part_total: 2 }),
        ]),
      },
    })
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    const result = await svc.list({ page: 1, limit: 20 })

    expect(result.assembly_total).toBe(4)
    expect(result.part_total).toBe(7)
  })

  it('carries source and hides MO-made pre-shop (PRE_SHOP revision 0) — 2026-11-23', async () => {
    const prisma = makePrisma()
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    const r = await svc.list({ page: 1, limit: 20 })
    expect(r.items[0]).toHaveProperty('source', 'BOM_UPLOAD')
    expect(prisma.bom_dispatch.findMany.mock.calls[0][0].where).toMatchObject({ NOT: { source: 'PRE_SHOP', revision: 0 } })
  })

  it('filters by source when asked (zone upload-mode lookup ignores pre-shop) — 2026-11-23', async () => {
    const prisma = makePrisma()
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    await svc.list({ zone_id: 2, source: 'BOM_UPLOAD', limit: 1 } as any)
    expect(prisma.bom_dispatch.findMany.mock.calls[0][0].where).toMatchObject({ zone_id: 2, source: 'BOM_UPLOAD' })
  })

  it('each item carries nc_file_count from the _count of nc_files; 0 when none (read only)', async () => {
    const base = makePrisma()
    const prisma = makePrisma({ bom_dispatch: { ...base.bom_dispatch, findMany: jest.fn().mockResolvedValue([makeDispatchRow({ _count: { nc_files: 4 } }), makeDispatchRow({ id: 2 })]) } })
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    const r = await svc.list({ page: 1, limit: 20 })
    expect(r.items.map(i => i.nc_file_count)).toEqual([4, 0])
    expect(prisma.bom_dispatch.findMany.mock.calls[0][0].include._count).toEqual({ select: { nc_files: true } })
  })

  it('defaults page=1, limit=20 when not provided', async () => {
    const prisma = makePrisma()
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    await svc.list({})

    expect(prisma.bom_dispatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 0, take: 20 }),
    )
  })
})

describe('BomUploadService.findOne()', () => {
  it('returns detail DTO with doc_revisions', async () => {
    const svc = makeSvc()
    const result = await svc.findOne(1)

    expect(result).toHaveProperty('id', 1)
    expect(result).toHaveProperty('doc_revisions')
    expect(result.doc_revisions).toHaveLength(1)
    expect(result.doc_revisions[0]).toHaveProperty('doc_type', 'ASSEMBLY_LIST')
    expect(result.doc_revisions[0]).toHaveProperty('uploader')
  })

  it('detail carries nc_file_count from _count', async () => {
    const base = makePrisma()
    const prisma = makePrisma({ bom_dispatch: { ...base.bom_dispatch, findUnique: jest.fn().mockResolvedValue({ ...makeDetailRow(), _count: { nc_files: 3 } }) } })
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    expect((await svc.findOne(1)).nc_file_count).toBe(3)
    expect(prisma.bom_dispatch.findUnique.mock.calls[0][0].include._count).toEqual({ select: { nc_files: true } })
  })

  it('each assembly carries its former marks (confirmed BOM renames, nearest first) — 2026-10-27', async () => {
    const asm = (id: number, mark: string) => ({ id, dispatch_id: 2, assembly_mark: mark, name: null, qty: 1, weight_kg: null, surface_area_m2: null, length_mm: null, width_mm: null, height_mm: null, match_status: null, rev: 1, rev_source: null, product: null, assembly_parts: [] })
    const renames = jest.fn().mockResolvedValue([
      { id: 1, kind: 'ASSEMBLY', from_mark: 'BR10', to_mark: '2BR10', dispatch_id: 1 },
      { id: 2, kind: 'ASSEMBLY', from_mark: '2BR10', to_mark: '3BR10', dispatch_id: 2 },
      { id: 3, kind: 'PART', from_mark: 'p1', to_mark: 'BR7', dispatch_id: 1 },
    ])
    const svc = makeSvc({ bom_assembly: { findMany: jest.fn().mockResolvedValue([asm(5, '3BR10'), asm(6, 'BR7')]) }, bom_mark_rename: { findMany: renames } })
    const r = await svc.findOne(1)
    expect(r.assemblies!.map(a => [a.assembly_mark, a.former_marks])).toEqual([['3BR10', ['2BR10', 'BR10']], ['BR7', []]])
    expect(renames.mock.calls[0][0].where).toMatchObject({ project_id: 1, zone_id: 2, sub_zone_id: null, kind: 'ASSEMBLY', dispatch: { source: { not: 'PRE_SHOP' } } })
  })

  it('a BOM-page pre-shop dispatch shows its own rows, not the real BOM group (2026-11-23)', async () => {
    const prisma = makePrisma({
      bom_dispatch: { ...makePrisma().bom_dispatch, findUnique: jest.fn().mockResolvedValue({ ...makeDetailRow(), id: 94, source: 'PRE_SHOP', revision: 2 }) },
    })
    const diff = makeDiffService(prisma)
    const resolve = jest.spyOn(diff, 'resolveEffectiveGroup')
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, diff as any, NO_SYNC, NO_RENAMES)
    const r = await svc.findOne(94)
    expect(resolve).not.toHaveBeenCalled()
    expect(prisma.bom_assembly.findMany.mock.calls[0][0].where).toEqual({ dispatch_id: 94 })
    expect(r.source).toBe('PRE_SHOP')
  })

  describe('nc_status (2026-12-10)', () => {
    const row = (part_mark: string, profile: string | null, attributes: any = {}) => ({ part_mark, profile, attributes })
    const withRows = (rows: any[]) => makeSvc({
      bom_part: { findMany: jest.fn((a: any) => Promise.resolve(a?.select?.attributes ? rows : [])), count: jest.fn().mockResolvedValue(rows.length) },
    })

    it('counts parts that need NC; flagged rows are missing, legacy rows (no flag) count as having NC', async () => {
      const r = await withRows([
        row('P1', 'PL10x100', { nc_missing: true }), row('P2', 'PL10x100'), row('P3', 'PL10x100', {}), row('P4', 'PL10x100', { nc_missing: true }),
      ]).findOne(1)
      expect(r.nc_status).toMatchObject({ need: 4, have: 2, missing: ['P1', 'P4'] })
    })

    it('does not count px/lpx marks or sections, and counts a mark with two ACTIVE rows once', async () => {
      const r = await withRows([
        row('A-px1', 'PL10', { nc_missing: true }), row('L1', 'L50x50x5', { nc_missing: true }),
        row('P1', 'PL10', { nc_missing: true }), row('P1', 'PL10', { nc_missing: true }),
      ]).findOne(1)
      expect(r.nc_status).toMatchObject({ need: 1, have: 0, missing: ['P1'] })
    })

    it('carried parts count as having NC and are listed', async () => {
      const r = await withRows([row('P1', 'PL10', { nc_carried_from: { dispatch_id: 9, upload_label: 'v.1' } }), row('P2', 'PL10', { nc_missing: true })]).findOne(1)
      expect(r.nc_status).toMatchObject({ need: 2, have: 1, missing: ['P2'], carried: [{ mark: 'P1', dispatch_id: 9, upload_label: 'v.1' }] })
    })

    it('lists the fills made later, newest first', async () => {
      const h = (at: string) => ({ file: 'P1.nc1', at, by: { id: 1, name: 'Admin' }, changes: [{ field: 'qty', old: 4, new: 6 }] })
      const r = await withRows([row('P1', 'PL10', { nc_history: [h('2026-12-10T07:05:00.000Z')] }), row('P2', 'PL10', { nc_history: [h('2026-12-11T07:05:00.000Z')] })]).findOne(1)
      expect(r.nc_status!.filled.map(f => [f.mark, f.at])).toEqual([['P2', '2026-12-11T07:05:00.000Z'], ['P1', '2026-12-10T07:05:00.000Z']])
      expect(r.nc_status!.missing).toEqual([])
    })

    it('is null for a pre-shop', async () => {
      const prisma = makePrisma({ bom_dispatch: { ...makePrisma().bom_dispatch, findUnique: jest.fn().mockResolvedValue({ ...makeDetailRow(), id: 94, source: 'PRE_SHOP', revision: 2 }) } })
      const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
      expect((await svc.findOne(94)).nc_status).toBeNull()
    })
  })

  it('manual_entry (2026-12-10): every part DTO — assembly parts and orphans — carries attributes.manual_entry, else null', async () => {
    const entry = { by: { id: 1, name: 'tao' }, at: '2026-12-10T01:00:00.000Z', changes: [{ field: 'length_mm', old: null, new: 1200 }] }
    const part = (id: number, part_mark: string, attributes: any) => ({ id, part_mark, description: null, profile: 'PL10', grade: null, length_mm: null, weight_kg: null, match_status: null, product: null, attributes })
    const asm = { id: 1, dispatch_id: 1, assembly_mark: 'A1', name: null, qty: 1, weight_kg: null, surface_area_m2: null, length_mm: null, width_mm: null, height_mm: null, match_status: null, rev: 0, rev_source: null, product: null,
      assembly_parts: [{ qty: 1, part: part(1, 'p1', { manual_entry: entry }) }, { qty: 1, part: part(2, 'p2', {}) }] }
    const svc = makeSvc({
      bom_assembly: { findMany: jest.fn().mockResolvedValue([asm]) },
      bom_part: { findMany: jest.fn((a: any) => Promise.resolve(a?.where?.assembly_parts ? [{ ...part(3, 'p3', { manual_entry: entry }), dispatch_id: 1, qty: 1 }] : [])), count: jest.fn().mockResolvedValue(3) },
    })
    const r = await svc.findOne(1)
    expect(r.assemblies[0].parts.map(p => p.manual_entry)).toEqual([entry, null])
    expect(r.orphan_parts[0].manual_entry).toEqual(entry)
  })

  it('throws NotFoundException when dispatch not found', async () => {
    const prisma = makePrisma({
      bom_dispatch: { ...makePrisma().bom_dispatch, findUnique: jest.fn().mockResolvedValue(null) },
    })
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)

    await expect(svc.findOne(999)).rejects.toThrow(NotFoundException)
  })
})

describe('BomUploadService.getRevisions()', () => {
  it('returns revision list', async () => {
    const svc = makeSvc()
    const result = await svc.getRevisions(1)

    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({
      doc_type: 'ASSEMBLY_LIST',
      filename: 'assembly_list.xlsx',
    })
    expect(result[0].uploader).toEqual({ id: 1, name: 'Admin' })
  })

  it('throws NotFoundException when dispatch not found', async () => {
    const prisma = makePrisma({
      bom_dispatch: {
        ...makePrisma().bom_dispatch,
        findUnique: jest.fn().mockResolvedValue(null),
      },
    })
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)

    await expect(svc.getRevisions(999)).rejects.toThrow(NotFoundException)
  })
})

describe('BomUploadService.upload() — per-mark revs (2026-10-26)', () => {
  const activeB1 = (rev: number) => ({
    assembly_mark: 'B1', name: 'Col A', qty: '1.000', weight_kg: '500.000', surface_area_m2: '5.0000', length_mm: null, width_mm: null, height_mm: null,
    rev, slot: null, assembly_parts: [],
  })
  function revPrisma(active: any[], latest: { id: number; revision: number } | null, assemblies: any[] = [{ assembly_mark: 'B1', name: 'Col A', qty: 1, weight_kg: 600, surface_area_m2: 5 }]) {
    const inner: any = {
      bom_dispatch: { findFirst: jest.fn().mockResolvedValue(latest), create: jest.fn().mockResolvedValue({ id: 50 }), update: jest.fn() },
      bom_doc_revision: { create: jest.fn() },
      bom_assembly: { updateMany: jest.fn(), createManyAndReturn: jest.fn(({ data }: any) => Promise.resolve(data.map((d: any, i: number) => ({ id: 500 + i, ...d })))) },
      bom_part: { updateMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]), createManyAndReturn: jest.fn(({ data }: any) => Promise.resolve(data.map((d: any, i: number) => ({ id: 600 + i, ...d })))) },
      bom_assembly_part: { createMany: jest.fn() },
      $queryRaw: jest.fn().mockResolvedValue([]),
    }
    const base = buildPrisma()
    const prisma = makePrisma({
      $transaction: jest.fn(async (cb: any) => cb(inner)),
      bom_assembly: { findMany: jest.fn().mockResolvedValue(active) } as any,
      // carry-forward lookups (id: { not }) and the BIM placeholder find nothing
      bom_dispatch: { ...base.bom_dispatch, findFirst: jest.fn(({ where }: any) => Promise.resolve(where?.id?.not !== undefined || where?.source === 'BIM_PLACEHOLDER' ? null : latest)) },
    })
    const storage = makeStorage()
    const svc = new BomUploadService(prisma as any, storage as any, makeParser({ assemblies }) as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    return { svc, inner, storage }
  }
  const files = [makeFileInput()]

  it('revision is always the latest + 1 (1 for a first upload) — no continue/new any more', async () => {
    const first = revPrisma([], null)
    await first.svc.upload(files, [], 1, 2, null, 1)
    expect(first.inner.bom_dispatch.create.mock.calls[0][0].data.revision).toBe(1)
    const next = revPrisma([activeB1(0)], { id: 7, revision: 3 })
    await next.svc.upload(files, [], 1, 2, null, 1)
    expect(next.inner.bom_dispatch.create.mock.calls[0][0].data.revision).toBe(4)
  })

  it('writes the confirmed rev on the new row — a ⚠ changed mark is "กำหนด rev เอง" (MANUAL)', async () => {
    const { svc, inner } = revPrisma([activeB1(1)], { id: 7, revision: 1 })
    await svc.upload(files, [], 1, 2, null, 1, 'combined', { revs: [{ mark: 'B1', rev: 3 }], baseDispatchId: 7 })
    expect(inner.bom_assembly.createManyAndReturn.mock.calls[0][0].data[0]).toMatchObject({ assembly_mark: 'B1', rev: 3, rev_source: 'MANUAL', dn_status: null })
  })

  it('no revs sent → the suggestions (unchanged → carried; new → 0)', async () => {
    const { svc, inner } = revPrisma([], null)
    await svc.upload(files, [], 1, 2, null, 1)
    expect(inner.bom_assembly.createManyAndReturn.mock.calls[0][0].data[0]).toMatchObject({ rev: 0, rev_source: 'NEW' })
  })

  it('stale preview: another upload landed since → 409, no file stored, nothing written (Review Focus 3)', async () => {
    const { svc, inner, storage } = revPrisma([activeB1(1)], { id: 8, revision: 2 })
    await expect(svc.upload(files, [], 1, 2, null, 1, 'combined', { revs: [], baseDispatchId: 7 }))
      .rejects.toThrow(new ConflictException('มีคนอัปโหลด BOM ของ zone นี้ไปแล้วระหว่างที่ตรวจ — กดอัปโหลดใหม่อีกครั้ง'))
    expect(storage.putObject).not.toHaveBeenCalled()
    expect(inner.bom_dispatch.create).not.toHaveBeenCalled()
  })

  // final review fix 5: the stale check is repeated inside the transaction
  it('stale check inside the transaction: an upload landing after the first check → 409, nothing written, stored files removed', async () => {
    const { svc, inner, storage } = revPrisma([activeB1(1)], { id: 7, revision: 1 })
    // the outer read still sees dispatch 7; inside the transaction dispatch 8 has landed
    inner.bom_dispatch.findFirst = jest.fn().mockResolvedValue({ id: 8, revision: 2 })
    await expect(svc.upload(files, [], 1, 2, null, 1, 'combined', { revs: [{ mark: 'B1', rev: 2 }], baseDispatchId: 7 }))
      .rejects.toThrow(new ConflictException('มีคนอัปโหลด BOM ของ zone นี้ไปแล้วระหว่างที่ตรวจ — กดอัปโหลดใหม่อีกครั้ง'))
    expect(inner.bom_dispatch.create).not.toHaveBeenCalled()
    expect(storage.delete).toHaveBeenCalled()
  })

  it('NC check inside the transaction: the head is locked, and NC found incomplete under the lock → 409, nothing written, stored files removed', async () => {
    const { svc, inner, storage } = revPrisma([activeB1(1)], { id: 7, revision: 1 })
    inner.bom_part.findMany = jest.fn().mockResolvedValue([{ part_mark: 'P1', attributes: { nc_missing: true } }]) // the outer check (this.prisma) saw none
    await expect(svc.upload(files, [], 1, 2, null, 1, 'combined', { revs: [{ mark: 'B1', rev: 2 }], baseDispatchId: 7 }))
      .rejects.toMatchObject({ response: { code: 'NC_INCOMPLETE', parts: ['P1'] } })
    expect(inner.$queryRaw).toHaveBeenCalledTimes(1)
    expect(inner.bom_dispatch.create).not.toHaveBeenCalled()
    expect(storage.delete).toHaveBeenCalled()
  })

  it('a rev below the current one → 400 before anything is stored (Review Focus 5)', async () => {
    const { svc, storage } = revPrisma([activeB1(2)], { id: 7, revision: 1 })
    await expect(svc.upload(files, [], 1, 2, null, 1, 'combined', { revs: [{ mark: 'B1', rev: 1 }], baseDispatchId: 7 }))
      .rejects.toThrow(new BadRequestException('B1: rev ต่ำกว่า rev ปัจจุบัน (2) ไม่ได้'))
    expect(storage.putObject).not.toHaveBeenCalled()
  })

  it('stores the Dispatch Note as a DISPATCH_NOTE doc row and never feeds it to the list parser', async () => {
    const { svc, inner } = revPrisma([], null)
    const wb = XLSX.utils.book_new() // XLSX imported at the top of the spec since Task 5
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['MarkNo.', 'Set', 'Rev', 'WeightKg.'], ['B1', 1, 2, 5]]), 'D')
    const dn = makeFileInput({ docType: 'DISPATCH_NOTE', originalname: 'DN.xls', mimetype: 'application/vnd.ms-excel', buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xls' }) as Buffer })
    await svc.upload([...files, dn], [], 1, 2, null, 1)
    expect(inner.bom_doc_revision.create.mock.calls.map((c: any) => c[0].data.doc_type)).toEqual(['ASSEMBLY_LIST', 'DISPATCH_NOTE'])
    expect(inner.bom_assembly.createManyAndReturn.mock.calls[0][0].data[0]).toMatchObject({ rev: 2, rev_source: 'DISPATCH_NOTE' })
  })

  it('separate mode stores each slot\'s Dispatch Note as its own doc row', async () => {
    const { svc, inner } = revPrisma([], null)
    const book = () => {
      const wb = XLSX.utils.book_new()
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['MarkNo.', 'Set', 'Rev', 'WeightKg.'], ['B1', 1, 2, 5]]), 'D')
      return XLSX.write(wb, { type: 'buffer', bookType: 'xls' }) as Buffer
    }
    const sep = [
      makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST', originalname: 'main assembly list.xlsx' }),
      makeFileInput({ docType: 'ACC_ASSEMBLY_LIST', originalname: 'acc assembly list.xlsx' }),
      makeFileInput({ docType: 'MAIN_DISPATCH_NOTE', originalname: 'MAIN DN.xls', mimetype: 'application/vnd.ms-excel', buffer: book() }),
      makeFileInput({ docType: 'ACC_DISPATCH_NOTE', originalname: 'ACC DN.xls', mimetype: 'application/vnd.ms-excel', buffer: book() }),
    ]
    await svc.upload(sep, [], 1, 2, null, 1, 'separate')
    expect(inner.bom_doc_revision.create.mock.calls.map((c: any) => c[0].data.doc_type)).toEqual(['MAIN_ASSEMBLY_LIST', 'ACC_ASSEMBLY_LIST', 'MAIN_DISPATCH_NOTE', 'ACC_DISPATCH_NOTE'])
  })

  it('save deactivates exactly what preview called "removed" (ACC-only separate upload keeps MAIN)', async () => {
    const active = [
      { ...activeB1(1), assembly_mark: 'MAIN1', slot: 'MAIN' },
      { ...activeB1(1), assembly_mark: 'ACC1', slot: 'ACC' },
    ]
    const { svc, inner } = revPrisma(active, { id: 7, revision: 1 }, [{ assembly_mark: 'ACC2', name: 'Brace', qty: 1, weight_kg: 10, surface_area_m2: 1 }])
    const accOnly = [makeFileInput({ docType: 'ACC_ASSEMBLY_LIST', originalname: 'acc assembly list.xlsx' })]

    const preview = await svc.preview(accOnly, [], 'separate', { projectId: 1, zoneId: 2, subZoneId: null })
    const previewRemoved = preview.review.rows.filter(r => r.kind === 'removed').map(r => r.mark)
    expect(previewRemoved).toEqual(['ACC1'])

    await svc.upload(accOnly, [], 1, 2, null, 1, 'separate', { revs: [], baseDispatchId: 7 })
    const where = inner.bom_assembly.updateMany.mock.calls[0][0].where
    expect(where.slot).toEqual({ in: ['ACC'] })
    // the save's deactivation filter, applied to the zone's ACTIVE rows, hits exactly the preview's removed marks
    const deactivated = active.filter(a => where.slot.in.includes(a.slot)).map(a => a.assembly_mark)
    expect(deactivated).toEqual(previewRemoved)
  })
})

describe('BomUploadService — getLatestRevision', () => {
  it('returns null when no dispatch exists for the zone/sub-zone', async () => {
    const prisma = { bom_dispatch: { findFirst: jest.fn().mockResolvedValue(null) } }
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    const result = await svc.getLatestRevision(1, 2, null)
    expect(result).toEqual({ revision: null })
  })

  it('returns the max revision for that exact zone/sub-zone scope', async () => {
    const prisma = { bom_dispatch: { findFirst: jest.fn().mockResolvedValue({ revision: 5 }) } }
    const svc = new BomUploadService(prisma as any, makeStorage() as any, makeParser() as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    const result = await svc.getLatestRevision(1, 2, null)
    expect(result).toEqual({ revision: 5 })
    expect(prisma.bom_dispatch.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { project_id: 1, zone_id: 2, sub_zone_id: null },
      orderBy: { revision: 'desc' },
    }))
  })
})

describe('BomUploadService — contractNo threading (parseAllFiles)', () => {
  it('derives contractNo from the Assembly List file and passes it to Part List / Assembly Part List parsing', async () => {
    const parser = {
      peekContractNo: jest.fn().mockReturnValue('0X221'),
      parse: jest.fn().mockImplementation((_buf: Buffer, docType: string) => {
        if (docType === 'ASSEMBLY_LIST') return { docType, assemblies: [{ assembly_mark: 'S1-CO1' }], parts: [], assemblyParts: [] }
        if (docType === 'PART_LIST') return { docType, assemblies: [], parts: [{ part_mark: 'S1-CO1' }], assemblyParts: [] }
        return { docType, assemblies: [], parts: [], assemblyParts: [{ assembly_mark: 'S1-CO1', part_mark: 'S1-CO1', qty: 1, sequence: 1 }] }
      }),
    }
    const prisma = makePrisma()
    const svc = new BomUploadService(prisma as any, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)

    const asmListFile = makeFileInput({ docType: 'ASSEMBLY_LIST' })
    await svc.preview([
      asmListFile,
      makeFileInput({ docType: 'PART_LIST', originalname: 'part_list.xlsx' }),
      makeFileInput({ docType: 'ASSEMBLY_PART_LIST', originalname: 'assembly_part_list.xlsx' }),
    ], [], 'combined', { projectId: 1, zoneId: 1, subZoneId: null }).catch(() => undefined) // only the parse calls matter here

    expect(parser.peekContractNo).toHaveBeenCalledTimes(1)
    expect(parser.peekContractNo).toHaveBeenCalledWith(asmListFile.buffer)
    // every parse() call — including the Assembly List's own — receives the
    // contractNo peeked from the Assembly List, not a per-file re-extraction
    for (const call of parser.parse.mock.calls) {
      expect(call[2]).toBe('0X221')
    }
  })

  it('derives contractNo per MAIN/ACC group independently in separate mode', async () => {
    const parser = {
      peekContractNo: jest.fn().mockImplementation((buf: Buffer) => (buf.toString() === 'main-asm-list' ? 'MAIN-NO' : 'ACC-NO')),
      parse: jest.fn().mockReturnValue({ docType: 'ASSEMBLY_LIST', assemblies: [], parts: [], assemblyParts: [] }),
    }
    const prisma = makePrisma()
    const svc = new BomUploadService(prisma as any, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)

    await svc.preview(
      [
        makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST', buffer: Buffer.from('main-asm-list') }),
        makeFileInput({ docType: 'MAIN_PART_LIST', originalname: 'main_part_list.xlsx', buffer: Buffer.from('main-part-list') }),
        makeFileInput({ docType: 'ACC_ASSEMBLY_LIST', originalname: 'acc_assembly_list.xlsx', buffer: Buffer.from('acc-asm-list') }),
        makeFileInput({ docType: 'ACC_PART_LIST', originalname: 'acc_part_list.xlsx', buffer: Buffer.from('acc-part-list') }),
      ],
      [], 'separate', { projectId: 1, zoneId: 1, subZoneId: null },
    ).catch(() => undefined)

    const contractNoFor = (docType: string) =>
      parser.parse.mock.calls.find((c: unknown[]) => c[1] === docType)?.[2]
    expect(contractNoFor('MAIN_PART_LIST')).toBe('MAIN-NO')
    expect(contractNoFor('ACC_PART_LIST')).toBe('ACC-NO')
  })

  it('falls back to per-file self-extraction (undefined override) when no Assembly List file is present', async () => {
    const parser = {
      peekContractNo: jest.fn(),
      parse: jest.fn().mockReturnValue({ docType: 'PART_LIST', assemblies: [], parts: [], assemblyParts: [] }),
    }
    const prisma = makePrisma()
    const svc = new BomUploadService(prisma as any, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)

    await svc.preview([makeFileInput({ docType: 'PART_LIST' })], [], 'combined', { projectId: 1, zoneId: 1, subZoneId: null }).catch(() => undefined)

    expect(parser.peekContractNo).not.toHaveBeenCalled()
    expect(parser.parse.mock.calls[0][2]).toBeUndefined()
  })
})

// ── Slot-scoped status supersession (write path) ────────────────────────────
// Unlike buildInnerPrisma() (a fresh in-memory tx per upload() call), these
// tests need bom_assembly/bom_part rows to persist ACROSS multiple upload()
// calls so a second upload's deactivation step can see — and correctly scope
// around — rows a first upload created. $transaction always hands the
// callback the SAME tx object, backed by arrays living in the closure below,
// so state survives from one svc.upload() call to the next.
function makePersistentPrisma() {
  let dispatchIdSeq = 1
  let assemblyIdSeq = 1
  let partIdSeq = 1
  const dispatches: any[] = []
  const assemblies: any[] = []
  const parts: any[] = []

  const dispatchMatches = (d: any, where: any) =>
    (where.project_id === undefined || d.project_id === where.project_id) &&
    (where.zone_id === undefined || d.zone_id === where.zone_id) &&
    (!('sub_zone_id' in where) || d.sub_zone_id === where.sub_zone_id) &&
    (where.source === undefined || d.source === where.source) &&
    (where.revision?.gte === undefined || d.revision >= where.revision.gte)

  const updateManyFor = (rows: any[]) => jest.fn(({ where, data }: any) => {
    let count = 0
    for (const row of rows) {
      if (where.status !== undefined && row.status !== where.status) continue
      if (where.dispatch) {
        const d = dispatches.find(x => x.id === row.dispatch_id)
        if (!d || !dispatchMatches(d, where.dispatch)) continue
      }
      if (where.slot?.in && !where.slot.in.includes(row.slot)) continue
      if (where.assembly_mark?.in && !where.assembly_mark.in.includes(row.assembly_mark)) continue
      if (where.part_mark?.in && !where.part_mark.in.includes(row.part_mark)) continue
      Object.assign(row, data)
      count++
    }
    return Promise.resolve({ count })
  })

  const tx = {
    bom_dispatch: {
      findFirst: jest.fn(({ where }: any) => {
        const matches = dispatches.filter(d => dispatchMatches(d, where))
        if (!matches.length) return Promise.resolve(null)
        const latest = matches.reduce((a, b) => (b.revision > a.revision ? b : a))
        return Promise.resolve({ revision: latest.revision })
      }),
      create: jest.fn(({ data }: any) => {
        const row = { id: dispatchIdSeq++, revision: 1, ...data }
        dispatches.push(row)
        return Promise.resolve(row)
      }),
      update: jest.fn(({ where, data }: any) => {
        const row = dispatches.find(d => d.id === where.id)
        Object.assign(row, data)
        return Promise.resolve(row)
      }),
    },
    bom_doc_revision: { create: jest.fn().mockResolvedValue({ id: 1 }) },
    bom_assembly: {
      createManyAndReturn: jest.fn(({ data }: any) => {
        const rows = (data as any[]).map(d => ({ id: assemblyIdSeq++, status: 'ACTIVE', ...d }))
        assemblies.push(...rows)
        return Promise.resolve(rows)
      }),
      updateMany: updateManyFor(assemblies),
    },
    bom_part: {
      createManyAndReturn: jest.fn(({ data }: any) => {
        const rows = (data as any[]).map(d => ({ id: partIdSeq++, status: 'ACTIVE', ...d }))
        parts.push(...rows)
        return Promise.resolve(rows)
      }),
      updateMany: updateManyFor(parts),
      findMany: jest.fn().mockResolvedValue([]), // the NC check inside the transaction
    },
    bom_assembly_part: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
  }

  const prisma = {
    $transaction: jest.fn(async (cb: any) => cb(tx)),
    bom_dispatch: {
      findUnique: jest.fn().mockResolvedValue(makeDetailRow()),
      // Always null → short-circuits carryForwardPaintConfig (a different
      // concern from this suite; exercised elsewhere).
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn(({ select }: any = {}) =>
        select?.revision
          ? Promise.resolve([{ id: 1, revision: 1 }])
          : Promise.resolve([{ id: 1, doc_revisions: [{ doc_type: 'ASSEMBLY_LIST' }] }]),
      ),
    },
    bom_doc_revision: { findMany: jest.fn().mockResolvedValue([]) },
    bom_assembly: { findMany: jest.fn().mockResolvedValue([]) },
    bom_part: { findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) },
    bom_mark_rename: { findMany: jest.fn().mockResolvedValue([]) },
    ...zoneMocks(),
  }

  return { prisma, assemblies, parts, dispatches }
}

// Parser stub whose parse() branches purely on docType — same convention as
// the rest of this file's separate-mode tests.
function makeBranchingParser(byDocType: Record<string, Partial<ParsedBomFile>>) {
  return {
    peekContractNo: jest.fn().mockReturnValue(''),
    parse: jest.fn().mockImplementation((_buf: Buffer, docType: string) => ({
      docType,
      assemblies: [],
      parts: [],
      assemblyParts: [],
      ...byDocType[docType],
    })),
  }
}

describe('BomUploadService — slot-scoped status supersession (write path)', () => {
  it('combined-mode re-upload: dropped marks flip INACTIVE, restated marks keep an INACTIVE+ACTIVE pair, new marks are ACTIVE — all with slot=null', async () => {
    const store = makePersistentPrisma()
    const storage = makeStorage()
    const matching = makeMatching()

    const parserA = makeBranchingParser({
      ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'X' }, { assembly_mark: 'Y' }] },
    })
    const svcA = new BomUploadService(store.prisma as any, storage as any, parserA as any, matching as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES)
    await svcA.upload([makeFileInput({ docType: 'ASSEMBLY_LIST' })], [], 1, 2, null, 1)

    const parserB = makeBranchingParser({
      ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'Y' }, { assembly_mark: 'Z' }] },
    })
    const svcB = new BomUploadService(store.prisma as any, storage as any, parserB as any, matching as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES)
    await svcB.upload([makeFileInput({ docType: 'ASSEMBLY_LIST' })], [], 1, 2, null, 1)

    const byMark = (mark: string) => store.assemblies.filter(a => a.assembly_mark === mark)

    expect(byMark('X')).toHaveLength(1)
    expect(byMark('X')[0].status).toBe('INACTIVE')
    expect(byMark('X')[0].slot).toBeNull()

    const ys = byMark('Y')
    expect(ys).toHaveLength(2)
    expect(ys.filter(r => r.status === 'INACTIVE')).toHaveLength(1)
    expect(ys.filter(r => r.status === 'ACTIVE')).toHaveLength(1)
    expect(ys.every(r => r.slot === null)).toBe(true)

    expect(byMark('Z')).toHaveLength(1)
    expect(byMark('Z')[0].status).toBe('ACTIVE')
    expect(byMark('Z')[0].slot).toBeNull()
  })

  // 2026-11-25 (was: every pre-shop row, slot null): pre-shop rows carry their slot now,
  // so a MAIN-only Full shop closes only the MAIN pre-shop rows.
  it('separate-mode real upload supersedes only the uploaded slot of the zone\'s BOM-page pre-shop', async () => {
    const store = makePersistentPrisma()
    store.dispatches.push({ id: 900, project_id: 1, zone_id: 2, sub_zone_id: null, source: 'PRE_SHOP', revision: 1 })
    store.assemblies.push({ id: 901, dispatch_id: 900, assembly_mark: 'C-01', status: 'ACTIVE', slot: 'MAIN' })
    store.assemblies.push({ id: 903, dispatch_id: 900, assembly_mark: 'X1', status: 'ACTIVE', slot: 'ACC' })
    store.parts.push({ id: 902, dispatch_id: 900, part_mark: 'P101', status: 'ACTIVE', slot: 'MAIN' })
    const parser = makeBranchingParser({ MAIN_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'X' }] } })
    const svc = new BomUploadService(store.prisma as any, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES)
    await svc.upload([makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST' })], [], 1, 2, null, 1, 'separate')
    expect(store.assemblies.find(a => a.id === 901)!.status).toBe('INACTIVE')
    expect(store.assemblies.find(a => a.id === 903)!.status).toBe('ACTIVE')
  })

  it('separate-mode Acc-only upload never touches Main-slot rows (the production bug this plan fixes)', async () => {
    const store = makePersistentPrisma()
    const storage = makeStorage()
    const matching = makeMatching()

    // Upload A — "both": Main marks X/Y + Acc marks P/Q in one submission.
    const parserA = makeBranchingParser({
      MAIN_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'X' }, { assembly_mark: 'Y' }] },
      ACC_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'P' }, { assembly_mark: 'Q' }] },
    })
    const svcA = new BomUploadService(store.prisma as any, storage as any, parserA as any, matching as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES)
    await svcA.upload(
      [
        makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST' }),
        makeFileInput({ docType: 'ACC_ASSEMBLY_LIST', originalname: 'acc_assembly_list.xlsx' }),
      ],
      [], 1, 2, null, 1, 'separate',
    )

    // Upload B — Acc-only: mark P only (Q is dropped, X/Y aren't restated at all).
    const parserB = makeBranchingParser({
      ACC_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'P' }] },
    })
    const svcB = new BomUploadService(store.prisma as any, storage as any, parserB as any, matching as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES)
    await svcB.upload(
      [makeFileInput({ docType: 'ACC_ASSEMBLY_LIST', originalname: 'acc_assembly_list_2.xlsx' })],
      [], 1, 2, null, 1, 'separate',
    )

    const byMark = (mark: string) => store.assemblies.filter(a => a.assembly_mark === mark)

    // Main-slot rows: completely untouched by the Acc-only upload.
    expect(byMark('X')).toHaveLength(1)
    expect(byMark('X')[0].status).toBe('ACTIVE')
    expect(byMark('X')[0].slot).toBe('MAIN')
    expect(byMark('Y')).toHaveLength(1)
    expect(byMark('Y')[0].status).toBe('ACTIVE')
    expect(byMark('Y')[0].slot).toBe('MAIN')

    // Acc-slot rows: P restated (old row superseded, fresh row active); Q dropped (superseded, nothing new).
    const ps = byMark('P')
    expect(ps).toHaveLength(2)
    expect(ps.filter(r => r.status === 'INACTIVE')).toHaveLength(1)
    expect(ps.filter(r => r.status === 'ACTIVE')).toHaveLength(1)
    expect(ps.every(r => r.slot === 'ACC')).toBe(true)

    expect(byMark('Q')).toHaveLength(1)
    expect(byMark('Q')[0].status).toBe('INACTIVE')
    expect(byMark('Q')[0].slot).toBe('ACC')
  })

  // One Part List = shared by MAIN and ACC; two = each its own (2026-11-23, Tao)
  it('separate mode, one Part List: shared by both slots — parts take the slot of the assemblies using them, and both slots\' old parts are superseded', async () => {
    const store = makePersistentPrisma()
    const storage = makeStorage()
    const matching = makeMatching()
    // Upload A: each slot its own Part List
    const parserA = makeBranchingParser({
      MAIN_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'M1' }] },
      ACC_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'A1' }] },
      MAIN_PART_LIST: { parts: [{ part_mark: 'MP1' }] },
      ACC_PART_LIST: { parts: [{ part_mark: 'AP1' }] },
    })
    await new BomUploadService(store.prisma as any, storage as any, parserA as any, matching as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES).upload([
      makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST' }),
      makeFileInput({ docType: 'ACC_ASSEMBLY_LIST', originalname: 'acc_assembly_list.xlsx' }),
      makeFileInput({ docType: 'MAIN_PART_LIST', originalname: 'main_part_list.xlsx' }),
      makeFileInput({ docType: 'ACC_PART_LIST', originalname: 'acc_part_list.xlsx' }),
    ], [], 1, 2, null, 1, 'separate')

    // Upload B: both slots, ONE Part List (in the MAIN box)
    const parserB = makeBranchingParser({
      MAIN_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'M1' }] },
      ACC_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'A1' }] },
      MAIN_ASSEMBLY_PART_LIST: { assemblyParts: [{ assembly_mark: 'M1', part_mark: 'MP1', qty: 1 }, { assembly_mark: 'M1', part_mark: 'SH', qty: 1 }] as any },
      ACC_ASSEMBLY_PART_LIST: { assemblyParts: [{ assembly_mark: 'A1', part_mark: 'AP2', qty: 1 }, { assembly_mark: 'A1', part_mark: 'SH', qty: 1 }] as any },
      MAIN_PART_LIST: { parts: [{ part_mark: 'MP1' }, { part_mark: 'AP2' }, { part_mark: 'SH' }] },
    })
    await new BomUploadService(store.prisma as any, storage as any, parserB as any, matching as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES).upload([
      makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST', originalname: 'main_al_2.xlsx' }),
      makeFileInput({ docType: 'ACC_ASSEMBLY_LIST', originalname: 'acc_al_2.xlsx' }),
      makeFileInput({ docType: 'MAIN_ASSEMBLY_PART_LIST', originalname: 'main_apl_2.xlsx' }),
      makeFileInput({ docType: 'ACC_ASSEMBLY_PART_LIST', originalname: 'acc_apl_2.xlsx' }),
      makeFileInput({ docType: 'MAIN_PART_LIST', originalname: 'main_pl_2.xlsx' }),
    ], [], 1, 2, null, 1, 'separate')

    const active = (mark: string) => store.parts.find(p => p.part_mark === mark && p.status === 'ACTIVE')
    expect(active('MP1')?.slot).toBe('MAIN')   // used by MAIN only
    expect(active('AP2')?.slot).toBe('ACC')    // used by ACC only — though the file sat in the MAIN box
    expect(active('SH')?.slot).toBe('MAIN')    // used by both → the box it was dropped in
    expect(active('AP1')).toBeUndefined()      // ACC's old part: superseded by the shared list
  })

  it('separate mode, two Part Lists: each slot keeps its own (no sharing)', async () => {
    const store = makePersistentPrisma()
    const parser = makeBranchingParser({
      MAIN_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'M1' }] },
      ACC_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'A1' }] },
      MAIN_ASSEMBLY_PART_LIST: { assemblyParts: [{ assembly_mark: 'M1', part_mark: 'AP9', qty: 1 }] as any },
      MAIN_PART_LIST: { parts: [{ part_mark: 'AP9' }] },
      ACC_PART_LIST: { parts: [{ part_mark: 'AC1' }] },
    })
    await new BomUploadService(store.prisma as any, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES).upload([
      makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST' }),
      makeFileInput({ docType: 'ACC_ASSEMBLY_LIST', originalname: 'acc_assembly_list.xlsx' }),
      makeFileInput({ docType: 'MAIN_ASSEMBLY_PART_LIST', originalname: 'main_apl.xlsx' }),
      makeFileInput({ docType: 'MAIN_PART_LIST', originalname: 'main_part_list.xlsx' }),
      makeFileInput({ docType: 'ACC_PART_LIST', originalname: 'acc_part_list.xlsx' }),
    ], [], 1, 2, null, 1, 'separate')
    expect(store.parts.find(p => p.part_mark === 'AP9')?.slot).toBe('MAIN')
    expect(store.parts.find(p => p.part_mark === 'AC1')?.slot).toBe('ACC')
  })

  it('separate-mode Main+Acc submitted together: both slots stamped correctly on assemblies AND parts in one transaction', async () => {
    const store = makePersistentPrisma()
    const storage = makeStorage()
    const matching = makeMatching()

    const parser = makeBranchingParser({
      MAIN_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'M1' }] },
      ACC_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'A1' }] },
      MAIN_PART_LIST: { parts: [{ part_mark: 'MP1' }] },
      ACC_PART_LIST: { parts: [{ part_mark: 'AP1' }] },
    })
    const svc = new BomUploadService(store.prisma as any, storage as any, parser as any, matching as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES)
    await svc.upload(
      [
        makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST' }),
        makeFileInput({ docType: 'ACC_ASSEMBLY_LIST', originalname: 'acc_assembly_list.xlsx' }),
        makeFileInput({ docType: 'MAIN_PART_LIST', originalname: 'main_part_list.xlsx' }),
        makeFileInput({ docType: 'ACC_PART_LIST', originalname: 'acc_part_list.xlsx' }),
      ],
      [], 1, 2, null, 1, 'separate',
    )

    const asmByMark = (mark: string) => store.assemblies.find(a => a.assembly_mark === mark)
    const partByMark = (mark: string) => store.parts.find(p => p.part_mark === mark)

    expect(asmByMark('M1')?.slot).toBe('MAIN')
    expect(asmByMark('M1')?.status).toBe('ACTIVE')
    expect(asmByMark('A1')?.slot).toBe('ACC')
    expect(asmByMark('A1')?.status).toBe('ACTIVE')
    expect(partByMark('MP1')?.slot).toBe('MAIN')
    expect(partByMark('MP1')?.status).toBe('ACTIVE')
    expect(partByMark('AP1')?.slot).toBe('ACC')
    expect(partByMark('AP1')?.status).toBe('ACTIVE')
  })

  it('an assembly-only re-upload (no Part List this round) leaves existing ACTIVE part rows untouched', async () => {
    const store = makePersistentPrisma()
    const storage = makeStorage()
    const matching = makeMatching()

    const parserA = makeBranchingParser({
      ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'X' }] },
      PART_LIST: { parts: [{ part_mark: 'P1' }] }, // no profile → no NC file required
    })
    const svcA = new BomUploadService(store.prisma as any, storage as any, parserA as any, matching as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES)
    await svcA.upload(
      [makeFileInput({ docType: 'ASSEMBLY_LIST' }), makeFileInput({ docType: 'PART_LIST', originalname: 'part_list.xlsx' })],
      [], 1, 2, null, 1,
    )

    // Upload B: assembly list only — no PART_LIST file at all this round.
    const parserB = makeBranchingParser({
      ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'Y' }] },
    })
    const svcB = new BomUploadService(store.prisma as any, storage as any, parserB as any, matching as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES)
    await svcB.upload([makeFileInput({ docType: 'ASSEMBLY_LIST' })], [], 1, 2, null, 1)

    expect(store.assemblies.find(a => a.assembly_mark === 'X')?.status).toBe('INACTIVE')
    expect(store.assemblies.find(a => a.assembly_mark === 'Y')?.status).toBe('ACTIVE')
    // The part row from upload A must survive untouched — upload B carried no
    // part rows, so dedupedParts.length was 0 and the part-side deactivation
    // block must have been skipped entirely.
    expect(store.parts).toHaveLength(1)
    expect(store.parts[0].part_mark).toBe('P1')
    expect(store.parts[0].status).toBe('ACTIVE')
  })

  it('a part-only re-upload (no Assembly List this round) leaves existing ACTIVE assembly rows untouched', async () => {
    const store = makePersistentPrisma()
    const storage = makeStorage()
    const matching = makeMatching()

    const parserA = makeBranchingParser({
      ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'X' }] },
      PART_LIST: { parts: [{ part_mark: 'P1' }] },
    })
    const svcA = new BomUploadService(store.prisma as any, storage as any, parserA as any, matching as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES)
    await svcA.upload(
      [makeFileInput({ docType: 'ASSEMBLY_LIST' }), makeFileInput({ docType: 'PART_LIST', originalname: 'part_list.xlsx' })],
      [], 1, 2, null, 1,
    )

    // Upload B: part list only — no ASSEMBLY_LIST file at all this round.
    const parserB = makeBranchingParser({
      PART_LIST: { parts: [{ part_mark: 'P2' }] },
    })
    const svcB = new BomUploadService(store.prisma as any, storage as any, parserB as any, matching as any, makeDiffService(store.prisma) as any, NO_SYNC, NO_RENAMES)
    await svcB.upload([makeFileInput({ docType: 'PART_LIST' })], [], 1, 2, null, 1)

    // Assembly row from upload A must survive untouched — upload B carried no
    // assembly rows, so the assembly-side deactivation block must have been
    // skipped entirely.
    expect(store.assemblies).toHaveLength(1)
    expect(store.assemblies[0].assembly_mark).toBe('X')
    expect(store.assemblies[0].status).toBe('ACTIVE')

    expect(store.parts.find(p => p.part_mark === 'P1')?.status).toBe('INACTIVE')
    expect(store.parts.find(p => p.part_mark === 'P2')?.status).toBe('ACTIVE')
  })
})

describe('BomUploadService — carryForwardProgress with a placeholder dispatch', () => {
  function makeService(prismaOverrides: Record<string, unknown>) {
    const prisma = {
      bom_dispatch: { findFirst: jest.fn().mockResolvedValue(null) }, // no prior REAL dispatch for this zone
      bom_assembly_phase_date: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn().mockResolvedValue({ count: 0 }) },
      bom_assembly: { updateMany: jest.fn().mockResolvedValue({ count: 0 }), findMany: jest.fn().mockResolvedValue([]) },
      ...prismaOverrides,
    } as any
    // Stage rows mirror each fixture's `cut` as stage 1 (pct) and `kg` as stage 3 (kg).
    prisma.bom_assembly_stage_progress = {
      findMany: jest.fn(async (q: any) => (await prisma.bom_assembly_phase_date.findMany(q)).flatMap((r: any) => [
        ...(Number(r.cut) > 0 ? [{ stage_id: 1, pct: r.cut, pcs: null, kg: null, status_value: null, write_uid: r.write_uid, assembly: r.assembly }] : []),
        ...(r.kg != null ? [{ stage_id: 3, pct: 0, pcs: null, kg: r.kg, status_value: null, write_uid: r.write_uid, assembly: r.assembly }] : []),
      ])),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    }
    const storage = {} as any
    const parser = {} as any
    const matching = {} as any
    const diffService = {} as any
    return { service: new BomUploadService(prisma as any, storage, parser, matching, diffService, NO_SYNC, NO_RENAMES), prisma }
  }
  // [new assembly id, stage-1 pct] for every stage value carried
  const carried = (prisma: any) => (prisma.bom_assembly_stage_progress.createMany.mock.calls[0]?.[0].data ?? []).map((d: any) => [d.assembly_id, d.pct])

  // A phase-date row (Fabrication phase 1) plus the stage values the adapter above derives from `cut` / `kg`.
  function progressRow(assembly: { id: number; dispatch_id: number; assembly_mark: string; status?: string }, cut = 80, kg: number | null = null) {
    return { phase_id: 1, plan_date: new Date('2026-12-01T00:00:00Z'), actual_date: null, write_uid: 7, cut, kg, assembly }
  }

  it('copies progress from matched placeholder-dispatch assemblies into the new real rows, then deactivates the matched placeholder rows', async () => {
    let dispatchFindFirstCall = 0
    const { service, prisma } = makeService({
      bom_dispatch: {
        findFirst: jest.fn(() => {
          dispatchFindFirstCall++
          // 1st call inside carryForwardProgress = "previous real dispatch of this zone" → none
          // 2nd call = "this project's placeholder dispatch" → found
          return Promise.resolve(dispatchFindFirstCall === 1 ? null : { id: 800 })
        }),
      },
      bom_assembly_phase_date: {
        findMany: jest.fn().mockResolvedValue([
          // dispatch_id: 800 matches the mocked placeholder dispatch's id
          // below — only used for the progress-copy source here; which
          // assemblies get deactivated is now decided by the bom_assembly
          // query below, not by this row's presence. status: 'ACTIVE'
          // because this placeholder assembly hasn't been reconciled yet
          // (that happens later in this same call) — see the
          // "excludes a stale reconciled placeholder row" test below for the
          // INACTIVE case.
          progressRow({ id: 501, dispatch_id: 800, assembly_mark: 'WH-CO-001', status: 'ACTIVE' }, 80),
        ]),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      bom_assembly: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        // ACTIVE assemblies currently on the placeholder dispatch — this is
        // what the implementation now scans (by mark) to decide what to
        // deactivate, independent of whether they had progress.
        findMany: jest.fn().mockResolvedValue([{ id: 501, assembly_mark: 'WH-CO-001' }]),
      },
    })

    const assemblyIdByMark = new Map([['WH-CO-001', 999]]) // the brand-new real bom_assembly id from this upload
    await (service as any).carryForwardProgress(1234, 1, 10, null, assemblyIdByMark)

    expect(prisma.bom_assembly_phase_date.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ assembly_id: 999, phase_id: 1, plan_date: new Date('2026-12-01T00:00:00Z'), write_uid: 7 })],
      skipDuplicates: true,
    }))
    expect(carried(prisma)).toEqual([[999, 80]])
    // Matched placeholder assembly (id 501) flips INACTIVE — unmatched ones must not.
    expect(prisma.bom_assembly.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [501] } },
      data: { status: 'INACTIVE' },
    })
  })

  it('deactivates a matched placeholder assembly even when it has NO bom_assembly_phase_date row (never touched by a user)', async () => {
    let dispatchFindFirstCall = 0
    const { service, prisma } = makeService({
      bom_dispatch: {
        findFirst: jest.fn(() => {
          dispatchFindFirstCall++
          return Promise.resolve(dispatchFindFirstCall === 1 ? null : { id: 800 })
        }),
      },
      // No progress rows at all — the placeholder assembly was never
      // touched by a user, so it has zero bom_assembly_phase_date rows.
      bom_assembly_phase_date: {
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      bom_assembly: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([{ id: 502, assembly_mark: 'WH-CO-003' }]),
      },
    })

    const assemblyIdByMark = new Map([['WH-CO-003', 1000]])
    await (service as any).carryForwardProgress(1234, 1, 10, null, assemblyIdByMark)

    // No progress to carry forward — createMany must not be called with rows.
    expect(prisma.bom_assembly_phase_date.createMany).not.toHaveBeenCalled()
    // But the matched placeholder assembly must still be deactivated.
    expect(prisma.bom_assembly.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [502] } },
      data: { status: 'INACTIVE' },
    })
  })

  // Final review fix (2026-11-25): after a MAIN-only Full shop the ACC pre-shop stays in use, so progress typed on it
  // must reach the ACC Full shop — the previous dispatch (the MAIN Full shop) doesn't have those marks.
  it('also carries progress from the latest BOM-page pre-shop, the previous Full shop winning on the same mark', async () => {
    const calls: any[] = []
    const { service, prisma } = makeService({
      bom_dispatch: {
        findFirst: jest.fn((q: any) => {
          calls.push(q.where)
          if (q.where.source === 'BIM_PLACEHOLDER') return Promise.resolve(null)
          if (q.where.source === 'PRE_SHOP') return Promise.resolve({ id: 113 })
          return Promise.resolve({ id: 114 }) // previous dispatch = the MAIN Full shop
        }),
      },
      bom_assembly_phase_date: {
        findMany: jest.fn().mockResolvedValue([
          progressRow({ id: 1, dispatch_id: 113, assembly_mark: 'ESB-FB1', status: 'ACTIVE' }, 40),
          progressRow({ id: 2, dispatch_id: 113, assembly_mark: 'ESB-RF1', status: 'INACTIVE' }, 10),
          progressRow({ id: 3, dispatch_id: 114, assembly_mark: 'ESB-RF1', status: 'INACTIVE' }, 90),
        ]),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
    })
    await (service as any).carryForwardProgress(1234, 1, 10, null, new Map([['ESB-FB1', 900], ['ESB-RF1', 901]]))
    expect(calls.find(w => w.source === 'PRE_SHOP')).toMatchObject({ zone_id: 10, revision: { gte: 1 }, status: { not: 'error' } })
    expect(prisma.bom_assembly_phase_date.findMany.mock.calls[0][0].where.assembly.dispatch_id.in).toEqual(expect.arrayContaining([113, 114]))
    // one source per mark: the previous Full shop wins ESB-RF1, the pre-shop is the only one with ESB-FB1
    expect(carried(prisma).sort()).toEqual([[900, 40], [901, 90]])
  })

  it('does nothing extra when the project has no placeholder dispatch', async () => {
    const { service, prisma } = makeService({})
    const assemblyIdByMark = new Map([['WH-CO-001', 999]])
    await (service as any).carryForwardProgress(1234, 1, 10, null, assemblyIdByMark)
    expect(prisma.bom_assembly.updateMany).not.toHaveBeenCalled()
  })

  it('backward compatibility: with only a prior REAL dispatch (no placeholder), carries progress forward exactly like the old single-source behavior and never touches bom_assembly', async () => {
    let dispatchFindFirstCall = 0
    const { service, prisma } = makeService({
      bom_dispatch: {
        findFirst: jest.fn(() => {
          dispatchFindFirstCall++
          // 1st call = "previous real dispatch of this zone" → found (id 700)
          // 2nd call = "this project's placeholder dispatch" → none
          return Promise.resolve(dispatchFindFirstCall === 1 ? { id: 700 } : null)
        }),
      },
      bom_assembly_phase_date: {
        findMany: jest.fn().mockResolvedValue([
          progressRow({ id: 601, dispatch_id: 700, assembly_mark: 'WH-CO-002' }, 55),
        ]),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    })

    const assemblyIdByMark = new Map([['WH-CO-002', 1001]])
    await (service as any).carryForwardProgress(1234, 1, 10, null, assemblyIdByMark)

    expect(carried(prisma)).toEqual([[1001, 55]])
    // No placeholder in play at all — neither the new lookup nor the
    // deactivation call should ever fire.
    expect(prisma.bom_assembly.findMany).not.toHaveBeenCalled()
    expect(prisma.bom_assembly.updateMany).not.toHaveBeenCalled()
  })

  it('with both a prior REAL dispatch and a placeholder matched in the same run, carries progress from both sources but only deactivates the placeholder-sourced assembly', async () => {
    let dispatchFindFirstCall = 0
    const { service, prisma } = makeService({
      bom_dispatch: {
        findFirst: jest.fn(() => {
          dispatchFindFirstCall++
          // 1st call = prior real dispatch (id 700), 2nd call = placeholder (id 800)
          return Promise.resolve(dispatchFindFirstCall === 1 ? { id: 700 } : { id: 800 })
        }),
      },
      bom_assembly_phase_date: {
        findMany: jest.fn().mockResolvedValue([
          // prev-sourced: a real assembly from the prior real dispatch.
          progressRow({ id: 601, dispatch_id: 700, assembly_mark: 'WH-CO-002' }, 55),
          // placeholder-sourced: same shape as the first test above — ACTIVE
          // because it hasn't been reconciled yet.
          progressRow({ id: 501, dispatch_id: 800, assembly_mark: 'WH-CO-001', status: 'ACTIVE' }, 80),
        ]),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      bom_assembly: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        // Only the placeholder dispatch's ACTIVE assemblies come back here —
        // the prev-sourced assembly (601) belongs to the real dispatch 700,
        // not the placeholder dispatch, so it must never appear in this list.
        findMany: jest.fn().mockResolvedValue([{ id: 501, assembly_mark: 'WH-CO-001' }]),
      },
    })

    const assemblyIdByMark = new Map([
      ['WH-CO-002', 1001],
      ['WH-CO-001', 999],
    ])
    await (service as any).carryForwardProgress(1234, 1, 10, null, assemblyIdByMark)

    // Progress carries forward from BOTH sources.
    expect(carried(prisma).sort()).toEqual([[1001, 55], [999, 80]])
    expect((prisma.bom_assembly_phase_date.createMany as jest.Mock).mock.calls[0][0].data).toHaveLength(2)
    // Only the placeholder-sourced assembly (501) is deactivated — the
    // prev-sourced real assembly (601) must be absent from this list.
    expect(prisma.bom_assembly.updateMany).toHaveBeenCalledWith({
      where: { id: { in: [501] } },
      data: { status: 'INACTIVE' },
    })
  })

  it('Finding 1 regression: excludes a stale, already-reconciled INACTIVE placeholder progress row that collides on the SAME mark as current real (prev) progress, keeping the real value', async () => {
    let dispatchFindFirstCall = 0
    const { service, prisma } = makeService({
      bom_dispatch: {
        findFirst: jest.fn(() => {
          dispatchFindFirstCall++
          // 1st call = prior real dispatch (id 700), 2nd call = placeholder (id 800)
          return Promise.resolve(dispatchFindFirstCall === 1 ? { id: 700 } : { id: 800 })
        }),
      },
      bom_assembly_phase_date: {
        findMany: jest.fn().mockResolvedValue([
          // Current real progress for this mark — assembly is INACTIVE
          // because it was deactivated earlier in THIS same upload
          // transaction (the legitimate "prev" case, must be kept).
          progressRow({ id: 601, dispatch_id: 700, assembly_mark: 'WH-CO-001', status: 'INACTIVE' }, 90),
          // Stale placeholder progress for the SAME mark — reconciled by an
          // EARLIER upload (assembly already INACTIVE from that prior
          // reconciliation, long before this upload ran). Must be excluded.
          progressRow({ id: 501, dispatch_id: 800, assembly_mark: 'WH-CO-001', status: 'INACTIVE' }, 20),
        ]),
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      bom_assembly: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        // Placeholder dispatch has no ACTIVE assemblies left for this mark —
        // it was already reconciled by an earlier upload.
        findMany: jest.fn().mockResolvedValue([]),
      },
    })

    const assemblyIdByMark = new Map([['WH-CO-001', 999]])
    await (service as any).carryForwardProgress(1234, 1, 10, null, assemblyIdByMark)

    expect(carried(prisma)).toEqual([[999, 90]]) // prev/real value, not the stale placeholder's 20
  })

  it('Finding 1 regression: still includes a placeholder-sourced row when its assembly is still ACTIVE (not yet reconciled) — does not regress the existing dual-source case', async () => {
    let dispatchFindFirstCall = 0
    const { service, prisma } = makeService({
      bom_dispatch: {
        findFirst: jest.fn(() => {
          dispatchFindFirstCall++
          return Promise.resolve(dispatchFindFirstCall === 1 ? { id: 700 } : { id: 800 })
        }),
      },
      bom_assembly_phase_date: {
        findMany: jest.fn().mockResolvedValue([
          progressRow({ id: 601, dispatch_id: 700, assembly_mark: 'WH-CO-001', status: 'INACTIVE' }, 90),
          // Same mark, placeholder-sourced, still ACTIVE (not yet reconciled) — must be included.
          progressRow({ id: 501, dispatch_id: 800, assembly_mark: 'WH-CO-001', status: 'ACTIVE' }, 20),
        ]),
        createMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      bom_assembly: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findMany: jest.fn().mockResolvedValue([{ id: 501, assembly_mark: 'WH-CO-001' }]),
      },
    })

    const assemblyIdByMark = new Map([['WH-CO-001', 999]])
    await (service as any).carryForwardProgress(1234, 1, 10, null, assemblyIdByMark)

    // the ACTIVE placeholder row is a candidate, but prev ranks first on the same mark
    expect(carried(prisma)).toEqual([[999, 90]])
    expect(prisma.bom_assembly.updateMany).toHaveBeenCalledWith({ where: { id: { in: [501] } }, data: { status: 'INACTIVE' } })
  })
})

describe('BomUploadService — carryForwardProgress carries every stage type and phase dates', () => {
  // Rows as the two tables hold them: kg (stage 11), pcs (12), status (13), and a Transportation (phase 2) date row.
  const stageRows = (asm: { id: number; dispatch_id: number; assembly_mark: string; status: string }) => [
    { stage_id: 11, pct: 0, pcs: null, kg: 9999.5, status_value: null, write_uid: 7, assembly: asm },
    { stage_id: 12, pct: 0, pcs: 3, kg: null, status_value: null, write_uid: 7, assembly: asm },
    { stage_id: 13, pct: 0, pcs: null, kg: null, status_value: 'B', write_uid: 7, assembly: asm },
  ]
  const dateRow = (asm: { id: number; dispatch_id: number; assembly_mark: string; status: string }) =>
    ({ phase_id: 2, plan_date: new Date('2026-12-01T00:00:00Z'), actual_date: new Date('2026-12-05T00:00:00Z'), write_uid: 7, assembly: asm })
  const run = async (dispatchFirst: unknown, dispatchSecond: unknown, asm: { id: number; dispatch_id: number; assembly_mark: string; status: string }, mark: string, newId: number) => {
    let call = 0
    const prisma: any = {
      bom_dispatch: { findFirst: jest.fn(() => Promise.resolve(++call === 1 ? dispatchFirst : call === 2 ? dispatchSecond : null)) },
      bom_assembly_phase_date: { findMany: jest.fn().mockResolvedValue([dateRow(asm)]), createMany: jest.fn().mockResolvedValue({ count: 1 }) },
      bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue(stageRows(asm)), createMany: jest.fn().mockResolvedValue({ count: 3 }) },
      bom_assembly: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findMany: jest.fn().mockResolvedValue([{ id: asm.id, assembly_mark: asm.assembly_mark }]) },
    }
    const service = new BomUploadService(prisma, {} as any, {} as any, {} as any, {} as any, NO_SYNC, NO_RENAMES)
    await (service as any).carryForwardProgress(1234, 1, 10, null, new Map([[mark, newId]]))
    return prisma
  }

  it('previous version → the same mark: kg / pcs / status values and the phase dates arrive as stored (kg is not clamped to the weight)', async () => {
    const prisma = await run({ id: 700 }, null, { id: 601, dispatch_id: 700, assembly_mark: 'WH-CO-002', status: 'INACTIVE' }, 'WH-CO-002', 1001)
    expect(prisma.bom_assembly_stage_progress.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ assembly_id: 1001, stage_id: 11, kg: 9999.5 }),
      expect.objectContaining({ assembly_id: 1001, stage_id: 12, pcs: 3 }),
      expect.objectContaining({ assembly_id: 1001, stage_id: 13, status_value: 'B' }),
    ])
    expect(prisma.bom_assembly_phase_date.createMany.mock.calls[0][0].data).toEqual([
      expect.objectContaining({ assembly_id: 1001, phase_id: 2, plan_date: new Date('2026-12-01T00:00:00Z'), actual_date: new Date('2026-12-05T00:00:00Z') }),
    ])
  })

  it('placeholder mark → the real mark: the same values arrive, and the placeholder row is deactivated', async () => {
    const prisma = await run(null, { id: 800 }, { id: 501, dispatch_id: 800, assembly_mark: 'WH-CO-001', status: 'ACTIVE' }, 'WH-CO-001', 999)
    expect(prisma.bom_assembly_stage_progress.createMany.mock.calls[0][0].data.map((d: any) => [d.assembly_id, d.stage_id, d.kg ?? d.pcs ?? d.status_value])).toEqual([[999, 11, 9999.5], [999, 12, 3], [999, 13, 'B']])
    expect(prisma.bom_assembly_phase_date.createMany).toHaveBeenCalledWith(expect.objectContaining({ data: [expect.objectContaining({ assembly_id: 999, phase_id: 2 })] }))
    expect(prisma.bom_assembly.updateMany).toHaveBeenCalledWith({ where: { id: { in: [501] } }, data: { status: 'INACTIVE' } })
  })
})

// Plate weight bug (memory project_bom_plate_weight_bug, fixed 2026-10-06):
// for PL profiles the NC "weight" line is kg/m², not a per-piece weight.
describe('BomUploadService.buildDedupedParts — plate weight', () => {
  const svc = new BomUploadService({} as any, {} as any, {} as any, {} as any, {} as any, NO_SYNC, NO_RENAMES)
  const build = (parts: any[], nc: Record<string, any>) =>
    (svc as any).buildDedupedParts(parts, new Map(Object.entries(nc)))
  const ncOf = (o: Partial<Record<string, unknown>>) => ({ partMark: 'X', grade: 'HY370', qty: 1, profileBase: 'PL10', lengthMm: 358.77, weightKg: 78.5, pieceWeightKg: 7.03, ...o })

  it('PL part keeps the Part List per-piece weight, not the NC kg/m²', () => {
    const [p] = build([{ part_mark: 'A-p1', profile: 'PL10', qty: 1, weight_kg: 7.02 }], { 'A-p1': ncOf({}) })
    expect(p.weight_kg).toBe(7.02)
  })
  it('PL part without a Part List weight uses the NC contour piece weight', () => {
    const [p] = build([{ part_mark: 'A-p1', profile: 'PL10', qty: 1, weight_kg: null }], { 'A-p1': ncOf({}) })
    expect(p.weight_kg).toBe(7.03)
  })
  it('non-PL part is unchanged: NC weight wins', () => {
    const [p] = build([{ part_mark: 'A-r1', profile: 'PIPE113.5X2.4', qty: 1, weight_kg: 22 }], { 'A-r1': ncOf({ profileBase: 'PIPE113.5X2.4', weightKg: 21.94, pieceWeightKg: 21.94 }) })
    expect(p.weight_kg).toBe(21.94)
  })
})

// 2026-11-25 (Tao): the NC profile line holds only the plate thickness ("PL16"); the Part List
// has the full size ("PL16x200"). Taking NC's made a part "change" the moment its NC file arrived.
describe('BomUploadService.buildDedupedParts — profile comes from the Part List', () => {
  const svc = new BomUploadService({} as any, {} as any, {} as any, {} as any, {} as any, NO_SYNC, NO_RENAMES)
  const build = (parts: any[], nc: Record<string, any>) =>
    (svc as any).buildDedupedParts(parts, new Map(Object.entries(nc)))
  const ncOf = (o: Partial<Record<string, unknown>>) => ({ partMark: 'X', grade: 'HY370', qty: 1, profileBase: 'PL16', lengthMm: 200, weightKg: 125.6, pieceWeightKg: 3.1, ...o })

  it('keeps the Part List profile when NC has the short form', () => {
    const [p] = build([{ part_mark: 'ESB-px1', profile: 'PL16x200', qty: 1, weight_kg: 3.1 }], { 'ESB-px1': ncOf({}) })
    expect(p.profile).toBe('PL16x200')
  })
  it('uses the NC profile only when the Part List has none', () => {
    const [p] = build([{ part_mark: 'ESB-px1', profile: null, qty: 1, weight_kg: 3.1 }], { 'ESB-px1': ncOf({}) })
    expect(p.profile).toBe('PL16')
  })
  it('qty, grade and length still come from NC', () => {
    const [p] = build([{ part_mark: 'ESB-px1', profile: 'PL16x200', grade: 'SS400', qty: 2, length_mm: 199, weight_kg: 3.1 }], { 'ESB-px1': ncOf({ qty: 3 }) })
    expect([p.qty, p.grade, p.length_mm]).toEqual([3, 'HY370', 200])
  })
})

describe('ncProfileMismatches', () => {
  const nc = (profileBase: string | null) => ({ partMark: 'X', grade: null, qty: 1, profileBase, lengthMm: null, weightKg: null })
  const run = (parts: any[], m: Record<string, any>) => ncProfileMismatches(parts, new Map(Object.entries(m)))

  it('flags a plate whose Part List thickness differs from NC', () => {
    expect(run([{ part_mark: 'A-p1', profile: 'PL16x200' }], { 'A-p1': nc('PL12') })).toEqual([{ mark: 'A-p1', part_list: 'PL16x200', nc: 'PL12' }])
  })
  it('same thickness in short and full form is not a mismatch', () => {
    expect(run([{ part_mark: 'A-p1', profile: 'PL16x200' }, { part_mark: 'A-p2', profile: 'pl 10X150' }], { 'A-p1': nc('PL16'), 'A-p2': nc('PL10') })).toEqual([])
  })
  it('skips non-plates, parts without NC and parts with no profile on either side', () => {
    expect(run([
      { part_mark: 'A-r1', profile: 'PIPE113.5X2.4' }, { part_mark: 'A-p3', profile: 'PL10x100' }, { part_mark: 'A-p4', profile: null },
    ], { 'A-r1': nc('PIPE114X3'), 'A-p4': nc('PL10') })).toEqual([])
  })
  it('lists each mark once even if the Part List repeats it', () => {
    expect(run([{ part_mark: 'A-p1', profile: 'PL16x200' }, { part_mark: 'A-p1', profile: 'PL16x200' }], { 'A-p1': nc('PL12') })).toHaveLength(1)
  })
})

describe('BomUploadService.preview() — rev review', () => {
  const dnBook = (rows: unknown[][]) => {
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['No.', 'MarkNo.', 'Set', 'Rev', '', '', 'WeightKg.', 'STATUS'], ...rows]), 'D')
    return XLSX.write(wb, { type: 'buffer', bookType: 'xls' }) as Buffer
  }
  const parserBy = (byType: Record<string, Partial<ParsedBomFile>>) => ({
    peekContractNo: jest.fn().mockReturnValue(''),
    parse: jest.fn((_b: Buffer, docType: string) => ({ docType, assemblies: [], parts: [], assemblyParts: [], ...(byType[docType] ?? {}) })),
  })
  // ACTIVE row as Prisma returns it (Decimals as strings)
  const active = (mark: string, rev: number, over: object = {}) => ({
    assembly_mark: mark, name: 'BRACE', qty: '18.000', weight_kg: '104.445', surface_area_m2: '3.2761', length_mm: '650.00', width_mm: null, height_mm: null,
    rev, slot: null, assembly_parts: [{ qty: '1.000', part: { part_mark: 'p1', description: null, profile: 'L50x50', grade: 'SS400', length_mm: '650.00', weight_kg: '5.800' } }],
    ...over,
  })
  const fileAsm = (mark: string, over: object = {}) => ({ assembly_mark: mark, name: 'BRACE', qty: 18, weight_kg: 104.4449, surface_area_m2: 3.27612, length_mm: 650.004, ...over })
  const combinedParsed = (asms: object[]) => ({
    ASSEMBLY_LIST: { assemblies: asms as any },
    PART_LIST: { parts: [{ part_mark: 'p1', profile: 'L50x50', grade: 'SS400', qty: 18, length_mm: 650, weight_kg: 5.8 }] },
    ASSEMBLY_PART_LIST: { assemblyParts: (asms as any[]).map(a => ({ assembly_mark: a.assembly_mark, part_mark: 'p1', qty: 1 })) },
  })
  const combinedFiles = (extra: FileInput[] = []) => [
    makeFileInput({ docType: 'ASSEMBLY_LIST' }),
    makeFileInput({ docType: 'PART_LIST', originalname: 'part_list.xlsx' }),
    makeFileInput({ docType: 'ASSEMBLY_PART_LIST', originalname: 'assembly_part_list.xlsx' }),
    ...extra,
  ]
  const svcWith = (parser: any, activeRows: any[], latestId: number | null = 7) => {
    const base = buildPrisma()
    const prisma = makePrisma({
      bom_assembly: { findMany: jest.fn().mockResolvedValue(activeRows) } as any,
      bom_dispatch: { ...base.bom_dispatch, findFirst: jest.fn().mockResolvedValue(latestId == null ? null : { id: latestId }) },
      // the ACTIVE part behind active()'s p1, as Prisma returns it
      bom_part: { ...base.bom_part, findMany: jest.fn().mockResolvedValue(activeRows.length ? [{ id: 7, part_mark: 'p1', slot: null, profile: 'L50x50', grade: 'SS400', length_mm: '650.00', weight_kg: '5.800', assembly_parts: [] }] : []) } as any,
    })
    return { svc: new BomUploadService(prisma as any, makeStorage() as any, parser as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES), prisma }
  }
  const scope = { projectId: 1, zoneId: 2, subZoneId: null }

  // Same part mark in both Part Lists with different data → the review warns (2026-11-23, Tao)
  it('separate mode: a part in both MAIN and ACC Part Lists with different data is a part conflict', async () => {
    const { svc } = svcWith(parserBy({
      MAIN_ASSEMBLY_LIST: { assemblies: [fileAsm('B1')] as any },
      MAIN_PART_LIST: { parts: [{ part_mark: 'p1', profile: 'L50x50', grade: 'SS400', qty: 18, length_mm: 650, weight_kg: 5.8 }] },
      ACC_PART_LIST: { parts: [{ part_mark: 'p1', profile: 'L50x50', grade: 'SS400', qty: 2, length_mm: 700, weight_kg: 5.8 }] },
    }), [])
    const r = await svc.preview([
      makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST', originalname: 'MAIN AL.xlsx' }),
      makeFileInput({ docType: 'MAIN_PART_LIST', originalname: 'MAIN PL.xlsx' }),
      makeFileInput({ docType: 'ACC_PART_LIST', originalname: 'ACC PL.xlsx' }),
    ], [], 'separate', scope)
    expect(r.review.part_conflicts).toEqual([{ mark: 'p1', fields: [{ field: 'length_mm', main: 650, acc: 700 }] }])
  })

  it('identical re-upload (file decimals vs stored scale) → no review rows (Review Focus 1)', async () => {
    const { svc } = svcWith(parserBy(combinedParsed([fileAsm('B1')])), [active('B1', 2)])
    const r = await svc.preview(combinedFiles(), [], 'combined', scope)
    expect(r.review).toEqual({ base_dispatch_id: 7, has_dn: false, rows: [], parts: [], part_conflicts: [], nc_profile_mismatches: [], nc_missing: [], nc_carried: [], nc_warnings: [], dn_only_marks: [], dn_warnings: [] })
    expect(r.unmatchedAssemblyMarks).toEqual([])
  })

  // final review fix 6: junctions without a Part List can't build part lines → don't compare parts
  it('Assembly List + Assembly Part List with no Part List: parts are left out of the compare (no false "changed")', async () => {
    const parsed = combinedParsed([fileAsm('B1')]) as any
    delete parsed.PART_LIST
    const { svc } = svcWith(parserBy(parsed), [active('B1', 2)])
    const r = await svc.preview([makeFileInput({ docType: 'ASSEMBLY_LIST' }), makeFileInput({ docType: 'ASSEMBLY_PART_LIST', originalname: 'assembly_part_list.xlsx' })], [], 'combined', scope)
    expect(r.review.rows).toEqual([])
  })

  // Missing parts get a decision before save too (2026-11-23, Tao)
  it('lists parts that would be removed and new parts; a removed part the upload still names is "still used"', async () => {
    const parsed = combinedParsed([fileAsm('B1')]) as any
    parsed.ASSEMBLY_PART_LIST.assemblyParts.push({ assembly_mark: 'B1', part_mark: 'w2', qty: 1 })
    const { svc, prisma } = svcWith(parserBy(parsed), [active('B1', 2)])
    prisma.bom_part.findMany = jest.fn().mockResolvedValue([
      { id: 5, part_mark: 'w1', slot: null, profile: 'PL6x850', grade: 'HY370', length_mm: '6315.00', weight_kg: '190.250', assembly_parts: [] },
      { id: 6, part_mark: 'w2', slot: null, profile: 'PL6x850', grade: 'HY370', length_mm: '6315.00', weight_kg: '190.250', assembly_parts: [] },
      { id: 7, part_mark: 'p1', slot: null, profile: 'L50x50', grade: 'SS400', length_mm: '650.00', weight_kg: '5.800', assembly_parts: [] },
    ]) as any
    const r = await svc.preview(combinedFiles(), [], 'combined', scope)
    expect(r.review.parts.map(p => [p.mark, p.kind, p.still_used])).toEqual([['w1', 'removed', false], ['w2', 'removed', true]])
    expect((prisma.bom_part.findMany as jest.Mock).mock.calls.map((c: any) => c[0].where).find((w: any) => !w.attributes)).toEqual({ status: 'ACTIVE', dispatch: { project_id: 1, zone_id: 2, sub_zone_id: null, source: 'BOM_UPLOAD' } })
  })

  it('reads the zone\'s ACTIVE real-upload rows as the previous state', async () => {
    const { svc, prisma } = svcWith(parserBy(combinedParsed([fileAsm('B1')])), [active('B1', 2)])
    await svc.preview(combinedFiles(), [], 'combined', scope)
    expect(prisma.bom_assembly.findMany.mock.calls[0][0].where).toEqual({ status: 'ACTIVE', dispatch: { project_id: 1, zone_id: 2, sub_zone_id: null, source: 'BOM_UPLOAD' } })
  })

  it('Dispatch Note: changed + DN rev up → DN rev; a mark only in the DN → dn_only_marks (Review Focus 4)', async () => {
    const dn = makeFileInput({ docType: 'DISPATCH_NOTE', originalname: 'Z1 Dispatch Note Rev.2.xls', mimetype: 'application/vnd.ms-excel',
      buffer: dnBook([[1, 'B2', 1, 0, 1, 2, 20, 'changed'], [2, 'X9', 1, 0, 1, '', 5, '']]) })
    const { svc } = svcWith(parserBy(combinedParsed([fileAsm('B1'), fileAsm('B2', { length_mm: 700 })])), [active('B1', 1), active('B2', 1)])
    const r = await svc.preview(combinedFiles([dn]), [], 'combined', scope)
    expect(r.review.has_dn).toBe(true)
    expect(r.review.rows.map(x => [x.mark, x.kind, x.suggested_rev, x.suggested_source, x.dn_status])).toEqual([['B2', 'changed', 2, 'DISPATCH_NOTE', 'changed']])
    expect(r.review.dn_only_marks).toEqual(['X9'])
  })

  it('separate mode, ACC-only upload: MAIN marks are never "removed"; a moved mark keeps its rev (Review Focus 2)', async () => {
    const parser = parserBy({
      ACC_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'A1', weight_kg: 9 }, { assembly_mark: 'M2' }] as any },
      ACC_PART_LIST: { parts: [] }, ACC_ASSEMBLY_PART_LIST: { assemblyParts: [] },
    })
    const rows = [
      active('M1', 1, { slot: 'MAIN', assembly_parts: [] }), active('M2', 3, { slot: 'MAIN', name: null, qty: null, weight_kg: null, surface_area_m2: null, length_mm: null, assembly_parts: [] }),
      active('A1', 0, { slot: 'ACC', name: null, qty: null, weight_kg: '8.000', surface_area_m2: null, length_mm: null, assembly_parts: [] }),
      active('A2', 0, { slot: 'ACC', assembly_parts: [] }),
    ]
    const { svc } = svcWith(parser, rows)
    const files = ['ACC_ASSEMBLY_LIST', 'ACC_PART_LIST', 'ACC_ASSEMBLY_PART_LIST'].map(t => makeFileInput({ docType: t as any, originalname: `ACC ${t}.xlsx` }))
    const r = await svc.preview(files, [], 'separate', scope)
    expect(r.review.rows.filter(x => x.kind === 'removed').map(x => x.mark)).toEqual(['A2'])
    expect(r.review.rows.find(x => x.mark === 'A1')).toMatchObject({ kind: 'changed', prev_rev: 0, suggested_rev: 1, warning: 'CHANGED_NO_REV_UP' })
    expect(r.review.rows.find(x => x.mark === 'M2')).toBeUndefined() // unchanged, carried at rev 3
  })

  it('first upload of a zone: every mark is new — rev 0, or the DN rev', async () => {
    const dn = makeFileInput({ docType: 'DISPATCH_NOTE', originalname: 'DN.xls', mimetype: 'application/vnd.ms-excel', buffer: dnBook([[1, 'B1', 1, 0, 1, 2, 20, '']]) })
    const { svc } = svcWith(parserBy(combinedParsed([fileAsm('B1'), fileAsm('B2')])), [], null)
    const r = await svc.preview(combinedFiles([dn]), [], 'combined', scope)
    expect(r.review.base_dispatch_id).toBeNull()
    expect(r.review.rows.map(x => [x.mark, x.suggested_rev])).toEqual([['B1', 2], ['B2', 0]])
  })

  it('refuses a Dispatch Note without any BOM list', async () => {
    const dn = makeFileInput({ docType: 'DISPATCH_NOTE', originalname: 'DN.xls', mimetype: 'application/vnd.ms-excel', buffer: dnBook([]) })
    const { svc } = svcWith(parserBy({}), [])
    await expect(svc.preview([dn], [], 'combined', scope)).rejects.toThrow(new BadRequestException('ต้องมีไฟล์ BOM อย่างน้อย 1 ไฟล์ — อัปโหลด Dispatch Note อย่างเดียวไม่ได้'))
  })

  it('a Dispatch Note does not count as "mixing combined and separate"', async () => {
    const dn = makeFileInput({ docType: 'MAIN_DISPATCH_NOTE', originalname: 'MAIN DN.xls', mimetype: 'application/vnd.ms-excel', buffer: dnBook([]) })
    const parser = parserBy({ MAIN_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'M1' }] as any } })
    const { svc } = svcWith(parser, [])
    await expect(svc.preview([makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST', originalname: 'MAIN AL.xlsx' }), dn], [], 'separate', scope)).resolves.toBeDefined()
  })

  it('the Dispatch Note never reaches the Tekla list parser', async () => {
    const dn = makeFileInput({ docType: 'DISPATCH_NOTE', originalname: 'DN.xls', mimetype: 'application/vnd.ms-excel', buffer: dnBook([[1, 'B1', 1, 0, 1, 2, 20, '']]) })
    const parser = parserBy(combinedParsed([fileAsm('B1')]))
    const { svc } = svcWith(parser, [])
    await svc.preview(combinedFiles([dn]), [], 'combined', scope)
    expect(parser.parse.mock.calls.map(c => c[1])).toEqual(['ASSEMBLY_LIST', 'PART_LIST', 'ASSEMBLY_PART_LIST'])
  })

  describe('separate mode — one Dispatch Note per slot (2026-10-26)', () => {
    const sdn = (slot: 'MAIN' | 'ACC', rows: unknown[][]) =>
      makeFileInput({ docType: `${slot}_DISPATCH_NOTE` as any, originalname: `${slot} DN.xls`, mimetype: 'application/vnd.ms-excel', buffer: dnBook(rows) })
    const mainAl = makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST', originalname: 'MAIN AL.xlsx' })
    const accAl = makeFileInput({ docType: 'ACC_ASSEMBLY_LIST', originalname: 'ACC AL.xlsx' })
    const parser = () => parserBy({
      MAIN_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'M1' }, { assembly_mark: 'X' }] as any },
      ACC_ASSEMBLY_LIST: { assemblies: [{ assembly_mark: 'A1' }] as any },
    })

    it('each mark takes its own slot\'s DN rev; a mark in both DNs → Thai warning; dn_only per slot', async () => {
      const p = parser()
      const { svc } = svcWith(p, [], null)
      const main = sdn('MAIN', [[1, 'M1', 1, 0, 1, 2, 20, ''], [2, 'X', 1, 0, 1, 1, 20, ''], [3, 'A1', 1, 0, 1, 9, 20, '']])
      const acc = sdn('ACC', [[1, 'A1', 1, 0, 1, 3, 20, ''], [2, 'X', 1, 0, 1, 7, 20, '']])
      const r = await svc.preview([mainAl, accAl, main, acc], [], 'separate', scope)
      expect(r.review.has_dn).toBe(true)
      expect(r.review.rows.map(x => [x.mark, x.suggested_rev])).toEqual([['M1', 2], ['X', 1], ['A1', 3]])
      expect(r.review.dn_only_marks).toEqual(['A1', 'X']) // A1 in the Main DN but not the Main lists; X likewise for Acc
      expect(r.review.dn_warnings).toEqual(['A1, X: อยู่ใน Dispatch Note ทั้ง Main และ Acc — ใช้ rev จาก Dispatch Note ของช่องที่ mark นั้นอยู่'])
      expect(p.parse.mock.calls.map(c => c[1])).toEqual(['MAIN_ASSEMBLY_LIST', 'ACC_ASSEMBLY_LIST'])
    })

    it('only the Main DN sent → has_dn, Acc marks get no DN rev', async () => {
      const { svc } = svcWith(parser(), [], null)
      const r = await svc.preview([mainAl, accAl, sdn('MAIN', [[1, 'M1', 1, 0, 1, 2, 20, '']])], [], 'separate', scope)
      expect(r.review.has_dn).toBe(true)
      expect(r.review.rows.map(x => [x.mark, x.suggested_rev, x.in_dn])).toEqual([['M1', 2, true], ['X', 0, false], ['A1', 0, false]])
    })

    it('refuses a plain Dispatch Note in separate mode', async () => {
      const { svc } = svcWith(parser(), [])
      const dn = makeFileInput({ docType: 'DISPATCH_NOTE', originalname: 'DN.xls', mimetype: 'application/vnd.ms-excel', buffer: dnBook([]) })
      await expect(svc.preview([mainAl, dn], [], 'separate', scope)).rejects.toThrow(new BadRequestException('โหมดแยก Main/Acc: ใส่ Dispatch Note ในช่อง Main หรือ Acc'))
    })

    it('refuses a Main DN without Main lists, and an Acc DN without Acc lists', async () => {
      const { svc } = svcWith(parser(), [])
      await expect(svc.preview([accAl, sdn('MAIN', [])], [], 'separate', scope)).rejects.toThrow(new BadRequestException('ใส่ Dispatch Note ของ Main แล้ว แต่ไม่มีไฟล์ BOM ของ Main'))
      await expect(svc.preview([mainAl, sdn('ACC', [])], [], 'separate', scope)).rejects.toThrow(new BadRequestException('ใส่ Dispatch Note ของ Acc แล้ว แต่ไม่มีไฟล์ BOM ของ Acc'))
      await expect(svc.preview(combinedFiles([sdn('MAIN', [])]), [], 'combined', scope)).rejects.toThrow(new BadRequestException('ใส่ Dispatch Note ของ Main แล้ว แต่ไม่มีไฟล์ BOM ของ Main'))
    })

    it('refuses Dispatch Notes without any BOM list', async () => {
      const { svc } = svcWith(parser(), [])
      await expect(svc.preview([sdn('MAIN', []), sdn('ACC', [])], [], 'separate', scope)).rejects.toThrow(new BadRequestException('ต้องมีไฟล์ BOM อย่างน้อย 1 ไฟล์ — อัปโหลด Dispatch Note อย่างเดียวไม่ได้'))
    })

    it('refuses two Dispatch Notes of the same slot (combined: two DISPATCH_NOTE)', async () => {
      const { svc } = svcWith(parser(), [])
      await expect(svc.preview([mainAl, sdn('MAIN', []), sdn('MAIN', [])], [], 'separate', scope)).rejects.toThrow(BadRequestException)
      const dn = makeFileInput({ docType: 'DISPATCH_NOTE', originalname: 'DN.xls', mimetype: 'application/vnd.ms-excel', buffer: dnBook([]) })
      await expect(svc.preview(combinedFiles([dn, dn]), [], 'combined', scope)).rejects.toThrow(BadRequestException)
    })
  })

  it('a removed mark still listed in the Dispatch Note shows once (removed row), not again in dn_only_marks', async () => {
    const dn = makeFileInput({ docType: 'DISPATCH_NOTE', originalname: 'DN.xls', mimetype: 'application/vnd.ms-excel', buffer: dnBook([[1, 'B2', 1, 0, 1, '', 20, '']]) })
    const { svc } = svcWith(parserBy(combinedParsed([fileAsm('B1')])), [active('B1', 0), active('B2', 0)])
    const r = await svc.preview(combinedFiles([dn]), [], 'combined', scope)
    expect(r.review.rows.map(x => [x.mark, x.kind, x.in_dn])).toEqual([['B2', 'removed', true]])
    expect(r.review.dn_only_marks).toEqual([])
  })
})

// First Full shop of a slot is reviewed against the zone's latest BOM-page pre-shop (2026-11-25, Tao).
describe('Rev review — first Full shop vs pre-shop', () => {
  type D = { id: number; source: string; revision: number }
  const ASM = (dispatch: D, mark: string, slot: string | null, status = 'ACTIVE', parts: string[] = []) => ({
    dispatch_id: dispatch.id, _source: dispatch.source, _revision: dispatch.revision, status, slot,
    assembly_mark: mark, name: 'X', qty: '1.000', weight_kg: '10.000', surface_area_m2: '1.0000', length_mm: null, width_mm: null, height_mm: null, rev: 0,
    assembly_parts: parts.map(p => ({ qty: '1.000', part: { part_mark: p, description: null, profile: 'H200x100', grade: 'SS400', length_mm: '100.00', weight_kg: '1.000' } })),
  })
  const PART = (dispatch: D, mark: string, slot: string | null, usedBy: { status: string; slot: string | null }[] = []) => ({
    id: dispatch.id * 100 + mark.length, dispatch_id: dispatch.id, _source: dispatch.source, _revision: dispatch.revision, status: 'ACTIVE', slot,
    part_mark: mark, profile: 'H200x100', grade: 'SS400', length_mm: '100.00', weight_kg: '1.000',
    assembly_parts: usedBy.map(a => ({ assembly: a })),
  })
  const dispatchMatch = (w: any, r: { _source: string; _revision: number }) =>
    !w || ((w.source === undefined || w.source === r._source) && (w.revision?.gte === undefined || r._revision >= w.revision.gte))
  function zoneDb(dispatches: D[], asm: any[], parts: any[] = []) {
    const match = (d: D, w: any) => (w.source === undefined || w.source === d.source)
      && (w.revision?.gte === undefined || d.revision >= w.revision.gte)
      && (!w.OR || w.OR.some((o: any) => match(d, o)))
    const one = (r: any, w: any): boolean =>
      (w.status === undefined || r.status === w.status) && (w.dispatch_id === undefined || r.dispatch_id === w.dispatch_id)
      && dispatchMatch(w.dispatch, r) && (!w.slot?.in || w.slot.in.includes(r.slot))
      && (!w.assembly_mark?.in || w.assembly_mark.in.includes(r.assembly_mark)) && (!w.part_mark?.in || w.part_mark.in.includes(r.part_mark))
      && (!w.OR || w.OR.some((o: any) => one(r, o)))
    const rows = (list: any[], w: any) => list.filter(r => one(r, w))
    const base = buildPrisma()
    return makePrisma({
      bom_dispatch: { ...base.bom_dispatch, findFirst: jest.fn(({ where }: any) => {
        if (where?.id?.not !== undefined || where?.source === 'BIM_PLACEHOLDER') return Promise.resolve(null)
        const hit = dispatches.filter(d => match(d, where ?? {})).sort((a, b) => b.id - a.id)[0]
        return Promise.resolve(hit ? { ...hit, upload_mode: null } : null)
      }) } as any,
      bom_assembly: { ...base.bom_assembly, findMany: jest.fn(({ where }: any) => Promise.resolve(where?.dispatch_id === undefined && where?.dispatch === undefined ? [] : rows(asm, where))) } as any,
      bom_part: { ...(base as any).bom_part, findMany: jest.fn(({ where }: any) => Promise.resolve(where?.dispatch_id === undefined && where?.dispatch === undefined ? [] : rows(parts, where))) } as any,
    })
  }
  const svcOf = (prisma: any, parsed: any) => new BomUploadService(prisma, makeStorage() as any, makeParser(parsed) as any, makeMatching() as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
  const scope = { projectId: 1, zoneId: 2, subZoneId: null }
  const A = (mark: string) => ({ assembly_mark: mark, name: 'X', qty: 1, weight_kg: 10, surface_area_m2: 1 })
  const P = (mark: string) => ({ part_mark: mark, profile: 'H200x100', grade: 'SS400', length_mm: 100, weight_kg: 1, qty: 1 })
  const MO: D = { id: 40, source: 'PRE_SHOP', revision: 0 }
  const PRE: D = { id: 95, source: 'PRE_SHOP', revision: 3 }
  const FULL_MAIN: D = { id: 100, source: 'BOM_UPLOAD', revision: 4 }
  const removed = (r: { rows: { kind: string; mark: string }[] }) => r.rows.filter(x => x.kind === 'removed').map(x => x.mark).sort()

  it('combined: no Full shop → missing pre-shop mark RF10 and part p3 show as removed', async () => {
    const prisma = zoneDb([PRE], [ASM(PRE, 'RF5', null), ASM(PRE, 'RF10', null)], [PART(PRE, 'p1', null), PART(PRE, 'p3', null)])
    const files = [makeFileInput(), makeFileInput({ docType: 'PART_LIST', originalname: 'part list.xlsx' })]
    const r = await svcOf(prisma, { assemblies: [A('RF5'), A('RF18')], parts: [P('p1'), P('p4')] }).preview(files, [], 'combined', scope)
    expect(removed(r.review)).toEqual(['RF10'])
    expect(r.review.rows.find(x => x.mark === 'RF10')).toMatchObject({ prev_rev: null })
    expect(r.review.parts.filter(p => p.kind === 'removed').map(p => p.mark)).toEqual(['p3'])
    expect(r.review.base_dispatch_id).toBe(95)
  })

  it('combined: second Full shop ignores the pre-shop', async () => {
    const FULL: D = { id: 100, source: 'BOM_UPLOAD', revision: 4 }
    const prisma = zoneDb([PRE, FULL], [ASM(PRE, 'RF10', null, 'INACTIVE'), ASM(FULL, 'RF5', null)])
    const r = await svcOf(prisma, { assemblies: [A('RF5'), A('RF18')] }).preview([makeFileInput()], [], 'combined', scope)
    expect(removed(r.review)).toEqual([])
    expect(r.review.base_dispatch_id).toBe(100)
  })

  it('separate MAIN-only first upload asks only MAIN pre-shop marks', async () => {
    const prisma = zoneDb([PRE], [ASM(PRE, 'RF5', 'MAIN'), ASM(PRE, 'RF10', 'MAIN'), ASM(PRE, 'X1', 'ACC')])
    const r = await svcOf(prisma, { assemblies: [A('RF5')] }).preview([makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST', originalname: 'main assembly list.xlsx' })], [], 'separate', scope)
    expect(removed(r.review)).toEqual(['RF10'])
  })

  it('acc-later: MAIN on Full shop, ACC first upload → ACC compared with the pre-shop ACC rows', async () => {
    const prisma = zoneDb([PRE, FULL_MAIN], [ASM(PRE, 'RF10', 'MAIN', 'INACTIVE'), ASM(PRE, 'X1', 'ACC'), ASM(PRE, 'X2', 'ACC'), ASM(FULL_MAIN, 'RF5', 'MAIN')])
    const r = await svcOf(prisma, { assemblies: [A('X1')] }).preview([makeFileInput({ docType: 'ACC_ASSEMBLY_LIST', originalname: 'acc assembly list.xlsx' })], [], 'separate', scope)
    expect(removed(r.review)).toEqual(['X2'])
    // X1 matched its pre-shop row → unchanged, so the review hides it (an unmatched X1 would show as added)
    expect(r.review.rows.find(x => x.mark === 'X1')).toBeUndefined()
  })

  it('shared pre-shop part: slot MAIN, used by a kept ACC pre-shop assembly → removed with still_used', async () => {
    const prisma = zoneDb([PRE], [ASM(PRE, 'RF5', 'MAIN'), ASM(PRE, 'X1', 'ACC')],
      [PART(PRE, 'p1', 'MAIN'), PART(PRE, 'pX', 'MAIN', [{ status: 'ACTIVE', slot: 'MAIN' }, { status: 'ACTIVE', slot: 'ACC' }])])
    const files = [makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST', originalname: 'main assembly list.xlsx' }), makeFileInput({ docType: 'MAIN_PART_LIST', originalname: 'main part list.xlsx' })]
    const r = await svcOf(prisma, { assemblies: [A('RF5')], parts: [P('p1')] }).preview(files, [], 'separate', scope)
    expect(r.review.parts.find(p => p.mark === 'pX')).toMatchObject({ kind: 'removed', still_used: true })
  })

  it('MO pre-shop (revision 0) is never a base', async () => {
    const prisma = zoneDb([MO], [ASM(MO, 'RF10', null)])
    const r = await svcOf(prisma, { assemblies: [A('RF5')] }).preview([makeFileInput()], [], 'combined', scope)
    expect(removed(r.review)).toEqual([])
    expect(r.review.base_dispatch_id).toBeNull()
  })

  it('a preview against the pre-shop head is not stale', async () => {
    const prisma = zoneDb([PRE], [ASM(PRE, 'RF5', null)])
    prisma.$transaction = jest.fn(async (cb: any) => cb({ ...buildInnerPrisma({}, 50), bom_dispatch: { ...buildInnerPrisma({}, 50).bom_dispatch, findFirst: prisma.bom_dispatch.findFirst } }))
    const svc = svcOf(prisma, { assemblies: [A('RF5')] })
    const r = await svc.preview([makeFileInput()], [], 'combined', scope)
    await expect(svc.upload([makeFileInput()], [], 1, 2, null, 1, 'combined', { revs: [], baseDispatchId: r.review.base_dispatch_id })).resolves.toBeDefined()
  })

  // decision 5: a MAIN-only Full shop closes only the MAIN pre-shop; ACC pre-shop rows stay ACTIVE
  it('separate MAIN-only Full shop leaves ACC pre-shop rows ACTIVE', async () => {
    const prisma = zoneDb([PRE], [ASM(PRE, 'RF5', 'MAIN'), ASM(PRE, 'X1', 'ACC')])
    const inner = buildInnerPrisma({}, 50)
    inner.bom_dispatch.findFirst = prisma.bom_dispatch.findFirst as any
    prisma.$transaction = jest.fn(async (cb: any) => cb(inner))
    await svcOf(prisma, { assemblies: [A('RF5')] }).upload([makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST', originalname: 'main assembly list.xlsx' })], [], 1, 2, null, 1, 'separate')
    // slot-based closes only (the by-mark close of the other slot's pre-shop is tested on its own below)
    const wheres = inner.bom_assembly.updateMany.mock.calls.map((c: any) => c[0].where).filter((w: any) => !w.assembly_mark)
    expect(wheres.length).toBeGreaterThan(0)
    // every deactivation is limited to the uploaded slot — none sweeps the zone's pre-shop as a whole
    for (const w of wheres) expect(w.slot).toEqual({ in: ['MAIN'] })
  })

  // Final review fix (2026-11-25): a mark the Engineer put in the ACC pre-shop but Tekla ships in MAIN
  it('separate MAIN upload: a mark sitting in the ACC pre-shop compares against it instead of showing as added', async () => {
    const prisma = zoneDb([PRE], [ASM(PRE, 'RF5', 'MAIN'), ASM(PRE, 'B1', 'ACC')])
    const r = await svcOf(prisma, { assemblies: [A('RF5'), A('B1')] }).preview([makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST', originalname: 'main assembly list.xlsx' })], [], 'separate', scope)
    expect(r.review.rows.find(x => x.mark === 'B1')).toBeUndefined() // matched → unchanged, hidden
    expect(removed(r.review)).toEqual([])
  })

  it('separate MAIN upload closes the ACC pre-shop row of a mark it brings (no mark ACTIVE twice)', async () => {
    const prisma = zoneDb([PRE], [ASM(PRE, 'RF5', 'MAIN'), ASM(PRE, 'B1', 'ACC')])
    const inner = buildInnerPrisma({}, 50)
    inner.bom_dispatch.findFirst = prisma.bom_dispatch.findFirst as any
    prisma.$transaction = jest.fn(async (cb: any) => cb(inner))
    await svcOf(prisma, { assemblies: [A('RF5'), A('B1')] }).upload([makeFileInput({ docType: 'MAIN_ASSEMBLY_LIST', originalname: 'main assembly list.xlsx' })], [], 1, 2, null, 1, 'separate')
    const byMark = inner.bom_assembly.updateMany.mock.calls.map((c: any) => c[0].where).find((w: any) => w.assembly_mark)
    expect(byMark).toMatchObject({ status: 'ACTIVE', assembly_mark: { in: ['RF5', 'B1'] }, dispatch: { source: 'PRE_SHOP', revision: { gte: 1 } } })
  })

  it('stale pre-shop: a pre-shop saved after the preview → 409', async () => {
    const PRE2: D = { id: 96, source: 'PRE_SHOP', revision: 4 }
    const prisma = zoneDb([PRE, PRE2], [ASM(PRE2, 'RF5', null)])
    const svc = svcOf(prisma, { assemblies: [A('RF5')] })
    await expect(svc.upload([makeFileInput()], [], 1, 2, null, 1, 'combined', { revs: [], baseDispatchId: 95 }))
      .rejects.toThrow(new ConflictException('มีคนอัปโหลด BOM ของ zone นี้ไปแล้วระหว่างที่ตรวจ — กดอัปโหลดใหม่อีกครั้ง'))
  })
})

describe('NC1 storage (CPP-ST-046)', () => {
  const crypto = require('crypto') as typeof import('crypto')
  const baseDispatch = { id: 1, project_id: 1, zone_id: 2, sub_zone_id: null, status: 'pending', uploaded_at: new Date(), assembly_total: null, part_total: null }

  function setup(opts: { latestRevision?: number; subZone?: boolean; matching?: any; txFails?: boolean } = {}) {
    const prisma: any = makePrisma()
    prisma.project_zone.findUnique.mockResolvedValue({ code: 'Z1', project_id: 1, project: { project_code: 'P1' } })
    prisma.sub_zone.findUnique.mockResolvedValue({ code: 'S1', zone_id: 2 })
    if (opts.latestRevision) {
      // only the key/revision read sees the earlier revision (carry-forward finds no source)
      prisma.bom_dispatch.findFirst.mockImplementation(async (a: any) =>
        a?.select && Object.keys(a.select).join() === 'revision' ? { revision: opts.latestRevision } : null)
    }
    const inner: any = buildInnerPrisma(baseDispatch, 500)
    inner.bom_nc_file.deleteMany = jest.fn()
    prisma.$transaction = jest.fn(async (cb: any) => {
      if (opts.txFails) throw new Error('tx boom')
      return cb(inner)
    })
    const storage = makeStorage()
    // A Part List that names every mark the NC files below use (NC_NO_PART, BDT-D-03)
    const parser = {
      peekContractNo: jest.fn().mockReturnValue(''),
      parse: jest.fn((_b: Buffer, docType: string) => docType === 'PART_LIST'
        ? { docType, assemblies: [], parts: ['SP-1', 'SP-2', 'SP 1', 'SP_1'].map(m => ({ part_mark: m, profile: 'PL10x100', qty: 1 })), assemblyParts: [] }
        : { ...defaultParsed(), docType }),
    }
    const svc = new BomUploadService(prisma, storage as any, parser as any, (opts.matching ?? makeMatching()) as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    return { svc, prisma, inner, storage }
  }
  const run = (svc: BomUploadService, nc: NcFileInput[], subZoneId: number | null = null) =>
    svc.upload([makeFileInput(), makeFileInput({ docType: 'PART_LIST', originalname: 'part_list.xlsx' })], nc, 1, 2, subZoneId, 99)
  const keys = (storage: any) => storage.putObject.mock.calls.map((c: any[]) => c[0] as string)
  // NC keys carry a uuid per upload (CPP-T01 #4): `nc1/<uuid>/`. Shown as `nc1/<id>/` here.
  const UUID_DIR = /nc1\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\//
  const plain = (k: string) => k.replace(UUID_DIR, 'nc1/<id>/')
  const ncKeys = (storage: any) => keys(storage).filter((k: string) => k.endsWith('.nc1')).map(plain)

  it('saves each NC1 under bom/<project>/<zone>/nc1/<uuid>/ and writes one row per file', async () => {
    const { svc, inner, storage } = setup()
    const nc = [makeNcInput('SP-1'), makeNcInput('SP-2')]
    await run(svc, nc)
    expect(ncKeys(storage)).toEqual(['bom/P1/Z1/nc1/<id>/SP-1-rev1.nc1', 'bom/P1/Z1/nc1/<id>/SP-2-rev1.nc1'])
    expect(new Set(keys(storage).filter((k: string) => k.endsWith('.nc1')).map((k: string) => k.match(UUID_DIR)![0])).size).toBe(1) // one uuid per upload
    expect(storage.putObject).toHaveBeenCalledTimes(4) // 2 BOM lists + 2 NC1
    expect(inner.bom_nc_file.createMany).toHaveBeenCalledTimes(1)
    const rows = inner.bom_nc_file.createMany.mock.calls[0][0].data
    expect(rows).toHaveLength(2)
    expect({ ...rows[0], storage_key: plain(rows[0].storage_key) }).toEqual({
      dispatch_id: 500,
      part_mark: 'SP-1',
      original_filename: 'SP-1.nc1',
      storage_key: 'bom/P1/Z1/nc1/<id>/SP-1-rev1.nc1',
      file_size_bytes: nc[0].buffer.length,
      file_checksum_sha256: crypto.createHash('sha256').update(nc[0].buffer).digest('hex'),
    })
    expect(plain(rows[1].storage_key)).toBe('bom/P1/Z1/nc1/<id>/SP-2-rev1.nc1')
  })

  it('puts the sub-zone in the key', async () => {
    const { svc, storage } = setup()
    await run(svc, [makeNcInput('SP-1')], 3)
    expect(ncKeys(storage)).toEqual(['bom/P1/Z1/S1/nc1/<id>/SP-1-rev1.nc1'])
  })

  it('keeps every earlier revision: rev4 keys, no delete, no deleteMany', async () => {
    const { svc, inner, storage } = setup({ latestRevision: 3 })
    await run(svc, [makeNcInput('SP-1'), makeNcInput('SP-2')])
    expect(keys(storage).filter((k: string) => k.endsWith('.nc1')).every((k: string) => k.endsWith('-rev4.nc1'))).toBe(true)
    expect(storage.delete).not.toHaveBeenCalled()
    expect(inner.bom_nc_file.deleteMany).not.toHaveBeenCalled()
  })

  it('suffixes a name collision with ~2', async () => {
    const { svc, storage } = setup()
    await run(svc, [makeNcInput('SP-1'), { buffer: Buffer.from('x'), originalname: 'sp-1.NC1' }].slice(0, 1).concat([{ buffer: makeNcInput('SP-1').buffer, originalname: 'SP 1.nc1' }, { buffer: makeNcInput('SP_1').buffer, originalname: 'SP_1.nc1' }]))
    expect(ncKeys(storage)).toEqual(expect.arrayContaining(['bom/P1/Z1/nc1/<id>/SP-1-rev1.nc1', 'bom/P1/Z1/nc1/<id>/SP_1-rev1.nc1', 'bom/P1/Z1/nc1/<id>/SP_1~2-rev1.nc1']))
  })

  it('with no NC1 files: only the BOM lists are stored, bom_nc_file untouched', async () => {
    const { svc, inner, storage } = setup()
    await run(svc, [])
    expect(storage.putObject).toHaveBeenCalledTimes(2)
    expect(inner.bom_nc_file.createMany).not.toHaveBeenCalled()
  })

  it('transaction fails: rethrows and deletes the BOM key and every NC key', async () => {
    const { svc, prisma, storage } = setup({ txFails: true })
    await expect(run(svc, [makeNcInput('SP-1'), makeNcInput('SP-2')])).rejects.toThrow('tx boom')
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    const deleted = storage.delete.mock.calls.map((c: any[]) => c[0])
    expect(deleted).toEqual(expect.arrayContaining([...keys(storage)]))
    expect(deleted).toHaveLength(4)
  })

  it('NC write fails on the 2nd file: no transaction, all NC keys deleted', async () => {
    const { svc, prisma, storage } = setup()
    storage.putObject.mockImplementation(async (key: string) => {
      if (key.includes('SP-2')) throw new Error('disk full')
    })
    await expect(run(svc, [makeNcInput('SP-1'), makeNcInput('SP-2')])).rejects.toThrow('disk full')
    expect(prisma.$transaction).not.toHaveBeenCalled()
    const deleted = storage.delete.mock.calls.map((c: any[]) => c[0])
    expect(deleted.filter((k: string) => k.endsWith('.nc1')).map(plain)).toEqual(expect.arrayContaining(['bom/P1/Z1/nc1/<id>/SP-1-rev1.nc1', 'bom/P1/Z1/nc1/<id>/SP-2-rev1.nc1']))
    expect(deleted.some((k: string) => !k.includes('.nc1'))).toBe(true) // BOM key too
  })

  it('failure after commit keeps both the BOM and NC1 files', async () => {
    const matching = makeMatching({ matchAssemblies: jest.fn().mockRejectedValue(new Error('match boom')) })
    const { svc, storage } = setup({ matching })
    await expect(run(svc, [makeNcInput('SP-1')])).rejects.toThrow('match boom')
    expect(storage.delete).not.toHaveBeenCalled()
  })

  it('two uploads of the same file: different keys, so one rollback never deletes the other\'s file', async () => {
    const a = setup(), b = setup({ txFails: true })
    await run(a.svc, [makeNcInput('SP-1')])
    await expect(run(b.svc, [makeNcInput('SP-1')])).rejects.toThrow('tx boom')
    const kept = keys(a.storage).filter((k: string) => k.endsWith('.nc1'))[0]
    const deleted = b.storage.delete.mock.calls.map((c: any[]) => c[0])
    expect(plain(kept)).toBe(plain(deleted.find((k: string) => k.endsWith('.nc1'))))
    expect(deleted).not.toContain(kept)
  })

  it('rollback after a carry: deletes only this upload\'s keys, never the earlier key the carried row points at', async () => {
    const { svc, prisma, inner, storage } = setup()
    // SP-2 has no NC file in this upload: it carries from the zone's ACTIVE row in dispatch 9, whose stored file is `earlier`
    prisma.bom_part.findMany = jest.fn().mockResolvedValue([{ id: 7, dispatch_id: 9, part_mark: 'SP-2', slot: null, profile: 'PL10x100', grade: 'SS400', qty: 1, length_mm: 100, weight_kg: 1, attributes: {} }])
    const earlier = { dispatch_id: 9, part_mark: 'SP-2', original_filename: 'SP-2.nc1', storage_key: 'bom/P1/Z1/nc1/u0/SP-2-rev1.nc1', file_size_bytes: 10, file_checksum_sha256: 'h' }
    inner.bom_nc_file.findMany = jest.fn().mockResolvedValue([earlier])
    inner.bom_nc_file.createMany = jest.fn().mockResolvedValueOnce({ count: 1 }).mockRejectedValueOnce(new Error('copy boom')) // own rows, then the carried copy fails
    await expect(run(svc, [makeNcInput('SP-1')])).rejects.toThrow('copy boom')
    expect(inner.bom_nc_file.createMany.mock.calls[1][0].data).toEqual([{ ...earlier, dispatch_id: 500 }])
    const deleted = storage.delete.mock.calls.map((c: any[]) => c[0])
    expect(deleted.filter((k: string) => k.endsWith('.nc1')).map(plain)).toEqual(['bom/P1/Z1/nc1/<id>/SP-1-rev1.nc1'])
    expect(deleted).not.toContain(earlier.storage_key)
  })

  it('refuses a non-.nc1 name or a file over 64 KB with a 400, before any write', async () => {
    const { svc, storage } = setup()
    await expect(run(svc, [{ buffer: Buffer.from('x'), originalname: 'SP-1.txt' }])).rejects.toThrow('Only .nc1 files are accepted: SP-1.txt')
    await expect(run(svc, [{ buffer: Buffer.alloc(70000), originalname: 'SP-1.nc1' }])).rejects.toThrow('NC1 files must be 64 KB or less: SP-1.nc1 (69 KB)')
    expect(storage.putObject).not.toHaveBeenCalled()
  })

  it('rejects an NC name of 256 chars before any write', async () => {
    const { svc, storage } = setup()
    const long = { buffer: makeNcInput('SP-1').buffer, originalname: 'a'.repeat(252) + '.nc1' }
    await expect(run(svc, [long])).rejects.toThrow(BadRequestException)
    expect(storage.putObject).not.toHaveBeenCalled()
  })
})

describe('BomUploadService — carryForwardProgress copies every stage value and phase date', () => {
  const asm = { id: 601, dispatch_id: 700, assembly_mark: 'WH-CO-002', status: 'INACTIVE' }
  function setup(stageRows: any[], dateRows: any[] = []) {
    const prisma: any = {
      bom_dispatch: { findFirst: jest.fn((q: any) => Promise.resolve(q.where.source ? null : { id: 700 })) },
      bom_assembly_phase_date: { findMany: jest.fn().mockResolvedValue(dateRows), createMany: jest.fn().mockResolvedValue({ count: dateRows.length }) },
      bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue(stageRows), createMany: jest.fn().mockResolvedValue({ count: stageRows.length }) },
      bom_assembly: { updateMany: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    }
    const service = new BomUploadService(prisma, {} as any, {} as any, {} as any, {} as any, NO_SYNC, NO_RENAMES)
    return { prisma, run: () => (service as any).carryForwardProgress(1234, 1, 10, null, new Map([['WH-CO-002', 1001]])) }
  }

  it('a mark with stage values but no phase-date row still carries its stages to the new assembly', async () => {
    const { prisma, run } = setup([
      { stage_id: 41, pct: 60, pcs: null, kg: null, status_value: null, write_uid: 3, assembly: asm },
      { stage_id: 42, pct: 20, pcs: null, kg: null, status_value: null, write_uid: 3, assembly: asm },
    ])
    await run()
    expect(prisma.bom_assembly_phase_date.createMany).not.toHaveBeenCalled()
    expect(prisma.bom_assembly_stage_progress.createMany).toHaveBeenCalledWith({
      data: [
        { assembly_id: 1001, stage_id: 41, pct: 60, pcs: null, kg: null, status_value: null, write_uid: 3 },
        { assembly_id: 1001, stage_id: 42, pct: 20, pcs: null, kg: null, status_value: null, write_uid: 3 },
      ],
      skipDuplicates: true,
    })
  })

  it('kg, pcs and status values travel with their stage row, kg included', async () => {
    const { prisma, run } = setup([
      { stage_id: 3, pct: 0, pcs: null, kg: '123.456', status_value: null, write_uid: 3, assembly: asm },
      { stage_id: 4, pct: 0, pcs: 2, kg: null, status_value: null, write_uid: 3, assembly: asm },
      { stage_id: 5, pct: 0, pcs: null, kg: null, status_value: 'Done', write_uid: 3, assembly: asm },
    ])
    await run()
    const data = prisma.bom_assembly_stage_progress.createMany.mock.calls[0][0].data
    expect(data).toEqual([
      expect.objectContaining({ assembly_id: 1001, stage_id: 3, kg: '123.456' }),
      expect.objectContaining({ assembly_id: 1001, stage_id: 4, pcs: 2 }),
      expect.objectContaining({ assembly_id: 1001, stage_id: 5, status_value: 'Done' }),
    ])
  })

  it('phase plan / actual dates carry forward to the new assembly', async () => {
    const d = new Date('2026-12-10T00:00:00Z')
    const { prisma, run } = setup([], [{ phase_id: 7, plan_date: d, actual_date: null, write_uid: 3, assembly: asm }])
    await run()
    expect(prisma.bom_assembly_phase_date.createMany).toHaveBeenCalledWith({
      data: [{ assembly_id: 1001, phase_id: 7, plan_date: d, actual_date: null, write_uid: 3 }],
      skipDuplicates: true,
    })
  })

  it('a mark that is not in the new upload is not carried', async () => {
    const { prisma, run } = setup([{ stage_id: 3, pct: 0, pcs: null, kg: 50, status_value: null, write_uid: 3, assembly: { ...asm, assembly_mark: 'GONE' } }])
    await run()
    expect(prisma.bom_assembly_stage_progress.createMany).not.toHaveBeenCalled()
  })
})

// Keep what the upload did not send (Tao 2026-12-10, wiki features/bom-keep-missing-plan.md)
describe('Keep missing marks', () => {
  const scope = { projectId: 1, zoneId: 2, subZoneId: null }
  const asmRow = (id: number, mark: string, parts: [number, string][], over: object = {}) => ({
    id, dispatch_id: 100, assembly_mark: mark, name: 'BRACE', qty: '18.000', weight_kg: '104.445', surface_area_m2: '3.2761', length_mm: '650.00',
    width_mm: null, height_mm: null, attributes: { k: 1 }, status: 'ACTIVE', slot: null, rev: 2, rev_source: 'DISPATCH_NOTE', dn_status: 'changed', product_id: 55, match_status: 'MATCHED_CUSTOM',
    assembly_parts: parts.map(([qty, pm], i) => ({ qty: `${qty}.000`, sequence: i + 3, part: { part_mark: pm, description: 'PL', profile: 'L50x50', grade: 'SS400', length_mm: '194.00', weight_kg: '0.900' } })),
    ...over,
  })
  const partRow = (id: number, mark: string, usedBy: string[], over: object = {}) => ({
    id, dispatch_id: 100, part_mark: mark, description: 'PL', profile: 'L50x50', grade: 'SS400', qty: '4.000', length_mm: '194.00', weight_kg: '0.900', attributes: {},
    status: 'ACTIVE', slot: null, product_id: 66, match_status: 'MATCHED_STANDARD', assembly_parts: usedBy.map(m => ({ assembly: { assembly_mark: m, status: 'ACTIVE', slot: null } })), ...over,
  })
  const fileAsm = (mark: string) => ({ assembly_mark: mark, name: 'BRACE', qty: 18, weight_kg: 104.445, surface_area_m2: 3.2761, length_mm: 650 })
  const filePart = (mark: string, over: object = {}) => ({ part_mark: mark, description: 'PL', profile: 'L50x50', grade: 'SS400', qty: 4, length_mm: 194, weight_kg: 0.9, ...over })
  const files = [
    makeFileInput({ docType: 'ASSEMBLY_LIST' }),
    makeFileInput({ docType: 'PART_LIST', originalname: 'part_list.xlsx' }),
    makeFileInput({ docType: 'ASSEMBLY_PART_LIST', originalname: 'assembly_part_list.xlsx' }),
  ]
  const parserOf = (asms: object[], parts: object[], apl: [string, string, number?][]) => ({
    peekContractNo: jest.fn().mockReturnValue(''),
    parse: jest.fn((_b: Buffer, docType: string) => ({
      docType, assemblies: docType === 'ASSEMBLY_LIST' ? asms : [], parts: docType === 'PART_LIST' ? parts : [],
      assemblyParts: docType === 'ASSEMBLY_PART_LIST' ? apl.map(([a, p, q]) => ({ assembly_mark: a, part_mark: p, qty: q ?? 1 })) : [],
    })),
  })

  /** zone: full-shop rows (dispatch 100), optional pre-shop (dispatch 95) rows; `zoneActive` = ACTIVE parts the transaction finds by mark. */
  function fixture(o: { asm: any[]; parts: any[]; preAsm?: any[]; preParts?: any[]; parser: any; zoneActive?: any[]; extraLinks?: any[] }) {
    const hasFull = !o.preAsm
    const base = buildPrisma()
    const matching = makeMatching()
    const findFirst = jest.fn(({ where }: any) => {
      if (where?.id?.not !== undefined || where?.source === 'BIM_PLACEHOLDER') return Promise.resolve(null)
      if (where?.source === 'PRE_SHOP') return Promise.resolve(o.preAsm ? { id: 95 } : null)
      if (where?.source === 'BOM_UPLOAD') return Promise.resolve(hasFull ? { id: 100 } : null)
      return Promise.resolve({ id: hasFull ? 100 : 95, revision: 1 })
    })
    const pick = (rows: any[], pre: any[] | undefined, where: any) => Promise.resolve(where?.dispatch_id === 95 ? (pre ?? []) : where?.dispatch ? rows.filter(r => where.status === undefined || r.status === where.status) : [])
    const prisma = makePrisma({
      bom_dispatch: { ...base.bom_dispatch, findFirst } as any,
      bom_assembly: { findMany: jest.fn(({ where }: any) => pick(o.asm, o.preAsm, where)) } as any,
      bom_part: { ...base.bom_part, findMany: jest.fn(({ where }: any) => pick(o.parts, o.preParts, where)) } as any,
      bom_assembly_phase_date: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() },
      bom_assembly_stage_progress: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() },
      mbom_assembly_paint: { findMany: jest.fn().mockResolvedValue([]), createMany: jest.fn() },
    } as any)
    const inner = buildInnerPrisma({ id: 1, project_id: 1, zone_id: 2, sub_zone_id: null, status: 'pending', uploaded_at: new Date(), assembly_total: null, part_total: null }, 500)
    inner.bom_assembly.findMany = jest.fn(({ where }: any) => Promise.resolve([...o.asm, ...(o.preAsm ?? [])].filter(r => where.id.in.includes(r.id)))) as any
    inner.bom_part.findMany = jest.fn(({ where }: any) => Promise.resolve(
      where.attributes ? [] : where.id?.in ? [...o.parts, ...(o.preParts ?? [])].filter(r => where.id.in.includes(r.id)) : (o.zoneActive ?? []).filter(r => where.part_mark.in.includes(r.part_mark)),
    )) as any
    // links read back for the kept-part qty: the ones this save created + ACTIVE assemblies of the other slot (o.extraLinks)
    const created: any[] = []
    let nextAsmId = 9000
    inner.bom_assembly.createManyAndReturn = jest.fn(({ data }: any) => { const rows = data.map((d: any) => ({ id: nextAsmId++, ...d })); created.push(...rows); return Promise.resolve(rows) }) as any
    inner.bom_assembly_part.findMany = jest.fn(({ where }: any) => Promise.resolve([
      ...inner.bom_assembly_part.createMany.mock.calls.flatMap((c: any) => c[0].data).filter((l: any) => where.part_id.in.includes(l.part_id))
        .map((l: any) => ({ part_id: l.part_id, qty: l.qty, assembly: { qty: created.find(a => a.id === l.assembly_id)?.qty } })),
      ...(o.extraLinks ?? []).filter((l: any) => where.part_id.in.includes(l.part_id)),
    ])) as any
    ;(prisma as any).$transaction = jest.fn(async (cb: any) => cb(inner))
    const svc = new BomUploadService(prisma as any, makeStorage() as any, o.parser as any, matching as any, makeDiffService(prisma) as any, NO_SYNC, NO_RENAMES)
    return { svc, inner, matching, prisma }
  }
  const savedAsm = (inner: any) => inner.bom_assembly.createManyAndReturn.mock.calls.flatMap((c: any) => c[0].data)
  const savedParts = (inner: any) => inner.bom_part.createManyAndReturn.mock.calls.flatMap((c: any) => c[0].data)
  const links = (inner: any) => inner.bom_assembly_part.createMany.mock.calls.flatMap((c: any) => c[0].data)
  const keepAll = (assemblies: string[], parts: string[] = []) => ({ revs: [], keep: { assemblies, parts } })

  // zone: A1 (p1 ×2, p2) and A2 (p3) are not in the new files; A9 + p9 are new
  const zone = () => ({
    asm: [asmRow(11, 'A1', [[2, 'p1'], [1, 'p2']]), asmRow(12, 'A2', [[1, 'p3']])],
    parts: [partRow(21, 'p1', ['A1']), partRow(22, 'p2', ['A1']), partRow(23, 'p3', ['A2'])],
    parser: parserOf([fileAsm('A9')], [filePart('p9')], [['A9', 'p9']]),
  })

  it('preview: removed rows carry prev_id, keep_block null, and the parts say who uses them', async () => {
    const { svc } = fixture(zone())
    const r = await svc.preview(files, [], 'combined', scope)
    expect(r.review.rows.filter(x => x.kind === 'removed').map(x => [x.mark, x.prev_id, x.keep_block])).toEqual([['A1', 11, null], ['A2', 12, null]])
    expect(r.review.parts.filter(x => x.kind === 'removed').map(x => [x.mark, x.used_by])).toEqual([['p1', ['A1']], ['p2', ['A1']], ['p3', ['A2']]])
  })

  it('kept parts point at their stored NC1 (copied bom_nc_file row of dispatch 100, same key); p3 (deleted) is not copied', async () => {
    const { svc, inner } = fixture(zone())
    const stored = (mark: string) => ({ dispatch_id: 100, part_mark: mark, original_filename: `${mark}.nc1`, storage_key: `bom/P/Z/nc1/u0/${mark}-rev1.nc1`, file_size_bytes: 10, file_checksum_sha256: 'h' })
    inner.bom_nc_file.findMany = jest.fn().mockResolvedValue([stored('p1'), stored('p2')])
    await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A1']))
    expect(inner.bom_nc_file.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { dispatch_id: { in: [100] }, part_mark: { in: ['p1', 'p2'] } } }))
    expect(inner.bom_nc_file.createMany).toHaveBeenCalledWith({ data: [{ ...stored('p1'), dispatch_id: 500 }, { ...stored('p2'), dispatch_id: 500 }], skipDuplicates: true })
  })

  it('keeping A1 copies it verbatim (rev, qty, size, weight, attributes, slot, product) with its links; its parts p1 p2 come along, p3 is deleted', async () => {
    const { svc, inner } = fixture(zone())
    await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A1']))
    const asm = savedAsm(inner)
    expect(asm.map((a: any) => a.assembly_mark)).toEqual(['A9', 'A1'])
    expect(asm[1]).toMatchObject({ dispatch_id: 500, assembly_mark: 'A1', name: 'BRACE', qty: '18.000', weight_kg: '104.445', surface_area_m2: '3.2761', length_mm: '650.00', attributes: { k: 1 },
      status: 'ACTIVE', slot: null, rev: 2, rev_source: 'DISPATCH_NOTE', dn_status: 'changed', product_id: 55, match_status: 'MATCHED_CUSTOM' })
    const parts = savedParts(inner)
    expect(parts.map((p: any) => p.part_mark)).toEqual(['p9', 'p1', 'p2'])
    expect(parts[1]).toMatchObject({ part_mark: 'p1', description: 'PL', profile: 'L50x50', grade: 'SS400', qty: '4.000', length_mm: '194.00', weight_kg: '0.900', product_id: 66, match_status: 'MATCHED_STANDARD', status: 'ACTIVE' })
    // links: A9→p9 (uploaded list), A1→p1 qty 2 seq 3, A1→p2 qty 1 seq 4, onto the NEW row ids
    const ins = links(inner)
    const newIds = (await Promise.all(inner.bom_assembly.createManyAndReturn.mock.results.map((r: any) => r.value))).flat()
    const a1 = newIds.find((r: any) => r.assembly_mark === 'A1').id
    expect(ins.slice(1).every((l: any) => l.assembly_id === a1)).toBe(true)
    expect(ins).toHaveLength(3)
    expect(ins.slice(1).map((l: any) => [l.qty, l.sequence])).toEqual([['2.000', 3], ['1.000', 4]])
    expect(new Set(ins.map((l: any) => l.part_id)).size).toBe(3)
  })

  it('save with nothing kept deletes the missing marks like today (no copies)', async () => {
    const { svc, inner } = fixture(zone())
    await svc.upload(files, [], 1, 2, null, 1, 'combined', { revs: [] })
    expect(savedAsm(inner).map((a: any) => a.assembly_mark)).toEqual(['A9'])
    expect(savedParts(inner).map((p: any) => p.part_mark)).toEqual(['p9'])
    expect(inner.bom_dispatch.update.mock.calls[0][0].data).toMatchObject({ assembly_total: 1, part_total: 1 })
  })

  it('totals count the copies; copies are not sent to product matching; no NC file is asked for a kept PL part', async () => {
    const { svc, inner, matching } = fixture(zone())
    await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A1', 'A2']))
    expect(inner.bom_dispatch.update.mock.calls[0][0].data).toMatchObject({ assembly_total: 3, part_total: 4, status: 'complete' })
    // no NC file is sent at all and the upload still succeeds: copies skip the NC check
    expect(matching.matchAssemblies.mock.calls[0][1].map((r: any) => r.assembly_mark)).toEqual(['A9'])
    expect(matching.matchParts.mock.calls[0][1].map((r: any) => r.part_mark)).toEqual(['p9'])
  })

  it('a link goes to the zone\'s ACTIVE row when the part is not in this version (slot not replaced)', async () => {
    // A1 uses p1; p1 is not in the upload and is not a removed row either (it sits in the other slot, still ACTIVE)
    const z = zone()
    z.parts = [partRow(22, 'p2', ['A1'])]
    const { svc, inner } = fixture({ ...z, zoneActive: [partRow(77, 'p1', ['A1'], { dispatch_id: 90, slot: 'ACC' })] })
    await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A1']))
    const ins = links(inner)
    expect(ins.some((l: any) => l.part_id === 77 && l.qty === '2.000')).toBe(true)
  })

  it('400: keeping a mark that is not a removed row', async () => {
    const { svc, inner } = fixture(zone())
    await expect(svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A9']))).rejects.toThrow(new BadRequestException('A9: เก็บไว้ได้เฉพาะ mark ที่ถูกลบออกจาก BOM'))
    await expect(svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll([], ['p9']))).rejects.toThrow(BadRequestException)
    expect(inner.bom_dispatch.create).not.toHaveBeenCalled()
  })

  it('rule 1: a kept assembly using a part whose data changed in this upload → keep_block + 400', async () => {
    const z = zone()
    z.parser = parserOf([fileAsm('A9')], [filePart('p9'), filePart('p1', { profile: 'L60x60' })], [['A9', 'p9']])
    const { svc } = fixture(z)
    const r = await svc.preview(files, [], 'combined', scope)
    expect(r.review.rows.find(x => x.mark === 'A1')!.keep_block).toBe('p1')
    expect(r.review.rows.find(x => x.mark === 'A2')!.keep_block).toBeNull()
    await expect(svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A1']))).rejects.toThrow(new BadRequestException('A1: เก็บไว้ไม่ได้ — part p1 เปลี่ยน'))
    await expect(svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A2']))).resolves.toBeDefined()
  })

  it('rule 1 uses the same rounding as partConflicts: 0.9 vs 0.9004 kg is not a change', async () => {
    const z = zone()
    z.parser = parserOf([fileAsm('A9')], [filePart('p9'), filePart('p1', { weight_kg: 0.9004 })], [['A9', 'p9']])
    const { svc } = fixture(z)
    const r = await svc.preview(files, [], 'combined', scope)
    expect(r.review.rows.find(x => x.mark === 'A1')!.keep_block).toBeNull()
  })

  it('400: kept and renamed in the same save', async () => {
    const { svc } = fixture(zone())
    await expect(svc.upload(files, [], 1, 2, null, 1, 'combined', { ...keepAll(['A1']), renames: [{ kind: 'ASSEMBLY', from_mark: 'A1', to_mark: 'A9' }] }))
      .rejects.toThrow(new BadRequestException('A1: เลือกทั้ง เก็บไว้ และ เปลี่ยน mark ไม่ได้'))
  })

  it('rule 2: a part the Assembly Part List names but the Part List lacks is a decision row (not auto-kept); the assembly is not seen as changed', async () => {
    const z = {
      asm: [asmRow(11, 'A5', [[1, 'p1']])],
      parts: [partRow(21, 'p1', ['A5'])],
      parser: parserOf([fileAsm('A5')], [filePart('p9')], [['A5', 'p1']]),
    }
    const { svc } = fixture(z)
    const r = await svc.preview(files, [], 'combined', scope)
    const p1 = r.review.parts.find(x => x.mark === 'p1')!
    expect(p1).toMatchObject({ kind: 'removed', still_used: true, apl_used_by: ['A5'], prev_id: 21 })
    expect(r.unmatchedPartMarks).toEqual([]) // it has previous data, so it is a decision, not a junction mismatch
    expect(r.review.rows.find(x => x.mark === 'A5')).toBeUndefined() // unchanged → hidden
  })

  it('rule 2 save: kept → the new A5 links to the kept copy; deleted → link dropped and A5 rev goes up', async () => {
    const z = () => ({ asm: [asmRow(11, 'A5', [[1, 'p1']])], parts: [partRow(21, 'p1', ['A5'])], parser: parserOf([fileAsm('A5')], [filePart('p9')], [['A5', 'p1']]) })
    const kept = fixture(z())
    await kept.svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll([], ['p1']))
    expect(savedParts(kept.inner).map((p: any) => p.part_mark)).toEqual(['p9', 'p1'])
    expect(links(kept.inner)).toHaveLength(1)
    expect(savedAsm(kept.inner)[0]).toMatchObject({ assembly_mark: 'A5', rev: 2 })

    const dropped = fixture(z())
    await dropped.svc.upload(files, [], 1, 2, null, 1, 'combined', { revs: [] })
    expect(savedParts(dropped.inner).map((p: any) => p.part_mark)).toEqual(['p9'])
    expect(links(dropped.inner)).toHaveLength(0)
    expect(savedAsm(dropped.inner)[0]).toMatchObject({ assembly_mark: 'A5', rev: 3 }) // parts changed (link dropped) → rev + 1
  })

  it('rule 2 exception: the same part is also used by a kept assembly → auto-kept even without a part keep', async () => {
    const z = {
      asm: [asmRow(11, 'A5', [[1, 'p1']]), asmRow(12, 'A1', [[1, 'p1']])],
      parts: [partRow(21, 'p1', ['A5', 'A1'])],
      parser: parserOf([fileAsm('A5')], [filePart('p9')], [['A5', 'p1']]),
    }
    const { svc, inner } = fixture(z)
    await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A1']))
    expect(savedParts(inner).map((p: any) => p.part_mark)).toEqual(['p9', 'p1'])
    expect(savedAsm(inner)[0]).toMatchObject({ assembly_mark: 'A5', rev: 2 }) // A5 still linked to p1 → unchanged
  })

  it('a part with no previous data anywhere stays a junction mismatch', async () => {
    const z = { asm: [asmRow(11, 'A5', [[1, 'p1']])], parts: [partRow(21, 'p1', ['A5'])], parser: parserOf([fileAsm('A5')], [filePart('p9')], [['A5', 'ghost']]) }
    const { svc } = fixture(z)
    const r = await svc.preview(files, [], 'combined', scope)
    expect(r.unmatchedPartMarks).toEqual(['ghost'])
  })

  it('rule 3: rows from the pre-shop can be kept on the first Full shop — copied like any other', async () => {
    const z = {
      asm: [], parts: [],
      preAsm: [asmRow(31, 'A1', [[2, 'p1']], { dispatch_id: 95, rev: 0, rev_source: 'NEW' })],
      preParts: [partRow(41, 'p1', ['A1'], { dispatch_id: 95 })],
      parser: parserOf([fileAsm('A9')], [filePart('p9')], [['A9', 'p9']]),
    }
    const { svc, inner } = fixture(z)
    const r = await svc.preview(files, [], 'combined', scope)
    expect(r.review.rows.find(x => x.mark === 'A1')).toMatchObject({ kind: 'removed', prev_id: 31, keep_block: null, prev_rev: null })
    await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A1']))
    expect(savedAsm(inner).map((a: any) => a.assembly_mark)).toEqual(['A9', 'A1'])
    expect(savedParts(inner).map((p: any) => p.part_mark)).toEqual(['p9', 'p1'])
    expect(links(inner)).toHaveLength(2)
  })

  it('kept rows feed paint / progress carry-forward through assemblyIdByMark and their source version', async () => {
    const { svc, prisma } = fixture(zone())
    const progress = jest.spyOn(svc as any, 'carryForwardProgress').mockResolvedValue(undefined)
    const paint = jest.spyOn(svc as any, 'carryForwardPaintConfig').mockResolvedValue(undefined)
    await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A1']))
    for (const spy of [progress, paint]) {
      const [, , , , map, from] = spy.mock.calls[0] as any[]
      expect([...map.keys()]).toEqual(['A9', 'A1'])
      expect(from).toEqual([100])
    }
    expect(prisma).toBeDefined()
  })

  // Kept part total qty follows the new version (Tao 2026-12-10, option a): bom_part.qty = Σ assembly qty × link qty (per set)
  describe('kept part qty', () => {
    const qtyOf = async (inner: any, mark: string) => {
      const rows = (await Promise.all(inner.bom_part.createManyAndReturn.mock.results.map((r: any) => r.value))).flat()
      const id = rows.find((r: any) => r.part_mark === mark)?.id
      const call = inner.bom_part.update.mock.calls.find((c: any) => c[0].where.id === id)
      return call ? call[0].data.qty : undefined
    }
    const withQty = (mark: string, qty: number) => ({ ...fileAsm(mark), qty })

    it('DF1-like: the assembly qty drops 2 → 1, a part it uses and the Part List lacks (kept) halves 4 → 2', async () => {
      const z = { asm: [asmRow(11, 'A5', [[2, 'p1']], { qty: '2.000' })], parts: [partRow(21, 'p1', ['A5'], { qty: '4.000' })], parser: parserOf([withQty('A5', 1)], [filePart('p9')], [['A5', 'p1', 2]]) }
      const { svc, inner } = fixture(z)
      await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll([], ['p1']))
      expect(await qtyOf(inner, 'p1')).toBe(2)
    })

    it('data unchanged → the recomputed qty equals the old one', async () => {
      // A1 (qty 18) × 2 per set = 36 for p1; × 1 = 18 for p2
      const z = zone()
      z.parts = [partRow(21, 'p1', ['A1'], { qty: '36.000' }), partRow(22, 'p2', ['A1'], { qty: '18.000' }), partRow(23, 'p3', ['A2'])]
      const { svc, inner } = fixture(z)
      await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A1']))
      expect(await qtyOf(inner, 'p1')).toBe(36)
      expect(await qtyOf(inner, 'p2')).toBe(18)
    })

    it('shared part: ACTIVE assemblies of the other slot linking it count too', async () => {
      const z = { ...zone(), extraLinks: [{ part_id: 21, qty: '1.000', assembly: { qty: '5.000' } }] }
      z.parts = [partRow(21, 'p1', ['A1']), partRow(22, 'p2', ['A1']), partRow(23, 'p3', ['A2'])]
      const { svc, inner } = fixture(z)
      await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A1']))
      expect(await qtyOf(inner, 'p1')).toBe(41) // 18 × 2 + 5 × 1
    })

    it('parts of this upload\'s Part List are never recomputed', async () => {
      const { svc, inner } = fixture(zone())
      await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll(['A1']))
      expect(await qtyOf(inner, 'p9')).toBeUndefined()
      expect(savedParts(inner).find((p: any) => p.part_mark === 'p9').qty).toBe(4) // as the Part List / NC gave it
    })

    it('a kept part nothing links to any more keeps its old qty (team call L3)', async () => {
      const { svc, inner } = fixture(zone())
      await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll([], ['p3']))
      expect(savedParts(inner).find((p: any) => p.part_mark === 'p3')).toMatchObject({ qty: '4.000' })
      expect(await qtyOf(inner, 'p3')).toBeUndefined()
    })
  })
  // ── Manual parts (2026-12-10, features/bom-manual-parts-plan) ──
  describe('manual parts', () => {
    const asmP = [fileAsm('A9')]
    const withGap = (apl: [string, string, number?][] = [['A9', 'p9'], ['A9', 'p10', 2]]) => fixture({ ...zone(), parser: parserOf(asmP, [filePart('p9')], apl) })
    const row = (o: object = {}) => ({ part_mark: 'p10', profile: 'L50x50', weight_kg: 1.5, qty: 36, length_mm: 300, ...o })
    const errOf = async (p: Promise<unknown>) => { try { await p } catch (e: any) { return e.getResponse() } return null }

    it('preview: a part the Part List lacks is unmatched, with a prefill (qty = assembly qty × per-assembly qty)', async () => {
      const { svc } = withGap()
      const r = await svc.preview(files, [], 'combined', scope)
      expect(r.unmatchedPartMarks).toEqual(['p10'])
      expect(r.manual_prefill).toMatchObject([{ part_mark: 'p10', qty: 36, used_by: ['A9 ×2'], nc_file: null, slot: null }])
    })

    it('save: unmatched parts → 400 APL_UNMATCHED, nothing written (no transaction, no storage)', async () => {
      const { svc, prisma } = withGap()
      const body = await errOf(svc.upload(files, [], 1, 2, null, 1, 'combined', { revs: [] }))
      expect(body).toMatchObject({ code: 'APL_UNMATCHED', unmatched_assemblies: [], unmatched_parts: ['p10'] })
      expect(prisma.$transaction).not.toHaveBeenCalled()
    })

    it('an assembly the Assembly List lacks is still refused when manual rows are sent', async () => {
      const { svc, prisma } = withGap([['A9', 'p9'], ['Z1', 'p10']])
      const body = await errOf(svc.upload(files, [], 1, 2, null, 1, 'combined', { revs: [], manual: [row()] }))
      expect(body).toMatchObject({ code: 'APL_UNMATCHED', unmatched_assemblies: ['Z1'] })
      expect(prisma.$transaction).not.toHaveBeenCalled()
      const pv = await svc.preview(files, [], 'combined', scope, [row()])
      expect(pv.unmatchedAssemblyMarks).toEqual(['Z1'])
    })

    it('manual rows close the gap: saved like Part List rows (links, qty, manual_entry with changes vs the server prefill, nc_missing for a plate)', async () => {
      const { svc, inner } = withGap()
      const pv = await svc.preview(files, [], 'combined', scope, [row()])
      expect(pv.unmatchedPartMarks).toEqual([])
      await svc.upload(files, [], 1, 2, null, 1, 'combined', { revs: [], userName: 'tao', manual: [row({ profile: 'PL10x100' })] })
      const p10 = savedParts(inner).find((p: any) => p.part_mark === 'p10')
      expect(p10).toMatchObject({ profile: 'PL10x100', qty: 36, length_mm: 300, weight_kg: 1.5 })
      expect(p10.attributes.nc_missing).toBe(true)
      expect(p10.attributes.manual_entry).toMatchObject({ by: { id: 1, name: 'tao' } })
      expect(p10.attributes.manual_entry.changes).toEqual([
        { field: 'profile', old: null, new: 'PL10x100' }, { field: 'length_mm', old: null, new: 300 }, { field: 'weight_kg', old: null, new: 1.5 },
      ])
      expect(typeof p10.attributes.manual_entry.at).toBe('string')
      expect(links(inner)).toHaveLength(2) // A9→p9 and A9→p10
    })

    it('an NC file of a manual mark counts as matching: no NC_NO_PART, NC qty wins, not nc_missing', async () => {
      const { svc, inner } = withGap()
      const pv = await svc.preview(files, [makeNcInput('p10', 5)], 'combined', scope)
      expect(pv.manual_prefill[0]).toMatchObject({ part_mark: 'p10', nc_file: 'p10.nc1', qty: 5 }) // first look: the NC is not an error yet
      await svc.upload(files, [makeNcInput('p10', 5)], 1, 2, null, 1, 'combined', { revs: [], manual: [row({ profile: 'PL10x100', length_mm: undefined })] })
      const p10 = savedParts(inner).find((p: any) => p.part_mark === 'p10')
      expect(p10.qty).toBe(5)
      expect(p10.attributes.nc_missing).toBeUndefined()
      expect(p10.attributes.manual_entry).toBeDefined()
    })

    it('an NC file for a mark in no list at all is still NC_NO_PART', async () => {
      const { svc } = withGap()
      expect(await errOf(svc.upload(files, [makeNcInput('p77')], 1, 2, null, 1, 'combined', { revs: [], manual: [row()] }))).toMatchObject({ code: 'NC_NO_PART' })
    })

    it('a manual row for a mark nothing needs, or sent twice → 400 MANUAL_PARTS_INVALID (preview too)', async () => {
      const { svc, prisma } = withGap()
      expect(await errOf(svc.upload(files, [], 1, 2, null, 1, 'combined', { revs: [], manual: [row(), row({ part_mark: 'p9' })] }))).toMatchObject({ code: 'MANUAL_PARTS_INVALID', not_needed: ['p9'] })
      expect(await errOf(svc.preview(files, [], 'combined', scope, [row(), row()]))).toMatchObject({ code: 'MANUAL_PARTS_INVALID', duplicates: ['p10'] })
      expect(prisma.$transaction).not.toHaveBeenCalled()
    })

    it('BDT-D-08: Length is required on a manual part without an NC file (MANUAL_LENGTH_REQUIRED)', async () => {
      const { svc } = withGap()
      expect(await errOf(svc.preview(files, [], 'combined', scope, [row({ length_mm: undefined })]))).toMatchObject({ code: 'MANUAL_PARTS_INVALID', missing_length: ['p10'] })
    })

    it('the stored manual part is not unmatched next time when the Part List has it; a kept one stays Manual (rule 2 copies attributes)', async () => {
      const kept = partRow(31, 'p10', ['A9'], { attributes: { manual_entry: { by: { id: 1, name: 'tao' }, at: 't', changes: [] } } })
      const { svc, inner } = fixture({ ...zone(), parts: [...zone().parts, kept], parser: parserOf(asmP, [filePart('p9')], [['A9', 'p9'], ['A9', 'p10']]), zoneActive: [kept] })
      const pv = await svc.preview(files, [], 'combined', scope)
      expect(pv.unmatchedPartMarks).toEqual([]) // rule 2: the zone still holds it
      await svc.upload(files, [], 1, 2, null, 1, 'combined', keepAll([], ['p10']))
      expect(savedParts(inner).find((p: any) => p.part_mark === 'p10').attributes.manual_entry).toBeDefined()
    })
  })
})
