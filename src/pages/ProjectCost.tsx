import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { useProjectCost } from '../hooks/useCosts'
import type { ProjectOutput } from '../api/costs'
import { KIND_LABEL, STATUS_STYLE, card, fmt2, fmtPct, fmtTHB, td, th, varianceColor } from '../components/costs/costFormat'

function Kpi({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div style={{ ...card, minWidth: 160, flex: 1 }}>
      <div style={{ fontSize: 12, color: '#8E8E8E' }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 700, color: color ?? '#1A1A1A', fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: '#8E8E8E' }}>{sub}</div>}
    </div>
  )
}

export function ProjectCost() {
  const { code = '' } = useParams()
  const [basis, setBasis] = useState<string | undefined>(undefined)
  const { data, isLoading, error } = useProjectCost(code, basis)

  if (isLoading) return <div className="flex items-center justify-center" style={{ height: 300 }}><Loader2 className="animate-spin" size={20} /></div>
  if (error || !data) return <div style={{ padding: 24, color: '#C8202A' }}>โหลดข้อมูลต้นทุนโครงการ {code} ไม่ได้</div>

  const s = data.summary
  const costRows = data.by_element.filter(e => e.category !== 'REVENUE')
  const total = costRows.reduce((a, e) => ({ estimate: a.estimate + e.estimate, budget: a.budget + e.budget, actual: a.actual + e.actual }), { estimate: 0, budget: 0, actual: 0 })
  const maxPeriod = Math.max(1, ...data.actual_by_period.map(p => Math.abs(p.actual)))

  return (
    <div className="flex flex-col" style={{ height: 'calc(100vh - 56px)', overflow: 'hidden' }}>
      <div className="bg-white flex items-center border-b border-chrome-100 px-6" style={{ height: 56, flexShrink: 0, gap: 12 }}>
        <Link to="/costs" style={{ color: '#8E8E8E', display: 'flex' }}><ArrowLeft size={18} /></Link>
        <span style={{ fontFamily: 'monospace', fontSize: 14, fontWeight: 700, color: '#C8202A' }}>{data.project.project_code}</span>
        <span style={{ fontSize: 18, fontWeight: 600, color: '#1F1F1F' }}>{data.project.name}</span>
        <span style={{ fontSize: 13, color: '#8E8E8E' }}>· ต้นทุนโครงการ</span>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 24px', background: '#F5F5F5', display: 'grid', gap: 16, alignContent: 'start' }}>
        <div className="flex" style={{ gap: 12, flexWrap: 'wrap' }}>
          <Kpi label="งบประมาณ" value={fmtTHB(s.budget_cost)} sub={s.budget_thb_per_kg ? `${fmt2(s.budget_thb_per_kg)} บาท/กก.` : undefined} />
          <Kpi label="ต้นทุนจริง" value={fmtTHB(s.actual_cost)} sub={s.actual_thb_per_kg ? `${fmt2(s.actual_thb_per_kg)} บาท/กก.` : undefined} />
          <Kpi label="ส่วนต่าง (จริง−งบ)" value={s.budget_cost ? fmtTHB(s.variance) : '–'} sub={`ใช้งบ ${fmtPct(s.budget_used_pct)}`} color={varianceColor(s.variance)} />
          <Kpi label="กำไร" value={s.margin == null ? '–' : fmtTHB(s.margin)} sub={s.margin == null ? 'ยังไม่มีมูลค่าสัญญา (REV-CTR)' : `${fmtPct(s.margin_pct)} ของ ${fmtTHB(s.contract_value)}`} />
          <Kpi label="น้ำหนัก (BOM)" value={`${fmtTHB(s.weight_kg)} กก.`} />
        </div>

        <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
          <div style={{ fontSize: 14, fontWeight: 600, padding: '12px 16px' }}>ตาม cost element</div>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ ...th, textAlign: 'left' }}>Element</th>
                <th style={th}>ประมาณการ</th><th style={th}>งบประมาณ</th><th style={th}>จริง</th><th style={th}>ส่วนต่าง</th>
              </tr>
            </thead>
            <tbody>
              {costRows.map(e => (
                <tr key={e.element_id}>
                  <td style={{ ...td, textAlign: 'left' }}>
                    <span style={{ fontFamily: 'monospace', fontWeight: 600 }}>{e.code}</span>
                    <span style={{ color: '#555', marginLeft: 8 }}>{e.name}</span>
                    {e.is_erection && <span style={{ marginLeft: 6, fontSize: 10, color: '#6A4FC7' }}>ติดตั้ง</span>}
                  </td>
                  <td style={td}>{fmtTHB(e.estimate)}</td>
                  <td style={td}>{fmtTHB(e.budget)}</td>
                  <td style={td}>{fmtTHB(e.actual)}</td>
                  <td style={{ ...td, color: varianceColor(e.variance) }}>{fmtTHB(e.variance)}</td>
                </tr>
              ))}
              <tr style={{ fontWeight: 700 }}>
                <td style={{ ...td, textAlign: 'left' }}>รวมต้นทุน</td>
                <td style={td}>{fmtTHB(total.estimate)}</td><td style={td}>{fmtTHB(total.budget)}</td><td style={td}>{fmtTHB(total.actual)}</td>
                <td style={{ ...td, color: varianceColor(total.actual - total.budget) }}>{fmtTHB(total.actual - total.budget)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="flex" style={{ gap: 16, flexWrap: 'wrap' }}>
          <div style={{ ...card, flex: 1, minWidth: 320 }}>
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>ต้นทุนจริงตามโซน</div>
            {data.actual_by_zone.length ? data.actual_by_zone.map(z => (
              <div key={z.zone_id ?? 'none'} className="flex justify-between" style={{ fontSize: 13, padding: '4px 0', borderBottom: '1px solid #F0F0F0' }}>
                <span>{z.code ? <b style={{ marginRight: 6 }}>{z.code}</b> : null}{z.label}</span>
                <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtTHB(z.actual)}</span>
              </div>
            )) : <div style={{ fontSize: 13, color: '#8E8E8E' }}>ยังไม่มีต้นทุนจริง</div>}
            <div style={{ fontSize: 11, color: '#8E8E8E', marginTop: 8 }}>ระดับ 1 รับโซนจากไฟล์ถ้ามี · การปันส่วนลงโซนอัตโนมัติเป็นงานระดับ 2</div>
          </div>
          <div style={{ ...card, flex: 1, minWidth: 320 }}>
            <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>ต้นทุนจริงรายเดือน</div>
            {data.actual_by_period.map(p => (
              <div key={p.period} className="flex items-center" style={{ fontSize: 13, gap: 8, padding: '3px 0' }}>
                <span style={{ width: 64, color: '#555' }}>{p.period}</span>
                <div style={{ flex: 1, background: '#F5F5F5', height: 10, borderRadius: 2 }}>
                  <div style={{ width: `${(Math.abs(p.actual) / maxPeriod) * 100}%`, height: 10, borderRadius: 2, background: p.actual < 0 ? '#1E7F4F' : '#C8202A' }} />
                </div>
                <span style={{ width: 110, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmtTHB(p.actual)}</span>
              </div>
            ))}
            {!data.actual_by_period.length && <div style={{ fontSize: 13, color: '#8E8E8E' }}>ยังไม่มีต้นทุนจริง</div>}
          </div>
        </div>

        <OutputSection output={data.output} onBasis={setBasis} />

        <div style={{ ...card }}>
          <div style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>ไฟล์ที่ใช้คำนวณ</div>
          {data.batches.map(b => (
            <div key={b.id} style={{ fontSize: 12, color: '#555', padding: '2px 0' }}>
              #{b.id} · {KIND_LABEL[b.kind]} · {b.file_name} · <span style={{ color: STATUS_STYLE[b.status].fg }}>{STATUS_STYLE[b.status].label}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

// Level 2 draft: THB/kg per month and actual cost spread over lots by produced weight.
function OutputSection({ output, onBasis }: { output: ProjectOutput; onBasis: (b: string) => void }) {
  const months = output.by_period.filter(p => p.actual || p.basis_kg || Object.keys(p.kg_by_process).length)
  if (!months.length) {
    return (
      <div style={{ ...card, fontSize: 13, color: '#8E8E8E' }}>
        ยังไม่มีข้อมูลผลผลิตของโครงการนี้ — อัปโหลด Production Report ในแท็บนำเข้าข้อมูล และจับคู่ชื่อโครงการในไฟล์ให้ตรงกับรหัสนี้
      </div>
    )
  }
  const basisOptions = output.processes
  const selected = basisOptions.find(p => p.toLowerCase().includes(output.basis)) ?? ''
  return (
    <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
      <div className="flex items-center justify-between" style={{ padding: '12px 16px', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <span style={{ fontSize: 14, fontWeight: 600 }}>ผลผลิตและต้นทุนต่อกก.</span>
          <span style={{ marginLeft: 8, background: '#FFF4E0', color: '#A15C00', borderRadius: 999, padding: '2px 8px', fontSize: 11, fontWeight: 600 }}>ร่างระดับ 2</span>
        </div>
        <label style={{ fontSize: 12, color: '#555' }}>
          นับน้ำหนักจากขั้นงาน{' '}
          <select value={selected} onChange={e => onBasis(e.target.value)}
            style={{ height: 30, padding: '0 8px', fontSize: 12, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff' }}>
            {!selected && <option value="">{output.basis} (ไม่มีในข้อมูล)</option>}
            {basisOptions.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr>
            <th style={{ ...th, textAlign: 'left' }}>เดือน</th>
            <th style={th}>ต้นทุนจริง</th>
            <th style={th}>น้ำหนักขั้นงานที่เลือก (กก.)</th>
            <th style={th}>บาท/กก.</th>
            <th style={{ ...th, textAlign: 'left' }}>น้ำหนักทุกขั้นงาน (กก.)</th>
          </tr>
        </thead>
        <tbody>
          {months.map(p => (
            <tr key={p.period}>
              <td style={{ ...td, textAlign: 'left' }}>{p.period}</td>
              <td style={td}>{fmtTHB(p.actual)}</td>
              <td style={td}>{fmtTHB(p.basis_kg)}</td>
              <td style={{ ...td, fontWeight: 600 }}>{fmt2(p.thb_per_kg)}</td>
              <td style={{ ...td, textAlign: 'left', whiteSpace: 'normal', fontSize: 11, color: '#555' }}>
                {Object.entries(p.kg_by_process).map(([k, v]) => `${k} ${fmtTHB(v)}`).join(' · ') || '–'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ padding: '12px 16px', borderTop: '1px solid #F0F0F0' }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>ปันต้นทุนจริงลง lot ตามน้ำหนักขั้นงานที่เลือก</div>
        {output.by_lot.map(l => (
          <div key={l.lot} className="flex justify-between" style={{ fontSize: 13, padding: '3px 0', borderBottom: '1px solid #F5F5F5' }}>
            <span>{l.lot} <span style={{ color: '#8E8E8E', fontSize: 11 }}>({fmtTHB(l.basis_kg)} กก.)</span></span>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtTHB(l.allocated)}</span>
          </div>
        ))}
        {output.unallocated !== 0 && (
          <div style={{ fontSize: 12, color: '#A15C00', marginTop: 6 }}>
            ปันไม่ได้ {fmtTHB(output.unallocated)} บาท — เดือนที่มีต้นทุนแต่ไม่มีน้ำหนักของขั้นงานที่เลือก ลองเปลี่ยนขั้นงาน
          </div>
        )}
        <div style={{ fontSize: 11, color: '#8E8E8E', marginTop: 8 }}>
          ต้นทุนจริงระดับ 1 ยังไม่รวมค่าวัสดุ · บาท/กก. ภาพรวม {fmt2(output.thb_per_kg)} · lot เป็นชื่อตามไฟล์โรงงาน ยังไม่ผูกกับโซนในแอป · ขั้นงานที่ใช้นับ = ตัดสินตอน UAT
        </div>
      </div>
    </div>
  )
}
