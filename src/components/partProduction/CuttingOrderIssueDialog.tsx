import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { getCuttingOrderMachines, issueCuttingOrder, type IssueBody } from '../../api/pp-cutting-orders'
import type { CapabilityBlock, Verdict } from '../../api/machine-capability'
import { getErrorMessage } from '../../lib/getErrorMessage'
import { asCapabilityBlock, isValidCapabilityReason, CAPABILITY_REASON_MIN } from '../machineCapability/capabilityRules'

const VERDICT_TEXT: Record<Verdict, { text: string; color: string }> = {
  OK: { text: 'OK', color: '#1E7B34' }, WARN: { text: 'Warning', color: '#B26A00' }, BLOCK: { text: 'Blocked', color: '#C8202A' },
}
const btn = (primary = false) => ({ height: 34, padding: '0 14px', fontSize: 13, fontWeight: 600, borderRadius: 4, cursor: 'pointer', color: primary ? '#fff' : '#1F1F1F', background: primary ? '#C8202A' : '#fff', border: primary ? 'none' : '1px solid #C2C2C2' }) as const

export function CuttingOrderIssueDialog({ coId, onClose, onIssued }: { coId: number; onClose: () => void; onIssued: () => void }) {
  const machines = useQuery({ queryKey: ['pp-co', 'machines', coId], queryFn: () => getCuttingOrderMachines(coId) })
  const [machineId, setMachineId] = useState('')
  const [block, setBlock] = useState<CapabilityBlock | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const issue = useMutation({
    mutationFn: (body: IssueBody) => issueCuttingOrder(coId, body),
    onSuccess: onIssued,
    onError: e => {
      const b = asCapabilityBlock(e)
      if (b) { setBlock(b); setError(null) } else setError(getErrorMessage(e, 'Failed to issue'))
    },
  })

  const d = machines.data
  const required = d?.machine_required ?? false
  const picked = d?.items.find(m => String(m.machine_id) === machineId)
  const overriding = !!block && block.can_override
  const reasonOk = isValidCapabilityReason(reason)
  const canSubmit = !machines.isLoading && !issue.isPending && (!required || !!machineId) && (!block || (overriding && reasonOk))

  function submit() {
    setError(null)
    issue.mutate({
      ...(machineId ? { machine_id: Number(machineId) } : {}),
      ...(overriding ? { capability_override_reason: reason.trim() } : {}),
    })
  }

  return (
    <div className="fixed inset-0 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.4)', zIndex: 50 }} role="dialog" aria-label="Issue plate">
      <div className="bg-white rounded-md p-5" style={{ width: 480 }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 6 }}>Issue plate</h2>
        {machines.isLoading ? <p style={{ fontSize: 13 }}>Loading machines...</p> : (
          <>
            {d && d.items.length > 0 ? (
              <label style={{ display: 'block', fontSize: 13 }}>
                <span style={{ display: 'block', marginBottom: 4 }}>Cutting machine{required ? ' (required)' : ''}</span>
                <select aria-label="Cutting machine" value={machineId} onChange={e => { setMachineId(e.target.value); setBlock(null); setReason(''); setError(null) }} style={{ width: '100%', height: 32, border: '1px solid #C2C2C2', borderRadius: 4, padding: '0 8px' }}>
                  <option value="">{required ? 'Select machine' : 'No machine'}</option>
                  {d.items.map(m => <option key={m.machine_id} value={m.machine_id}>{m.code} {m.name} - {VERDICT_TEXT[m.verdict].text}</option>)}
                </select>
              </label>
            ) : <p style={{ fontSize: 13, color: '#616161' }}>No machine is under capability check for this plate. It will be issued as before.</p>}

            {picked && picked.reasons.length > 0 && !block && (
              <ul aria-label="Check reasons" style={{ marginTop: 8, fontSize: 12, color: VERDICT_TEXT[picked.verdict].color, paddingLeft: 16, listStyle: 'disc' }}>
                {picked.reasons.map(r => <li key={r.code + r.message}>{r.message}</li>)}
              </ul>
            )}

            {block && (
              <div role="alert" style={{ marginTop: 10, border: '1px solid #F2B8BC', background: '#FDE7E9', borderRadius: 4, padding: 10, fontSize: 13 }}>
                <div style={{ fontWeight: 600, color: '#C8202A' }}>This machine may not cut this plate</div>
                <ul style={{ paddingLeft: 16, listStyle: 'disc', marginTop: 4 }}>{block.reasons.map(r => <li key={r.code + r.message}>{r.message}</li>)}</ul>
              </div>
            )}
            {block && !block.can_override && <p style={{ fontSize: 13, color: '#616161', marginTop: 8 }}>Pick another machine, or ask someone with override permission to issue this plate.</p>}
            {overriding && (
              <div style={{ marginTop: 8 }}>
                <p style={{ fontSize: 13, color: '#616161', marginBottom: 4 }}>To override, give a reason (at least {CAPABILITY_REASON_MIN} characters). Every part from this plate then needs 100% QC.</p>
                <textarea aria-label="Override reason" value={reason} onChange={e => setReason(e.target.value)} rows={3} maxLength={200} style={{ width: '100%', border: '1px solid #C2C2C2', borderRadius: 4, fontSize: 13, padding: 6 }} />
              </div>
            )}
            {error && <div role="alert" style={{ color: '#C8202A', fontSize: 13, marginTop: 8 }}>{error}</div>}
          </>
        )}
        <div className="flex justify-end gap-2 mt-3">
          <button style={btn()} onClick={onClose}>Cancel</button>
          <button style={{ ...btn(true), opacity: canSubmit ? 1 : 0.5 }} disabled={!canSubmit} onClick={submit}>{overriding ? 'Issue with override' : 'Issue plate'}</button>
        </div>
      </div>
    </div>
  )
}
