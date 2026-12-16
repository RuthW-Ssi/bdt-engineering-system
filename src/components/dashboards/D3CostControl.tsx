import { Link } from 'react-router-dom'
import { useProjectCost, useProjectVersions } from '../../hooks/useCosts'
import type { ProjectCostDetail, ProjectVersions } from '../../api/costs'
import { fmt2, fmtPct, fmtTHB } from '../costs/costFormat'
import { buildD3Rows, type D3Variance } from './d3Rows'
import { Bars, Caption, DashTable, Empty, KpiCard, KpiRow, Panel, PanelGrid, QueryState, StatusChip } from './dashKit'
import { PALETTE, dashNum, dashTd, dashTh, orDash } from './dashFormat'
import type { BoardProps } from '../../pages/CostDashboards'

export function D3CostControl({ project }: BoardProps) {
  const cost = useProjectCost(project ?? '')
  const ver = useProjectVersions(project ?? '')
  const loading = !project || cost.isLoading || ver.isLoading
  return (
    <QueryState loading={loading} error={cost.error || ver.error || (!loading && (!cost.data || !ver.data))} label="ต้นทุนโครงการ">
      {cost.data && ver.data && <D3Body detail={cost.data} versions={ver.data} />}
    </QueryState>
  )
}

const v1Chip = (s: ProjectVersions['v1']['status']) =>
  s === 'FROZEN' ? { state: 'ok' as const, text: 'V1 ตรึงแล้ว' } : s === 'OPEN' ? { state: 'warn' as const, text: 'V1 ยังไม่ตรึง' } : { state: 'na' as const, text: 'V1 ไม่มีงบ' }

function varianceText(v: D3Variance): string {
  if (v.kind === 'out') return 'นอกงบ'
  if (v.kind === 'hidden') return 'ยังไม่แสดง'
  return v.value == null ? '–' : `${v.value > 0 ? '+' : ''}${fmtTHB(v.value)}`
}

function D3Body({ detail, versions }: { detail: ProjectCostDetail; versions: ProjectVersions }) {
  const s = detail.summary
  const cov = s.coverage
  const t = versions.totals
  const rows = buildD3Rows(detail, versions)
  const chip = v1Chip(versions.v1.status)
  const periods = cov.actual_periods.length ? cov.actual_periods.join(', ') : null
  const plate = versions.plate
  const code = detail.project.project_code
  return (
    <>
      {!cov.complete && (
        <div role="status" style={{ background: '#FDF2E3', color: '#7A3B05', borderRadius: 8, padding: '10px 14px', fontSize: 13 }}>
          {periods ? `ต้นทุนจริงมีเฉพาะ ${periods}` : 'ยังไม่มีต้นทุนจริง'} — ยังสรุปเกิน/ไม่เกินงบไม่ได้
        </div>
      )}
      <KpiRow>
        <KpiCard q="1" label="งบ V1" value={orDash(t.v1, fmtTHB)} sub={chip.text} status={chip.state} />
        <KpiCard q="2" label="ต้นทุนที่ทราบ (V4)" value={`${fmtTHB(s.known_cost)} บาท`} sub="บัญชี หรือ ยอดสั่งซื้อถ้ายังไม่มีบัญชี (สะสม)" status={cov.complete ? null : 'warn'} />
        <KpiCard q="3" label="V4 − V1" value={cov.complete ? orDash(t.v4_minus_v1, v => `${v > 0 ? '+' : ''}${fmtTHB(v)}`) : 'ยังไม่แสดง'} sub={cov.complete ? 'ส่วนต่างเทียบงบที่ตรึง' : 'จะแสดงเมื่อทุกหมวดที่มีงบมีต้นทุนจริง'} status={cov.complete ? null : 'na'} />
        <KpiCard q="3" label="หมวดที่มีงบและมีต้นทุนจริง" value={`${cov.budget_actual_elements} จาก ${cov.budget_elements}`} sub={cov.budget_purchase_only_elements ? `อีก ${cov.budget_purchase_only_elements} หมวดมีแค่ยอดสั่งซื้อ` : 'ข้อมูลสะสมทุกเดือน'} status={cov.budget_elements === 0 ? 'na' : cov.complete ? 'ok' : cov.budget_actual_elements === 0 ? 'bad' : 'warn'} />
      </KpiRow>

      <PanelGrid>
        <Panel title="สะพาน V1 → V4: ส่วนต่างมาจากไหน" q="4" note="ข้อมูลสะสม · การใช้เหล็กแผ่นเป็นมุมมองปริมาณ ไม่รวมใน V4">
          <ol aria-label="ขั้นของสะพาน V1 ถึง V4" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
            {[
              ['V1 งบ', orDash(t.v1, fmtTHB)],
              ['ราคา', '– รอ PO จาก Odoo'],
              ['ปริมาณออกแบบ (V3 − V1)', orDash(t.v3_minus_v1, v => `${v > 0 ? '+' : ''}${fmtTHB(v)}`)],
              ['การใช้จริง (เหล็กแผ่น) — มุมมองปริมาณ ไม่รวมใน V4', orDash(plate?.usage_var_thb, v => `${v > 0 ? '+' : ''}${fmtTHB(v)}`)],
              ['V4 ต้นทุนที่ทราบ', fmtTHB(t.v4)],
              ['ยังไม่กระทบ (unreconciled)', t.unreconciled == null ? 'ยังไม่เกิด' : fmtTHB(t.unreconciled)],
            ].map(([l, v]) => (
              <li key={l} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 13, borderBottom: '1px solid #EEF0F3', paddingBottom: 4 }}><span>{l}</span><b style={{ fontVariantNumeric: 'tabular-nums' }}>{v}</b></li>
            ))}
          </ol>
          <Bars ariaLabel="เปรียบเทียบ V1 V3 V4 (บาท)" data={[{ label: 'V1', value: t.v1 }, { label: 'V3', value: t.v3 }, { label: 'V4', value: t.v4, color: PALETTE.acc }]} format={fmtTHB} />
        </Panel>

        <Panel title="ส่วนต่างเหล็กแผ่น: ใช้จริงเทียบ BOM" q="5" note={`เผื่อเสียตามแผน ${fmt2(versions.plan_loss_pct)}% · จาก nesting`}>
          {!plate ? <Empty text="ไม่มีเหล็กแผ่นในงบโครงการนี้" /> : (
            <DashTable minWidth={300}>
              <tbody>
                {[
                  ['เหล็กแผ่นตามงบ V1 (กก.)', orDash(plate.v1_kg, fmtTHB)],
                  ['น้ำหนักสุทธิตาม BOM (กก.)', orDash(plate.bom_net_kg, fmtTHB)],
                  ['น้ำหนักที่ nesting แล้ว (กก.)', orDash(plate.nested_net_kg, fmtTHB)],
                  ['ความครอบคลุม nesting', orDash(plate.coverage_pct, fmtPct)],
                  ['ราคาเฉลี่ยตามงบ (บาท/กก.)', orDash(plate.price_thb_per_kg, fmt2)],
                  ['ใช้เกินเผื่อ (กก.)', orDash(plate.usage_var_kg, fmtTHB)],
                  ['มูลค่าที่ใช้เกินเผื่อ (บาท)', plate.usage_var_thb == null ? '– ไม่มีงบ/ราคา' : fmtTHB(plate.usage_var_thb)],
                ].map(([l, v]) => <tr key={l}><th scope="row" style={{ ...dashTd, textAlign: 'left', fontWeight: 400 }}>{l}</th><td style={{ ...dashTd, ...dashNum }}>{v}</td></tr>)}
              </tbody>
            </DashTable>
          )}
        </Panel>

        <Panel title="ต้นทุนตามหมวด" q="1–3" span={2} note="ข้อมูลสะสมทุกเดือน">
          <DashTable minWidth={860}>
            <thead>
              <tr>
                <th scope="col" style={dashTh}>หมวด</th>
                {['V1 งบ', 'V3 ตาม BOM', 'V4 ที่ทราบ', 'ยอดสั่งซื้อ (PO)', 'ส่วนต่าง'].map(h => <th key={h} scope="col" style={{ ...dashTh, ...dashNum }}>{h}</th>)}
                <th scope="col" style={dashTh}>ข้อมูล</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.element_id}>
                  <th scope="row" style={{ ...dashTd, textAlign: 'left', fontWeight: 600 }}>{r.code} <span style={{ fontWeight: 400, color: '#4B5563' }}>{r.name}</span></th>
                  <td style={{ ...dashTd, ...dashNum }}>{orDash(r.v1, fmtTHB)}</td>
                  <td style={{ ...dashTd, ...dashNum }}>{orDash(r.v3, fmtTHB)}</td>
                  <td style={{ ...dashTd, ...dashNum }}>{orDash(r.v4, fmtTHB)}</td>
                  <td style={{ ...dashTd, ...dashNum }}>{r.purchase ? fmtTHB(r.purchase) : '–'}</td>
                  <td style={{ ...dashTd, ...dashNum }}>{varianceText(r.variance)}</td>
                  <td style={dashTd}><StatusChip {...r.chip} /></td>
                </tr>
              ))}
            </tbody>
          </DashTable>
          <Caption><Link to={`/costs/${encodeURIComponent(code)}`} style={{ color: PALETTE.acc }}>ดูบรรทัดต้นทาง</Link> · ส่วนต่างจะแสดงเมื่อทุกหมวดที่มีงบมีต้นทุนจริง</Caption>
        </Panel>
      </PanelGrid>
    </>
  )
}
