import { useProjectCost } from '../../hooks/useCosts'
import { usePurchases } from '../../hooks/useCostDashboards'
import type { ProjectCostDetail } from '../../api/costs'
import type { DashState, PurchaseStatus, Purchases } from '../../api/costDashboards'
import { fmt2, fmtPct, fmtTHB } from '../costs/costFormat'
import { Bars, Caption, DashTable, Empty, KpiCard, KpiRow, Panel, PanelGrid, QueryState, StatusChip } from './dashKit'
import { THRESHOLDS, dashNum, dashTd, dashTh, orDash } from './dashFormat'
import { materialRows } from './d4Rows'
import type { BoardProps } from '../../pages/CostDashboards'

const MAX_ROWS = 50
const STATUS: Record<PurchaseStatus, { state: DashState; text: string }> = {
  late: { state: 'bad', text: 'ส่งช้า' },
  overdue: { state: 'bad', text: 'เลยกำหนด' },
  waiting: { state: 'warn', text: 'รอส่ง' },
  ok: { state: 'ok', text: 'ทันกำหนด' },
  unknown: { state: 'na', text: 'ไม่ทราบกำหนด' },
}

export function D4Material({ project }: BoardProps) {
  const cost = useProjectCost(project ?? '')
  const buys = usePurchases(project ?? '')
  return (
    <QueryState loading={!project || cost.isLoading} error={cost.error || (!cost.isLoading && !!project && !cost.data)} label="วัสดุและจัดซื้อ">
      {cost.data && <D4Body detail={cost.data} purchases={buys.data} purchasesLoading={buys.isLoading} purchasesError={!!buys.error} />}
    </QueryState>
  )
}

function D4Body({ detail, purchases, purchasesLoading, purchasesError }: { detail: ProjectCostDetail; purchases?: Purchases; purchasesLoading: boolean; purchasesError: boolean }) {
  const rows = materialRows(detail)
  const mats = detail.by_element.filter(e => e.category === 'MATERIAL')
  const matBudget = mats.reduce((a, e) => a + e.budget, 0)
  const matOrdered = mats.reduce((a, e) => a + e.purchase, 0)
  const orderedPct = matBudget > 0 ? (matOrdered / matBudget) * 100 : null
  const total = detail.plate_usage.total
  const planYield = 100 - detail.plate_usage.plan_loss_pct
  const yieldBad = total.yield_pct != null && planYield - total.yield_pct > THRESHOLDS.YIELD_RED_PTS
  const dated = !!purchases?.has_dates
  const k = purchases?.kpis
  return (
    <>
      <KpiRow>
        <KpiCard q="1" label="ยอดสั่งซื้อวัสดุ" value={`${fmtTHB(detail.summary.purchase_cost)} บาท`} sub="PO + PR จาก Oracle หรือ Material Progress (ไม่รวมในต้นทุน V4)" />
        <KpiCard q="1" label="สั่งซื้อแล้ว ÷ งบวัสดุ" value={orDash(orderedPct, fmtPct)} sub={orderedPct == null ? 'ไม่มีงบวัสดุ' : `${fmtTHB(matOrdered)} จาก ${fmtTHB(matBudget)} บาท`} status={orderedPct != null && orderedPct > 100 ? 'bad' : null} />
        <KpiCard q="3" label="รายการที่ส่งช้า / เลยกำหนด" value={dated && k ? `${k.late_items ?? 0} รายการ` : '–'} sub={dated && k ? `ยอดรวม ${fmtTHB(k.late_amount)} บาท` : purchasesLoading ? 'กำลังโหลด' : 'ไม่มีข้อมูลวันที่'} status={dated && (k?.late_items ?? 0) > 0 ? 'bad' : null} />
        <KpiCard q="4" label="yield เหล็กแผ่น (สะสม)" value={orDash(total.yield_pct, fmtPct)} sub={total.yield_pct == null ? 'ยังไม่มีข้อมูล nesting' : `แผน ${fmtPct(planYield)}`} status={yieldBad ? 'bad' : null} />
      </KpiRow>

      <PanelGrid>
        <Panel title="สั่งซื้อแล้ว ÷ งบ ตามหมวด" q="1, 4" note="เส้นประ = 100% ของงบ · หมวดที่ไม่มีงบแสดงเฉพาะยอดสั่งซื้อ">
          {rows.length === 0 ? <Empty /> : (
            <>
              <Bars ariaLabel="สั่งซื้อแล้ว เป็นเปอร์เซ็นต์ของงบ ตามหมวด" data={rows.map(r => ({ label: r.code.replace(/^MAT-/, ''), value: r.pct, color: r.over ? '#B42318' : undefined }))} format={n => `${fmt2(n)}%`} refLine={100} />
              <DashTable minWidth={420}>
                <thead><tr><th scope="col" style={dashTh}>หมวด</th><th scope="col" style={{ ...dashTh, ...dashNum }}>งบ</th><th scope="col" style={{ ...dashTh, ...dashNum }}>สั่งซื้อ</th><th scope="col" style={{ ...dashTh, ...dashNum }}>% งบ</th><th scope="col" style={dashTh}>สถานะ</th></tr></thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.code}>
                      <th scope="row" style={{ ...dashTd, textAlign: 'left', fontWeight: 600 }}>{r.code} <span style={{ fontWeight: 400, color: '#4B5563' }}>{r.name}</span></th>
                      <td style={{ ...dashTd, ...dashNum }}>{r.budget > 0 ? fmtTHB(r.budget) : '–'}</td>
                      <td style={{ ...dashTd, ...dashNum }}>{fmtTHB(r.purchase)}</td>
                      <td style={{ ...dashTd, ...dashNum }}>{orDash(r.pct, fmtPct)}</td>
                      <td style={dashTd}>{r.budget <= 0 ? <StatusChip state="na" text="ไม่มีงบ" /> : r.over ? <StatusChip state="bad" text="เกินงบ" /> : <StatusChip state="ok" text="ไม่เกินงบ" />}</td>
                    </tr>
                  ))}
                </tbody>
              </DashTable>
            </>
          )}
        </Panel>

        <Panel title="yield ต่อ lot nesting" q="4" note={`เส้นประ = แผน ${fmtPct(planYield)} (เผื่อเสีย ${fmt2(detail.plate_usage.plan_loss_pct)}%)`}>
          <Bars ariaLabel="yield เหล็กแผ่น ต่อ lot nesting" data={detail.plate_usage.by_lot.map(l => ({ label: l.lot, value: l.yield_pct, color: l.yield_pct != null && planYield - l.yield_pct > THRESHOLDS.YIELD_RED_PTS ? '#B42318' : undefined }))} format={n => `${fmt2(n)}%`} refLine={planYield} />
        </Panel>

        <Panel title="รายการสั่งซื้อที่ต้องตาม" q="2, 3" span={2} note="ตามไฟล์ยอดผูกพันล่าสุด (Oracle PR-PO หรือ Material Progress)">
          {purchasesLoading ? <Empty text="กำลังโหลด" /> : purchasesError || !purchases ? <p role="alert" style={{ margin: 0, color: '#B42318', fontSize: 13 }}>โหลดรายการสั่งซื้อไม่ได้</p> : !purchases.batch ? (
            <Empty text="ยังไม่มียอดผูกพันจัดซื้อที่ post แล้ว" />
          ) : !dated ? (
            <Caption>ไฟล์นี้ไม่มีวันส่งของ: นำเข้า Material Progress เพื่อดูวันที่</Caption>
          ) : (
            <>
              <LeadRow p={purchases} />
              <DashTable minWidth={860}>
                <thead>
                  <tr>
                    {['วัสดุ', 'หมวด', 'ผู้ขาย', 'วันที่ PO', 'ต้องการ', 'ส่งจริง'].map(h => <th key={h} scope="col" style={dashTh}>{h}</th>)}
                    <th scope="col" style={{ ...dashTh, ...dashNum }}>ช้า (วัน)</th><th scope="col" style={{ ...dashTh, ...dashNum }}>ยอด (บาท)</th><th scope="col" style={dashTh}>สถานะ</th>
                  </tr>
                </thead>
                <tbody>
                  {purchases.items.slice(0, MAX_ROWS).map(i => (
                    <tr key={i.row}>
                      <th scope="row" style={{ ...dashTd, textAlign: 'left', fontWeight: 400 }}>{i.description ?? '–'}</th>
                      <td style={dashTd}>{i.element_code ?? '–'}</td>
                      <td style={dashTd}>{i.supplier ?? '–'}</td>
                      <td style={dashTd}>{i.po_date ?? '–'}</td>
                      <td style={dashTd}>{i.plan_delivery ?? '–'}</td>
                      <td style={dashTd}>{i.actual_delivery ?? '–'}</td>
                      <td style={{ ...dashTd, ...dashNum }}>{i.days_late == null ? '–' : i.days_late}</td>
                      <td style={{ ...dashTd, ...dashNum }}>{fmtTHB(i.amount)}</td>
                      <td style={dashTd}><StatusChip {...STATUS[i.status]} /></td>
                    </tr>
                  ))}
                </tbody>
              </DashTable>
              {purchases.items.length > MAX_ROWS && <Caption>แสดง {MAX_ROWS} จาก {purchases.items.length} รายการ (เรียงตามความเร่งด่วน)</Caption>}
            </>
          )}
        </Panel>
      </PanelGrid>
    </>
  )
}

function LeadRow({ p }: { p: Purchases }) {
  const l = p.kpis.lead_days
  const d = (n: number | null | undefined) => (n == null ? '–' : `${n} วัน`)
  return (
    <p style={{ margin: 0, fontSize: 13, color: '#111827' }}>
      ระยะเวลาเฉลี่ย: MOR→PR {d(l?.mor_pr)} · PR→PO {d(l?.pr_po)} · PO→ส่งของ {d(l?.po_delivery)} · ส่งตรงเวลา {orDash(p.kpis.on_time_pct, fmtPct)} · PR ค้างยังไม่ออก PO {p.kpis.pr_stuck == null ? '–' : `${p.kpis.pr_stuck} รายการ`}
    </p>
  )
}
