import { useEffect, useMemo, useState } from 'react'
import { X, ArrowUp, ArrowDown, Plus, Search } from 'lucide-react'
import { toast } from 'sonner'
import {
  useFabStages, usePreviewFabPreset, useApplyFabPreset, useFabPresets, useSaveFabPreset, useDeleteFabPreset, usePreviewFabPresetUpdate,
} from '../../hooks/useProjectProgress'
import type { FabPreset } from '../../api/projectProgress'
import {
  type Row, nextKey, stagesToRows, presetToRows, rowsToInput, presetRowsToInput, rowsTotal, rowsProblem, splitEvenly,
} from './fabStagesEditor'

// One modal for a project's fabrication stages AND the shared presets
// (2026-12-08, wiki project-fab-stages-plan). Stages are edited only in a
// preset (option ข); a project takes its list by "Use for this project".
// A project with no stages opens on the preset picker. admin / BCD change
// things; everyone else can look.

interface Props { projectCode: string; onClose: () => void }
type Sel = { kind: 'project' } | { kind: 'preset'; id: number | null } // id null = a new preset

const mono = 'IBM Plex Mono, ui-monospace, monospace'
const cell: React.CSSProperties = {
  height: 34, border: '1px solid #DCDCDC', borderRadius: 7, padding: '0 10px', font: 'inherit', fontSize: 13, boxSizing: 'border-box', background: 'white',
}
const iconBtn: React.CSSProperties = {
  width: 34, height: 34, border: '1px solid #DCDCDC', borderRadius: 7, background: 'white', cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: '#555',
}
const btn: React.CSSProperties = { fontSize: 13, padding: '7px 14px', borderRadius: 7, border: '1px solid #E0E0E0', background: 'white', cursor: 'pointer', color: '#333' }
const primary = (on: boolean): React.CSSProperties => ({
  fontSize: 13, fontWeight: 700, color: 'white', padding: '7px 18px', borderRadius: 7, border: 'none',
  background: on ? '#C8202A' : '#E3A5A9', cursor: on ? 'pointer' : 'default',
})
const PROBLEM_TEXT = { empty: '', name: 'Every stage needs a name.', duplicate: 'Two stages have the same name.', total: '' } as const

function StageEditor({ rows, onChange, disabled }: { rows: Row[]; onChange: (rows: Row[]) => void; disabled: boolean }) {
  const update = (i: number, patch: Partial<Row>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const move = (i: number, by: number) => {
    const j = i + by
    if (j < 0 || j >= rows.length) return
    const next = rows.slice();
    [next[i], next[j]] = [next[j], next[i]]
    onChange(next)
  }
  const total = rowsTotal(rows)
  const problem = rowsProblem(rows)
  if (disabled) {
    // Read-only: a plain list, so nothing looks like it could be typed into.
    return (
      <div style={{ border: '1px solid #EFEFEF', borderRadius: 8, overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '36px minmax(0, 1fr) 80px', gap: 8, padding: '7px 12px', background: '#FAFAFA', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', color: '#6E6E6E' }}>
          <span>#</span><span>STAGE</span><span style={{ textAlign: 'right' }}>WEIGHT</span>
        </div>
        {!rows.length && <div style={{ padding: 14, fontSize: 13, color: '#6E6E6E', textAlign: 'center' }}>No stages.</div>}
        {rows.map((r, i) => (
          <div key={r.key} data-testid="stage-row" style={{ display: 'grid', gridTemplateColumns: '36px minmax(0, 1fr) 80px', gap: 8, padding: '8px 12px', borderTop: '1px solid #F2F2F2', fontSize: 13 }}>
            <span style={{ fontFamily: mono, color: '#6E6E6E' }}>{i + 1}</span>
            <span style={{ color: '#1F1F1F' }}>{r.name}</span>
            <span style={{ fontFamily: mono, textAlign: 'right' }}>{r.weight}%</span>
          </div>
        ))}
      </div>
    )
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '26px minmax(0, 1fr) 96px 76px 34px', gap: 8, fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', color: '#6E6E6E' }}>
        <span>#</span><span>STAGE NAME</span><span>WEIGHT</span><span>ORDER</span><span />
      </div>
      {!rows.length && (
        <div style={{ border: '1px dashed #C8C8C8', borderRadius: 8, padding: 14, fontSize: 13, color: '#6E6E6E', textAlign: 'center' }}>
          No stages{disabled ? '.' : ' — add the first one.'}
        </div>
      )}
      {rows.map((r, i) => (
        <div key={r.key} style={{ display: 'grid', gridTemplateColumns: '26px minmax(0, 1fr) 96px 76px 34px', gap: 8, alignItems: 'center' }}>
          <span style={{ fontFamily: mono, fontSize: 12.5, color: '#6E6E6E', textAlign: 'center' }}>{i + 1}</span>
          <input aria-label="Stage name" value={r.name} disabled={disabled} maxLength={60}
            onChange={e => update(i, { name: e.target.value })} style={{ ...cell, minWidth: 0 }} />
          <div style={{ position: 'relative' }}>
            <input aria-label="Weight" value={r.weight} disabled={disabled} inputMode="numeric"
              onChange={e => {
                const digits = e.target.value.replace(/[^0-9]/g, '').slice(0, 3)
                update(i, { weight: digits === '' ? '' : String(Math.min(100, Number(digits))) }) // a weight is never over 100
              }}
              style={{ ...cell, width: '100%', textAlign: 'right', paddingRight: 24, fontFamily: mono }} />
            <span style={{ position: 'absolute', right: 9, top: '50%', transform: 'translateY(-50%)', fontSize: 11, color: '#8E8E8E' }}>%</span>
          </div>
          <div style={{ display: 'flex', gap: 4 }}>
            <button aria-label="Move up" disabled={disabled || i === 0} onClick={() => move(i, -1)} style={iconBtn}><ArrowUp size={14} /></button>
            <button aria-label="Move down" disabled={disabled || i === rows.length - 1} onClick={() => move(i, 1)} style={iconBtn}><ArrowDown size={14} /></button>
          </div>
          <button aria-label="Remove stage" disabled={disabled} onClick={() => onChange(rows.filter((_, j) => j !== i))}
            style={{ ...iconBtn, border: 'none', color: '#8E8E8E' }}><X size={15} /></button>
        </div>
      ))}
      {!disabled && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
          <button onClick={() => onChange([...rows, { key: nextKey(), name: '', weight: '0' }])}
            style={{ ...cell, display: 'inline-flex', alignItems: 'center', gap: 4, borderStyle: 'dashed', color: '#444', cursor: 'pointer' }}>
            <Plus size={14} /> Add stage
          </button>
          <button onClick={() => onChange(splitEvenly(rows))} style={{ ...cell, color: '#444', cursor: 'pointer' }}>Split weight evenly</button>
          <span style={{ flexGrow: 1 }} />
          <span style={{
            fontFamily: mono, fontSize: 13, fontWeight: 600, padding: '5px 10px', borderRadius: 7,
            color: total === 100 ? '#1E7B3C' : '#B42318', background: total === 100 ? '#E7F5EC' : '#FDECEC',
          }}>Total {total}%</span>
        </div>
      )}
      {!disabled && PROBLEM_TEXT[problem || 'empty'] && <div style={{ fontSize: 12, color: '#B42318' }}>{PROBLEM_TEXT[problem || 'empty']}</div>}
    </div>
  )
}

function PresetPicker({ presets, onPick, canEdit }: { presets: FabPreset[]; onPick: (p: FabPreset) => void; canEdit: boolean }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div>
        <div style={{ fontSize: 15, fontWeight: 600, color: '#1F1F1F' }}>Start from a preset</div>
        <div style={{ fontSize: 12.5, color: '#555', marginTop: 2 }}>
          This project has no fabrication stages yet. Pick the preset that matches its process. To change stages later, edit the preset and use it again.
        </div>
      </div>
      {!presets.length && <div style={{ fontSize: 13, color: '#6E6E6E' }}>No presets yet{canEdit ? ' — create one with “+ New preset”.' : '.'}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
        {presets.map(p => (
          <button key={p.id} onClick={() => onPick(p)}
            style={{ textAlign: 'left', border: '1px solid #DCDCDC', borderRadius: 10, padding: 12, background: 'white', cursor: 'pointer', font: 'inherit', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: '#1F1F1F' }}>{p.name}</span>
            <span style={{ fontSize: 11.5, color: '#555', lineHeight: 1.5 }}>{p.items.map(i => `${i.name} ${i.weight}`).join(' · ')}</span>
            <span style={{ fontSize: 11, color: '#6E6E6E' }}>{p.items.length} stages · used by {p.used_by} project{p.used_by === 1 ? '' : 's'}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export function FabStagesModal({ projectCode, onClose }: Props) {
  const stagesQ = useFabStages(projectCode)
  const presetsQ = useFabPresets()
  const preview = usePreviewFabPreset(projectCode)
  const applyPreset = useApplyFabPreset(projectCode)
  const savePreset = useSaveFabPreset()
  const deletePreset = useDeleteFabPreset()
  const previewUpdate = usePreviewFabPresetUpdate()

  const canEdit = !!stagesQ.data?.can_edit
  const presets = useMemo(() => presetsQ.data?.presets ?? [], [presetsQ.data])
  const inUse = stagesQ.data?.preset ?? null
  const [sel, setSel] = useState<Sel>({ kind: 'project' })
  const [query, setQuery] = useState('')
  const [presetDraft, setPresetDraft] = useState<{ name: string; rows: Row[] } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  // "Use for this project" waits here for the drop check + a confirm.
  const [pendingApply, setPendingApply] = useState<FabPreset | null>(null)
  // Saving a preset that projects use waits here for a confirm (it updates them all).
  const [pendingSave, setPendingSave] = useState(false)

  const projectRows = useMemo(() => stagesToRows(stagesQ.data?.stages ?? []), [stagesQ.data])
  const showPicker = sel.kind === 'project' && !projectRows.length

  const selPreset = sel.kind === 'preset' && sel.id != null ? presets.find(p => p.id === sel.id) ?? null : null
  const savedDraft = useMemo(() => (selPreset ? { name: selPreset.name, rows: presetToRows(selPreset) } : { name: '', rows: [] as Row[] }), [selPreset])
  const draft = presetDraft ?? savedDraft
  const presetOk = !!draft.name.trim() && rowsProblem(draft.rows) === ''
  const presetDirty = !!presetDraft && JSON.stringify({ n: draft.name.trim(), r: rowsToInput(draft.rows) }) !== JSON.stringify({ n: savedDraft.name.trim(), r: rowsToInput(savedDraft.rows) })

  const dropping = preview.data?.dropping ?? []
  useEffect(() => { if (!pendingApply) preview.reset() }, [pendingApply]) // eslint-disable-line react-hooks/exhaustive-deps

  const select = (next: Sel) => { setSel(next); setPresetDraft(null); setConfirmDelete(false); setPendingApply(null); setPendingSave(false); previewUpdate.reset() }
  const startApply = (p: FabPreset) => { setPendingApply(p); preview.mutate(p.id) }
  const confirmApply = () => {
    if (!pendingApply) return
    applyPreset.mutate(pendingApply.id, {
      onSuccess: () => { toast.success(`“${pendingApply.name}” is now ${projectCode}'s stage list`); select({ kind: 'project' }) },
    })
  }
  const draftBody = () => ({ name: draft.name.trim(), items: presetRowsToInput(draft.rows) })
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
    cursor: 'pointer', font: 'inherit', border: `1px solid ${on ? '#C8202A' : 'transparent'}`, background: on ? 'white' : 'transparent', width: '100%',
  })

  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
      onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}
    >
      <div style={{ background: 'white', borderRadius: 12, width: '100%', maxWidth: 1000, height: 'min(740px, 90vh)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 22px', borderBottom: '1px solid #EFEFEF', flexShrink: 0 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 600, color: '#1F1F1F' }}>Fabrication stages</div>
            {!canEdit && <div style={{ fontSize: 12, color: '#6E6E6E', marginTop: 2 }}>View only — admin / BCD can change stages and presets.</div>}
          </div>
          <button onClick={onClose} disabled={busy} aria-label="Close" style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#8E8E8E', padding: 6 }}>
            <X size={18} />
          </button>
        </div>

        <div style={{ flex: '1 1 0', display: 'flex', minHeight: 0, overflow: 'hidden' }}>
          {/* Left — this project, then the presets */}
          <div style={{ flex: '0 0 260px', borderRight: '1px solid #EFEFEF', background: '#FAFAFA', padding: 12, display: 'flex', flexDirection: 'column', gap: 6, minHeight: 0, boxSizing: 'border-box' }}>
            <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', color: '#6E6E6E', padding: '2px 6px' }}>THIS PROJECT</span>
            <button onClick={() => select({ kind: 'project' })} style={listItem(sel.kind === 'project')}>
              <span style={{ fontSize: 13.5, fontWeight: 600, color: '#1F1F1F' }}>{projectCode} stages</span>
              <span style={{ fontSize: 11.5, color: '#6E6E6E' }}>{projectRows.length ? `${projectRows.length} stages${inUse ? ` · ${inUse.name}` : ''}` : 'Not set up yet'}</span>
            </button>
            <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', color: '#6E6E6E', padding: '10px 6px 2px' }}>PRESETS</span>
            <div style={{ position: 'relative' }}>
              <Search size={13} style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: '#8E8E8E' }} />
              <input aria-label="Search presets" placeholder="Search…" value={query} onChange={e => setQuery(e.target.value)}
                style={{ ...cell, width: '100%', paddingLeft: 28, height: 32 }} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, overflowY: 'auto', flexGrow: 1, minHeight: 60 }}>
              {shown.map(p => (
                <button key={p.id} onClick={() => select({ kind: 'preset', id: p.id })} style={listItem(sel.kind === 'preset' && sel.id === p.id)}>
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: '#1F1F1F' }}>{p.name}</span>
                  <span style={{ fontSize: 11.5, color: '#6E6E6E' }}>
                    {p.items.length} stages · used by {p.used_by}
                    {inUse?.id === p.id && <span style={{ marginLeft: 6, fontSize: 10.5, fontWeight: 700, color: '#1E7B3C', background: '#E7F5EC', borderRadius: 999, padding: '1px 7px' }}>In use</span>}
                  </span>
                </button>
              ))}
              {sel.kind === 'preset' && sel.id == null && (
                <div style={{ ...listItem(true), cursor: 'default' }}><span style={{ fontSize: 13.5, fontWeight: 600 }}>New preset</span></div>
              )}
            </div>
            {canEdit && (
              <button onClick={() => { select({ kind: 'preset', id: null }); setPresetDraft({ name: '', rows: [] }) }}
                style={{ ...btn, borderStyle: 'dashed', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                <Plus size={14} /> New preset
              </button>
            )}
          </div>

          {/* Right — whatever is selected */}
          <div style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, padding: '16px 22px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {stagesQ.isLoading || presetsQ.isLoading ? (
              <div style={{ padding: 24, textAlign: 'center', color: '#8E8E8E', fontSize: 13 }}>Loading…</div>
            ) : pendingSave && selPreset ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 15, fontWeight: 600, color: '#1F1F1F' }}>Save “{draft.name.trim()}” and update {selPreset.projects.length} project{selPreset.projects.length === 1 ? '' : 's'}?</div>
                <div style={{ fontSize: 12.5, color: '#555', lineHeight: 1.6 }}>
                  Every project using this preset takes the new list at once. A stage with the same name keeps its progress; stages the preset no longer has are hidden (values kept).
                </div>
                {previewUpdate.isPending && <div style={{ fontSize: 12.5, color: '#8E8E8E' }}>Checking which marks change…</div>}
                {previewUpdate.isError && (
                  <div style={{ fontSize: 12.5, color: '#C8202A', background: '#FDECEC', borderRadius: 8, padding: '8px 12px' }}>
                    Could not check this change: {(previewUpdate.error as { response?: { data?: { message?: string } } } | null)?.response?.data?.message ?? 'please try again'}
                  </div>
                )}
                {previewUpdate.data?.projects.map(pr => (
                  <div key={pr.code} style={{ border: '1px solid #EFEFEF', borderRadius: 8, padding: '9px 12px', fontSize: 12.5 }}>
                    <b>{pr.code}</b>{' '}
                    {pr.dropping.length
                      ? <span style={{ color: '#92400E' }}>— {pr.dropping.length} mark{pr.dropping.length === 1 ? '' : 's'} at 100% will drop</span>
                      : <span style={{ color: '#1E7B3C' }}>— no mark at 100% drops</span>}
                    {(pr.renamed ?? []).length > 0 && <div style={{ marginTop: 3, color: '#444' }}>Renamed: {(pr.renamed ?? []).map(r => `${r.from} → ${r.to}`).join(', ')} (progress kept)</div>}
                    {(pr.added ?? []).length > 0 && <div style={{ marginTop: 3, color: '#444' }}>Added: {(pr.added ?? []).join(', ')} (start at 0%)</div>}
                    {(pr.hidden ?? []).length > 0 && <div style={{ marginTop: 3, color: '#92400E' }}>Hidden: {(pr.hidden ?? []).join(', ')} (values kept, no longer counted in fab %)</div>}
                    {pr.dropping.length > 0 && (
                      <div style={{ maxHeight: 90, overflowY: 'auto', marginTop: 4, fontFamily: mono, fontSize: 11.5, color: '#92400E' }}>
                        {pr.dropping.map(d => <div key={`${d.zone}-${d.mark}`}>• {d.zone} / {d.mark}: {d.from}% → {d.to}%</div>)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : pendingApply ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ fontSize: 15, fontWeight: 600, color: '#1F1F1F' }}>Use “{pendingApply.name}” for {projectCode}?</div>
                <div style={{ fontSize: 12.5, color: '#555', lineHeight: 1.6 }}>
                  Its stages replace this project's list. A stage with the same name keeps its progress; stages it doesn't have are hidden (values kept, they come back if a preset has that name again).
                </div>
                <div style={{ fontSize: 12.5, color: '#333' }}>{pendingApply.items.map(i => `${i.name} ${i.weight}%`).join(' · ')}</div>
                {preview.isPending && <div style={{ fontSize: 12.5, color: '#8E8E8E' }}>Checking which marks change…</div>}
                {preview.isSuccess && !dropping.length && <div style={{ fontSize: 12.5, color: '#1E7B3C' }}>No mark at 100% drops.</div>}
                {dropping.length > 0 && (
                  <div style={{ background: '#FEF3C7', border: '1px solid #FDE68A', borderRadius: 8, padding: '9px 12px', fontSize: 12.5, color: '#92400E', lineHeight: 1.6 }}>
                    <b>{dropping.length} mark{dropping.length === 1 ? ' is' : 's are'} at 100% today</b> and will drop until the new stages are filled:
                    <div style={{ maxHeight: 120, overflowY: 'auto', marginTop: 4, fontFamily: mono, fontSize: 11.5 }}>
                      {dropping.map(d => <div key={`${d.zone}-${d.mark}`}>• {d.zone} / {d.mark}: {d.from}% → {d.to}%</div>)}
                    </div>
                  </div>
                )}
              </div>
            ) : sel.kind === 'project' ? (
              showPicker ? (
                <PresetPicker presets={presets} canEdit={canEdit} onPick={p => select({ kind: 'preset', id: p.id })} />
              ) : (
                <>
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 600, color: '#1F1F1F' }}>{projectCode} — stages used for progress</div>
                    <div style={{ fontSize: 12.5, color: '#555', marginTop: 2 }}>
                      {inUse ? <>From preset <b>{inUse.name}</b>. </> : 'Not from a current preset. '}
                      To change them, edit a preset and press “Use for this project”.
                    </div>
                  </div>
                  <StageEditor rows={projectRows} onChange={() => {}} disabled />
                </>
              )
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', color: '#6E6E6E' }}>
                    PRESET
                    {inUseSelected && <span style={{ marginLeft: 8, letterSpacing: 0, color: '#1E7B3C', background: '#E7F5EC', borderRadius: 999, padding: '2px 8px' }}>In use by this project</span>}
                  </span>
                  <input aria-label="Preset name" placeholder="Preset name" value={draft.name} disabled={!canEdit} maxLength={80}
                    onChange={e => setPresetDraft({ ...draft, name: e.target.value })} style={{ ...cell, height: 38, fontSize: 15, fontWeight: 600 }} />
                  <span style={{ fontSize: 12, color: '#6E6E6E' }}>
                    {selPreset?.projects.length
                      ? <span title={selPreset.projects.join(', ')}>Saving updates every project using it ({selPreset.projects.length}): {selPreset.projects.slice(0, 6).join(', ')}{selPreset.projects.length > 6 ? ` +${selPreset.projects.length - 6} more` : ''}.</span>
                      : 'No project uses this preset yet.'}
                  </span>
                </div>
                <StageEditor rows={draft.rows} onChange={rows => setPresetDraft({ ...draft, rows })} disabled={!canEdit} />
                {confirmDelete && selPreset && (
                  <div style={{ background: '#FDECEC', border: '1px solid #F3C9CB', borderRadius: 8, padding: '9px 12px', fontSize: 12.5, color: '#B42318', display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ flexGrow: 1 }}>Delete preset “{selPreset.name}”? Projects that used it keep their stages.</span>
                    <button onClick={() => setConfirmDelete(false)} style={btn}>Keep</button>
                    <button onClick={removePreset} disabled={busy} style={{ ...btn, background: '#B42318', color: 'white', border: 'none', fontWeight: 700 }}>Delete</button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 22px', borderTop: '1px solid #EFEFEF', flexShrink: 0, background: 'white' }}>
          {canEdit && selPreset && !pendingApply && !pendingSave && <button onClick={() => setConfirmDelete(true)} disabled={busy} style={{ ...btn, color: '#B42318', borderColor: '#F3C9CB' }}>Delete preset</button>}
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
                      style={{ ...btn, color: '#C8202A', borderColor: '#C8202A', fontWeight: 600, opacity: presetDirty ? 0.5 : 1 }}>Use for this project</button>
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
