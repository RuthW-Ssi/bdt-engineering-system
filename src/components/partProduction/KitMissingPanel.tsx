import { useQuery } from '@tanstack/react-query'
import { ppKitsApi } from '../../api/pp-kits'
import { missingReasonText } from './kitLabels'

export function KitMissingPanel({ assemblyId }: { assemblyId: number }) {
  const q = useQuery({ queryKey: ['pp-kit', assemblyId], queryFn: () => ppKitsApi.get(assemblyId) })
  if (q.isLoading) return <div className="p-3 text-sm text-gray-500">Loading...</div>
  if (q.isError || !q.data) return <div className="p-3 text-sm text-red-600">Could not load the missing lines.</div>
  const lines = q.data.lines.filter(l => l.missing > 0)
  if (lines.length === 0) return <div className="p-3 text-sm text-gray-500">No missing plate parts.</div>
  return (
    <table className="w-full text-sm">
      <thead className="text-left text-xs text-gray-500">
        <tr><th className="px-3 py-1">Part mark</th><th className="px-3 py-1 text-right">Need</th><th className="px-3 py-1 text-right">Cut</th><th className="px-3 py-1 text-right">Missing</th><th className="px-3 py-1">Where it stands</th></tr>
      </thead>
      <tbody>
        {lines.map(l => (
          <tr key={l.part_mark} className="border-t">
            <td className="px-3 py-1 font-mono">{l.part_mark}</td>
            <td className="px-3 py-1 text-right">{l.demand}</td>
            <td className="px-3 py-1 text-right">{l.cut}</td>
            <td className="px-3 py-1 text-right font-semibold">{l.missing}</td>
            <td className="px-3 py-1">{l.reasons.length ? l.reasons.map((r, i) => <div key={i}>{missingReasonText(r)}</div>) : '-'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
