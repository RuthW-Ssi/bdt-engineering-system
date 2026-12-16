import type { KitIssueLabel } from '../../api/pp-kits'
import { chunkLabels, PRINT_CSS } from './PartTagLabelLayout'

// 50 x 30 mm label of a kit issue: one per BU piece (Kit-BU) or one for the whole Kit-FIT issue. Same sheet as part tags.
export function KitIssueLabelView({ label }: { label: KitIssueLabel }) {
  return (
    <div className="pt-label">
      <img src={label.qr} alt={`QR ${label.code}`} />
      <div className="pt-text">
        <div className="pt-mark">{label.assembly_mark}</div>
        <div>{label.project_code} · {label.zone}</div>
        <div>{label.kind === 'BU' ? `BU ${label.set_no}/${label.sets}` : `Kit-FIT ×${label.sets}`}</div>
        <div>{label.code}</div>
      </div>
    </div>
  )
}

export function KitIssueLabelSheet({ labels }: { labels: KitIssueLabel[] }) {
  return (
    <div className="pt-print-root">
      <style>{PRINT_CSS}</style>
      {chunkLabels(labels).map((page, i) => (
        <div key={i} className="pt-sheet">{page.map(l => <KitIssueLabelView key={l.code} label={l} />)}</div>
      ))}
    </div>
  )
}
