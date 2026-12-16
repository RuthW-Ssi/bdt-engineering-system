import { useState } from 'react'
import { Lock, LockOpen } from 'lucide-react'
import { toast } from 'sonner'
import type { ProjectVersions, VersionElementRow, VersionPlate } from '../../api/costs'
import { useFreezeV1, useProjectVersions, useUnfreezeV1 } from '../../hooks/useCosts'
import { usePermission } from '../../hooks/usePermission'
import { getErrorMessage } from '../../lib/getErrorMessage'
import { card, fmt2, fmtPct, fmtTHB, td, th, varianceColor } from './costFormat'

const PLATE_CODE = 'MAT-PLT'
const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' }) : '–')
// kg / THB with an explicit sign for variances; null stays "–", never 0.
const signed = (n: number | null, f: (x: number) => string = fmtTHB) => (n == null ? '–' : `${n > 0 ? '+' : ''}${f(n)}`)
const NEUTRAL = '#555'
// "not yet affecting" column: negative = budget not yet spent (neutral); positive = spend beyond / without budget (overspend colour)
const unrecColor = (n: number | null) => (n != null && n > 0 ? varianceColor(n) : NEUTRAL)

const pill = (bg: string, fg: string) => ({ background: bg, color: fg, borderRadius: 999, padding: '1px 8px', fontSize: 10, fontWeight: 600, marginLeft: 6, whiteSpace: 'nowrap' as const })
const btn = (bg: string, fg: string, border = 'none') => ({ height: 30, padding: '0 12px', fontSize: 12, fontWeight: 600, background: bg, color: fg, border, borderRadius: 4, cursor: 'pointer' })

// Versions of one project: V1 budget (freezable) → V3 engineering quantity → V4 actual.
export function VersionsSection({ code, planLoss }: { code: string; planLoss?: number }) {
  const { data, isLoading, isError } = useProjectVersions(code, planLoss)
  if (isLoading) return <div style={{ ...card, fontSize: 13, color: '#8E8E8E' }}>กำลังโหลดเวอร์ชันต้นทุน…</div>
  if (isError || !data) return <div style={{ ...card, fontSize: 13, color: '#C8202A' }}>โหลดเวอร์ชันต้นทุน (V1/V3/V4) ไม่ได้</div>
  return <VersionsBody code={code} data={data} />
}

function VersionsBody({ code, data }: { code: string; data: ProjectVersions }) {
  const t = data.totals
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
        <V1Header code={code} v1={data.v1} />
        <div className="flex" style={{ gap: 24, padding: '0 16px 12px', flexWrap: 'wrap', fontSize: 13 }}>
          <Stat label="V1 งบที่ตั้งไว้" value={fmtTHB(t.v1)} />
          <Stat label="V3 งบตามปริมาณออกแบบ" value={fmtTHB(t.v3)} />
          <Stat label="V4 ต้นทุนจริง" value={fmtTHB(t.v4)} />
          <Stat label="V4 − V1" value={signed(t.v4_minus_v1)} />
          <Stat label="ใช้ไปแล้ว" value={fmtPct(t.budget_used_pct)} />
        </div>
        {data.by_element.length > 0 && <ElementTable rows={data.by_element} totals={t} />}
        <div style={{ padding: '10px 16px', fontSize: 11, color: '#8E8E8E', lineHeight: 1.6 }}>
          ราคา = ผลจากราคาต่อหน่วยที่ต่างจากงบ · ปริมาณออกแบบ = V3 − V1 (ปริมาณตาม BOM ต่างจากงบ) · การใช้ = V4 − V3 (ใช้จริงต่างจากที่ออกแบบ) · “–” = คำนวณไม่ได้ (ไม่ใช่ 0)
          <br />
          <b style={{ color: NEUTRAL }}>ยังไม่กระทบ / ยังไม่เกิด</b> = ส่วนต่างที่ยังแยกเป็นราคา/ปริมาณไม่ได้ · ยอดติดลบ = งบที่ยังไม่ได้ใช้จ่าย · ยอดเป็นบวก = ใช้จ่ายเกินงบ หรือใช้จ่ายโดยไม่มีงบ (“ไม่มีงบ”)
          {t.unreconciled != null && <> · รวมโครงการ {fmtTHB(t.unreconciled)} บาท</>}
          <br />
          element ที่ไม่ใช่เหล็กแผ่น (MAT-PLT) ยังไม่มีปริมาณออกแบบ จึงถือ V3 = V1
        </div>
      </div>
      {data.plate && <PlateCard plate={data.plate} planLossPct={data.plan_loss_pct} />}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontSize: 11, color: '#8E8E8E' }}>{label}</div>
      <div style={{ fontSize: 16, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
    </div>
  )
}

function V1Header({ code, v1 }: { code: string; v1: ProjectVersions['v1'] }) {
  const canUpdate = usePermission('costs', 'update')
  const freeze = useFreezeV1(code)
  const unfreeze = useUnfreezeV1(code)
  const [mode, setMode] = useState<'freeze' | 'unfreeze' | null>(null)
  const [note, setNote] = useState('')

  const chip = v1.status === 'FROZEN'
    ? <span style={pill('#E6F4EC', '#1E7F4F')}><Lock size={10} style={{ display: 'inline', marginRight: 4 }} />V1 ตรึงแล้ว · {fmtDate(v1.frozen_at)}</span>
    : v1.status === 'OPEN'
      ? <span style={pill('#FFF4E0', '#A15C00')}>V1 ยังไม่ตรึง</span>
      : <span style={pill('#F5F5F5', '#8E8E8E')}>V1 ไม่มีงบ</span>

  const close = () => { setMode(null); setNote('') }
  async function submit() {
    try {
      if (mode === 'freeze') { await freeze.mutateAsync(note.trim() || undefined); toast.success('ตรึง V1 แล้ว') }
      else { await unfreeze.mutateAsync(note.trim()); toast.success('ยกเลิกการตรึง V1 แล้ว') }
      close()
    } catch (e) {
      toast.error(getErrorMessage(e, mode === 'freeze' ? 'ตรึง V1 ไม่สำเร็จ' : 'ยกเลิกการตรึงไม่สำเร็จ'))
    }
  }
  const busy = freeze.isPending || unfreeze.isPending

  return (
    <div style={{ padding: '12px 16px' }}>
      <div className="flex items-center justify-between" style={{ gap: 12, flexWrap: 'wrap' }}>
        <div className="flex items-center">
          <span style={{ fontSize: 14, fontWeight: 600 }}>เวอร์ชันต้นทุน V1 → V3 → V4</span>
          {chip}
        </div>
        {canUpdate && !mode && v1.status === 'OPEN' && (
          <button onClick={() => setMode('freeze')} className="flex items-center gap-1.5" style={btn('#1F1F1F', '#fff')}><Lock size={13} />ตรึง V1</button>
        )}
        {canUpdate && !mode && v1.status === 'FROZEN' && (
          <button onClick={() => setMode('unfreeze')} className="flex items-center gap-1.5" style={btn('#fff', '#1F1F1F', '1px solid #C2C2C2')}><LockOpen size={13} />ยกเลิกการตรึง</button>
        )}
      </div>
      {v1.pin_lost && <div role="alert" style={{ fontSize: 12, color: '#A15C00', marginTop: 6 }}>งบที่ตรึงไว้ถูกยกเลิก ระบบใช้งบล่าสุดแทน กรุณาตรวจและตรึงใหม่</div>}
      {v1.status === 'FROZEN' && v1.note && <div style={{ fontSize: 12, color: '#555', marginTop: 6 }}>หมายเหตุตอนตรึง: {v1.note}</div>}
      {v1.status === 'FROZEN' && <div style={{ fontSize: 11, color: '#8E8E8E', marginTop: 2 }}>V1 อ้างอิง batch #{v1.batch_id} · งบใหม่ที่ post ภายหลังจะไม่เปลี่ยนตัวเลข V1 จนกว่าจะยกเลิกการตรึง</div>}
      {mode && (
        <div style={{ marginTop: 10, padding: 12, background: '#FAFAFA', border: '1px solid #E0E0E0', borderRadius: 6 }}>
          <label style={{ fontSize: 12, color: '#555', display: 'block', marginBottom: 6 }}>
            {mode === 'freeze' ? 'หมายเหตุ (ไม่บังคับ)' : 'เหตุผลที่ยกเลิกการตรึง (จำเป็น)'}
            <input value={note} maxLength={255} onChange={e => setNote(e.target.value)} aria-label={mode === 'freeze' ? 'หมายเหตุ' : 'เหตุผล'}
              style={{ display: 'block', width: '100%', maxWidth: 480, height: 32, padding: '0 8px', marginTop: 4, fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff' }} />
          </label>
          <div className="flex" style={{ gap: 8 }}>
            <button onClick={submit} disabled={busy || (mode === 'unfreeze' && !note.trim())}
              style={{ ...btn(mode === 'freeze' ? '#1F1F1F' : '#C8202A', '#fff'), opacity: busy || (mode === 'unfreeze' && !note.trim()) ? 0.5 : 1 }}>
              {mode === 'freeze' ? 'ยืนยันตรึง V1' : 'ยืนยันยกเลิกการตรึง'}
            </button>
            <button onClick={close} style={btn('#fff', '#1F1F1F', '1px solid #C2C2C2')}>ยกเลิก</button>
          </div>
        </div>
      )}
      {v1.history.length > 1 && (
        <details style={{ marginTop: 8, fontSize: 12, color: '#555' }}>
          <summary style={{ cursor: 'pointer' }}>ประวัติการตรึง ({v1.history.length})</summary>
          {v1.history.map((h, i) => (
            <div key={i} style={{ padding: '2px 0' }}>
              {fmtDate(h.create_date)} · {h.status === 'FROZEN' ? 'ตรึง' : 'ยกเลิกการตรึง'}{h.batch_id ? ` (batch #${h.batch_id})` : ''}{h.total_amount != null ? ` · ${fmtTHB(h.total_amount)}` : ''}{h.note ? ` · ${h.note}` : ''}
            </div>
          ))}
        </details>
      )}
    </div>
  )
}

// Part of the V4−V1 gap that is not split into price / quantity: the whole gap on AMOUNT_ONLY rows, nothing on FULL rows.
const unreconciledOf = (e: VersionElementRow) => (e.var_total == null ? null : e.split === 'AMOUNT_ONLY' ? e.var_total : 0)

function ElementTable({ rows, totals }: { rows: VersionElementRow[]; totals: ProjectVersions['totals'] }) {
  const part = (n: number | null) => <td style={{ ...td, color: n == null ? undefined : varianceColor(n) }}>{signed(n)}</td>
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead>
        <tr>
          <th style={{ ...th, textAlign: 'left' }}>Element</th>
          <th style={th}>V1</th><th style={th}>V3</th><th style={th}>V4</th><th style={th}>V4 − V1</th>
          <th style={th}>ราคา</th><th style={th}>ปริมาณออกแบบ</th><th style={th}>การใช้</th><th style={th}>ยังไม่กระทบ</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(e => (
          <tr key={e.element_id}>
            <td style={{ ...td, textAlign: 'left' }}>
              <span style={{ fontFamily: 'monospace', fontWeight: 600 }}>{e.code}</span>
              <span style={{ color: '#555', marginLeft: 8 }}>{e.name}</span>
              {e.flags.includes('NO_BUDGET') && <span style={pill('#FFF4E0', '#A15C00')}>ไม่มีงบ</span>}
              {e.flags.includes('NO_QTY') && <span style={pill('#F5F5F5', '#555')}>ไม่มีปริมาณเทียบ</span>}
              {e.code === PLATE_CODE && e.v3_source === 'V1' && <span style={pill('#F5F5F5', '#555')}>V3 = V1 (ไม่มีปริมาณ)</span>}
            </td>
            <td style={td}>{fmtTHB(e.v1)}</td>
            <td style={td}>{fmtTHB(e.v3)}</td>
            <td style={{ ...td, fontWeight: 600 }}>{fmtTHB(e.v4)}</td>
            <td style={{ ...td, color: NEUTRAL }}>{signed(e.var_total)}</td>
            {part(e.var_price)}{part(e.var_design_qty)}{part(e.var_usage)}
            <td style={{ ...td, color: unrecColor(unreconciledOf(e)) }}>{signed(unreconciledOf(e))}</td>
          </tr>
        ))}
        <tr style={{ fontWeight: 700 }}>
          <td style={{ ...td, textAlign: 'left' }}>รวม</td>
          <td style={td}>{fmtTHB(totals.v1)}</td><td style={td}>{fmtTHB(totals.v3)}</td><td style={td}>{fmtTHB(totals.v4)}</td>
          <td style={{ ...td, color: NEUTRAL }}>{signed(totals.v4_minus_v1)}</td>
          <td style={td} colSpan={3}>
            <span style={{ fontWeight: 400, color: '#8E8E8E', fontSize: 11 }}>อธิบายได้ </span>{signed(totals.split_explained)}
          </td>
          <td style={{ ...td, color: unrecColor(totals.unreconciled) }}>{signed(totals.unreconciled)}</td>
        </tr>
      </tbody>
    </table>
  )
}

function PlateCard({ plate, planLossPct }: { plate: VersionPlate; planLossPct: number }) {
  const step = (label: string, kg: number | null, sub?: string) => (
    <div style={{ flex: 1, minWidth: 130, padding: '8px 12px', border: '1px solid #E0E0E0', borderRadius: 6, background: '#FAFAFA' }}>
      <div style={{ fontSize: 11, color: '#8E8E8E' }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{kg == null ? '–' : `${fmtTHB(kg)} กก.`}</div>
      {sub && <div style={{ fontSize: 11, color: '#8E8E8E' }}>{sub}</div>}
    </div>
  )
  const arrow = <span aria-hidden style={{ alignSelf: 'center', color: '#8E8E8E' }}>→</span>
  const varBox = (label: string, kg: number | null, thbV: number | null) => (
    <div style={{ minWidth: 200 }}>
      <div style={{ fontSize: 12, color: '#555' }}>{label}</div>
      <div style={{ fontSize: 15, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: kg == null ? undefined : varianceColor(kg) }}>
        {signed(kg)} กก. · {signed(thbV)} บาท
      </div>
    </div>
  )
  return (
    <div style={card}>
      <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 10 }}>
        เหล็กแผ่น (MAT-PLT): V1 → V3 → nesting
        <span style={{ fontWeight: 400, fontSize: 12, color: '#8E8E8E', marginLeft: 8 }}>เผื่อสูญเสีย {fmtPct(planLossPct)}</span>
      </div>
      <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
        {step('V1 งบ', plate.v1_kg, plate.price_thb_per_kg != null ? `${fmt2(plate.price_thb_per_kg)} บาท/กก.` : undefined)}
        {arrow}
        {step('V3 ตาม BOM', plate.v3_kg, plate.bom_net_kg != null ? `net ${fmtTHB(plate.bom_net_kg)} กก. · ${plate.bom_parts} ชิ้น` : 'ยังไม่มี BOM เหล็กแผ่น')}
        {arrow}
        {step('nesting เผื่อไว้', plate.nested_planned_kg, plate.nested_net_kg != null ? `net ${fmtTHB(plate.nested_net_kg)} กก.` : 'ยังไม่มีข้อมูล nesting')}
        {arrow}
        {step('nesting ใช้จริง (gross)', plate.nested_gross_kg)}
      </div>
      <div className="flex" style={{ gap: 24, marginTop: 12, flexWrap: 'wrap' }}>
        {varBox('ส่วนต่างปริมาณออกแบบ (V3 − V1)', plate.design_var_kg, plate.design_var_thb)}
        {varBox('ส่วนต่างการใช้ (ใช้จริง − เผื่อไว้)', plate.usage_var_kg, plate.usage_var_thb)}
        <div style={{ minWidth: 140 }}>
          <div style={{ fontSize: 12, color: '#555' }}>coverage (nesting ÷ BOM)</div>
          <div style={{ fontSize: 15, fontWeight: 700 }}>{fmtPct(plate.coverage_pct)}</div>
        </div>
      </div>
      {plate.bom_parts_no_weight > 0 && (
        <div style={{ fontSize: 12, color: '#A15C00', marginTop: 8 }}>มี {plate.bom_parts_no_weight} ชิ้นใน BOM ที่ไม่มีน้ำหนัก — ไม่ถูกนับใน V3</div>
      )}
      <div style={{ fontSize: 11, color: '#8E8E8E', marginTop: 8 }}>
        คิดด้วยราคา cost sheet จึงเป็นส่วนต่างปริมาณล้วน · coverage ต่ำ = nesting ยังไม่ครบทุกชิ้นใน BOM ส่วนต่างการใช้จึงยังเทียบเฉพาะส่วนที่ตัดแล้ว
      </div>
    </div>
  )
}
