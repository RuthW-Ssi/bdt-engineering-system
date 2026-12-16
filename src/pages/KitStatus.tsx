import { Fragment, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { projectsApi } from '../api/projects'
import { projectZonesApi } from '../api/project-zones'
import { KIT_STATUSES, ppKitsApi, type KitStatus as KitStatusT } from '../api/pp-kits'
import { KitStatusBadge } from '../components/partProduction/KitStatusBadge'
import { KitMissingPanel } from '../components/partProduction/KitMissingPanel'
import { KIT_STATUS_LABEL, lineMissing } from '../components/partProduction/kitLabels'

export function KitStatus() {
  const [projectId, setProjectId] = useState<number | null>(null)
  const [zoneId, setZoneId] = useState<number | null>(null)
  const [status, setStatus] = useState<KitStatusT | ''>('')
  const [open, setOpen] = useState<number | null>(null)

  const projects = useQuery({ queryKey: ['projects', 'all'], queryFn: () => projectsApi.listAll() })
  const zones = useQuery({
    queryKey: ['project-zones', projectId],
    queryFn: () => projectZonesApi.list(projectId!),
    enabled: projectId != null,
  })
  const kits = useQuery({
    queryKey: ['pp-kits', projectId, zoneId, status],
    queryFn: () => ppKitsApi.list({ project_id: projectId!, zone_id: zoneId ?? undefined, status: status || undefined }),
    enabled: projectId != null,
  })

  const counts: Partial<Record<KitStatusT, number>> = kits.data?.counts ?? {}
  const unmatched = kits.data?.unmatched ?? []
  const items = useMemo(() => kits.data?.assemblies ?? [], [kits.data])

  return (
    <div className="p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Kit Status</h1>
        <p className="text-sm text-gray-600">The kit covers plate parts only (cut from plate). Shape and profile parts are not counted in this release.</p>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="block text-xs text-gray-500">Project</span>
          <select className="border rounded px-2 py-1 min-w-48" value={projectId ?? ''} onChange={e => { setProjectId(e.target.value ? Number(e.target.value) : null); setZoneId(null); setOpen(null) }}>
            <option value="">Select project...</option>
            {(projects.data ?? []).map(p => <option key={p.id} value={p.id}>{p.project_code} {p.name}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="block text-xs text-gray-500">Zone</span>
          <select className="border rounded px-2 py-1" value={zoneId ?? ''} disabled={projectId == null} onChange={e => setZoneId(e.target.value ? Number(e.target.value) : null)}>
            <option value="">All zones</option>
            {(zones.data ?? []).map(z => <option key={z.id} value={z.id}>{z.code} {z.label}</option>)}
          </select>
        </label>
        <label className="text-sm">
          <span className="block text-xs text-gray-500">Status</span>
          <select className="border rounded px-2 py-1" value={status} disabled={projectId == null} onChange={e => setStatus(e.target.value as KitStatusT | '')}>
            <option value="">All statuses</option>
            {KIT_STATUSES.map(s => <option key={s} value={s}>{KIT_STATUS_LABEL[s]}</option>)}
          </select>
        </label>
      </div>

      {projectId == null && <div className="text-sm text-gray-500">Pick a project to see its kits.</div>}
      {kits.isLoading && projectId != null && <div className="text-sm text-gray-500">Loading...</div>}
      {kits.isError && <div className="text-sm text-red-600">Could not load kit status.</div>}

      {kits.data && (
        <>
          <div className="flex flex-wrap gap-2">
            {KIT_STATUSES.map(s => (
              <button key={s} type="button" onClick={() => setStatus(status === s ? '' : s)} className={`rounded border px-3 py-1 text-sm ${status === s ? 'ring-2 ring-blue-400' : ''}`}>
                <KitStatusBadge status={s} /> <span className="ml-1 font-semibold">{counts[s] ?? 0}</span>
              </button>
            ))}
          </div>

          <table className="w-full text-sm border">
            <thead className="bg-gray-50 text-left text-xs text-gray-500">
              <tr><th className="px-3 py-2">Assembly</th><th className="px-3 py-2">Zone</th><th className="px-3 py-2 text-right">Qty</th><th className="px-3 py-2">Status</th><th className="px-3 py-2 text-right">Need</th><th className="px-3 py-2 text-right">Cut</th><th className="px-3 py-2 text-right">Sorted</th><th className="px-3 py-2 text-right">Missing</th></tr>
            </thead>
            <tbody>
              {items.length === 0 && <tr><td colSpan={8} className="px-3 py-4 text-center text-gray-500">No assemblies match.</td></tr>}
              {items.map(a => (
                <Fragment key={a.id}>
                  <tr className="border-t cursor-pointer hover:bg-gray-50" onClick={() => setOpen(open === a.id ? null : a.id)}>
                    <td className="px-3 py-2 font-mono">{a.mark}</td>
                    <td className="px-3 py-2">{a.zone.code}{a.zone.erection_sequence != null ? ` (#${a.zone.erection_sequence})` : ''}</td>
                    <td className="px-3 py-2 text-right">{a.qty}</td>
                    <td className="px-3 py-2"><KitStatusBadge status={a.status} /></td>
                    <td className="px-3 py-2 text-right">{a.demand}</td>
                    <td className="px-3 py-2 text-right">{a.cut}</td>
                    <td className="px-3 py-2 text-right">{a.sorted}</td>
                    <td className="px-3 py-2 text-right">{lineMissing(a)}</td>
                  </tr>
                  {open === a.id && (
                    <tr className="bg-gray-50"><td colSpan={8}><KitMissingPanel assemblyId={a.id} /></td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>

          <section>
            <h2 className="text-sm font-semibold">Unmatched tags ({unmatched.length})</h2>
            <p className="text-xs text-gray-500">Part tags that could not be matched to a BOM plate part. They never block cutting.</p>
            {unmatched.length > 0 && (
              <table className="mt-2 w-full text-sm border">
                <thead className="bg-gray-50 text-left text-xs text-gray-500"><tr><th className="px-3 py-1">Part mark</th><th className="px-3 py-1">CO</th><th className="px-3 py-1 text-right">Qty</th><th className="px-3 py-1">Reason</th></tr></thead>
                <tbody>
                  {unmatched.map(t => (
                    <tr key={t.tag_id} className="border-t">
                      <td className="px-3 py-1 font-mono">{t.mark ?? '-'}</td>
                      <td className="px-3 py-1"><Link className="text-blue-600 underline" to={`/part-production/cutting-orders/${t.co_id}`}>{t.co_code}</Link> <span className="text-xs text-gray-500">{t.co_status}</span></td>
                      <td className="px-3 py-1 text-right">{t.qty}</td>
                      <td className="px-3 py-1">{t.reason_text}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </div>
  )
}
