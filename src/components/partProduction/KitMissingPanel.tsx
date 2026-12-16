import { useQuery } from '@tanstack/react-query'
import { ppKitsApi } from '../../api/pp-kits'
import { lineMissing, lineStandings } from './kitLabels'

export function KitMissingPanel({ assemblyId }: { assemblyId: number }) {
  const q = useQuery({ queryKey: ['pp-kit', assemblyId], queryFn: () => ppKitsApi.get(assemblyId) })
  if (q.isLoading) return <div className="p-3 text-sm text-gray-500">Loading...</div>
  if (q.isError || !q.data) return <div className="p-3 text-sm text-red-600">Could not load the missing lines.</div>
  const lines = q.data.lines.filter(l => lineMissing(l) > 0)
  if (lines.length === 0) return <div className="p-3 text-sm text-gray-500">Every plate part is sorted into this kit.</div>
  return (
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
  )
}
