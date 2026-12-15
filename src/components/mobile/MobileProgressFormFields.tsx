import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Trash2 } from 'lucide-react'
import { useUpdateAssemblyProgress, useDeletePlaceholderAssembly, useProgressStages } from '../../hooks/useProjectProgress'
import { usePermission } from '../../hooks/usePermission'
import { useConfirm } from '../ui/ConfirmDialog'
import type { ProgressPhaseDef, ProgressStageDef, ProgressZoneRow, UpdateAssemblyProgressPayload } from '../../api/projectProgress'
import { fieldLabel } from '../../lib/fabStageLabels'
import {
  rowToDraft, diffDraft, NO_STAGES_MESSAGE, hasWeight, waitsForWeight, waitingText, fmtKg, livePhases, activeStagesOf, stageKeyOf, dateKeyOf, dateLabels, phasePct,
  clampPct, clampPcs, toInputDate,
} from '../progress/progressEditShared'
import { MobileDateWheelPicker } from './MobileDateWheelPicker'
import { editableByText, lockedNote, canEditAnyPhase } from '../../lib/progressDepartments'

// rowToDraft / diffDraft are the desktop form's (progressEditShared) — the
// form is the project's phases, each with its stages and dates (2026-12-14).

const section = 'text-[11px] font-bold uppercase tracking-wide text-ssi-600 mt-5 mb-2 first:mt-0'
const label = 'block text-xs font-medium text-chrome-600 mb-1'
const input = 'w-full bg-white border border-chrome-200 rounded-lg px-3 py-3 text-[15px] focus:outline-none focus:border-ssi-600'

interface Props {
  code: string
  row: ProgressZoneRow
  onSaved?: () => void
  // 'page' pins Save to the full viewport bottom (MobileProgressForm's own
  // shell handles the safe-area padding that requires). 'sheet' pins it to
  // the bottom of its own scroll container instead — MobileProgressSheet's
  // sheet body, not the viewport, since the sheet doesn't span full height.
  variant: 'page' | 'sheet'
}

// Phase title with "Editable by …" and its % on the right; a phase the user's
// department can't edit shows a lock note instead of being hidden.
function Section({ title, meta, note, right }: { title: string; meta: string; note: string | null; right: string }) {
  return (
    <div className={`${section} flex items-baseline gap-2`}>
      {title}
      <span className="text-[11px] font-medium normal-case tracking-normal text-chrome-400">{note ?? meta}{note && <span className="text-ssi-600"> *</span>}</span>
      <span className="ml-auto font-mono text-[12px] normal-case tracking-normal text-chrome-700">{right}</span>
    </div>
  )
}

// One stage's input by its type (mobile styling).
function StageField({ stage, value, onSet, qty, weightKg, disabled, original, overBy }: {
  stage: ProgressStageDef; value: unknown; onSet: (v: unknown) => void; qty: number; weightKg: number | null; disabled: boolean
  original?: Record<string, unknown>; overBy?: number
}) {
  const key = stageKeyOf(stage)
  const dis = 'disabled:bg-chrome-50 disabled:text-chrome-400'
  if (stage.input_type === 'pct') {
    return (
      <div className="min-w-0">
        <label className={label}>{fieldLabel(key)}</label>
        <div className="relative">
          <input type="number" min={0} max={100} inputMode="numeric" value={(value as number | '') ?? 0} disabled={disabled} onFocus={e => e.target.select()}
            onChange={e => onSet(e.target.value === '' ? '' : Number(e.target.value))}
            onBlur={() => onSet(clampPct(Number(value ?? 0)))}
            className={`${input} pr-8 ${dis}`} />
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-chrome-400">%</span>
        </div>
      </div>
    )
  }
  if (stage.input_type === 'pcs') {
    return (
      <div className="min-w-0">
        <label className={label}>{stage.name} (pcs, max {qty})</label>
        <input type="number" min={0} max={qty} inputMode="numeric" disabled={disabled} value={(value as number) ?? 0} onFocus={e => e.target.select()}
          onChange={e => onSet(clampPcs(Number(e.target.value), qty))} className={`${input} ${dis}`} />
      </div>
    )
  }
  if (stage.input_type === 'kg') {
    // No weight yet: typed raw, no max (the % waits for the BOM weight).
    const weighed = hasWeight(weightKg)
    const changed = Number(value ?? 0) !== Number(original?.[key] ?? 0)
    const over = weighed && Number(value ?? 0) > (weightKg ?? 0) && changed
    const storedOver = weighed && !changed && (overBy ?? 0) > 0
    return (
      <div className="min-w-0">
        <label className={label}>{weighed ? `${stage.name} / ${fmtKg(weightKg ?? 0)} kg` : `${stage.name} (kg)`}</label>
        <input type="number" min={0} step="any" inputMode="decimal" disabled={disabled} value={(value as number) ?? 0}
          onFocus={e => e.target.select()}
          onChange={e => onSet(e.target.value === '' ? 0 : Math.max(0, Number(e.target.value)))}
          className={`${input} ${dis} ${over || storedOver ? 'border-ssi-600' : ''}`} />
        {over && <div className="text-[11px] text-ssi-600 mt-1">max {fmtKg(weightKg ?? 0)} kg</div>}
        {storedOver && <div className="text-[11px] text-ssi-600 mt-1">over BOM weight by {fmtKg(overBy ?? 0)} kg</div>}
      </div>
    )
  }
  return (
    <div className="min-w-0">
      <label className={label}>{fieldLabel(key)}</label>
      <select disabled={disabled} value={String(value ?? '')} onChange={e => onSet(e.target.value)} className={`${input} ${dis}`}>
        {stage.status_values.map(v => <option key={v} value={v}>{v}</option>)}
      </select>
    </div>
  )
}

export function MobileProgressFormFields({ code, row, onSaved, variant }: Props) {
  const canUpdate = usePermission('project-tracking', 'update')
  // Each phase is editable by the departments it lists (+ BCD, admin) — the
  // backend enforces it; locked phases stay visible with a note.
  const phases: ProgressPhaseDef[] = useProgressStages(code).data?.phases ?? []
  const live = livePhases(phases)
  // Delete is gated on its own permission tier, separate from ordinary
  // progress-entry 'update' — see the design note on projects.controller.ts's
  // deletePlaceholderAssembly endpoint.
  const canDelete = usePermission('project-tracking', 'delete')
  const updateMutation = useUpdateAssemblyProgress(code)
  const navigate = useNavigate()
  const confirm = useConfirm()
  const deleteMutation = useDeletePlaceholderAssembly(code)

  const handleDelete = async () => {
    const ok = await confirm({
      title: `Delete ${row.mark}?`,
      message: 'Removes this assembly from Pending BOM. Any progress entered for it is discarded and cannot be recovered.',
      variant: 'danger',
      confirmLabel: 'Delete',
    })
    if (!ok) return
    deleteMutation.mutate(row.assembly_id, { onSuccess: () => navigate(-1) })
  }

  const [draft, setDraft] = useState<UpdateAssemblyProgressPayload>(() => rowToDraft(row, phases))
  // Resync only when switching assemblies, not on every local edit.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { setDraft(rowToDraft(row, phases)) }, [row.assembly_id, phases.length])

  const qty = Math.max(1, Math.round(row.qty ?? 1))
  const d = draft as Record<string, unknown>
  const set = (k: string, v: unknown) => setDraft(prev => ({ ...prev, [k]: v }) as UpdateAssemblyProgressPayload)
  const kgOver = live.some(p => activeStagesOf(p).some(s => s.input_type === 'kg' && (row.weight_kg ?? 0) > 0
    && Number(d[stageKeyOf(s)] ?? 0) > (row.weight_kg ?? 0) && Number(d[stageKeyOf(s)] ?? 0) !== Number((row as unknown as Record<string, unknown>)[stageKeyOf(s)] ?? 0)))

  const handleSave = () => {
    const payload = diffDraft(draft, row, phases)
    if (!Object.keys(payload).length) { toast.info('No changes to save'); return }
    updateMutation.mutate(
      { assemblyId: row.assembly_id, payload },
      {
        onSuccess: () => { toast.success(`${row.mark} saved`); onSaved?.() },
        // Errors (incl. the department 403 message) are toasted once by the
        // hook's global handler — no second toast here.
      },
    )
  }

  return (
    <>
      <div className="p-4">
        {!canUpdate && (
          <div className="mb-4 bg-molten-50 border border-molten-100 text-molten-600 text-sm rounded-lg p-3">
            You don't have permission to edit progress — view only.
          </div>
        )}

        {!live.length && (
          <div className="mb-3 bg-chrome-50 border border-dashed border-chrome-200 text-chrome-600 text-sm rounded-lg p-3">{NO_STAGES_MESSAGE}</div>
        )}
        {live.map(p => {
          const labels = dateLabels(p)
          const off = !canUpdate || !p.can_edit
          return (
            <div key={p.id}>
              <Section title={p.name} meta={`Editable by ${editableByText(p)}`} note={canUpdate ? lockedNote(p) : null} right={waitsForWeight(p, row.weight_kg) ? waitingText(p, d) : `${Math.round(phasePct(p, d, qty, row.weight_kg))}%`} />
              <div className="grid grid-cols-2 gap-3">
                {activeStagesOf(p).map(s => (
                  <StageField key={s.id} stage={s} value={d[stageKeyOf(s)]} onSet={v => set(stageKeyOf(s), v)} qty={qty} weightKg={row.weight_kg} disabled={off} original={row as unknown as Record<string, unknown>} overBy={row.kg_over?.[s.id]} />
                ))}
              </div>
              {p.has_dates && (
                <div className="grid grid-cols-2 gap-3 mt-3">
                  {(['plan', 'actual'] as const).map(which => (
                    <div key={which} className="min-w-0">
                      <label className={label}>{labels[which]}</label>
                      <MobileDateWheelPicker
                        label={`${p.name} ${labels[which]}`}
                        value={toInputDate((d[dateKeyOf(p, which)] as string | null) ?? null)}
                        onChange={v => set(dateKeyOf(p, which), v)}
                        disabled={off}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        })}

        {/* Delete only ever applies to placeholder (Pending BOM) assemblies,
            and only from the full-page form — not the quick-edit sheet
            (variant='sheet', opened from the 3D tap-to-select flow), where a
            destructive action reachable mid-modal felt like the wrong place
            for it. Positioned last, after every field, not up by the header
            — matches where a "danger zone" action reads best on this form. */}
        {variant === 'page' && row.is_placeholder && canDelete && (
          <button
            onClick={handleDelete}
            disabled={deleteMutation.isPending}
            className="w-full mt-5 flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border border-red-200 text-red-600 text-[13px] font-medium active:bg-red-50 disabled:opacity-50"
          >
            <Trash2 size={14} />
            {deleteMutation.isPending ? 'Deleting…' : 'Delete this assembly'}
          </button>
        )}
      </div>

      {canUpdate && canEditAnyPhase(live) && (
        <div
          className={
            variant === 'page'
              ? 'fixed bottom-0 left-0 right-0 bg-white border-t border-chrome-100 p-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]'
              : 'sticky bottom-0 bg-white border-t border-chrome-100 p-3'
          }
        >
          <button
            onClick={handleSave}
            disabled={updateMutation.isPending || kgOver}
            className="w-full py-3.5 rounded-lg bg-ssi-600 text-white font-semibold text-[15px] active:bg-ssi-800 disabled:opacity-50"
          >
            {updateMutation.isPending ? 'Saving…' : 'Save Progress'}
          </button>
        </div>
      )}
    </>
  )
}
