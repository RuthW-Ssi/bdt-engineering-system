// Test-only fixture (plan §7.2, Q13): the 17 lines of the 2027 sales plan as numbers only — no project or customer
// names. Rates = plan §3.7 + machine counts / utilization of capacity plan v0.1. Used by the capacity-planning specs.
import type { CalcCapacity, CalcLine, CalcStage, CapRate } from '../capacity-calc'

type Row = [number, string, string, number | null, number, number, number, Record<string, number>]
const ROWS: Row[] = [
  [1, 'AirBuild', 'AirBuild', 2000, 82, 48.78999999999999, 0.08, { '2027-01': 13.325, '2027-02': 13.325, '2027-03': 13.325, '2027-04': 8.815 }],
  [2, 'AirPEB', 'AirPEB', 230, 25.2, 17.64, 0.133, { '2027-01': 2.646, '2027-02': 2.646, '2027-03': 5.292, '2027-04': 5.292, '2027-05': 1.7640000000000002 }],
  [3, 'AirTruss', 'AirTruss', 255, 16, 16, 0.07, { '2027-02': 4.8, '2027-03': 6.4, '2027-04': 4.8 }],
  [4, 'AirPEB', 'AirPEB', 63, 6, 6, 0.1354, { '2027-02': 1.7999999999999998, '2027-03': 2.4000000000000004, '2027-04': 1.7999999999999998 }],
  [5, 'AirTruss', 'AirTruss', 185, 62.5, 62.5, 0.1, { '2027-03': 6.25, '2027-04': 6.25, '2027-05': 6.25, '2027-06': 6.25, '2027-07': 6.25, '2027-08': 6.25, '2027-09': 6.25, '2027-10': 6.25, '2027-11': 6.25, '2027-12': 6.25 }],
  [6, 'AirBuild', 'BU-only', 5000, 37.5, 37.5, 0.1, { '2027-03': 3.75, '2027-04': 3.75, '2027-05': 3.75, '2027-06': 3.75, '2027-07': 3.75, '2027-08': 3.75, '2027-09': 3.75, '2027-10': 3.75, '2027-11': 3.75, '2027-12': 3.75 }],
  [7, 'AirPEB', 'AirPEB', 288, 20.5, 20.5, 0.1, { '2027-01': 4.1000000000000005, '2027-02': 6.1499999999999995, '2027-03': 6.1499999999999995, '2027-04': 4.1000000000000005 }],
  [8, 'AirPEB', 'AirPEB', 185, 13, 13, 0.1, { '2027-01': 2.6, '2027-02': 3.9, '2027-03': 3.9, '2027-04': 2.6 }],
  [9, 'AirPEB', 'AirPEB', 216, 15.375, 15.375, 0.1, { '2027-05': 3.075, '2027-06': 4.6125, '2027-07': 4.6125, '2027-08': 3.075 }],
  [10, 'AirPEB', 'AirPEB', 311, 22.137466902030006, 22.137466902030006, 0.1, { '2027-05': 4.427493380406001, '2027-06': 6.641240070609002, '2027-07': 6.641240070609002, '2027-08': 4.427493380406001 }],
  [11, 'AirPEB', 'AirPEB', 314, 22.3364960282436, 22.3364960282436, 0.1, { '2027-09': 4.467299205648721, '2027-10': 6.70094880847308, '2027-11': 6.70094880847308, '2027-12': 4.467299205648721 }],
  [12, 'AirPEB', 'AirPEB', 288, 20.520355251544572, 20.520355251544572, 0.1, { '2027-09': 4.104071050308915, '2027-10': 6.1561065754633715, '2027-11': 6.1561065754633715, '2027-12': 4.104071050308915 }],
  [13, 'AirDesign', 'AirDesign', 170, 9.5, 9.5, 0.145, { '2027-03': 1.9000000000000001, '2027-04': 2.85, '2027-05': 3.8000000000000003, '2027-06': 0.9500000000000001 }],
  [14, 'AirDesign', 'AirDesign', null, 45, 45, 0.12, { '2027-04': 9, '2027-05': 9, '2027-06': 9, '2027-07': 9, '2027-08': 9 }],
  [15, 'AirDesign', 'AirDesign', null, 60, 60, 0.12, { '2027-07': 10, '2027-08': 10, '2027-09': 10, '2027-10': 10, '2027-11': 10, '2027-12': 10 }],
  [16, 'AirPEB', 'AirPEB', null, 200, 200.00000000000003, 0.12, { '2027-01': 22.22222222222222, '2027-02': 22.22222222222222, '2027-03': 22.22222222222222, '2027-05': 22.22222222222222, '2027-06': 22.22222222222222, '2027-07': 22.22222222222222, '2027-10': 22.22222222222222, '2027-11': 22.22222222222222, '2027-12': 22.22222222222222 }],
  [17, 'AirPEB', 'AirPEB', null, 80, 75.2, 0.12, { '2027-06': 11.428571428571429, '2027-07': 11.428571428571429, '2027-08': 11.428571428571429, '2027-09': 11.428571428571429, '2027-10': 11.428571428571429, '2027-11': 11.428571428571429, '2027-12': 6.628571428571429 }],
]
const MONTHS_2027 = Array.from({ length: 12 }, (_, i) => `2027-${String(i + 1).padStart(2, '0')}`)

export const LINES_2027: CalcLine[] = ROWS.map(([no, type, profile, t, mb, plan, gp, rev]) => ({
  id: 100 + no, line_no: no, product_type: type, stage_profile: profile, firmness: t ? 'FIRM' : 'TARGET',
  tons_total: t, value_mb_total: mb, value_mb_plan: plan, gp_pct: gp, tons_plan: null, tons_basis: null,
  monthly_revenue: Object.fromEntries(MONTHS_2027.map(m => [m, rev[m] ?? 0])), // the parser keeps every month column
  priority_rank: null,
}))

export const STAGES: CalcStage[] = [
  { id: 1, code: 'PLATE_CUT' }, { id: 2, code: 'PIPE_CUT' }, { id: 3, code: 'BUILD_UP' }, { id: 4, code: 'FIT_WELD' }, { id: 5, code: 'PAINT' },
]

const r = (rate_code: string, product_type: string, process: string, rate_type: string, uom: string, value: number, basis = 'ASSUMPTION'): CapRate =>
  ({ rate_code, version: 1, product_type, process, rate_type, uom, value, basis, source_ref: 'fixture' })
const SHARES: Array<[string, string, number[]]> = [
  ['PEB', 'AirPEB', [80, 0, 60, 100]], ['DSN', 'AirDesign', [80, 0, 60, 100]], ['BLD', 'AirBuild', [80, 0, 60, 100]],
  ['TRS', 'AirTruss', [20, 70, 0, 100]], ['BUO', 'BU-only', [100, 0, 100, 0]],
]
const SHORT = [['PLT', 'PLATE_CUT'], ['PIP', 'PIPE_CUT'], ['BU', 'BUILD_UP'], ['FIT', 'FIT_WELD']]
export const RATES_2027: CapRate[] = [
  ...SHARES.flatMap(([k, pt, v]) => SHORT.map(([s, stage], i) => r(`CAP-SHR-${k}-${s}`, pt, stage, 'STAGE_SHARE', '%', v[i]))),
  r('CAP-THR-PLATE', 'ALL', 'PLATE_CUT', 'THROUGHPUT', 'kg/h', 927, 'ACTUAL'),
  r('CAP-UTL-PLATE', 'ALL', 'PLATE_CUT', 'UTILIZATION', 'ratio', 0.6),
  r('CAP-MCH-PLATE', 'ALL', 'PLATE_CUT', 'MACHINES', 'unit', 2, 'ACTUAL'),
  r('CAP-THR-PIPE', 'ALL', 'PIPE_CUT', 'THROUGHPUT', 'kg/h', 175.147630),
  r('CAP-UTL-PIPE', 'ALL', 'PIPE_CUT', 'UTILIZATION', 'ratio', 1),
  r('CAP-MCH-PIPE', 'ALL', 'PIPE_CUT', 'MACHINES', 'unit', 3, 'ACTUAL'),
  r('CAP-THR-BU', 'ALL', 'BUILD_UP', 'THROUGHPUT', 'kg/h', 563.038073),
  r('CAP-UTL-BU', 'ALL', 'BUILD_UP', 'UTILIZATION', 'ratio', 1),
  r('CAP-MCH-BU', 'ALL', 'BUILD_UP', 'MACHINES', 'unit', 1, 'ACTUAL'),
  r('CAP-CAP-FIT', 'ALL', 'FIT_WELD', 'MAX_CAPACITY', 't/month', 108.333333, 'ACTUAL'),
  r('CAP-HRS-SHIFT', 'ALL', 'ALL', 'HOURS_PER_SHIFT', 'h', 7.58),
  r('CAP-DAYS-MONTH', 'ALL', 'ALL', 'WORK_DAYS', 'day', 26),
  r('CAP-THBT-PEB', 'AirPEB', 'ALL', 'THB_PER_TON', 'THB/t', 76554),
  r('CAP-THBT-DSN', 'AirDesign', 'ALL', 'THB_PER_TON', 'THB/t', 55882),
]

const rateCap = (stage_id: number, rate_kg_h: number, machines: number, utilization: number, shifts = 1): CalcCapacity =>
  ({ stage_id, period: 'ALL', method: 'RATE', rate_kg_h, machines, shifts, hours_per_shift: 7.58, work_days: 26, utilization, direct_ton: null })
const direct = (stage_id: number, direct_ton: number): CalcCapacity =>
  ({ stage_id, period: 'ALL', method: 'DIRECT', rate_kg_h: null, machines: null, shifts: null, hours_per_shift: null, work_days: null, utilization: null, direct_ton })

// S1: 1 shift. S2: 2 shifts on plate, pipe, BU; fit-up DIRECT 130 t/month. Paint: no row (unknown).
export const CAP_S1: CalcCapacity[] = [rateCap(1, 927, 2, 0.6), rateCap(2, 175.148, 3, 1), rateCap(3, 563.038, 1, 1), direct(4, 108.333)]
export const CAP_S2: CalcCapacity[] = [rateCap(1, 927, 2, 0.6, 2), rateCap(2, 175.148, 3, 1, 2), rateCap(3, 563.038, 1, 1, 2), direct(4, 130)]
export const SCENARIO_2027 = { period_from: '2026-12', period_to: '2027-12', prod_offset_months: 1 }
