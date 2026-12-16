import { Link } from 'react-router-dom'
import { useCompleteness } from '../../hooks/useCostDashboards'
import type { CompletenessCells, DashCell, DashState } from '../../api/costDashboards'
import { fmt2 } from '../costs/costFormat'
import { Caption, DashTable, Empty, KpiCard, KpiRow, Panel, PanelGrid, QueryState, StatusChip } from './dashKit'
import { dashNum, dashTd, dashTh, monthLabel } from './dashFormat'
import type { BoardProps } from '../../pages/CostDashboards'

const STATE_WORD: Record<DashState, string> = { ok: 'ครบ', warn: 'บางส่วน', bad: 'ไม่มี', na: 'ไม่ใช้' }
const COLUMNS: { key: keyof CompletenessCells; label: string }[] = [
  { key: 'budget', label: 'งบ / V1' },
  { key: 'actual', label: 'ต้นทุนจริง (Allocate)' },
  { key: 'purchase', label: 'Material Progress' },
  { key: 'output', label: 'Production Report' },
  { key: 'usage', label: 'nesting' },
  { key: 'labour_employee', label: 'ค่าแรงพนักงาน' },
]

function Cell({ cell }: { cell: DashCell }) {
  const detail = cell.state === 'na' ? '' : cell.text
  return (
    <Link to="/costs" title={cell.text || STATE_WORD[cell.state]} style={{ display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'flex-start', textDecoration: 'none' }}>
      <StatusChip state={cell.state} text={STATE_WORD[cell.state]} />
      {detail && <span style={{ fontSize: 11, color: '#4B5563' }}>{detail}</span>}
    </Link>
  )
}

export function D8Completeness({ month }: BoardProps) {
  const q = useCompleteness(month)
  const d = q.data
  return (
    <QueryState loading={q.isLoading} error={q.error || (!q.isLoading && !d)} label="ความครบถ้วนของข้อมูล">
      {d && <D8Body d={d} />}
    </QueryState>
  )
}

function D8Body({ d }: { d: NonNullable<ReturnType<typeof useCompleteness>['data']> }) {
  const k = d.kpis
  const budgeted = d.projects.reduce((a, p) => a + p.coverage.budget_elements, 0)
  const withActual = d.projects.reduce((a, p) => a + p.coverage.budget_actual_elements, 0)
  const monthTxt = d.month ? monthLabel(d.month) : '–'
  return (
    <>
      <KpiRow>
        <KpiCard q="3" label="หมวดที่มีงบและมีต้นทุนจริง" value={budgeted ? `${withActual} จาก ${budgeted}` : '–'} sub={budgeted ? 'รวมโครงการที่มีงบ' : 'ยังไม่มีโครงการที่มีงบ'} status={budgeted ? (withActual === budgeted ? 'ok' : withActual === 0 ? 'bad' : 'warn') : 'na'} />
        <KpiCard q="2" label="เดือนที่นำเข้าต้นทุนจริง" value={`${k.actual_months} จาก ${k.expected_months}`} sub="เดือนที่มีต้นทุนจริงอย่างน้อย 1 โครงการ" status={k.expected_months && k.actual_months >= k.expected_months ? 'ok' : k.actual_months === 0 ? 'bad' : 'warn'} />
        <KpiCard q="6" label="อัตรามาตรฐานที่อนุมัติ" value={`${k.rates_approved} จาก ${k.rates_total}`} sub={k.rates_approved < k.rates_total ? 'ที่เหลือยังเป็นสมมติฐาน' : 'อนุมัติครบแล้ว'} status={k.rates_total && k.rates_approved >= k.rates_total ? 'ok' : 'warn'} />
        <KpiCard q="5" label="คำเตือนจากการนำเข้า" value={String(k.import_warnings)} sub="รายการเตือนในไฟล์ที่ post แล้ว" status={k.import_warnings ? 'warn' : 'ok'} />
      </KpiRow>

      <PanelGrid>
        <Panel title="ความครบของข้อมูล: โครงการ × ชนิดข้อมูล" q="1–3" span={2} note={`สถานะตามข้อมูลเดือน ${monthTxt} · คลิกช่องเพื่อไปหน้านำเข้าข้อมูล`}>
          {d.projects.length === 0 ? <Empty /> : (
            <DashTable minWidth={720}>
              <thead>
                <tr>
                  <th scope="col" style={dashTh}>โครงการ</th>
                  {COLUMNS.map(c => <th key={c.key} scope="col" style={dashTh}>{c.label}</th>)}
                  <th scope="col" style={{ ...dashTh, ...dashNum }}>คะแนน</th>
                </tr>
              </thead>
              <tbody>
                {d.projects.map(p => (
                  <tr key={p.project_code}>
                    <th scope="row" style={{ ...dashTd, textAlign: 'left', fontWeight: 600 }}>{p.project_code} <span style={{ fontWeight: 400, color: '#4B5563' }}>{p.name}</span></th>
                    {COLUMNS.map(c => <td key={c.key} style={dashTd}><Cell cell={p.cells[c.key]} /></td>)}
                    <td style={{ ...dashTd, ...dashNum }}>{p.score_pct == null ? '–' : `${fmt2(p.score_pct)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </DashTable>
          )}
          <Caption>คะแนน = (ครบ + ½ × บางส่วน) ÷ ช่องที่ใช้ — ช่อง "ไม่ใช้" ไม่นับ</Caption>
        </Panel>

        <Panel title="เดือนที่นำเข้าข้อมูล" q="2" note="ทุกเดือนตั้งแต่ข้อมูลแรกถึงล่าสุด">
          {d.by_month.length === 0 ? <Empty /> : (
            <DashTable minWidth={300}>
              <thead><tr><th scope="col" style={dashTh}>เดือน</th><th scope="col" style={dashTh}>ต้นทุนจริง</th><th scope="col" style={dashTh}>ผลผลิต</th></tr></thead>
              <tbody>
                {d.by_month.map(m => (
                  <tr key={m.period}>
                    <th scope="row" style={{ ...dashTd, textAlign: 'left', fontWeight: 600 }}>{monthLabel(m.period)}</th>
                    <td style={dashTd}><StatusChip state={m.actual !== 0 ? 'ok' : 'bad'} text={m.actual !== 0 ? 'มี' : 'ไม่มี'} /></td>
                    <td style={dashTd}><StatusChip state={m.output !== 0 ? 'ok' : 'bad'} text={m.output !== 0 ? 'มี' : 'ไม่มี'} /></td>
                  </tr>
                ))}
              </tbody>
            </DashTable>
          )}
        </Panel>

        <Panel title="จุดผิดในไฟล์ต้นทาง" q="5" note={d.issues.length >= 100 ? 'แสดง 100 รายการแรก' : undefined}>
          {d.issues.length === 0 ? <Empty text="ไม่มีคำเตือนจากการนำเข้า" /> : (
            <DashTable minWidth={420}>
              <thead><tr><th scope="col" style={dashTh}>ไฟล์</th><th scope="col" style={dashTh}>ปัญหา</th><th scope="col" style={dashTh}>ผู้แก้</th></tr></thead>
              <tbody>
                {d.issues.map((i, n) => (
                  <tr key={`${i.batch_id}-${n}`}>
                    <td style={dashTd}>{i.file_name}</td>
                    <td style={{ ...dashTd, whiteSpace: 'normal' }}>{i.message}</td>
                    <td style={dashTd} title="ยังไม่มีการระบุผู้รับผิดชอบ">–</td>
                  </tr>
                ))}
              </tbody>
            </DashTable>
          )}
        </Panel>
      </PanelGrid>
    </>
  )
}
