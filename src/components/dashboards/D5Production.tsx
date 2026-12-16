import { Link } from 'react-router-dom'
import { useProduction } from '../../hooks/useCostDashboards'
import type { Production } from '../../api/costDashboards'
import { fmt2, fmtPct, fmtTHB } from '../costs/costFormat'
import { Caption, DashTable, Empty, KpiCard, KpiRow, Legend, Lines, Panel, PanelGrid, QueryState, StackedBars, StatusChip } from './dashKit'
import { PALETTE, SERIES_COLORS, THRESHOLDS, dashNum, dashTd, dashTh, monthLabel, orDash } from './dashFormat'
import type { BoardProps } from '../../pages/CostDashboards'

const kgOf = (r: Record<string, number>, p: string) => (p in r ? r[p] : null)

export function D5Production({ month }: BoardProps) {
  const q = useProduction(month)
  return (
    <QueryState loading={q.isLoading} error={q.error || (!q.isLoading && !q.data)} label="ผลผลิตและ productivity">
      {q.data && <D5Body d={q.data} />}
    </QueryState>
  )
}

function delta(cur: number | null, prev: number | null, unit: string, f: (n: number) => string): string {
  if (cur == null || prev == null) return 'ไม่มีข้อมูลเดือนก่อนเทียบ'
  const d = cur - prev
  return `${d >= 0 ? '+' : '−'}${f(Math.abs(d))} ${unit} จากเดือนก่อน`
}

function D5Body({ d }: { d: Production }) {
  const p = d.plant
  const ton = (kg: number) => fmt2(kg / 1000)
  const costPeriods = d.trend.filter(t => t.thb_per_kg != null).map(t => monthLabel(t.period))
  const labels = d.trend.map(t => monthLabel(t.period))
  const withYield = d.projects.filter(x => x.yield)
  const partsProjects = d.projects.filter(x => x.thb_per_kg_parts)
  return (
    <>
      <KpiRow>
        <KpiCard q="1" label={`ผลผลิตโรงงาน ${monthLabel(d.month)}`} value={p.output_kg > 0 ? `${ton(p.output_kg)} ตัน` : '–'} sub={p.output_kg > 0 ? delta(p.output_kg / 1000, p.output_kg_prev == null ? null : p.output_kg_prev / 1000, 'ตัน', fmt2) : 'ยังไม่มีผลผลิตเดือนนี้'} />
        <KpiCard q="2" label="ต้นทุนแปรสภาพเฉลี่ย" value={orDash(p.thb_per_kg, v => `${fmt2(v)} บาท/กก.`)} sub={p.thb_per_kg == null ? 'ไม่มีต้นทุนที่ผูกกับผลผลิตเดือนนี้' : delta(p.thb_per_kg, p.thb_per_kg_prev, 'บาท/กก.', fmt2)} />
        <KpiCard q="3" label="ต้นทุนแปรสภาพที่ยังไม่ผูกกับผลผลิต" value={`${fmtTHB(p.unallocated)} บาท`} sub="มีต้นทุนแต่ไม่มี กก. ผลผลิต" status={p.unallocated > 0 ? 'warn' : null} />
        <KpiCard q="4" label="yield เหล็กแผ่น (สะสม)" value={withYield.length ? withYield.map(x => `${fmtPct(x.yield!.yield_pct)}`).join(' / ') : '–'} sub={withYield.length ? `${withYield.map(x => x.project_code).join(' / ')} เทียบแผน` : 'ยังไม่มีข้อมูล nesting'} status={withYield.some(x => (x.yield!.gap_pts ?? 0) > THRESHOLDS.YIELD_RED_PTS) ? 'bad' : null} />
      </KpiRow>

      <PanelGrid>
        <Panel title="กก. ต่อเดือน แยกกระบวนการ" q="1" note="ข้อมูลรายเดือน — รายวันรอบถัดไป">
          <Lines ariaLabel="กก. ต่อเดือน แยกกระบวนการ" labels={labels} series={d.processes.map((pr, i) => ({ name: pr, color: SERIES_COLORS[i % SERIES_COLORS.length], points: d.trend.map(t => kgOf(t.kg_by_process, pr)) }))} />
          <Legend items={d.processes.map((pr, i) => ({ label: pr, color: SERIES_COLORS[i % SERIES_COLORS.length] }))} />
        </Panel>

        <Panel title="ต้นทุนแปรสภาพต่อกิโล รายเดือน (ทั้งโรงงาน)" q="3" note={costPeriods.length ? `มีต้นทุนเฉพาะ ${costPeriods.join(', ')}` : 'ยังไม่มีเดือนที่มีต้นทุนแปรสภาพ'}>
          <StackedBars ariaLabel="ต้นทุนแปรสภาพต่อกิโล รายเดือน" labels={labels} stacks={[
            { name: 'ค่าแรง', color: SERIES_COLORS[0], values: d.trend.map(t => t.thb_per_kg_parts?.labour ?? null) },
            { name: 'เครื่องจักร', color: SERIES_COLORS[1], values: d.trend.map(t => t.thb_per_kg_parts?.machine ?? null) },
            { name: 'ค่าโสหุ้ย', color: SERIES_COLORS[2], values: d.trend.map(t => t.thb_per_kg_parts?.overhead ?? null) },
          ]} />
          <Legend items={[{ label: 'ค่าแรง', color: SERIES_COLORS[0] }, { label: 'เครื่องจักร', color: SERIES_COLORS[1] }, { label: 'ค่าโสหุ้ย', color: SERIES_COLORS[2] }]} />
        </Panel>

        <Panel title={`ส่วนประกอบต้นทุนต่อกิโล แยกโครงการ (${monthLabel(d.month)})`} q="3" note="ค่าแรง / เครื่องจักร / ค่าโสหุ้ย — เฉพาะโครงการที่มีผลผลิต">
          <StackedBars ariaLabel="ส่วนประกอบต้นทุนต่อกิโล แยกโครงการ" labels={partsProjects.map(x => x.project_code)} stacks={[
            { name: 'ค่าแรง', color: SERIES_COLORS[0], values: partsProjects.map(x => x.thb_per_kg_parts!.labour) },
            { name: 'เครื่องจักร', color: SERIES_COLORS[1], values: partsProjects.map(x => x.thb_per_kg_parts!.machine) },
            { name: 'ค่าโสหุ้ย', color: SERIES_COLORS[2], values: partsProjects.map(x => x.thb_per_kg_parts!.overhead) },
          ]} />
          <Legend items={[{ label: 'ค่าแรง', color: SERIES_COLORS[0] }, { label: 'เครื่องจักร', color: SERIES_COLORS[1] }, { label: 'ค่าโสหุ้ย', color: SERIES_COLORS[2] }]} />
        </Panel>

        <Panel title={`yield เหล็กแผ่น เทียบแผน (สะสม)`} q="4" note="จาก nesting ทุกไฟล์ที่นำเข้า — ไม่ขึ้นกับเดือน">
          {withYield.length === 0 ? <Empty /> : (
            <div style={{ display: 'grid', gap: 8 }}>
              {withYield.map(x => {
                const y = x.yield!
                const bad = (y.gap_pts ?? 0) > THRESHOLDS.YIELD_RED_PTS
                return (
                  <div key={x.project_code} style={{ border: '1px solid #E2E5EA', borderRadius: 8, padding: 10, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between' }}>
                    <div><b>{x.project_code}</b> <span style={{ color: '#4B5563', fontSize: 12 }}>{y.plates} แผ่น</span></div>
                    <div style={{ fontSize: 13 }}>yield {fmtPct(y.yield_pct)} · แผน {fmtPct(y.plan_yield_pct)}</div>
                    <div style={{ fontSize: 13 }}>{y.variance_kg == null ? 'ใช้เกินเผื่อ –' : `ใช้เกินเผื่อ ${fmtTHB(y.variance_kg)} กก.`}{y.variance_thb == null ? ' (ไม่มีงบ)' : ` ≈ ${fmtTHB(y.variance_thb)} บาท`}</div>
                    <StatusChip state={y.gap_pts == null ? 'na' : bad ? 'bad' : 'ok'} text={y.gap_pts == null ? 'ไม่มีแผน' : bad ? `ต่ำกว่าแผน ${fmt2(y.gap_pts)} จุด` : 'ตามแผน'} />
                  </div>
                )
              })}
            </div>
          )}
        </Panel>

        <Panel title={`ผลผลิตแยกโครงการ × กระบวนการ (${monthLabel(d.month)})`} q="3" span={2} note="กก. ต่อเดือน · ฐานคำนวณบาท/กก. = กระบวนการที่น้ำหนักมากที่สุดของโครงการ">
          {d.projects.length === 0 ? <Empty /> : (
            <DashTable minWidth={760}>
              <thead>
                <tr>
                  <th scope="col" style={dashTh}>โครงการ</th>
                  {d.processes.map(pr => <th key={pr} scope="col" style={{ ...dashTh, ...dashNum }}>{pr}</th>)}
                  <th scope="col" style={dashTh}>ฐาน</th>
                  <th scope="col" style={{ ...dashTh, ...dashNum }}>ต้นทุนแปรสภาพ (บาท)</th>
                  <th scope="col" style={{ ...dashTh, ...dashNum }}>บาท/กก.</th>
                </tr>
              </thead>
              <tbody>
                {d.projects.map(x => (
                  <tr key={x.project_code}>
                    <th scope="row" style={{ ...dashTd, textAlign: 'left', fontWeight: 600 }}><Link to={`/costs/${encodeURIComponent(x.project_code)}`} style={{ color: PALETTE.acc }}>{x.project_code}</Link></th>
                    {d.processes.map(pr => <td key={pr} style={{ ...dashTd, ...dashNum }}>{orDash(kgOf(x.kg_by_process, pr), fmtTHB)}</td>)}
                    <td style={dashTd}>{x.basis ?? '–'}</td>
                    <td style={{ ...dashTd, ...dashNum }}>{x.conversion.total ? fmtTHB(x.conversion.total) : '–'}</td>
                    <td style={{ ...dashTd, ...dashNum }}>{orDash(x.thb_per_kg, fmt2)}</td>
                  </tr>
                ))}
              </tbody>
            </DashTable>
          )}
          <Caption>"–" = ไม่มีข้อมูลเดือนนี้ หรือไม่มีผลผลิตที่ใช้เป็นฐาน จึงไม่คำนวณบาท/กก.</Caption>
        </Panel>
      </PanelGrid>
    </>
  )
}
