import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ppBuildupApi } from '../api/pp-buildup'
import { usePermission } from '../hooks/usePermission'
import { BU_STATUS_CLASS, BU_STATUS_LABEL, apiErrorText, reasonError } from '../components/partProduction/kitLabels'

// Phone-friendly: reached by scanning the QR on a BU piece label. Shows the heat of every plate behind the piece,
// and the two shop actions: "BU done" (into BU stock) and scrap.
export function BuPieceScan() {
  const id = Number(useParams().id)
  const qc = useQueryClient()
  const canUpdate = usePermission('part-production', 'update')
  const q = useQuery({ queryKey: ['pp-bu', id], queryFn: () => ppBuildupApi.getPiece(id), enabled: Number.isInteger(id) && id > 0 })
  const [scrapping, setScrapping] = useState(false)
  const [reason, setReason] = useState('')
  const refresh = () => { qc.invalidateQueries({ queryKey: ['pp-bu', id] }); qc.invalidateQueries({ queryKey: ['pp-buildup'] }); qc.invalidateQueries({ queryKey: ['pp-kits'] }) }
  const done = useMutation({ mutationFn: () => ppBuildupApi.done(id), onSuccess: refresh })
  const scrap = useMutation({ mutationFn: () => ppBuildupApi.scrap(id, reason.trim()), onSuccess: () => { setScrapping(false); setReason(''); refresh() } })

  if (q.isLoading) return <div className="p-4 text-base">Loading...</div>
  if (q.isError || !q.data) return <div className="p-4 text-base text-red-600">BU piece not found.</div>
  const p = q.data
  const rErr = reasonError(reason)
  const error = done.isError ? done.error : scrap.isError ? scrap.error : null

  return (
    <div className="mx-auto max-w-md p-4 space-y-4">
      <div>
        <h1 className="text-xl font-semibold font-mono">{p.assembly_mark}</h1>
        <div className="text-base text-gray-600">{p.code}</div>
      </div>
      <span className={`inline-block rounded px-3 py-1 text-base font-medium ${BU_STATUS_CLASS[p.status] ?? ''}`}>{BU_STATUS_LABEL[p.status] ?? p.status}</span>
      <dl className="grid grid-cols-2 gap-y-2 text-base">
        <dt className="text-gray-500">Project</dt><dd>{p.project.project_code}</dd>
        <dt className="text-gray-500">Zone</dt><dd>{p.zone.code}</dd>
        <dt className="text-gray-500">Location</dt><dd>{p.location}</dd>
        <dt className="text-gray-500">Kit-BU</dt><dd><Link className="text-blue-600 underline" to={`/part-production/kit-issues/${p.kit_issue.id}`}>{p.kit_issue.code}</Link></dd>
        {p.fit_issues.length > 0 && <><dt className="text-gray-500">Kit-FIT</dt><dd>{p.fit_issues.map(f => <Link key={f.id} className="text-blue-600 underline" to={`/part-production/kit-issues/${f.id}`}>{f.code}</Link>)}</dd></>}
        {p.scrap_reason && <><dt className="text-gray-500">Scrap reason</dt><dd>{p.scrap_reason}</dd></>}
      </dl>

      <section className="text-base">
        <h2 className="font-semibold">Plates behind this piece</h2>
        <ul className="mt-1 space-y-1">
          {p.kit_issue.lines.map((l, i) => (
            <li key={i} className="flex justify-between gap-2"><span className="font-mono">{l.part_mark}</span><span className="text-gray-600 text-right">{l.heat_no ?? l.production_lot ?? '-'}{l.grade ? ` · ${l.grade}` : ''}</span></li>
          ))}
        </ul>
      </section>

      {error != null && <div role="alert" className="text-base text-red-600">{apiErrorText(error)}</div>}
      {done.isSuccess && <div role="status" className="text-base text-green-700">Moved to BU stock.</div>}

      {p.can_done && (
        <button type="button" className="w-full rounded bg-green-600 py-4 text-lg font-semibold text-white disabled:opacity-40" disabled={!canUpdate || done.isPending} onClick={() => done.mutate()}>
          {done.isPending ? 'Saving...' : 'BU done'}
        </button>
      )}
      {p.can_scrap && !scrapping && (
        <button type="button" className="w-full rounded border border-red-300 py-3 text-base text-red-700 disabled:opacity-40" disabled={!canUpdate} onClick={() => setScrapping(true)}>Scrap this piece</button>
      )}
      {scrapping && (
        <div className="rounded border border-red-300 bg-red-50 p-3 space-y-2 text-base" role="group" aria-label="Scrap BU piece">
          <label className="block"><span className="block mb-1">Reason</span>
            <input className="w-full rounded border px-3 py-3 text-base" value={reason} maxLength={200} onChange={e => setReason(e.target.value)} />
          </label>
          {reason !== '' && rErr && <div className="text-sm text-red-600">{rErr}</div>}
          <div className="flex gap-2">
            <button type="button" className="flex-1 rounded border bg-white py-3" onClick={() => setScrapping(false)}>Cancel</button>
            <button type="button" className="flex-1 rounded bg-red-700 py-3 font-semibold text-white disabled:opacity-40" disabled={!!rErr || scrap.isPending} onClick={() => scrap.mutate()}>{scrap.isPending ? 'Saving...' : 'Confirm scrap'}</button>
          </div>
        </div>
      )}
      {!canUpdate && <div className="text-sm text-gray-500">You do not have permission to change this piece.</div>}
    </div>
  )
}
