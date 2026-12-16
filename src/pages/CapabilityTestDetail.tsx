import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { mcapApi, type MeasurementIn } from '../api/machine-capability'
import { usePermission } from '../hooks/usePermission'
import { useAuth } from '../context/AuthContext'
import { capabilityErrorText } from '../components/machineCapability/capabilityRules'
import { ResultPill } from '../components/machineCapability/ResultPill'

// Phone-friendly: the test-piece QR opens this page. QC re-measures the same piece (permission update); void needs delete.
export function CapabilityTestDetail() {
  const id = Number(useParams().id)
  const qc = useQueryClient()
  const { user } = useAuth()
  const canQc = usePermission('machine-capability', 'update')
  const canVoid = usePermission('machine-capability', 'delete')
  const q = useQuery({ queryKey: ['mcap', 'test', id], queryFn: () => mcapApi.getTest(id), enabled: Number.isInteger(id) && id > 0 })
  const [vals, setVals] = useState<Record<string, string>>({})
  const [voiding, setVoiding] = useState(false)
  const [reason, setReason] = useState('')
  const refresh = () => qc.invalidateQueries({ queryKey: ['mcap'] })

  const operator = (q.data?.measurements ?? []).filter(m => m.source === 'OPERATOR')
  const qcRows = (q.data?.measurements ?? []).filter(m => m.source === 'QC')
  const key = (m: { metric: string; sample_no: number }) => `${m.metric}#${m.sample_no}`
  const complete = operator.length > 0 && operator.every(m => vals[key(m)] !== undefined && vals[key(m)] !== '' && Number.isFinite(Number(vals[key(m)])))

  const doQc = useMutation({
    mutationFn: () => mcapApi.qc(id, operator.map((m): MeasurementIn => ({ metric: m.metric, sample_no: m.sample_no, nominal: m.nominal, measured: Number(vals[key(m)]) }))),
    onSuccess: refresh,
  })
  const doVoid = useMutation({ mutationFn: () => mcapApi.voidTest(id, reason.trim()), onSuccess: () => { setVoiding(false); setReason(''); refresh() } })

  if (q.isLoading) return <div className="p-4 text-base">Loading...</div>
  if (q.isError || !q.data) return <div className="p-4 text-base text-red-600">Test not found.</div>
  const t = q.data
  const needQc = t.qc_status === 'PENDING' && !t.voided
  const ownTest = user != null && t.operator_uid != null && t.operator_uid === user.id // QC must be someone else
  const deltas = doQc.data?.deltas

  return (
    <div className="mx-auto max-w-md p-4 space-y-4">
      <div>
        <h1 className="text-xl font-semibold font-mono">{t.code}</h1>
        <div className="text-base text-gray-600"><Link className="underline text-blue-600" to={`/machine-capability/machines/${t.machine.id}`}>{t.machine.code}</Link> · {t.technology} · {t.level} · {t.thick_mm} mm</div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-base">
        <ResultPill result={t.effective_result} />
        <span className="text-gray-600">QC: {t.qc_status}</span>
        {t.voided && <span className="rounded bg-gray-200 px-2 py-0.5 text-sm">VOID</span>}
        {t.suspect && <span className="rounded bg-amber-100 px-2 py-0.5 text-sm text-amber-900">Suspect: {t.suspect}</span>}
      </div>
      {t.voided && t.void_reason && <div className="text-base text-gray-600">Void reason: {t.void_reason}</div>}

      <section>
        <h2 className="font-semibold text-base mb-1">Operator readings</h2>
        <table className="w-full text-base"><tbody>
          {operator.map(m => <tr key={m.id}><td>{m.metric} #{m.sample_no}</td><td>{m.nominal != null ? `nom ${m.nominal}` : ''}</td><td className="text-right">{m.measured}</td><td className="text-right"><ResultPill result={m.verdict} /></td></tr>)}
        </tbody></table>
      </section>
      {qcRows.length > 0 && (
        <section>
          <h2 className="font-semibold text-base mb-1">QC readings</h2>
          <table className="w-full text-base"><tbody>
            {qcRows.map(m => <tr key={m.id}><td>{m.metric} #{m.sample_no}</td><td className="text-right">{m.measured}</td><td className="text-right"><ResultPill result={m.verdict} /></td></tr>)}
          </tbody></table>
        </section>
      )}
      {deltas && <div className="text-sm text-gray-600">Differences from the operator: {deltas.map(d => `${d.metric} #${d.sample_no}: ${d.delta}`).join(', ')}</div>}

      {needQc && canQc && !ownTest && (
        <section className="space-y-2" aria-label="QC re-measure">
          <h2 className="font-semibold text-base">QC re-measure</h2>
          {operator.map(m => (
            <label key={m.id} className="flex items-center gap-2 text-base">
              <span className="w-32">{m.metric} #{m.sample_no}</span>
              <input aria-label={`QC ${m.metric} #${m.sample_no}`} type="number" inputMode="decimal" className="flex-1 rounded border px-2 py-3 text-base" value={vals[key(m)] ?? ''} onChange={e => setVals({ ...vals, [key(m)]: e.target.value })} />
            </label>
          ))}
          {doQc.isError && <div role="alert" className="text-base text-red-600">{capabilityErrorText(doQc.error)}</div>}
          <button type="button" className="w-full rounded bg-blue-600 py-4 text-lg font-semibold text-white disabled:opacity-40" disabled={!complete || doQc.isPending} onClick={() => doQc.mutate()}>Submit QC</button>
        </section>
      )}
      {needQc && ownTest && <div className="text-base text-amber-800">You recorded this test. Someone else must re-measure it for QC.</div>}
      {needQc && !canQc && !ownTest && <div className="text-base text-amber-800">Waiting for QC to re-measure this piece.</div>}

      {canVoid && !t.voided && (
        voiding ? (
          <section className="space-y-2">
            <textarea aria-label="Void reason" rows={2} maxLength={200} className="w-full rounded border p-2 text-base" value={reason} onChange={e => setReason(e.target.value)} />
            {doVoid.isError && <div role="alert" className="text-base text-red-600">{capabilityErrorText(doVoid.error)}</div>}
            <div className="flex gap-2">
              <button type="button" className="flex-1 rounded border py-3 text-base" onClick={() => setVoiding(false)}>Cancel</button>
              <button type="button" className="flex-1 rounded bg-red-600 py-3 text-base font-semibold text-white disabled:opacity-40" disabled={reason.trim().length < 5 || doVoid.isPending} onClick={() => doVoid.mutate()}>Void test</button>
            </div>
            <div className="text-sm text-gray-500">At least 5 characters. A voided test is kept, and a new test replaces it.</div>
          </section>
        ) : <button type="button" className="w-full rounded border py-3 text-base text-red-700" onClick={() => setVoiding(true)}>Void this test</button>
      )}
      {t.label && <img src={t.label.qr} alt={`QR ${t.code}`} style={{ width: 120, height: 120 }} />}
    </div>
  )
}
