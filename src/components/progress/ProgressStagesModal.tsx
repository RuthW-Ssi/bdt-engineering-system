import { PhaseColorPicker } from './PhaseColorPicker'
import { useEffect, useMemo, useState } from 'react'
import { X, ArrowUp, ArrowDown, Plus, Search, Lock, ChevronDown, ChevronRight } from 'lucide-react'
import { toast } from 'sonner'
import {
  useProgressStages, usePreviewFabPreset, useApplyFabPreset, useFabPresets, useSaveFabPreset, useDeleteFabPreset, usePreviewFabPresetUpdate,
} from '../../hooks/useProjectProgress'
import { KNOWN_DEPARTMENTS } from '../../api/users'
import type { InputType, ProgressDrop, ProgressPreset } from '../../api/projectProgress'
import {
  type PhaseRow, type StageRow, INPUT_TYPE_LABEL, DEFAULT_STATUS, newStage, newPhase, presetToRows, phasesToRows, rowsToInput,
  stagesTotal, rollupBasis, rowsProblem, splitEvenly, phaseDepartmentOptions, editableByText, dropsByPhase,
} from './progressStagesEditor'

// One modal for a project's progress stages AND the shared presets
// (2026-12-14, wiki project-progress-stages-plan; grew out of the 2026-12-08
// Fab stages modal). Phases (Fabrication, Transportation, …) each hold stages
// with an input type. Phases and stages are edited only in a preset; a project
// takes its config by "Use for this project". admin / BCD change things;
// everyone else can look.

interface Props { projectCode: string; onClose: () => void }
type Sel = { kind: 'project' } | { kind: 'preset'; id: number | null } // id null = a new preset

const mono = 'IBM Plex Mono, ui-monospace, monospace'
const cell: React.CSSProperties = {
  height: 34, border: '1px solid var(--color-chrome-100)', borderRadius: 7, padding: '0 10px', font: 'inherit', fontSize: 13, boxSizing: 'border-box', background: 'white',
}
const iconBtn: React.CSSProperties = {
  width: 34, height: 34, border: '1px solid var(--color-chrome-100)', borderRadius: 7, background: 'white', cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-chrome-600)',
}
const btn: React.CSSProperties = { fontSize: 13, padding: '7px 14px', borderRadius: 7, border: '1px solid var(--color-chrome-100)', background: 'white', cursor: 'pointer', color: 'var(--color-chrome-800)' }
const primary = (on: boolean): React.CSSProperties => ({
  fontSize: 13, fontWeight: 700, color: 'white', padding: '7px 18px', borderRadius: 7, border: 'none',
  background: on ? 'var(--color-ssi-600)' : 'var(--color-ssi-200)', cursor: on ? 'pointer' : 'default',
})
const caption: React.CSSProperties = { fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--color-chrome-600)' }
const chip: React.CSSProperties = { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, borderRadius: 999, padding: '3px 10px', border: '1px solid var(--color-chrome-100)', background: 'white' }
const STAGE_COLS = '26px minmax(0, 1fr) 150px 96px 76px 34px'

const moveIn = <T,>(list: T[], i: number, by: number): T[] => {
  const j = i + by
  if (j < 0 || j >= list.length) return list
  const next = list.slice();
  [next[i], next[j]] = [next[j], next[i]]
  return next
}

function StatusValues({ stage, onChange }: { stage: StageRow; onChange: (patch: Partial<StageRow>) => void }) {
  const [draft, setDraft] = useState('')
  const add = () => {
    const v = draft.trim()
    if (!v || stage.status_values.some(x => x.toLowerCase() === v.toLowerCase()) || stage.status_values.length >= 10) return
    onChange({ status_values: [...stage.status_values, v.slice(0, 40)] })
    setDraft('')
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', background: 'var(--color-chrome-50)', border: '1px solid var(--color-chrome-100)', borderRadius: 7, padding: '7px 10px', fontSize: 12, color: 'var(--color-chrome-600)' }}>
      <b style={{ color: 'var(--color-chrome-800)' }}>Values</b>
      {stage.status_values.map(v => {
        const done = v === stage.status_done
        return (
          <span key={v} style={{ ...chip, background: done ? 'var(--color-green-50)' : 'white', borderColor: done ? 'var(--color-green-200)' : 'var(--color-chrome-100)', color: done ? 'var(--color-green-800)' : 'var(--color-chrome-800)' }}>
            <button type="button" aria-label={`Mark ${v} as done`} onClick={() => onChange({ status_done: v })}
              style={{ all: 'unset', cursor: 'pointer' }}>{v}{done ? ' ✓ counts as done' : ''}</button>
            <button type="button" aria-label={`Remove value ${v}`} onClick={() => onChange({
              status_values: stage.status_values.filter(x => x !== v), status_done: done ? null : stage.status_done,
            })} style={{ all: 'unset', cursor: 'pointer', color: 'var(--color-chrome-400)' }}>×</button>
          </span>
        )
      })}
      <input aria-label="New status value" placeholder="+ value" value={draft} maxLength={40}
        onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add() } }} onBlur={add}
        style={{ ...cell, height: 26, width: 96, fontSize: 12, borderStyle: 'dashed', borderRadius: 999 }} />
      <span style={{ marginLeft: 'auto' }}>Click a value to mark it as “done”. Other values count 0.</span>
    </div>
  )
}

function StageTable({ phase, onChange }: { phase: PhaseRow; onChange: (stages: StageRow[]) => void }) {
  const rows = phase.stages
  const update = (i: number, patch: Partial<StageRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const total = stagesTotal(rows)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px 12px', borderTop: '1px solid var(--color-chrome-100)', background: 'white' }}>
      <div style={{ display: 'grid', gridTemplateColumns: STAGE_COLS, gap: 8, ...caption }}>
        <span>#</span><span>STAGE NAME</span><span>INPUT TYPE</span><span>WEIGHT</span><span>ORDER</span><span />
      </div>
      {rows.map((r, i) => (
        <div key={r.key} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ display: 'grid', gridTemplateColumns: STAGE_COLS, gap: 8, alignItems: 'center' }}>
            <span style={{ fontFamily: mono, fontSize: 12.5, color: 'var(--color-chrome-600)', textAlign: 'center' }}>{i + 1}</span>
            <input aria-label="Stage name" value={r.name} maxLength={60} onChange={e => update(i, { name: e.target.value })} style={{ ...cell, minWidth: 0 }} />
            <select aria-label="Input type" value={r.input_type} style={cell}
              onChange={e => {
                const t = e.target.value as InputType
                update(i, t === 'status' && !r.status_values.length
                  ? { input_type: t, status_values: DEFAULT_STATUS.values, status_done: DEFAULT_STATUS.done }
                  : { input_type: t })
              }}>
              {(Object.keys(INPUT_TYPE_LABEL) as InputType[]).map(t => <option key={t} value={t}>{INPUT_TYPE_LABEL[t]}</option>)}
            </select>
            <div style={{ position: 'relative' }}>
              <input aria-label="Weight" value={r.weight} inputMode="numeric"
                onChange={e => {
                  const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 3)
                  update(i, { weight: digits === '' ? '' : String(Math.min(100, Number(digits))) }) // a weight is never over 100
                }}
                style={{ ...cell, width: '100%', textAlign: 'right', paddingRight: 24, fontFamily: mono }} />
              <span style={{ position: 'absolute', right: 9, top: '50%', transform: 'translateY(-50%)', fontSize: 11, color: 'var(--color-chrome-400)' }}>%</span>
            </div>
            <div style={{ display: 'flex', gap: 4 }}>
              <button aria-label="Move stage up" disabled={i === 0} onClick={() => onChange(moveIn(rows, i, -1))} style={iconBtn}><ArrowUp size={14} /></button>
              <button aria-label="Move stage down" disabled={i === rows.length - 1} onClick={() => onChange(moveIn(rows, i, 1))} style={iconBtn}><ArrowDown size={14} /></button>
            </div>
            <button aria-label="Remove stage" onClick={() => onChange(rows.filter((_, j) => j !== i))} style={{ ...iconBtn, border: 'none', color: 'var(--color-chrome-400)' }}><X size={15} /></button>
          </div>
          {r.input_type === 'kg' && (
            <div style={{ background: 'var(--color-chrome-50)', border: '1px solid var(--color-chrome-100)', borderRadius: 7, padding: '7px 10px', fontSize: 12, color: 'var(--color-chrome-600)' }}>
              Typed in kg, up to the mark's weight. % = kg ÷ mark weight.
            </div>
          )}
          {r.input_type === 'status' && <StatusValues stage={r} onChange={patch => update(i, patch)} />}
        </div>
      ))}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <button onClick={() => onChange([...rows, newStage()])} style={{ ...cell, display: 'inline-flex', alignItems: 'center', gap: 4, borderStyle: 'dashed', color: 'var(--color-chrome-800)', cursor: 'pointer' }}>
          <Plus size={14} /> Add stage
        </button>
        <button onClick={() => onChange(splitEvenly(rows))} style={{ ...cell, color: 'var(--color-chrome-800)', cursor: 'pointer' }}>Split weight evenly</button>
        <span style={{ flexGrow: 1 }} />
        <span style={{ fontSize: 11.5, color: 'var(--color-chrome-600)' }}>{rollupBasis(rows)}</span>
        <span style={{
          fontFamily: mono, fontSize: 13, fontWeight: 600, padding: '5px 10px', borderRadius: 7,
          color: total === 100 ? 'var(--color-green-800)' : 'var(--color-ssi-600)', background: total === 100 ? 'var(--color-green-50)' : 'var(--color-ssi-50)',
        }}>{phase.name.trim() || 'Phase'} total {total}%</span>
      </div>
    </div>
  )
}

function PhaseCard({ phase, index, count, onChange, onMove, onRemove }: {
  phase: PhaseRow; index: number; count: number
  onChange: (patch: Partial<PhaseRow>) => void; onMove: (by: number) => void; onRemove: () => void
}) {
  const options = phaseDepartmentOptions(KNOWN_DEPARTMENTS, phase.departments)
  const total = stagesTotal(phase.stages)
  return (
    <div style={{ border: '1px solid var(--color-chrome-100)', borderRadius: 10, overflow: 'hidden', background: 'var(--color-chrome-50)', flexShrink: 0 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button aria-label={phase.open ? 'Collapse phase' : 'Expand phase'} onClick={() => onChange({ open: !phase.open })}
            style={{ all: 'unset', cursor: 'pointer', color: 'var(--color-chrome-600)', display: 'inline-flex' }}>
            {phase.open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </button>
          <input aria-label="Phase name" value={phase.name} maxLength={60} placeholder="Phase name" onChange={e => onChange({ name: e.target.value })}
            style={{ ...cell, width: 220, fontWeight: 600 }} />
          <button type="button" role="switch" aria-checked={phase.has_dates} aria-label="Plan / actual date" onClick={() => onChange({ has_dates: !phase.has_dates })}
            style={{ all: 'unset', display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--color-chrome-800)', cursor: 'pointer' }}>
            <span style={{ width: 32, height: 18, borderRadius: 999, background: phase.has_dates ? 'var(--color-ssi-600)' : 'var(--color-chrome-200)', position: 'relative', transition: 'background .15s' }}>
              <span style={{ position: 'absolute', top: 2, left: phase.has_dates ? 16 : 2, width: 14, height: 14, borderRadius: '50%', background: 'white', transition: 'left .15s' }} />
            </span>
            Plan / actual date
          </button>
          <span style={{ flexGrow: 1 }} />
          <span style={{ fontFamily: mono, fontSize: 12, color: total === 100 ? 'var(--color-chrome-600)' : 'var(--color-ssi-600)' }}>{phase.stages.length} stages · {total}%</span>
          <button aria-label="Move phase up" disabled={index === 0} onClick={() => onMove(-1)} style={iconBtn}><ArrowUp size={14} /></button>
          <button aria-label="Move phase down" disabled={index === count - 1} onClick={() => onMove(1)} style={iconBtn}><ArrowDown size={14} /></button>
          <button aria-label="Remove phase" onClick={onRemove} style={{ ...iconBtn, border: 'none', color: 'var(--color-chrome-400)' }}><X size={15} /></button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingLeft: 24 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-chrome-600)' }}>Editable by</span>
          <span style={{ ...chip, background: 'var(--color-chrome-50)', color: 'var(--color-chrome-600)' }}>BCD · always <Lock size={11} /></span>
          {phase.departments.map(d => (
            <span key={d} style={chip}>
              {d}
              <button aria-label={`Remove ${d}`} onClick={() => onChange({ departments: phase.departments.filter(x => x !== d) })}
                style={{ all: 'unset', cursor: 'pointer', color: 'var(--color-chrome-400)' }}>×</button>
            </span>
          ))}
          {options.length > 0 && (
            <select aria-label="Add department" value="" onChange={e => { if (e.target.value) onChange({ departments: [...phase.departments, e.target.value] }) }}
              style={{ ...cell, height: 26, fontSize: 12, borderRadius: 999 }}>
              <option value="">+ department</option>
              {options.map(d => <option key={d} value={d}>{d}</option>)}
            </select>
          )}
          <span title="Admin and BCD can always edit. Other departments view only. Also covers this phase's plan/actual dates."
            style={{ cursor: 'help', color: 'var(--color-chrome-400)', border: '1px solid var(--color-chrome-200)', borderRadius: '50%', width: 16, height: 16, fontSize: 10.5, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700 }}>i</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', paddingLeft: 24 }}>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--color-chrome-600)' }}>Colour</span>
          <PhaseColorPicker value={phase.color} onChange={color => onChange({ color })} />
        </div>
      </div>
      {phase.open && <StageTable phase={phase} onChange={stages => onChange({ stages })} />}
    </div>
  )
}

// A project's phases, read-only.
function ProjectPhases({ rows }: { rows: PhaseRow[] }) {
  return (
    <>
      {rows.map(p => (
        <div key={p.key} data-testid="phase-view" style={{ border: '1px solid var(--color-chrome-100)', borderRadius: 10, overflow: 'hidden', background: 'var(--color-chrome-50)', flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, padding: '9px 12px', flexWrap: 'wrap' }}>
            <span aria-hidden style={{ width: 10, height: 10, borderRadius: '50%', background: p.color, alignSelf: 'center' }} />
            <b style={{ fontSize: 13.5 }}>{p.name}</b>
            <span style={{ fontSize: 12, color: 'var(--color-chrome-600)' }}>Editable by {editableByText(p.departments)} · {p.has_dates ? 'has plan/actual date' : 'no dates'}</span>
          </div>
          <div style={{ padding: '8px 12px', fontSize: 13, background: 'white', borderTop: '1px solid var(--color-chrome-100)' }}>
            {p.stages.map((s, i) => (
              <span key={s.key} data-testid="stage-row">
                {i > 0 && ' · '}{s.name} <span style={{ fontFamily: mono }}>{s.weight}%</span> <span style={{ fontSize: 11.5, color: 'var(--color-chrome-600)' }}>({s.input_type})</span>
              </span>
            ))}
          </div>
        </div>
      ))}
    </>
  )
}

function DropList({ drops, max }: { drops: ProgressDrop[]; max: number }) {
  return (
    <div style={{ maxHeight: max, overflowY: 'auto', marginTop: 4, fontFamily: mono, fontSize: 11.5 }}>
      {drops.map(d => <div key={`${d.phase}-${d.zone}-${d.mark}`}>• {d.phase} · {d.zone} / {d.mark}: {d.from}% → {d.to}%</div>)}
    </div>
  )
}

function PresetPicker({ presets, onPick, canEdit }: { presets: ProgressPreset[]; onPick: (p: ProgressPreset) => void; canEdit: boolean }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div>
        <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--color-chrome-900)' }}>Start from a preset</div>
        <div style={{ fontSize: 12.5, color: 'var(--color-chrome-600)', marginTop: 2 }}>
          This project has no progress stages yet. Pick the preset that matches its process. To change them later, edit the preset and use it again.
        </div>
      </div>
      {!presets.length && <div style={{ fontSize: 13, color: 'var(--color-chrome-600)' }}>No presets yet{canEdit ? ' — create one with “+ New preset”.' : '.'}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
        {presets.map(p => (
          <button key={p.id} onClick={() => onPick(p)}
            style={{ textAlign: 'left', border: '1px solid var(--color-chrome-100)', borderRadius: 10, padding: 12, background: 'white', cursor: 'pointer', font: 'inherit', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--color-chrome-900)' }}>{p.name}</span>
            <span style={{ fontSize: 11.5, color: 'var(--color-chrome-600)', lineHeight: 1.5 }}>{p.phases.map(ph => ph.name).join(' · ')}</span>
            <span style={{ fontSize: 11, color: 'var(--color-chrome-600)' }}>{countStages(p)} stages · {p.phases.length} phases · used by {p.used_by}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

const countStages = (p: ProgressPreset) => p.phases.reduce((n, ph) => n + ph.stages.length, 0)

export function ProgressStagesModal({ projectCode, onClose }: Props) {
  const stagesQ = useProgressStages(projectCode)
  const presetsQ = useFabPresets()
  const preview = usePreviewFabPreset(projectCode)
  const applyPreset = useApplyFabPreset(projectCode)
  const savePreset = useSaveFabPreset()
  const deletePreset = useDeleteFabPreset()
  const previewUpdate = usePreviewFabPresetUpdate()

  const canEdit = !!stagesQ.data?.can_edit_config
  const presets = useMemo(() => presetsQ.data?.presets ?? [], [presetsQ.data])
  const inUse = stagesQ.data?.preset ?? null
  const [sel, setSel] = useState<Sel>({ kind: 'project' })
  const [query, setQuery] = useState('')
  const [presetDraft, setPresetDraft] = useState<{ name: string; rows: PhaseRow[] } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  // "Use for this project" waits here for the drop check + a confirm.
  const [pendingApply, setPendingApply] = useState<ProgressPreset | null>(null)
  // Saving a preset that projects use waits here for a confirm (it updates them all).
  const [pendingSave, setPendingSave] = useState(false)

  const projectRows = useMemo(() => phasesToRows(stagesQ.data?.phases ?? []), [stagesQ.data])
  const projectStageCount = projectRows.reduce((n, p) => n + p.stages.length, 0)
  const showPicker = sel.kind === 'project' && !projectRows.length

  const selPreset = sel.kind === 'preset' && sel.id != null ? presets.find(p => p.id === sel.id) ?? null : null
  const savedDraft = useMemo(() => (selPreset ? { name: selPreset.name, rows: presetToRows(selPreset) } : { name: '', rows: [] as PhaseRow[] }), [selPreset])
  const draft = presetDraft ?? savedDraft
  const problem = rowsProblem(draft.rows)
  const presetOk = !!draft.name.trim() && problem === ''
  const presetDirty = !!presetDraft && JSON.stringify({ n: draft.name.trim(), r: rowsToInput(draft.rows) }) !== JSON.stringify({ n: savedDraft.name.trim(), r: rowsToInput(savedDraft.rows) })

  const dropping = preview.data?.dropping ?? []
  useEffect(() => { if (!pendingApply) preview.reset() }, [pendingApply]) // eslint-disable-line react-hooks/exhaustive-deps

  const select = (next: Sel) => { setSel(next); setPresetDraft(null); setConfirmDelete(false); setPendingApply(null); setPendingSave(false); previewUpdate.reset() }
  const startApply = (p: ProgressPreset) => { setPendingApply(p); preview.mutate(p.id) }
  const confirmApply = () => {
    if (!pendingApply) return
    applyPreset.mutate(pendingApply.id, {
      onSuccess: () => { toast.success(`“${pendingApply.name}” is now ${projectCode}'s progress stages`); select({ kind: 'project' }) },
    })
  }
  const setRows = (rows: PhaseRow[]) => setPresetDraft({ name: draft.name, rows })
  const patchPhase = (i: number, patch: Partial<PhaseRow>) => setRows(draft.rows.map((p, j) => (j === i ? { ...p, ...patch } : p)))
  const draftBody = () => ({ name: draft.name.trim(), phases: rowsToInput(draft.rows) })
  const writePreset = () => {
    const id = sel.kind === 'preset' ? sel.id : null
    savePreset.mutate({ id: id ?? undefined, body: draftBody() }, {
      onSuccess: saved => {
        toast.success(saved.projects.length ? `Preset saved — ${saved.projects.length} project${saved.projects.length === 1 ? '' : 's'} updated` : 'Preset saved')
        setSel({ kind: 'preset', id: saved.id }); setPresetDraft(null); setPendingSave(false)
      },
    })
  }
  // A preset that projects use is saved only after a confirm showing what changes.
  const savePresetDraft = () => {
    if (selPreset && selPreset.projects.length) {
      setPendingSave(true)
      previewUpdate.reset() // never show an earlier draft's result
      previewUpdate.mutate({ id: selPreset.id, body: draftBody() })
    } else writePreset()
  }
  const removePreset = () => {
    if (!selPreset) return
    deletePreset.mutate(selPreset.id, { onSuccess: () => { toast.success('Preset deleted — projects keep their stages'); select({ kind: 'project' }) } })
  }

  const busy = applyPreset.isPending || savePreset.isPending || deletePreset.isPending
  const inUseSelected = !!selPreset && inUse?.id === selPreset.id
  const shown = presets.filter(p => p.name.toLowerCase().includes(query.trim().toLowerCase()))
  const listItem = (on: boolean): React.CSSProperties => ({
    display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, textAlign: 'left', padding: '9px 11px', borderRadius: 8,
    cursor: 'pointer', font: 'inherit', border: `1px solid ${on ? 'var(--color-ssi-600)' : 'transparent'}`, background: on ? 'white' : 'transparent', width: '100%',
  })

  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}
    >
      <div style={{ background: 'white', borderRadius: 12, width: '100%', maxWidth: 1040, height: 'min(760px, 92vh)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 22px', borderBottom: '1px solid var(--color-chrome-100)', flexShrink: 0 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--color-chrome-900)' }}>Progress stages</div>
            <div style={{ fontSize: 12, color: 'var(--color-chrome-600)', marginTop: 2 }}>
              Phases and stages for this project's progress. {canEdit ? 'Admin / BCD can change presets.' : 'View only — admin / BCD can change stages and presets.'}
            </div>
          </div>
          <button onClick={onClose} disabled={busy} aria-label="Close" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--color-chrome-400)', padding: 6 }}>
            <X size={18} />
          </button>
        </div>

        <div style={{ flex: '1 1 0', display: 'flex', minHeight: 0, overflow: 'hidden' }}>
          {/* Left — this project, then the presets */}
          <div style={{ flex: '0 0 260px', borderRight: '1px solid var(--color-chrome-100)', background: 'var(--color-chrome-50)', padding: 12, display: 'flex', flexDirection: 'column', gap: 6, minHeight: 0, boxSizing: 'border-box' }}>
            <span style={{ ...caption, letterSpacing: '0.08em', padding: '2px 6px' }}>THIS PROJECT</span>
            <button onClick={() => select({ kind: 'project' })} style={listItem(sel.kind === 'project')}>
              <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--color-chrome-900)' }}>{projectCode} progress</span>
              <span style={{ fontSize: 11.5, color: 'var(--color-chrome-600)' }}>{projectRows.length ? `${projectStageCount} stages · ${projectRows.length} phases${inUse ? ` · ${inUse.name}` : ''}` : 'Not set up yet'}</span>
            </button>
            <span style={{ ...caption, letterSpacing: '0.08em', padding: '10px 6px 2px' }}>PRESETS</span>
            <div style={{ position: 'relative' }}>
              <Search size={13} style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--color-chrome-400)' }} />
              <input aria-label="Search presets" placeholder="Search…" value={query} onChange={e => setQuery(e.target.value)}
                style={{ ...cell, width: '100%', paddingLeft: 28, height: 32 }} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, overflowY: 'auto', flexGrow: 1, minHeight: 60 }}>
              {shown.map(p => (
                <button key={p.id} onClick={() => select({ kind: 'preset', id: p.id })} style={listItem(sel.kind === 'preset' && sel.id === p.id)}>
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--color-chrome-900)' }}>{p.name}</span>
                  <span style={{ fontSize: 11.5, color: 'var(--color-chrome-600)' }}>
                    {countStages(p)} stages · {p.phases.length} phases · used by {p.used_by}
                    {inUse?.id === p.id && <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 700, color: 'var(--color-green-800)', background: 'var(--color-green-50)', borderRadius: 999, padding: '1px 7px' }}>In use</span>}
                  </span>
                </button>
              ))}
              {sel.kind === 'preset' && sel.id == null && (
                <div style={{ ...listItem(true), cursor: 'default' }}><span style={{ fontSize: 13.5, fontWeight: 600 }}>New preset</span></div>
              )}
            </div>
            {canEdit && (
              <button onClick={() => { select({ kind: 'preset', id: null }); setPresetDraft({ name: '', rows: [newPhase()] }) }}
                style={{ ...btn, borderStyle: 'dashed', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                <Plus size={14} /> New preset
              </button>
            )}
          </div>

          {/* Right — whatever is selected */}
          <div style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, padding: '16px 22px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {stagesQ.isLoading || presetsQ.isLoading ? (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--color-chrome-400)', fontSize: 13 }}>Loading…</div>
            ) : pendingSave && selPreset ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--color-chrome-900)' }}>Save “{draft.name.trim()}” and update {selPreset.projects.length} project{selPreset.projects.length === 1 ? '' : 's'}?</div>
                <div style={{ fontSize: 12.5, color: 'var(--color-chrome-600)', lineHeight: 1.6 }}>
                  Every project using this preset takes the new phases and stages at once. A phase or stage with the same name keeps its values; ones the preset no longer has are hidden (values kept).
                </div>
                {previewUpdate.isPending && <div style={{ fontSize: 12.5, color: 'var(--color-chrome-400)' }}>Checking which marks change…</div>}
                {previewUpdate.isError && (
                  <div style={{ fontSize: 12.5, color: 'var(--color-ssi-600)', background: 'var(--color-ssi-50)', borderRadius: 8, padding: '8px 12px' }}>
                    Could not check this change: {(previewUpdate.error as { response?: { data?: { message?: string } } } | null)?.response?.data?.message ?? 'please try again'}
                  </div>
                )}
                {previewUpdate.data?.projects.map(pr => (
                  <div key={pr.code} style={{ border: '1px solid var(--color-chrome-100)', borderRadius: 8, padding: '9px 12px', fontSize: 12.5 }}>
                    <b>{pr.code}</b>{' '}
                    {pr.dropping.length
                      ? <span style={{ color: 'var(--color-molten-600)' }}>— {pr.dropping.length} mark{pr.dropping.length === 1 ? '' : 's'} at 100% will drop</span>
                      : <span style={{ color: 'var(--color-green-800)' }}>— no mark at 100% drops</span>}
                    {pr.phases_added.length > 0 && <div style={{ marginTop: 3, color: 'var(--color-chrome-800)' }}>Phases added: {pr.phases_added.join(', ')} (start at 0%)</div>}
                    {pr.phases_removed.length > 0 && <div style={{ marginTop: 3, color: 'var(--color-molten-600)' }}>Phases hidden: {pr.phases_removed.join(', ')} (values kept)</div>}
                    {pr.stages_added.length > 0 && <div style={{ marginTop: 3, color: 'var(--color-chrome-800)' }}>Stages added: {pr.stages_added.join(', ')} (start at 0%)</div>}
                    {pr.stages_hidden.length > 0 && <div style={{ marginTop: 3, color: 'var(--color-molten-600)' }}>Stages hidden: {pr.stages_hidden.join(', ')} (values kept)</div>}
                    {pr.dropping.length > 0 && (
                      <div style={{ color: 'var(--color-molten-600)' }}>
                        {dropsByPhase(pr.dropping).map(([phase, n]) => <div key={phase} style={{ marginTop: 3 }}>{phase}: {n} mark{n === 1 ? '' : 's'} at 100% will drop</div>)}
                        <DropList drops={pr.dropping} max={90} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : pendingApply ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--color-chrome-900)' }}>Use “{pendingApply.name}” for {projectCode}?</div>
                <div style={{ fontSize: 12.5, color: 'var(--color-chrome-600)', lineHeight: 1.6 }}>
                  Its phases and stages replace this project's. A phase or stage with the same name keeps its values; ones it doesn't have are hidden (values kept, they come back if a preset has that name again).
                </div>
                <div style={{ fontSize: 12.5, color: 'var(--color-chrome-800)' }}>
                  {pendingApply.phases.map(ph => `${ph.name} (${ph.stages.map(s => `${s.name} ${s.weight}%`).join(', ')})`).join(' · ')}
                </div>
                {preview.isPending && <div style={{ fontSize: 12.5, color: 'var(--color-chrome-400)' }}>Checking which marks change…</div>}
                {preview.isSuccess && !dropping.length && <div style={{ fontSize: 12.5, color: 'var(--color-green-800)' }}>No mark at 100% drops.</div>}
                {dropping.length > 0 && (
                  <div style={{ background: 'var(--color-molten-50)', border: '1px solid var(--color-molten-100)', borderRadius: 8, padding: '9px 12px', fontSize: 12.5, color: 'var(--color-molten-600)', lineHeight: 1.6 }}>
                    <b>{dropping.length} mark{dropping.length === 1 ? ' is' : 's are'} at 100% in a phase today</b> and will drop until the new stages are filled:
                    {dropsByPhase(dropping).map(([phase, n]) => <div key={phase}>{phase}: {n} mark{n === 1 ? '' : 's'}</div>)}
                    <DropList drops={dropping} max={120} />
                  </div>
                )}
              </div>
            ) : sel.kind === 'project' ? (
              showPicker ? (
                <PresetPicker presets={presets} canEdit={canEdit} onPick={p => select({ kind: 'preset', id: p.id })} />
              ) : (
                <>
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--color-chrome-900)' }}>{projectCode} — stages used for progress</div>
                    <div style={{ fontSize: 12.5, color: 'var(--color-chrome-600)', marginTop: 2 }}>
                      {inUse ? <>Using preset <b>{inUse.name}</b>. </> : 'Not from a current preset. '}
                      To change them, edit a preset and press “Use for this project”.
                    </div>
                  </div>
                  <ProjectPhases rows={projectRows} />
                </>
              )
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={{ ...caption, letterSpacing: '0.08em' }}>
                    PRESET
                    {inUseSelected && <span style={{ marginLeft: 8, letterSpacing: 0, color: 'var(--color-green-800)', background: 'var(--color-green-50)', borderRadius: 999, padding: '2px 8px' }}>In use by this project</span>}
                  </span>
                  <input aria-label="Preset name" placeholder="Preset name" value={draft.name} disabled={!canEdit} maxLength={80}
                    onChange={e => setPresetDraft({ ...draft, name: e.target.value })} style={{ ...cell, height: 38, fontSize: 15, fontWeight: 600 }} />
                  <span style={{ fontSize: 12, color: 'var(--color-chrome-600)' }}>
                    {selPreset?.projects.length
                      ? <span title={selPreset.projects.join(', ')}>Saving updates every project using it ({selPreset.projects.length}): {selPreset.projects.slice(0, 6).join(', ')}{selPreset.projects.length > 6 ? ` +${selPreset.projects.length - 6} more` : ''}.</span>
                      : 'No project uses this preset yet.'}
                  </span>
                </div>
                {canEdit ? (
                  <>
                    {draft.rows.map((p, i) => (
                      <PhaseCard key={p.key} phase={p} index={i} count={draft.rows.length}
                        onChange={patch => patchPhase(i, patch)}
                        onMove={by => setRows(moveIn(draft.rows, i, by))}
                        onRemove={() => setRows(draft.rows.filter((_, j) => j !== i))} />
                    ))}
                    <button onClick={() => setRows([...draft.rows, newPhase()])}
                      style={{ ...cell, borderStyle: 'dashed', cursor: 'pointer', alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <Plus size={14} /> Add phase
                    </button>
                    {problem && draft.name.trim() && <div style={{ fontSize: 12, color: 'var(--color-ssi-600)' }}>{problem}</div>}
                  </>
                ) : <ProjectPhases rows={draft.rows} />}
                {confirmDelete && selPreset && (
                  <div style={{ background: 'var(--color-ssi-50)', border: '1px solid var(--color-ssi-100)', borderRadius: 8, padding: '9px 12px', fontSize: 12.5, color: 'var(--color-ssi-600)', display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ flexGrow: 1 }}>Delete preset “{selPreset.name}”? Projects that used it keep their stages.</span>
                    <button onClick={() => setConfirmDelete(false)} style={btn}>Keep</button>
                    <button onClick={removePreset} disabled={busy} style={{ ...btn, background: 'var(--color-ssi-600)', color: 'white', border: 'none', fontWeight: 700 }}>Delete</button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 22px', borderTop: '1px solid var(--color-chrome-100)', flexShrink: 0, background: 'white' }}>
          {canEdit && selPreset && !pendingApply && !pendingSave && <button onClick={() => setConfirmDelete(true)} disabled={busy} style={{ ...btn, color: 'var(--color-ssi-600)', borderColor: 'var(--color-ssi-100)' }}>Delete preset</button>}
          <span style={{ flexGrow: 1 }} />
          {pendingSave ? (
            <>
              <button onClick={() => { setPendingSave(false); previewUpdate.reset() }} disabled={busy} style={btn}>Back</button>
              <button onClick={writePreset} disabled={busy || previewUpdate.isPending || previewUpdate.isError} style={primary(!busy && !previewUpdate.isPending && !previewUpdate.isError)}>
                {savePreset.isPending ? 'Saving…' : `Save and update ${selPreset?.projects.length ?? 0} project${selPreset?.projects.length === 1 ? '' : 's'}`}
              </button>
            </>
          ) : pendingApply ? (
            <>
              <button onClick={() => setPendingApply(null)} disabled={busy} style={btn}>Back</button>
              <button onClick={confirmApply} disabled={busy || preview.isPending} style={primary(!busy && !preview.isPending)}>
                {applyPreset.isPending ? 'Applying…' : `Use for ${projectCode}`}
              </button>
            </>
          ) : (
            <>
              <button onClick={onClose} disabled={busy} style={btn}>{canEdit ? 'Cancel' : 'Close'}</button>
              {canEdit && sel.kind === 'preset' && (
                <>
                  {selPreset && !inUseSelected && (
                    <button onClick={() => startApply(selPreset)} disabled={busy || presetDirty}
                      title={presetDirty ? 'Save the preset first' : undefined}
                      style={{ ...btn, color: 'var(--color-ssi-600)', borderColor: 'var(--color-ssi-600)', fontWeight: 600, opacity: presetDirty ? 0.5 : 1 }}>Use for this project</button>
                  )}
                  <button onClick={savePresetDraft} disabled={busy || !presetOk || (!!selPreset && !presetDirty)} style={primary(presetOk && (!selPreset || presetDirty))}>
                    {savePreset.isPending ? 'Saving…' : 'Save preset'}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
