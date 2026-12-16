import type { TagLabel } from '../../api/pp-cutting-orders'
import { chunkLabels, PRINT_CSS } from './PartTagLabelLayout'

export function PartTagLabel({ label, coCode, qc100 }: { label: TagLabel; coCode: string; qc100?: boolean }) {
  return (
    <div className="pt-label">
      <img src={label.qr} alt={`QR ${label.mark ?? label.tag_id}`} />
      <div className="pt-text">
        <div className="pt-mark">{label.mark ?? `#${label.tag_id}`}</div>
        <div>{label.project_code ?? '-'}</div>
        <div>{coCode}</div>
        <div>Tag {label.tag_part ?? '-'} · Qty {label.qty}</div>
        {qc100 && <div style={{ fontWeight: 700 }}>QC 100%</div>}
      </div>
    </div>
  )
}

export function PartTagLabelSheet({ labels, coCode, qc100 }: { labels: TagLabel[]; coCode: string; qc100?: boolean }) {
  return (
    <div className="pt-print-root">
      <style>{PRINT_CSS}</style>
      {chunkLabels(labels).map((page, i) => (
        <div key={i} className="pt-sheet">{page.map(l => <PartTagLabel key={l.tag_id} label={l} coCode={coCode} qc100={qc100} />)}</div>
      ))}
    </div>
  )
}
