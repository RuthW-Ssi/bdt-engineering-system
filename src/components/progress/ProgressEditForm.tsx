import type { ProgressPhaseDef, ProgressStageDef, ProgressZoneRow, UpdateAssemblyProgressPayload } from '../../api/projectProgress'
import {
  dateInput, numInput, toInputDate, clampPct, clampPcs, groupHeader, NO_STAGES_MESSAGE, hasWeight, waitsForWeight, waitingText, fmtKg,
  livePhases, activeStagesOf, stageKeyOf, dateKeyOf, dateLabels, diffDraft, phasePct,
} from './progressEditShared'
import { fieldLabel } from '../../lib/fabStageLabels'
import { editableByText, lockedNote, canEditAnyPhase } from '../../lib/progressDepartments'
import { dateInputGuardHandlers } from '../../lib/dateInputGuard'
import { useStageLabels } from '../../hooks/useProjectProgress'

// Components only in this file (react-refresh/only-export-components wants
// a components-only file for Fast Refresh — the constants/helpers these use
// live in progressEditShared.ts).

// Percent stage inputs show a fixed "%" suffix so it is clear what is being typed.
export function PctInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div style={{ position: 'relative' }}>
      <input type="number" min={0} max={100} {...props} style={{ ...numInput, paddingRight: 22, ...props.style }} />
      <span style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', fontSize: 11, color: '#ABABAB', pointerEvents: 'none' }}>
        %
      </span>
    </div>
  )
}

// Section title (the phase) with "Editable by …", one note when the user's
// department can't edit it (locked phases stay visible, just disabled) and the
// phase % on the right. `dim` greys the title when the phase is locked.
export function SectionHeader({ label, notes, dim, meta, right }: { label: string; notes: string[]; dim: boolean; meta?: string; right?: string }) {
  return (
    <div style={{ ...groupHeader, display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: 10, color: dim ? '#ABABAB' : groupHeader.color }}>
      {label}
      {meta && <span style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0, textTransform: 'none', color: 'var(--color-chrome-400)' }}>{meta}</span>}
      {notes.map(n => (
        <span key={n} style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0, textTransform: 'none', color: '#8E8E8E' }}>{n} <span style={{ color: '#C8202A' }}>*</span></span>
      ))}
      {right && <span style={{ marginLeft: 'auto', fontFamily: 'IBM Plex Mono, ui-monospace, monospace', fontSize: 11.5, letterSpacing: 0, color: dim ? 'var(--color-chrome-400)' : 'var(--color-chrome-900)' }}>{right}</span>}
    </div>
  )
}

// Shown in place of the stage inputs while the project has no phases yet.
export function NoStagesNotice() {
  return (
    <div style={{ background: '#F7F7F7', border: '1px dashed #C8C8C8', borderRadius: 8, padding: '10px 12px', fontSize: 12, color: '#555', marginBottom: 12, lineHeight: 1.6 }}>
      {NO_STAGES_MESSAGE}
    </div>
  )
}

export function FieldGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      <span style={{ fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#8E8E8E' }}>{label}</span>
      {children}
    </div>
  )
}

type Values = Record<string, unknown>

// One stage's input by its type. `bulk`: no row to clamp against (each row
// clamps on the server), a blank box until touched, a "No change" select.
function StageInput({ stage, values, onSet, qty, weightKg, disabled, bulk, touched, original, overBy }: {
  stage: ProgressStageDef; values: Values; onSet: (key: string, v: unknown) => void
  qty: number; weightKg: number | null; disabled: boolean; bulk: boolean; touched?: Set<string>
  original?: Values; overBy?: number
}) {
  const key = stageKeyOf(stage)
  const shown = bulk && !touched?.has(key) ? '' : (values[key] as string | number | null | undefined) ?? ''
  const grey = bulk && !touched?.has(key) ? { color: 'var(--color-chrome-400)' } : undefined
  if (stage.input_type === 'pct') {
    return (
      <FieldGroup label={fieldLabel(key)}>
        <PctInput
          placeholder={bulk ? '—' : undefined}
          value={shown}
          disabled={disabled}
          onFocus={e => e.target.select()}
          onChange={e => onSet(key, e.target.value === '' ? '' : Number(e.target.value))}
          onBlur={() => { if (shown !== '') onSet(key, clampPct(Number(shown))) }}
          style={grey}
        />
      </FieldGroup>
    )
  }
  if (stage.input_type === 'pcs') {
    return (
      <FieldGroup label={bulk ? `${stage.name} (pcs)` : `${stage.name} / ${qty} pcs`}>
        <input
          type="number" min={0} max={bulk ? undefined : qty} placeholder={bulk ? '—' : undefined}
          value={shown}
          disabled={disabled}
          onFocus={e => e.target.select()}
          onChange={e => onSet(key, e.target.value === '' ? (bulk ? '' : 0) : bulk ? Math.max(0, Math.round(Number(e.target.value))) : clampPcs(Number(e.target.value), qty))}
          style={{ ...numInput, ...grey }}
        />
      </FieldGroup>
    )
  }
  if (stage.input_type === 'kg') {
    // No weight yet: typed raw, no max (the % waits for the BOM weight). With a weight: capped at it.
    const weighed = !bulk && hasWeight(weightKg)
    const changed = original ? Number(shown || 0) !== Number(original[key] ?? 0) : true
    const over = weighed && Number(shown || 0) > (weightKg ?? 0) && changed
    const storedOver = weighed && !changed && (overBy ?? 0) > 0
    return (
      <FieldGroup label={bulk || !weighed ? `${stage.name} (kg)` : `${stage.name} / ${fmtKg(weightKg ?? 0)} kg`}>
        <div style={{ position: 'relative' }}>
          <input
            type="number" min={0} step="any" placeholder={bulk ? '—' : undefined}
            value={shown}
            disabled={disabled}
            onFocus={e => e.target.select()}
            onChange={e => onSet(key, e.target.value === '' ? (bulk ? '' : 0) : Math.max(0, Number(e.target.value)))}
            style={{ ...numInput, paddingRight: 24, ...grey, ...(over || storedOver ? { border: '1px solid var(--color-ssi-600)' } : null) }}
          />
          <span style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', fontSize: 11, color: 'var(--color-chrome-400)', pointerEvents: 'none' }}>kg</span>
        </div>
        {over && <span style={{ fontSize: 10.5, color: 'var(--color-ssi-600)' }}>max {fmtKg(weightKg ?? 0)} kg</span>}
        {storedOver && <span style={{ fontSize: 10.5, color: 'var(--color-ssi-600)' }}>over BOM weight by {fmtKg(overBy ?? 0)} kg</span>}
      </FieldGroup>
    )
  }
  return (
    <FieldGroup label={fieldLabel(key)}>
      <select
        value={bulk && !touched?.has(key) ? '' : String(shown)}
        disabled={disabled}
        onChange={e => onSet(key, e.target.value)}
        style={{ ...dateInput, width: '100%', ...grey }}
      >
        {bulk && <option value="" disabled>No change</option>}
        {stage.status_values.map(v => <option key={v} value={v}>{v}</option>)}
      </select>
    </FieldGroup>
  )
}

// One phase: header (name, "Editable by", phase %), its stage inputs, its Plan / Actual dates.
export function PhaseSection({ phase, values, onSet, qty, weightKg, saving, bulk = false, touched, canEdit, original, kgOver }: {
  phase: ProgressPhaseDef; values: Values; onSet: (key: string, v: unknown) => void
  qty: number; weightKg: number | null; saving: boolean; bulk?: boolean; touched?: Set<string>; canEdit: boolean
  original?: Values; kgOver?: Record<number, number>
}) {
  const locked = !canEdit
  const disabled = saving || locked
  const labels = dateLabels(phase)
  const stages = activeStagesOf(phase)
  const note = lockedNote(phase)
  const dateField = (which: 'plan' | 'actual') => {
    const key = dateKeyOf(phase, which)
    const value = bulk && !touched?.has(key) ? '' : toInputDate((values[key] as string | null | undefined) ?? null)
    return (
      <FieldGroup key={key} label={labels[which]}>
        <input
          type="date"
          value={value}
          disabled={disabled}
          style={{ ...dateInput, width: '100%', color: value ? 'var(--color-chrome-900)' : 'var(--color-chrome-400)' }}
          {...dateInputGuardHandlers(v => onSet(key, v || null), `${phase.name} ${labels[which]}`)}
        />
      </FieldGroup>
    )
  }
  return (
    <>
      <SectionHeader
        label={phase.name}
        meta={note ? undefined : `Editable by ${editableByText(phase)}`}
        notes={note ? [note] : []}
        dim={locked}
        right={bulk ? undefined : waitsForWeight(phase, weightKg) ? waitingText(phase, values) : `${Math.round(phasePct(phase, values, qty, weightKg))}%`}
      />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '10px 14px', marginBottom: phase.has_dates ? 12 : 16 }}>
        {stages.map(s => (
          <StageInput key={s.id} stage={s} values={values} onSet={onSet} qty={qty} weightKg={weightKg} disabled={disabled} bulk={bulk} touched={touched} original={original} overBy={kgOver?.[s.id]} />
        ))}
      </div>
      {phase.has_dates && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '10px 14px', marginBottom: 16 }}>
          {dateField('plan')}
          {dateField('actual')}
        </div>
      )}
    </>
  )
}

// The single-row edit fields (one section per phase, then Save/Cancel) — used
// both inline (ProgressAssemblyTable's accordion) and inside a popup
// (ProgressEditModal, from the Overview tab's 3D-click flow). The caller owns
// the draft state; this is a pure controlled form plus the save/cancel footer,
// so both call sites share one implementation instead of two copies drifting apart.
export function ProgressEditFields({
  row, phases, draft, onChange, saving, onSave, onCancel,
}: {
  row: ProgressZoneRow
  phases: ProgressPhaseDef[]
  draft: UpdateAssemblyProgressPayload
  onChange: (updater: (d: UpdateAssemblyProgressPayload) => UpdateAssemblyProgressPayload) => void
  saving: boolean
  onSave: () => void
  onCancel: () => void
}) {
  const qty = Math.max(1, Math.round(row.qty ?? 1))
  useStageLabels() // re-render when stage names arrive
  const live = livePhases(phases)
  const d = draft as Values
  const dirty = Object.keys(diffDraft(draft, row, phases)).length > 0
  // A kg typed over the mark's weight can't be saved (the server would clamp it silently). A stored value
  // that is over (the weight changed later) is left alone until someone edits it.
  const orig = row as unknown as Values
  const kgOver = live.some(p => activeStagesOf(p).some(s => s.input_type === 'kg' && (row.weight_kg ?? 0) > 0
    && Number(d[stageKeyOf(s)] ?? 0) > (row.weight_kg ?? 0) && Number(d[stageKeyOf(s)] ?? 0) !== Number(orig[stageKeyOf(s)] ?? 0)))
  const canSave = dirty && !kgOver

  return (
    <>
      {!live.length && <NoStagesNotice />}
      {live.map(p => (
        <PhaseSection
          key={p.id} phase={p} values={d} qty={qty} weightKg={row.weight_kg} saving={saving} canEdit={p.can_edit} original={orig} kgOver={row.kg_over}
          onSet={(key, v) => onChange(prev => ({ ...prev, [key]: v }))}
        />
      ))}

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 4 }}>
        {canEditAnyPhase(live) && <button
          onClick={onSave}
          disabled={saving || !canSave}
          style={{
            font: 'inherit', fontSize: 12.5, fontWeight: 700, color: 'white',
            background: canSave ? 'var(--color-ssi-600)' : 'var(--color-ssi-200)', border: 'none', borderRadius: 8,
            padding: '7px 18px', cursor: canSave ? 'pointer' : 'default',
          }}
        >
          Save
        </button>}
        <button
          onClick={onCancel}
          disabled={saving}
          style={{ font: 'inherit', fontSize: 12.5, fontWeight: 600, color: '#8E8E8E', background: 'none', border: 'none', cursor: 'pointer' }}
        >
          Cancel
        </button>
        {dirty && <span style={{ fontSize: 11, color: '#ABABAB' }}>Unsaved changes</span>}
      </div>
    </>
  )
}
