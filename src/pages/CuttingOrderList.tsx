import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Loader2, Plus } from 'lucide-react'
import { CO_STATUSES, getShortage, listCuttingOrders, type CoStatus } from '../api/pp-cutting-orders'
import { useAllProjects } from '../hooks/useProjects'
import { useCuttingPlans } from '../hooks/useCuttingPlan'
import { usePermission } from '../hooks/usePermission'
import { PaginationBar } from '../components/PaginationBar'
import { planLabel } from '../lib/cuttingPlan/planLabel'
import { noCncReady } from '../components/machineCapability/capabilityRules'
import { coCode } from '../components/partProduction/CuttingOrderRules'
import { CuttingOrderStatusPill } from '../components/partProduction/CuttingOrderStatusPill'
import { CuttingOrderGenerateDialog } from '../components/partProduction/CuttingOrderGenerateDialog'

const sel = { height: 32, fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff', padding: '0 8px' } as const
const th = { textAlign: 'left', padding: '8px 12px', fontSize: 12, color: '#616161', borderBottom: '1px solid #E0E0E0' } as const
const td = { padding: '8px 12px', fontSize: 13, borderBottom: '1px solid #F0F0F0' } as const

export function CuttingOrderList() {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === 'shortage' ? 'shortage' : 'orders'
  const [projectId, setProjectId] = useState('')
  const [uploadId, setUploadId] = useState('')
  const [status, setStatus] = useState<CoStatus | ''>('')
  const [page, setPage] = useState(1)
  const [genOpen, setGenOpen] = useState(false)
  const canCreate = usePermission('part-production', 'create')

  const { data: projects } = useAllProjects()
  const { data: uploads } = useCuttingPlans({ plan_type: 'PLATE' })
  const list = useQuery({
    queryKey: ['pp-co', 'list', projectId, uploadId, status, page],
    queryFn: () => listCuttingOrders({
      project_id: projectId ? Number(projectId) : undefined,
      upload_id: uploadId ? Number(uploadId) : undefined,
      status: status || undefined,
      page,
    }),
    enabled: tab === 'orders',
  })
  const shortage = useQuery({
    queryKey: ['pp-co', 'shortage', projectId],
    queryFn: () => getShortage({ project_id: projectId ? Number(projectId) : undefined }),
    enabled: tab === 'shortage',
  })
  const items = list.data?.items ?? []
  const total = list.data?.total ?? 0
  const pageSize = list.data?.page_size ?? 50
  const groups = shortage.data?.groups ?? []

  return (
    <div className="flex flex-col" style={{ height: 'calc(100vh - 56px)', overflow: 'hidden' }}>
      <div className="bg-white flex items-center justify-between border-b border-chrome-100 px-6" style={{ height: 56, flexShrink: 0 }}>
        <span style={{ fontSize: 18, fontWeight: 600, color: '#1F1F1F' }}>Cutting Orders</span>
        {canCreate && (
          <button
            onClick={() => setGenOpen(true)}
            className="flex items-center gap-1.5 rounded-md text-white"
            style={{ height: 36, padding: '0 16px', fontSize: 13, fontWeight: 600, background: '#C8202A', border: 'none', cursor: 'pointer' }}
          >
            <Plus size={14} />Generate from cutting plan
          </button>
        )}
      </div>

      <div className="bg-white border-b border-chrome-100 px-6 flex items-end gap-1" style={{ height: 40, flexShrink: 0 }}>
        {([['orders', 'Cutting Orders'], ['shortage', 'Shortage']] as const).map(([k, label]) => (
          <button
            key={k}
            onClick={() => { setParams(k === 'orders' ? {} : { tab: k }); setPage(1) }}
            style={{ height: 40, padding: '0 16px', fontSize: 13, fontWeight: 600, background: 'none', border: 'none', cursor: 'pointer', color: tab === k ? '#C8202A' : '#8E8E8E', borderBottom: tab === k ? '2px solid #C8202A' : '2px solid transparent' }}
          >{label}</button>
        ))}
      </div>

      <div className="border-b border-chrome-100 px-6 flex items-center gap-3" style={{ background: '#F5F5F5', flexShrink: 0, flexWrap: 'wrap', paddingTop: 8, paddingBottom: 8 }}>
        <select aria-label="Project" value={projectId} onChange={e => { setProjectId(e.target.value); setPage(1) }} style={sel}>
          <option value="">All projects</option>
          {(projects ?? []).map(p => <option key={p.id} value={p.id}>{p.project_code} {p.name}</option>)}
        </select>
        {tab === 'orders' && <>
          <select aria-label="Upload" value={uploadId} onChange={e => { setUploadId(e.target.value); setPage(1) }} style={{ ...sel, maxWidth: 320 }}>
            <option value="">All uploads</option>
            {(uploads ?? []).map(u => <option key={u.id} value={u.id}>{planLabel(u)}</option>)}
          </select>
          <select aria-label="Status" value={status} onChange={e => { setStatus(e.target.value as CoStatus | ''); setPage(1) }} style={sel}>
            <option value="">All statuses</option>
            {CO_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </>}
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 24px' }}>
        {tab === 'orders' ? (
          list.isLoading ? <Spinner /> : items.length === 0 ? <Empty text="No cutting orders found" /> : (
            <table style={{ width: '100%', borderCollapse: 'collapse', background: '#fff' }}>
              <thead><tr>{['CO', 'Project', 'Nesting', 'Seq', 'Grade', 'Thk', 'Plate', 'Status'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
              <tbody>
                {items.map(co => (
                  <tr key={co.id}>
                    <td style={td}><Link to={`/part-production/cutting-orders/${co.id}`} style={{ color: '#C8202A', fontWeight: 600 }}>{co.code ?? coCode(co.id)}</Link></td>
                    <td style={td}>{co.nesting.upload?.project?.project_code ?? '-'}</td>
                    <td style={td}>{co.nesting.cuttingplan_number}</td>
                    <td style={td}>{co.seq}</td>
                    <td style={td}>{co.nesting.quality ?? '-'}</td>
                    <td style={td}>{co.nesting.thick_mm != null ? Number(co.nesting.thick_mm) : '-'}</td>
                    <td style={td}>{co.plate ? (co.plate.source_plate_no ?? co.plate.code) : '-'}</td>
                    <td style={td}><CuttingOrderStatusPill status={co.status} />{co.qc_100 && <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 700, padding: '1px 6px', borderRadius: 8, background: co.qc_100_done_at ? '#E6F4EA' : '#FDE7E9', color: co.qc_100_done_at ? '#1E7B34' : '#C8202A' }}>QC 100%</span>}
                      {(co.status === 'DRAFT' || co.status === 'RESERVED') && co.capability_technology && noCncReady(list.data?.capability_by_technology?.[co.capability_technology]) && <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 700, padding: '1px 6px', borderRadius: 8, background: '#FFF4E0', color: '#B26A00' }} title={`No ${co.capability_technology} machine passes the capability check today`}>No CNC ready</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : shortage.isLoading ? <Spinner /> : groups.length === 0 ? <Empty text="No cutting orders are waiting for a plate" /> : (
          <table style={{ width: '100%', borderCollapse: 'collapse', background: '#fff' }}>
            <thead><tr>{['Grade', 'Thk (mm)', 'W x L (mm)', 'Draft COs', 'Plates available', 'Projects'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
            <tbody>
              {groups.map((r, i) => (
                <tr key={i} style={{ background: r.short > 0 ? '#FFF4F4' : undefined }}>
                  <td style={td}>{r.grade ?? '-'}</td>
                  <td style={td}>{r.thick_mm ?? '-'}</td>
                  <td style={td}>{r.width_mm != null ? `${r.width_mm} x ${r.length_mm}` : '-'}</td>
                  <td style={td} title={r.cutting_orders.map(c => c.code).join(', ')}>{r.co_count}</td>
                  <td style={td}>{r.available_plates}{r.short > 0 && <span style={{ color: '#C8202A', marginLeft: 8, fontSize: 12 }}>short {r.short}</span>}</td>
                  <td style={td}>{r.projects.join(', ') || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {tab === 'orders' && total > pageSize && <PaginationBar page={page} totalPages={Math.ceil(total / pageSize)} total={total} limit={pageSize} onChange={setPage} />}
      {genOpen && <CuttingOrderGenerateDialog onClose={() => setGenOpen(false)} />}
    </div>
  )
}

function Spinner() { return <div className="flex items-center justify-center" style={{ height: 200 }}><Loader2 size={20} className="animate-spin" style={{ color: '#C2C2C2' }} /></div> }
function Empty({ text }: { text: string }) { return <div className="flex items-center justify-center" style={{ height: 200, color: '#8E8E8E', fontSize: 14 }}>{text}</div> }
