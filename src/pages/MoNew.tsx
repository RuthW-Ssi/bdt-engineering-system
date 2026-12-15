import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { toast } from 'sonner'
import { useCreateMo, useMo, useUpdateMo } from '../hooks/useMo'
import { changeMoStatus, getZoneMo, getZoneBomSummary } from '../api/mo'
import { useQuery } from '@tanstack/react-query'
import { RoutingPicker } from '../components/mo/RoutingPicker'
import { AssemblyFilterBar, DEFAULT_FILTER, type AssemblyFilter } from '../components/mo/AssemblyFilterBar'
import { StickySaveBar } from '../components/mo/StickySaveBar'
import { SHOP_TYPE_LABEL } from '../api/mo'
import { usePermission } from '../hooks/usePermission'
import { toDatetimeLocal } from '../lib/datetimeLocal'
import { dateInputGuardHandlers } from '../lib/dateInputGuard'

const PANEL: React.CSSProperties = { border: '1px solid #E8E8E8', borderRadius: 10, background: '#fff' }
const PANEL_SCROLL: React.CSSProperties = { ...PANEL, flex: 1, minHeight: 0, overflowY: 'auto', padding: 14 }
const FIELD_LABEL: React.CSSProperties = {
  fontSize: 10, fontWeight: 600, color: '#AAA',
  textTransform: 'uppercase', letterSpacing: '0.05em',
  marginBottom: 5,
}
const DATE_INPUT: React.CSSProperties = {
  width: '100%', padding: '5px 8px', borderRadius: 6, fontSize: 12, fontWeight: 600,
  color: '#555', background: '#fff', border: '1px solid #D4D4D4',
}

function ColHead({ n, title, hint }: { n: number; title: string; hint?: string }) {
  return (
    <div className="flex items-center gap-2" style={{ marginBottom: 8, flexShrink: 0 }}>
      <span style={{ width: 20, height: 20, borderRadius: 999, background: '#C8202A', color: '#fff', fontSize: 11, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{n}</span>
      <span style={{ fontSize: 14, fontWeight: 700, color: '#1A1A1A' }}>{title}</span>
      {hint && <span style={{ fontSize: 11, color: '#999' }}>{hint}</span>}
    </div>
  )
}

export function MoNew() {
  const navigate = useNavigate()
  const { id } = useParams<{ id: string }>()
  const editId = id ? Number(id) : null
  const isEdit = editId != null

  const createMut = useCreateMo()
  const updateMut = useUpdateMo(editId ?? 0)
  const { data: existing } = useMo(editId ?? 0)

  const [routingId, setRoutingId] = useState<number | null>(null)
  const [filter, setFilter] = useState<AssemblyFilter>(DEFAULT_FILTER)
  const [routingName, setRoutingName] = useState<string | null>(null)
  const [planStart, setPlanStart] = useState('')
  const [planFinish, setPlanFinish] = useState('')

  function patchFilter(patch: Partial<AssemblyFilter>) {
    setFilter(prev => ({ ...prev, ...patch }))
  }

  // prefill once when editing (only DRAFT is editable — bounce otherwise)
  const seeded = useRef(false)
  useEffect(() => {
    if (!isEdit || !existing || seeded.current) return
    if (existing.status !== 'DRAFT') {
      navigate(`/mo/${editId}`, { replace: true })
      return
    }
    seeded.current = true
    setRoutingId(existing.routing_template_id)
    setRoutingName(existing.routing_template?.name ?? null)
    setPlanStart(toDatetimeLocal(existing.plan_start))
    setPlanFinish(toDatetimeLocal(existing.plan_finish))
    // Only prefill when the existing draft is unambiguously single-project/
    // zone — an older multi-project draft (predates this scoping rule) is
    // left unset so the user picks one explicitly rather than guessing.
    if (existing.project && existing.zone) {
      const p = existing.project, z = existing.zone
      setFilter(prev => ({ ...prev, projectId: p.id, projectName: p.name, zoneId: z.id, zoneLabel: z.label }))
    } else if (existing.projects_involved.length === 1 && existing.zones_involved.length === 1) {
      const p = existing.projects_involved[0]
      const z = existing.zones_involved[0]
      setFilter(prev => ({ ...prev, projectId: p.id, projectName: p.name, zoneId: z.id, zoneLabel: z.label }))
    }
  }, [isEdit, existing, editId, navigate])

  const editLines = existing?.assembly_lines ?? []
  const canWrite = usePermission('orders', isEdit ? 'update' : 'create')
  // 1 zone = 1 MO (2026-10-07): a new MO can't take a zone another live MO holds.
  const { data: zoneMo } = useQuery({
    queryKey: ['mo', 'zone-check', filter.zoneId],
    queryFn: () => getZoneMo(filter.zoneId!),
    enabled: !isEdit && filter.zoneId != null,
  })
  // The MO follows the zone's BOM (no picking): its assemblies and type come from it.
  const { data: bomSummary, isError: bomSummaryError, refetch: refetchBomSummary } = useQuery({
    queryKey: ['mo', 'zone-bom-summary', filter.projectId, filter.zoneId],
    queryFn: () => getZoneBomSummary(filter.projectId!, filter.zoneId!),
    enabled: !isEdit && filter.projectId != null && filter.zoneId != null,
  })
  const shopType = isEdit ? (existing?.shop_type ?? null) : (bomSummary?.shop_type ?? null)
  const hasBom = bomSummary != null && bomSummary.shop_type != null
  // A routing picked for one shop type doesn't carry over to a zone of the other type.
  useEffect(() => {
    if (isEdit) return
    setRoutingId(null)
    setRoutingName(null)
  }, [isEdit, shopType])
  const zoneTaken = !isEdit && !!zoneMo
  const readyForAssemblies = !!filter.projectId && !!filter.zoneId && !zoneTaken
  // A routing is required to create or edit any MO (2026-10-08).
  const canSave = canWrite && readyForAssemblies && !!routingId && (isEdit || hasBom)
  const canConfirm = isEdit ? editLines.length > 0 && !!routingId : true
  const saving = createMut.isPending || updateMut.isPending

  async function save(confirm: boolean) {
    if (!canSave || !routingId) return
    const payload = {
      routing_template_id: routingId,
      // datetime-local's value has no timezone — new Date(...) reads it in
      // the browser's own local time, so .toISOString() converts it to an
      // unambiguous UTC instant before it leaves the client.
      plan_start: planStart ? new Date(planStart).toISOString() : undefined,
      plan_finish: planFinish ? new Date(planFinish).toISOString() : undefined,
    }
    try {
      if (isEdit && editId) {
        await updateMut.mutateAsync(payload)
        if (confirm) await changeMoStatus(editId, { to_status: 'CONFIRMED', reason: 'Confirmed on edit' })
        navigate(`/mo/${editId}`)
      } else {
        const mo = await createMut.mutateAsync({
          ...payload, confirm,
          project_id: filter.projectId ?? undefined, zone_id: filter.zoneId ?? undefined,
        })
        navigate(`/mo/${mo.id}`)
      }
    } catch (e: unknown) {
      const resp = (e as { response?: { data?: { message?: string | string[] } } })?.response
      const msg = resp?.data?.message
      toast.error(Array.isArray(msg) ? msg.join(' · ') : msg ?? `Failed to ${isEdit ? 'update' : 'create'} MO`)
    }
  }

  return (
    <div className="flex flex-col" style={{ height: 'calc(100vh - 56px)', overflow: 'hidden' }}>
      {/* Header */}
      <div className="bg-white flex items-center gap-3 border-b border-chrome-100 px-6" style={{ height: 56, flexShrink: 0 }}>
        <button onClick={() => navigate(isEdit ? `/mo/${editId}` : '/mo')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#666', display: 'flex', alignItems: 'center' }}>
          <ArrowLeft size={18} />
        </button>
        <span style={{ fontSize: 18, fontWeight: 600, color: '#1F1F1F' }}>
          {isEdit ? `Edit ${existing?.mo_code ?? 'MO'}` : 'New Manufacturing Order'}
        </span>
        {isEdit && <span style={{ fontSize: 11, fontWeight: 700, color: '#555', background: '#F0F0F0', borderRadius: 999, padding: '2px 10px' }}>DRAFT</span>}
      </div>

      {/* Body */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', background: '#F7F7F7' }}>
        <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16, padding: '12px 20px 16px', overflow: 'hidden' }}>
          {/* Left col — Select By + MO Type */}
          <div style={{ width: 280, flexShrink: 0, display: 'flex', flexDirection: 'column', minHeight: 0, gap: 10 }}>
            <div style={{ flexShrink: 0 }}>
              <ColHead n={1} title="Select By" />
              {isEdit
                ? <div style={{ ...PANEL, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div><div style={FIELD_LABEL}>Project</div><div style={{ fontSize: 13, fontWeight: 600, color: '#1F1F1F' }}>{filter.projectName ?? '—'}</div></div>
                    <div><div style={FIELD_LABEL}>Zone</div><div style={{ fontSize: 13, fontWeight: 600, color: '#1F1F1F' }}>{filter.zoneLabel ?? '—'}</div></div>
                  </div>
                : <AssemblyFilterBar filter={filter} onChange={patchFilter} />}
              {zoneTaken && (
                <div style={{ marginTop: 8, background: '#FCEBEB', color: '#C8202A', fontSize: 12, padding: '8px 10px', borderRadius: 6, lineHeight: 1.45 }}>
                  Zone นี้มี <Link to={`/mo/${zoneMo!.id}`} style={{ fontWeight: 700, textDecoration: 'underline' }}>{zoneMo!.mo_code}</Link> อยู่แล้ว — 1 zone ได้ 1 MO
                  <div style={{ color: '#8A2A0D' }}>เพิ่ม assembly ใน MO เดิม หรือยกเลิก MO นั้นก่อน</div>
                </div>
              )}
            </div>
          </div>

          {/* 3. Assemblies */}
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <ColHead n={2} title="Assemblies" hint="From the zone's BOM" />
            <div style={PANEL_SCROLL}>
              {isEdit
                ? <EditAssemblies lines={editLines} />
                : !readyForAssemblies
                ? <PickFirst label={!filter.projectId || !filter.zoneId ? 'Select a project & zone first' : 'This zone already has an MO'} />
                : bomSummaryError
                ? <div className="rounded-lg border border-molten-100 bg-molten-50 text-molten-600" style={{ padding: '10px 12px', fontSize: 13 }}>
                    Couldn&apos;t check the zone&apos;s BOM
                    <button type="button" onClick={() => refetchBomSummary()} style={{ marginLeft: 10, fontWeight: 700, textDecoration: 'underline', cursor: 'pointer' }}>Retry</button>
                  </div>
                : bomSummary === undefined
                ? <PickFirst label="Checking the zone's BOM…" />
                : hasBom
                ? <div style={{ fontSize: 13, color: '#1F1F1F', lineHeight: 1.6 }}>
                    <div>Assemblies come from the zone&apos;s BOM</div>
                    <div style={{ fontWeight: 700, marginTop: 4 }}>{bomSummary!.assemblies} assemblies from BOM ({bomSummary!.shop_type === 'PRE_SHOP' ? 'Pre-shop' : 'Full shop'})</div>
                  </div>
                : <div className="rounded-lg border border-molten-100 bg-molten-50 text-molten-600" style={{ padding: '10px 12px', fontSize: 13 }}>
                    This zone has no BOM yet — wait for Engineering
                  </div>}
            </div>
          </div>

          {/* 4. Routing */}
          <div style={{ width: 300, flexShrink: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <ColHead n={3} title="Routing" hint={routingId ? undefined : 'ต้องเลือกก่อนบันทึก'} />
            <div style={PANEL_SCROLL}>
              {isEdit || hasBom
                ? <RoutingPicker value={routingId} preshop={shopType === 'PRE_SHOP'} onChange={(rid, name) => { setRoutingId(rid); setRoutingName(name) }} />
                : <PickFirst label="Select a zone with a BOM first" />}
            </div>
            <div style={{ marginTop: 10, flexShrink: 0 }}>
              <ColHead n={4} title="Plan" />
            </div>
            <div style={{ ...PANEL, flexShrink: 0, padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div>
                <div style={FIELD_LABEL}>Plan Start</div>
                <input type="datetime-local" value={planStart} style={DATE_INPUT} {...dateInputGuardHandlers(setPlanStart, 'Plan Start')} />
              </div>
              <div>
                <div style={FIELD_LABEL}>Plan Finish</div>
                <input type="datetime-local" value={planFinish} min={planStart || undefined} style={DATE_INPUT} {...dateInputGuardHandlers(setPlanFinish, 'Plan Finish')} />
              </div>
            </div>
          </div>
        </div>
      </div>

      <StickySaveBar
        typeLabel={shopType ? SHOP_TYPE_LABEL[shopType] : null}
        assemblyCount={isEdit ? editLines.length : (bomSummary?.assemblies ?? 0)}
        totalQty={isEdit ? Number(editLines.reduce((t, l) => t + Number(l.qty), 0).toFixed(3)) : null}
        routingName={routingName}
        canSave={canSave}
        saving={saving}
        onCancel={() => navigate(isEdit ? `/mo/${editId}` : '/mo')}
        onSaveDraft={() => save(false)}
        onSaveConfirm={canConfirm ? () => save(true) : undefined}
      />
    </div>
  )
}

function EditAssemblies({ lines }: { lines: { id: number; qty: string | number; bom_assembly: { assembly_mark: string } }[] }) {
  if (!lines.length) {
    return (
      <div className="rounded-lg border border-molten-100 bg-molten-50 text-molten-600" style={{ padding: '10px 12px', fontSize: 13 }}>
        No assemblies yet — waiting for Engineering to upload the BOM
      </div>
    )
  }
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
      <thead>
        <tr style={{ color: '#8E8E8E', fontSize: 11, textAlign: 'left' }}>
          <th style={{ padding: '6px 8px', fontWeight: 600 }}>ASSEMBLY MARK</th>
          <th style={{ padding: '6px 8px', fontWeight: 600, textAlign: 'right' }}>QTY</th>
        </tr>
      </thead>
      <tbody>
        {lines.map(l => (
          <tr key={l.id} style={{ borderTop: '1px solid #E0E0E0' }}>
            <td style={{ padding: '6px 8px', fontWeight: 600, color: '#1F1F1F' }}>{l.bom_assembly.assembly_mark}</td>
            <td style={{ padding: '6px 8px', textAlign: 'right' }}>{Number(l.qty)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function PickFirst({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center" style={{ minHeight: 160, color: '#B0B0B0', fontSize: 13, border: '1px dashed #DDD', borderRadius: 8 }}>
      {label}
    </div>
  )
}
