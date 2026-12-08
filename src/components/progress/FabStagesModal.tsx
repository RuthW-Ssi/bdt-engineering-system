import { useEffect, useMemo, useState } from 'react'
import { X, ArrowUp, ArrowDown, Plus, Search } from 'lucide-react'
import { toast } from 'sonner'
import {
  useFabStages, usePreviewFabStages, useSaveFabStages, useFabPresets, useSaveFabPreset, useDeleteFabPreset,
} from '../../hooks/useProjectProgress'
import type { FabPreset } from '../../api/projectProgress'
import {
  type Row, nextKey, stagesToRows, presetToRows, rowsToInput, rowsTotal, rowsProblem, splitEvenly, matchPresetIntoProject,
} from './fabStagesEditor'

// One modal for a project's fabrication stages AND the shared presets
// (2026-12-08, wiki project-fab-stages-plan). Users start from a preset:
// a project with no stages opens on the preset picker. admin / BCD edit;
// everyone else can look.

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
              onChange={e => update(i, { weight: e.target.value.replace(/[^0-9]/g, '').slice(0, 3) })}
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

function PresetPicker({ presets, onPick, onBlank, canEdit }: { presets: FabPreset[]; onPick: (p: FabPreset) => void; onBlank: () => void; canEdit: boolean }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div>
        <div style={{ fontSize: 15, fontWeight: 600, color: '#1F1F1F' }}>Start from a preset</div>
        <div style={{ fontSize: 12.5, color: '#555', marginTop: 2 }}>
          This project has no fabrication stages yet. Pick the preset that matches its process, then adjust if needed.
        </div>
      </div>
      {!presets.length && <div style={{ fontSize: 13, color: '#6E6E6E' }}>No presets yet{canEdit ? ' — create one with “+ New preset”, or start from blank.' : '.'}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10 }}>
        {presets.map(p => (
          <button key={p.id} disabled={!canEdit} onClick={() => onPick(p)}
            style={{ textAlign: 'left', border: '1px solid #DCDCDC', borderRadius: 10, padding: 12, background: 'white', cursor: canEdit ? 'pointer' : 'default', font: 'inherit', display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: '#1F1F1F' }}>{p.name}</span>
            <span style={{ fontSize: 11.5, color: '#555', lineHeight: 1.5 }}>{p.items.map(i => `${i.name} ${i.weight}`).join(' · ')}</span>
            <span style={{ fontSize: 11, color: '#6E6E6E' }}>{p.items.length} stages · used by {p.used_by} project{p.used_by === 1 ? '' : 's'}</span>
          </button>
        ))}
      </div>
      {canEdit && (
        <button onClick={onBlank} style={{ ...btn, alignSelf: 'flex-start', borderStyle: 'dashed' }}>Start from blank</button>
      )}
    </div>
  )
}

export function FabStagesModal({ projectCode, onClose }: Props) {
  const stagesQ = useFabStages(projectCode)
  const presetsQ = useFabPresets()
  const preview = usePreviewFabStages(projectCode)
  const saveStages = useSaveFabStages(projectCode)
  const savePreset = useSaveFabPreset()
  const deletePreset = useDeleteFabPreset()

  const canEdit = !!stagesQ.data?.can_edit
  const presets = useMemo(() => presetsQ.data?.presets ?? [], [presetsQ.data])
  const [sel, setSel] = useState<Sel>({ kind: 'project' })
  const [query, setQuery] = useState('')
  // null = untouched: shows what is saved until the first edit.
  const [projectRows, setProjectRows] = useState<Row[] | null>(null)
  const [blankStarted, setBlankStarted] = useState(false)
  const [presetDraft, setPresetDraft] = useState<{ name: string; rows: Row[] } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const savedProject = useMemo(() => stagesToRows(stagesQ.data?.stages ?? []), [stagesQ.data])
  const pRows = projectRows ?? savedProject
  const projectDirty = JSON.stringify(rowsToInput(pRows)) !== JSON.stringify(rowsToInput(savedProject))
  const projectOk = rowsProblem(pRows) === ''
  const showPicker = sel.kind === 'project' && !savedProject.length && projectRows === null && !blankStarted

  const selPreset = sel.kind === 'preset' && sel.id != null ? presets.find(p => p.id === sel.id) ?? null : null
  const draft = presetDraft ?? (selPreset ? { name: selPreset.name, rows: presetToRows(selPreset) } : { name: '', rows: [] })
  const presetOk = !!draft.name.trim() && rowsProblem(draft.rows) === ''

  // Which marks at 100% the project's new list would drop — re-asked 400 ms after the last edit.
  const previewMutate = preview.mutate
  const previewReset = preview.reset
  const body = JSON.stringify(rowsToInput(pRows))
  useEffect(() => {
    if (!canEdit || !projectOk || !projectDirty) { previewReset(); return }
    const t = setTimeout(() => previewMutate(JSON.parse(body)), 400)
    return () => clearTimeout(t)
  }, [body, canEdit, projectOk, projectDirty, previewMutate, previewReset])
  const dropping = preview.data?.dropping ?? []

  const select = (next: Sel) => { setSel(next); setPresetDraft(null); setConfirmDelete(false) }
  const applyPreset = (p: FabPreset) => {
    setProjectRows(matchPresetIntoProject(p, pRows))
    select({ kind: 'project' })
    toast.message(`“${p.name}” copied in — check it, then Save stages`)
  }
  const saveProject = () => saveStages.mutate(rowsToInput(pRows), {
    onSuccess: () => { toast.success('Fabrication stages saved'); setProjectRows(null) },
  })
  const saveAsPreset = () => {
    const base = `${projectCode} stages`
    let name = base
    for (let n = 2; presets.some(p => p.name.toLowerCase() === name.toLowerCase()); n++) name = `${base} (${n})`
    savePreset.mutate({ body: { name, items: rowsToInput(pRows).map(({ name: n, weight }) => ({ name: n, weight })) } }, {
      onSuccess: created => { toast.success('Saved as a new preset — rename it if you like'); select({ kind: 'preset', id: created.id }) },
    })
  }
  const savePresetDraft = () => {
    const id = sel.kind === 'preset' ? sel.id : null
    savePreset.mutate({ id: id ?? undefined, body: { name: draft.name.trim(), items: rowsToInput(draft.rows).map(({ name, weight }) => ({ name, weight })) } }, {
      onSuccess: saved => { toast.success('Preset saved'); setSel({ kind: 'preset', id: saved.id }); setPresetDraft(null) },
    })
  }
  const removePreset = () => {
    if (!selPreset) return
    deletePreset.mutate(selPreset.id, { onSuccess: () => { toast.success('Preset deleted — projects keep their stages'); select({ kind: 'project' }) } })
  }

  const busy = saveStages.isPending || savePreset.isPending || deletePreset.isPending
  const shown = presets.filter(p => p.name.toLowerCase().includes(query.trim().toLowerCase()))
  const removed = (stagesQ.data?.stages ?? []).filter(s => !s.active && !pRows.some(r => r.name.trim().toLowerCase() === s.name.trim().toLowerCase()))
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
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 22px', borderBottom: '1px solid #EFEFEF' }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 600, color: '#1F1F1F' }}>Fabrication stages</div>
            {!canEdit && <div style={{ fontSize: 12, color: '#6E6E6E', marginTop: 2 }}>View only — admin / BCD can change stages and presets.</div>}
          </div>
          <button onClick={onClose} disabled={busy} aria-label="Close" style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#8E8E8E', padding: 6 }}>
            <X size={18} />
          </button>
        </div>

        <div style={{ flexGrow: 1, display: 'flex', minHeight: 0, flexWrap: 'wrap' }}>
          {/* Left — this project, then the presets */}
          <div style={{ flex: '1 1 240px', maxWidth: 280, borderRight: '1px solid #EFEFEF', background: '#FAFAFA', padding: 12, display: 'flex', flexDirection: 'column', gap: 6, minHeight: 0, boxSizing: 'border-box' }}>
            <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', color: '#6E6E6E', padding: '2px 6px' }}>THIS PROJECT</span>
            <button onClick={() => select({ kind: 'project' })} style={listItem(sel.kind === 'project')}>
              <span style={{ fontSize: 13.5, fontWeight: 600, color: '#1F1F1F' }}>{projectCode} stages</span>
              <span style={{ fontSize: 11.5, color: '#6E6E6E' }}>{savedProject.length ? `${savedProject.length} stages · used for progress` : 'Not set up yet'}</span>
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
                  <span style={{ fontSize: 11.5, color: '#6E6E6E' }}>{p.items.length} stages · used by {p.used_by}</span>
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
          <div style={{ flex: '999 1 420px', minWidth: 0, padding: '16px 22px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {stagesQ.isLoading || presetsQ.isLoading ? (
              <div style={{ padding: 24, textAlign: 'center', color: '#8E8E8E', fontSize: 13 }}>Loading…</div>
            ) : sel.kind === 'project' ? (
              showPicker ? (
                <PresetPicker presets={presets} canEdit={canEdit} onPick={applyPreset} onBlank={() => setBlankStarted(true)} />
              ) : (
                <>
                  <div>
                    <div style={{ fontSize: 15, fontWeight: 600, color: '#1F1F1F' }}>{projectCode} — stages used for progress</div>
                    <div style={{ fontSize: 12.5, color: '#555', marginTop: 2 }}>The fab % of every mark is weighted by these. Pick a preset on the left to start from it.</div>
                  </div>
                  <StageEditor rows={pRows} onChange={setProjectRows} disabled={!canEdit} />
                  {canEdit && removed.length > 0 && (
                    <div style={{ fontSize: 12, color: '#555' }}>
                      Removed earlier: <b>{removed.map(s => s.name).join(', ')}</b> — values are kept; add a stage with the same name to bring it back.
                    </div>
                  )}
                  {dropping.length > 0 && (
                    <div style={{ background: '#FEF3C7', border: '1px solid #FDE68A', borderRadius: 8, padding: '9px 12px', fontSize: 12.5, color: '#92400E', lineHeight: 1.6 }}>
                      <b>{dropping.length} mark{dropping.length === 1 ? ' is' : 's are'} at 100% today</b> and will drop with this list until the new stages are filled:
                      <div style={{ maxHeight: 96, overflowY: 'auto', marginTop: 4, fontFamily: mono, fontSize: 11.5 }}>
                        {dropping.map(d => <div key={`${d.zone}-${d.mark}`}>• {d.zone} / {d.mark}: {d.from}% → {d.to}%</div>)}
                      </div>
                    </div>
                  )}
                </>
              )
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', color: '#6E6E6E' }}>PRESET</span>
                  <input aria-label="Preset name" placeholder="Preset name" value={draft.name} disabled={!canEdit} maxLength={80}
                    onChange={e => setPresetDraft({ ...draft, name: e.target.value })} style={{ ...cell, height: 38, fontSize: 15, fontWeight: 600 }} />
                  <span style={{ fontSize: 12, color: '#6E6E6E' }}>Editing a preset never changes projects that already used it.</span>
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

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 22px', borderTop: '1px solid #EFEFEF' }}>
          {canEdit && sel.kind === 'project' && !showPicker && (
            <button onClick={saveAsPreset} disabled={busy || !projectOk} style={btn}>Save as new preset</button>
          )}
          {canEdit && selPreset && <button onClick={() => setConfirmDelete(true)} disabled={busy} style={{ ...btn, color: '#B42318', borderColor: '#F3C9CB' }}>Delete preset</button>}
          <span style={{ flexGrow: 1 }} />
          <button onClick={onClose} disabled={busy} style={btn}>{canEdit ? 'Cancel' : 'Close'}</button>
          {canEdit && sel.kind === 'project' && !showPicker && (
            <button onClick={saveProject} disabled={busy || !projectOk || !projectDirty} style={primary(projectOk && projectDirty)}>
              {saveStages.isPending ? 'Saving…' : 'Save stages'}
            </button>
          )}
          {canEdit && sel.kind === 'preset' && (
            <>
              {selPreset && <button onClick={() => applyPreset({ ...selPreset, items: rowsToInput(draft.rows).map((r, i) => ({ name: r.name, weight: r.weight, seq: i + 1 })) })}
                disabled={busy || rowsProblem(draft.rows) !== ''} style={{ ...btn, color: '#C8202A', borderColor: '#C8202A', fontWeight: 600 }}>Use for this project</button>}
              <button onClick={savePresetDraft} disabled={busy || !presetOk} style={primary(presetOk)}>{savePreset.isPending ? 'Saving…' : 'Save preset'}</button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
