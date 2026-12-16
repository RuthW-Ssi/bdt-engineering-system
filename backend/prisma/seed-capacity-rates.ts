// Capacity Planning std values (plan capacity-planning/dev-plan-v1.md §3.7) as CAP-* rows of the rate register.
//
//   pnpm seed:capacity-rates                 → insert v1 as DRAFT for every CAP-* code that has no row yet (approve in the Rates panel)
//   pnpm seed:capacity-rates --approve       → same, inserted APPROVED (local / e2e DB only)
//   pnpm seed:capacity-rates --xlsx <file>   → write the "Rate register" workbook instead (for POST /costs/rates/import)
//
// Never overwrites an existing code — a changed value is a new version through the Rates panel.
// Machine counts and pipe / BU utilization are not in plan §3.7: they are the factors of capacity plan v0.1
// (plate 2 machines × 0.6, pipe 3 machines, BU 1 line) and are added so prefill reproduces the v0.1 capacities.
import { PrismaClient } from '@prisma/client'
import * as XLSX from 'xlsx'

const V01 = 'capacity plan v0.1 (2026-12-16)'
const SHARE: Array<[string, string, number[]]> = [
  ['PEB', 'AirPEB', [80, 0, 60, 100]], ['DSN', 'AirDesign', [80, 0, 60, 100]], ['BLD', 'AirBuild', [80, 0, 60, 100]],
  ['TRS', 'AirTruss', [20, 70, 0, 100]], ['BUO', 'BU-only', [100, 0, 100, 0]],
]
const STAGE = [['PLT', 'PLATE_CUT'], ['PIP', 'PIPE_CUT'], ['BU', 'BUILD_UP'], ['FIT', 'FIT_WELD']]
type R = [code: string, product_type: string, process: string, rate_type: string, uom: string, value: number, basis: string, source_ref: string]

export const CAP_RATES: R[] = [
  ...SHARE.flatMap(([k, pt, v]) => STAGE.map(([s, st], i): R => [`CAP-SHR-${k}-${s}`, pt, st, 'STAGE_SHARE', '%', v[i], 'ASSUMPTION', V01])),
  ['CAP-THR-PLATE', 'ALL', 'PLATE_CUT', 'THROUGHPUT', 'kg/h', 927, 'ACTUAL', 'nesting data in system, 3,108 plates'],
  ['CAP-UTL-PLATE', 'ALL', 'PLATE_CUT', 'UTILIZATION', 'ratio', 0.6, 'ASSUMPTION', V01],
  ['CAP-MCH-PLATE', 'ALL', 'PLATE_CUT', 'MACHINES', 'unit', 2, 'ACTUAL', `${V01}: 2 CNC plate machines`],
  ['CAP-THR-PIPE', 'ALL', 'PIPE_CUT', 'THROUGHPUT', 'kg/h', 175.14763, 'ACTUAL', 'Production-Std-Time-Cost-Machines v1.1: 45,083 kg / 257.4 h'],
  ['CAP-UTL-PIPE', 'ALL', 'PIPE_CUT', 'UTILIZATION', 'ratio', 1, 'ASSUMPTION', `${V01}: none applied`],
  ['CAP-MCH-PIPE', 'ALL', 'PIPE_CUT', 'MACHINES', 'unit', 3, 'ACTUAL', `${V01}: 3 pipe machines`],
  ['CAP-THR-BU', 'ALL', 'BUILD_UP', 'THROUGHPUT', 'kg/h', 563.038073, 'ACTUAL', 'Production-Std-Time-Cost-Machines v1.1: 144,926 kg / 257.4 h'],
  ['CAP-UTL-BU', 'ALL', 'BUILD_UP', 'UTILIZATION', 'ratio', 1, 'ASSUMPTION', `${V01}: none applied`],
  ['CAP-MCH-BU', 'ALL', 'BUILD_UP', 'MACHINES', 'unit', 1, 'ACTUAL', `${V01}: 1 SAW line`],
  ['CAP-CAP-FIT', 'ALL', 'FIT_WELD', 'MAX_CAPACITY', 't/month', 108.333333, 'ACTUAL', 'Production Report 2026, BIF: 1,300 t/year'],
  ['CAP-HRS-SHIFT', 'ALL', 'ALL', 'HOURS_PER_SHIFT', 'h', 7.58, 'ASSUMPTION', V01],
  ['CAP-DAYS-MONTH', 'ALL', 'ALL', 'WORK_DAYS', 'day', 26, 'ASSUMPTION', V01],
  ['CAP-THBT-PEB', 'AirPEB', 'ALL', 'THB_PER_TON', 'THB/t', 76554, 'ASSUMPTION', 'avg of named AirPEB lines, Sale plan 2027 REV1'],
  ['CAP-THBT-DSN', 'AirDesign', 'ALL', 'THB_PER_TON', 'THB/t', 55882, 'ASSUMPTION', 'avg of named AirDesign lines (one job), Sale plan 2027 REV1'],
]
const EFFECTIVE_FROM = '2026-12-01'

function writeWorkbook(file: string) {
  const head = ['rate_id', 'product_type', 'process', 'workcenter / input', 'rate_type', 'uom', 'value', 'basis', 'source_period',
    'source_ref', 'sample_size', 'version', 'effective_from', 'change_note']
  const rows = CAP_RATES.map(([c, pt, pr, rt, u, v, b, s]) => [c, pt, pr, null, rt, u, v, b, null, s, null, 'v0.1', EFFECTIVE_FROM, 'capacity planning R1'])
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([head, ...rows]), 'Rate register')
  XLSX.writeFile(wb, file)
  console.log(`wrote ${CAP_RATES.length} rates → ${file}`)
}

async function seed(approve: boolean) {
  const prisma = new PrismaClient()
  try {
    const admin = await prisma.res_users.findFirst({ where: { login: 'admin' }, select: { id: true } })
    const uid = admin?.id ?? 1
    const have = new Set((await prisma.cost_rate.findMany({ where: { rate_code: { startsWith: 'CAP-' } }, select: { rate_code: true } })).map(r => r.rate_code))
    const data = CAP_RATES.filter(([c]) => !have.has(c)).map(([rate_code, product_type, process, rate_type, uom, value, basis, source_ref]) => ({
      rate_code, version: 1, product_type, process, rate_type, uom, value, basis, source_ref, file_version: 'v0.1',
      effective_from: new Date(EFFECTIVE_FROM), status: approve ? 'APPROVED' : 'DRAFT', change_note: 'capacity planning R1 seed',
      changed_uid: uid, ...(approve ? { approved_uid: uid, approved_at: new Date() } : {}),
    }))
    const { count } = await prisma.cost_rate.createMany({ data })
    console.log(`inserted ${count} CAP-* rates (${approve ? 'APPROVED' : 'DRAFT'}), ${have.size} codes already present`)
  } finally {
    await prisma.$disconnect()
  }
}

if (require.main === module) {
  const args = process.argv.slice(2)
  const x = args.indexOf('--xlsx')
  const run = x >= 0 ? Promise.resolve(writeWorkbook(args[x + 1])) : seed(args.includes('--approve'))
  run.catch(e => { console.error(e); process.exit(1) })
}
