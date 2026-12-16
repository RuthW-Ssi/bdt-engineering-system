// CNC capability check API client (/machine-capability/...). Shapes match backend/src/modules/machine-capability
// (capability.service.ts, dto/capability.dto.ts). There is no result input anywhere: the server computes every verdict.
import { apiClient } from './client'

export const LEVELS = ['QUICK', 'WEEKLY', 'MONTHLY'] as const
export const TECHNOLOGIES = ['PLASMA', 'GAS', 'PIPE_PLASMA', 'DRILL'] as const
export const MODES = ['OFF', 'WARN', 'ENFORCE'] as const
export const TRIGGERS = ['SHIFT_START', 'CONSUMABLE', 'SCHEDULED', 'AFTER_REPAIR', 'RETEST'] as const
export const EVALS = ['ABS_DEV', 'MAX', 'RANGE'] as const
export const BASES = ['ASSUMPTION', 'STANDARD', 'STUDY'] as const
export type Level = (typeof LEVELS)[number]
export type Technology = (typeof TECHNOLOGIES)[number]
export type Mode = (typeof MODES)[number]
export type Trigger = (typeof TRIGGERS)[number]
export type Verdict = 'OK' | 'WARN' | 'BLOCK'
export type TestResult = 'PASS' | 'LIMITED' | 'FAIL'
export type QcStatus = 'NONE' | 'PENDING' | 'CONFIRMED' | 'MISMATCH'

export interface Reason { code: string; severity: 'WARN' | 'BLOCK'; message: string; level?: Level; downgraded?: boolean }
export interface PeriodicState { due_date: string | null; overdue_days: number | null; state: string; pending_qc_id: number | null }
export interface BoardTech {
  technology: Technology
  verdict: Verdict
  status: TestResult | null
  reasons: Reason[]
  quick: { valid: boolean; valid_until: string | null; test_id: number | null } | null
  weekly: PeriodicState | null
  monthly: PeriodicState | null
  max_reliable_len_mm: number | null
}
export interface BoardMachine {
  machine_id: number
  code: string
  name: string
  current_status: string | null
  configured: boolean
  mode: Mode
  technologies: Technology[]
  workcenter: { id: number; code: string; name: string } | null
  consumable_changed_at: string | null
  techs: BoardTech[]
}
export interface Board { today: string; qc_pending: number; items: BoardMachine[] }

export interface FormCriterion {
  criterion_id: number
  metric: string
  unit: string
  eval: 'ABS_DEV' | 'MAX' | 'RANGE'
  pass_limit: number | null
  limited_limit: number | null
  min_readings: number
  needs_nominal: boolean
  judged: boolean
}
export interface CapabilityForm {
  machine: { id: number; code: string; name: string; current_status: string | null }
  level: Level
  technology: Technology
  thick_mm: number
  photo_required: boolean
  criteria: FormCriterion[]
}

export interface MeasurementIn { metric: string; sample_no: number; nominal?: number | null; measured: number }
export interface CreateTestBody {
  machine_id: number; level: Level; technology: Technology; thick_mm: number; trigger: Trigger; photo_key: string; measurements: MeasurementIn[]
}
export interface MeasurementOut { id: number; source: 'OPERATOR' | 'QC'; metric: string; sample_no: number; nominal: number | null; measured: number; verdict: TestResult | null }
export interface CapabilityTest {
  id: number
  code: string
  machine: { id: number; code: string; name: string }
  level: Level
  technology: Technology
  thick_mm: number
  trigger?: Trigger
  operator_uid?: number // who recorded the test (QC must be someone else)
  shift_date: string
  tested_at: string
  result: TestResult
  effective_result: TestResult
  qc_status: QcStatus
  qc_result?: TestResult | null
  qc_at?: string | null
  suspect: string | null
  max_reliable_len_mm: number | null
  voided: boolean
  void_reason?: string | null
  void_at?: string | null
  photo_key?: string | null
  measurements?: MeasurementOut[]
  label?: { url: string; qr: string }
  deltas?: { metric: string; sample_no: number; delta: number }[]
}
export interface TestListResponse { total: number; page: number; page_size: number; items: CapabilityTest[] }

export interface MachineConfig {
  machine: { id: number; code: string; name: string; type: string; current_status: string | null }
  configured: boolean
  config: { machine_id: number; mode: Mode; technologies: Technology[]; workcenter_id: number | null; consumable_changed_at: string | null }
}
export interface ProfileBand { band: string; thick_min_mm: number; thick_max_mm: number | null; tests: number; kerf_mm: { mean: number | null; sd: number | null; n: number } }
export interface ProfileTech {
  technology: Technology
  status: TestResult | null
  valid_until: { quick: string | null; weekly: string | null; monthly: string | null }
  error_per_m_mm: number | null
  max_reliable_len_mm: number | null
  bands: ProfileBand[]
  flags: { suspect: string | null; qc_pending: number[]; after_repair_missing: boolean; consumable_changed_at: string | null }
}
export interface MachineProfile {
  machine: { id: number; code: string; name: string; current_status: string | null }
  configured: boolean
  today: string
  technologies: ProfileTech[]
}

export interface Criterion {
  id: number
  version: number
  active: boolean
  level: Level
  technology: Technology
  thick_min_mm: number | null
  thick_max_mm: number | null
  metric: string
  unit: string
  eval: 'ABS_DEV' | 'MAX' | 'RANGE'
  pass_base: number | null
  pass_per_thk: number
  limited_base: number | null
  limited_per_thk: number
  min_readings: number
  basis: string
  source_ref: string | null
}
export interface CriterionBody {
  replaces_id?: number; level: Level; technology: Technology; thick_min_mm?: number | null; thick_max_mm?: number | null
  metric: string; unit: string; eval: 'ABS_DEV' | 'MAX' | 'RANGE'; pass_base?: number | null; pass_per_thk?: number
  limited_base?: number | null; limited_per_thk?: number; min_readings: number; basis: string; source_ref?: string
}

export interface PresignedPhoto { key: string; url: string; method: 'PUT' | 'POST'; content_type: string; expires_at: string }

/** Cutting Order issue: configured machines for the nesting technology, each with its release decision. */
export interface CoMachine {
  machine_id: number; code: string; name: string; current_status: string | null; mode: Mode; verdict: Verdict; reasons: Reason[]; status: TestResult | null
  ready?: boolean // would pass the issue check today
}
export interface CoMachines {
  co_id: number; code: string; technology: string | null; machine_required: boolean; max_part_length_mm: number | null; can_override: boolean
  context?: 'PLAN' | 'ISSUE'; ready?: number; total?: number; items: CoMachine[]
}
/** capability_plan on a DRAFT/RESERVED Cutting Order (null once issued): PLAN verdicts, never a BLOCK. */
export interface CapabilityPlan {
  technology: string | null; technology_raw?: string | null; context: 'PLAN'; machine_required: boolean; max_part_length_mm: number | null
  ready: number; total: number
  items: { machine_id: number; code: string; name: string; current_status: string | null; mode: Mode; verdict: Verdict; ready: boolean; reasons: Reason[]; status: TestResult | null }[]
}
export interface CapabilityReadiness { ready: number; total: number }
/** 409 body of POST /cutting-orders/:id/issue when the check BLOCKs. */
export interface CapabilityBlock { code: 'CAPABILITY_BLOCK'; message: string; machine_id: number; technology: string; reasons: Reason[]; can_override: boolean }

const BASE = '/machine-capability'
export const mcapApi = {
  board: async (): Promise<Board> => (await apiClient.get(`${BASE}/board`)).data,
  getConfig: async (id: number): Promise<MachineConfig> => (await apiClient.get(`${BASE}/machines/${id}/config`)).data,
  putConfig: async (id: number, body: { mode: Mode; technologies: Technology[]; workcenter_id?: number | null }): Promise<MachineConfig> =>
    (await apiClient.put(`${BASE}/machines/${id}/config`, body)).data,
  profile: async (id: number): Promise<MachineProfile> => (await apiClient.get(`${BASE}/machines/${id}/profile`)).data,
  consumableChanged: async (id: number, note?: string) => (await apiClient.post(`${BASE}/machines/${id}/consumable-changed`, note ? { note } : {})).data,
  listCriteria: async (params: { level?: Level; technology?: Technology; include_inactive?: boolean }): Promise<Criterion[]> =>
    (await apiClient.get(`${BASE}/criteria`, { params })).data.items,
  createCriterion: async (body: CriterionBody): Promise<Criterion> => (await apiClient.post(`${BASE}/criteria`, body)).data,
  form: async (params: { machine_id: number; level: Level; technology: Technology; thick_mm: number }): Promise<CapabilityForm> =>
    (await apiClient.get(`${BASE}/form`, { params })).data,
  presignPhoto: async (content_type: string): Promise<PresignedPhoto> => (await apiClient.post(`${BASE}/photos/presigned-upload`, { content_type })).data,
  createTest: async (body: CreateTestBody): Promise<CapabilityTest> => (await apiClient.post(`${BASE}/tests`, body)).data,
  listTests: async (params: { machine_id?: number; technology?: Technology; level?: Level; qc_status?: QcStatus; page?: number }): Promise<TestListResponse> =>
    (await apiClient.get(`${BASE}/tests`, { params })).data,
  getTest: async (id: number): Promise<CapabilityTest> => (await apiClient.get(`${BASE}/tests/${id}`)).data,
  qc: async (id: number, measurements: MeasurementIn[]): Promise<CapabilityTest> => (await apiClient.post(`${BASE}/tests/${id}/qc`, { measurements })).data,
  voidTest: async (id: number, reason: string): Promise<CapabilityTest> => (await apiClient.post(`${BASE}/tests/${id}/void`, { reason })).data,
}

/** Upload a test photo: presign under capability/, then PUT (gcs) or POST (local driver). Returns the key to send with the test. */
export async function uploadTestPhoto(file: File): Promise<string> {
  const p = await mcapApi.presignPhoto(file.type)
  if (p.method === 'PUT') {
    const res = await fetch(p.url, { method: 'PUT', body: file, headers: { 'Content-Type': file.type } })
    if (!res.ok) throw new Error(`Photo upload failed (${res.status})`)
  } else {
    const form = new FormData()
    form.append('file', file)
    await apiClient.post('/file-storage/upload', form, { params: { key: p.key }, headers: { 'Content-Type': 'multipart/form-data' } })
  }
  return p.key
}
