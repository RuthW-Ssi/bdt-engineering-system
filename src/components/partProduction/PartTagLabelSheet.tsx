import type { TagLabel } from '../../api/pp-cutting-orders'
import { chunkLabels, PRINT_CSS } from './PartTagLabelLayout'

export function PartTagLabel({ label }: { label: TagLabel }) {
  return (
    <div className="pt-label">
      <img src={label.qr} alt={`QR ${label.part_mark}`} />
      <div className="pt-text">
        <div className="pt-mark">{label.part_mark}</div>
        <div>{label.project}</div>
        <div>{label.co_code}</div>
        <div>Tag {label.tag_part ?? '-'} · Qty {label.qty}</div>
      </div>
    </div>
  )
}

export function PartTagLabelSheet({ labels }: { labels: TagLabel[] }) {
  return (
    <div className="pt-print-root">
      <style>{PRINT_CSS}</style>
      {chunkLabels(labels).map((page, i) => (
        <div key={i} className="pt-sheet">{page.map(l => <PartTagLabel key={l.id} label={l} />)}</div>
      ))}
    </div>
  )
}
