import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ppTraceApi, type GateShortage, type KitGateConflict, type KitGateRelease } from '../../api/pp-trace'

export const OVERRIDE_MIN = 10
export const OVERRIDE_MAX = 500

export function overrideReasonError(reason: string): string | null {
  const n = reason.trim().length
  if (n < OVERRIDE_MIN) return `Reason must be at least ${OVERRIDE_MIN} characters (${n} now)`
  if (n > OVERRIDE_MAX) return `Reason must be at most ${OVERRIDE_MAX} characters`
  return null
}

function Shortages({ rows }: { rows: GateShortage[] }) {
  return (
    <table className="mt-2 w-full text-xs border bg-white">
      <thead className="text-left text-gray-500"><tr><th className="px-2 py-1">Assembly mark</th><th className="px-2 py-1">Needed</th><th className="px-2 py-1">Kit issued</th><th className="px-2 py-1">Already released</th></tr></thead>
      <tbody>{rows.map(s => <tr key={s.assembly_mark} className="border-t"><td className="px-2 py-1 font-mono">{s.assembly_mark}</td><td className="px-2 py-1">{s.need}</td><td className="px-2 py-1">{s.issued}</td><td className="px-2 py-1">{s.released}</td></tr>)}</tbody>
    </table>
  )
}

interface Props {
  woId: number
  /** preview is only meaningful before release */
  previewEnabled: boolean
  /** 409 KIT_GATE body from a refused release */
  conflict: KitGateConflict | null
  /** kit_gate block of a successful release (WARN or an overridden BLOCK shows its shortages) */
  released: KitGateRelease | null
  onOverride: (reason: string) => void
  overriding?: boolean
}

// Kit gate on a work order: preview before release, shortages when release is refused (BLOCK), WARN note after release.
// The override form shows only when the server says can_override (part-production:delete).
export function KitGatePanel({ woId, previewEnabled, conflict, released, onOverride, overriding }: Props) {
  const [reason, setReason] = useState('')
  const preview = useQuery({ queryKey: ['pp-gate', woId], queryFn: () => ppTraceApi.gatePreview(woId), enabled: previewEnabled })
  const p = preview.data

  if (released && (released.result === 'WARN' || released.overridden)) {
    return (
      <div role="status" className="border-b border-amber-300 bg-amber-50 px-6 py-3 text-sm text-amber-900">
        <div className="font-semibold">{released.overridden ? 'Released with kit gate override' : 'Released with a kit warning'}</div>
        <div>Kit for these marks was not fully issued when this work order was released.{released.override_reason ? ` Reason: ${released.override_reason}` : ''}</div>
        <Shortages rows={released.shortages} />
      </div>
    )
  }
  if (conflict) {
    const err = overrideReasonError(reason)
    return (
      <div role="alert" className="border-b border-red-300 bg-red-50 px-6 py-3 text-sm text-red-900">
        <div className="font-semibold">Release blocked: kit not issued</div>
        <div>{conflict.message}</div>
        <Shortages rows={conflict.shortages} />
        {conflict.can_override && (
          <form className="mt-3 space-y-2" aria-label="Override kit gate" onSubmit={e => { e.preventDefault(); if (!err) onOverride(reason.trim()) }}>
            <label className="block">
              <span className="block text-xs">Override reason ({OVERRIDE_MIN}-{OVERRIDE_MAX} characters, recorded in the history)</span>
              <textarea className="w-full rounded border px-2 py-1 text-sm" rows={2} value={reason} onChange={e => setReason(e.target.value)} />
            </label>
            {reason !== '' && err && <div className="text-xs text-red-700">{err}</div>}
            <button type="submit" className="rounded bg-red-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40" disabled={!!err || overriding}>{overriding ? 'Releasing...' : 'Release anyway'}</button>
          </form>
        )}
      </div>
    )
  }
  if (!previewEnabled || !p || p.mode === 'OFF' || p.result === 'OFF') return null
  const tone = p.result === 'PASS' ? 'border-green-300 bg-green-50 text-green-900' : p.result === 'WARN' ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-red-300 bg-red-50 text-red-900'
  return (
    <div role="status" className={`border-b px-6 py-3 text-sm ${tone}`}>
      <div className="font-semibold">Kit gate ({p.mode}){p.stage ? ` · ${p.stage}` : ''}: {p.result === 'PASS' ? 'kit issued' : p.result === 'WARN' ? 'kit missing, release will warn' : 'kit missing, release will be refused'}</div>
      {p.shortages.length > 0 && <Shortages rows={p.shortages} />}
    </div>
  )
}
