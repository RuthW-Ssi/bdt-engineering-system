import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ppStockApi, LOCATION_KINDS, MOVE_REASONS, type LocationKind, type LocationCount, type MoveReason, type StockItemType } from '../api/pp-stock'
import { usePermission } from '../hooks/usePermission'
import { TransferDialog, type TransferItem } from '../components/partProduction/TransferDialog'
import { apiErrorText } from '../components/partProduction/kitLabels'

type Tab = 'Plates' | 'Parts' | 'BU' | 'Moves' | 'Locations'
const TABS: Tab[] = ['Plates', 'Parts', 'BU', 'Moves', 'Locations']

function Counts({ rows }: { rows: LocationCount[] }) {
  return (
    <div className="flex flex-wrap gap-2 text-xs">
      {rows.map(r => <span key={r.location ?? '-'} className="rounded border px-2 py-1"><span className="font-mono">{r.location ?? 'no location'}</span>: {r.count}</span>)}
    </div>
  )
}

const th = 'px-3 py-1'
const THEAD = 'bg-gray-50 text-left text-xs text-gray-500'

export function StockLocations() {
  const [tab, setTab] = useState<Tab>('Plates')
  const [location, setLocation] = useState('')
  const [moving, setMoving] = useState<TransferItem | null>(null)
  const canMove = usePermission('part-production', 'update')
  const allLocs = useQuery({ queryKey: ['pp-locations', 'all'], queryFn: () => ppStockApi.listLocations() })
  const kind: StockItemType | undefined = tab === 'Plates' ? 'PLATE' : tab === 'Parts' ? 'TAG' : tab === 'BU' ? 'BU' : undefined
  const stock = useQuery({
    queryKey: ['pp-stock', kind, location],
    queryFn: () => ppStockApi.stock({ kind, location: location || undefined }),
    enabled: kind !== undefined,
  })
  const move = (t: StockItemType, id: number, code: string, loc: string | null, qty?: number) => canMove && (
    <button type="button" className="rounded border px-2 py-0.5 text-xs" aria-label={`Transfer ${code}`} onClick={() => setMoving({ type: t, id, code, location: loc, qty })}>Transfer</button>
  )

  return (
    <div className="p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold">Stock &amp; Locations</h1>
        <p className="text-sm text-gray-600">What is where: plates, sorted parts and finished BU pieces, with the full move history.</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div role="tablist" className="flex gap-1">
          {TABS.map(t => <button key={t} role="tab" aria-selected={tab === t} className={`rounded px-3 py-1.5 text-sm ${tab === t ? 'bg-blue-600 text-white' : 'border'}`} onClick={() => setTab(t)}>{t}</button>)}
        </div>
        {kind && (
          <label className="text-sm">
            <span className="block text-xs text-gray-500">Location</span>
            <select className="border rounded px-2 py-1" value={location} onChange={e => setLocation(e.target.value)}>
              <option value="">All locations</option>
              {(allLocs.data ?? []).map(l => <option key={l.id} value={l.code}>{l.code}</option>)}
            </select>
          </label>
        )}
      </div>

      {kind && stock.isLoading && <div className="text-sm text-gray-500">Loading...</div>}
      {kind && stock.isError && <div className="text-sm text-red-600">Could not load stock.</div>}

      {tab === 'Plates' && stock.data?.plates && (
        <section className="space-y-2">
          <div className="text-sm">{stock.data.plates.total} plate(s)</div>
          <Counts rows={stock.data.plates.by_location} />
          <table className="w-full text-sm border">
            <thead className={THEAD}><tr><th className={th}>Plate</th><th className={th}>Grade</th><th className={th}>Size (mm)</th><th className={th}>Heat</th><th className={th}>Status</th><th className={th}>Location</th><th className={th} /></tr></thead>
            <tbody>
              {stock.data.plates.items.length === 0 && <tr><td colSpan={7} className="px-3 py-3 text-center text-gray-500">No plates.</td></tr>}
              {stock.data.plates.items.map(p => (
                <tr key={p.id} className="border-t">
                  <td className="px-3 py-1 font-mono">{p.code}</td><td className={th}>{p.grade}</td>
                  <td className={th}>{p.thick_mm} x {p.width_mm} x {p.length_mm}</td>
                  <td className={th}>{p.heat_no ? <Link className="text-blue-600 underline" to={`/part-production/trace?heat_no=${encodeURIComponent(p.heat_no)}`}>{p.heat_no}</Link> : '-'}</td>
                  <td className={th}>{p.status}</td><td className={`${th} font-mono`}>{p.location}</td>
                  <td className={th}>{p.status === 'AVAILABLE' && move('PLATE', p.id, p.code, p.location)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {tab === 'Parts' && stock.data?.tags && (
        <section className="space-y-2">
          <div className="text-sm">{stock.data.tags.total} tag(s) · {stock.data.tags.pieces} piece(s) on hand</div>
          <Counts rows={stock.data.tags.by_location} />
          <table className="w-full text-sm border">
            <thead className={THEAD}><tr><th className={th}>Part</th><th className={th}>Tag</th><th className={th}>CO</th><th className={th}>Project</th><th className={th}>On hand</th><th className={th}>Location</th><th className={th} /></tr></thead>
            <tbody>
              {stock.data.tags.items.length === 0 && <tr><td colSpan={7} className="px-3 py-3 text-center text-gray-500">No sorted parts on hand.</td></tr>}
              {stock.data.tags.items.map(t => (
                <tr key={t.tag_id} className="border-t">
                  <td className="px-3 py-1 font-mono">{t.part_mark}</td>
                  <td className={th}><Link className="text-blue-600 underline" to={`/part-production/tags/${t.tag_id}`}>#{t.tag_id}</Link></td>
                  <td className={`${th} font-mono`}>{t.co_code}</td><td className={th}>{t.project_code ?? '-'}</td>
                  <td className={th}>{t.on_hand} <span className="text-xs text-gray-500">({t.qty_sorted} sorted, {t.qty_issued} issued)</span></td>
                  <td className={`${th} font-mono`}>{t.kit_location ?? '-'}</td>
                  <td className={th}>{move('TAG', t.tag_id, `tag #${t.tag_id}`, t.kit_location, t.on_hand)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {tab === 'BU' && stock.data?.bu && (
        <section className="space-y-2">
          <div className="text-sm">{stock.data.bu.total} BU piece(s) in stock</div>
          <Counts rows={stock.data.bu.by_location} />
          <table className="w-full text-sm border">
            <thead className={THEAD}><tr><th className={th}>Piece</th><th className={th}>Assembly</th><th className={th}>Done</th><th className={th}>Location</th><th className={th} /></tr></thead>
            <tbody>
              {stock.data.bu.items.length === 0 && <tr><td colSpan={5} className="px-3 py-3 text-center text-gray-500">No BU pieces in stock.</td></tr>}
              {stock.data.bu.items.map(b => (
                <tr key={b.id} className="border-t">
                  <td className="px-3 py-1"><Link className="font-mono text-blue-600 underline" to={`/part-production/bu/${b.id}`}>{b.code}</Link></td>
                  <td className={`${th} font-mono`}>{b.assembly_mark}</td><td className={th}>{b.done_at ? new Date(b.done_at).toLocaleString() : '-'}</td>
                  <td className={`${th} font-mono`}>{b.location}</td><td className={th}>{move('BU', b.id, b.code, b.location)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {tab === 'Moves' && <MovesTab locations={(allLocs.data ?? []).map(l => l.code)} />}
      {tab === 'Locations' && <LocationsTab />}
      {moving && <TransferDialog item={moving} onClose={() => setMoving(null)} />}
    </div>
  )
}

function MovesTab({ locations }: { locations: string[] }) {
  const [itemType, setItemType] = useState<StockItemType | ''>('')
  const [reason, setReason] = useState<MoveReason | ''>('')
  const [location, setLocation] = useState('')
  const [page, setPage] = useState(1)
  const q = useQuery({
    queryKey: ['pp-moves', itemType, reason, location, page],
    queryFn: () => ppStockApi.moves({ item_type: itemType || undefined, reason: reason || undefined, location: location || undefined, page }),
  })
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.page_size)) : 1
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1) }
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap gap-3 text-sm">
        <select aria-label="Item type" className="border rounded px-2 py-1" value={itemType} onChange={e => reset(setItemType)(e.target.value as StockItemType | '')}>
          <option value="">All items</option><option value="PLATE">Plates</option><option value="TAG">Parts</option><option value="BU">BU</option>
        </select>
        <select aria-label="Reason" className="border rounded px-2 py-1" value={reason} onChange={e => reset(setReason)(e.target.value as MoveReason | '')}>
          <option value="">All reasons</option>{MOVE_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
        </select>
        <select aria-label="Move location" className="border rounded px-2 py-1" value={location} onChange={e => reset(setLocation)(e.target.value)}>
          <option value="">All locations</option>{locations.map(l => <option key={l} value={l}>{l}</option>)}
        </select>
      </div>
      {q.isError && <div className="text-sm text-red-600">Could not load moves.</div>}
      <table className="w-full text-sm border">
        <thead className={THEAD}><tr><th className={th}>When</th><th className={th}>Item</th><th className={th}>Qty</th><th className={th}>From</th><th className={th}>To</th><th className={th}>Reason</th><th className={th}>By</th></tr></thead>
        <tbody>
          {q.data?.items.length === 0 && <tr><td colSpan={7} className="px-3 py-3 text-center text-gray-500">No moves.</td></tr>}
          {q.data?.items.map(m => (
            <tr key={m.id} className="border-t">
              <td className={th}>{new Date(m.move_at).toLocaleString()}</td>
              <td className={`${th} font-mono`}>{m.item_code ?? `${m.item_type} #${m.item_id}`}</td><td className={th}>{m.qty}</td>
              <td className={`${th} font-mono`}>{m.from_location ?? '-'}</td><td className={`${th} font-mono`}>{m.to_location ?? '-'}</td>
              <td className={th}>{m.reason}</td><td className={th}>{m.move_user?.name ?? '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex items-center gap-2 text-sm">
        <button type="button" className="rounded border px-2 py-1 disabled:opacity-40" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page} of {pages}{q.data ? ` · ${q.data.total} move(s)` : ''}</span>
        <button type="button" className="rounded border px-2 py-1 disabled:opacity-40" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button>
      </div>
    </section>
  )
}

function LocationsTab() {
  const qc = useQueryClient()
  const canCreate = usePermission('part-production', 'create')
  const canEdit = usePermission('part-production', 'update')
  const [code, setCode] = useState('')
  const [name, setName] = useState('')
  const [kind, setKind] = useState<LocationKind>('KIT')
  const locs = useQuery({ queryKey: ['pp-locations', 'all'], queryFn: () => ppStockApi.listLocations() })
  const refresh = () => qc.invalidateQueries({ queryKey: ['pp-locations'] })
  const create = useMutation({ mutationFn: () => ppStockApi.createLocation({ code: code.trim(), name: name.trim(), kind }), onSuccess: () => { setCode(''); setName(''); refresh() } })
  const toggle = useMutation({ mutationFn: (v: { id: number; active: boolean }) => ppStockApi.updateLocation(v.id, { active: v.active }), onSuccess: refresh })
  const error = create.error ?? toggle.error
  return (
    <section className="space-y-3">
      {canCreate && (
        <form className="flex flex-wrap items-end gap-2 text-sm" onSubmit={e => { e.preventDefault(); create.mutate() }}>
          <label><span className="block text-xs text-gray-500">Code</span><input className="border rounded px-2 py-1" value={code} onChange={e => setCode(e.target.value)} placeholder="KIT/Bay-2" /></label>
          <label><span className="block text-xs text-gray-500">Name</span><input className="border rounded px-2 py-1" value={name} onChange={e => setName(e.target.value)} /></label>
          <label><span className="block text-xs text-gray-500">Kind</span>
            <select className="border rounded px-2 py-1" value={kind} onChange={e => setKind(e.target.value as LocationKind)}>{LOCATION_KINDS.map(k => <option key={k} value={k}>{k}</option>)}</select>
          </label>
          <button type="submit" className="rounded bg-blue-600 px-3 py-1.5 font-semibold text-white disabled:opacity-40" disabled={!code.trim() || !name.trim() || create.isPending}>Add location</button>
        </form>
      )}
      {error && <div role="alert" className="rounded border border-red-300 bg-red-50 p-2 text-sm text-red-700">{apiErrorText(error, 'Could not save the location.')}</div>}
      <table className="w-full text-sm border">
        <thead className={THEAD}><tr><th className={th}>Code</th><th className={th}>Name</th><th className={th}>Kind</th><th className={th}>Default</th><th className={th}>Active</th></tr></thead>
        <tbody>
          {(locs.data ?? []).map(l => (
            <tr key={l.id} className="border-t">
              <td className={`${th} font-mono`}>{l.code}</td><td className={th}>{l.name}</td><td className={th}>{l.kind}</td><td className={th}>{l.is_default ? 'Yes' : ''}</td>
              <td className={th}>
                {l.active ? 'Active' : 'Deactivated'}
                {canEdit && !l.is_default && <button type="button" className="ml-2 rounded border px-2 py-0.5 text-xs" onClick={() => toggle.mutate({ id: l.id, active: !l.active })}>{l.active ? 'Deactivate' : 'Activate'}</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
