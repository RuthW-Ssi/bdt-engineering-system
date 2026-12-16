import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ppKitsApi, type KitIssueResult, type Stage, type StageKitSummary } from '../../api/pp-kits'
import { StageBadge } from './KitStatusBadge'
import { STAGE_LABEL, apiErrorText, defaultIssueSets, issueSetsError, maxIssueSets, setsText } from './kitLabels'

interface Props {
  assemblyId: number
  mark: string
  stage: Stage
  kit: StageKitSummary
  onClose: () => void
}

// Issue whole sets of a kit. Opens at 1 set; tags are picked automatically (FIFO by cut time) and, for Kit-FIT,
// the oldest BU pieces in stock — so "Issue" -> "Issue 1 set" -> "Open labels" is three clicks. 409s are shown as is.
export function KitIssueDialog({ assemblyId, mark, stage, kit, onClose }: Props) {
  const qc = useQueryClient()
  const max = maxIssueSets(kit)
  const [sets, setSets] = useState(String(defaultIssueSets(max)))
  const [done, setDone] = useState<KitIssueResult | null>(null)
  const n = Number(sets)
  const err = sets === '' ? 'Enter a number of sets' : issueSetsError(n, max)

  const issue = useMutation({
    mutationFn: () => ppKitsApi.issue({ assembly_id: assemblyId, stage, sets: n }),
    onSuccess: r => {
      setDone(r)
      qc.invalidateQueries({ queryKey: ['pp-kits'] })
      qc.invalidateQueries({ queryKey: ['pp-kit', assemblyId] })
      qc.invalidateQueries({ queryKey: ['pp-buildup'] })
    },
  })

  return (
    <div className="fixed inset-0 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.4)', zIndex: 50 }} role="dialog" aria-label={`Issue ${STAGE_LABEL[stage]}`}>
      <div className="bg-white rounded-md p-5" style={{ width: 440, maxHeight: '90vh', overflowY: 'auto' }}>
        <h2 className="text-base font-semibold">Issue {STAGE_LABEL[stage]} · <span className="font-mono">{mark}</span></h2>
        {done ? (
          <div className="mt-3 space-y-3 text-sm">
            <div role="status" className="rounded border border-green-300 bg-green-50 p-3 text-green-900">
              Issued {done.sets} set(s) as <span className="font-mono">{done.code}</span>
              {done.bu_pieces_created.length > 0 && <> — {done.bu_pieces_created.length} BU piece(s) created</>}
              {done.bu_pieces_issued.length > 0 && <> — {done.bu_pieces_issued.length} BU piece(s) taken</>}.
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className="rounded border px-3 py-1.5" onClick={onClose}>Close</button>
              <Link className="rounded bg-blue-600 px-3 py-1.5 font-semibold text-white" to={`/part-production/kit-issues/${done.id}`}>Open labels</Link>
            </div>
          </div>
        ) : (
          <div className="mt-3 space-y-3 text-sm">
            <div className="flex items-center gap-2"><StageBadge status={kit.status} /><span className="text-gray-600">{setsText(kit)}</span></div>
            <p className="text-xs text-gray-500">
              Whole sets only. Pieces are taken from the sorted tags, oldest cut first
              {stage === 'FIT' && kit.bu_in_stock != null ? `; each set also takes one finished BU piece (${kit.bu_in_stock} in stock)` : ''}.
            </p>
            <label className="block">
              <span className="block mb-1">Sets to issue (max {max})</span>
              <input type="number" inputMode="numeric" min={1} max={max} className="w-full rounded border px-3 py-2 text-base" value={sets} disabled={max < 1} onChange={e => setSets(e.target.value)} autoFocus />
            </label>
            {err && max >= 1 && <div className="text-xs text-red-600">{err}</div>}
            {max < 1 && <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-900">No set is ready to issue yet.</div>}
            {!!kit.sets_qc_hold && (
              <div className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-900">
                {kit.sets_qc_hold} more set(s) are waiting for QC 100%: parts of a Cutting Order flagged QC 100% cannot be issued until QC presses 100% QC done.
              </div>
            )}
            {issue.isError && <div role="alert" className="rounded border border-red-300 bg-red-50 p-2 text-red-700">{apiErrorText(issue.error, 'Could not issue the kit.')}</div>}
            <div className="flex justify-end gap-2">
              <button type="button" className="rounded border px-3 py-1.5" onClick={onClose}>Cancel</button>
              <button type="button" className="rounded bg-blue-600 px-3 py-1.5 font-semibold text-white disabled:opacity-40" disabled={!!err || issue.isPending} onClick={() => issue.mutate()}>
                {issue.isPending ? 'Issuing...' : `Issue ${Number.isInteger(n) && n > 0 ? n : ''} set${n === 1 ? '' : 's'}`}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
