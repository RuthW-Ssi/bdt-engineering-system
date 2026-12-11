import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Fold } from './PlateFold'
import { InfoTip } from '../bom/InfoTip'
import { getPlateBaseline } from '../../api/cutting-plan-plate-test'
import { groupKey, groupLabel } from './plate-setup'
import type { GroupRun } from './PlateResult'
import { baselineFor, usedPct } from '../../lib/cuttingPlanTest/plateBaseline'

// CP-Plate-Test (CPP-ST-006, CPP-D-05 a, CPP-D-67 a): our % nesting next to the % nesting of the plates already uploaded in the
// Plate tab with the same grade and thickness. No target, no pass/fail: numbers in chrome-900 / chrome-600 only (AC5).
const c = (name: string) => `var(--color-${name})`
const th = { padding: '8px 6px', fontWeight: 500, borderTop: `1px solid ${c('chrome-100')}`, whiteSpace: 'normal', verticalAlign: 'bottom' } as const
const td = { padding: '8px 6px', verticalAlign: 'top' } as const
const right = { ...td, textAlign: 'right' } as const
const n = (v: number, dp = 0) => v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })
const mm = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })
const one = (v: number | null) => (v == null ? '-' : `${n(v, 1)}%`)
const plateText = (k: number) => `${n(k)} ${k === 1 ? 'plate' : 'plates'}`
const dash = <span style={{ color: c('chrome-400') }}>-</span>

export const BASELINE_TIP = 'Plates uploaded in the Plate tab with the same grade and thickness. Median: half the plates are above, half below. Middle half: the middle 50% of plates fall in this range. The numbers include remnant-size plates. Few plates make a weak comparison.'
export const OUR_TIP = "Parts' area ÷ (plate area − the remnants kept on that plate), the basis of the uploaded plates' Nesting %. A plate with no kept remnant counts its whole area. Not the same as % used in the result table, which divides by the whole plate."

export function PlateBaseline({ groups, results }: { groups: { grade: string | null; thicknessMm: number }[]; results: Record<string, GroupRun> }) {
  const shown = groups.filter(g => results[groupKey(g)]?.result)
  const q = useQuery({ queryKey: ['cp-plate-test', 'nesting-baseline'], queryFn: getPlateBaseline, enabled: shown.length > 0, staleTime: Infinity, retry: false, refetchOnWindowFocus: false })
  const [open, setOpen] = useState(false)
  if (shown.length === 0) return null
  const failed = q.isError
  const withBase = q.data ? shown.filter(g => baselineFor(q.data!, g.grade, g.thicknessMm)).length : 0
  const summary = failed ? 'Could not read the uploaded plates' : q.isPending ? 'Reading uploaded plates…' : `${n(withBase)} of ${n(shown.length)} ${shown.length === 1 ? 'group' : 'groups'} have uploaded plates to compare`

  return (
    <Fold testId="plate-baseline" title="Compare with uploaded plates" open={open} onToggle={() => setOpen(o => !o)} summary={summary}>
      {failed && <div style={{ fontSize: 12, color: c('ssi-600') }}>Could not read the uploaded plates. Reload the page to try again.</div>}
      <div className="scroll-thin" style={{ overflowX: 'auto' }}>
        <table className="tabular-nums" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: c('chrome-900') }}>
          <thead>
            <tr style={{ color: c('chrome-600'), fontSize: 12 }}>
              <th colSpan={2} style={{ padding: 0 }} />
              <th colSpan={3} style={{ ...th, borderTop: 'none', textAlign: 'center', fontWeight: 600, whiteSpace: 'nowrap' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>Uploaded plates, same grade and thickness<InfoTip label="About uploaded plates" text={BASELINE_TIP} align="end" /></span>
              </th>
            </tr>
            <tr style={{ color: c('chrome-600'), fontSize: 12 }}>
              <th style={{ ...th, textAlign: 'left' }}>Group / plate</th>
              <th style={{ ...th, textAlign: 'right' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>Our % nesting (plate less kept remnants)<InfoTip label="About our % nesting" text={OUR_TIP} /></span>
              </th>
              <th style={{ ...th, textAlign: 'right' }}>Median</th>
              <th style={{ ...th, textAlign: 'right' }}>Middle half</th>
              <th style={{ ...th, textAlign: 'right' }}>Plates</th>
            </tr>
          </thead>
          <tbody>
            {shown.flatMap(g => {
              const r = results[groupKey(g)]!.result!
              const u = usedPct(r)
              const b = q.data ? baselineFor(q.data, g.grade, g.thicknessMm) : null
              const cells = failed
                ? [<td key="m" style={right}>{dash}</td>, <td key="h" style={right}>{dash}</td>, <td key="p" style={right}>{dash}</td>]
                : q.isPending
                  ? [<td key="l" colSpan={3} style={{ ...right, color: c('chrome-400'), fontWeight: 400 }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Loader2 size={12} className="animate-spin" />Reading uploaded plates…</span></td>]
                  : b
                    ? [<td key="m" style={right}>{one(b.medianPct)}</td>, <td key="h" style={right}>{`${n(b.p25Pct, 1)}–${n(b.p75Pct, 1)}%`}</td>, <td key="p" style={right}>{n(b.plates)}</td>]
                    : [<td key="x" colSpan={3} style={{ ...right, color: c('chrome-600'), fontWeight: 400 }}>No uploaded plates to compare</td>]
              return [
                <tr key={`g-${groupKey(g)}`} data-testid={`baseline-group-${g.grade ?? 'none'}-${g.thicknessMm}`} style={{ background: c('chrome-50'), borderTop: `1px solid ${c('chrome-100')}`, fontWeight: 700 }}>
                  <td style={{ ...td, color: c('chrome-900') }}>{groupLabel(g)}</td>
                  <td style={right}>{one(u.group)}</td>
                  {cells}
                </tr>,
                ...r.plates.map((p, i) => (
                  <tr key={`p-${groupKey(g)}-${p.no}`} data-testid={`baseline-row-${g.grade ?? 'none'}-${g.thicknessMm}-${p.no}`} style={{ borderTop: `1px solid ${c('chrome-100')}`, fontWeight: 400 }}>
                    <td style={{ ...td, paddingLeft: 16, color: c('chrome-600') }}>{`Row ${p.no} · ${mm(p.widthMm)} × ${mm(p.lengthMm)} mm · ${plateText(p.repeat)}`}</td>
                    <td style={right}>{one(u.plates[i]?.pct ?? null)}</td>
                    <td colSpan={3} />
                  </tr>
                )),
              ]
            })}
          </tbody>
        </table>
      </div>
    </Fold>
  )
}
