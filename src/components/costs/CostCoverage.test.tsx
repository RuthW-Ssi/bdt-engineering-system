import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { CostSummary } from '../../api/costs'
import { coverageLabel, varianceColorFor, varianceView } from './costFormat'
import { CostKpis, CoverageBanner, LabourCard } from './CostCoverage'

const base: CostSummary = {
  estimate_cost: 0, budget_cost: 23597094, actual_cost: 740268, purchase_cost: 11214057, known_cost: 11954325, variance: -22856826,
  budget_used_pct: 3.1, contract_value: 25250000, budget_margin: 1652906, budget_margin_pct: 6.5, actual_margin: null,
  coverage: { budget_elements: 10, actual_elements: 3, purchase_only_elements: 2, budget_actual_elements: 3, budget_purchase_only_elements: 2, missing: ['SUB-PNT', 'MAT-CON'], actual_periods: ['2026-11'], actual_budget_pct: 4, complete: false },
  weight_kg: 1000, actual_thb_per_kg: null, budget_thb_per_kg: null,
}
const complete: CostSummary = {
  ...base, actual_margin: 500000,
  coverage: { ...base.coverage, actual_elements: 10, purchase_only_elements: 0, budget_actual_elements: 10, budget_purchase_only_elements: 0, missing: [], complete: true },
}

describe('coverage banner + KPIs', () => {
  it('incomplete: banner with missing codes, coverage sub, no actual profit KPI', () => {
    render(<><CoverageBanner s={base} /><CostKpis s={base} /></>)
    expect(screen.getByRole('status').textContent).toContain('ต้นทุนจริงยังเข้าไม่ครบ จึงยังไม่แสดงกำไรจากต้นทุนจริง')
    expect(screen.getByRole('status').textContent).toContain('SUB-PNT, MAT-CON')
    expect(screen.getByRole('status').textContent).toContain('ค่าแรง outsource')
    expect(screen.getByText('ยังไม่ครบ — มี 3 จาก 10 หมวดที่มีงบ · เฉพาะเดือน 2026-11')).toBeTruthy()
    expect(screen.getByText('กำไรตามงบ (V1)')).toBeTruthy()
    expect(screen.getByText('ยอดสั่งซื้อวัสดุ (PO)')).toBeTruthy()
    expect(screen.getByText('ต้นทุนที่ทราบแล้ว')).toBeTruthy()
    expect(screen.queryByText(/กำไรเบื้องต้น/)).toBeNull()
  })

  it('complete: no banner, shows กำไรเบื้องต้น', () => {
    render(<><CoverageBanner s={complete} /><CostKpis s={complete} /></>)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('กำไรเบื้องต้น (สัญญา − ต้นทุนจริง)')).toBeTruthy()
    expect(screen.queryByText(/ยังไม่ครบ —/)).toBeNull()
  })

  it('0X225-style: off-budget actual does not count toward budgeted coverage', () => {
    const s: CostSummary = { ...base, coverage: { ...base.coverage, actual_elements: 3, budget_actual_elements: 0, purchase_only_elements: 3, budget_purchase_only_elements: 3 } }
    render(<><CoverageBanner s={s} /><CostKpis s={s} /></>)
    expect(screen.getByText(/ยังไม่ครบ — มี 0 จาก 10 หมวดที่มีงบ/)).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('บัญชี 0 หมวด · ยอดสั่งซื้อเท่านั้น 3 หมวด (รวม 3 จาก 10 หมวดที่มีงบ) · นอกงบ: บัญชี 3 หมวด')
    expect(coverageLabel(s)).toContain('0/10 หมวด')
  })

  it('no off-budget note when actual == budget actual', () => {
    render(<CoverageBanner s={base} />)
    expect(screen.getByRole('status').textContent).not.toContain('นอกงบ')
  })

  it('complete with tiny actual: amber caveat, nothing green', () => {
    const s: CostSummary = { ...complete, budget_cost: 1000000, actual_cost: 100, variance: -999900, budget_used_pct: 0.01 }
    render(<><CoverageBanner s={s} /><CostKpis s={s} /></>)
    expect(screen.getByText('ทุกหมวดที่มีงบมียอดบัญชีแล้ว · ใช้งบ 0.01% · ยังไม่ยืนยันปิดต้นทุน — อาจยังไม่ใช่กำไรสุดท้าย')).toBeTruthy()
    // the caveat line is amber, not green (variance KPI keeps its existing colour when complete)
    expect(screen.getByText(/ทุกหมวดที่มีงบมียอดบัญชีแล้ว/).style.color).toBe('rgb(161, 92, 0)')
  })

  it('variance: incomplete + under budget is grey with caveat; overrun stays red; complete keeps colours', () => {
    expect(varianceView(base)).toEqual({ color: '#555', caveat: 'ต้นทุนจริงยังไม่ครบ — ยังเทียบงบไม่ได้' })
    expect(varianceView({ ...base, variance: 5 })).toEqual({ color: '#C8202A', caveat: null })
    expect(varianceView(complete)).toEqual({ color: '#1E7F4F', caveat: null })
    render(<CostKpis s={base} />)
    expect(screen.getByText('ต้นทุนจริงยังไม่ครบ — ยังเทียบงบไม่ได้')).toBeTruthy()
  })

  it('varianceColorFor: incomplete never green; over budget red; complete uses green', () => {
    expect(varianceColorFor(-100, false)).toBe('#555') // budget 100 / actual 0
    expect(varianceColorFor(-40, false)).toBe('#555') // partial, under budget
    expect(varianceColorFor(30, false)).toBe('#C8202A')
    expect(varianceColorFor(-40, true)).toBe('#1E7F4F')
    expect(varianceColorFor(30, true)).toBe('#C8202A')
  })

  it('labour card renders the 3 groups', () => {
    render(<LabourCard labour={[
      { group: 'EMPLOYEE', budget: 100, actual: 0 }, { group: 'OUTSOURCE', budget: 0, actual: 325099 }, { group: 'SUBCONTRACT', budget: 50, actual: 0 },
    ]} />)
    for (const t of ['พนักงานบริษัท', 'Outsource ผ่านเอเจนซี่', 'จ้างเหมา', 'ค่าแรง 3 กลุ่ม']) expect(screen.getByText(t)).toBeTruthy()
    expect(screen.getByText('325,099')).toBeTruthy()
  })
})
