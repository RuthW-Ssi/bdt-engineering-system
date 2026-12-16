// Part Production P2 API client — BU pieces and the build-up board (/part-production/bu-pieces, /buildup/board).
// Shapes match backend/src/modules/part-production/buildup.service.ts (WP-A2).
import { apiClient } from './client'
import type { AssemblyKits, KitProject, KitZone, Stage } from './pp-kits'

export type BuStatus = 'IN_PROCESS' | 'IN_STOCK' | 'ISSUED' | 'SCRAPPED' | 'VOID'

export interface BuBoardAssembly { id: number; mark: string; name: string | null; qty: number; zone: KitZone; kits: AssemblyKits }
export interface BuBoardPiece {
  id: number; code: string; zone_id: number; assembly_mark: string; assembly_id: number | null
  status: BuStatus; location: string; create_date: string; done_at: string | null; kit_issue_id: number; kit_issue_code: string
}
export interface BuBoard {
  project: KitProject
  counts: { assemblies: number; bu_ready: number; bu_issued: number; in_process: number; in_stock: number; fit_ready: number }
  assemblies: BuBoardAssembly[]
  pieces: BuBoardPiece[]
}

export interface BuHeatLine {
  part_mark: string; qty: number; tag_id: number | null; co_code: string | null; plate_code: string | null
  heat_no: string | null; production_lot: string | null; grade: string | null; thick_mm: number | null
}
export interface BuPieceDetail {
  id: number; code: string
  project: KitProject
  zone: { id: number; code: string; label: string }
  assembly_mark: string
  status: BuStatus
  location: string
  done_at: string | null
  scrap_reason: string | null
  can_done: boolean
  can_scrap: boolean
  kit_issue: { id: number; code: string; stage: Stage; sets: number; status: string; issued_at: string; lines: BuHeatLine[] }
  fit_issues: { id: number; code: string; status: string; issued_at: string; to_location: string }[]
  label: { url: string; qr: string }
}

export const ppBuildupApi = {
  board(project_id: number): Promise<BuBoard> {
    return apiClient.get('/part-production/buildup/board', { params: { project_id } }).then(r => r.data)
  },
  getPiece(id: number): Promise<BuPieceDetail> {
    return apiClient.get(`/part-production/bu-pieces/${id}`).then(r => r.data)
  },
  done(id: number, location?: string): Promise<{ id: number; status: BuStatus; location: string }> {
    return apiClient.post(`/part-production/bu-pieces/${id}/done`, location ? { location } : {}).then(r => r.data)
  },
  scrap(id: number, reason: string): Promise<{ id: number; status: BuStatus }> {
    return apiClient.post(`/part-production/bu-pieces/${id}/scrap`, { reason }).then(r => r.data)
  },
}
