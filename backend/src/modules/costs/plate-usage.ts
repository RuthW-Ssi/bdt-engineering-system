// Steel plate V4 (nesting actual) vs V3 (cost sheet allowance) for one project.
// The cost sheet buys plate as net ÷ (1 − loss %) — 8 % for plate in the 0X225
// cost sheet. For the parts that were actually nested:
//   planned plate  = net ÷ (1 − plan loss)
//   usage variance = gross used − planned plate   (+ = more plate than allowed)
// valued at the budget plate price when the budget line carries kg.

export interface PlateLine {
  label: string; lot: string | null; period: string | null
  quality: string | null; thickness_mm: number | null
  plate_kg: number; gross_kg: number; net_kg: number; scrap_kg: number; loss_kg: number
}

export interface PlateTotals {
  plates: number; plate_kg: number; gross_kg: number; net_kg: number; scrap_kg: number; loss_kg: number
  remnant_kg: number; yield_pct: number | null; planned_kg: number; variance_kg: number; variance_thb: number | null
}

const r2 = (n: number) => Math.round(n * 100) / 100

function totals(lines: PlateLine[], planLoss: number, price: number | null): PlateTotals {
  const t = { plates: lines.length, plate_kg: 0, gross_kg: 0, net_kg: 0, scrap_kg: 0, loss_kg: 0 }
  for (const l of lines) {
    t.plate_kg += l.plate_kg; t.gross_kg += l.gross_kg; t.net_kg += l.net_kg; t.scrap_kg += l.scrap_kg; t.loss_kg += l.loss_kg
  }
  const planned = t.net_kg / (1 - planLoss)
  const variance = t.gross_kg - planned
  return {
    plates: t.plates, plate_kg: r2(t.plate_kg), gross_kg: r2(t.gross_kg), net_kg: r2(t.net_kg),
    scrap_kg: r2(t.scrap_kg), loss_kg: r2(t.loss_kg), remnant_kg: r2(Math.max(0, t.plate_kg - t.gross_kg)),
    yield_pct: t.gross_kg ? r2((t.net_kg / t.gross_kg) * 100) : null,
    planned_kg: r2(planned), variance_kg: r2(variance), variance_thb: price == null ? null : r2(variance * price),
  }
}

function groupBy<K extends string>(lines: PlateLine[], key: (l: PlateLine) => K) {
  const m = new Map<K, PlateLine[]>()
  for (const l of lines) {
    const k = key(l)
    if (!m.has(k)) m.set(k, [])
    m.get(k)!.push(l)
  }
  return m
}

export function summarizePlateUsage(lines: PlateLine[], planLossPct: number, price: number | null) {
  const planLoss = Math.min(Math.max(planLossPct, 0), 90) / 100
  const t = (ls: PlateLine[]) => totals(ls, planLoss, price)
  return {
    plan_loss_pct: r2(planLoss * 100),
    price_thb_per_kg: price == null ? null : r2(price),
    total: t(lines),
    by_lot: [...groupBy(lines, l => l.lot ?? 'ไม่ระบุ lot')]
      .map(([lot, ls]) => ({ lot, ...t(ls) }))
      .sort((a, b) => a.lot.localeCompare(b.lot, 'en', { numeric: true })),
    by_thickness: [...groupBy(lines, l => `${l.quality ?? '?'} ${l.thickness_mm ?? '?'} mm`)]
      .map(([grade, ls]) => ({ grade, thickness_mm: ls[0].thickness_mm ?? 0, ...t(ls) }))
      .sort((a, b) => a.thickness_mm - b.thickness_mm || a.grade.localeCompare(b.grade)),
    by_file: [...groupBy(lines, l => l.label)]
      .map(([label, ls]) => ({ label, lot: ls[0].lot, period: ls[0].period, ...t(ls) }))
      .sort((a, b) => (a.period ?? '').localeCompare(b.period ?? '') || a.label.localeCompare(b.label)),
  }
}
