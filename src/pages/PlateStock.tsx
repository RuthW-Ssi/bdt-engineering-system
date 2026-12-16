import { useState } from 'react'
import { Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { usePlate, usePlates, useWithdrawRestorePlate } from '../hooks/usePpPlates'
import type { Plate, PlateStatus } from '../api/pp-plates'
import { PlateImportPanel } from '../components/partProduction/PlateImportPanel'
import { usePermission } from '../hooks/usePermission'
import { getErrorMessage } from '../lib/getErrorMessage'
import { card, fmt2, td, th } from '../components/costs/costFormat'

const STATUSES: PlateStatus[] = ['AVAILABLE', 'RESERVED', 'ISSUED', 'CONSUMED', 'WITHDRAWN']
const STATUS_STYLE: Record<PlateStatus, { bg: string; fg: string }> = {
  AVAILABLE: { bg: '#E6F4EC', fg: '#1E7F4F' }, RESERVED: { bg: '#FFF4E0', fg: '#A15C00' }, ISSUED: { bg: '#E8F0FE', fg: '#1A56B0' },
  CONSUMED: { bg: '#F5F5F5', fg: '#8E8E8E' }, WITHDRAWN: { bg: '#FCEBEB', fg: '#C8202A' },
}
const inputStyle = { height: 32, padding: '0 10px', fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff' } as const
const plateCode = (p: { id: number; code?: string }) => p.code ?? `BP-${String(p.id).padStart(6, '0')}`

export function StatusPill({ status }: { status: PlateStatus }) {
  const s = STATUS_STYLE[status]
  return <span style={{ background: s.bg, color: s.fg, borderRadius: 999, padding: '2px 8px', fontSize: 11, fontWeight: 600 }}>{status}</span>
}

// Part Production P1 — plate stock list, Excel import, withdraw/restore, detail drawer with lineage + history.
export function PlateStock() {
  const [tab, setTab] = useState<'list' | 'import'>('list')
  const [filters, setFilters] = useState({ status: '', grade: '', thick_mm: '', heat_no: '', q: '' })
  const [page, setPage] = useState(1)
  const [openId, setOpenId] = useState<number | null>(null)
  const { data, isLoading, isError } = usePlates({ ...filters, page })
  const setF = (k: keyof typeof filters, v: string) => { setFilters(f => ({ ...f, [k]: v })); setPage(1) }
  const lastPage = data ? Math.max(1, Math.ceil(data.total / (data.page_size || 1))) : 1

  return (
    <div className="flex flex-col" style={{ height: 'calc(100vh - 56px)', overflow: 'hidden' }}>
      <div className="bg-white flex items-center justify-between border-b border-chrome-100 px-6" style={{ height: 56, flexShrink: 0 }}>
        <span style={{ fontSize: 18, fontWeight: 600, color: '#1F1F1F' }}>Plate Stock</span>
        <div className="flex" style={{ gap: 4 }}>
          {(['list', 'import'] as const).map(t => (
            <button key={t} onClick={() => setTab(t)}
              style={{ height: 32, padding: '0 14px', fontSize: 13, fontWeight: 600, borderRadius: 4, cursor: 'pointer',
                border: '1px solid ' + (tab === t ? '#C8202A' : '#E0E0E0'), background: tab === t ? '#FCEBEB' : '#fff', color: tab === t ? '#C8202A' : '#555' }}>
              {t === 'list' ? 'สต็อกเหล็กแผ่น' : 'นำเข้าข้อมูล'}
            </button>
          ))}
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 24px', background: '#F5F5F5' }}>
        {tab === 'import' ? <PlateImportPanel /> : (
          <>
            <div className="flex items-center" style={{ gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
              <select aria-label="status" value={filters.status} onChange={e => setF('status', e.target.value)} style={inputStyle}>
                <option value="">ทุกสถานะ</option>
                {STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
              <input aria-label="grade" placeholder="Grade" value={filters.grade} onChange={e => setF('grade', e.target.value)} style={{ ...inputStyle, width: 100 }} />
              <input aria-label="thickness" placeholder="หนา (mm)" value={filters.thick_mm} onChange={e => setF('thick_mm', e.target.value)} style={{ ...inputStyle, width: 100 }} />
              <input aria-label="heat" placeholder="Heat no." value={filters.heat_no} onChange={e => setF('heat_no', e.target.value)} style={{ ...inputStyle, width: 130 }} />
              <input aria-label="search" placeholder="ค้นหา เลขแผ่น / coil / lot" value={filters.q} onChange={e => setF('q', e.target.value)} style={{ ...inputStyle, width: 220 }} />
            </div>
            <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
              {isLoading ? (
                <div className="flex items-center justify-center" style={{ height: 160 }}><Loader2 className="animate-spin" size={20} /></div>
              ) : isError ? (
                <div style={{ padding: 32, textAlign: 'center', color: '#C8202A', fontSize: 13 }}>โหลดสต็อกเหล็กแผ่นไม่ได้</div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={{ ...th, textAlign: 'left' }}>รหัส</th>
                      <th style={{ ...th, textAlign: 'left' }}>เลขแผ่น</th>
                      <th style={{ ...th, textAlign: 'left' }}>ชนิด</th>
                      <th style={{ ...th, textAlign: 'left' }}>Grade</th>
                      <th style={th}>หนา</th><th style={th}>กว้าง</th><th style={th}>ยาว</th><th style={th}>กก.</th>
                      <th style={{ ...th, textAlign: 'left' }}>Heat / Lot</th>
                      <th style={{ ...th, textAlign: 'left' }}>ที่เก็บ</th>
                      <th style={{ ...th, textAlign: 'left' }}>สถานะ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data?.items ?? []).map((p: Plate) => (
                      <tr key={p.id} onClick={() => setOpenId(p.id)} style={{ cursor: 'pointer' }} data-testid="plate-row">
                        <td style={{ ...td, textAlign: 'left' }}>{plateCode(p)}</td>
                        <td style={{ ...td, textAlign: 'left' }}>{p.source_plate_no ?? '–'}</td>
                        <td style={{ ...td, textAlign: 'left' }}>{p.source_type}</td>
                        <td style={{ ...td, textAlign: 'left' }}>{p.grade}</td>
                        <td style={td}>{fmt2(p.thick_mm)}</td><td style={td}>{fmt2(p.width_mm)}</td><td style={td}>{fmt2(p.length_mm)}</td>
                        <td style={td}>{fmt2(p.weight_kg)}</td>
                        <td style={{ ...td, textAlign: 'left' }}>{p.heat_no ?? p.production_lot ?? '–'}</td>
                        <td style={{ ...td, textAlign: 'left' }}>{p.location}</td>
                        <td style={{ ...td, textAlign: 'left' }}><StatusPill status={p.status} /></td>
                      </tr>
                    ))}
                    {!data?.items.length && <tr><td colSpan={11} style={{ ...td, textAlign: 'center', color: '#8E8E8E' }}>ไม่พบเหล็กแผ่น — นำเข้าจากแท็บ “นำเข้าข้อมูล”</td></tr>}
                  </tbody>
                </table>
              )}
            </div>
            {data && data.total > 0 && (
              <div className="flex items-center justify-end" style={{ gap: 8, marginTop: 8, fontSize: 12, color: '#555' }}>
                <span>{data.total} แผ่น · หน้า {page}/{lastPage}</span>
                <button disabled={page <= 1} onClick={() => setPage(p => p - 1)} style={inputStyle}>ก่อนหน้า</button>
                <button disabled={page >= lastPage} onClick={() => setPage(p => p + 1)} style={inputStyle}>ถัดไป</button>
              </div>
            )}
          </>
        )}
      </div>
      {openId != null && <PlateDrawer id={openId} onClose={() => setOpenId(null)} onOpen={setOpenId} />}
    </div>
  )
}

function PlateDrawer({ id, onClose, onOpen }: { id: number; onClose: () => void; onOpen: (id: number) => void }) {
  const canUpdate = usePermission('part-production', 'update')
  const { data: p, isLoading } = usePlate(id)
  const act = useWithdrawRestorePlate()
  const [reason, setReason] = useState('')
  const [asking, setAsking] = useState<'withdraw' | 'restore' | null>(null)

  async function submit() {
    if (!asking || !reason.trim()) return
    try {
      await act.mutateAsync({ id, reason: reason.trim(), restore: asking === 'restore' })
      toast.success(asking === 'withdraw' ? 'ตัดออกจากสต็อกแล้ว' : 'คืนเข้าสต็อกแล้ว')
      setAsking(null); setReason('')
    } catch (e) {
      toast.error(getErrorMessage(e, 'ทำรายการไม่สำเร็จ'))
    }
  }

  const row = (k: string, v: unknown) => (
    <div className="flex" style={{ fontSize: 13, padding: '3px 0' }}><span style={{ width: 130, color: '#8E8E8E' }}>{k}</span><span>{v == null || v === '' ? '–' : String(v)}</span></div>
  )

  return (
    <div role="dialog" aria-label="plate detail" data-testid="plate-drawer"
      style={{ position: 'fixed', top: 0, right: 0, bottom: 0, width: 420, background: '#fff', borderLeft: '1px solid #E0E0E0', boxShadow: '-4px 0 16px rgba(0,0,0,.08)', zIndex: 50, overflowY: 'auto', padding: 16 }}>
      <div className="flex items-center justify-between" style={{ marginBottom: 12 }}>
        <span style={{ fontSize: 16, fontWeight: 600 }}>{p ? plateCode(p) : 'Plate'}</span>
        <button aria-label="close" onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer' }}><X size={16} /></button>
      </div>
      {isLoading || !p ? <Loader2 className="animate-spin" size={18} /> : (
        <>
          <div style={{ marginBottom: 8 }}><StatusPill status={p.status} /></div>
          {row('เลขแผ่น', p.source_plate_no)}{row('ชนิด', p.source_type)}{row('Grade', p.grade)}
          {row('ขนาด (หนา×กว้าง×ยาว)', `${p.thick_mm} × ${p.width_mm} × ${p.length_mm}`)}{row('น้ำหนัก (กก.)', p.weight_kg)}
          {row('Heat no.', p.heat_no)}{row('Coil no.', p.coil_no)}{row('Production lot', p.production_lot)}
          {row('Mill cert', p.mill_cert_no)}{row('Supplier', p.supplier)}{row('GRN', p.grn_ref)}{row('ที่เก็บ', p.location)}{row('หมายเหตุ', p.remark)}

          {canUpdate && (p.status === 'AVAILABLE' || p.status === 'WITHDRAWN') && (
            <div style={{ marginTop: 12 }}>
              {asking ? (
                <div className="flex flex-col" style={{ gap: 6 }}>
                  <input aria-label="reason" autoFocus placeholder="เหตุผล (จำเป็น)" value={reason} onChange={e => setReason(e.target.value)} style={inputStyle} />
                  <div className="flex" style={{ gap: 6 }}>
                    <button onClick={submit} disabled={!reason.trim() || act.isPending} className="text-white"
                      style={{ ...inputStyle, background: '#C8202A', border: 'none', fontWeight: 600, opacity: reason.trim() ? 1 : 0.5 }}>ยืนยัน</button>
                    <button onClick={() => { setAsking(null); setReason('') }} style={inputStyle}>ยกเลิก</button>
                  </div>
                </div>
              ) : p.status === 'AVAILABLE' ? (
                <button onClick={() => setAsking('withdraw')} style={inputStyle}>ตัดออกจากสต็อก (Withdraw)</button>
              ) : (
                <button onClick={() => setAsking('restore')} style={inputStyle}>คืนเข้าสต็อก (Restore)</button>
              )}
            </div>
          )}

          <div style={{ fontSize: 13, fontWeight: 600, margin: '16px 0 4px' }}>สายเลือด (Lineage)</div>
          <div style={{ fontSize: 13 }}>
            {p.parent_plate ? <>แม่: <button onClick={() => onOpen(p.parent_plate!.id)} style={{ color: '#C8202A', background: 'none', border: 'none', cursor: 'pointer' }}>{plateCode(p.parent_plate)} {p.parent_plate.source_plate_no ?? ''}</button></> : 'ไม่มีแผ่นแม่'}
          </div>
          <div style={{ fontSize: 13, marginTop: 4 }}>
            {p.child_plates?.length ? p.child_plates.map(c => (
              <div key={c.id}>ลูก: <button onClick={() => onOpen(c.id)} style={{ color: '#C8202A', background: 'none', border: 'none', cursor: 'pointer' }}>{plateCode(c)}</button>
                {c.length_mm ? ` ${c.length_mm}×${c.width_mm}` : ''} {c.status ?? ''}</div>
            )) : 'ไม่มีแผ่นลูก (remnant)'}
          </div>

          <div style={{ fontSize: 13, fontWeight: 600, margin: '16px 0 4px' }}>ประวัติ</div>
          {p.history?.length ? p.history.map(h => (
            <div key={h.id} style={{ fontSize: 12, padding: '4px 0', borderBottom: '1px solid #F0F0F0' }}>
              <span style={{ color: '#8E8E8E' }}>{new Date(h.changed_at).toLocaleString('th-TH')}</span> {h.field}
              {h.old_value || h.new_value ? ` ${h.old_value ?? ''} → ${h.new_value ?? ''}` : ''}{h.changed_by ? ` (${h.changed_by.name || h.changed_by.login})` : ''}
            </div>
          )) : <div style={{ fontSize: 12, color: '#8E8E8E' }}>ยังไม่มีประวัติ</div>}
        </>
      )}
    </div>
  )
}
