import { useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ppTraceApi, type TraceGraph, type TraceIssue, type TracePlate } from '../api/pp-trace'
import { apiErrorText } from '../components/partProduction/kitLabels'

type Mode = 'heat' | 'lot' | 'assembly'
const MODE_LABEL: Record<Mode, string> = { heat: 'Heat no.', lot: 'Production lot', assembly: 'Assembly id' }

function Node({ kind, children }: { kind: string; children: ReactNode }) {
  return <li className="mt-1"><span className="mr-2 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">{kind}</span>{children}</li>
}
const link = 'font-mono text-blue-600 underline'

// Chain: heat -> plate (remnant children) -> Cutting Order -> tag -> kit issue (BU) -> BU piece -> kit issue (FIT) -> assembly.
function IssueNode({ g, issue, seen }: { g: TraceGraph; issue: TraceIssue; seen: Set<number> }) {
  const again = seen.has(issue.id)
  const next = new Set(seen).add(issue.id)
  const pieces = issue.stage === 'BU' && !again ? g.bu_pieces.filter(p => p.kit_issue_id === issue.id) : []
  const asm = g.assemblies.find(a => a.kit_issue_ids.includes(issue.id))
  return (
    <Node kind={`Kit-${issue.stage}`}>
      <Link className={link} to={`/part-production/kit-issues/${issue.id}`}>{issue.code}</Link>
      <span className="ml-2 text-xs text-gray-600">{issue.sets} set(s) · {issue.status}{issue.status === 'VOID' ? ' (void)' : ''}</span>
      {asm && <span className="ml-2 rounded bg-blue-50 px-1.5 py-0.5 text-xs text-blue-800">Assembly {asm.assembly_mark} · {asm.zone_code}</span>}
      {pieces.length > 0 && (
        <ul className="ml-5 border-l pl-3">
          {pieces.map(p => (
            <Node key={p.id} kind="BU piece">
              <Link className={link} to={`/part-production/bu/${p.id}`}>{p.code}</Link><span className="ml-2 text-xs text-gray-600">{p.status} · {p.location}</span>
              <ul className="ml-5 border-l pl-3">
                {g.kit_issues.filter(f => f.stage === 'FIT' && f.lines.some(l => l.bu_piece_id === p.id)).map(f => <IssueNode key={f.id} g={g} issue={f} seen={next} />)}
              </ul>
            </Node>
          ))}
        </ul>
      )}
    </Node>
  )
}

function PlateNode({ g, plate }: { g: TraceGraph; plate: TracePlate }) {
  const kids = g.plates.filter(p => p.parent_plate_id === plate.id)
  const cos = g.cutting_orders.filter(c => c.plate_id === plate.id)
  return (
    <Node kind={plate.parent_plate_id ? 'Remnant' : 'Plate'}>
      <span className="font-mono">{plate.code}</span>
      <span className="ml-2 text-xs text-gray-600">{plate.grade}{plate.thick_mm != null ? ` · ${plate.thick_mm} mm` : ''} · heat {plate.heat_no ?? '-'}{plate.production_lot ? ` · lot ${plate.production_lot}` : ''} · {plate.status}</span>
      <ul className="ml-5 border-l pl-3">
        {cos.map(c => (
          <Node key={c.id} kind="CO">
            <Link className={link} to={`/part-production/cutting-orders/${c.id}`}>{c.code}</Link><span className="ml-2 text-xs text-gray-600">{c.cuttingplan_number} · {c.status}</span>
            <ul className="ml-5 border-l pl-3">
              {g.tags.filter(t => t.co_id === c.id).map(t => (
                <Node key={t.id} kind="Tag">
                  <Link className={link} to={`/part-production/tags/${t.id}`}>{t.mark}</Link><span className="ml-2 text-xs text-gray-600">{t.qty_sorted}/{t.qty} sorted · {t.qty_issued} issued</span>
                  <ul className="ml-5 border-l pl-3">
                    {g.kit_issues.filter(i => i.lines.some(l => l.tag_id === t.id)).map(i => <IssueNode key={i.id} g={g} issue={i} seen={new Set()} />)}
                  </ul>
                </Node>
              ))}
            </ul>
          </Node>
        ))}
        {kids.map(k => <PlateNode key={k.id} g={g} plate={k} />)}
      </ul>
    </Node>
  )
}

export function TraceGraphView({ graph }: { graph: TraceGraph }) {
  const ids = new Set(graph.plates.map(p => p.id))
  const roots = graph.plates.filter(p => p.parent_plate_id == null || !ids.has(p.parent_plate_id))
  if (graph.plates.length === 0 && graph.kit_issues.length === 0) return <div className="text-sm text-gray-500">Nothing found.</div>
  return (
    <div className="space-y-3">
      {graph.plates.length === 0 && <div className="text-sm text-amber-700">No plate is linked (no kit issue traced back to a plate).</div>}
      <ul>{roots.map(p => <PlateNode key={p.id} g={graph} plate={p} />)}</ul>
      {graph.assemblies.length > 0 && (
        <div className="text-sm"><span className="font-semibold">Assemblies: </span>
          {graph.assemblies.map(a => <span key={`${a.zone_id}|${a.assembly_mark}`} className="mr-2 rounded bg-blue-50 px-2 py-0.5 text-xs">{a.assembly_mark} · {a.zone_code} · {a.kit_issue_ids.length} issue(s)</span>)}
        </div>
      )}
    </div>
  )
}

export function Traceability() {
  const [sp, setSp] = useSearchParams()
  const initial: { mode: Mode; value: string } = sp.get('heat_no') ? { mode: 'heat', value: sp.get('heat_no')! } : sp.get('production_lot') ? { mode: 'lot', value: sp.get('production_lot')! } : sp.get('assembly_id') ? { mode: 'assembly', value: sp.get('assembly_id')! } : { mode: 'heat', value: '' }
  const [mode, setMode] = useState<Mode>(initial.mode)
  const [text, setText] = useState(initial.value)
  const [active, setActive] = useState<{ mode: Mode; value: string } | null>(initial.value ? initial : null)

  const result = useQuery({
    queryKey: ['pp-trace', active],
    enabled: active != null,
    queryFn: (): Promise<TraceGraph> => {
      const v = active!.value
      if (active!.mode === 'assembly') return ppTraceApi.byAssembly(Number(v))
      return ppTraceApi.byHeat(active!.mode === 'heat' ? { heat_no: v } : { production_lot: v })
    },
  })
  const invalid = mode === 'assembly' && text.trim() !== '' && !/^[1-9]\d*$/.test(text.trim())
  const submit = () => {
    const v = text.trim()
    if (!v || invalid) return
    setActive({ mode, value: v })
    setSp(mode === 'heat' ? { heat_no: v } : mode === 'lot' ? { production_lot: v } : { assembly_id: v })
  }

  return (
    <div className="p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Traceability</h1>
        <p className="text-sm text-gray-600">From a mill heat to the assemblies made from it, or back from an assembly to its heats.</p>
      </div>
      <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={e => { e.preventDefault(); submit() }}>
        <label><span className="block text-xs text-gray-500">Search by</span>
          <select className="border rounded px-2 py-1.5" value={mode} onChange={e => setMode(e.target.value as Mode)}>
            {(Object.keys(MODE_LABEL) as Mode[]).map(m => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
          </select>
        </label>
        <label><span className="block text-xs text-gray-500">{MODE_LABEL[mode]}</span>
          <input className="border rounded px-2 py-1.5" value={text} onChange={e => setText(e.target.value)} />
        </label>
        <button type="submit" className="rounded bg-blue-600 px-3 py-1.5 font-semibold text-white disabled:opacity-40" disabled={!text.trim() || invalid}>Trace</button>
        {invalid && <span className="text-xs text-red-600">Assembly id is a whole number</span>}
      </form>
      {result.isFetching && <div className="text-sm text-gray-500">Loading...</div>}
      {result.isError && <div role="alert" className="text-sm text-red-600">{apiErrorText(result.error, 'Trace failed.')}</div>}
      {result.data && !result.isFetching && <TraceGraphView graph={result.data} />}
    </div>
  )
}
