import { PlateLine, summarizePlateUsage } from './plate-usage'

const line = (p: Partial<PlateLine>): PlateLine => ({
  label: 'f', lot: null, period: '2026-10', quality: 'SM520', thickness_mm: 12,
  plate_kg: 0, gross_kg: 0, net_kg: 0, scrap_kg: 0, loss_kg: 0, ...p,
})

describe('summarizePlateUsage', () => {
  it('compares gross used with net ÷ (1 − plan loss) and values it at the budget price', () => {
    const s = summarizePlateUsage([
      line({ lot: 'Lot 1.1', plate_kg: 1000, gross_kg: 800, net_kg: 690, scrap_kg: 110 }),
      line({ lot: 'Lot 1.2', thickness_mm: 25, plate_kg: 200, gross_kg: 200, net_kg: 184, scrap_kg: 16 }),
    ], 8, 27.5)
    expect(s.total).toMatchObject({ plates: 2, plate_kg: 1200, gross_kg: 1000, net_kg: 874, remnant_kg: 200, yield_pct: 87.4, planned_kg: 950 })
    expect(s.total.variance_kg).toBe(50) // 1000 − 874 / 0.92
    expect(s.total.variance_thb).toBe(1375)
    expect(s.by_lot.map(l => [l.lot, l.variance_kg])).toEqual([['Lot 1.1', 50], ['Lot 1.2', 0]])
    expect(s.by_thickness.map(t => t.grade)).toEqual(['SM520 12 mm', 'SM520 25 mm'])
  })

  it('has no THB without a price and no yield without plates', () => {
    const s = summarizePlateUsage([], 8, null)
    expect(s.total).toMatchObject({ plates: 0, yield_pct: null, variance_thb: null })
    expect(s.price_thb_per_kg).toBeNull()
  })
})
