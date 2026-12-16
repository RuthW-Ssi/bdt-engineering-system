// Part Production P2 API client — locations, stock on hand, move ledger, transfer.
// Shapes match backend/src/modules/part-production/stock.service.ts + dto/stock.dto.ts.
import { apiClient } from './client'

export type LocationKind = 'PLATE_WH' | 'PLATE_STAGING' | 'PART_WIP' | 'KIT' | 'BU_WIP' | 'BU_STOCK' | 'FIT_WIP'
export const LOCATION_KINDS: LocationKind[] = ['PLATE_WH', 'PLATE_STAGING', 'PART_WIP', 'KIT', 'BU_WIP', 'BU_STOCK', 'FIT_WIP']
export type StockItemType = 'PLATE' | 'TAG' | 'BU'
export type MoveReason = 'ISSUE' | 'RELEASE' | 'CUT' | 'REMNANT' | 'SORT' | 'KIT_ISSUE' | 'KIT_VOID' | 'BU_DONE' | 'SCRAP' | 'TRANSFER'
export const MOVE_REASONS: MoveReason[] = ['ISSUE', 'RELEASE', 'CUT', 'REMNANT', 'SORT', 'KIT_ISSUE', 'KIT_VOID', 'BU_DONE', 'SCRAP', 'TRANSFER']

export interface PpLocation {
  id: number; code: string; name: string; kind: LocationKind; is_default: boolean; active: boolean
  create_uid?: number; create_date?: string
}

export interface LocationCount { location: string | null; count: number }
export interface StockBlock<T> { total: number; by_location: LocationCount[]; items: T[] }
export interface StockPlate {
  id: number; code: string; source_plate_no: string | null; source_type: string; grade: string; thick_mm: number
  width_mm: number; length_mm: number; weight_kg: number; heat_no: string | null; status: string; location: string
}
export interface StockTag {
  tag_id: number; co_id: number; co_code: string; part_mark: string; tag_part: string | null; order_number: string | null; project_code: string | null
  qty: number; qty_sorted: number; qty_issued: number; on_hand: number; kit_location: string | null
}
export interface StockBu { id: number; code: string; project_id: number; zone_id: number; assembly_mark: string; location: string; done_at: string | null }
export interface StockOnHand {
  location: string | null
  plates?: StockBlock<StockPlate>
  tags?: StockBlock<StockTag> & { pieces: number }
  bu?: StockBlock<StockBu>
}

export interface StockMove {
  id: number; item_type: StockItemType; item_id: number | null; item_code: string | null; qty: number
  from_location: string | null; to_location: string | null; reason: MoveReason; ref_type: string | null; ref_id: number | null
  note: string | null; move_at: string; move_user?: { id?: number; name?: string } | null
}
export interface MovesPage { total: number; page: number; page_size: number; items: StockMove[] }
export interface MovesQuery { item_type?: StockItemType; item_id?: number; location?: string; reason?: MoveReason; page?: number }

export interface TransferRequest { item_type: StockItemType; item_id: number; to_location: string; qty?: number }

// Backend rule (stock.service.ts transfer): the target location must be of this kind per item type.
export const TRANSFER_TARGET_KIND: Record<StockItemType, LocationKind> = { PLATE: 'PLATE_WH', TAG: 'KIT', BU: 'BU_STOCK' }

export const ppStockApi = {
  listLocations(params: { kind?: string; active?: boolean } = {}): Promise<PpLocation[]> {
    return apiClient.get('/part-production/locations', { params: { kind: params.kind, active: params.active ? 'true' : undefined } }).then(r => r.data)
  },
  createLocation(body: { code: string; name: string; kind: LocationKind }): Promise<PpLocation> {
    return apiClient.post('/part-production/locations', body).then(r => r.data)
  },
  updateLocation(id: number, body: { name?: string; active?: boolean }): Promise<PpLocation> {
    return apiClient.patch(`/part-production/locations/${id}`, body).then(r => r.data)
  },
  stock(params: { kind?: StockItemType; location?: string } = {}): Promise<StockOnHand> {
    return apiClient.get('/part-production/stock', { params }).then(r => r.data)
  },
  moves(params: MovesQuery = {}): Promise<MovesPage> {
    return apiClient.get('/part-production/stock/moves', { params }).then(r => r.data)
  },
  transfer(body: TransferRequest): Promise<unknown> {
    return apiClient.post('/part-production/stock/transfer', body).then(r => r.data)
  },
}
