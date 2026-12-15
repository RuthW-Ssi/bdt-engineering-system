import { getErrorMessage } from '../lib/getErrorMessage'
import { toast } from 'sonner'
import { useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ArrowLeft, ChevronRight, ChevronDown, ChevronUp, Loader2, RotateCcw, Search, X } from 'lucide-react'
import { useProject } from '../hooks/useProjects'
import { useProgressHistory, useProgressHistoryBatch, useRollbackProgressBatch, useFabStageHistory, useProgressStages, useProgressProjectRows, useAssemblyProgressHistory, useProgressHistoryUsers } from '../hooks/useProjectProgress'
import type { ProgressHistoryFilters, FabStageChange, ProgressPhaseDef, ProgressZoneRow } from '../api/projectProgress'
import { HIST_HIDDEN, fmtShort, makeColumnOf, chipLabel, histVal, sourceNote } from '../components/progress/markHistory'
import { ProgressDiffTable } from '../components/progress/ProgressDiffTable'
import { usePermission } from '../hooks/usePermission'
import type { ProgressHistoryBatch, ProgressRollbackConflict } from '../api/projectProgress'

const SOURCE_LABEL: Record<ProgressHistoryBatch['source'], string> = {
  manual_edit: 'Manual Edit',
  bulk_edit: 'Bulk Edit',
  import: 'Import',
  rollback: 'Rollback',
}

function sourceLabel(b: ProgressHistoryBatch): string {
  if (b.source === 'import') return `Import${b.fileName ? ` — ${b.fileName}` : ''}`
  if (b.source === 'rollback') return `Rollback of #${b.rolledBackBatchId ?? '?'}`
  return SOURCE_LABEL[b.source]
}

const th: React.CSSProperties = {
  textAlign: 'left', fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase',
  letterSpacing: '0.04em', color: '#ABABAB', padding: '9px 12px', borderBottom: '1px solid #E0E0E0', whiteSpace: 'nowrap',
}
const td: React.CSSProperties = { padding: '10px 12px', borderBottom: '1px solid #EDEFF2', verticalAlign: 'middle' }
const mono: React.CSSProperties = { fontFamily: 'IBM Plex Mono, ui-monospace, monospace' }

function ConflictDialog({ conflicts, onCancel, onForce, busy }: { conflicts: ProgressRollbackConflict[]; onCancel: () => void; onForce: () => void; busy: boolean }) {
  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div style={{ background: 'white', borderRadius: 12, width: '100%', maxWidth: 480, padding: 24, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: '#1F1F1F' }}>
          {conflicts.length} field{conflicts.length === 1 ? '' : 's'} changed again since this batch
        </div>
        <div style={{ fontSize: 12.5, color: '#8E8E8E' }}>
          Rolling back will overwrite these more recent changes too.
        </div>
        <div style={{ fontSize: 12, color: '#1F1F1F', ...mono, lineHeight: 1.8, maxHeight: 200, overflowY: 'auto', background: '#FAFAFA', borderRadius: 8, padding: '8px 12px' }}>
          {conflicts.map((c, i) => (
            <div key={i}>{c.mark} · {c.field} — changed by {c.changedBy}</div>
          ))}
        </div>
        <div className="flex items-center justify-end gap-2" style={{ marginTop: 8 }}>
          <button onClick={onCancel} disabled={busy} style={{ fontSize: 13, color: '#555', padding: '6px 16px', borderRadius: 6, border: '1px solid #E0E0E0', background: 'white' }}>
            Cancel
          </button>
          <button
            onClick={onForce}
            disabled={busy}
            style={{ fontSize: 13, fontWeight: 600, color: 'white', padding: '6px 16px', borderRadius: 6, border: 'none', background: '#C8202A' }}
          >
            {busy ? 'Rolling back…' : 'Roll back anyway'}
          </button>
        </div>
      </div>
    </div>
  )
}

function BatchRow({ code, batch, canUpdate, onRollback }: {
  code: string
  batch: ProgressHistoryBatch
  canUpdate: boolean
  onRollback: (batchId: number) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const { data: detail } = useProgressHistoryBatch(code, expanded ? batch.id : null)

  return (
    <>
      <tr onClick={() => setExpanded(e => !e)} style={{ cursor: 'pointer', background: expanded ? '#FAFAFA' : undefined }}>
        <td style={{ ...td, textAlign: 'center', width: 24 }}>
          {expanded ? <ChevronUp size={14} color="#8E8E8E" /> : <ChevronDown size={14} color="#8E8E8E" />}
        </td>
        <td style={{ ...td, ...mono, color: '#8E8E8E' }}>{new Date(batch.createdAt).toLocaleString()}</td>
        <td style={td}>{batch.createdBy}</td>
        <td style={{ ...td, fontWeight: 600 }}>{sourceLabel(batch)}</td>
        <td style={{ ...td, ...mono, textAlign: 'right' }}>{batch.affectedAssemblyCount}</td>
        <td style={{ ...td, textAlign: 'center' }}>
          {batch.rolledBack && (
            <span style={{ fontSize: 10.5, fontWeight: 700, color: '#8E8E8E', background: '#F5F5F5', borderRadius: 999, padding: '2px 8px' }}>
              ROLLED BACK
            </span>
          )}
        </td>
        <td style={{ ...td, textAlign: 'center' }}>
          {canUpdate && !batch.rolledBack && batch.affectedAssemblyCount > 0 && (
            <button
              onClick={e => { e.stopPropagation(); onRollback(batch.id) }}
              title="Roll back this batch"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 5, font: 'inherit', fontSize: 11.5, fontWeight: 600, color: '#C8202A', background: 'white', border: '1px solid #F3C9CB', borderRadius: 7, padding: '4px 10px', cursor: 'pointer' }}
            >
              <RotateCcw size={12} /> Rollback
            </button>
          )}
        </td>
      </tr>
      {expanded && (
        <tr>
          <td colSpan={7} style={{ padding: 0, borderBottom: '1px solid #EDEFF2' }}>
            {detail ? (
              <ProgressDiffTable changes={detail.changes} emptyMessage="No field changes in this batch" />
            ) : (
              <div style={{ padding: 16, textAlign: 'center', color: '#8E8E8E', fontSize: 12.5 }}>
                <Loader2 size={14} className="animate-spin" style={{ display: 'inline' }} />
              </div>
            )}
          </td>
        </tr>
      )}
    </>
  )
}

// One readable line per stage-list change (2026-12-08, per-project stages).
function describeStageChange(c: FabStageChange): string {
  const q = (v: string | null) => `“${v ?? ''}”`
  switch (c.action) {
    case 'apply_preset': return `Used preset ${q(c.new)}${c.old && c.old !== c.new ? ` (was ${q(c.old)})` : ''}`
    case 'preset_update': return `Preset ${q(c.new)} was edited — phases and stages updated`
    case 'phase_add': return `Added phase ${q(c.new)}`
    case 'phase_remove': return `Hid phase ${q(c.old)} (values kept)`
    case 'phase_restore': return `Brought back phase ${q(c.new)}`
    case 'phase_rename': return `Renamed phase ${q(c.old)} → ${q(c.new)}`
    case 'phase_reorder': return `Phase ${q(c.phase)} moved from #${c.old} to #${c.new}`
    case 'phase_dates': return `${q(c.phase)} plan / actual date ${c.old} → ${c.new}`
    case 'phase_departments': return `${q(c.phase)} editable by ${c.old} → ${c.new}`
    case 'status_values': return `${q(c.stage)} status values ${c.old} → ${c.new}`
    case 'input_type': return `${q(c.stage)} input type ${c.old} → ${c.new}`
    case 'add': return `Added stage ${q(c.new)}${c.phase ? ` to ${q(c.phase)}` : ''}`
    case 'remove': return `Hid stage ${q(c.old)}${c.phase ? ` in ${q(c.phase)}` : ''} (values kept)`
    case 'restore': return `Brought back stage ${q(c.new)}${c.phase ? ` in ${q(c.phase)}` : ''}`
    case 'rename': return `Renamed ${q(c.old)} → ${q(c.new)}`
    case 'weight': return `${q(c.stage)} weight ${c.old}% → ${c.new}%`
    case 'reorder': return `${q(c.stage)} moved from #${c.old} to #${c.new}`
    default: return `${c.action} ${c.old ?? ''} → ${c.new ?? ''}`
  }
}

const HISTORY_FIRST = 20

export function FabStageHistoryCard({ code }: { code: string }) {
  const { data: changes, isLoading } = useFabStageHistory(code)
  const [showAll, setShowAll] = useState(false)
  const shown = showAll ? changes : changes?.slice(0, HISTORY_FIRST)
  return (
    <div style={{ background: 'white', border: '1px solid #E0E0E0', borderRadius: 12, overflow: 'hidden', marginTop: 16 }}>
      <div style={{ padding: '12px 14px', fontSize: 12, fontWeight: 700, letterSpacing: '0.06em', color: '#6E6E6E', borderBottom: '1px solid #E0E0E0' }}>
        PROGRESS STAGE CHANGES
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
        <thead>
          <tr><th style={th}>Date</th><th style={th}>User</th><th style={th}>Change</th></tr>
        </thead>
        <tbody>
          {shown?.map(c => (
            <tr key={c.id}>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>{new Date(c.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</td>
              <td style={td}>{c.by}</td>
              <td style={td}>{describeStageChange(c)}</td>
            </tr>
          ))}
          {!isLoading && !changes?.length && (
            <tr><td colSpan={3} style={{ ...td, textAlign: 'center', color: '#8E8E8E', padding: 20 }}>No stage changes yet</td></tr>
          )}
        </tbody>
      </table>
      {!showAll && (changes?.length ?? 0) > HISTORY_FIRST && (
        <div style={{ padding: 10, textAlign: 'center', borderTop: '1px solid #F2F2F2' }}>
          <button onClick={() => setShowAll(true)} style={{ background: 'none', border: '1px solid #DCDCDC', borderRadius: 7, padding: '5px 12px', cursor: 'pointer', font: 'inherit', fontSize: 12.5 }}>
            Show all {changes!.length}
          </button>
        </div>
      )}
    </div>
  )
}

// ---- One mark's history (Mark search) -----------------------------------
// Same look as the WO marks table's history: one row per change batch, one
// column per active phase of the preset (chips with the field name inside),
// then When · By, then the source tag at the far right.
function HistChip({ label, from, to }: { label: string; from: string; to: string }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: 5, padding: '2px 8px', borderRadius: 4, background: 'white', border: '1px solid var(--color-chrome-100)', ...mono, fontSize: 12, whiteSpace: 'nowrap' }}>
      <span style={{ color: 'var(--color-chrome-400)', fontFamily: 'inherit' }}>{label}</span>
      <span style={{ color: 'var(--color-chrome-400)' }}>{from}</span>
      <span style={{ color: 'var(--color-chrome-200)', fontSize: 11 }}> → </span>
      <span style={{ color: 'var(--color-chrome-900)', fontWeight: 700 }}>{to}</span>
    </span>
  )
}

function MarkHistoryTable({ code, assemblyId, phases, filters }: { code: string; assemblyId: number; phases: ProgressPhaseDef[]; filters: ProgressHistoryFilters }) {
  const { data, isLoading, isError } = useAssemblyProgressHistory(code, assemblyId, true, filters)
  const cols = phases.filter(p => p.active).sort((a, b) => a.seq - b.seq)
  const columnOf = makeColumnOf(phases)
  const val = histVal

  if (isLoading) return <div style={{ padding: 24, textAlign: 'center' }}><Loader2 size={18} className="animate-spin" style={{ color: 'var(--color-chrome-200)' }} /></div>
  if (isError) return <div style={{ padding: 28, textAlign: 'center', color: 'var(--color-chrome-400)' }}>Could not load history</div>
  if (!data?.length) return <div style={{ padding: 28, textAlign: 'center', color: 'var(--color-chrome-400)' }}>No changes yet</div>

  const hasHidden = data.some(b => b.changes.some(c => columnOf(c) === HIST_HIDDEN))
  const colIds = [...cols.map(p => p.id), ...(hasHidden ? [HIST_HIDDEN] : [])]
  const nameOf = (id: number) => (id === HIST_HIDDEN ? 'Hidden' : cols.find(p => p.id === id)!.name)
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
      <thead>
        <tr>
          {colIds.map(id => <th key={id} style={th} title={nameOf(id)}>{nameOf(id)}</th>)}
          <th style={{ ...th, width: 130 }}>When · By</th>
          <th style={{ ...th, width: 240 }}>Note</th>
        </tr>
      </thead>
      <tbody>
        {data.map(b => {
          const note = sourceNote(b)
          return (
            <tr key={b.batchId} style={{ minHeight: 38 }}>
              {colIds.map(id => (
                <td key={id} style={{ ...td, verticalAlign: 'top', padding: '6px 12px' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4 }}>
                    {b.changes.filter(c => columnOf(c) === id).map((c, i) => <HistChip key={i} label={chipLabel(c)} from={val(c, c.old)} to={val(c, c.new)} />)}
                  </div>
                </td>
              ))}
              <td style={{ ...td, verticalAlign: 'top', padding: '6px 12px' }}>
                <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.25 }}>
                  <span style={{ fontSize: 12, color: 'var(--color-chrome-800)', ...mono }}>{fmtShort(b.createdAt)}</span>
                  <span style={{ fontSize: 11, color: 'var(--color-chrome-400)' }}>{b.createdBy}</span>
                </div>
              </td>
              <td style={{ ...td, verticalAlign: 'top', padding: '6px 12px', maxWidth: 240 }}>
                {note && <span title={note} style={{ display: 'inline-block', maxWidth: '100%', padding: '2px 9px', borderRadius: 999, background: 'var(--color-chrome-50)', color: 'var(--color-chrome-600)', fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', verticalAlign: 'top' }}>{note}</span>}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

// Type-ahead over the project's marks (mark + zone — a name can repeat across zones).
function MarkSearch({ rows, selected, onPick, onClear }: { rows: ProgressZoneRow[]; selected: ProgressZoneRow | null; onPick: (r: ProgressZoneRow) => void; onClear: () => void }) {
  const [q, setQ] = useState('')
  const [focus, setFocus] = useState(false)
  const matches = useMemo(() => {
    const t = q.trim().toLowerCase()
    if (!t) return []
    return rows.filter(r => r.mark.toLowerCase().includes(t)).slice(0, 12)
  }, [rows, q])
  return (
    <div style={{ position: 'relative', width: 340 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, border: '1px solid var(--color-chrome-100)', borderRadius: 8, padding: '6px 10px', background: 'white' }}>
        <Search size={14} style={{ color: 'var(--color-chrome-200)' }} />
        {selected ? (
          <span style={{ flex: 1, fontSize: 13 }}>
            <b style={mono}>{selected.mark}</b> <span style={{ color: 'var(--color-chrome-400)' }}>· {selected.zone_label ?? selected.zone_code ?? ''}</span>
          </span>
        ) : (
          <input
            value={q} onChange={e => setQ(e.target.value)} onFocus={() => setFocus(true)} onBlur={() => setTimeout(() => setFocus(false), 150)}
            placeholder="Search mark…" style={{ flex: 1, border: 'none', outline: 'none', fontSize: 13, background: 'transparent' }}
          />
        )}
        {(selected || q) && (
          <button onClick={() => { setQ(''); onClear() }} title="Clear" style={{ color: 'var(--color-chrome-400)', display: 'flex' }}><X size={14} /></button>
        )}
      </div>
      {!selected && focus && matches.length > 0 && (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, marginTop: 4, background: 'white', border: '1px solid var(--color-chrome-100)', borderRadius: 8, boxShadow: 'var(--shadow-dropdown)', zIndex: 10, maxHeight: 280, overflowY: 'auto' }}>
          {matches.map(r => (
            <button key={r.assembly_id} onMouseDown={e => e.preventDefault()} onClick={() => { setQ(''); onPick(r) }}
              style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '7px 12px', fontSize: 12.5, textAlign: 'left' }} className="hover:bg-chrome-50">
              <b style={mono}>{r.mark}</b><span style={{ color: 'var(--color-chrome-400)' }}>{r.zone_label ?? r.zone_code ?? ''}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const filterBox: React.CSSProperties = { fontSize: 12.5, border: '1px solid var(--color-chrome-100)', borderRadius: 8, padding: '6px 10px', background: 'white' }
const dateInput: React.CSSProperties = { fontSize: 12.5, border: 'none', outline: 'none', background: 'transparent', color: 'var(--color-chrome-900)' }

// Phase multi-select: a button showing the choice, a small checkbox list under it.
function PhaseFilter({ phases, selected, onChange }: { phases: ProgressPhaseDef[]; selected: number[]; onChange: (ids: number[]) => void }) {
  const [open, setOpen] = useState(false)
  const label = !selected.length ? 'All phases' : selected.length === 1 ? phases.find(p => p.id === selected[0])?.name ?? '1 phase' : `${selected.length} phases`
  return (
    <div style={{ position: 'relative' }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false) }}>
      <button onClick={() => setOpen(o => !o)} aria-expanded={open} style={{ ...filterBox, display: 'inline-flex', alignItems: 'center', gap: 6, color: selected.length ? 'var(--color-chrome-900)' : 'var(--color-chrome-400)' }}>
        {label} <ChevronDown size={13} />
      </button>
      {open && (
        <div style={{ position: 'absolute', top: '100%', left: 0, marginTop: 4, minWidth: 200, background: 'white', border: '1px solid var(--color-chrome-100)', borderRadius: 8, boxShadow: 'var(--shadow-dropdown)', zIndex: 10, padding: 6 }}>
          {phases.map(p => (
            <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', fontSize: 12.5, cursor: 'pointer' }}>
              <input type="checkbox" checked={selected.includes(p.id)} onChange={() => onChange(selected.includes(p.id) ? selected.filter(x => x !== p.id) : [...selected, p.id])} />
              {p.name}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

export function ProjectProgressHistory() {
  const { code } = useParams<{ code: string }>()
  const navigate = useNavigate()
  useProgressStages(code) // stage names in the change tables below
  const { data: project, isLoading: projectLoading } = useProject(code)
  const [sp, setSp] = useSearchParams()
  // Filters live in the URL, like ?mark= : ?phases=1,2&user=5&from=2026-12-01&to=2026-12-15
  const filters: ProgressHistoryFilters = useMemo(() => ({
    phase_ids: (sp.get('phases') ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0),
    user_id: Number(sp.get('user')) || null,
    from: sp.get('from') ?? '', to: sp.get('to') ?? '',
  }), [sp])
  const setFilter = (key: string, value: string | null) => setSp(prev => { const n = new URLSearchParams(prev); if (value) n.set(key, value); else n.delete(key); return n }, { replace: true })
  const hasFilters = !!(filters.phase_ids?.length || filters.user_id || filters.from || filters.to)
  const clearFilters = () => setSp(prev => { const n = new URLSearchParams(prev); ['phases', 'user', 'from', 'to'].forEach(k => n.delete(k)); return n }, { replace: true })
  const { data: batches, isLoading: batchesLoading } = useProgressHistory(code, filters)
  const { data: historyUsers } = useProgressHistoryUsers(code)
  const { data: stages } = useProgressStages(code)
  const { data: markRows } = useProgressProjectRows(code, true)
  const markId = Number(sp.get('mark')) || null
  const selectedMark = markId ? (markRows ?? []).find(r => r.assembly_id === markId) ?? null : null
  const pickMark = (id: number | null) => setSp(prev => { const n = new URLSearchParams(prev); if (id) n.set('mark', String(id)); else n.delete('mark'); return n }, { replace: true })
  const canUpdate = usePermission('project-tracking', 'update')
  const rollbackMutation = useRollbackProgressBatch(code)
  const [conflictState, setConflictState] = useState<{ batchId: number; conflicts: ProgressRollbackConflict[] } | null>(null)

  const attemptRollback = (batchId: number, force = false) => {
    rollbackMutation.mutate({ batchId, force }, {
      onSuccess: result => {
        if (result.conflicts.length) setConflictState({ batchId, conflicts: result.conflicts })
        else setConflictState(null)
      },
      // e.g. the department 403 ("Department … cannot edit: …") — was silent.
      onError: err => toast.error(getErrorMessage(err, 'Rollback failed. Please try again.')),
    })
  }

  if (projectLoading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 300 }}>
        <Loader2 size={20} className="animate-spin" style={{ color: '#C2C2C2' }} />
      </div>
    )
  }
  if (!project) {
    return <div style={{ padding: 40, textAlign: 'center', color: '#8E8E8E', fontSize: 14 }}>Project {code} not found</div>
  }

  return (
    <div className="flex flex-col" style={{ height: 'calc(100vh - 56px)', overflow: 'hidden' }}>
      <div className="bg-white flex items-center justify-between border-b border-chrome-100 px-6" style={{ height: 56, flexShrink: 0 }}>
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate(`/projects/${code}/progress`)}
            title="Back to Progress"
            className="flex items-center justify-center rounded hover:bg-chrome-50"
            style={{ width: 32, height: 32, color: '#8E8E8E' }}
          >
            <ArrowLeft size={16} />
          </button>
          <span style={{ fontFamily: 'IBM Plex Mono, ui-monospace, monospace', fontSize: 12, fontWeight: 700, color: '#C8202A', background: '#FCEBEB', borderRadius: 6, padding: '3px 8px' }}>
            {project.project_code}
          </span>
          <span style={{ fontSize: 18, fontWeight: 600, color: '#1F1F1F' }}>{project.name}</span>
          <ChevronRight size={14} style={{ color: '#C2C2C2' }} />
          <span style={{ fontSize: 13, color: '#8E8E8E' }}>Progress History</span>
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '20px 28px' }}>
        <div style={{ marginBottom: 12, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
          <MarkSearch rows={markRows ?? []} selected={selectedMark} onPick={r => pickMark(r.assembly_id)} onClear={() => pickMark(null)} />
          <PhaseFilter phases={(stages?.phases ?? []).filter(p => p.active)} selected={filters.phase_ids ?? []} onChange={ids => setFilter('phases', ids.join(',') || null)} />
          <select
            value={filters.user_id ?? ''} onChange={e => setFilter('user', e.target.value || null)} aria-label="User"
            style={{ ...filterBox, color: filters.user_id ? 'var(--color-chrome-900)' : 'var(--color-chrome-400)' }}
          >
            <option value="">All users</option>
            {historyUsers?.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
          <label style={{ ...filterBox, display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--color-chrome-400)' }}>
            From <input type="date" value={filters.from ?? ''} max={filters.to || undefined} onChange={e => setFilter('from', e.target.value || null)} style={dateInput} />
          </label>
          <label style={{ ...filterBox, display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--color-chrome-400)' }}>
            To <input type="date" value={filters.to ?? ''} min={filters.from || undefined} onChange={e => setFilter('to', e.target.value || null)} style={dateInput} />
          </label>
          {hasFilters && <button onClick={clearFilters} style={{ fontSize: 12.5, color: 'var(--color-ssi-600)', fontWeight: 600 }}>Clear filters</button>}
        </div>
        {markId && (selectedMark || !markRows) ? (
          <div style={{ background: 'white', border: '1px solid var(--color-chrome-100)', borderRadius: 12, overflow: 'hidden' }}>
            <MarkHistoryTable code={code!} assemblyId={markId} phases={stages?.phases ?? []} filters={filters} />
          </div>
        ) : (
        <div style={{ background: 'white', border: '1px solid #E0E0E0', borderRadius: 12, overflow: 'hidden' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
            <thead>
              <tr>
                <th style={{ ...th, width: 24 }} />
                <th style={th}>Date</th>
                <th style={th}>User</th>
                <th style={th}>Source</th>
                <th style={{ ...th, textAlign: 'right' }}>Assemblies</th>
                <th style={{ ...th, textAlign: 'center' }}>Status</th>
                <th style={{ ...th, textAlign: 'center' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {batches?.map(b => (
                <BatchRow key={b.id} code={code!} batch={b} canUpdate={canUpdate} onRollback={attemptRollback} />
              ))}
              {!batchesLoading && !batches?.length && (
                <tr>
                  <td colSpan={7} style={{ ...td, textAlign: 'center', color: '#8E8E8E', padding: 28 }}>
                    No progress changes recorded yet
                  </td>
                </tr>
              )}
            </tbody>
          </table>
          {batchesLoading && (
            <div style={{ padding: 24, textAlign: 'center' }}>
              <Loader2 size={18} className="animate-spin" style={{ color: '#C2C2C2' }} />
            </div>
          )}
        </div>
        )}
        <FabStageHistoryCard code={code!} />
      </div>

      {conflictState && (
        <ConflictDialog
          conflicts={conflictState.conflicts}
          busy={rollbackMutation.isPending}
          onCancel={() => setConflictState(null)}
          onForce={() => attemptRollback(conflictState.batchId, true)}
        />
      )}
    </div>
  )
}
