import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ppStockApi, TRANSFER_TARGET_KIND, type PpLocation, type StockItemType } from '../../api/pp-stock'
import { apiErrorText } from './kitLabels'

export interface TransferItem { type: StockItemType; id: number; code: string; location: string | null; qty?: number }

// Mirrors the server rules (stock.service.ts transfer): a target must be chosen, active, of the right kind, not the current place.
export function transferError(item: TransferItem, to: string, locations: PpLocation[]): string | null {
  if (!to) return 'Pick a target location'
  if (to === item.location) return `Already at ${to}`
  const loc = locations.find(l => l.code === to)
  if (!loc) return 'Unknown location'
  if (!loc.active) return `${to} is deactivated`
  if (loc.kind !== TRANSFER_TARGET_KIND[item.type]) return `A ${item.type.toLowerCase()} can only go to a ${TRANSFER_TARGET_KIND[item.type]} location`
  return null
}

interface Props { item: TransferItem; onClose: () => void }

// Moves one plate / whole tag / BU piece to another location of the same kind. Tags move whole (partial transfer not supported).
export function TransferDialog({ item, onClose }: Props) {
  const qc = useQueryClient()
  const [to, setTo] = useState('')
  const kind = TRANSFER_TARGET_KIND[item.type]
  const locs = useQuery({ queryKey: ['pp-locations', kind, 'active'], queryFn: () => ppStockApi.listLocations({ kind, active: true }) })
  const options = (locs.data ?? []).filter(l => l.code !== item.location)
  const err = to ? transferError(item, to, locs.data ?? []) : null

  const move = useMutation({
    mutationFn: () => ppStockApi.transfer({ item_type: item.type, item_id: item.id, to_location: to }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['pp-stock'] })
      qc.invalidateQueries({ queryKey: ['pp-moves'] })
      qc.invalidateQueries({ queryKey: ['pp-kits'] })
      onClose()
    },
  })

  return (
    <div className="fixed inset-0 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.4)', zIndex: 50 }} role="dialog" aria-label={`Transfer ${item.code}`}>
      <div className="bg-white rounded-md p-5" style={{ width: 400 }}>
        <h2 className="text-base font-semibold">Transfer <span className="font-mono">{item.code}</span></h2>
        <div className="mt-3 space-y-3 text-sm">
          <div className="text-gray-600">From <span className="font-mono">{item.location ?? '-'}</span>{item.type === 'TAG' && item.qty != null ? ` · all ${item.qty} piece(s)` : ''}</div>
          <label className="block">
            <span className="block mb-1">To location</span>
            <select className="w-full rounded border px-2 py-2" value={to} onChange={e => setTo(e.target.value)}>
              <option value="">Select...</option>
              {options.map(l => <option key={l.id} value={l.code}>{l.code} - {l.name}</option>)}
            </select>
          </label>
          {err && <div role="alert" className="text-xs text-red-600">{err}</div>}
          {move.isError && <div role="alert" className="rounded border border-red-300 bg-red-50 p-2 text-red-700">{apiErrorText(move.error, 'Could not transfer.')}</div>}
          <div className="flex justify-end gap-2">
            <button type="button" className="rounded border px-3 py-1.5" onClick={onClose}>Cancel</button>
            <button type="button" className="rounded bg-blue-600 px-3 py-1.5 font-semibold text-white disabled:opacity-40" disabled={!to || !!err || move.isPending} onClick={() => move.mutate()}>
              {move.isPending ? 'Moving...' : 'Transfer'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
