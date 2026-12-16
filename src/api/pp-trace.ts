// Part Production P2 API client — traceability, project settings (kit gate mode), WO gate preview.
// Shapes match backend/src/modules/part-production/trace.service.ts + kit-gate.service.ts.
import { apiClient } from './client'

export type GateMode = 'OFF' | 'WARN' | 'BLOCK'
export type GateResult = 'OFF' | 'PASS' | 'WARN' | 'BLOCK'

export interface TracePlate {
  id: number; code: string; heat_no: string | null; production_lot: string | null; grade: string; thick_mm: number | null
  source_type: string; status: string; parent_plate_id: number | null; source_co_id: number | null
}
export interface TraceCo { id: number; code: string; status: string; plate_id: number | null; cut_at: string | null; cuttingplan_number: string }
export interface TraceTag { id: number; co_id: number; mark: string; qty: number; qty_sorted: number; qty_issued: number }
export interface TraceIssue {
  id: number; code: string; stage: 'BU' | 'FIT'; sets: number; status: string; project_id: number; zone_id: number; zone_code: string
  assembly_mark: string; bom_assembly_id: number | null; issued_at: string
  lines: { tag_id: number | null; bu_piece_id: number | null; part_mark: string; qty: number }[]
}
export interface TraceBuPiece { id: number; code: string; status: string; assembly_mark: string; zone_id: number; kit_issue_id: number; location: string; done_at: string | null }
export interface TraceAssembly { project_id: number; zone_id: number; zone_code: string; assembly_mark: string; bom_assembly_id: number | null; kit_issue_ids: number[] }
export interface TraceGraph {
  plates: TracePlate[]; cutting_orders: TraceCo[]; tags: TraceTag[]; kit_issues: TraceIssue[]; bu_pieces: TraceBuPiece[]; assemblies: TraceAssembly[]
}
export interface TraceHeatResult extends TraceGraph { query: { heat_no: string | null; production_lot: string | null } }
export interface TraceAssemblyResult extends TraceGraph {
  assembly: { id: number; assembly_mark: string; status: string; project_id: number; zone_id: number; zone_code: string }
}

export interface GateMark { assembly_mark: string; need: number; issued: number; released: number; kit_status: string; short: boolean }
export interface GateShortage { assembly_mark: string; need: number; issued: number; released: number }
export interface GatePreview {
  wo_id: number; wo_code: string; op_id: number | null; mode: GateMode; stage: string | null; result: GateResult
  marks: GateMark[]; shortages: GateShortage[]; can_override: boolean
}
// Body of the 409 { code: 'KIT_GATE' } on release, and the kit_gate block on a WARN release.
export interface KitGateConflict {
  code: 'KIT_GATE'; message: string; mode: GateMode; stage: string | null; shortages: GateShortage[]; can_override: boolean
}
export interface KitGateRelease {
  mode: GateMode; stage: string | null; result: GateResult; shortages: GateShortage[]; overridden: boolean; override_reason: string | null
}
export interface ProjectSetting { project_id: number; project_code: string; kit_gate_mode: GateMode; write_uid: number | null; write_date: string | null }

export const ppTraceApi = {
  byHeat(params: { heat_no?: string; production_lot?: string }): Promise<TraceHeatResult> {
    return apiClient.get('/part-production/trace/heat', { params }).then(r => r.data)
  },
  byAssembly(assemblyId: number): Promise<TraceAssemblyResult> {
    return apiClient.get(`/part-production/trace/assembly/${assemblyId}`).then(r => r.data)
  },
  gatePreview(woId: number): Promise<GatePreview> {
    return apiClient.get(`/part-production/gate/wo/${woId}`).then(r => r.data)
  },
  getSetting(projectId: number): Promise<ProjectSetting> {
    return apiClient.get(`/part-production/settings/${projectId}`).then(r => r.data)
  },
  putSetting(projectId: number, kit_gate_mode: GateMode): Promise<ProjectSetting> {
    return apiClient.put(`/part-production/settings/${projectId}`, { kit_gate_mode }).then(r => r.data)
  },
}
