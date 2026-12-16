import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ppKitsApi, type PartRole, type RoleAssembly } from '../../api/pp-kits'
import { usePermission } from '../../hooks/usePermission'
import { acceptableAssemblies, apiErrorText } from './kitLabels'

const ROLES: PartRole[] = ['WEB', 'FLANGE', 'FIT']

// Web / flange roles of one zone: the system suggests (high confidence only for 1 web + 2 equal flanges), the planner
// confirms. "Accept high-confidence" stores every suggestion that is certain; any part can still be set by hand.
export function BuRolePanel({ projectId, zoneId }: { projectId: number; zoneId: number }) {
  const qc = useQueryClient()
  const canEdit = usePermission('part-production', 'update')
  const q = useQuery({ queryKey: ['pp-roles', projectId, zoneId], queryFn: () => ppKitsApi.getRoles(projectId, zoneId) })
  const [open, setOpen] = useState<number | null>(null)
  const refresh = () => { qc.invalidateQueries({ queryKey: ['pp-roles', projectId, zoneId] }); qc.invalidateQueries({ queryKey: ['pp-kits'] }) }
  const accept = useMutation({ mutationFn: () => ppKitsApi.putRoles({ project_id: projectId, zone_id: zoneId, accept_suggestions: true }), onSuccess: refresh })
  const setRole = useMutation({
    mutationFn: (v: { a: RoleAssembly; part_mark: string; role: PartRole }) =>
      ppKitsApi.putRoles({ project_id: projectId, zone_id: zoneId, items: [{ assembly_mark: v.a.assembly_mark, part_mark: v.part_mark, role: v.role }] }),
    onSuccess: refresh,
  })

  if (q.isLoading) return <div className="p-3 text-sm text-gray-500">Loading roles...</div>
  if (q.isError || !q.data) return <div className="p-3 text-sm text-red-600">Could not load part roles.</div>
  const list = q.data.assemblies
  const acceptable = acceptableAssemblies(list)
  const error = accept.isError ? accept.error : setRole.isError ? setRole.error : null

  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Web / flange roles · zone {q.data.zone.code}</h2>
          <p className="text-xs text-gray-500">{q.data.counts.confirmed}/{q.data.counts.assemblies} assemblies confirmed · {q.data.counts.with_bu} with a Kit-BU · {q.data.counts.high} high-confidence suggestions</p>
        </div>
        <button type="button" className="rounded bg-blue-600 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-40" disabled={!canEdit || acceptable.length === 0 || accept.isPending} onClick={() => accept.mutate()}>
          {accept.isPending ? 'Saving...' : `Accept high-confidence (${acceptable.length})`}
        </button>
      </div>
      {error != null && <div role="alert" className="text-sm text-red-600">{apiErrorText(error)}</div>}
      <table className="w-full text-sm border">
        <thead className="bg-gray-50 text-left text-xs text-gray-500"><tr><th className="px-3 py-1">Assembly</th><th className="px-3 py-1">Suggestion</th><th className="px-3 py-1">State</th><th className="px-3 py-1" /></tr></thead>
        <tbody>
          {list.length === 0 && <tr><td colSpan={4} className="px-3 py-3 text-center text-gray-500">No assemblies in this zone.</td></tr>}
          {list.map(a => (
            <RoleRow key={a.assembly_id} a={a} open={open === a.assembly_id} canEdit={canEdit} busy={setRole.isPending}
              onToggle={() => setOpen(open === a.assembly_id ? null : a.assembly_id)}
              onSet={(part_mark, role) => setRole.mutate({ a, part_mark, role })} />
          ))}
        </tbody>
      </table>
    </section>
  )
}

function RoleRow({ a, open, canEdit, busy, onToggle, onSet }: { a: RoleAssembly; open: boolean; canEdit: boolean; busy: boolean; onToggle: () => void; onSet: (part: string, role: PartRole) => void }) {
  return (
    <>
      <tr className="border-t">
        <td className="px-3 py-1 font-mono">{a.assembly_mark}</td>
        <td className="px-3 py-1"><span className={a.confidence === 'high' ? 'text-green-700' : 'text-amber-800'}>{a.confidence === 'high' ? 'High' : 'Check'}</span> <span className="text-xs text-gray-500">{a.reason}</span></td>
        <td className="px-3 py-1">{a.locked ? 'Locked (Kit-BU issued)' : a.confirmed ? (a.has_bu ? 'Confirmed · Kit-BU' : 'Confirmed · no BU') : 'Not confirmed'}</td>
        <td className="px-3 py-1 text-right"><button type="button" className="text-blue-600 underline" onClick={onToggle}>{open ? 'Hide' : 'Edit'}</button></td>
      </tr>
      {open && (
        <tr className="bg-gray-50"><td colSpan={4} className="px-3 py-2">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-gray-500"><tr><th>Part</th><th className="text-right">W x L mm</th><th className="text-right">Per set</th><th>Suggested</th><th>Role</th></tr></thead>
            <tbody>
              {a.parts.map(p => (
                <tr key={p.part_mark} className="border-t">
                  <td className="py-1 font-mono">{p.part_mark}</td>
                  <td className="py-1 text-right">{p.width_mm ?? '-'} x {p.length_mm ?? '-'}</td>
                  <td className="py-1 text-right">{p.qty_per_set}</td>
                  <td className="py-1">{p.suggested_role}</td>
                  <td className="py-1">
                    <select aria-label={`Role of ${p.part_mark}`} className="rounded border px-1 py-0.5" value={p.role ?? ''} disabled={!canEdit || a.locked || busy} onChange={e => e.target.value && onSet(p.part_mark, e.target.value as PartRole)}>
                      <option value="">{p.role == null ? 'Not set' : ''}</option>
                      {ROLES.map(r => <option key={r} value={r}>{r}</option>)}
                    </select>
                    {p.source && <span className="ml-1 text-xs text-gray-400">{p.source === 'AUTO' ? 'auto' : 'manual'}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </td></tr>
      )}
    </>
  )
}
