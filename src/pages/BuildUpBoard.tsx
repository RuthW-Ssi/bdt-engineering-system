import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { projectsApi } from '../api/projects'
import { ppBuildupApi } from '../api/pp-buildup'
import type { Stage, StageKitSummary } from '../api/pp-kits'
import { usePermission } from '../hooks/usePermission'
import { StageBadge } from '../components/partProduction/KitStatusBadge'
import { KitIssueDialog } from '../components/partProduction/KitIssueDialog'
import { BU_STATUS_CLASS, BU_STATUS_LABEL, STAGE_LABEL, maxIssueSets, setsText } from '../components/partProduction/kitLabels'

// Build-up board: every assembly with a Kit-BU, its BU / FIT kit numbers, and the live BU pieces (in process / in stock).
export function BuildUpBoard() {
  const [projectId, setProjectId] = useState<number | null>(null)
  const [issuing, setIssuing] = useState<{ id: number; mark: string; stage: Stage; kit: StageKitSummary } | null>(null)
  const canIssue = usePermission('part-production', 'update')
  const projects = useQuery({ queryKey: ['projects', 'all'], queryFn: () => projectsApi.listAll() })
  const board = useQuery({ queryKey: ['pp-buildup', 'board', projectId], queryFn: () => ppBuildupApi.board(projectId!), enabled: projectId != null })
  const c = board.data?.counts

  return (
    <div className="p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Build-up</h1>
        <p className="text-sm text-gray-600">Kit-BU (web + flange) goes to the build-up line; finished BU pieces wait in BU stock until the Kit-FIT takes them.</p>
      </div>
      <label className="block text-sm">
        <span className="block text-xs text-gray-500">Project</span>
        <select className="border rounded px-2 py-1 min-w-48" value={projectId ?? ''} onChange={e => setProjectId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">Select project...</option>
          {(projects.data ?? []).map(p => <option key={p.id} value={p.id}>{p.project_code} {p.name}</option>)}
        </select>
      </label>
      {projectId == null && <div className="text-sm text-gray-500">Pick a project to see its build-up.</div>}
      {board.isLoading && projectId != null && <div className="text-sm text-gray-500">Loading...</div>}
      {board.isError && <div className="text-sm text-red-600">Could not load the build-up board.</div>}

      {board.data && c && (
        <>
          <div className="flex flex-wrap gap-3 text-sm">
            {([['Assemblies with Kit-BU', c.assemblies], ['Kit-BU ready', c.bu_ready], ['BU in process', c.in_process], ['BU in stock', c.in_stock], ['Kit-FIT ready', c.fit_ready]] as const).map(([l, n]) => (
              <div key={l} className="rounded border px-3 py-2"><div className="text-xs text-gray-500">{l}</div><div className="text-lg font-semibold">{n}</div></div>
            ))}
          </div>

          <table className="w-full text-sm border">
            <thead className="bg-gray-50 text-left text-xs text-gray-500"><tr><th className="px-3 py-2">Assembly</th><th className="px-3 py-2">Zone</th><th className="px-3 py-2">Kit-BU</th><th className="px-3 py-2">Kit-FIT</th></tr></thead>
            <tbody>
              {board.data.assemblies.length === 0 && <tr><td colSpan={4} className="px-3 py-4 text-center text-gray-500">No assembly has a Kit-BU yet. Confirm web / flange roles on the Kit Status page.</td></tr>}
              {board.data.assemblies.map(a => (
                <tr key={a.id} className="border-t">
                  <td className="px-3 py-2 font-mono">{a.mark}</td>
                  <td className="px-3 py-2">{a.zone.code}</td>
                  {(['BU', 'FIT'] as const).map(st => {
                    const k = a.kits[st === 'BU' ? 'bu' : 'fit']
                    return (
                      <td key={st} className="px-3 py-2">
                        <div className="flex items-center gap-2"><StageBadge status={k.status} />
                          {canIssue && maxIssueSets(k) > 0 && <button type="button" className="rounded bg-blue-600 px-2 py-0.5 text-xs font-semibold text-white" aria-label={`Issue ${STAGE_LABEL[st]} ${a.mark}`} onClick={() => setIssuing({ id: a.id, mark: a.mark, stage: st, kit: k })}>Issue</button>}
                        </div>
                        <div className="text-xs text-gray-600">{setsText(k)}{st === 'FIT' && k.bu_in_stock != null ? ` · ${k.bu_in_stock} BU in stock` : ''}</div>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>

          <section>
            <h2 className="text-sm font-semibold">BU pieces ({board.data.pieces.length})</h2>
            <table className="mt-1 w-full text-sm border">
              <thead className="bg-gray-50 text-left text-xs text-gray-500"><tr><th className="px-3 py-1">Piece</th><th className="px-3 py-1">Assembly</th><th className="px-3 py-1">Status</th><th className="px-3 py-1">Location</th><th className="px-3 py-1">Kit issue</th></tr></thead>
              <tbody>
                {board.data.pieces.length === 0 && <tr><td colSpan={5} className="px-3 py-3 text-center text-gray-500">No BU piece in process or in stock.</td></tr>}
                {board.data.pieces.map(p => (
                  <tr key={p.id} className="border-t">
                    <td className="px-3 py-1"><Link className="font-mono text-blue-600 underline" to={`/part-production/bu/${p.id}`}>{p.code}</Link></td>
                    <td className="px-3 py-1 font-mono">{p.assembly_mark}</td>
                    <td className="px-3 py-1"><span className={`rounded px-2 py-0.5 text-xs font-medium ${BU_STATUS_CLASS[p.status] ?? ''}`}>{BU_STATUS_LABEL[p.status] ?? p.status}</span></td>
                    <td className="px-3 py-1">{p.location}</td>
                    <td className="px-3 py-1"><Link className="text-blue-600 underline" to={`/part-production/kit-issues/${p.kit_issue_id}`}>{p.kit_issue_code}</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
      {issuing && <KitIssueDialog assemblyId={issuing.id} mark={issuing.mark} stage={issuing.stage} kit={issuing.kit} onClose={() => setIssuing(null)} />}
    </div>
  )
}
