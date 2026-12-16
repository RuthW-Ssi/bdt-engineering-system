import type { CostSummary, LabourGroup, ProjectCostDetail } from '../../api/costs'
import { card, fmt2, fmtPct, fmtTHB, td, th, varianceView } from './costFormat'

export function Kpi({ label, value, sub, color, subColor }: { label: string; value: string; sub?: string; color?: string; subColor?: string }) {
  return (
    <div style={{ ...card, minWidth: 160, flex: 1 }}>
      <div style={{ fontSize: 12, color: '#8E8E8E' }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 700, color: color ?? '#1A1A1A', fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: subColor ?? '#8E8E8E' }}>{sub}</div>}
    </div>
  )
}

const AMBER = '#A15C00'

export function CostKpis({ s }: { s: CostSummary }) {
  const c = s.coverage
  const vv = varianceView(s)
  return (
    <div className="flex" style={{ gap: 12, flexWrap: 'wrap' }}>
      <Kpi label="งบประมาณ" value={fmtTHB(s.budget_cost)} sub={s.budget_thb_per_kg ? `${fmt2(s.budget_thb_per_kg)} บาท/กก.` : undefined} />
      <Kpi label="ต้นทุนจริง (บัญชี)" value={fmtTHB(s.actual_cost)}
        sub={c.complete ? `ทุกหมวดที่มีงบมียอดบัญชีแล้ว · ใช้งบ ${fmtPct(s.budget_used_pct)} · ยังไม่ยืนยันปิดต้นทุน — อาจยังไม่ใช่กำไรสุดท้าย`
          : `ยังไม่ครบ — มี ${c.budget_actual_elements} จาก ${c.budget_elements} หมวดที่มีงบ · เฉพาะเดือน ${c.actual_periods.join(', ') || '–'}`}
        subColor={AMBER} />
      <Kpi label="ยอดสั่งซื้อวัสดุ (PO)" value={fmtTHB(s.purchase_cost)} sub="จากไฟล์ Material Progress · ยอดสั่งซื้อ ไม่ใช่ยอดเบิกใช้" />
      <Kpi label="ต้นทุนที่ทราบแล้ว" value={fmtTHB(s.known_cost)} sub="บัญชี + ยอดสั่งซื้อ (ไม่นับซ้ำ)" />
      <Kpi label="ส่วนต่าง (จริง−งบ)" value={s.budget_cost ? fmtTHB(s.variance) : '–'} sub={vv.caveat ?? `ใช้งบ ${fmtPct(s.budget_used_pct)}`} color={vv.color} subColor={vv.caveat ? AMBER : undefined} />
      <Kpi label="กำไรตามงบ (V1)" value={s.budget_margin == null ? '–' : fmtTHB(s.budget_margin)}
        sub={s.budget_margin == null ? 'ยังไม่มีมูลค่าสัญญา (REV-CTR)' : `${fmtPct(s.budget_margin_pct)} ของมูลค่าสัญญา · เป็นกำไรตามแผน ยังไม่ใช่กำไรจริง`} />
      {c.complete && (
        <Kpi label="กำไรเบื้องต้น (สัญญา − ต้นทุนจริง)" value={s.actual_margin == null ? '–' : fmtTHB(s.actual_margin)} sub="ต้นทุนจริงครบทุกหมวดที่มีงบ" />
      )}
    </div>
  )
}

export function CoverageBanner({ s }: { s: CostSummary }) {
  const c = s.coverage
  if (c.complete) return null
  const have = c.budget_actual_elements + c.budget_purchase_only_elements
  const offBudget = c.actual_elements - c.budget_actual_elements
  return (
    <div role="status" style={{ background: '#FFF4E0', border: '1px solid #F0D9A8', borderRadius: 8, padding: '12px 16px', fontSize: 13, color: AMBER }}>
      <b>ต้นทุนจริงยังเข้าไม่ครบ จึงยังไม่แสดงกำไรจากต้นทุนจริง</b>
      <div style={{ marginTop: 4 }}>
        มีแล้ว: บัญชี {c.budget_actual_elements} หมวด{c.budget_purchase_only_elements ? ` · ยอดสั่งซื้อเท่านั้น ${c.budget_purchase_only_elements} หมวด` : ''} (รวม {have} จาก {c.budget_elements} หมวดที่มีงบ){offBudget > 0 ? ` · นอกงบ: บัญชี ${offBudget} หมวด` : ''}
        {' · '}ยังไม่มี: {c.missing.length ? c.missing.join(', ') : '–'}
      </div>
      <div style={{ marginTop: 4, fontSize: 12 }}>
        ต้นทุนจริงของหมวดที่ไม่มีงบ (เช่น ค่าแรง outsource, ไฟฟ้า, ค่าเสื่อม) ไม่นับว่าครบ — ครบ = ทุกหมวดที่มีงบมียอดบัญชีอย่างน้อย 1 รายการ (ยังไม่ใช่การปิดต้นทุน)
      </div>
    </div>
  )
}

const LABOUR_LABEL: Record<LabourGroup, string> = {
  EMPLOYEE: 'พนักงานบริษัท', OUTSOURCE: 'Outsource ผ่านเอเจนซี่', SUBCONTRACT: 'จ้างเหมา',
}

export function LabourCard({ labour }: { labour: ProjectCostDetail['labour'] }) {
  return (
    <div style={{ ...card, padding: 0, overflowX: 'auto' }}>
      <div style={{ fontSize: 14, fontWeight: 600, padding: '12px 16px' }}>ค่าแรง 3 กลุ่ม</div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead>
          <tr><th style={{ ...th, textAlign: 'left' }}>กลุ่ม</th><th style={th}>งบ</th><th style={th}>จริง</th></tr>
        </thead>
        <tbody>
          {labour.map(l => (
            <tr key={l.group}>
              <td style={{ ...td, textAlign: 'left' }}>{LABOUR_LABEL[l.group]}</td>
              <td style={td}>{fmtTHB(l.budget)}</td>
              <td style={td}>{fmtTHB(l.actual)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
