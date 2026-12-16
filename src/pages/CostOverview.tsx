import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { useProjectCosts } from '../hooks/useCosts'
import { CostImportPanel } from '../components/costs/CostImportPanel'
import { RatesPanel } from '../components/costs/RatesPanel'
import { card, coverageLabel, fmt2, fmtPct, fmtTHB, td, th, varianceView } from '../components/costs/costFormat'

// Project costing level 1 (UAP2026 PJ 1.1.12): cost per project + Excel import.
export function CostOverview() {
  const [tab, setTab] = useState<'projects' | 'import' | 'rates'>('projects')
  const { data, isLoading, isError } = useProjectCosts()
  const navigate = useNavigate()

  return (
    <div className="flex flex-col" style={{ height: 'calc(100vh - 56px)', overflow: 'hidden' }}>
      <div className="bg-white flex items-center justify-between border-b border-chrome-100 px-6" style={{ height: 56, flexShrink: 0 }}>
        <div className="flex items-center gap-3">
          <span style={{ fontSize: 18, fontWeight: 600, color: '#1F1F1F' }}>Project Cost</span>
          <span style={{ background: '#FFF4E0', color: '#A15C00', borderRadius: 999, padding: '2px 10px', fontSize: 11, fontWeight: 600 }}>ระดับ 1 · ร่างเพื่อ UAT</span>
        </div>
        <div className="flex" style={{ gap: 4 }}>
          {(['projects', 'import', 'rates'] as const).map(t => (
            <button key={t} onClick={() => setTab(t)}
              style={{ height: 32, padding: '0 14px', fontSize: 13, fontWeight: 600, borderRadius: 4, cursor: 'pointer',
                border: '1px solid ' + (tab === t ? '#C8202A' : '#E0E0E0'), background: tab === t ? '#FCEBEB' : '#fff', color: tab === t ? '#C8202A' : '#555' }}>
              {t === 'projects' ? 'ต้นทุนรายโครงการ' : t === 'import' ? 'นำเข้าข้อมูล' : 'อัตรามาตรฐาน'}
            </button>
          ))}
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 24px', background: '#F5F5F5' }}>
        {tab === 'import' ? <CostImportPanel /> : tab === 'rates' ? <RatesPanel /> : (
          <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
            {isLoading ? (
              <div className="flex items-center justify-center" style={{ height: 160 }}><Loader2 className="animate-spin" size={20} /></div>
            ) : isError ? (
              <div style={{ padding: 32, textAlign: 'center', color: '#C8202A', fontSize: 13 }}>
                โหลดข้อมูลต้นทุนไม่ได้ — server ที่ต่ออยู่อาจยังไม่มีระบบต้นทุน (ต้อง deploy backend ก่อน)
              </div>
            ) : !data?.length ? (
              <div style={{ padding: 32, textAlign: 'center', color: '#8E8E8E', fontSize: 13 }}>
                ยังไม่มีต้นทุนที่ post — ไปแท็บ “นำเข้าข้อมูล” เพื่ออัปโหลดไฟล์งบประมาณหรือต้นทุนจริง
              </div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={{ ...th, textAlign: 'left' }}>โครงการ</th>
                    <th style={th}>มูลค่าสัญญา</th>
                    <th style={th}>ประมาณการ</th>
                    <th style={th}>งบประมาณ</th>
                    <th style={th}>ต้นทุนจริง</th>
                    <th style={th}>ส่วนต่าง (จริง−งบ)</th>
                    <th style={th}>ใช้งบ</th>
                    <th style={th}>กำไรตามงบ</th>
                    <th style={th}>ความครบต้นทุนจริง</th>
                    <th style={th}>น้ำหนัก (กก.)</th>
                    <th style={th}>บาท/กก. งบ</th>
                    <th style={th}>บาท/กก. จริง</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map(p => {
                    const vv = varianceView(p)
                    return (
                    <tr key={p.id} onClick={() => navigate(`/costs/${encodeURIComponent(p.project_code)}`)} style={{ cursor: 'pointer' }}>
                      <td style={{ ...td, textAlign: 'left' }}>
                        <span style={{ fontFamily: 'monospace', fontWeight: 700, color: '#C8202A' }}>{p.project_code}</span>
                        <span style={{ color: '#555', marginLeft: 8 }}>{p.name}</span>
                      </td>
                      <td style={td}>{p.contract_value ? fmtTHB(p.contract_value) : '–'}</td>
                      <td style={td}>{fmtTHB(p.estimate_cost)}</td>
                      <td style={td}>{fmtTHB(p.budget_cost)}</td>
                      <td style={{ ...td, fontWeight: 600 }}>{fmtTHB(p.actual_cost)}</td>
                      <td style={{ ...td, color: vv.color }}>{p.budget_cost ? fmtTHB(p.variance) : '–'}</td>
                      <td style={{ ...td, color: vv.caveat ? '#A15C00' : undefined }} title={vv.caveat ?? undefined}>{fmtPct(p.budget_used_pct)}</td>
                      <td style={td}>{p.budget_margin == null ? '–' : `${fmtTHB(p.budget_margin)} (${fmtPct(p.budget_margin_pct)})`}</td>
                      <td style={{ ...td, color: p.coverage.complete ? '#555' : '#A15C00' }}>{coverageLabel(p)}</td>
                      <td style={td}>{fmtTHB(p.weight_kg)}</td>
                      <td style={td}>{fmt2(p.budget_thb_per_kg)}</td>
                      <td style={td}>{fmt2(p.actual_thb_per_kg)}</td>
                    </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}
        <div style={{ fontSize: 11, color: '#8E8E8E', marginTop: 10 }}>
          น้ำหนัก = Σ น้ำหนัก × จำนวน ของ assembly ที่ ACTIVE ใน BOM · กำไรตามงบ = มูลค่าสัญญา (REV-CTR จากงบ ถ้าไม่มีใช้ประมาณการ) − งบประมาณ V1 เป็นกำไรตามแผน ยังไม่ใช่กำไรจริง · ความครบต้นทุนจริง = จำนวนหมวดที่มีงบและมียอดบัญชี · ครบ = ทุกหมวดที่มีงบมียอดบัญชีอย่างน้อย 1 รายการ (ยังไม่ใช่การปิดต้นทุน) · ส่วนต่างสีแดง = เกินงบ
        </div>
      </div>
    </div>
  )
}
