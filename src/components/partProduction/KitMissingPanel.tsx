import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ppKitsApi } from '../../api/pp-kits'
import { lineMissing, lineStandings } from './kitLabels'

export function KitMissingPanel({ assemblyId }: { assemblyId: number }) {
  const q = useQuery({ queryKey: ['pp-kit', assemblyId], queryFn: () => ppKitsApi.get(assemblyId) })
  if (q.isLoading) return <div className="p-3 text-sm text-gray-500">Loading...</div>
  if (q.isError || !q.data) return <div className="p-3 text-sm text-red-600">Could not load the missing lines.</div>
  const lines = q.data.lines.filter(l => lineMissing(l) > 0)
  // S30-QC100: tags of a Cutting Order flagged QC 100% and not yet QC-done cannot be issued to a kit.
  const held = q.data.lines.flatMap(l => l.tags.filter(t => t.qc_hold && t.qty_sorted - (t.qty_issued ?? 0) > 0).map(t => ({ ...t, mark: l.mark })))
  const heldNote = held.length > 0 && (
    <div className="m-3 rounded border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
      <div className="font-semibold">QC 100% pending — these pieces cannot be issued to a kit until QC presses 100% QC done:</div>
      {held.map(t => (
        <div key={t.tag_id}>
          <span className="font-mono">{t.mark}</span> ×{t.qty_sorted - (t.qty_issued ?? 0)} on{' '}
          <Link className="text-blue-600 underline" to={`/part-production/cutting-orders/${t.co_id}`}>{t.co_code}</Link>
        </div>
      ))}
    </div>
  )
  if (lines.length === 0) return <>{heldNote}<div className="p-3 text-sm text-gray-500">Every plate part is sorted into this kit.</div></>
  return (
    <>
    {heldNote}
    <table className="w-full text-sm">
      <thead className="text-left text-xs text-gray-500">
        <tr><th className="px-3 py-1">Part mark</th><th className="px-3 py-1 text-right">Need</th><th className="px-3 py-1 text-right">Cut</th><th className="px-3 py-1 text-right">Sorted</th><th className="px-3 py-1 text-right">Missing</th><th className="px-3 py-1">Where it stands</th></tr>
      </thead>
      <tbody>
        {lines.map(l => (
          <tr key={l.key} className="border-t">
            <td className="px-3 py-1 font-mono">{l.mark}</td>
            <td className="px-3 py-1 text-right">{l.demand}</td>
            <td className="px-3 py-1 text-right">{l.cut}</td>
            <td className="px-3 py-1 text-right">{l.sorted}</td>
            <td className="px-3 py-1 text-right font-semibold">{lineMissing(l)}</td>
            <td className="px-3 py-1">{lineStandings(l).map((r, i) => <div key={i}>{r}</div>)}</td>
          </tr>
        ))}
      </tbody>
    </table>
    </>
  )
}
