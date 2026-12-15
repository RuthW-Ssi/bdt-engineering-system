// The Excel export/import contract for Project Progress — one shared
// column spec + sheet-naming rule consumed by BOTH progress-export.service.ts
// (writes it) and progress-import.service.ts (validates against it exactly,
// per the design's strict-reject-on-any-drift rule). Never define this list
// twice — import's whole-file structural validation only means anything if
// it's checked against the exact same contract export produced.
//
// Layout (2026-12-14, format 3): ten fixed leading columns (row no., zone,
// type, mark, qty, weight, paint area, L / W / H), then for every active
// phase of the project, in the project's order, a block under a merged
// header (= the phase name): one column per stage (a status stage carries an
// Excel list), Plan / Actual when the phase has dates, and computed % columns
// that exist purely for at-a-glance reading — never stored, never re-imported.
// A phase with a legacy_key (Fabrication / Transportation / Material Payment
// / Erection) keeps the site team's own legacy columns and Thai headers.
import type { AuditableField } from './progress-change-log.service'
import { effectiveQty } from './progress-shared'
import { activeStages, phaseKey, phaseFraction, stageKey, type PhaseDef, type ProgressView } from './progress-store'

// The file layout version: 3 = phase blocks built from the project's config (2026-12-14). Older files are refused.
export const EXCEL_FORMAT = 3
export const EXCEL_OLD_FORMAT_MESSAGE = 'This file is from an older export — export again and edit that copy. (ไฟล์นี้ export จากเวอร์ชันเก่า — export ใหม่แล้วแก้ไฟล์ที่ได้)'
export const CONFIG_CHANGED_MESSAGE = 'ไฟล์นี้ export ตอนโครงการใช้ขั้นตอนการผลิตชุดเดิม — export ใหม่แล้วแก้ในไฟล์นั้น'

export const META_SHEET_NAME = '_meta'

export type ProgressColumnKind =
  | 'index' // row number, not sourced from any field
  | 'zone' // zone label, redundant with the sheet name itself
  | 'mark' // assembly_mark — the row's match key
  | 'readonly' // reference-only bom_assembly field, never written back
  | 'pct' // editable 0-100 percent stage
  | 'status' // editable pick from the stage's value list
  | 'date' // editable date
  | 'pcs' // editable 0..qty count
  | 'kg' // editable kg (capped at the mark's weight when it has one)
  | 'computed' // display-only, recalculated fresh on every export, never read on import

// A merged header block: one phase. `legacy` = the phase's legacy_key (row-3 text, legacy layout).
export interface ProgressColumnGroup { key: string; label: string; departments: string[]; legacy: string | null }

// Row 3 of every phase block: the departments that may edit it, BCD always last, no repeats.
export const responsibleLabel = (g: ProgressColumnGroup): string =>
  `Editable by: ${[...new Set([...g.departments.filter(d => d !== 'BCD'), 'BCD'])].join(', ')}`

// Light yellow on every cell the user may edit; every other cell is locked
// (sheet protection, no password).
export const EDITABLE_FILL = 'FFFFF2CC'
const EDITABLE_KINDS: readonly ProgressColumnKind[] = ['pct', 'status', 'date', 'pcs', 'kg']
export const isEditableColumn = (col: ProgressColumnSpec): boolean => EDITABLE_KINDS.includes(col.kind)

// Which formula progress-export.service.ts uses to fill a 'computed' column.
export type ProgressComputedKind =
  | 'phase_pct' // "<Phase> %" — the phase's own %
  | 'fab_overall_pct' // legacy "SUM Progress By PCS." — Fabrication %
  | 'zone_fab_contribution_pct' // legacy "Progress Overall (%)" — this row's weighted share of the zone's fab progress
  | 'load_pct' // legacy transport "Progress %"
  | 'erection_weight_kg' // legacy weight_kg × erection fraction
  | 'erection_pcs_pct' // legacy erection %
  | 'zone_erection_contribution_pct' // legacy this row's weighted share of the zone's erection progress

export interface ProgressColumnSpec {
  header: string
  kind: ProgressColumnKind
  // `stage:<id>` / `phase:<id>:plan|actual` for anything that round-trips through
  // ProgressChangeLogService; a literal bom_assembly field name for the
  // read-only reference columns; undefined for index/zone/mark/computed.
  field?: AuditableField | 'name' | 'weight_kg' | 'qty' | 'surface_area_m2' | 'length_mm' | 'width_mm' | 'height_mm'
  // Present only on columns that sit under a merged phase header.
  group?: ProgressColumnGroup
  // pct / pcs / kg / status / computed: the phase (and, for stages, the stage) the column belongs to.
  phaseId?: number
  stageId?: number
  // status only — the allowed values, in order (the first is the blank-cell default).
  statusValues?: string[]
  // computed only — which formula fills this column.
  computed?: ProgressComputedKind
  // computed only — the columns the user should edit instead of the computed one.
  editInstead?: string
}

const FIXED_COLUMNS: readonly ProgressColumnSpec[] = [
  { header: 'ลำดับ', kind: 'index' },
  { header: 'Zone', kind: 'zone' },
  { header: 'ประเภทชิ้นงาน', kind: 'readonly', field: 'name' },
  { header: 'Number', kind: 'mark' },
  { header: 'จำนวน (Pcs.)', kind: 'readonly', field: 'qty' },
  { header: 'Weight (Kg.)', kind: 'readonly', field: 'weight_kg' },
  { header: 'Paint Area (m2)', kind: 'readonly', field: 'surface_area_m2' },
  { header: 'LENGTH (mm)', kind: 'readonly', field: 'length_mm' },
  { header: 'WIDTH (mm)', kind: 'readonly', field: 'width_mm' },
  { header: 'HEIGHT (mm)', kind: 'readonly', field: 'height_mm' },
]

// Fixed header block depth: row 1 title, row 2 group/standalone labels,
// row 3 "ผู้รับผิดชอบ", row 4 sub-headers. Data starts right after.
export const HEADER_ROWS = 4
export const DATA_START_ROW = HEADER_ROWS + 1

// Legacy Thai / English headers kept for the four legacy phases (Q4).
const LEGACY_STAGE_HEADERS: Record<string, string> = { loaded_pcs: 'จำนวนที่โหลด (Pcs.)', erected_pcs: 'Erection by Pcs.', payment_status: 'Paid (kg)' }
const LEGACY_DATE_HEADERS: Record<string, [string, string]> = {
  fabrication: ['Plan Finish', 'Actual Finish'], transport: ['PlanLoad', 'Actual Load'], erection: ['Plan Erection', 'Actual Erection'],
}
const LEGACY_COMPUTED: Record<string, { header: string; computed: ProgressComputedKind; instead: boolean }[]> = {
  fabrication: [
    { header: 'SUM Progress By PCS.', computed: 'fab_overall_pct', instead: true },
    { header: 'Progress Overall (%)', computed: 'zone_fab_contribution_pct', instead: false },
  ],
  transport: [{ header: 'Progress %', computed: 'load_pct', instead: true }],
  erection: [
    { header: 'Erection by Weight (kg.)', computed: 'erection_weight_kg', instead: true },
    { header: 'Progress % by Pcs', computed: 'erection_pcs_pct', instead: true },
    { header: 'Progress % by Zone', computed: 'zone_erection_contribution_pct', instead: false },
  ],
}

// The file's columns for a project: the fixed ten, then every active phase's
// block in order. Both export and import call this with the live config.
export function buildProgressColumns(config: PhaseDef[]): ProgressColumnSpec[] {
  const out: ProgressColumnSpec[] = [...FIXED_COLUMNS]
  const phases = config.filter(p => p.active && activeStages(p).length).sort((a, b) => a.seq - b.seq || a.id - b.id)
  for (const p of phases) {
    const legacy = p.legacy_key
    const group: ProgressColumnGroup = { key: `phase:${p.id}`, label: p.name, departments: p.departments, legacy }
    const stages = activeStages(p)
    const stageCols: ProgressColumnSpec[] = stages.map(s => {
      const kind = s.input_type === 'status' ? 'status' : s.input_type
      return {
        header: (s.legacy_key && LEGACY_STAGE_HEADERS[s.legacy_key]) || s.name, kind, field: stageKey(s.id), group, phaseId: p.id, stageId: s.id,
        ...(s.input_type === 'status' ? { statusValues: s.status_values } : {}),
      }
    })
    const dateHeaders = LEGACY_DATE_HEADERS[legacy ?? ''] ?? ['Plan Finish', 'Actual Finish']
    const dateCols: ProgressColumnSpec[] = p.has_dates
      ? [
          { header: dateHeaders[0], kind: 'date', field: phaseKey(p.id, 'plan'), group, phaseId: p.id },
          { header: dateHeaders[1], kind: 'date', field: phaseKey(p.id, 'actual'), group, phaseId: p.id },
        ]
      : []
    const insteadText = stages.length > 1 ? `${stageCols[0].header} … ${stageCols[stageCols.length - 1].header}` : stageCols[0].header
    const legacyComputed = LEGACY_COMPUTED[legacy ?? '']
    const computedCols: ProgressColumnSpec[] = legacyComputed
      ? legacyComputed.map(c => ({ header: c.header, kind: 'computed' as const, computed: c.computed, group, phaseId: p.id, ...(c.instead ? { editInstead: insteadText } : {}) }))
      : [{ header: `${p.name} %`, kind: 'computed', computed: 'phase_pct', group, phaseId: p.id, editInstead: insteadText }]
    // The legacy transport block puts its dates before the pcs column.
    out.push(...(legacy === 'transport' ? [...dateCols, ...stageCols] : [...stageCols, ...dateCols]), ...computedCols)
  }
  return out
}

export interface ColumnGroupRange {
  group: ProgressColumnGroup
  label: string
  startCol: number // 1-indexed
  endCol: number // 1-indexed, inclusive
}

// Groups are contiguous blocks — this walks the list once to find each
// block's 1-indexed column span, so export (merged header cells) and import
// (structural validation) derive the same ranges from the same source.
export function computeColumnGroups(columns: readonly ProgressColumnSpec[]): ColumnGroupRange[] {
  const ranges: ColumnGroupRange[] = []
  columns.forEach((col, i) => {
    const colNum = i + 1
    if (!col.group) return
    const last = ranges[ranges.length - 1]
    if (last && last.group.key === col.group.key && last.endCol === colNum - 1) {
      last.endCol = colNum
    } else {
      ranges.push({ group: col.group, label: col.group.label, startCol: colNum, endCol: colNum })
    }
  })
  return ranges
}

// _meta `progress_config`: the phases and stages the file was made with, in
// order (ids, input types, dates on/off). Any difference from the project's
// current config refuses the whole file.
export function configSignature(config: PhaseDef[]): string {
  return config
    .filter(p => p.active && activeStages(p).length)
    .sort((a, b) => a.seq - b.seq || a.id - b.id)
    .map(p => `${p.id}${p.has_dates ? 'd' : ''}:${activeStages(p).map(s => `${s.id}.${s.input_type}`).join(',')}`)
    .join('|')
}
// A weight change alone doesn't block the import — only the computed % columns stop being checked.
export const weightsSignature = (config: PhaseDef[]): string =>
  config.filter(p => p.active && activeStages(p).length).sort((a, b) => a.seq - b.seq || a.id - b.id)
    .map(p => activeStages(p).map(s => s.weight).join(',')).join('|')

// Excel sheet names: max 31 chars, no : \ / ? * [ ]. project_zone.label is
// only unique per-project via (project_id, code), not guaranteed unique on
// label alone — export must sanitize/truncate/dedupe, and import computes
// this SAME transform over the project's current zones to know which
// uploaded sheet belongs to which zone (never the reverse — there's no way
// to "un-sanitize" a name, so both directions always derive from the live
// zone list, not from parsing the uploaded sheet name itself).
export function sanitizeSheetNames(names: string[]): string[] {
  const seen = new Map<string, number>()
  return names.map(raw => {
    const stripped = raw.replace(/[:\\/?*[\]]/g, '').trim() || 'Zone'
    const base = stripped.slice(0, 31)
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    if (n === 0) return base
    const suffix = `~${n}`
    return base.slice(0, 31 - suffix.length) + suffix
  })
}

// ── Computed columns ──
// What a row's computed cells need: each phase's unrounded share (0..1, null =
// waits for the BOM weight) and the mark's own qty / weight.
export type PhaseFractions = Map<number, number | null>

export function phaseFractionsOf(config: PhaseDef[], view: ProgressView | null, meta: { qty: unknown; weightKg: unknown }): PhaseFractions {
  const noWeight = !(meta.weightKg != null && Number(meta.weightKg) > 0)
  return new Map(config.filter(p => p.active && activeStages(p).length).map(p => [
    p.id,
    noWeight && activeStages(p).some(s => s.input_type === 'kg') ? null : phaseFraction(p.stages, view, meta),
  ]))
}

// The computed columns' formulas — export writes them, import re-derives them
// to spot a computed cell the user typed over (it is never imported). A mark
// with no progress row yet gets blanks, not zeros — the sheet's own convention.
export function computedValue(
  col: ProgressColumnSpec,
  a: { weight_kg: unknown; qty: unknown },
  fractions: PhaseFractions | null,
  totalWeightKg: number,
): number | null {
  if (!fractions || col.phaseId == null) return null
  const frac = fractions.get(col.phaseId)
  if (frac == null) return null
  const qty = effectiveQty(a.qty)
  const weightKg = a.weight_kg != null ? Number(a.weight_kg) : 0
  const rowWeightShare = totalWeightKg > 0 ? (weightKg * qty) / totalWeightKg : 0
  const pct = Math.round(frac * 100)
  switch (col.computed) {
    case 'phase_pct':
    case 'fab_overall_pct':
    case 'load_pct':
    case 'erection_pcs_pct': return pct
    case 'zone_fab_contribution_pct':
    case 'zone_erection_contribution_pct': return Math.round(rowWeightShare * (pct / 100) * 10000) / 100
    case 'erection_weight_kg': return Math.round(weightKg * frac * 100) / 100
    default: return null
  }
}

// Zone total that the zone-share columns divide by — same rows export uses.
export function zoneTotalWeightKg(rows: { weight_kg: unknown; qty: unknown }[]): number {
  return rows.reduce((sum, a) => sum + (a.weight_kg != null ? Number(a.weight_kg) : 0) * effectiveQty(a.qty), 0)
}
