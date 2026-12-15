import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, Loader2 } from 'lucide-react'
import { useProjectCost } from '../hooks/useCosts'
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
  const { data, isLoading, error } = useProjectCost(code)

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

      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 24px', background: '#F5F5F5', display: 'flex', flexDirection: 'column', gap: 16 }}>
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
