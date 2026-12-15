import { useState } from 'react'
import { Loader2, X } from 'lucide-react'
import type { ManualPartInput, ManualPartPrefillDto } from '../../api/dispatches'
import { MANUAL_LENGTH_REQUIRED, editOf, errorsOf, inputOf, type ManualEdit } from '../../lib/bom/manualParts'

// Enter parts manually (2026-12-10, wiki features/bom-manual-parts-plan): parts the Assembly Part List names but the Part List lacks.
// Prefilled from the Assembly Part List; the user checks and edits. A part with an NC file takes qty / grade / length from it.
interface Props {
  rows: ManualPartPrefillDto[]
  isBusy: boolean
  onCancel: () => void
  onContinue: (rows: ManualPartInput[]) => void
}

const input = 'h-8 w-full rounded border border-chrome-100 bg-white px-2 text-[13px] text-chrome-900 focus:border-steel-600 focus:outline-none disabled:bg-chrome-50 disabled:text-chrome-600'
const th = 'sticky top-0 bg-chrome-50 px-2 py-2 text-left text-[11px] font-semibold text-chrome-400'

export function ManualPartsDialog({ rows, isBusy, onCancel, onContinue }: Props) {
  const [edits, setEdits] = useState<Record<string, ManualEdit>>(() => Object.fromEntries(rows.map(r => [r.part_mark, editOf(r)])))
  const separate = rows.some(r => r.slot != null)
  const errors = Object.fromEntries(rows.map(r => [r.part_mark, errorsOf(edits[r.part_mark] ?? editOf(r), r)]))
  const valid = rows.every(r => Object.keys(errors[r.part_mark]).length === 0)
  const set = (mark: string, k: keyof ManualEdit, v: string) => setEdits(prev => ({ ...prev, [mark]: { ...prev[mark], [k]: v } }))

  return (
    <div role="dialog" aria-label="Enter parts manually" className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40">
      <div className="flex max-h-[90vh] w-[min(1100px,96vw)] flex-col rounded-xl bg-white shadow-modal">
        <div className="flex items-start justify-between gap-3 border-b border-chrome-100 px-5 py-4">
          <div>
            <div className="text-base font-bold text-chrome-900">{`Enter ${rows.length} part${rows.length === 1 ? '' : 's'} manually`}</div>
            <div className="mt-1 text-[13px] text-chrome-600">These parts are in the Assembly Part List but not in the Part List. Check the values taken from the Assembly Part List and fill in the rest.</div>
          </div>
          <button type="button" onClick={onCancel} disabled={isBusy} aria-label="Close" className="flex text-chrome-400 hover:text-chrome-600 disabled:opacity-40"><X size={16} /></button>
        </div>
        <div className="overflow-auto px-5 py-3">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr>
                <th className={th}>Part mark</th>
                {separate && <th className={th}>Slot</th>}
                <th className={th}>Used by</th>
                <th className={th}>NC</th>
                <th className={th}>Profile *</th>
                <th className={th}>Grade</th>
                <th className={th}>Length (mm){MANUAL_LENGTH_REQUIRED ? ' *' : ''}</th>
                <th className={th}>Weight/pc (kg) *</th>
                <th className={th}>Total qty *</th>
                <th className={th}>Description</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const e = edits[r.part_mark] ?? editOf(r)
                const err = errors[r.part_mark]
                const nc = r.nc_file != null
                const cell = (k: keyof ManualEdit, label: string, fromNc = false, inputMode?: 'decimal' | 'numeric') => (
                  <td className="px-2 py-1.5 align-top">
                    <input aria-label={`${label} ${r.part_mark}`} className={input} value={e[k]} disabled={fromNc || isBusy} inputMode={inputMode}
                      onChange={ev => set(r.part_mark, k, ev.target.value)} />
                    {fromNc && <div className="text-[11px] text-chrome-400">from NC</div>}
                    {err[k] && <div role="alert" className="text-[11px] text-ssi-600">{err[k]}</div>}
                    {k === 'length' && !fromNc && !MANUAL_LENGTH_REQUIRED && e.length.trim() === '' && <div className="text-[11px] text-molten-600">Length empty</div>}
                  </td>
                )
                return (
                  <tr key={r.part_mark} className="border-t border-chrome-100">
                    <td className="px-2 py-1.5 align-top font-mono font-semibold text-chrome-900">
                      {r.part_mark}
                      {r.conflicts.length > 0 && (
                        <div className="mt-1 rounded-md bg-molten-50 px-2 py-1 font-sans text-[11px] font-normal text-molten-600">
                          {`Assembly Part List rows disagree — first value used. ${r.conflicts.join('; ')}`}
                        </div>
                      )}
                    </td>
                    {separate && <td className="px-2 py-1.5 align-top text-chrome-600">{r.slot === 'MAIN' ? 'Main' : r.slot === 'ACC' ? 'Acc' : '—'}</td>}
                    <td className="px-2 py-1.5 align-top text-[12px] text-chrome-600">{r.used_by.join(', ')}</td>
                    <td className="px-2 py-1.5 align-top font-mono text-[12px] text-chrome-600">{nc ? r.nc_file : '—'}</td>
                    {cell('profile', 'Profile')}
                    {cell('grade', 'Grade', nc)}
                    {cell('length', 'Length', nc, 'decimal')}
                    {cell('weight', 'Weight', false, 'decimal')}
                    {cell('qty', 'Qty', nc, 'numeric')}
                    {cell('description', 'Description')}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <div className="flex justify-end gap-2 border-t border-chrome-100 px-5 py-3.5">
          <button type="button" onClick={onCancel} disabled={isBusy} className="rounded-md border border-chrome-100 bg-white px-4 py-1.5 text-[13px] text-chrome-600 hover:bg-chrome-50 disabled:opacity-40">Cancel upload</button>
          <button type="button" disabled={!valid || isBusy} onClick={() => onContinue(rows.map(r => inputOf(edits[r.part_mark] ?? editOf(r), r)))}
            className="inline-flex h-9 items-center gap-1.5 rounded-md bg-steel-600 px-5 text-[13px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40">
            {isBusy && <Loader2 size={14} className="animate-spin" />}Continue
          </button>
        </div>
      </div>
    </div>
  )
}
