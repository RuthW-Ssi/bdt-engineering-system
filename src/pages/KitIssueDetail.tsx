import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Printer } from 'lucide-react'
import { ppKitsApi } from '../api/pp-kits'
import { usePermission } from '../hooks/usePermission'
import { KitIssueLabelSheet } from '../components/partProduction/KitIssueLabelSheet'
import { BU_STATUS_CLASS, BU_STATUS_LABEL, STAGE_LABEL, apiErrorText, reasonError } from '../components/partProduction/kitLabels'

// One Kit-BU / Kit-FIT issue: what was taken (tag, Cutting Order, plate heat), BU pieces, printable labels, void.
// The QR on a Kit-FIT label opens this page, usually on a phone, so the route sits outside the desktop gate.
export function KitIssueDetail() {
  const id = Number(useParams().id)
  const qc = useQueryClient()
  const canVoid = usePermission('part-production', 'delete')
  const q = useQuery({ queryKey: ['pp-kit-issue', id], queryFn: () => ppKitsApi.getIssue(id), enabled: Number.isInteger(id) && id > 0 })
  const [reason, setReason] = useState('')
  const [voiding, setVoiding] = useState(false)
  const voidIt = useMutation({
    mutationFn: () => ppKitsApi.voidIssue(id, reason.trim()),
    onSuccess: () => {
      setVoiding(false); setReason('')
      qc.invalidateQueries({ queryKey: ['pp-kit-issue', id] }); qc.invalidateQueries({ queryKey: ['pp-kits'] }); qc.invalidateQueries({ queryKey: ['pp-buildup'] })
    },
  })

  if (q.isLoading) return <div className="p-4 text-base">Loading...</div>
  if (q.isError || !q.data) return <div className="p-4 text-base text-red-600">Kit issue not found.</div>
  const k = q.data
  const issued = k.status === 'ISSUED'
  const rErr = reasonError(reason)

  return (
    <div className="mx-auto max-w-3xl p-4 space-y-4">
      <div className="pt-noprint space-y-4">
        <Link to="/part-production/kits" className="text-sm text-blue-600 underline">Back to Kit Status</Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold">{k.code} · {STAGE_LABEL[k.stage]}</h1>
          <span className={`rounded px-2 py-0.5 text-xs font-medium ${issued ? 'bg-green-100 text-green-700' : 'bg-gray-200 text-gray-600'}`}>{issued ? 'Issued' : 'Void'}</span>
        </div>
        <dl className="grid grid-cols-2 gap-y-1 text-sm sm:grid-cols-4">
          <dt className="text-gray-500">Project</dt><dd>{k.project.project_code}</dd>
          <dt className="text-gray-500">Zone</dt><dd>{k.zone.code}</dd>
          <dt className="text-gray-500">Assembly</dt><dd className="font-mono">{k.assembly_mark}</dd>
          <dt className="text-gray-500">Sets</dt><dd>{k.sets}</dd>
          <dt className="text-gray-500">Location</dt><dd>{k.to_location}</dd>
          <dt className="text-gray-500">Issued</dt><dd>{new Date(k.issued_at).toLocaleString()}{k.issued_user ? ` · ${k.issued_user.name}` : ''}</dd>
        </dl>
        {k.status === 'VOID' && <div className="rounded border border-gray-300 bg-gray-50 p-3 text-sm">Voided{k.void_at ? ` ${new Date(k.void_at).toLocaleString()}` : ''}: {k.void_reason}</div>}

        <section>
          <h2 className="text-sm font-semibold">Parts taken</h2>
          <table className="mt-1 w-full text-sm border">
            <thead className="bg-gray-50 text-left text-xs text-gray-500"><tr><th className="px-3 py-1">Part</th><th className="px-3 py-1 text-right">Qty</th><th className="px-3 py-1">Cutting Order</th><th className="px-3 py-1">Plate heat / lot</th></tr></thead>
            <tbody>
              {k.lines.map(l => (
                <tr key={l.id} className="border-t">
                  <td className="px-3 py-1 font-mono">{l.part_mark}{l.bu_piece_code ? ` (${l.bu_piece_code})` : ''}</td>
                  <td className="px-3 py-1 text-right">{l.qty}</td>
                  <td className="px-3 py-1">{l.co_id ? <Link className="text-blue-600 underline" to={`/part-production/cutting-orders/${l.co_id}`}>{l.co_code}</Link> : '-'}</td>
                  <td className="px-3 py-1">{l.bu_piece_id ? <Link className="text-blue-600 underline" to={`/part-production/bu/${l.bu_piece_id}`}>BU piece</Link> : `${l.heat_no ?? l.production_lot ?? '-'}${l.plate_code ? ` (${l.plate_code})` : ''}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {k.bu_pieces.length > 0 && (
          <section>
            <h2 className="text-sm font-semibold">BU pieces</h2>
            <ul className="mt-1 flex flex-wrap gap-2 text-sm">
              {k.bu_pieces.map(p => (
                <li key={p.id}><Link to={`/part-production/bu/${p.id}`} className="rounded border px-2 py-1 hover:bg-gray-50"><span className="font-mono">{p.code}</span> <span className={`ml-1 rounded px-1.5 text-xs ${BU_STATUS_CLASS[p.status] ?? ''}`}>{BU_STATUS_LABEL[p.status] ?? p.status}</span></Link></li>
              ))}
            </ul>
          </section>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="flex items-center gap-1.5 rounded bg-red-700 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-40" disabled={k.labels.length === 0} onClick={() => window.print()}><Printer size={14} />Print {k.labels.length} label{k.labels.length === 1 ? '' : 's'}</button>
          <span className="text-xs text-gray-500">50 x 30 mm on A4{k.stage === 'BU' ? ' · one label per BU piece' : ''}</span>
          {issued && canVoid && !voiding && <button type="button" className="ml-auto rounded border border-red-300 px-3 py-1.5 text-sm text-red-700" onClick={() => setVoiding(true)}>Void this issue</button>}
        </div>

        {voiding && (
          <div className="rounded border border-red-300 bg-red-50 p-3 text-sm space-y-2" role="group" aria-label="Void kit issue">
            <div>Voiding gives the pieces back to the kit{k.stage === 'BU' ? ' and removes its BU pieces' : ' and returns the BU pieces to stock'}. It is refused if the pieces already moved on.</div>
            <label className="block"><span className="block mb-1">Reason</span>
              <input className="w-full rounded border px-2 py-1.5" value={reason} maxLength={200} onChange={e => setReason(e.target.value)} />
            </label>
            {reason !== '' && rErr && <div className="text-xs text-red-600">{rErr}</div>}
            {voidIt.isError && <div role="alert" className="text-red-700">{apiErrorText(voidIt.error, 'Could not void the issue.')}</div>}
            <div className="flex gap-2">
              <button type="button" className="rounded border px-3 py-1.5 bg-white" onClick={() => setVoiding(false)}>Cancel</button>
              <button type="button" className="rounded bg-red-700 px-3 py-1.5 font-semibold text-white disabled:opacity-40" disabled={!!rErr || voidIt.isPending} onClick={() => voidIt.mutate()}>{voidIt.isPending ? 'Voiding...' : 'Confirm void'}</button>
            </div>
          </div>
        )}
      </div>
      {issued && <KitIssueLabelSheet labels={k.labels} />}
    </div>
  )
}
