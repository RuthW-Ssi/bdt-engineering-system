import { X } from 'lucide-react'
import type { NcStatusDto } from '../../api/dispatches'
import { ncChangeText } from '../../lib/bom/ncFiles'

// NC status of a BOM (2026-12-10, wiki features/bom-nc-later-plan): which parts still have no NC file,
// which took NC values from the previous version, and what NC uploads filled in later.
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Bangkok' })
const mono = 'font-mono font-semibold text-chrome-900'
const h = 'mb-1.5 mt-1 text-[13px] font-bold text-chrome-900'

interface Props { status: NcStatusDto; canUpload: boolean; onUpload: () => void; onClose: () => void }

export function NcStatusDialog({ status, canUpload, onUpload, onClose }: Props) {
  const carried = status.carried ?? []
  return (
    <div role="dialog" aria-label="NC status" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div onClick={e => e.stopPropagation()} className="flex max-h-[88vh] w-[min(640px,95vw)] flex-col rounded-xl bg-white shadow-modal">
        <div className="flex items-center justify-between border-b border-chrome-100 px-5 py-4">
          <span className="text-base font-bold text-chrome-900">{`NC files · ${status.have} / ${status.need} parts`}</span>
          <button onClick={onClose} aria-label="Close" className="flex text-chrome-400 hover:text-chrome-600"><X size={16} /></button>
        </div>
        <div className="overflow-y-auto px-5 py-4 text-[13px] text-chrome-800">
          <div className={h}>{`Parts without NC (${status.missing.length})`}</div>
          {status.missing.length === 0
            ? <div className="text-chrome-400">Every part that needs an NC file has one.</div>
            : status.missing.map(m => <div key={m} className={mono}>{m}</div>)}

          {carried.length > 0 && <>
            <div className={`${h} mt-4`}>{`NC from previous version (${carried.length})`}</div>
            {carried.map(c => <div key={c.mark}><span className={mono}>{c.mark}</span>{` · from ${c.upload_label}`}</div>)}
          </>}

          {status.filled.length > 0 && <>
            <div className={`${h} mt-4`}>{`Filled later (${status.filled.length})`}</div>
            {status.filled.map(f => (
              <div key={`${f.mark}|${f.at}|${f.file}`} className="mb-1">
                <span className={mono}>{f.mark}</span>
                {` · ${f.file}${f.changes.length ? ` · ${f.changes.map(ncChangeText).join(', ')}` : ''} · ${f.by?.name ?? '-'} · ${when(f.at)}`}
              </div>
            ))}
          </>}
        </div>
        {canUpload && (
          <div className="flex justify-end border-t border-chrome-100 px-5 py-3.5">
            <button onClick={onUpload} className="h-9 rounded-md bg-steel-600 px-5 text-[13px] font-semibold text-white">Upload NC</button>
          </div>
        )}
      </div>
    </div>
  )
}
