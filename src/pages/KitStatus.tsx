import { Fragment, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { projectsApi } from '../api/projects'
import { projectZonesApi } from '../api/project-zones'
import { KIT_STATUSES, ppKitsApi, type KitStatus as KitStatusT, type Stage, type StageKitSummary } from '../api/pp-kits'
import { usePermission } from '../hooks/usePermission'
import { ppTraceApi, type GateMode as TraceGateMode } from '../api/pp-trace'
import { KitStatusBadge, StageBadge } from '../components/partProduction/KitStatusBadge'
import { KitMissingPanel } from '../components/partProduction/KitMissingPanel'
import { KitIssueDialog } from '../components/partProduction/KitIssueDialog'
import { BuRolePanel } from '../components/partProduction/BuRolePanel'
import { GATE_MODE_CLASS, GATE_MODE_LABEL, apiErrorText, KIT_STATUS_LABEL, STAGE_LABEL, lineMissing, maxIssueSets, setsText } from '../components/partProduction/kitLabels'

function StageCell({ stage, kit, canIssue, onIssue }: { stage: Stage; kit: StageKitSummary | undefined; canIssue: boolean; onIssue: () => void }) {
  if (!kit || kit.status === 'NA') return <span className="text-gray-400">-</span>
  const ready = maxIssueSets(kit) > 0
  return (
    <div className="space-y-0.5">
      <div className="flex items-center gap-2"><StageBadge status={kit.status} />
        {ready && canIssue && (
          <button type="button" className="rounded bg-blue-600 px-2 py-0.5 text-xs font-semibold text-white" aria-label={`Issue ${STAGE_LABEL[stage]}`} onClick={e => { e.stopPropagation(); onIssue() }}>Issue</button>
        )}
      </div>
      <div className="text-xs text-gray-600">{setsText(kit)}</div>
      {!!kit.sets_qc_hold && (
        <span className="inline-block rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800" title="Parts of a Cutting Order flagged QC 100% cannot be issued until QC presses 100% QC done">QC 100% pending</span>
      )}
    </div>
  )
}

export function KitStatus() {
  const [projectId, setProjectId] = useState<number | null>(null)
  const [zoneId, setZoneId] = useState<number | null>(null)
  const [status, setStatus] = useState<KitStatusT | ''>('')
  const [open, setOpen] = useState<number | null>(null)
  const [issuing, setIssuing] = useState<{ id: number; mark: string; stage: Stage; kit: StageKitSummary } | null>(null)
  const [showRoles, setShowRoles] = useState(false)
  const canIssue = usePermission('part-production', 'update')
  const canSetGate = usePermission('part-production', 'delete')
  const qc = useQueryClient()
  const setGate = useMutation({
    mutationFn: (mode: TraceGateMode) => ppTraceApi.putSetting(projectId!, mode),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['pp-kits'] }),
  })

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
        <div className="flex items-center gap-3">
          <h1 className="text-lg font-semibold">Kit Status</h1>
          {kits.data?.kit_gate_mode && <span className={`rounded px-2 py-0.5 text-xs font-medium ${GATE_MODE_CLASS[kits.data.kit_gate_mode]}`} title="Work order release gate of this project">{GATE_MODE_LABEL[kits.data.kit_gate_mode]}</span>}
          {canSetGate && kits.data?.kit_gate_mode && (
            <select aria-label="Kit gate mode" className="border rounded px-1 py-0.5 text-xs" value={kits.data.kit_gate_mode} disabled={setGate.isPending} onChange={e => setGate.mutate(e.target.value as TraceGateMode)}>
              {(['OFF', 'WARN', 'BLOCK'] as const).map(m => <option key={m} value={m}>{GATE_MODE_LABEL[m]}</option>)}
            </select>
          )}
          {setGate.isError && <span role="alert" className="text-xs text-red-600">{apiErrorText(setGate.error, 'Could not change the gate mode.')}</span>}
        </div>
        <p className="text-sm text-gray-600">The kit covers plate parts only. Kit-BU = web + flange plates for build-up; Kit-FIT = the other plates + finished BU pieces for fit-up. Whole sets only.</p>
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

      {projectId != null && zoneId != null && (
        <div>
          <button type="button" className="text-sm text-blue-600 underline" onClick={() => setShowRoles(v => !v)}>{showRoles ? 'Hide' : 'Show'} web / flange roles of this zone</button>
          {showRoles && <div className="mt-2"><BuRolePanel projectId={projectId} zoneId={zoneId} /></div>}
        </div>
      )}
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
              <tr><th className="px-3 py-2">Assembly</th><th className="px-3 py-2">Zone</th><th className="px-3 py-2 text-right">Qty</th><th className="px-3 py-2">Plate status</th><th className="px-3 py-2">Kit-BU</th><th className="px-3 py-2">Kit-FIT</th><th className="px-3 py-2 text-right">Need</th><th className="px-3 py-2 text-right">Cut</th><th className="px-3 py-2 text-right">Sorted</th><th className="px-3 py-2 text-right">Missing</th></tr>
            </thead>
            <tbody>
              {items.length === 0 && <tr><td colSpan={10} className="px-3 py-4 text-center text-gray-500">No assemblies match.</td></tr>}
              {items.map(a => (
                <Fragment key={a.id}>
                  <tr className="border-t cursor-pointer hover:bg-gray-50" onClick={() => setOpen(open === a.id ? null : a.id)}>
                    <td className="px-3 py-2 font-mono">{a.mark}</td>
                    <td className="px-3 py-2">{a.zone.code}{a.zone.erection_sequence != null ? ` (#${a.zone.erection_sequence})` : ''}</td>
                    <td className="px-3 py-2 text-right">{a.qty}</td>
                    <td className="px-3 py-2"><KitStatusBadge status={a.status} /></td>
                    <td className="px-3 py-2"><StageCell stage="BU" kit={a.kits?.bu} canIssue={canIssue} onIssue={() => a.kits && setIssuing({ id: a.id, mark: a.mark, stage: 'BU', kit: a.kits.bu })} /></td>
                    <td className="px-3 py-2"><StageCell stage="FIT" kit={a.kits?.fit} canIssue={canIssue} onIssue={() => a.kits && setIssuing({ id: a.id, mark: a.mark, stage: 'FIT', kit: a.kits.fit })} /></td>
                    <td className="px-3 py-2 text-right">{a.demand}</td>
                    <td className="px-3 py-2 text-right">{a.cut}</td>
                    <td className="px-3 py-2 text-right">{a.sorted}</td>
                    <td className="px-3 py-2 text-right">{lineMissing(a)}</td>
                  </tr>
                  {open === a.id && (
                    <tr className="bg-gray-50"><td colSpan={10}><KitMissingPanel assemblyId={a.id} /></td></tr>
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
      {issuing && <KitIssueDialog assemblyId={issuing.id} mark={issuing.mark} stage={issuing.stage} kit={issuing.kit} onClose={() => setIssuing(null)} />}
    </div>
  )
}
