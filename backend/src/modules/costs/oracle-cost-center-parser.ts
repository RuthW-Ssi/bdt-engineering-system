import type { CostRowError } from './cost-import-parser'
import { normaliseAccount } from './cost-accounts'
import { norm, readOracleGrid, str, toDate, toNumber } from './oracle-budget-parser'

// Oracle "Budget Amount" export at cost-center scope (e.g. CC811 Bangpakong plant) → rows aggregated per
// (period, source, account, activity code, work center). Pure; the caller resolves element / project ids.
//   12.Budget → BUDGET (Budget Amount)   22.PR → PR   32.PO → PO   91.GL → GL (Actual Amount)
// Privacy: only Transaction Date, Source Type, Cost Center, Work Center, Account Code, Activity Code, Budget Amount,
// Actual Amount are read — never vendor, description text, document no or any person name. The one exception is
// the account NAME: from the Account Name column, or captured from a budget row's "ACC: <name> * PRJ:" prefix.

export type CostCenterSource = 'BUDGET' | 'PR' | 'PO' | 'GL'
export const CC_SOURCES: CostCenterSource[] = ['BUDGET', 'PR', 'PO', 'GL']

export interface CostCenterRow {
  cost_center: string
  period: string // YYYY-MM of Transaction Date
  source: CostCenterSource
  account_code: string
  account_name: string | null
  activity_code: string | null
  work_center: string | null
  amount: number
  line_count: number
  as_of: string | null
}
export interface CostCenterSummary {
  as_of: string | null
  totals: Record<CostCenterSource, { lines: number; amount: number }>
  accounts: number
  other_cost_center: number
}

const ACC_NAME_RE = /^ACC:\s*(.+?)\s*\*\s*PRJ:/i
const round2 = (n: number) => Math.round(n * 100) / 100
const fmt = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const sourceOf = (s: string): CostCenterSource | null =>
  /^12/.test(s) ? 'BUDGET' : /^22/.test(s) ? 'PR' : /^32/.test(s) ? 'PO' : /^91/.test(s) ? 'GL' : null

export function parseOracleCostCenter(
  buffer: Buffer,
  costCenter: string,
): { rows: CostCenterRow[]; errors: CostRowError[]; warnings: string[]; summary: CostCenterSummary } {
  const errors: CostRowError[] = []
  const warnings: string[] = []
  const totals = Object.fromEntries(CC_SOURCES.map(s => [s, { lines: 0, amount: 0 }])) as CostCenterSummary['totals']
  const summary: CostCenterSummary = { as_of: null, totals, accounts: 0, other_cost_center: 0 }
  const cc = costCenter.trim()

  const g = readOracleGrid(buffer, ['transaction date', 'source type', 'cost center', 'account code', 'activity code', 'budget amount', 'actual amount'])
  if ('error' in g) return { rows: [], errors: [{ row: 0, message: g.error }], warnings, summary }
  const { grid, rowBase, headerIdx, col } = g
  summary.as_of = g.asOf
  const cell = (r: unknown[], k: string) => (k in col ? r[col[k]] : null)

  const agg = new Map<string, CostCenterRow>()
  const names = new Map<string, string>()
  const otherCc = new Map<string, number>()
  const unknownSource = new Map<string, number>()
  for (let i = headerIdx + 1; i < grid.length; i++) {
    const r = grid[i] ?? []
    const excelRow = i + 1 + rowBase
    const source = str(cell(r, 'source type'))
    const rowCc = str(cell(r, 'cost center'))
    if (!source && !rowCc) continue
    if (rowCc !== cc) { otherCc.set(rowCc || '(ว่าง)', (otherCc.get(rowCc || '(ว่าง)') ?? 0) + 1); continue }
    const kind = sourceOf(source)
    if (!kind) { unknownSource.set(source, (unknownSource.get(source) ?? 0) + 1); continue }

    const date = toDate(cell(r, 'transaction date'))
    const amtCol = kind === 'BUDGET' ? 'budget amount' : 'actual amount'
    const amt = toNumber(cell(r, amtCol))
    const account = normaliseAccount(str(cell(r, 'account code')))
    const problems: string[] = []
    if (!date) problems.push('อ่าน Transaction Date ไม่ได้')
    if (typeof amt !== 'number') problems.push(`อ่านยอด ${kind === 'BUDGET' ? 'Budget Amount' : 'Actual Amount'} ไม่ได้`)
    if (!account) problems.push('ไม่มี Account Code')
    if (problems.length) {
      errors.push({ row: excelRow, message: `${problems.join('; ')} — กรุณาแก้ค่าในเซลล์ (ระบบไม่เดาค่าให้)` })
      continue
    }

    if (!names.has(account!)) {
      const fromCol = str(cell(r, 'account name'))
      const fromDesc = kind === 'BUDGET' ? ACC_NAME_RE.exec(str(cell(r, 'trans description')))?.[1] : undefined
      const name = (fromCol || fromDesc || '').slice(0, 120)
      if (name) names.set(account!, name)
    }
    const activity = norm(str(cell(r, 'activity code'))).slice(0, 20) || null
    const workCenter = str(cell(r, 'work center')).slice(0, 20) || null
    const period = date!.slice(0, 7)
    const key = [period, kind, account, activity ?? '', workCenter ?? ''].join('|')
    const row = agg.get(key) ?? {
      cost_center: cc, period, source: kind, account_code: account!.slice(0, 10), account_name: null,
      activity_code: activity, work_center: workCenter, amount: 0, line_count: 0, as_of: summary.as_of,
    }
    row.amount += amt as number
    row.line_count++
    agg.set(key, row)
    totals[kind].lines++
    totals[kind].amount += amt as number
  }

  const rows = [...agg.values()]
    .map(r => ({ ...r, amount: round2(r.amount), account_name: names.get(r.account_code) ?? null }))
    .sort((a, b) => a.period.localeCompare(b.period) || CC_SOURCES.indexOf(a.source) - CC_SOURCES.indexOf(b.source)
      || a.account_code.localeCompare(b.account_code) || (a.activity_code ?? '').localeCompare(b.activity_code ?? '')
      || (a.work_center ?? '').localeCompare(b.work_center ?? ''))
  for (const s of CC_SOURCES) totals[s].amount = round2(totals[s].amount)
  summary.accounts = new Set(rows.map(r => r.account_code)).size
  summary.other_cost_center = [...otherCc.values()].reduce((a, b) => a + b, 0)

  if (!rows.length && !errors.length) {
    errors.push({ row: 0, message: `ไม่พบแถวของ Cost Center ${cc} ในไฟล์ (Cost Center ในไฟล์: ${[...otherCc.keys()].slice(0, 10).join(', ') || 'ไม่มี'})` })
  }
  if (summary.other_cost_center) {
    warnings.push(`ข้าม ${summary.other_cost_center} แถวของ Cost Center อื่น: ${[...otherCc].map(([k, v]) => `${k}×${v}`).join(', ')}`)
  }
  for (const [s, n] of unknownSource) warnings.push(`ข้าม ${n} แถวที่ Source Type ไม่รู้จัก "${s}"`)
  const t = totals
  warnings.push(`Budget ${t.BUDGET.lines} แถว ${fmt(t.BUDGET.amount)} · PR ${t.PR.lines} แถว ${fmt(t.PR.amount)} · PO ${t.PO.lines} แถว ${fmt(t.PO.amount)} · GL ${t.GL.lines} แถว ${fmt(t.GL.amount)} · ${summary.accounts} บัญชี`)
  if (summary.as_of) warnings.push(`ข้อมูล Oracle ณ ${summary.as_of}`)
  return { rows, errors, warnings, summary }
}
