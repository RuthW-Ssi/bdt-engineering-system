import { Fragment, useRef, useState } from 'react'
import { CheckCircle2, ChevronDown, ChevronRight, Loader2, Upload } from 'lucide-react'
import { toast } from 'sonner'
import type { CostRate } from '../../api/costs'
import { useApproveRate, useCostRates, useImportRates } from '../../hooks/useCosts'
import { usePermission } from '../../hooks/usePermission'
import { getErrorMessage } from '../../lib/getErrorMessage'
import { card, td, th } from './costFormat'

const BASIS: Record<string, { bg: string; fg: string; label: string }> = {
  ASSUMPTION: { bg: '#FFF4E0', fg: '#A15C00', label: 'สมมติฐาน' },
  ACTUAL: { bg: '#E6F4EC', fg: '#1E7F4F', label: 'ข้อมูลจริง' },
  STUDY: { bg: '#E8F0FB', fg: '#1D4ED8', label: 'ศึกษา/จับเวลา' },
  QUOTE: { bg: '#F1ECFB', fg: '#6A4FC7', label: 'ใบเสนอราคา' },
}
const STATUS: Record<string, { bg: string; fg: string; label: string }> = {
  DRAFT: { bg: '#FFF4E0', fg: '#A15C00', label: 'ร่าง' },
  APPROVED: { bg: '#E6F4EC', fg: '#1E7F4F', label: 'อนุมัติแล้ว' },
  RETIRED: { bg: '#F5F5F5', fg: '#8E8E8E', label: 'เลิกใช้' },
}
const badge = (s: { bg: string; fg: string; label: string }) => (
  <span style={{ background: s.bg, color: s.fg, borderRadius: 999, padding: '2px 8px', fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap' }}>{s.label}</span>
)
const fmtRate = (n: number) => new Intl.NumberFormat('th-TH', { maximumFractionDigits: 6 }).format(n)
const fmtDay = (iso: string | null) => (iso ? iso.slice(0, 10) : '–')

// Standard-rate register: every change is a new version (DRAFT); a person approves it before it counts.
// Rates feed no cost number yet — this is the register only.
export function RatesPanel() {
  const canCreate = usePermission('costs', 'create')
  const canUpdate = usePermission('costs', 'update')
  const { data, isLoading, isError } = useCostRates()
  const upload = useImportRates()
  const approve = useApproveRate()
  const fileRef = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState<Set<string>>(new Set())

  // rows arrive rate_code asc, version desc → the first row of a code is its latest version
  const groups = new Map<string, CostRate[]>()
  for (const r of data ?? []) groups.set(r.rate_code, [...(groups.get(r.rate_code) ?? []), r])

  async function onFile(list: FileList | null) {
    const file = list?.[0]
    if (!file) return
    try {
      const res = await upload.mutateAsync(file)
      if (res.errors.length) toast.error(`นำเข้าไม่สำเร็จ: ${res.errors.slice(0, 3).map(e => (e.row ? `แถว ${e.row} ` : '') + e.message).join(' · ')}`)
      else toast.success(`เพิ่ม ${res.inserted} เวอร์ชันใหม่ · ไม่เปลี่ยน ${res.unchanged}`)
    } catch (e) {
      toast.error(getErrorMessage(e, 'อัปโหลดไม่สำเร็จ'))
    } finally {
      if (fileRef.current) fileRef.current.value = ''
    }
  }
  async function doApprove(r: CostRate) {
    try {
      await approve.mutateAsync(r.id)
      toast.success(`อนุมัติ ${r.rate_code} v${r.version} แล้ว`)
    } catch (e) {
      toast.error(getErrorMessage(e, 'อนุมัติไม่สำเร็จ'))
    }
  }
  const toggle = (code: string) => setOpen(prev => { const n = new Set(prev); if (!n.delete(code)) n.add(code); return n })

  const row = (r: CostRate, older: boolean) => {
    // only the newest version of a rate_code can be approved (older drafts are superseded)
    const latest = groups.get(r.rate_code)?.[0]?.id === r.id
    return (
    <tr key={r.id} style={older ? { background: '#FAFAFA', color: '#555' } : undefined}>
      <td style={{ ...td, textAlign: 'left' }}>
        {older ? <span style={{ marginLeft: 18 }} /> : null}
        <span style={{ fontFamily: 'monospace', fontWeight: 600 }}>{r.rate_code}</span>
        <span style={{ color: '#8E8E8E', marginLeft: 6, fontSize: 11 }}>v{r.version}</span>
      </td>
      <td style={{ ...td, textAlign: 'left', whiteSpace: 'normal' }}>{r.product_type}</td>
      <td style={{ ...td, textAlign: 'left', whiteSpace: 'normal' }}>{r.process}{r.workcenter ? <span style={{ color: '#8E8E8E' }}> · {r.workcenter}</span> : null}</td>
      <td style={{ ...td, textAlign: 'left' }}>{r.rate_type}</td>
      <td style={{ ...td, fontWeight: 600 }}>{fmtRate(r.value)} <span style={{ fontWeight: 400, color: '#8E8E8E', fontSize: 11 }}>{r.uom}</span></td>
      <td style={{ ...td, textAlign: 'left' }}>{badge(BASIS[r.basis] ?? { bg: '#F5F5F5', fg: '#555', label: r.basis })}</td>
      <td style={{ ...td, textAlign: 'left' }}>{badge(STATUS[r.status] ?? STATUS.DRAFT)}</td>
      <td style={{ ...td, textAlign: 'left' }}>{fmtDay(r.effective_from)}{r.effective_to ? ` → ${fmtDay(r.effective_to)}` : ''}</td>
      <td style={{ ...td, textAlign: 'left', whiteSpace: 'normal', fontSize: 11, color: '#555' }}>{r.change_note ?? '–'}</td>
      <td style={td}>
        {canUpdate && r.status === 'DRAFT' && latest && (
          <button onClick={() => doApprove(r)} disabled={approve.isPending} aria-label={`อนุมัติ ${r.rate_code} v${r.version}`}
            className="flex items-center gap-1 text-white" style={{ height: 28, padding: '0 10px', fontSize: 12, fontWeight: 600, background: '#1E7F4F', border: 'none', borderRadius: 4, cursor: 'pointer' }}>
            <CheckCircle2 size={13} />อนุมัติ
          </button>
        )}
      </td>
    </tr>
    )
  }

  return (
    <div className="flex flex-col" style={{ gap: 16 }}>
      <div style={card}>
        <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>อัตรามาตรฐาน (Rate register)</div>
        <div style={{ fontSize: 12, color: '#8E8E8E', marginBottom: 12 }}>
          อัปโหลดไฟล์ .xlsx (ชีต “Rate register”) · ค่าที่เปลี่ยน = เวอร์ชันใหม่สถานะร่าง ค่าเดิมไม่ถูกแก้ · ต้องกดอนุมัติ อัตราเดิมที่อนุมัติอยู่จะเลิกใช้ · ตอนนี้อัตรายังไม่ถูกนำไปคิดต้นทุน
        </div>
        {canCreate && (
          <>
            <input ref={fileRef} type="file" accept=".xlsx" hidden onChange={e => onFile(e.target.files)} />
            <button onClick={() => fileRef.current?.click()} disabled={upload.isPending}
              className="flex items-center gap-1.5 text-white" style={{ height: 32, padding: '0 14px', fontSize: 13, fontWeight: 600, background: '#C8202A', border: 'none', borderRadius: 4, cursor: 'pointer' }}>
              {upload.isPending ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}อัปโหลดไฟล์อัตรา
            </button>
          </>
        )}
      </div>

      <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
        {isLoading ? (
          <div className="flex items-center justify-center" style={{ height: 120 }}><Loader2 className="animate-spin" size={20} /></div>
        ) : isError ? (
          <div style={{ padding: 32, textAlign: 'center', color: '#C8202A', fontSize: 13 }}>โหลดอัตรามาตรฐานไม่ได้</div>
        ) : !groups.size ? (
          <div style={{ padding: 32, textAlign: 'center', color: '#8E8E8E', fontSize: 13 }}>ยังไม่มีอัตรามาตรฐาน — อัปโหลดไฟล์ Rate register</div>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ ...th, textAlign: 'left' }}>รหัส</th>
                <th style={{ ...th, textAlign: 'left' }}>ประเภทสินค้า</th>
                <th style={{ ...th, textAlign: 'left' }}>ขั้นงาน</th>
                <th style={{ ...th, textAlign: 'left' }}>ชนิดอัตรา</th>
                <th style={th}>ค่า</th>
                <th style={{ ...th, textAlign: 'left' }}>ที่มาของค่า</th>
                <th style={{ ...th, textAlign: 'left' }}>สถานะ</th>
                <th style={{ ...th, textAlign: 'left' }}>มีผล</th>
                <th style={{ ...th, textAlign: 'left' }}>หมายเหตุ</th>
                <th style={th}></th>
              </tr>
            </thead>
            <tbody>
              {[...groups].map(([code, versions]) => (
                <Fragment key={code}>
                  {row(versions[0], false)}
                  {versions.length > 1 && (
                    <tr>
                      <td colSpan={10} style={{ padding: '0 10px 4px', borderBottom: '1px solid #F0F0F0' }}>
                        <button onClick={() => toggle(code)} aria-expanded={open.has(code)}
                          className="flex items-center gap-1" style={{ fontSize: 11, color: '#555', background: 'none', border: 'none', cursor: 'pointer', padding: '2px 0' }}>
                          {open.has(code) ? <ChevronDown size={12} /> : <ChevronRight size={12} />}เวอร์ชันเก่า {versions.length - 1} รายการ
                        </button>
                      </td>
                    </tr>
                  )}
                  {open.has(code) && versions.slice(1).map(r => row(r, true))}
                </Fragment>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
