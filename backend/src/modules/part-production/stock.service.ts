import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../../prisma/prisma.service'
import { logPpChanges, PP_ENTITY, PpChange } from './pp-history'
import { coCode, plateCode, PLATE_STATUS } from './co-rules'
import { LOCATION_KIND } from './locations'
import { STOCK_ITEM_TYPE, STOCK_MOVE_REASON, writeStockMoves } from './stock-moves'
import { CreateLocationDto, QueryLocationsDto, QueryMovesDto, QueryStockDto, TransferDto, UpdateLocationDto } from './dto/stock.dto'

// Part Production P2 — locations, on-hand, move ledger, transfers (WP-A3). Plan p2-dev-plan.md §3.
// On-hand comes from the items' own state columns (pp_plate.location, pp_part_tag.kit_location, pp_bu_piece.location);
// every location change is one conditional update + one pp_stock_move + history rows in one transaction.

const PAGE_SIZE = 50
export const buCode = (id: number) => `BU-${String(id).padStart(6, '0')}`
const USER_SELECT = { select: { id: true, login: true, name: true } } as const

@Injectable()
export class StockService {
  constructor(private readonly prisma: PrismaService) {}

  // ── locations ─────────────────────────────────────────────────────────────

  listLocations(q: QueryLocationsDto) {
    return this.prisma.pp_location.findMany({
      where: { ...(q.kind ? { kind: q.kind } : {}), ...(q.active === 'true' ? { active: true } : {}) },
      orderBy: [{ kind: 'asc' }, { is_default: 'desc' }, { code: 'asc' }],
    })
  }

  async createLocation(uid: number, dto: CreateLocationDto) {
    const code = dto.code.trim()
    const name = dto.name.trim()
    if (!code || !name) throw new BadRequestException('code and name must not be blank')
    try {
      return await this.prisma.$transaction(async tx => {
        const loc = await tx.pp_location.create({ data: { code, name, kind: dto.kind, is_default: false, active: true, create_uid: uid } })
        await logPpChanges(tx, uid, { entity: PP_ENTITY.LOCATION, entityId: loc.id, field: 'created', newValue: `${code} (${dto.kind})` })
        return loc
      })
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(`Location code "${code}" already exists`)
      throw e
    }
  }

  async updateLocation(uid: number, id: number, dto: UpdateLocationDto) {
    const cur = await this.prisma.pp_location.findUnique({ where: { id } })
    if (!cur) throw new NotFoundException(`Location ${id} not found`)
    const name = dto.name?.trim()
    if (dto.name !== undefined && !name) throw new BadRequestException('name must not be blank')
    if (dto.active === false && cur.active && cur.is_default) throw new ConflictException(`${cur.code} is the default ${cur.kind} location and cannot be deactivated`)
    const data: Prisma.pp_locationUpdateManyMutationInput = {}
    const changes: PpChange[] = []
    if (name !== undefined && name !== cur.name) { data.name = name; changes.push({ entity: PP_ENTITY.LOCATION, entityId: id, field: 'name', oldValue: cur.name, newValue: name }) }
    if (dto.active !== undefined && dto.active !== cur.active) { data.active = dto.active; changes.push({ entity: PP_ENTITY.LOCATION, entityId: id, field: 'active', oldValue: cur.active, newValue: dto.active }) }
    if (!changes.length) return cur
    return this.prisma.$transaction(async tx => {
      // the default flag is in the condition so a concurrent change cannot slip a default into inactive
      const r = await tx.pp_location.updateMany({ where: { id, is_default: cur.is_default }, data })
      if (r.count === 0) throw new ConflictException(`Location ${cur.code} was just changed by someone else`)
      await logPpChanges(tx, uid, changes)
      return tx.pp_location.findUniqueOrThrow({ where: { id } })
    })
  }

  // ── on hand ───────────────────────────────────────────────────────────────

  /** kind omitted → all three. // ponytail: not paged; plates/tags/BU pieces in stock are in the low thousands, add paging if that changes. */
  async onHand(q: QueryStockDto) {
    const out: Record<string, unknown> = { location: q.location ?? null }
    if (!q.kind || q.kind === STOCK_ITEM_TYPE.PLATE) out.plates = await this.platesOnHand(q.location)
    if (!q.kind || q.kind === STOCK_ITEM_TYPE.TAG) out.tags = await this.tagsOnHand(q.location)
    if (!q.kind || q.kind === STOCK_ITEM_TYPE.BU) out.bu = await this.buOnHand(q.location)
    return out
  }

  private async platesOnHand(location?: string) {
    const rows = await this.prisma.pp_plate.findMany({
      where: { status: { in: [PLATE_STATUS.AVAILABLE, PLATE_STATUS.RESERVED, PLATE_STATUS.ISSUED] }, ...(location ? { location } : {}) },
      orderBy: [{ location: 'asc' }, { id: 'asc' }],
      select: { id: true, source_plate_no: true, source_type: true, grade: true, thick_mm: true, width_mm: true, length_mm: true, weight_kg: true, heat_no: true, status: true, location: true },
    })
    const items = rows.map(p => ({
      ...p, code: plateCode(p.id), thick_mm: Number(p.thick_mm), width_mm: Number(p.width_mm), length_mm: Number(p.length_mm), weight_kg: Number(p.weight_kg),
    }))
    return { total: items.length, by_location: tally(items, p => p.location, () => 1), items }
  }

  private async tagsOnHand(location?: string) {
    const rows = await this.prisma.pp_part_tag.findMany({
      where: { qty_sorted: { gt: 0 }, kit_location: location ?? { not: null } },
      orderBy: [{ kit_location: 'asc' }, { id: 'asc' }],
      select: {
        id: true, co_id: true, qty: true, qty_sorted: true, qty_issued: true, kit_location: true,
        order_part: { select: { drawing_part_no_version_no: true, tag_part: true, order_number: true, project_code: true } },
      },
    })
    // qty_sorted − qty_issued compares two columns, which Prisma cannot filter on — done here
    const items = rows.filter(t => t.qty_sorted > t.qty_issued).map(t => ({
      tag_id: t.id, co_id: t.co_id, co_code: coCode(t.co_id), part_mark: t.order_part.drawing_part_no_version_no, tag_part: t.order_part.tag_part,
      order_number: t.order_part.order_number, project_code: t.order_part.project_code,
      qty: t.qty, qty_sorted: t.qty_sorted, qty_issued: t.qty_issued, on_hand: t.qty_sorted - t.qty_issued, kit_location: t.kit_location,
    }))
    return { total: items.length, pieces: items.reduce((a, t) => a + t.on_hand, 0), by_location: tally(items, t => t.kit_location, t => t.on_hand), items }
  }

  private async buOnHand(location?: string) {
    const rows = await this.prisma.pp_bu_piece.findMany({
      where: { status: 'IN_STOCK', ...(location ? { location } : {}) },
      orderBy: [{ location: 'asc' }, { id: 'asc' }],
      select: { id: true, project_id: true, zone_id: true, assembly_mark: true, location: true, done_at: true },
    })
    const items = rows.map(b => ({ ...b, code: buCode(b.id) }))
    return { total: items.length, by_location: tally(items, b => b.location, () => 1), items }
  }

  // ── move ledger ───────────────────────────────────────────────────────────

  async moves(q: QueryMovesDto) {
    if (q.item_id !== undefined && !q.item_type) throw new BadRequestException('item_id needs item_type')
    const itemFilter: Prisma.pp_stock_moveWhereInput =
      q.item_type === STOCK_ITEM_TYPE.PLATE ? { item_type: 'PLATE', ...(q.item_id ? { plate_id: q.item_id } : {}) }
      : q.item_type === STOCK_ITEM_TYPE.TAG ? { item_type: 'TAG', ...(q.item_id ? { tag_id: q.item_id } : {}) }
      : q.item_type === STOCK_ITEM_TYPE.BU ? { item_type: 'BU', ...(q.item_id ? { bu_piece_id: q.item_id } : {}) }
      : {}
    const where: Prisma.pp_stock_moveWhereInput = {
      ...itemFilter,
      ...(q.reason ? { reason: q.reason } : {}),
      ...(q.location ? { OR: [{ from_location: q.location }, { to_location: q.location }] } : {}),
    }
    const page = q.page ?? 1
    const [total, rows] = await Promise.all([
      this.prisma.pp_stock_move.count({ where }),
      this.prisma.pp_stock_move.findMany({
        where, orderBy: { id: 'desc' }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE,
        include: { move_user: USER_SELECT },
      }),
    ])
    return {
      total, page, page_size: PAGE_SIZE,
      items: rows.map(m => ({
        ...m,
        item_id: m.plate_id ?? m.tag_id ?? m.bu_piece_id,
        item_code: m.plate_id ? plateCode(m.plate_id) : m.bu_piece_id ? buCode(m.bu_piece_id) : null,
      })),
    }
  }

  // ── transfer ──────────────────────────────────────────────────────────────

  async transfer(uid: number, dto: TransferDto) {
    const to = await this.prisma.pp_location.findUnique({ where: { code: dto.to_location } })
    if (!to) throw new BadRequestException(`Unknown location "${dto.to_location}"`)
    if (!to.active) throw new BadRequestException(`Location ${to.code} is deactivated`)
    const wantKind = { PLATE: LOCATION_KIND.PLATE_WH, TAG: LOCATION_KIND.KIT, BU: LOCATION_KIND.BU_STOCK }[dto.item_type]
    if (!wantKind) throw new BadRequestException(`Unknown item_type ${dto.item_type}`)
    if (to.kind !== wantKind) throw new BadRequestException(`A ${dto.item_type} can only be moved to a ${wantKind} location; ${to.code} is ${to.kind}`)
    if (dto.item_type !== STOCK_ITEM_TYPE.TAG && dto.qty !== undefined && dto.qty !== 1) throw new BadRequestException('qty applies to tags only')
    if (dto.item_type === STOCK_ITEM_TYPE.PLATE) return this.transferPlate(uid, dto.item_id, to.code)
    if (dto.item_type === STOCK_ITEM_TYPE.TAG) return this.transferTag(uid, dto.item_id, to.code, dto.qty)
    return this.transferBu(uid, dto.item_id, to.code)
  }

  private async sourceKindError(fromCode: string | null, want: string, what: string) {
    if (!fromCode) return `${what} has no location`
    const from = await this.prisma.pp_location.findUnique({ where: { code: fromCode }, select: { kind: true } })
    return from?.kind === want ? null : `${what} is at ${fromCode}${from ? ` (${from.kind})` : ''}; only ${want} locations can be transferred from`
  }

  private async transferPlate(uid: number, id: number, to: string) {
    const p = await this.prisma.pp_plate.findUnique({ where: { id }, select: { id: true, status: true, location: true } })
    if (!p) throw new NotFoundException(`Plate ${id} not found`)
    if (p.status !== PLATE_STATUS.AVAILABLE) throw new ConflictException(`Plate ${plateCode(id)} is ${p.status}; only AVAILABLE plates can be transferred`)
    const kindErr = await this.sourceKindError(p.location, LOCATION_KIND.PLATE_WH, `Plate ${plateCode(id)}`)
    if (kindErr) throw new ConflictException(kindErr)
    if (p.location === to) throw new BadRequestException(`Plate ${plateCode(id)} is already at ${to}`)
    await this.prisma.$transaction(async tx => {
      const r = await tx.pp_plate.updateMany({ where: { id, status: PLATE_STATUS.AVAILABLE, location: p.location }, data: { location: to, write_uid: uid } })
      if (r.count === 0) throw new ConflictException(`Plate ${plateCode(id)} was just changed by someone else`)
      await writeStockMoves(tx, { plate_id: id, from: p.location, to, reason: STOCK_MOVE_REASON.TRANSFER, uid })
      await logPpChanges(tx, uid, { entity: PP_ENTITY.PLATE, entityId: id, field: 'location', oldValue: p.location, newValue: to })
    })
    return { item_type: 'PLATE', item_id: id, qty: 1, from_location: p.location, to_location: to }
  }

  // ponytail: a tag has one kit_location, so only the whole on-hand quantity moves; partial transfer needs a per-location tag quant.
  private async transferTag(uid: number, id: number, to: string, qty?: number) {
    const t = await this.prisma.pp_part_tag.findUnique({ where: { id }, select: { id: true, qty_sorted: true, qty_issued: true, kit_location: true } })
    if (!t) throw new NotFoundException(`Tag ${id} not found`)
    const onHand = t.qty_sorted - t.qty_issued
    if (onHand <= 0) throw new ConflictException(`Tag ${id} has no sorted pieces in stock (sorted ${t.qty_sorted}, issued ${t.qty_issued})`)
    if (qty !== undefined && qty > onHand) throw new BadRequestException(`Only ${onHand} piece(s) of tag ${id} are in stock, cannot transfer ${qty}`)
    if (qty !== undefined && qty !== onHand) throw new BadRequestException(`Partial tag transfer is not supported: transfer all ${onHand} piece(s) of tag ${id} (omit qty)`)
    const kindErr = await this.sourceKindError(t.kit_location, LOCATION_KIND.KIT, `Tag ${id}`)
    if (kindErr) throw new ConflictException(kindErr)
    if (t.kit_location === to) throw new BadRequestException(`Tag ${id} is already at ${to}`)
    await this.prisma.$transaction(async tx => {
      const r = await tx.pp_part_tag.updateMany({ where: { id, kit_location: t.kit_location, qty_sorted: t.qty_sorted, qty_issued: t.qty_issued }, data: { kit_location: to } })
      if (r.count === 0) throw new ConflictException(`Tag ${id} was just changed by someone else`)
      await writeStockMoves(tx, { tag_id: id, qty: onHand, from: t.kit_location, to, reason: STOCK_MOVE_REASON.TRANSFER, uid })
      await logPpChanges(tx, uid, { entity: PP_ENTITY.TAG, entityId: id, field: 'kit_location', oldValue: t.kit_location, newValue: to })
    })
    return { item_type: 'TAG', item_id: id, qty: onHand, from_location: t.kit_location, to_location: to }
  }

  private async transferBu(uid: number, id: number, to: string) {
    const b = await this.prisma.pp_bu_piece.findUnique({ where: { id }, select: { id: true, status: true, location: true } })
    if (!b) throw new NotFoundException(`BU piece ${id} not found`)
    if (b.status !== 'IN_STOCK') throw new ConflictException(`BU piece ${buCode(id)} is ${b.status}; only IN_STOCK pieces can be transferred`)
    const kindErr = await this.sourceKindError(b.location, LOCATION_KIND.BU_STOCK, `BU piece ${buCode(id)}`)
    if (kindErr) throw new ConflictException(kindErr)
    if (b.location === to) throw new BadRequestException(`BU piece ${buCode(id)} is already at ${to}`)
    await this.prisma.$transaction(async tx => {
      const r = await tx.pp_bu_piece.updateMany({ where: { id, status: 'IN_STOCK', location: b.location }, data: { location: to } })
      if (r.count === 0) throw new ConflictException(`BU piece ${buCode(id)} was just changed by someone else`)
      await writeStockMoves(tx, { bu_piece_id: id, from: b.location, to, reason: STOCK_MOVE_REASON.TRANSFER, uid })
      await logPpChanges(tx, uid, { entity: PP_ENTITY.BU, entityId: id, field: 'location', oldValue: b.location, newValue: to })
    })
    return { item_type: 'BU', item_id: id, qty: 1, from_location: b.location, to_location: to }
  }
}

function tally<T>(items: T[], key: (i: T) => string | null, n: (i: T) => number) {
  const m = new Map<string, number>()
  for (const i of items) m.set(key(i) ?? '', (m.get(key(i) ?? '') ?? 0) + n(i))
  return [...m].map(([location, count]) => ({ location, count }))
}
