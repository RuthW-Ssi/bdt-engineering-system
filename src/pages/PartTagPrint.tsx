import { Link, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Loader2, Printer } from 'lucide-react'
import { getTagLabels } from '../api/pp-cutting-orders'
import { coCode } from '../components/partProduction/CuttingOrderRules'
import { PartTagLabelSheet } from '../components/partProduction/PartTagLabelSheet'

// Print sheet of 50 x 30 mm labels (QR, part mark, project, CO code, tag part, qty) on A4 via the browser's print dialog.
export function PartTagPrint() {
  const id = Number(useParams().id)
  const q = useQuery({ queryKey: ['pp-co', 'labels', id], queryFn: () => getTagLabels(id), enabled: !!id })
  const labels = q.data?.labels ?? []
  const code = q.data?.co.code ?? coCode(id)

  return (
    <div style={{ padding: '16px 24px', background: '#F5F5F5', minHeight: 'calc(100vh - 56px)' }}>
      <div className="pt-noprint flex items-center justify-between" style={{ marginBottom: 12 }}>
        <div className="flex items-center gap-3">
          <Link to={`/part-production/cutting-orders/${id}`} style={{ fontSize: 13, color: '#1565C0' }}>Back to cutting order</Link>
          <span style={{ fontSize: 18, fontWeight: 600 }}>Print Part Tags</span>
          <span style={{ fontSize: 12, color: '#616161' }}>{labels.length} labels · 50 x 30 mm on A4</span>
        </div>
        <button
          onClick={() => window.print()}
          disabled={labels.length === 0}
          className="flex items-center gap-1.5"
          style={{ height: 34, padding: '0 14px', fontSize: 13, fontWeight: 600, color: '#fff', background: '#C8202A', border: 'none', borderRadius: 4, opacity: labels.length === 0 ? 0.5 : 1 }}
        ><Printer size={14} />Print</button>
      </div>
      {q.isLoading ? <Loader2 className="animate-spin" size={20} /> : labels.length === 0 ? (
        <div className="pt-noprint" style={{ color: '#8E8E8E', fontSize: 14 }}>This cutting order has no tags to print.</div>
      ) : <PartTagLabelSheet labels={labels} coCode={code} qc100={q.data?.co.qc_100} />}
    </div>
  )
}
