import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ppKitsApi } from '../api/pp-kits'
import { ppStockApi } from '../api/pp-stock'
import { usePermission } from '../hooks/usePermission'
import { apiErrorText, defaultSortQty, sortQtyError } from '../components/partProduction/kitLabels'


// Phone-friendly: reached by scanning the QR on a part label. The tag carries only its id; login is required.
export function PartTagScan() {
  const { id } = useParams()
  const tagId = Number(id)
  const qc = useQueryClient()
  const canSort = usePermission('part-production', 'update')
  const tag = useQuery({ queryKey: ['pp-tag', tagId], queryFn: () => ppKitsApi.getTag(tagId), enabled: Number.isInteger(tagId) && tagId > 0 })
  const [typed, setTyped] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [loc, setLoc] = useState<string | null>(null)
  const locations = useQuery({ queryKey: ['pp-locations', 'KIT'], queryFn: () => ppStockApi.listLocations({ kind: 'KIT', active: true }) })

  const save = useMutation({
    mutationFn: (v: { n: number; loc?: string }) => (v.loc ? ppKitsApi.sortTag(tagId, v.n, v.loc) : ppKitsApi.sortTag(tagId, v.n)),
    onSuccess: () => { setSaved(true); qc.invalidateQueries({ queryKey: ['pp-tag', tagId] }); qc.invalidateQueries({ queryKey: ['pp-kits'] }) },
  })

  if (tag.isLoading) return <div className="p-4 text-base">Loading...</div>
  if (tag.isError || !tag.data) return <div className="p-4 text-base text-red-600">Tag not found.</div>
  const t = tag.data
  const notCut = !t.can_sort
  const issued = t.qty_issued ?? 0
  const value = typed ?? String(Math.max(defaultSortQty(t.qty, t.qty_sorted), issued))
  const n = Number(value)
  const err = value === '' ? 'Enter a number' : sortQtyError(n, t.qty, issued)

  return (
    <div className="mx-auto max-w-md p-4 space-y-4">
      <h1 className="text-xl font-semibold font-mono">{t.mark ?? `Tag #${t.id}`}</h1>
      <dl className="grid grid-cols-2 gap-y-2 text-base">
        <dt className="text-gray-500">Project</dt><dd>{t.project_code ?? '-'}</dd>
        <dt className="text-gray-500">Cutting Order</dt><dd>{t.co.code} ({t.co.status})</dd>
        <dt className="text-gray-500">Nesting</dt><dd>{t.co.cuttingplan_number}</dd>
        <dt className="text-gray-500">Plate</dt><dd>{t.plate ? `${t.plate.code} ${t.plate.heat_no ?? t.plate.production_lot ?? ''}` : '-'}</dd>
        <dt className="text-gray-500">Qty on tag</dt><dd>{t.qty}</dd>
        <dt className="text-gray-500">Sorted so far</dt><dd>{t.qty_sorted}</dd>
        <dt className="text-gray-500">Issued to kits</dt><dd>{issued}</dd>
        <dt className="text-gray-500">Location</dt><dd>{t.kit_location ?? '-'}</dd>
      </dl>

      <section className="text-base">
        <h2 className="font-semibold">Goes to kit</h2>
        {t.kit.matched ? (
          <ul className="mt-1 space-y-1">
            {t.kit.assemblies.map(a => (
              <li key={a.assembly_id} className="flex justify-between"><span className="font-mono">{a.mark}</span><span className="text-gray-600">{a.zone.code} · sorted {a.sorted}/{a.demand}</span></li>
            ))}
          </ul>
        ) : <div className="text-amber-800">Not matched to a BOM kit: {t.kit.reason_text}</div>}
      </section>

      {t.co.qc_100 && (
        <div role="alert" className={`rounded border p-3 text-base font-semibold ${t.co.qc_100_done_at ? 'border-green-300 bg-green-50 text-green-800' : 'border-red-300 bg-red-50 text-red-800'}`}>
          {t.co.qc_100_done_at ? 'QC 100% done for this plate' : 'QC 100%: every part of this plate must be checked — cannot be issued to a kit until QC is done'}
        </div>
      )}

      {notCut && <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-base text-amber-900">The cutting order is not cut yet, so parts cannot be sorted.</div>}

      <label className="block text-base">
        <span className="block mb-1">Sorted qty</span>
        <input type="number" inputMode="numeric" min={0} max={t.qty} className="w-full rounded border px-3 py-3 text-xl" value={value} disabled={notCut || !canSort} onChange={e => { setTyped(e.target.value); setSaved(false) }} />
      </label>
      <label className="block text-base">
        <span className="block mb-1">Kit location</span>
        <select aria-label="Kit location" className="w-full rounded border px-3 py-3 text-base" value={loc ?? t.kit_location ?? ''} disabled={notCut || !canSort} onChange={e => { setLoc(e.target.value); setSaved(false) }}>
          <option value="">Default</option>
          {(locations.data ?? []).map(l => <option key={l.code} value={l.code}>{l.code} {l.name}</option>)}
        </select>
      </label>
      {!notCut && err && <div className="text-sm text-red-600">{err}</div>}
      {save.isError && <div role="alert" className="text-base text-red-600">{apiErrorText(save.error)}</div>}
      {saved && <div className="text-base text-green-700">Saved.</div>}

      <button type="button" className="w-full rounded bg-blue-600 py-4 text-lg font-semibold text-white disabled:opacity-40" disabled={notCut || !canSort || !!err || save.isPending} onClick={() => save.mutate({ n, loc: loc || undefined })}>
        {save.isPending ? 'Saving...' : 'Confirm sorted'}
      </button>
      {!canSort && <div className="text-sm text-gray-500">You do not have permission to confirm sorting.</div>}
    </div>
  )
}
