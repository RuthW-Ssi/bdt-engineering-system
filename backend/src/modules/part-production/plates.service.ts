import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { createHash } from 'crypto'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { logPpChanges, PP_ENTITY, PpChange } from './pp-history'
import {
  buildPlateTemplate, DEFAULT_PLATE_LOCATION, parsePlateWorkbook, ParsedPlateRow, PlateRowError,
} from './plate-import-parser'
import { PlateListQueryDto } from './dto/plate.dto'
import { LOCATION_KIND } from './locations'
import { STOCK_MOVE_REASON, STOCK_REF, StockMoveInput, writeStockMoves } from './stock-moves'

export const plateCode = (id: number) => `BP-${String(id).padStart(6, '0')}`
const num = (v: unknown) => (v == null ? null : Number(v))

// Fields an import may change on an existing AVAILABLE plate (location only when the file gives one).
const IMPORT_FIELDS = [
  'source_type', 'grade', 'thick_mm', 'width_mm', 'length_mm', 'weight_kg', 'heat_no', 'coil_no',
  'production_lot', 'mill_cert_no', 'supplier', 'grn_ref', 'location', 'remark',
] as const
const NUMERIC_FIELDS = new Set(['thick_mm', 'width_mm', 'length_mm', 'weight_kg'])

type PlateRow = Prisma.pp_plateGetPayload<Record<string, never>>

function serialize(p: PlateRow) {
  return {
    ...p,
    code: plateCode(p.id),
    thick_mm: num(p.thick_mm), width_mm: num(p.width_mm), length_mm: num(p.length_mm), weight_kg: num(p.weight_kg),
  }
}

export interface PlateImportResult {
  ok: boolean
  dry_run: boolean
  import_id: number | null
  row_count: number
  created_count: number
  updated_count: number
  skipped_count: number
  unchanged_count: number
  errors: PlateRowError[]
  warnings: PlateRowError[]
  preview: { row: number; source_plate_no: string; action: 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'SKIP'; changes?: string[] }[]
}

// Plate stock (pp_plate) and Excel import.
@Injectable()
export class PlatesService {
  constructor(private readonly prisma: PrismaService) {}

  template(): Buffer {
    return buildPlateTemplate()
  }

  async list(q: PlateListQueryDto) {
    const page = q.page ?? 1
    const size = q.page_size ?? 50
    const where: Prisma.pp_plateWhereInput = {}
    if (q.status) where.status = q.status
    if (q.grade) where.grade = { equals: q.grade, mode: 'insensitive' }
    if (q.thick_mm !== undefined) where.thick_mm = q.thick_mm
    if (q.heat_no) where.heat_no = { contains: q.heat_no, mode: 'insensitive' }
    const term = q.q?.trim()
    if (term) {
      const or: Prisma.pp_plateWhereInput[] = [
        { source_plate_no: { contains: term, mode: 'insensitive' } },
        { heat_no: { contains: term, mode: 'insensitive' } },
        { coil_no: { contains: term, mode: 'insensitive' } },
        { production_lot: { contains: term, mode: 'insensitive' } },
      ]
      const bp = /^bp-?0*(\d{1,9})$/i.exec(term)
      if (bp) or.push({ id: Number(bp[1]) })
      where.OR = or
    }
    const [total, items] = await Promise.all([
      this.prisma.pp_plate.count({ where }),
      this.prisma.pp_plate.findMany({ where, orderBy: { id: 'desc' }, skip: (page - 1) * size, take: size }),
    ])
    return { items: items.map(serialize), total, page, page_size: size }
  }

  async get(id: number) {
    const p = await this.prisma.pp_plate.findUnique({
      where: { id },
      include: {
        parent_plate: { select: { id: true, source_plate_no: true } },
        child_plates: { select: { id: true, length_mm: true, width_mm: true, status: true } },
        cutting_order: { select: { id: true, status: true, nesting_id: true } },
        import: { select: { id: true, file_name: true, create_date: true } },
      },
    })
    if (!p) throw new NotFoundException(`Plate ${id} not found`)
    const history = await this.prisma.cutting_plan_change.findMany({
      where: { entity: PP_ENTITY.PLATE, entity_id: id },
      orderBy: { id: 'desc' },
      take: 200,
      select: { id: true, field: true, old_value: true, new_value: true, changed_at: true, changed_by: { select: { id: true, login: true, name: true } } },
    })
    const { parent_plate, child_plates, cutting_order, import: imp, ...rest } = p
    return {
      ...serialize(rest as PlateRow),
      parent_plate: parent_plate && { ...parent_plate, code: plateCode(parent_plate.id) },
      child_plates: child_plates.map(c => ({ ...c, code: plateCode(c.id), length_mm: num(c.length_mm), width_mm: num(c.width_mm) })),
      cutting_order,
      import: imp,
      history,
    }
  }

  /** All-or-nothing import. dry_run (or any row error) writes nothing. */
  async importPlates(file: { originalname: string; buffer: Buffer }, dryRun: boolean, uid: number): Promise<PlateImportResult> {
    // Unknown / deactivated location = a row error listing the valid codes (the FK would otherwise surface as a 500).
    const valid = await this.prisma.pp_location.findMany({ where: { kind: LOCATION_KIND.PLATE_WH, active: true }, orderBy: { code: 'asc' }, select: { code: true } })
    const { rows, errors } = parsePlateWorkbook(file.buffer, valid.map(l => l.code))
    const empty: PlateImportResult = {
      ok: false, dry_run: dryRun, import_id: null, row_count: rows.length, created_count: 0, updated_count: 0,
      skipped_count: 0, unchanged_count: 0, errors, warnings: [], preview: [],
    }
    if (errors.length) {
      if (dryRun) return empty
      throw new BadRequestException({ message: `ไฟล์มี ${errors.length} ข้อผิดพลาด — ไม่นำเข้าสักแถว`, errors })
    }

    const existing = await this.prisma.pp_plate.findMany({ where: { source_plate_no: { in: rows.map(r => r.source_plate_no) } } })
    const byNo = new Map(existing.map(p => [p.source_plate_no!.toUpperCase(), p]))
    const plan = rows.map(r => {
      const cur = byNo.get(r.source_plate_no.toUpperCase())
      if (!cur) return { r, cur: null, action: 'CREATE' as const, changes: [] as PpChange[] }
      if (cur.status !== 'AVAILABLE') return { r, cur, action: 'SKIP' as const, changes: [] }
      const changes = diffPlate(cur, r)
      return { r, cur, action: changes.length ? ('UPDATE' as const) : ('UNCHANGED' as const), changes }
    })

    const result: PlateImportResult = {
      ...empty,
      ok: true,
      row_count: rows.length,
      created_count: plan.filter(p => p.action === 'CREATE').length,
      updated_count: plan.filter(p => p.action === 'UPDATE').length,
      unchanged_count: plan.filter(p => p.action === 'UNCHANGED').length,
      skipped_count: plan.filter(p => p.action === 'SKIP').length,
      warnings: plan.filter(p => p.action === 'SKIP').map(p => ({
        row: p.r.row,
        message: `${p.r.source_plate_no} เป็นสถานะ ${p.cur!.status} — ข้ามไม่แก้ไข`,
      })),
      preview: plan.map(p => ({
        row: p.r.row, source_plate_no: p.r.source_plate_no, action: p.action,
        ...(p.action === 'UPDATE' ? { changes: p.changes.map(c => c.field) } : {}),
      })),
    }
    if (dryRun) return result

    const checksum = createHash('sha256').update(file.buffer).digest('hex')
    // ponytail: one interactive tx for up to 2,000 rows (~2 queries each); timeout raised so a full file cannot half-commit.
    const importId = await this.prisma.$transaction(async tx => {
      const imp = await tx.pp_plate_import.create({
        data: {
          file_name: file.originalname.slice(0, 255), checksum, row_count: rows.length,
          created_count: result.created_count, updated_count: result.updated_count,
          skipped_count: result.skipped_count + result.unchanged_count, create_uid: uid,
        },
      })
      const moves: StockMoveInput[] = []
      for (const p of plan) {
        if (p.action === 'CREATE') {
          const r = p.r
          const created = await tx.pp_plate.create({
            data: {
              source_plate_no: r.source_plate_no, source_type: r.source_type, grade: r.grade,
              thick_mm: r.thick_mm, width_mm: r.width_mm, length_mm: r.length_mm, weight_kg: r.weight_kg,
              heat_no: r.heat_no, coil_no: r.coil_no, production_lot: r.production_lot,
              mill_cert_no: r.mill_cert_no, supplier: r.supplier, grn_ref: r.grn_ref,
              location: r.location ?? DEFAULT_PLATE_LOCATION, status: 'AVAILABLE', remark: r.remark,
              import_id: imp.id, create_uid: uid,
            },
          })
          moves.push({ plate_id: created.id, from: null, to: r.location ?? DEFAULT_PLATE_LOCATION, reason: STOCK_MOVE_REASON.TRANSFER, ref: { type: STOCK_REF.IMPORT, id: imp.id }, note: 'import', uid })
          await logPpChanges(tx, uid, { entity: PP_ENTITY.PLATE, entityId: created.id, field: 'status', oldValue: null, newValue: `AVAILABLE (import ${imp.id})` })
        } else if (p.action === 'UPDATE') {
          // Conditional on AVAILABLE so a plate reserved between preview and commit is not overwritten.
          const upd = await tx.pp_plate.updateMany({
            where: { id: p.cur!.id, status: 'AVAILABLE' },
            data: { ...updateData(p.r), write_uid: uid, import_id: imp.id },
          })
          if (upd.count === 0) throw new ConflictException(`Plate ${p.r.source_plate_no} changed status during import — retry`)
          if (p.r.location && p.r.location !== p.cur!.location) {
            moves.push({ plate_id: p.cur!.id, from: p.cur!.location, to: p.r.location, reason: STOCK_MOVE_REASON.TRANSFER, ref: { type: STOCK_REF.IMPORT, id: imp.id }, note: 'import', uid })
          }
          await logPpChanges(tx, uid, p.changes.map(c => ({ ...c, entityId: p.cur!.id })))
        }
      }
      await writeStockMoves(tx, moves)
      return imp.id
    }, { timeout: 120_000, maxWait: 10_000 })
    return { ...result, import_id: importId }
  }

  async withdraw(id: number, reason: string, uid: number) {
    return this.flip(id, 'AVAILABLE', 'WITHDRAWN', reason, uid)
  }

  async restore(id: number, reason: string, uid: number) {
    return this.flip(id, 'WITHDRAWN', 'AVAILABLE', reason, uid)
  }

  private async flip(id: number, from: string, to: string, reason: string, uid: number) {
    await this.prisma.$transaction(async tx => {
      const res = await tx.pp_plate.updateMany({ where: { id, status: from }, data: { status: to, write_uid: uid } })
      if (res.count === 0) {
        const cur = await tx.pp_plate.findUnique({ where: { id }, select: { status: true } })
        if (!cur) throw new NotFoundException(`Plate ${id} not found`)
        throw new ConflictException(`Plate is ${cur.status}; only ${from} plates can move to ${to}`)
      }
      await logPpChanges(tx, uid, [
        { entity: PP_ENTITY.PLATE, entityId: id, field: 'status', oldValue: from, newValue: to },
        { entity: PP_ENTITY.PLATE, entityId: id, field: 'status_reason', oldValue: null, newValue: reason },
      ])
    })
    return this.get(id)
  }
}

function valueOf(r: ParsedPlateRow, f: (typeof IMPORT_FIELDS)[number]): unknown {
  return r[f]
}

function diffPlate(cur: PlateRow, r: ParsedPlateRow): PpChange[] {
  const out: PpChange[] = []
  for (const f of IMPORT_FIELDS) {
    const next = valueOf(r, f)
    if (f === 'location' && next === null) continue // blank location keeps the current one
    const old = (cur as Record<string, unknown>)[f]
    const same = NUMERIC_FIELDS.has(f) ? Number(old) === Number(next) : (old ?? null) === (next ?? null)
    if (!same) out.push({ entity: PP_ENTITY.PLATE, entityId: cur.id, field: f, oldValue: old, newValue: next })
  }
  return out
}

function updateData(r: ParsedPlateRow): Prisma.pp_plateUncheckedUpdateManyInput {
  return {
    source_type: r.source_type, grade: r.grade, thick_mm: r.thick_mm, width_mm: r.width_mm, length_mm: r.length_mm,
    weight_kg: r.weight_kg, heat_no: r.heat_no, coil_no: r.coil_no, production_lot: r.production_lot,
    mill_cert_no: r.mill_cert_no, supplier: r.supplier, grn_ref: r.grn_ref, remark: r.remark,
    ...(r.location ? { location: r.location } : {}),
  }
}
