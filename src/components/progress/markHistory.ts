import type { AssemblyHistoryBatch, ProgressPhaseDef } from '../../api/projectProgress'
import { fieldLabel } from '../../lib/fabStageLabels'

// One mark's history: which phase a change belongs to, its label and its
// values. Shared by desktop's MarkHistoryTable and the mobile History cards.
export const HIST_HIDDEN = -1
export const SOURCE_NOTE: Record<string, string> = { manual_edit: '', bulk_edit: 'Bulk edit', import: 'Import', rollback: 'Rollback' }
export type HistChange = AssemblyHistoryBatch['changes'][number]

export function fmtShort(iso: string): string {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`
}
export function fmtDay(v: string): string {
  if (!/^\d{4}-\d{2}-\d{2}/.test(v)) return v
  const d = new Date(v)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}`
}

// Phase id a change belongs to, or HIST_HIDDEN (removed stage / phase, unknown field).
export function makeColumnOf(phases: ProgressPhaseDef[]): (c: HistChange) => number {
  const payment = phases.find(p => p.legacy_key === 'payment' || p.legacy_key === 'material_payment' || /payment/i.test(p.name))
  const stageOwner = new Map<number, { phase: ProgressPhaseDef; active: boolean }>()
  for (const p of phases) for (const st of p.stages) stageOwner.set(st.id, { phase: p, active: st.active })
  return (c: HistChange): number => {
    if (c.field === 'payment_status') return payment && payment.active ? payment.id : HIST_HIDDEN
    const sm = /^stage:(\d+)$/.exec(c.field)
    if (sm) { const o = stageOwner.get(Number(sm[1])); return o && o.active && o.phase.active ? o.phase.id : HIST_HIDDEN }
    const pm = /^phase:(\d+):(plan|actual)$/.exec(c.field)
    if (pm) { const p = phases.find(x => x.id === Number(pm[1])); return p && p.active ? p.id : HIST_HIDDEN }
    return HIST_HIDDEN
  }
}

export function chipLabel(c: HistChange): string {
  const pm = /^phase:\d+:(plan|actual)$/.exec(c.field)
  if (pm && !(c.label ?? '').includes('(hidden)')) return pm[1] === 'plan' ? 'Plan' : 'Actual'
  return c.label ?? fieldLabel(c.field)
}

export function histVal(c: { field: string; unit?: string | null }, v: string | null): string {
  return v == null || v === '' ? '–' : c.unit ? `${v} ${c.unit}` : c.field.startsWith('phase:') ? fmtDay(v) : v
}

export function sourceNote(b: Pick<AssemblyHistoryBatch, 'source' | 'fileName' | 'rolledBackBatchId'>): string {
  return b.source === 'import' ? `Import${b.fileName ? ` — ${b.fileName}` : ''}`
    : b.source === 'rollback' ? `Rollback of #${b.rolledBackBatchId ?? '?'}` : SOURCE_NOTE[b.source]
}
