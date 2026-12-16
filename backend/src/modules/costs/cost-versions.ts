// Cost versions for one project — pure, Prisma-free (plan: costing/plan/versions-plan.md §1).
//   V1 budget  = lines of the counting BUDGET batch (pinned by a FROZEN V1, else the latest posted)
//   V3 eng qty = BOM plate net kg ÷ (1 − plan loss) × V1 plate price (56515 Plate Usage only); other elements V3 = V1
//   V4 actual  = lines of every posted ACTUAL batch
// Revenue is left out of every number. Values are rounded once, at output; totals are sums of rows.

import { round2 } from './cost-rollup'

export const PLATE_ELEMENT = '56515' // Plate Usage account (was MAT-PLT before the account-code change)
export const REVENUE = 'REVENUE'
const PROCURED_MARK = /(?:^|-)(?:lpx|px)\d/i // same rule as bom-upload: bought-in, never cut from plate
const isKg = (uom: string | null) => /^(kg|กก)/i.test((uom ?? '').trim())
const normUom = (uom: string | null) => (isKg(uom) ? 'kg' : (uom ?? '').trim().toLowerCase() || null)

export interface VersionLine { kind: 'BUDGET' | 'ACTUAL'; element_id: number; qty: number | null; uom: string | null; amount: number }
export interface VersionElement { id: number; code: string; name: string; category: string; group_code?: string | null }
export interface ZoneRef { id: number; code: string; label: string | null }

/** One ACTIVE bom_assembly_part link of a BOM_UPLOAD dispatch (the query does status / source / PL filters). */
export interface BomPlateLink { part_id: number; part_mark: string; profile: string | null; weight_kg: number | null; link_qty: number; asm_qty: number; zone_id: number }
export interface BomPlate { net_kg: number; parts: number; parts_no_weight: number; by_zone: Map<number, number> }

/** Plate net kg = Σ assembly qty × link qty × piece weight — each factor once. Procured (LPX/PX) and non-PL parts left out. */
export function bomPlateNet(links: BomPlateLink[], effectiveQty: (q: unknown) => number): BomPlate {
  const parts = new Set<number>()
  const noWeight = new Set<number>()
  const byZone = new Map<number, number>()
  let net = 0
  for (const l of links) {
    if (!(l.profile ?? '').trim().toUpperCase().startsWith('PL') || PROCURED_MARK.test(l.part_mark)) continue
    parts.add(l.part_id)
    if (l.weight_kg == null) { noWeight.add(l.part_id); continue }
    const kg = effectiveQty(l.asm_qty) * l.link_qty * l.weight_kg
    net += kg
    byZone.set(l.zone_id, (byZone.get(l.zone_id) ?? 0) + kg)
  }
  return { net_kg: net, parts: parts.size, parts_no_weight: noWeight.size, by_zone: byZone }
}

interface Side { amount: number; qty: number | null; uom: string | null; kg: number; kgAmount: number }

/** amount; qty only when every line carries qty > 0 in one uom (else null). kg / kgAmount over kg lines only. */
function side(lines: VersionLine[]): Side {
  let amount = 0, qty = 0, kg = 0, kgAmount = 0
  let qtyOk = lines.length > 0
  const uoms = new Set<string | null>()
  for (const l of lines) {
    amount += l.amount
    if (l.qty == null || !(l.qty > 0)) qtyOk = false
    else qty += l.qty
    uoms.add(normUom(l.uom))
    if (isKg(l.uom) && l.qty != null && l.qty > 0) { kg += l.qty; kgAmount += l.amount }
  }
  const uom = uoms.size === 1 ? [...uoms][0] : null
  return { amount, qty: qtyOk && uom ? qty : null, uom: qtyOk ? uom : null, kg, kgAmount }
}

export interface VersionsInput {
  elements: VersionElement[]
  lines: VersionLine[]
  hasBudget: boolean // the project has a counting BUDGET batch
  planLossPct: number
  bom: BomPlate | null
  nested: { net_kg: number; gross_kg: number; plates: number } | null
  actualByZone: { zone_id: number | null; amount: number }[] // V4 cost (revenue already out)
  zones: ZoneRef[]
}

export function computeVersions(input: VersionsInput) {
  const loss = Math.min(Math.max(input.planLossPct, 0), 90) / 100
  const byEl = new Map<number, { b: VersionLine[]; a: VersionLine[] }>()
  for (const l of input.lines) {
    if (!byEl.has(l.element_id)) byEl.set(l.element_id, { b: [], a: [] })
    byEl.get(l.element_id)![l.kind === 'BUDGET' ? 'b' : 'a'].push(l)
  }

  // Plate: V1 kg and price, BOM → V3, nesting → usage.
  const plateEl = input.elements.find(e => e.code === PLATE_ELEMENT)
  const p1Side = plateEl && byEl.has(plateEl.id) ? side(byEl.get(plateEl.id)!.b) : null
  const p1 = p1Side && p1Side.kg > 0 ? p1Side.kgAmount / p1Side.kg : null
  const v1Kg = p1Side && p1Side.kg > 0 ? p1Side.kg : null
  const bom = input.bom && input.bom.parts > 0 ? input.bom : null
  const v3Kg = bom ? bom.net_kg / (1 - loss) : null
  const nested = input.nested && input.nested.plates > 0 ? input.nested : null
  const plannedKg = nested ? nested.net_kg / (1 - loss) : null
  const usageKg = nested ? nested.gross_kg - plannedKg! : null
  const thb = (kg: number | null) => (kg == null || p1 == null ? null : round2(kg * p1))
  const r = (n: number | null) => (n == null ? null : round2(n))
  const zoneOf = new Map(input.zones.map(z => [z.id, z]))

  const plate = !v1Kg && !bom && !nested ? null : {
    v1_kg: r(v1Kg), price_thb_per_kg: r(p1),
    bom_net_kg: bom ? r(bom.net_kg) : null, bom_parts: input.bom?.parts ?? 0, bom_parts_no_weight: input.bom?.parts_no_weight ?? 0,
    v3_kg: r(v3Kg), v3_thb: thb(v3Kg),
    design_var_kg: v3Kg != null && v1Kg != null ? r(v3Kg - v1Kg) : null,
    design_var_thb: v3Kg != null && v1Kg != null ? thb(v3Kg - v1Kg) : null,
    nested_net_kg: nested ? r(nested.net_kg) : null,
    coverage_pct: nested && bom && bom.net_kg > 0 ? r((nested.net_kg / bom.net_kg) * 100) : null,
    nested_planned_kg: r(plannedKg), nested_gross_kg: nested ? r(nested.gross_kg) : null,
    usage_var_kg: r(usageKg), usage_var_thb: thb(usageKg),
    by_zone: bom ? [...bom.by_zone].map(([zone_id, kg]) => ({
      zone_id, code: zoneOf.get(zone_id)?.code ?? null, label: zoneOf.get(zone_id)?.label ?? null,
      bom_net_kg: r(kg), v3_kg: r(kg / (1 - loss)), v3_thb: thb(kg / (1 - loss)),
    })).sort((a, b) => (a.code ?? '').localeCompare(b.code ?? '', 'en', { numeric: true })) : [],
  }

  const rows = input.elements
    .filter(e => e.category !== REVENUE && byEl.has(e.id))
    .map(e => {
      const { b, a } = byEl.get(e.id)!
      const s1 = side(b), s4 = side(a)
      const v1 = input.hasBudget ? s1.amount : null
      const q1 = s1.qty, q4 = s4.qty
      const pr1 = q1 ? s1.amount / q1 : null
      const pr4 = q4 ? s4.amount / q4 : null
      const fromBom = e.code === PLATE_ELEMENT && v3Kg != null && p1 != null
      const v3 = fromBom ? v3Kg! * p1! : v1
      const q3 = fromBom ? v3Kg : q1
      const varTotal = v1 == null ? null : round2(s4.amount - v1)

      // Split only when both sides carry qty in the same uom (and plate V3 is in that uom).
      const full = varTotal != null && q1 != null && q4 != null && s1.uom === s4.uom && (!fromBom || s1.uom === 'kg')
      let design: number | null = null, usage: number | null = null, price: number | null = null
      if (full) {
        // with V3: design = (q3−q1)·p1, usage = (q4−q3)·p1; without: qty variance (q4−q1)·p1 goes to usage, design stays null.
        design = fromBom ? round2((q3! - q1!) * pr1!) : null
        usage = round2((q4! - (fromBom ? q3! : q1!)) * pr1!)
        price = round2(varTotal - (design ?? 0) - usage) // = (p4−p1)·q4; taken as the remainder so parts sum to the satang
      }
      const flags: ('NO_BUDGET' | 'NO_QTY')[] = []
      if (!b.length && a.length) flags.push('NO_BUDGET')
      else if (!full && b.length && a.length) flags.push('NO_QTY')
      return {
        element_id: e.id, code: e.code, name: e.name, category: e.category, group_code: e.group_code ?? null,
        v1: r(v1), v1_qty: r(q1), v1_uom: q1 != null ? s1.uom : null, v1_unit_price: r(pr1),
        v3: r(v3), v3_qty: r(q3), v3_source: (fromBom ? 'BOM' : 'V1') as 'BOM' | 'V1',
        v4: round2(s4.amount), v4_qty: r(q4), v4_unit_price: r(pr4),
        var_total: varTotal, var_price: price, var_design_qty: design, var_usage: usage,
        split: (full ? 'FULL' : 'AMOUNT_ONLY') as 'FULL' | 'AMOUNT_ONLY', flags,
      }
    })

  const sum = (f: (x: (typeof rows)[number]) => number | null) => round2(rows.reduce((s, x) => s + (f(x) ?? 0), 0))
  const v1 = input.hasBudget ? sum(x => x.v1) : null
  const v3 = input.hasBudget ? sum(x => x.v3) : null
  const v4 = sum(x => x.v4)
  const explained = sum(x => (x.split === 'FULL' ? (x.var_price ?? 0) + (x.var_design_qty ?? 0) + (x.var_usage ?? 0) : 0))
  const v4MinusV1 = v1 == null ? null : round2(v4 - v1)

  const zoneIds = new Set<number | null>([...input.actualByZone.map(z => z.zone_id), ...(bom ? bom.by_zone.keys() : [])])
  const byZone = [...zoneIds].map(zone_id => {
    const kg = zone_id == null ? undefined : bom?.by_zone.get(zone_id)
    return {
      zone_id,
      code: zone_id == null ? null : zoneOf.get(zone_id)?.code ?? null,
      label: zone_id == null ? 'ไม่ระบุโซน (ระดับโครงการ)' : zoneOf.get(zone_id)?.label ?? null,
      v3_plate_thb: kg == null ? null : thb(kg / (1 - loss)),
      v4: round2(input.actualByZone.filter(z => z.zone_id === zone_id).reduce((s, z) => s + z.amount, 0)),
    }
  }).sort((a, b) => (a.zone_id == null ? 1 : 0) - (b.zone_id == null ? 1 : 0) || (a.code ?? '').localeCompare(b.code ?? '', 'en', { numeric: true }))

  return {
    plan_loss_pct: round2(loss * 100),
    totals: {
      v1, v3, v4, v4_minus_v1: v4MinusV1,
      v3_minus_v1: v1 == null || v3 == null ? null : round2(v3 - v1),
      budget_used_pct: v1 ? round2((v4 / v1) * 100) : null,
      split_explained: v1 == null ? null : explained,
      unreconciled: v4MinusV1 == null ? null : round2(v4MinusV1 - explained), // mostly budget not yet spent
    },
    by_element: rows,
    plate,
    by_zone: byZone,
  }
}
