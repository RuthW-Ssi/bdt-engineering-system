import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Loader2, Printer } from 'lucide-react'
import {
  cutCuttingOrder, deleteCuttingOrder, getCandidates, getCuttingOrder, qc100Done, releaseCuttingOrder, reserveCuttingOrder,
  type CuttingOrderCandidate,
} from '../api/pp-cutting-orders'
import { usePermission } from '../hooks/usePermission'
import { useConfirm } from '../components/ui/ConfirmDialog'
import { getErrorMessage } from '../lib/getErrorMessage'
import { coCode, isFitMismatchError, isValidOverrideReason, OVERRIDE_MIN, visibleActions } from '../components/partProduction/CuttingOrderRules'
import { CuttingOrderStatusPill } from '../components/partProduction/CuttingOrderStatusPill'
import { CuttingOrderCutDialog } from '../components/partProduction/CuttingOrderCutDialog'
import { CuttingOrderIssueDialog } from '../components/partProduction/CuttingOrderIssueDialog'
import { CapabilityPlanBanner, readyToast } from '../components/partProduction/CapabilityPlanBanner'

const th = { textAlign: 'left', padding: '6px 10px', fontSize: 12, color: '#616161', borderBottom: '1px solid #E0E0E0' } as const
const td = { padding: '6px 10px', fontSize: 13, borderBottom: '1px solid #F0F0F0' } as const
const btn = (primary = false) => ({ height: 34, padding: '0 14px', fontSize: 13, fontWeight: 600, borderRadius: 4, cursor: 'pointer', color: primary ? '#fff' : '#1F1F1F', background: primary ? '#C8202A' : '#fff', border: primary ? 'none' : '1px solid #C2C2C2' }) as const
const fmt = (d?: string | null) => (d ? new Date(d).toLocaleString('en-GB') : '-')

export function CuttingOrderDetail() {
  const id = Number(useParams().id)
  const navigate = useNavigate()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const can = { update: usePermission('part-production', 'update'), delete: usePermission('part-production', 'delete') }
  const canQc100 = usePermission('machine-capability', 'update')
  const [cutOpen, setCutOpen] = useState(false)
  const [issueOpen, setIssueOpen] = useState(false)
  // plate waiting for an override reason after a fit-mismatch answer
  const [override, setOverride] = useState<{ plate: CuttingOrderCandidate; reason: string } | null>(null)

  const co = useQuery({ queryKey: ['pp-co', 'detail', id], queryFn: () => getCuttingOrder(id), enabled: !!id })
  const status = co.data?.status
  const candidates = useQuery({ queryKey: ['pp-co', 'candidates', id], queryFn: () => getCandidates(id), enabled: status === 'DRAFT' })
  const refresh = () => qc.invalidateQueries({ queryKey: ['pp-co'] })
  const fail = (fallback: string) => (e: unknown) => toast.error(getErrorMessage(e, fallback))

  const reserve = useMutation({
    mutationFn: (v: { plate: CuttingOrderCandidate; reason?: string }) => reserveCuttingOrder(id, { plate_id: v.plate.id, ...(v.reason ? { override_reason: v.reason } : {}) }),
    onSuccess: r => { toast.success('Plate reserved'); const w = readyToast(r.capability_plan); if (w) toast.warning(w); setOverride(null); refresh() },
    onError: (e, v) => {
      if (!v.reason && isFitMismatchError(e)) { setOverride({ plate: v.plate, reason: '' }); return }
      toast.error(getErrorMessage(e, 'Failed to reserve plate'))
    },
  })
  const release = useMutation({ mutationFn: () => releaseCuttingOrder(id), onSuccess: () => { toast.success('Released'); refresh() }, onError: fail('Failed to release') })
  const qc100 = useMutation({ mutationFn: () => qc100Done(id), onSuccess: () => { toast.success('100% QC closed'); refresh() }, onError: fail('Failed to close 100% QC') })
  const cut = useMutation({
    mutationFn: (body: Parameters<typeof cutCuttingOrder>[1]) => cutCuttingOrder(id, body),
    onSuccess: r => { toast.success(r.already ? 'Already cut' : 'Cut recorded'); setCutOpen(false); refresh() },
    onError: fail('Failed to record cut'),
  })
  const del = useMutation({ mutationFn: () => deleteCuttingOrder(id), onSuccess: () => { toast.success('Deleted'); refresh(); navigate('/part-production/cutting-orders') }, onError: fail('Failed to delete') })

  if (co.isLoading) return <div className="flex items-center justify-center" style={{ height: 200 }}><Loader2 className="animate-spin" size={20} /></div>
  if (!co.data) return <div className="p-6" style={{ color: '#8E8E8E' }}>Cutting order not found</div>
  const d = co.data
  const actions = visibleActions(d.status, can)
  const n = d.nesting

  async function onRelease() {
    if (await confirm({ title: 'Release this plate?', message: 'The Cutting Order goes back to DRAFT and the plate becomes available again.', variant: 'warning', confirmLabel: 'Release' })) release.mutate()
  }
  async function onDelete() {
    if (await confirm({ title: 'Delete this Cutting Order?', message: 'Only DRAFT orders can be deleted. The deletion is logged.', variant: 'danger', confirmLabel: 'Delete' })) del.mutate()
  }

  return (
    <div style={{ padding: '16px 24px', overflowY: 'auto', height: 'calc(100vh - 56px)' }}>
      <div className="flex items-center justify-between" style={{ marginBottom: 12 }}>
        <div className="flex items-center gap-3">
          <Link to="/part-production/cutting-orders" style={{ fontSize: 13, color: '#1565C0' }}>Cutting Orders</Link>
          <span style={{ fontSize: 18, fontWeight: 600 }}>{d.code ?? coCode(d.id)}</span>
          <CuttingOrderStatusPill status={d.status} />
          {d.qc_100 && (
            <span style={{ fontSize: 12, fontWeight: 700, padding: '2px 8px', borderRadius: 10, background: d.qc_100_done_at ? '#E6F4EA' : '#FDE7E9', color: d.qc_100_done_at ? '#1E7B34' : '#C8202A' }}>
              {d.qc_100_done_at ? 'QC 100% done' : 'QC 100%'}
            </span>
          )}
          {d.qc_100 && !d.qc_100_done_at && canQc100 && <button style={btn()} disabled={qc100.isPending} onClick={() => qc100.mutate()}>QC 100% done</button>}
        </div>
        <div className="flex items-center gap-2">
          <Link to={`/part-production/cutting-orders/${d.id}/tags/print`} className="flex items-center gap-1.5" style={btn()}><Printer size={14} />Print tags</Link>
          {actions.includes('issue') && <button style={btn(true)} onClick={() => setIssueOpen(true)}>Issue plate</button>}
          {actions.includes('cut') && <button style={btn(true)} onClick={() => setCutOpen(true)}>Cut done</button>}
          {actions.includes('release') && <button style={btn()} disabled={release.isPending} onClick={onRelease}>Release</button>}
          {actions.includes('delete') && <button style={{ ...btn(), color: '#C8202A' }} disabled={del.isPending} onClick={onDelete}>Delete</button>}
        </div>
      </div>

      <CapabilityPlanBanner plan={d.capability_plan} />

      <Section title="Nesting">
        <div className="grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, fontSize: 13 }}>
          <Info k="Nesting" v={n.cuttingplan_number} />
          <Info k="Seq" v={d.seq} />
          <Info k="Grade" v={n.quality} />
          <Info k="Thickness" v={n.thick_mm != null ? `${Number(n.thick_mm)} mm` : null} />
          <Info k="Width x Length" v={n.width_mm != null ? `${Number(n.width_mm)} x ${Number(n.length_mm)} mm` : null} />
          <Info k="NC file" v={n.nc_file} />
          <Info k="Plates in nesting" v={n.count} />
          <Info k="Nesting %" v={n.nesting_percent != null ? Number(n.nesting_percent) : null} />
          <Info k="Project" v={n.upload?.project?.project_code} />
          <Info k="Zone" v={n.upload?.zone?.code} />
        </div>
      </Section>

      <Section title="Plate">
        {d.plate ? (
          <div className="grid" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, fontSize: 13 }}>
            <Info k="Plate no." v={d.plate.source_plate_no} />
            <Info k="Grade" v={d.plate.grade} />
            <Info k="Size" v={`${Number(d.plate.thick_mm)} x ${Number(d.plate.width_mm)} x ${Number(d.plate.length_mm)} mm`} />
            <Info k="Heat no." v={d.plate.heat_no} />
            <Info k="Plate" v={d.plate.code} />
            <Info k="Location" v={d.plate.location} />
            <Info k="Reserved" v={fmt(d.reserved_at)} />
            <Info k="Issued" v={d.issued_at ? fmt(d.issued_at) : null} />
            <Info k="Cut" v={d.cut_at ? fmt(d.cut_at) : null} />
            <Info k="Override reason" v={d.override_reason} />
            <Info k="Cutting machine" v={d.machine_id} />
            <Info k="Capability override" v={d.capability_override_reason} />
            <Info k="Remnants made" v={d.remnants.length ? d.remnants.map(r => `${r.code} ${Number(r.width_mm)} x ${Number(r.length_mm)}`).join(', ') : null} />
          </div>
        ) : <div style={{ fontSize: 13, color: '#8E8E8E' }}>No plate reserved yet.</div>}
      </Section>

      {d.status === 'DRAFT' && actions.includes('reserve') && (
        <Section title="Candidate plates">
          {candidates.isLoading ? <Loader2 className="animate-spin" size={16} /> : (candidates.data ?? []).length === 0 ? (
            <div style={{ fontSize: 13, color: '#8E8E8E' }}>No available plate with the same thickness.</div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>{['Plate no.', 'Grade', 'Thk', 'W x L', 'Heat no.', 'Location', 'Fit', ''].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
              <tbody>
                {(candidates.data ?? []).map(p => (
                  <tr key={p.id}>
                    <td style={td}>{p.source_plate_no ?? p.code}</td>
                    <td style={td}>{p.grade}</td>
                    <td style={td}>{Number(p.thick_mm)}</td>
                    <td style={td}>{Number(p.width_mm)} x {Number(p.length_mm)}</td>
                    <td style={td}>{p.heat_no ?? '-'}</td>
                    <td style={td}>{p.location ?? '-'}</td>
                    <td style={{ ...td, color: p.problems.length === 0 ? '#1E7B34' : '#B26A00' }} title={p.problems.map(x => x.message).join('\n')}>{p.problems.length === 0 ? 'OK' : `Mismatch (${p.problems.map(x => x.field).join(', ')})`}</td>
                    <td style={td}><button style={btn(p.problems.length === 0)} disabled={reserve.isPending} onClick={() => reserve.mutate({ plate: p })}>Reserve</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      )}

      <Section title={`Tags (${d.tags?.length ?? 0})`}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{['Part mark', 'Tag part', 'Order', 'Qty', 'Sorted'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
          <tbody>
            {(d.tags ?? []).map(t => (
              <tr key={t.id}>
                <td style={td}><Link to={`/part-production/tags/${t.id}`} style={{ color: '#C8202A' }}>{t.order_part.drawing_part_no_version_no ?? `#${t.order_part_id}`}</Link></td>
                <td style={td}>{t.order_part.tag_part ?? '-'}</td>
                <td style={td}>{t.order_part.project_code ?? t.order_part.order_number ?? '-'}</td>
                <td style={td}>{t.qty}</td>
                <td style={td}>{t.qty_sorted} / {t.qty}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="History">
        {(d.history ?? []).length === 0 ? <div style={{ fontSize: 13, color: '#8E8E8E' }}>No history yet.</div> : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['When', 'Who', 'Field', 'From', 'To'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
            <tbody>
              {(d.history ?? []).map(h => (
                <tr key={h.id}><td style={td}>{fmt(h.changed_at)}</td><td style={td}>{h.changed_by?.name ?? h.changed_by?.login ?? '-'}</td><td style={td}>{h.field}</td><td style={td}>{h.old_value ?? '-'}</td><td style={td}>{h.new_value ?? '-'}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      {issueOpen && <CuttingOrderIssueDialog coId={id} onClose={() => setIssueOpen(false)} onIssued={() => { setIssueOpen(false); toast.success('Plate issued'); refresh() }} />}
      {cutOpen && <CuttingOrderCutDialog planned={d.planned_remnants} busy={cut.isPending} onCancel={() => setCutOpen(false)} onSubmit={body => cut.mutate(body)} />}

      {override && (
        <div className="fixed inset-0 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.4)', zIndex: 50 }} role="dialog" aria-label="Override reason">
          <div className="bg-white rounded-md p-5" style={{ width: 440 }}>
            <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 6 }}>Plate does not fit the nesting</h2>
            <p style={{ fontSize: 13, color: '#616161', marginBottom: 8 }}>Grade or size is below the nesting's. Give a reason (at least {OVERRIDE_MIN} characters) to reserve it anyway. The reason is logged. Thickness can never be overridden.</p>
            <textarea aria-label="Override reason" value={override.reason} onChange={e => setOverride({ ...override, reason: e.target.value })} rows={3} maxLength={200} style={{ width: '100%', border: '1px solid #C2C2C2', borderRadius: 4, fontSize: 13, padding: 6 }} />
            <div className="flex justify-end gap-2 mt-3">
              <button style={btn()} onClick={() => setOverride(null)}>Cancel</button>
              <button style={{ ...btn(true), opacity: isValidOverrideReason(override.reason) ? 1 : 0.5 }} disabled={!isValidOverrideReason(override.reason) || reserve.isPending} onClick={() => reserve.mutate({ plate: override.plate, reason: override.reason.trim() })}>Reserve with override</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="bg-white" style={{ border: '1px solid #E8E8E8', borderRadius: 6, padding: 14, marginBottom: 12 }}>
      <h2 style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>{title}</h2>
      {children}
    </section>
  )
}
function Info({ k, v }: { k: string; v: React.ReactNode }) {
  return <div><div style={{ fontSize: 11, color: '#8E8E8E' }}>{k}</div><div>{v == null || v === '' ? '-' : v}</div></div>
}
