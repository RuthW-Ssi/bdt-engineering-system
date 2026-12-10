import { useState } from 'react'
import { Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { FileDropzone } from './FileDropzone'
import { usePreviewNc, useSaveNc } from '../../hooks/useBomDispatches'
import type { NcFillPreviewDto } from '../../api/dispatches'
import { addNcFiles, ncChangeText, ncNoPartOf } from '../../lib/bom/ncFiles'
import { getErrorMessage } from '../../lib/getErrorMessage'

// Upload NC later (BDT-D-02, 2026-12-10, wiki features/bom-nc-later-plan): fills NC data into the existing parts of the
// latest BOM version. Not a new version: rev unchanged. The preview shows what each file fills or changes before save.
const KIND_LABEL = { fills_missing: 'Fills missing', replaces: 'Replaces', same: 'No change' } as const

interface Props { dispatchId: number; onClose: () => void; onDone?: () => void }

export function UploadNcDialog({ dispatchId, onClose, onDone }: Props) {
  const [files, setFiles] = useState<File[]>([])
  const [preview, setPreview] = useState<NcFillPreviewDto | null>(null)
  const [error, setError] = useState<{ message: string; files: string[] } | null>(null)
  const previewNc = usePreviewNc()
  const saveNc = useSaveNc()
  const busy = previewNc.isPending || saveNc.isPending

  const form = (withBase?: number) => {
    const fd = new FormData()
    fd.append('dispatch_id', String(dispatchId))
    if (withBase != null) fd.append('base_dispatch_id', String(withBase))
    files.forEach(f => fd.append('nc_files', f))
    return fd
  }
  const fail = (err: unknown) => {
    const noPart = ncNoPartOf(err)
    if (noPart) { setError(noPart); return }
    setError({ message: getErrorMessage(err, 'Upload NC failed — please try again'), files: [] })
  }

  const onPreview = async () => {
    setError(null)
    try { setPreview(await previewNc.mutateAsync(form())) } catch (err) { fail(err) }
  }
  const onSave = async () => {
    if (!preview) return
    setError(null)
    try {
      await saveNc.mutateAsync({ formData: form(preview.base_dispatch_id) })
      toast.success('NC saved')
      onDone?.()
      onClose()
    } catch (err) { fail(err) }
  }
  const changed = preview?.rows.filter(r => r.kind !== 'same').length ?? 0

  const warn = 'rounded-md bg-molten-50 px-3 py-2 text-molten-600'
  const primary = 'inline-flex h-9 items-center justify-center rounded-md bg-steel-600 px-5 text-[13px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40'
  const th = 'px-2 py-2 text-left text-[11px] font-semibold text-chrome-400'

  return (
    <div role="dialog" aria-label="Upload NC" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="flex max-h-[88vh] w-[min(760px,95vw)] flex-col rounded-xl bg-white shadow-modal">
        <div className="flex items-center justify-between border-b border-chrome-100 px-5 py-4">
          <span className="text-base font-bold text-chrome-900">Upload NC</span>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="flex text-chrome-400 hover:text-chrome-600 disabled:opacity-40"><X size={16} /></button>
        </div>
        <div className="flex flex-col gap-2.5 overflow-y-auto px-5 py-4 text-[13px]">
          <div className="text-chrome-600">Adds NC data to the parts of this BOM version. The version and Rev do not change.</div>
          {!preview && (
            <FileDropzone maxFiles={1500} currentCount={files.length} acceptedFormats={['.nc1']} hint=".nc1 · max 20 MB / file · up to 1500 files"
              onFilesAdded={accepted => { setError(null); setFiles(prev => addNcFiles(prev, accepted)) }} />
          )}
          {!preview && files.length > 0 && <div className="text-chrome-600">{`${files.length} NC file${files.length > 1 ? 's' : ''} selected`}</div>}
          {error && (
            <div role="alert" className="rounded-md bg-ssi-50 px-3 py-2 text-ssi-800">
              <div>{error.message}</div>
              {error.files.length > 0 && (
                <button type="button" onClick={() => { setFiles(prev => prev.filter(f => !error.files.includes(f.name))); setError(null) }}
                  className="mt-1.5 rounded-md border border-ssi-800 bg-white px-2.5 py-1 text-[12px] font-semibold text-ssi-800">Remove these files</button>
              )}
            </div>
          )}
          {preview && (
            <>
              {preview.thickness_mismatches.length > 0 && (
                <div className={warn}>
                  {`${preview.thickness_mismatches.length} part thickness differs from the NC file — Part List thickness kept: `}
                  {preview.thickness_mismatches.map(t => `${t.mark} (Part List ${t.part_list}, NC ${t.nc})`).join(', ')}
                </div>
              )}
              {preview.warnings.map(w => <div key={w} className={warn}>{w}</div>)}
              <table className="w-full border-collapse">
                <thead><tr>{['Mark', 'File', 'Changes'].map(t => <th key={t} className={th}>{t}</th>)}</tr></thead>
                <tbody>
                  {preview.rows.map(r => (
                    <tr key={r.mark} className="border-t border-chrome-100">
                      <td className="px-2 py-1.5 font-mono font-semibold text-chrome-900">{r.mark}</td>
                      <td className="px-2 py-1.5 font-mono text-chrome-600">{r.file}</td>
                      <td className="px-2 py-1.5 text-chrome-800">{r.changes.length ? r.changes.map(ncChangeText).join(', ') : KIND_LABEL[r.kind]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="text-chrome-600">{`After saving: NC ${preview.nc_status_after.have} / ${preview.nc_status_after.need} parts`}</div>
            </>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-chrome-100 px-5 py-3.5">
          <button onClick={onClose} disabled={busy} className="rounded-md border border-chrome-100 bg-white px-4 py-1.5 text-[13px] text-chrome-600 hover:bg-chrome-50 disabled:opacity-40">Cancel</button>
          {preview
            ? <button onClick={onSave} disabled={busy || changed === 0} className={primary}>
                {saveNc.isPending ? <Loader2 size={14} className="animate-spin" /> : 'Save NC'}
              </button>
            : <button onClick={onPreview} disabled={busy || files.length === 0} className={primary}>
                {previewNc.isPending ? <Loader2 size={14} className="animate-spin" /> : 'Check files'}
              </button>}
        </div>
      </div>
    </div>
  )
}
