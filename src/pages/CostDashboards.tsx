import type { ReactElement } from 'react'
import { Link, Navigate, useParams, useSearchParams } from 'react-router-dom'
import { useProjectCosts } from '../hooks/useCosts'
import { useCompleteness, usePortfolio, useProduction } from '../hooks/useCostDashboards'
import { QuestionStrip } from '../components/dashboards/dashKit'
import { monthLabel } from '../components/dashboards/dashFormat'
import { D1Portfolio } from '../components/dashboards/D1Portfolio'
import { D3CostControl } from '../components/dashboards/D3CostControl'
import { D4Material } from '../components/dashboards/D4Material'
import { D5Production } from '../components/dashboards/D5Production'
import { D8Completeness } from '../components/dashboards/D8Completeness'

export interface BoardProps { month?: string; project?: string }
type Filter = 'month' | 'project'
interface Board { id: string; code: string; title: string; who: string; cadence: string; question: string; filters: Filter[]; Component?: (p: BoardProps) => ReactElement; disabled?: string }

// D2 / D6 / D7 are listed but disabled: the data they need does not exist yet.
const BOARDS: Board[] = [
  { id: 'd1', code: 'D1', title: 'ภาพรวมทุกโครงการ (หน้าผู้บริหาร)', who: 'ผู้บริหาร, Head of BSD', cadence: 'รายเดือน', question: 'กำไรจะเหลือเท่าไร โครงการไหนต้องเข้าไปดู', filters: ['month'], Component: D1Portfolio },
  { id: 'd2', code: 'D2', title: 'สุขภาพโครงการ', who: 'Project Control', cadence: 'รายสัปดาห์', question: '', filters: [], disabled: 'รอข้อมูลงบแยกโซนและอัตรามาตรฐานที่อนุมัติ' },
  { id: 'd3', code: 'D3', title: 'คุมต้นทุน V1 → V4', who: 'Cost Control, บัญชี', cadence: 'รายเดือน', question: 'ต้นทุนจริงต่างจากงบเท่าไร และต่างเพราะอะไร', filters: ['project'], Component: D3CostControl },
  { id: 'd4', code: 'D4', title: 'วัสดุและจัดซื้อ', who: 'Project Control, จัดซื้อ', cadence: 'รายสัปดาห์', question: 'วัสดุมาทันไหม ซื้อเกินงบไหม เหล็กเสียเท่าไร', filters: ['project'], Component: D4Material },
  { id: 'd5', code: 'D5', title: 'ผลผลิตและ productivity ของโรงงาน', who: 'หัวหน้าโรงงาน', cadence: 'รายเดือน (รายวันรอบถัดไป)', question: 'โรงงานผลิตได้เท่าไร ต้นทุนแปรสภาพต่อกิโลเท่าไร', filters: ['month'], Component: D5Production },
  { id: 'd6', code: 'D6', title: 'ความคืบหน้าเทียบแผน', who: 'Project Control', cadence: 'รายสัปดาห์', question: '', filters: [], disabled: 'รอแผนผลิต baseline (ตาราง prod_schedule ยังว่าง)' },
  { id: 'd7', code: 'D7', title: 'แรงงาน 3 กลุ่ม', who: 'Cost Control, หัวหน้าโรงงาน', cadence: 'รายเดือน', question: '', filters: [], disabled: 'มีเฉพาะค่าแรง outsource เดือน พ.ย. — รอข้อมูลพนักงานและจ้างเหมา' },
  { id: 'd8', code: 'D8', title: 'ความครบถ้วนและคุณภาพข้อมูล', who: 'Cost Control, Project Control', cadence: 'รายสัปดาห์ และก่อนปิดงวด', question: 'ปิดงวดเดือนนี้ได้หรือยัง ต้องตามข้อมูลจากใคร', filters: ['month'], Component: D8Completeness },
]

const sel = { font: 'inherit', fontSize: 13, minHeight: 36, padding: '0 12px', border: '1px solid #D1D5DB', borderRadius: 8, background: '#fff', color: '#111827' } as const
const chip = { fontSize: 12, color: '#374151', background: '#F3F4F6', borderRadius: 999, padding: '3px 10px', whiteSpace: 'nowrap' } as const

function MonthSelect({ months, month, onChange }: { months: string[]; month: string | null; onChange: (m: string) => void }) {
  return (
    <label style={{ fontSize: 13, color: '#374151', display: 'flex', alignItems: 'center', gap: 6 }}>
      เดือน
      <select aria-label="เดือน" style={sel} value={month ?? ''} disabled={!months.length} onChange={e => onChange(e.target.value)}>
        {!months.length && <option value="">–</option>}
        {months.map(m => <option key={m} value={m}>{monthLabel(m)} ({m})</option>)}
      </select>
    </label>
  )
}
// One tiny component per endpoint: same query key as the page below, so no extra request.
const D1Month = ({ month, onChange }: { month?: string; onChange: (m: string) => void }) => { const { data } = usePortfolio(month); return <MonthSelect months={data?.months ?? []} month={data?.month ?? null} onChange={onChange} /> }
const D5Month = ({ month, onChange }: { month?: string; onChange: (m: string) => void }) => { const { data } = useProduction(month); return <MonthSelect months={data?.months ?? []} month={data?.month ?? null} onChange={onChange} /> }
const D8Month = ({ month, onChange }: { month?: string; onChange: (m: string) => void }) => { const { data } = useCompleteness(month); return <MonthSelect months={data?.months ?? []} month={data?.month ?? null} onChange={onChange} /> }
const MONTH_SELECT: Record<string, typeof D1Month> = { d1: D1Month, d5: D5Month, d8: D8Month }

export function CostDashboards() {
  const { board: boardId = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const { data: projects } = useProjectCosts()
  const board = BOARDS.find(b => b.id === boardId && !b.disabled)
  if (!board || !board.Component) return <Navigate to="/dashboards/d1" replace />

  const month = params.get('month') ?? undefined
  // Project default: first project that has a budget, else the first one.
  const defaultProject = projects?.find(p => p.budget_cost > 0)?.project_code ?? projects?.[0]?.project_code
  const project = params.get('project') ?? defaultProject
  const setParam = (k: string, v: string) => setParams(prev => { const n = new URLSearchParams(prev); n.set(k, v); return n }, { replace: true })
  const Body = board.Component
  const MonthSel = MONTH_SELECT[board.id]
  const keep = new URLSearchParams(params)
  const tabSearch = (b: Board) => {
    const n = new URLSearchParams()
    if (b.filters.includes('month') && keep.get('month')) n.set('month', keep.get('month')!)
    if (b.filters.includes('project') && keep.get('project')) n.set('project', keep.get('project')!)
    const s = n.toString()
    return s ? `?${s}` : ''
  }

  return (
    <div style={{ background: '#F3F4F6', minHeight: 'calc(100vh - 56px)' }}>
      <div style={{ boxSizing: 'border-box', width: '100%', maxWidth: 1280, margin: '0 auto', padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <p style={{ margin: 0, fontSize: 12, color: '#4B5563' }}>BDT › ต้นทุนและความคืบหน้า › {board.code}</p>
            <h1 style={{ margin: 0, fontSize: 24, color: '#111827' }}>{board.code} {board.title}</h1>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <span style={chip}>ผู้ดู: {board.who}</span>
              <span style={chip}>รอบ: {board.cadence}</span>
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {board.filters.includes('project') && (
              <label style={{ fontSize: 13, color: '#374151', display: 'flex', alignItems: 'center', gap: 6 }}>
                โครงการ
                <select aria-label="โครงการ" style={sel} value={project ?? ''} disabled={!projects?.length} onChange={e => setParam('project', e.target.value)}>
                  {!projects?.length && <option value="">–</option>}
                  {projects?.map(p => <option key={p.project_code} value={p.project_code}>{p.project_code} {p.name}</option>)}
                </select>
              </label>
            )}
            {MonthSel && <MonthSel month={month} onChange={m => setParam('month', m)} />}
          </div>
        </div>

        <QuestionStrip question={board.question} />

        <nav aria-label="เลือกแดชบอร์ด" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {BOARDS.map(b => {
            const style = { fontSize: 13, padding: '6px 12px', borderRadius: 8, border: '1px solid #D1D5DB', textDecoration: 'none' } as const
            if (b.disabled) {
              return <button key={b.id} type="button" disabled title={b.disabled} aria-label={`${b.code} ใช้ไม่ได้: ${b.disabled}`} style={{ ...style, background: '#F3F4F6', color: '#9CA3AF', cursor: 'not-allowed' }}>{b.code}</button>
            }
            const active = b.id === board.id
            return <Link key={b.id} to={`/dashboards/${b.id}${tabSearch(b)}`} aria-current={active ? 'page' : undefined} title={b.title} style={{ ...style, background: active ? '#1F4E79' : '#fff', color: active ? '#fff' : '#1F4E79', fontWeight: active ? 600 : 400 }}>{b.code}</Link>
          })}
        </nav>

        <Body month={month} project={project} />
      </div>
    </div>
  )
}
