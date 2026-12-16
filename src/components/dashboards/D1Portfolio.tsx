import { Link } from 'react-router-dom'
import { usePortfolio } from '../../hooks/useCostDashboards'
import type { Portfolio } from '../../api/costDashboards'
import { fmt2, fmtPct, fmtTHB } from '../costs/costFormat'
import { Bars, Caption, DashTable, Empty, KpiCard, KpiRow, Legend, Panel, PanelGrid, QueryState, StatusChip } from './dashKit'
import { PALETTE, dashNum, dashTd, dashTh, monthLabel, orDash } from './dashFormat'
import type { BoardProps } from '../../pages/CostDashboards'

// Proposed thresholds (mirror the backend constants GAP_RED_PTS / DATA_WARN_PCT — proposals, not policy).
export const GAP_RED_PTS = 10
export const DATA_WARN_PCT = 80

export function D1Portfolio({ month }: BoardProps) {
  const q = usePortfolio(month)
  return (
    <QueryState loading={q.isLoading} error={q.error || (!q.isLoading && !q.data)} label="ภาพรวมโครงการ">
      {q.data && <D1Body d={q.data} />}
    </QueryState>
  )
}

const pct = (n: number | null) => orDash(n, v => `${fmt2(v)}%`)

function D1Body({ d }: { d: Portfolio }) {
  const k = d.kpis
  const q = `?month=${encodeURIComponent(d.month ?? '')}`
  const bars = d.projects.flatMap(p => [
    { label: `${p.project_code} ใช้งบ`, value: p.used_pct, color: PALETTE.acc },
    { label: `${p.project_code} งานเสร็จ`, value: p.work_pct, color: PALETTE.ok },
  ])
  return (
    <>
      <KpiRow>
        <KpiCard q="1" label="กำไรตามงบ" value={k.budget_margin == null ? '–' : `${fmtTHB(k.budget_margin)} บาท${k.budget_margin_pct == null ? '' : ` · ${fmt2(k.budget_margin_pct)}%`}`} sub={k.projects_with_budget ? `สัญญา − งบ V1 (${k.projects_with_budget} โครงการที่มีงบ)` : 'ยังไม่มีโครงการที่มีงบ'} status={k.budget_margin == null ? 'na' : null} />
        <KpiCard q="2" label="กำไรคาดการณ์เมื่อจบงาน" value="–" sub="รอยอดผูกพัน PO จาก Odoo (2027)" status="na" />
        <KpiCard q="3" label="ใช้งบแล้ว เทียบ งานเสร็จ" value={`${pct(k.used_pct)} / ${pct(k.work_pct)}`} sub={k.work_pct == null ? 'ยังไม่ได้กรอกความคืบหน้า' : `ต่างกัน ${fmt2(k.gap_pts)} จุด`} status={k.gap_pts != null && k.gap_pts > GAP_RED_PTS ? 'bad' : null} />
        <KpiCard q="4" label="กำหนดการ" value="–" sub="SPI รอแผน baseline" status="na" />
        <KpiCard q="5" label={`ผลผลิตโรงงาน ${monthLabel(d.month)}`} value={k.output_kg > 0 ? `${fmt2(k.output_kg / 1000)} ตัน` : '–'} sub={`ต้นทุนแปรสภาพ ${orDash(k.thb_per_kg, v => `${fmt2(v)} บาท/กก.`)}`} />
        <KpiCard q="6" label="yield เหล็กแผ่น (สะสม)" value={k.yields.length ? k.yields.map(y => orDash(y.yield_pct, v => `${fmt2(v)}%`)).join(' / ') : '–'} sub={k.yields.length ? k.yields.map(y => y.project_code).join(' / ') : 'ยังไม่มีข้อมูล nesting'} />
        <KpiCard q="7" label="ความครบของข้อมูล" value={orDash(k.data_score_pct, fmtPct)} sub="คะแนนเฉลี่ยจาก D8" status={k.data_score_pct == null ? 'na' : k.data_score_pct < DATA_WARN_PCT ? 'warn' : 'ok'} />
      </KpiRow>

      <PanelGrid>
        <Panel title="ทุกโครงการในหน้าเดียว" q="1–4" span={2} note="คลิกชื่อโครงการเพื่อดู D3 · คลิกไฟข้อมูลเพื่อดู D8 · ต้นทุนเป็นข้อมูลสะสม">
          {d.projects.length === 0 ? <Empty /> : (
            <DashTable minWidth={900}>
              <thead>
                <tr>
                  <th scope="col" style={dashTh}>โครงการ</th>
                  <th scope="col" style={{ ...dashTh, ...dashNum }}>มูลค่าสัญญา</th>
                  <th scope="col" style={{ ...dashTh, ...dashNum }}>กำไรตามงบ</th>
                  <th scope="col" style={{ ...dashTh, ...dashNum }}>ใช้งบ / งานเสร็จ</th>
                  <th scope="col" style={{ ...dashTh, ...dashNum }}>yield</th>
                  <th scope="col" style={dashTh}>ต้นทุน</th>
                  <th scope="col" style={dashTh}>กำหนดการ</th>
                  <th scope="col" style={dashTh}>ข้อมูล</th>
                </tr>
              </thead>
              <tbody>
                {d.projects.map(p => (
                  <tr key={p.project_code}>
                    <th scope="row" style={{ ...dashTd, textAlign: 'left', fontWeight: 600 }}>
                      <Link to={`/dashboards/d3?project=${encodeURIComponent(p.project_code)}`} style={{ color: PALETTE.acc }}>{p.project_code}</Link> <span style={{ fontWeight: 400, color: '#4B5563' }}>{p.name}</span>
                    </th>
                    <td style={{ ...dashTd, ...dashNum }}>{p.contract_value ? fmtTHB(p.contract_value) : '–'}</td>
                    <td style={{ ...dashTd, ...dashNum }}>
                      {p.budget_margin == null ? <><span>–</span> <StatusChip state="na" text="ไม่มีงบ" /></> : `${fmtTHB(p.budget_margin)}${p.budget_margin_pct == null ? '' : ` (${fmt2(p.budget_margin_pct)}%)`}`}
                    </td>
                    <td style={{ ...dashTd, ...dashNum }}>{pct(p.used_pct)} / {pct(p.work_pct)}</td>
                    <td style={{ ...dashTd, ...dashNum }}>{p.yield_pct == null ? '–' : <Link to={`/dashboards/d5${q}`} style={{ color: PALETTE.acc }}>{fmt2(p.yield_pct)}%</Link>}</td>
                    <td style={dashTd}><StatusChip {...p.lights.cost} /></td>
                    <td style={dashTd}><StatusChip {...p.lights.schedule} /></td>
                    <td style={dashTd}><Link to={`/dashboards/d8${q}`} style={{ textDecoration: 'none' }}><StatusChip {...p.lights.data} /></Link></td>
                  </tr>
                ))}
              </tbody>
            </DashTable>
          )}
          <Caption>"–" = ยังไม่มีข้อมูลที่ใช้คำนวณ (ไม่มีงบ หรือยังไม่ได้กรอกความคืบหน้า) · ใช้งบ = ต้นทุนที่ทราบ ÷ งบ V1</Caption>
        </Panel>

        <Panel title="เรื่องที่ต้องดูเดือนนี้" note="เรียงเร่งด่วนก่อน · เกณฑ์เป็นข้อเสนอ ยังไม่ใช่นโยบาย">
          {d.alerts.length === 0 ? <Empty text="ไม่มีเรื่องที่ต้องดู" /> : (
            <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 8 }}>
              {d.alerts.map((a, i) => (
                <li key={`${a.project_code}-${a.code}-${i}`} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13 }}>
                  <StatusChip state={a.level} text={a.level === 'bad' ? 'เร่งด่วน' : 'เฝ้าระวัง'} />
                  <span><b>{a.project_code}</b> {a.message}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="ใช้งบแล้ว เทียบ งานเสร็จ ต่อโครงการ" q="1, 3" note="ใช้งบ = ต้นทุนที่ทราบ ÷ งบ V1 · งานเสร็จ = ความคืบหน้าจาก Project Progress · ไม่มีแท่ง = ไม่มีข้อมูล">
          <Bars ariaLabel="ใช้งบ เทียบ งานเสร็จ ต่อโครงการ (เปอร์เซ็นต์)" data={bars} format={n => `${fmt2(n)}%`} />
          <Legend items={[{ label: 'ใช้งบ', color: PALETTE.acc }, { label: 'งานเสร็จ', color: PALETTE.ok }]} />
        </Panel>
      </PanelGrid>
    </>
  )
}
