import { useMemo, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ChevronDown, ChevronUp, Filter, Loader2, Search, X } from 'lucide-react'
import {
  useProgressHistory, useProgressHistoryBatch, useProgressStages, useProgressProjectRows, useAssemblyProgressHistory, useProgressHistoryUsers,
} from '../../hooks/useProjectProgress'
import type { ProgressHistoryBatch, ProgressHistoryFilters, ProgressPhaseDef, ProgressZoneRow } from '../../api/projectProgress'
import { MobileHeader } from '../../components/mobile/MobileHeader'
import { MobileDateWheelPicker } from '../../components/mobile/MobileDateWheelPicker'
import { fieldLabel } from '../../lib/fabStageLabels'
import { HIST_HIDDEN, fmtShort, makeColumnOf, chipLabel, histVal, sourceNote } from '../../components/progress/markHistory'

const SOURCE_LABEL: Record<ProgressHistoryBatch['source'], string> = {
  manual_edit: 'Manual Edit', bulk_edit: 'Bulk Edit', import: 'Import', rollback: 'Rollback',
}

function sourceLabel(b: ProgressHistoryBatch): string {
  if (b.source === 'import') return `Import${b.fileName ? ` — ${b.fileName}` : ''}`
  if (b.source === 'rollback') return `Rollback of #${b.rolledBackBatchId ?? '?'}`
  return SOURCE_LABEL[b.source]
}

// Read-only mirror of desktop ProjectProgressHistory.tsx's batch list — no
// rollback action here (that's a conflict-resolution admin flow, deliberately
// out of scope for a phone screen). Tap a batch to expand its field-level
// diff via the same detail endpoint desktop uses.
function BatchCard({ code, batch }: { code: string; batch: ProgressHistoryBatch }) {
  const [expanded, setExpanded] = useState(false)
  const { data: detail } = useProgressHistoryBatch(code, expanded ? batch.id : null)

  return (
    // No overflow-hidden on this wrapper — it would silently clip content
    // taller than the box; full-list visibility matters more here.
    <div className="bg-white border border-chrome-100 rounded-xl">
      <button
        onClick={() => setExpanded(e => !e)}
        className={`w-full flex items-center gap-3 p-3.5 text-left active:bg-chrome-50 ${expanded ? 'rounded-t-xl' : 'rounded-xl'}`}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-chrome-900 text-[14px] truncate">{sourceLabel(batch)}</span>
            {batch.rolledBack && (
              <span className="flex-shrink-0 text-[10px] font-bold uppercase tracking-wide text-chrome-400 bg-chrome-50 border border-chrome-200 rounded px-1.5 py-0.5">
                Rolled back
              </span>
            )}
          </div>
          <div className="text-xs text-chrome-400 mt-0.5">
            {batch.createdBy} · {new Date(batch.createdAt).toLocaleString()} · {batch.affectedAssemblyCount} assemblies
          </div>
        </div>
        {expanded ? <ChevronUp size={16} className="text-chrome-400 flex-shrink-0" /> : <ChevronDown size={16} className="text-chrome-400 flex-shrink-0" />}
      </button>

      {expanded && (
        <div className="border-t border-chrome-100 p-3 pb-4 rounded-b-xl flex flex-col gap-2.5">
          {!detail ? (
            <div className="text-center py-4"><Loader2 size={16} className="animate-spin text-chrome-300 inline" /></div>
          ) : detail.changes.length === 0 ? (
            <div className="text-center text-xs text-chrome-400 py-2">No field changes in this batch</div>
          ) : (
            detail.changes.map((c, i) => (
              // break-words: a long raw value (filename, timestamp) has no
              // natural break point and overflowed on some mobile WebViews.
              <div key={i} className="text-xs leading-relaxed break-words flex-shrink-0">
                <span className="font-mono font-semibold text-chrome-900">{c.mark}</span>
                <span className="text-chrome-400"> · {c.label ?? fieldLabel(c.field)}: </span>
                <span className="text-chrome-400 line-through">{histVal(c, c.old == null ? null : String(c.old))}</span>
                <span className="text-chrome-300"> → </span>
                <span className="text-chrome-900 font-medium">{histVal(c, c.new == null ? null : String(c.new))}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  )
}

// One mark's history as stacked cards (the desktop table is one column per
// phase — too wide here): one card per batch, changes grouped under the phase name.
function MarkHistoryCards({ code, assemblyId, phases, filters }: { code: string; assemblyId: number; phases: ProgressPhaseDef[]; filters: ProgressHistoryFilters }) {
  const { data, isLoading, isError } = useAssemblyProgressHistory(code, assemblyId, true, filters)
  const columnOf = useMemo(() => makeColumnOf(phases), [phases])
  const cols = phases.filter(p => p.active).sort((a, b) => a.seq - b.seq)
  if (isLoading) return <div className="text-center py-8"><Loader2 size={18} className="animate-spin text-chrome-300 inline" /></div>
  if (isError) return <div className="text-center text-chrome-400 text-sm py-10">Could not load history</div>
  if (!data?.length) return <div className="text-center text-chrome-400 text-sm py-10">No changes yet</div>
  return (
    <>
      {data.map(b => {
        const note = sourceNote(b)
        const groups = [...cols.map(p => ({ id: p.id, name: p.name })), { id: HIST_HIDDEN, name: 'Hidden' }]
          .map(g => ({ ...g, items: b.changes.filter(c => columnOf(c) === g.id) }))
          .filter(g => g.items.length)
        return (
          <div key={b.batchId} className="bg-white border border-chrome-100 rounded-xl p-3.5">
            <div className="flex items-center gap-2">
              <span className="font-mono text-[12.5px] text-chrome-900">{fmtShort(b.createdAt)}</span>
              <span className="text-[11.5px] text-chrome-400 truncate">{b.createdBy}</span>
              {note && <span className="ml-auto flex-shrink-0 max-w-[45%] truncate text-[10.5px] font-semibold text-chrome-600 bg-chrome-50 rounded-full px-2 py-0.5">{note}</span>}
            </div>
            {groups.map(g => (
              <div key={g.id} className="mt-2">
                <div className="text-[10.5px] font-bold uppercase tracking-wide text-chrome-400">{g.name}</div>
                {g.items.map((c, i) => (
                  <div key={i} className="text-xs leading-relaxed break-words">
                    <span className="text-chrome-400">{chipLabel(c)}: </span>
                    <span className="text-chrome-400 font-mono">{histVal(c, c.old)}</span>
                    <span className="text-chrome-300"> → </span>
                    <span className="text-chrome-900 font-mono font-semibold">{histVal(c, c.new)}</span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )
      })}
    </>
  )
}

export function MobileProgressHistory() {
  const { code } = useParams<{ code: string }>()
  const navigate = useNavigate()
  const [sp, setSp] = useSearchParams()
  // Filters + picked mark live in the URL, same keys as desktop.
  const filters: ProgressHistoryFilters = useMemo(() => ({
    phase_ids: (sp.get('phases') ?? '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0),
    user_id: Number(sp.get('user')) || null,
    from: sp.get('from') ?? '', to: sp.get('to') ?? '',
  }), [sp])
  const setParam = (key: string, value: string | null) => setSp(prev => { const n = new URLSearchParams(prev); if (value) n.set(key, value); else n.delete(key); return n }, { replace: true })
  const hasFilters = !!(filters.phase_ids?.length || filters.user_id || filters.from || filters.to)
  const clearFilters = () => setSp(prev => { const n = new URLSearchParams(prev); ['phases', 'user', 'from', 'to'].forEach(k => n.delete(k)); return n }, { replace: true })
  const { data: batches, isLoading } = useProgressHistory(code, filters)
  const { data: stages } = useProgressStages(code)
  const { data: users } = useProgressHistoryUsers(code)
  const { data: markRows } = useProgressProjectRows(code, true)
  const phases = stages?.phases ?? []
  const markId = Number(sp.get('mark')) || null
  const selectedMark: ProgressZoneRow | null = markId ? (markRows ?? []).find(r => r.assembly_id === markId) ?? null : null
  const [q, setQ] = useState('')
  const [showFilters, setShowFilters] = useState(false)
  const matches = useMemo(() => {
    const t = q.trim().toLowerCase()
    return t ? (markRows ?? []).filter(r => r.mark.toLowerCase().includes(t)).slice(0, 12) : []
  }, [q, markRows])
  const activePhases = phases.filter(p => p.active)
  const selPhases = filters.phase_ids ?? []

  return (
    <div className="h-dvh flex flex-col bg-chrome-50 overflow-hidden">
      <MobileHeader title="Progress History" onBack={() => navigate(-1)} />
      <div className="flex-shrink-0 p-3 pb-0 flex flex-col gap-2">
        {selectedMark ? (
          <div className="flex items-center gap-2 bg-white border border-chrome-200 rounded-lg px-3 py-3">
            <Search size={16} className="text-chrome-400" />
            <span className="font-mono font-semibold text-[15px] text-chrome-900">{selectedMark.mark}</span>
            <span className="text-xs text-chrome-400 truncate">· {selectedMark.zone_label ?? selectedMark.zone_code ?? ''}</span>
            <button onClick={() => setParam('mark', null)} aria-label="Clear mark" className="ml-auto text-chrome-400 active:text-chrome-600"><X size={18} /></button>
          </div>
        ) : (
          <div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-chrome-400" />
            <input
              value={q} onChange={e => setQ(e.target.value)} placeholder="Search mark..."
              className="w-full bg-white border border-chrome-200 rounded-lg pl-9 pr-3 py-3 text-[15px] focus:outline-none focus:border-ssi-600"
            />
            {matches.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 z-10 bg-white border border-chrome-200 rounded-lg shadow-lg max-h-64 overflow-y-auto">
                {matches.map(r => (
                  <button key={r.assembly_id} onClick={() => { setParam('mark', String(r.assembly_id)); setQ('') }}
                    className="w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left active:bg-chrome-50 border-b border-chrome-50 last:border-0">
                    <span className="font-mono font-semibold text-[14px] text-chrome-900">{r.mark}</span>
                    <span className="text-xs text-chrome-400 truncate">{r.zone_label ?? r.zone_code ?? ''}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <button onClick={() => setShowFilters(s => !s)} aria-expanded={showFilters}
          className="flex items-center gap-1.5 self-start text-[12.5px] font-medium text-chrome-600 active:text-chrome-900">
          <Filter size={13} /> Filters{hasFilters ? ' (on)' : ''} {showFilters ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
        {showFilters && (
          <div className="bg-white border border-chrome-100 rounded-xl p-3 flex flex-col gap-3">
            <div>
              <div className="text-xs font-medium text-chrome-600 mb-1">Phases</div>
              <div className="flex flex-wrap gap-1.5">
                {activePhases.map(p => {
                  const on = selPhases.includes(p.id)
                  return (
                    <button key={p.id} aria-pressed={on}
                      onClick={() => setParam('phases', (on ? selPhases.filter(x => x !== p.id) : [...selPhases, p.id]).join(',') || null)}
                      className={`px-2.5 py-1 rounded-full text-[12px] font-semibold border ${on ? 'bg-ssi-600 text-white border-ssi-600' : 'bg-white text-chrome-600 border-chrome-200'}`}>
                      {p.name}
                    </button>
                  )
                })}
              </div>
            </div>
            <div>
              <div className="text-xs font-medium text-chrome-600 mb-1">User</div>
              <select value={filters.user_id ?? ''} onChange={e => setParam('user', e.target.value || null)}
                className="w-full bg-white border border-chrome-200 rounded-lg px-3 py-3 text-[15px] focus:outline-none focus:border-ssi-600">
                <option value="">All users</option>
                {users?.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-chrome-600 mb-1">From</div>
                <MobileDateWheelPicker label="From" value={filters.from ?? ''} onChange={v => setParam('from', v)} />
              </div>
              <div className="min-w-0">
                <div className="text-xs font-medium text-chrome-600 mb-1">To</div>
                <MobileDateWheelPicker label="To" value={filters.to ?? ''} onChange={v => setParam('to', v)} />
              </div>
            </div>
            {hasFilters && <button onClick={clearFilters} className="self-start text-[12.5px] font-semibold text-ssi-600 active:text-ssi-800">Clear filters</button>}
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col gap-2">
        {markId ? (
          selectedMark || !markRows ? <MarkHistoryCards code={code!} assemblyId={markId} phases={phases} filters={filters} /> : null
        ) : (
          <>
            {isLoading && <div className="text-center text-chrome-400 text-sm py-10">Loading…</div>}
            {!isLoading && !batches?.length && (
              <div className="text-center text-chrome-400 text-sm py-10">{hasFilters ? 'No changes match these filters' : 'No progress changes recorded yet'}</div>
            )}
            {batches?.map(b => <BatchCard key={b.id} code={code!} batch={b} />)}
          </>
        )}
      </div>
    </div>
  )
}
