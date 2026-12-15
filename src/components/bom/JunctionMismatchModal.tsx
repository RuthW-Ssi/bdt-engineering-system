import type { PreviewJunctionsResult } from '../../api/dispatches'

// Can't upload (2026-12-10, wiki features/bom-manual-parts-plan): the Assembly Part List names assemblies or parts the other
// lists lack. No "Upload anyway". Assemblies: fix the files (Cancel only). Parts only: Cancel, or enter them by hand.
interface Props {
  mismatch: PreviewJunctionsResult
  onCancel: () => void
  onEnterManually: () => void
}

const MAX_DISPLAYED = 20

function MarkList({ label, marks }: { label: string; marks: string[] }) {
  if (marks.length === 0) return null
  const shown = marks.slice(0, MAX_DISPLAYED)
  const remaining = marks.length - shown.length
  return (
    <div className="mb-2">
      <div className="mb-1 text-[12px] font-semibold text-chrome-600">{label}</div>
      <div className="font-mono text-[12px] leading-relaxed text-chrome-900">
        {shown.join(', ')}
        {remaining > 0 && <span className="text-chrome-400">{` (+${remaining} more)`}</span>}
      </div>
    </div>
  )
}

export function JunctionMismatchModal({ mismatch, onCancel, onEnterManually }: Props) {
  const asm = mismatch.unmatchedAssemblyMarks
  const parts = mismatch.unmatchedPartMarks
  const blockedByAssemblies = asm.length > 0

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40" onClick={e => { if (e.target === e.currentTarget) onCancel() }}>
      <div role="dialog" aria-label="Can't upload" className="flex w-full max-w-[480px] flex-col gap-3 rounded-xl bg-white p-6 shadow-modal">
        <div className="text-base font-bold text-chrome-900">
          {blockedByAssemblies
            ? `Can't upload: ${asm.length} assembl${asm.length === 1 ? 'y' : 'ies'} not in the Assembly List`
            : `Can't upload: ${parts.length} part${parts.length === 1 ? '' : 's'} not in the Part List`}
        </div>
        {blockedByAssemblies ? (
          <>
            <MarkList label="Assembly marks in the Assembly Part List but not in the Assembly List" marks={asm} />
            <MarkList label="Part marks in the Assembly Part List but not in the Part List" marks={parts} />
            <div className="text-[13px] text-chrome-600">Fix the files and upload again.</div>
          </>
        ) : (
          <>
            <MarkList label="Part marks in the Assembly Part List but not in the Part List" marks={parts} />
            <div className="text-[13px] text-chrome-600">Saving without them leaves assemblies with missing parts.</div>
          </>
        )}
        <div className="mt-2 flex items-center justify-end gap-2">
          <button type="button" onClick={onCancel} className="rounded-md border border-chrome-100 bg-white px-4 py-1.5 text-[13px] text-chrome-600 hover:bg-chrome-50">Cancel</button>
          {!blockedByAssemblies && (
            <button type="button" onClick={onEnterManually} className="h-9 rounded-md bg-steel-600 px-5 text-[13px] font-semibold text-white">Enter parts manually</button>
          )}
        </div>
      </div>
    </div>
  )
}
