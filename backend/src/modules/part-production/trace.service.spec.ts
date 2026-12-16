import { BadRequestException, NotFoundException } from '@nestjs/common'
import { TraceService } from './trace.service'

// In-memory tables with a tiny `where` matcher (equality, { in }, { equals, mode: insensitive }); rows carry the
// nested objects TraceService selects. Scenario (heat H-1):
//   plate 1 (H-1) ─CO 11 cut→ tags 101 (web W1) + 102 (stiffener S1), remnant plate 2 (parent 1, source CO 11)
//   plate 2 ─CO 12 cut→ tag 103 (flange F1)
//   KI 201 Kit-BU A1 ×1: tags 101 + 103 → BU piece 301 → KI 202 Kit-FIT A1 ×1: BU 301 + tag 102
//   KI 203 Kit-BU A1 VOID (tag 101) — shown with its status
//   plate 3 (other heat H-2) ─CO 13→ tag 104 → KI 204 Kit-FIT B1 — never reached from H-1
function world() {
  const t = {
    pp_plate: [
      { id: 1, heat_no: 'H-1', production_lot: null, grade: 'SS400', thick_mm: '12', source_type: 'MILL_PLATE', status: 'CONSUMED', parent_plate_id: null, source_co_id: null },
      { id: 2, heat_no: null, production_lot: null, grade: 'SS400', thick_mm: '12', source_type: 'REMNANT', status: 'CONSUMED', parent_plate_id: 1, source_co_id: 11 },
      { id: 3, heat_no: 'H-2', production_lot: 'LOT-9', grade: 'SS400', thick_mm: '10', source_type: 'MILL_PLATE', status: 'CONSUMED', parent_plate_id: null, source_co_id: null },
    ],
    pp_cutting_order: [
      { id: 11, status: 'CUT', plate_id: 1, cut_at: new Date('2026-12-01'), nesting: { cuttingplan_number: 'CP-1' } },
      { id: 12, status: 'CUT', plate_id: 2, cut_at: new Date('2026-12-02'), nesting: { cuttingplan_number: 'CP-2' } },
      { id: 13, status: 'CUT', plate_id: 3, cut_at: new Date('2026-12-03'), nesting: { cuttingplan_number: 'CP-3' } },
    ],
    pp_part_tag: [
      { id: 101, co_id: 11, qty: 1, qty_sorted: 1, qty_issued: 1, order_part: { drawing_part_no_version_no: 'W1' } },
      { id: 102, co_id: 11, qty: 1, qty_sorted: 1, qty_issued: 1, order_part: { drawing_part_no_version_no: 'S1' } },
      { id: 103, co_id: 12, qty: 2, qty_sorted: 2, qty_issued: 2, order_part: { drawing_part_no_version_no: 'F1' } },
      { id: 104, co_id: 13, qty: 1, qty_sorted: 1, qty_issued: 1, order_part: { drawing_part_no_version_no: 'X1' } },
    ],
    pp_kit_issue: [
      { id: 201, stage: 'BU', sets: 1, status: 'ISSUED', project_id: 1, zone_id: 5, assembly_mark: 'A1', bom_assembly_id: 40, issued_at: new Date(), zone: { code: 'Z5' } },
      { id: 202, stage: 'FIT', sets: 1, status: 'ISSUED', project_id: 1, zone_id: 5, assembly_mark: 'A1', bom_assembly_id: 40, issued_at: new Date(), zone: { code: 'Z5' } },
      { id: 203, stage: 'BU', sets: 1, status: 'VOID', project_id: 1, zone_id: 5, assembly_mark: 'A1', bom_assembly_id: 40, issued_at: new Date(), zone: { code: 'Z5' } },
      { id: 204, stage: 'FIT', sets: 1, status: 'ISSUED', project_id: 1, zone_id: 5, assembly_mark: 'B1', bom_assembly_id: 41, issued_at: new Date(), zone: { code: 'Z5' } },
    ],
    pp_kit_issue_line: [
      { id: 1, issue_id: 201, tag_id: 101, bu_piece_id: null, part_mark: 'W1', qty: 1 },
      { id: 2, issue_id: 201, tag_id: 103, bu_piece_id: null, part_mark: 'F1', qty: 2 },
      { id: 3, issue_id: 202, tag_id: null, bu_piece_id: 301, part_mark: 'A1', qty: 1 },
      { id: 4, issue_id: 202, tag_id: 102, bu_piece_id: null, part_mark: 'S1', qty: 1 },
      { id: 5, issue_id: 203, tag_id: 101, bu_piece_id: null, part_mark: 'W1', qty: 1 },
      { id: 6, issue_id: 204, tag_id: 104, bu_piece_id: null, part_mark: 'X1', qty: 1 },
    ],
    pp_bu_piece: [
      { id: 301, status: 'ISSUED', project_id: 1, zone_id: 5, assembly_mark: 'A1', kit_issue_id: 201, location: 'FIT/WIP', done_at: new Date() },
      { id: 302, status: 'VOID', project_id: 1, zone_id: 5, assembly_mark: 'A1', kit_issue_id: 203, location: 'BU/Line', done_at: null },
    ],
    pp_assembly_piece: [
      { id: 501, code: 'A1/001', serial_no: 1, status: 'ACTIVE', kit_issue_id: 202, bu_piece_id: 301, zone_id: 5, assembly_mark: 'A1', project_id: 1 },
      { id: 502, code: 'B1/001', serial_no: 1, status: 'ACTIVE', kit_issue_id: 204, bu_piece_id: null, zone_id: 5, assembly_mark: 'B1', project_id: 1 },
      { id: 503, code: 'C1/001', serial_no: 1, status: 'ACTIVE', kit_issue_id: null, bu_piece_id: null, zone_id: 5, assembly_mark: 'C1', project_id: 1 },
    ],
    bom_assembly: [
      { id: 40, assembly_mark: 'A1', status: 'SUPERSEDED', dispatch: { project_id: 1, zone_id: 5, zone: { code: 'Z5' } } },
      { id: 45, assembly_mark: 'a 1', status: 'ACTIVE', dispatch: { project_id: 1, zone_id: 5, zone: { code: 'Z5' } } },
      { id: 41, assembly_mark: 'B1', status: 'ACTIVE', dispatch: { project_id: 1, zone_id: 5, zone: { code: 'Z5' } } },
    ],
  }
  const match = (row: any, where: any): boolean => Object.entries(where ?? {}).every(([k, v]: [string, any]) => {
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('in' in v) return v.in.includes(row[k])
      if ('equals' in v) return String(row[k] ?? '').toLowerCase() === String(v.equals).toLowerCase()
      return match(row[k], v) // nested relation filter (dispatch: { zone_id: { in } })
    }
    return row[k] === v
  })
  const table = (rows: any[], extra: (r: any) => any = r => r) => ({
    findMany: jest.fn(async ({ where }: any) => rows.filter(r => match(r, where)).map(extra)),
    findUnique: jest.fn(async ({ where }: any) => { const r = rows.find(x => match(x, where)); return r ? extra(r) : null }),
  })
  const prisma: any = {
    pp_plate: table(t.pp_plate),
    pp_cutting_order: table(t.pp_cutting_order),
    pp_part_tag: table(t.pp_part_tag),
    pp_kit_issue_line: table(t.pp_kit_issue_line),
    pp_kit_issue: table(t.pp_kit_issue, i => ({ ...i, lines: t.pp_kit_issue_line.filter(l => l.issue_id === i.id) })),
    pp_bu_piece: table(t.pp_bu_piece),
    pp_assembly_piece: table(t.pp_assembly_piece),
    bom_assembly: table(t.bom_assembly),
  }
  return new TraceService(prisma)
}

describe('TraceService', () => {
  it('heat → plate → remnant → CO → tags → Kit-BU → BU piece → Kit-FIT → assembly', async () => {
    const r = await world().byHeat({ heat_no: 'h-1' })
    expect(r.query).toEqual({ heat_no: 'h-1', production_lot: null })
    expect(r.plates.map(p => [p.code, p.parent_plate_id])).toEqual([['BP-000001', null], ['BP-000002', 1]])
    expect(r.cutting_orders.map(c => c.code)).toEqual(['CO-000011', 'CO-000012'])
    expect(r.tags.map(t => [t.id, t.mark])).toEqual([[101, 'W1'], [102, 'S1'], [103, 'F1']]) // 103 came off the remnant
    expect(r.kit_issues.map(i => [i.code, i.stage, i.status])).toEqual([['KI-000201', 'BU', 'ISSUED'], ['KI-000202', 'FIT', 'ISSUED'], ['KI-000203', 'BU', 'VOID']])
    expect(r.bu_pieces.map(p => [p.code, p.kit_issue_id, p.status])).toEqual([['BU-000301', 201, 'ISSUED'], ['BU-000302', 203, 'VOID']])
    expect(r.kit_issues.find(i => i.id === 202)!.lines).toContainEqual({ tag_id: null, bu_piece_id: 301, part_mark: 'A1', qty: 1 })
    // one assembly reached, re-pointed to the ACTIVE BOM row of the same zone + mark (marks compared by markKey)
    expect(r.assemblies).toEqual([{ project_id: 1, zone_id: 5, zone_code: 'Z5', assembly_mark: 'A1', bom_assembly_id: 45, kit_issue_ids: [201, 202, 203] }])
  })

  it('production lot works too; an unknown heat gives an empty graph; neither → 400', async () => {
    const svc = world()
    const lot = await svc.byHeat({ production_lot: 'lot-9' })
    expect(lot.assemblies.map(a => a.assembly_mark)).toEqual(['B1'])
    const none = await svc.byHeat({ heat_no: 'nope' })
    expect(none).toMatchObject({ plates: [], cutting_orders: [], tags: [], kit_issues: [], bu_pieces: [], assemblies: [] })
    await expect(svc.byHeat({})).rejects.toBeInstanceOf(BadRequestException)
  })

  it('assembly → Kit-FIT → BU piece → Kit-BU → tags → COs → remnant → original heat plate', async () => {
    const r = await world().byAssembly(45)
    expect(r.assembly).toEqual({ id: 45, assembly_mark: 'a 1', status: 'ACTIVE', project_id: 1, zone_id: 5, zone_code: 'Z5' })
    expect(r.kit_issues.map(i => i.id)).toEqual([201, 202, 203])
    expect(r.bu_pieces.map(p => p.id)).toEqual([301, 302])
    expect(r.tags.map(t => t.id)).toEqual([101, 102, 103])
    expect(r.cutting_orders.map(c => c.id)).toEqual([11, 12])
    expect(r.plates.map(p => [p.id, p.heat_no])).toEqual([[1, 'H-1'], [2, null]]) // remnant 2 walks up to heat plate 1
    expect(r.plates.find(p => p.id === 2)).toMatchObject({ parent_plate_id: 1, source_co_id: 11, source_type: 'REMNANT' })
  })

  it('reverse trace does not leak other assemblies', async () => {
    const r = await world().byAssembly(41)
    expect(r.kit_issues.map(i => i.id)).toEqual([204])
    expect(r.plates.map(p => p.heat_no)).toEqual(['H-2'])
    expect(r.bu_pieces).toEqual([])
  })

  it('graph carries assembly_pieces of the issues reached (heat and assembly)', async () => {
    const svc = world()
    const piece = { id: 501, code: 'A1/001', serial_no: 1, status: 'ACTIVE', kit_issue_id: 202, bu_piece_id: 301, zone_id: 5, assembly_mark: 'A1' }
    expect((await svc.byHeat({ heat_no: 'H-1' })).assembly_pieces).toEqual([piece])
    expect((await svc.byAssembly(45)).assembly_pieces).toEqual([piece])
  })

  it('assembly piece → its Kit-FIT + paired BU piece + Kit-BU only; precision PIECE for 1 set', async () => {
    const r = await world().byAssemblyPiece(501)
    expect(r.assembly_piece).toMatchObject({ id: 501, code: 'A1/001', kit_issue_id: 202, bu_piece_id: 301 })
    expect(r.trace_precision).toBe('PIECE')
    expect(r.kit_issues.map(i => i.id)).toEqual([201, 202]) // VOID Kit-BU 203 and BU 302 are out of scope
    expect(r.bu_pieces.map(p => p.id)).toEqual([301])
    expect(r.tags.map(t => t.id)).toEqual([101, 102, 103])
    expect(r.plates.map(p => p.id)).toEqual([1, 2])
    expect(r.assembly_pieces.map(p => p.id)).toEqual([501])
  })

  it('precision is ISSUE when the Kit-FIT issue has several sets; a manual piece has an empty graph; unknown id → 404', async () => {
    const svc = world()
    ;(svc as any).prisma.pp_kit_issue.findMany.mockImplementationOnce(async () => [{ id: 202, stage: 'FIT', sets: 2, status: 'ISSUED', project_id: 1, zone_id: 5, assembly_mark: 'A1', bom_assembly_id: 40, issued_at: new Date(), zone: { code: 'Z5' }, lines: [] }])
    expect((await svc.byAssemblyPiece(501)).trace_precision).toBe('ISSUE')
    const manual = await svc.byAssemblyPiece(503)
    expect(manual.trace_precision).toBe('PIECE')
    expect(manual).toMatchObject({ plates: [], tags: [], kit_issues: [], bu_pieces: [] })
    await expect(svc.byAssemblyPiece(999)).rejects.toBeInstanceOf(NotFoundException)
  })
})
