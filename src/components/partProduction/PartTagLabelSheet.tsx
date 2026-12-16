import type { TagLabel } from '../../api/pp-cutting-orders'
import { chunkLabels, PRINT_CSS } from './PartTagLabelLayout'

export function PartTagLabel({ label, coCode }: { label: TagLabel; coCode: string }) {
  return (
    <div className="pt-label">
      <img src={label.qr} alt={`QR ${label.mark ?? label.tag_id}`} />
      <div className="pt-text">
        <div className="pt-mark">{label.mark ?? `#${label.tag_id}`}</div>
        <div>{label.project_code ?? '-'}</div>
        <div>{coCode}</div>
        <div>Tag {label.tag_part ?? '-'} · Qty {label.qty}</div>
      </div>
    </div>
  )
}

export function PartTagLabelSheet({ labels, coCode }: { labels: TagLabel[]; coCode: string }) {
  return (
    <div className="pt-print-root">
      <style>{PRINT_CSS}</style>
      {chunkLabels(labels).map((page, i) => (
        <div key={i} className="pt-sheet">{page.map(l => <PartTagLabel key={l.tag_id} label={l} coCode={coCode} />)}</div>
      ))}
    </div>
  )
}
