import type { KitStage, StageKitStatus } from './kit-allocation'

// Part Production P2 — WO release kit gate, pure rules (plan p2-dev-plan.md §3 "WO release gate").
//
// Mode per project (pp_project_setting.kit_gate_mode; no row = OFF). Stage of a WO = BU when its operation belongs to
// the SYS-PRESHOP routing template, else FIT. Per non-removed assembly mark of the WO:
//   need     = Σ ceil(qty_planned) of that mark on this WO
//   issued   = effective issued sets of the assembly's Kit-<stage> (Kit-BU already net of SCRAPPED BU pieces)
//   released = Σ ceil(qty_planned) of the same assembly on OTHER WOs of the SAME operation that are released
//              (RELEASED / IN_PROGRESS / PAUSED / DONE, or ON_HOLD after a release); removed marks never count
//   pass when issued − released ≥ need; an assembly whose stage kit is NA (or not in kit scope) always passes.
// Void of a kit issue must keep issued − void sets ≥ released on every operation of the stage.

export const GATE_MODES = ['OFF', 'WARN', 'BLOCK'] as const
export type GateMode = (typeof GATE_MODES)[number]
export type GateResult = 'OFF' | 'PASS' | 'WARN' | 'BLOCK'

/** WO statuses whose marks hold kit sets (ON_HOLD only when the WO had been released first — see heldAfterRelease). */
export const RELEASED_WO_STATUSES = ['RELEASED', 'IN_PROGRESS', 'PAUSED', 'DONE'] as const

export const gateMode = (v: string | null | undefined): GateMode => ((GATE_MODES as readonly string[]).includes(v ?? '') ? (v as GateMode) : 'OFF')

/** Does this WO hold its marks' kit sets? (status in RELEASED_WO_STATUSES, or ON_HOLD with released_at set). */
export function holdsSets(wo: { status: string; released_at: Date | null }): boolean {
  if ((RELEASED_WO_STATUSES as readonly string[]).includes(wo.status)) return true
  return wo.status === 'ON_HOLD' && wo.released_at != null
}

/** ceil of a qty_planned (Decimal | number | string); negatives / junk → 0. */
export function needOf(qty: unknown): number {
  const n = Number(qty ?? 0)
  return Number.isFinite(n) && n > 0 ? Math.ceil(n - 1e-9) : 0
}

export interface GateMarkInput {
  assembly_mark: string
  need: number
  issued: number
  released: number
  kit_status: StageKitStatus | 'NO_KIT' // NO_KIT = assembly not in kit scope (not ACTIVE / not a kit source)
}
export interface GateMark extends GateMarkInput { short: boolean }
export interface GateShortage { assembly_mark: string; need: number; issued: number; released: number }
export interface GateEvaluation {
  mode: GateMode
  stage: KitStage
  result: GateResult
  marks: GateMark[]
  shortages: GateShortage[]
}

export const passesNa = (s: GateMarkInput['kit_status']) => s === 'NA' || s === 'NO_KIT'

export function evaluateGate(mode: GateMode, stage: KitStage, marks: GateMarkInput[]): GateEvaluation {
  const out: GateMark[] = marks.map(m => ({ ...m, short: !passesNa(m.kit_status) && m.issued - m.released < m.need }))
  const shortages = out.filter(m => m.short).map(({ assembly_mark, need, issued, released }) => ({ assembly_mark, need, issued, released }))
  const result: GateResult = mode === 'OFF' ? 'OFF' : !shortages.length ? 'PASS' : mode
  return { mode, stage, result, marks: out, shortages }
}

/** One-line summary for work_order_event.notes / history. */
export function gateNote(e: Pick<GateEvaluation, 'mode' | 'stage' | 'shortages'>, override?: string | null): string {
  const list = e.shortages.map(s => `${s.assembly_mark} need ${s.need}, issued ${s.issued}, released ${s.released}`).join('; ')
  const head = override ? `Kit gate OVERRIDE (${e.mode}, Kit-${e.stage}): ${override}` : `Kit gate ${e.mode} (Kit-${e.stage}): released with kit shortage`
  return list ? `${head} — ${list}` : head
}

/** Void check: why voiding `sets` would leave issued below what operations already released, or null.
 *  action 'scrap' (a BU piece scrapped — never refused, only warned) words it as a warning instead of a refusal. */
export function voidGateError(stage: KitStage, assemblyMark: string, issued: number, sets: number, releasedByOp: { op: string; released: number }[], action: 'void' | 'scrap' = 'void'): string | null {
  const worst = releasedByOp.reduce<{ op: string; released: number } | null>((w, r) => (!w || r.released > w.released ? r : w), null)
  if (!worst || worst.released <= 0) return null
  const after = issued - sets
  if (after >= worst.released) return null
  const left = Math.max(0, after)
  if (action === 'scrap') return `Kit gate: scrapping leaves ${assemblyMark} Kit-${stage} at ${left} issued set(s) but ${worst.released} set(s) are already released to work orders on ${worst.op} — issue the kit again`
  return `Cannot void: ${assemblyMark} Kit-${stage} would drop to ${left} issued set(s) but ${worst.released} set(s) are already released to work orders on ${worst.op}`
}
