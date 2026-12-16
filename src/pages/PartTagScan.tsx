import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ppKitsApi } from '../api/pp-kits'
import { usePermission } from '../hooks/usePermission'
import { defaultSortQty, sortQtyError } from '../components/partProduction/kitLabels'

function errorText(err: unknown): string {
  const data = (err as { response?: { data?: { message?: string | string[] } } })?.response?.data
  const msg = Array.isArray(data?.message) ? data?.message.join(', ') : data?.message
  return msg || 'Could not save. Try again.'
}

// Phone-friendly: reached by scanning the QR on a part label. The tag carries only its id; login is required.
export function PartTagScan() {
  const { id } = useParams()
  const tagId = Number(id)
  const qc = useQueryClient()
  const canSort = usePermission('part-production', 'update')
  const tag = useQuery({ queryKey: ['pp-tag', tagId], queryFn: () => ppKitsApi.getTag(tagId), enabled: Number.isInteger(tagId) && tagId > 0 })
  const [typed, setTyped] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  const save = useMutation({
    mutationFn: (n: number) => ppKitsApi.sortTag(tagId, n),
    onSuccess: () => { setSaved(true); qc.invalidateQueries({ queryKey: ['pp-tag', tagId] }); qc.invalidateQueries({ queryKey: ['pp-kits'] }) },
  })

  if (tag.isLoading) return <div className="p-4 text-base">Loading...</div>
  if (tag.isError || !tag.data) return <div className="p-4 text-base text-red-600">Tag not found.</div>
  const t = tag.data
  const notCut = t.co_status !== 'CUT'
  const value = typed ?? String(defaultSortQty(t.qty, t.qty_sorted))
  const n = Number(value)
  const err = value === '' ? 'Enter a number' : sortQtyError(n, t.qty)

  return (
    <div className="mx-auto max-w-md p-4 space-y-4">
      <h1 className="text-xl font-semibold font-mono">{t.part_mark}</h1>
      <dl className="grid grid-cols-2 gap-y-2 text-base">
        <dt className="text-gray-500">Project</dt><dd>{t.project_code ?? '-'}</dd>
        <dt className="text-gray-500">Cutting Order</dt><dd>{t.co_code ?? `CO-${String(t.co_id).padStart(6, '0')}`} ({t.co_status})</dd>
        <dt className="text-gray-500">Qty on tag</dt><dd>{t.qty}</dd>
        <dt className="text-gray-500">Sorted so far</dt><dd>{t.qty_sorted}</dd>
      </dl>

      {notCut && <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-base text-amber-900">The cutting order is not cut yet, so parts cannot be sorted.</div>}

      <label className="block text-base">
        <span className="block mb-1">Sorted qty</span>
        <input type="number" inputMode="numeric" min={0} max={t.qty} className="w-full rounded border px-3 py-3 text-xl" value={value} disabled={notCut || !canSort} onChange={e => { setTyped(e.target.value); setSaved(false) }} />
      </label>
      {!notCut && err && <div className="text-sm text-red-600">{err}</div>}
      {save.isError && <div role="alert" className="text-base text-red-600">{errorText(save.error)}</div>}
      {saved && <div className="text-base text-green-700">Saved.</div>}

      <button type="button" className="w-full rounded bg-blue-600 py-4 text-lg font-semibold text-white disabled:opacity-40" disabled={notCut || !canSort || !!err || save.isPending} onClick={() => save.mutate(n)}>
        {save.isPending ? 'Saving...' : 'Confirm sorted'}
      </button>
      {!canSort && <div className="text-sm text-gray-500">You do not have permission to confirm sorting.</div>}
    </div>
  )
}
