import type { ProjectCostDetail, ProjectVersions } from '../../api/costs'
import type { DashState } from '../../api/costDashboards'

export type D3Chip = { state: DashState; text: 'บัญชี' | 'สั่งซื้อ' | 'นอกงบ' | 'ไม่มี' }
/** value = a number to print; out = outside budget; hidden = actuals incomplete so no verdict yet. */
export type D3Variance = { kind: 'value'; value: number | null } | { kind: 'out' } | { kind: 'hidden' }
export interface D3Row {
  element_id: number; code: string; name: string
  v1: number | null; v3: number | null; v4: number | null; purchase: number
  variance: D3Variance
  chip: D3Chip
}

const CHIP_STATE: Record<D3Chip['text'], DashState> = { บัญชี: 'ok', สั่งซื้อ: 'warn', นอกงบ: 'bad', ไม่มี: 'na' }
const chip = (text: D3Chip['text']): D3Chip => ({ state: CHIP_STATE[text], text })

/** Merge the element table of /costs/projects/:code with /versions by element_id (revenue excluded). Pure. */
export function buildD3Rows(detail: ProjectCostDetail, versions: ProjectVersions): D3Row[] {
  const byId = new Map(versions.by_element.map(v => [v.element_id, v]))
  const complete = detail.summary.coverage.complete
  return detail.by_element
    .filter(e => e.category !== 'REVENUE')
    .map(e => {
      const v = byId.get(e.element_id)
      const noBudget = !!v?.flags.includes('NO_BUDGET') || (e.budget === 0 && e.actual !== 0)
      const text: D3Chip['text'] = e.actual !== 0 && e.budget !== 0 ? 'บัญชี'
        : noBudget && e.actual !== 0 ? 'นอกงบ'
          : e.purchase !== 0 && e.actual === 0 ? 'สั่งซื้อ'
            : noBudget ? 'นอกงบ' : 'ไม่มี'
      const variance: D3Variance = noBudget ? { kind: 'out' } : complete ? { kind: 'value', value: v?.var_total ?? null } : { kind: 'hidden' }
      return {
        element_id: e.element_id, code: e.code, name: e.name,
        v1: v?.v1 ?? null, v3: v?.v3 ?? null, v4: v ? v.v4 : null, purchase: e.purchase,
        variance, chip: chip(text),
      }
    })
}
