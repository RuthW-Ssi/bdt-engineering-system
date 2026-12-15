import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import { InfoTip } from '../bom/InfoTip'
import type { PlateNestMode, PlateNestResult } from '../../api/cutting-plan-plate-test'
import { DEFAULT_MODE, groupKey, groupLabel, modeName } from './plate-setup'
import { markKey } from './plate-qty'
import type { MachineConfig } from './plate-setup'
import { PlateView, TIP_ADDED, TIP_USED } from './PlateView'
import type { Geometry } from '../../lib/cuttingPlanTest/plateView'
import { KG_PER_M2_PER_MM, steelUsedM2 } from '../../lib/cuttingPlanTest/plateRemnant'
import type { PlateLeftover } from '../../lib/cuttingPlanTest/plateRemnant'
import { plateSplit, SPLIT_COLORS, SPLIT_TIPS } from '../../lib/cuttingPlanTest/plateSplit'
import { platePathOf, plateMachine, sumMachine } from '../../lib/cuttingPlanTest/plateTime'
import type { PlannedPath } from '../../lib/cuttingPlanTest/platePath'

// CP-Plate-Test step 3 (CPP-ST-004): Run nesting and the plates to cut, per grade + thickness group and in total.
// "If we use these plates, we get these plates and this split of plate area." Tokens only (src/index.css @theme).
const c = (name: string) => `var(--color-${name})`
const cardStyle = { background: 'white', border: `1px solid ${c('chrome-100')}`, borderRadius: 8, padding: '14px 16px' } as const
const n = (v: number, dp = 0) => v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })
const mm = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })
const pct = (net: number, area: number) => (area > 0 ? `${n((net / area) * 100, 1)}%` : '-')
const size = (s: { widthMm: number; lengthMm: number }) => `${mm(s.widthMm)} × ${mm(s.lengthMm)}`
const plates = (k: number) => `${n(k)} ${k === 1 ? 'plate' : 'plates'}`
const RESULT_TIPS = {
  used: TIP_USED,
  parts_: SPLIT_TIPS.parts,
  parts: 'Parts on one plate of this row. A row with 2 or more plates means they all have the same layout.',
  splitHead: 'Parts + Remnants + Scrap + Loss = the whole plate. % used keeps its own meaning: parts ÷ whole plate.',
  remnantSize: 'Remnants on one plate, width × length in mm. A trapezoid shows its two parallel sides × the distance between them.',
  scrap: SPLIT_TIPS.scrap,
  loss: SPLIT_TIPS.loss,
  time: 'Planned time to cut all plates of this row: cut length ÷ cut feed + rapid length ÷ rapid feed + pierces × pierce time, plus marking when it is on. Uses the machine values of this thickness in step 2; change them and the time updates, no new run. - means a machine value is empty.',
  remnants: 'Leftover kept for stock: at least Min short side × Min long side, and Remnant gap + kerf from every part. Area for all plates of the row. Not counted in % used.',
  steel: SPLIT_TIPS.steel,
}

// CPP-ST-036: blocked = the group was not sent (the pre-check lines); notes = qty 0 marks left out, the rest still ran
export interface GroupRun { result?: PlateNestResult; error?: string; blocked?: string[]; notes?: string[] }
type G = { grade: string | null; thicknessMm: number; pieces: number }
const MAX_LINES = 8 // pre-check and qty 0 lines per group, then "and {n} more"
const capped = (lines: string[]) => [...lines.slice(0, MAX_LINES), ...(lines.length > MAX_LINES ? [`and ${n(lines.length - MAX_LINES)} more`] : [])]

export function PlateResult({ mode = DEFAULT_MODE, cutMm, groups, results, running, geometry, turnDeg, machine }: {
  mode?: PlateNestMode // CPP-ST-032: the mode these results were made with (a mode change clears them)
  cutMm?: Map<string, number> // CPP-ST-031: cut length per piece (mm) by markKey, for Loss
  groups: G[]
  results: Record<string, GroupRun>
  running: { i: number; of: number; current: string; waiting: string[] } | null // of = groups sent in this run
  geometry: Map<string, Geometry> // NC1 outline, inner contours and holes by markKey, from the parse result (ST-005)
  turnDeg?: Map<string, number> // CPP-ST-035: parts squared up before nesting, by markKey
  machine?: MachineConfig // CPP-D-34 / D-36: machine values per thickness + marking, for the plate view's machine time
}) {
  // CPP-ST-012 / ST-014 / ST-033: remnants and scrap per plate come from the server (plate.leftover, one rule for both modes)
  const leftovers = useMemo(() => {
    const out = new Map<PlateNestResult, (PlateLeftover | null)[]>()
    for (const run of Object.values(results)) {
      const r = run.result
      if (r) out.set(r, r.plates.map(p => p.leftover ?? null))
    }
    return out
  }, [results])
  // CPP-ST-007: planned path per plate. Machine values are not a dependency: a machine change re-renders, it never re-works the paths.
  const paths = useMemo(() => {
    const out = new Map<PlateNestResult, (PlannedPath | null)[]>()
    for (const run of Object.values(results)) {
      const r = run.result
      if (r) out.set(r, r.plates.map((p, i) => platePathOf(p, r, geometry, leftovers.get(r)?.[i] ?? null)))
    }
    return out
  }, [results, geometry, leftovers])
  const machineRows = (r: PlateNestResult) => r.plates.map((p, i) => ({
    pm: plateMachine(paths.get(r)?.[i] ?? null, machine?.byThickness[r.thicknessMm], machine?.marking ? p.placements.map(q => q.mark) : null),
    repeat: p.repeat,
  }))
  // CPP-ST-031: per plate split (m², one plate); Parts always, Remnants / Scrap / Loss only when worked out
  const cutOf = useMemo(() => (cutMm ? (m: string) => cutMm.get(markKey(m)) : undefined), [cutMm])
  const splits = useMemo(() => {
    const out = new Map<PlateNestResult, ReturnType<typeof plateSplit>[]>()
    for (const run of Object.values(results)) {
      const r = run.result
      if (r) out.set(r, r.plates.map((p, i) => plateSplit(p, r.kerfMm, leftovers.get(r)?.[i] ?? null, cutOf)))
    }
    return out
  }, [results, leftovers, cutOf])
  type Sum = { parts: number; rest: { rem: number; scrap: number; loss: number; pcs: number } | null }
  const add = (a: Sum, b: Sum): Sum => ({ parts: a.parts + b.parts, rest: a.rest && b.rest ? { rem: a.rest.rem + b.rest.rem, scrap: a.rest.scrap + b.rest.scrap, loss: a.rest.loss + b.rest.loss, pcs: a.rest.pcs + b.rest.pcs } : null })
  const zero: Sum = { parts: 0, rest: { rem: 0, scrap: 0, loss: 0, pcs: 0 } }
  const splitSum = (r: PlateNestResult): Sum => r.plates.reduce<Sum>((a, p, i) => {
    const sp = splits.get(r)?.[i]
    if (!sp) return { ...a, rest: null }
    return add(a, { parts: sp.partsM2 * p.repeat, rest: sp.rest && { rem: sp.rest.remnantsM2 * p.repeat, scrap: sp.rest.scrapM2 * p.repeat, loss: sp.rest.lossM2 * p.repeat, pcs: sp.rest.remnantCount * p.repeat } })
  }, zero)
  // CPP-ST-058 (CPP-D-116 a): steel used of a result = sum over plates of steelUsedM2 x repeat; null when a plate has no leftover
  const steelSum = (r: PlateNestResult): number | null => {
    const lo = leftovers.get(r)
    if (!lo || r.plates.some((_, i) => !lo[i])) return null
    return r.plates.reduce((a, p, i) => a + steelUsedM2({ plateAreaM2: p.plateAreaM2, leftover: lo[i] ?? undefined }) * p.repeat, 0)
  }
  const done = groups.filter(g => results[groupKey(g)]?.result)
  const anyResult = done.length > 0
  const sum = (f: (r: PlateNestResult) => number) => done.reduce((a, g) => a + f(results[groupKey(g)].result!), 0)
  const all = {
    plates: sum(r => r.totals.plates),
    pieces: sum(r => r.totals.pieces),
    big: sum(r => r.tooBig.reduce((a, t) => a + t.qty, 0)),
    left: sum(r => (r.unplaced ?? []).reduce((a, u) => a + u.qty, 0)), // a partial plan: the time limit ran out
    area: sum(r => r.totals.plateAreaM2),
    net: sum(r => r.totals.netAreaM2),
  }
  // CPP-ST-036: the card counts every piece of the job, also pieces of groups with no result (not run, refused, cleared)
  const jobPieces = groups.reduce((a, g) => a + g.pieces, 0)
  const missing = groups.length - done.length
  const allPlaced = !missing && !all.big && !all.left
  // green: all placed; ssi: a piece too big or not placed; molten: only groups with no result (as the Total row)
  const placedColor = allPlaced ? c('green-800') : all.big || all.left ? c('ssi-600') : c('molten-600')
  const allSum = done.reduce<Sum>((a, g) => add(a, splitSum(results[groupKey(g)].result!)), zero)
  const allLo = allSum.rest
  const steels = done.map(g => steelSum(results[groupKey(g)].result!))
  const allSteel = steels.length && steels.every(v => v != null) ? steels.reduce<number>((a, v) => a + v!, 0) : null
  const kgOf = (m2: number, t: number) => m2 * t * KG_PER_M2_PER_MM
  const steelKg = done.reduce((a, g, i) => a + (steels[i] == null ? 0 : kgOf(steels[i]!, results[groupKey(g)].result!.thicknessMm)), 0)
  const dash = <span style={{ color: c('chrome-400') }}>-</span>
  // layout C: a group row opens to its plate rows; [View] opens one plate in a dialog (shell of PipeBar3dDialog).
  // The dialog holds the result it was opened on: a replaced or cleared result is another object, so it closes by itself.
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set())
  const flipGroup = (k: string) => setOpenGroups(prev => { const next = new Set(prev); if (!next.delete(k)) next.add(k); return next })
  const [view, setView] = useState<{ k: string; no: number; r: PlateNestResult } | null>(null)
  const viewPlate = view && results[view.k]?.result === view.r ? view.r.plates.find(p => p.no === view.no) : undefined
  useEffect(() => {
    if (!view) return
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setView(null) }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [view])
  // the result opens in view after Run when it is below the fold
  const card = useRef<HTMLDivElement>(null)
  const wasDone = useRef(false)
  useEffect(() => {
    if (anyResult && !wasDone.current && card.current && card.current.getBoundingClientRect().top > window.innerHeight * 0.6) card.current.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
    wasDone.current = anyResult
  }, [anyResult])

  const th = { padding: '8px 10px', fontWeight: 500, borderTop: `1px solid ${c('chrome-100')}`, whiteSpace: 'nowrap', textAlign: 'right' } as const
  const td = { padding: '8px 10px', verticalAlign: 'middle' } as const
  const right = { ...td, textAlign: 'right', whiteSpace: 'nowrap' } as const
  const badge = (text: string, color: string, testid?: string, tip?: string) => {
    const b = <span data-testid={testid} style={{ fontSize: 11, fontWeight: 600, padding: '0 6px', borderRadius: 4, color: c(color), border: `1px solid ${c(color)}`, whiteSpace: 'nowrap' }}>{text}</span>
    return tip ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>{b}<InfoTip label={`About ${text.toLowerCase()}`} text={tip} /></span> : b
  }
  const kgOf2 = (v: number, t: number) => `${n(kgOf(v, t), 0)} kg`
  const steelCell = (v: number | null, t: number) => (v == null ? dash : <>{`${n(v, 2)} m²`}<span style={{ fontSize: 11, fontWeight: 400, color: c('chrome-600'), marginLeft: 6 }}>{kgOf2(v, t)}</span></>)
  const cutShortTip = 'Search cut short: the search stopped at its limit before trying every layout. The plan is complete and checked, but a layout with a little less steel may exist.'
  const COLS = 6

  // the badges in a group row: what needs a look, as a short word; the full text is in the opened group
  const groupBadges = (k: string, tag: string) => {
    const r = results[k]
    if (running?.current === k) return <span style={{ color: c('chrome-600'), display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}><Loader2 size={12} className="animate-spin" />Nesting…</span>
    if (running?.waiting.includes(k)) return <span style={{ color: c('chrome-400'), fontSize: 12 }}>Waiting…</span>
    if (r?.blocked) return badge('Not run', 'ssi-600', `not-run-${k}`)
    if (r?.error) return badge('Error', 'ssi-600', `error-${tag}`)
    return <>
      {r?.result && (r.result.tooBig.length || (r.result.unplaced ?? []).length) ? badge('Plan incomplete', 'ssi-600', `incomplete-${k}`) : null}
      {r?.result?.added?.length ? <span data-testid={`added-group-${tag}`}><InfoTip label="About added size" text="Some parts are longer than every size you ticked, so the smallest size used before that fits was added." /></span> : null}
    </>
  }

  const groupBody = (g: G, k: string, tag: string) => {
    const r = results[k]?.result
    const notes = results[k]?.notes ?? []
    const skipped = notes.length ? <div data-testid={`skipped-${tag}`} style={{ fontSize: 12, color: c('molten-600') }}>{capped(notes).map(x => <div key={x}>{x}</div>)}</div> : null
    const blocked = results[k]?.blocked
    if (blocked) return (
      <div data-testid={`blocked-${tag}`} style={{ fontSize: 12, color: c('ssi-600') }}>
        {capped(blocked).map(x => <div key={x}>{x}</div>)}
        <div style={{ color: c('chrome-600') }}>Fix the quantity in the NC1 file or the BOM, then run again.</div>
        {skipped}
      </div>
    )
    if (results[k]?.error) return <div style={{ fontSize: 12, color: c('ssi-600') }}>{results[k]!.error}{skipped}</div>
    if (!r) return <div style={{ fontSize: 12, color: c('chrome-400') }}>Run nesting to see plates{skipped}</div>
    const t = r.totals
    const s = splitSum(r).rest
    const pth = { ...th, borderTop: `1px solid ${c('chrome-100')}`, fontSize: 12, color: c('chrome-600') } as const
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {r.plates.length > 0 && (
          <table className="tabular-nums" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: c('chrome-900') }}>
            <thead>
              <tr>
                <th style={{ ...pth, textAlign: 'left' }}>Plate</th>
                <th style={{ ...pth, textAlign: 'left' }}>Size (mm)</th>
                <th style={pth}>Plates</th>
                <th style={pth}>Pcs</th>
                <th style={pth}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>% used<InfoTip label="About % used" text={RESULT_TIPS.used} /></span></th>
                <th style={pth}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>Steel used<InfoTip label="About steel used" text={RESULT_TIPS.steel} /></span></th>
                <th style={pth} />
              </tr>
            </thead>
            <tbody>
              {r.plates.map((p, i) => {
                const lo = leftovers.get(r)?.[i]
                return (
                  <tr key={p.no} data-testid={`plate-${tag}-${p.no}`} style={{ borderTop: `1px solid ${c('chrome-100')}` }}>
                    <td style={{ ...td, fontWeight: 600 }}>{p.no}</td>
                    <td data-testid={`size-cell-${tag}-${p.no}`} style={{ ...td, whiteSpace: 'nowrap' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {size(p)}
                        {p.remnant && badge(`Remnant ${p.remnant.offcutNo}`, 'chrome-600')}
                        {p.added && <span data-testid={`added-badge-${tag}-${p.no}`}><InfoTip label="About added size" text={TIP_ADDED} /></span>}
                      </span>
                    </td>
                    <td style={right}>{n(p.repeat)}</td>
                    <td style={right}>{n(p.pieces * p.repeat)}</td>
                    <td style={right}>{pct(p.netAreaM2, p.plateAreaM2)}</td>
                    <td data-testid={`steel-${tag}-${p.no}`} style={right}>{lo ? steelCell(steelUsedM2({ plateAreaM2: p.plateAreaM2, leftover: lo }) * p.repeat, r.thicknessMm) : dash}</td>
                    <td style={{ ...td, textAlign: 'right' }}>
                      <button type="button" data-testid={`view-${tag}-${p.no}`} onClick={() => setView({ k, no: p.no, r })} aria-label={`View plate ${p.no} of ${groupLabel(g)}`}
                        style={{ height: 24, padding: '0 10px', fontSize: 12, fontWeight: 600, color: c('steel-800'), background: 'white', border: `1px solid ${c('chrome-200')}`, borderRadius: 4, cursor: 'pointer' }}>View</button>
                    </td>
                  </tr>
                )
              })}
              <tr data-testid={`result-total-${tag}`} style={{ fontWeight: 700, borderTop: `1px solid ${c('chrome-200')}` }}>
                <td style={td}>Total</td>
                <td style={{ ...td, fontWeight: 400, color: c('chrome-600') }}>{[...t.stockMix.map(m => `${size(m)} · ${plates(m.plates)}`), ...(t.remnantPlates ? [`${n(t.remnantPlates)} from remnants`] : [])].join(' · ')}</td>
                <td style={right}>{n(t.plates)}</td>
                <td style={right}>{n(t.pieces)}</td>
                <td style={right}>{pct(t.netAreaM2, t.plateAreaM2)}</td>
                <td data-testid={`result-total-steel-${tag}`} style={right}>{steelCell(steelSum(r), r.thicknessMm)}</td>
                <td data-testid={`result-total-machine-${tag}`} style={{ ...td, fontWeight: 400, color: c('chrome-600'), textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {(() => { const m = sumMachine(machineRows(r)); return m?.totalMin != null ? `${n(m.totalMin, 1)} min` : '' })()}
                  {s ? ` · ${n(s.pcs)} ${s.pcs === 1 ? 'remnant' : 'remnants'}` : ''}
                </td>
              </tr>
            </tbody>
          </table>
        )}
        {(r.added ?? []).map((a, i) => (
          <div key={i} data-testid={`added-${k}-${i}`} style={{ fontSize: 12, color: c('molten-600') }}>{`Added stock size ${n(a.widthMm)} x ${n(a.lengthMm)} mm for ${a.marks.join(', ')}: too big for every checked size`}</div>
        ))}
        {(r.tooBig.length || (r.unplaced ?? []).length) > 0 && (
          <div data-testid={`too-big-${tag}`} style={{ fontSize: r.plates.length ? 12 : 13, color: c('ssi-600') }}>
            <div style={{ fontWeight: 700 }}>Plan incomplete</div>
            {r.tooBig.length > 0 && <div data-testid={`too-big-list-${tag}`}>
              <div style={{ fontWeight: 700 }}>Too big for every checked and suggested size:</div>
              {r.tooBig.map(b => <div key={b.mark}>{`${b.mark} · ${mm(b.sizeX)} × ${mm(b.sizeY)} mm · ${n(b.qty)} pcs`}</div>)}
            </div>}
            {(r.unplaced ?? []).length > 0 && <div data-testid={`unplaced-list-${tag}`}>
              <div style={{ fontWeight: 700 }}>Stopped at the time limit:</div>
              {r.unplaced.map(u => {
                const box = r.parts.find(x => x.mark === u.mark)?.box
                return <div key={u.mark}>{`${u.mark} · ${box ? `${mm(box.sizeX)} × ${mm(box.sizeY)} mm` : '-'} · ${n(u.qty)} pcs`}</div>
              })}
            </div>}
          </div>
        )}
        {skipped}
      </div>
    )
  }

  const segs: { key: keyof typeof SPLIT_COLORS; label: string; m2: number | null }[] = [
    { key: 'parts', label: 'Parts', m2: all.net },
    { key: 'remnants', label: 'Remnants (reusable)', m2: allLo ? allLo.rem : null },
    { key: 'scrap', label: 'Scrap', m2: allLo ? allLo.scrap : null },
    { key: 'loss', label: 'Loss', m2: allLo ? allLo.loss : null },
  ]
  const drawn = segs.filter(x => x.m2 != null && x.m2 > 0 && all.area > 0)
  const notAllText = [
    missing ? `${n(missing)} of ${n(groups.length)} ${groups.length === 1 ? 'group' : 'groups'} ${missing === 1 ? 'has' : 'have'} no result` : '',
    all.big ? `${n(all.big)} ${all.big === 1 ? 'piece' : 'pieces'} too big for the plates` : '',
    all.left ? `${n(all.left)} not placed (time limit)` : '',
  ].filter(Boolean).join(' · ')

  return (
    <>
      <div ref={card} data-testid="plate-result-step" style={{ ...cardStyle, display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 14px' }}>
        <div data-testid="plate-result-totals" style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap', fontSize: 13, color: c('chrome-600') }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: c('chrome-900') }}>Result</span>
          {anyResult ? <>
            <span data-testid="result-mode" style={{ color: c('chrome-900') }}>{modeName(mode)}</span>
            <span>{`· ${plates(all.plates)}`}</span>
            <span style={{ color: placedColor, fontWeight: 600 }}>{`· ${n(all.pieces)} of ${n(jobPieces)} pcs`}</span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>{`· ${pct(all.net, all.area)} used`}<InfoTip label="About % used" text={RESULT_TIPS.used} /></span>
            {allLo && <span>{`· ${n(allLo.pcs)} ${allLo.pcs === 1 ? 'remnant' : 'remnants'}`}</span>}
            {!allPlaced && <span style={{ color: placedColor }}>{`· ${notAllText}`}</span>}
          </> : <span>{running ? 'Nesting…' : 'press Run nesting to see the plates to cut'}</span>}
        </div>

        {anyResult && (
          <div data-testid="plate-result-split">
            <div data-testid="split-bar" style={{ display: 'flex', gap: 2, height: 14 }}>
              {drawn.map((x, i) => (
                <div key={x.key} data-testid={`split-seg-${x.key}`} style={{ width: `${(x.m2! / all.area) * 100}%`, background: c(SPLIT_COLORS[x.key]), borderRadius: `${i === 0 ? 4 : 0}px ${i === drawn.length - 1 ? 4 : 0}px ${i === drawn.length - 1 ? 4 : 0}px ${i === 0 ? 4 : 0}px` }} />
              ))}
            </div>
            <div className="tabular-nums" style={{ display: 'flex', gap: 20, flexWrap: 'wrap', marginTop: 8, fontSize: 12, color: c('chrome-600'), alignItems: 'center' }}>
              {segs.map(x => (
                <span key={x.key} data-testid={`split-legend-${x.key}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: c(SPLIT_COLORS[x.key]), display: 'inline-block' }} />
                  {x.label}
                  {x.m2 == null ? dash : <><b style={{ color: c('chrome-900') }}>{`${n(x.m2, 2)} m²`}</b>{`(${pct(x.m2, all.area)})`}</>}
                </span>
              ))}
              <InfoTip label="About split of plate area" text={RESULT_TIPS.splitHead} align="end" />
            </div>
          </div>
        )}

        {(anyResult || running) && (
          <div data-testid="plate-result" className="scroll-thin" style={{ overflowX: 'auto', marginInline: -14 }}>
            <table className="tabular-nums" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: c('chrome-900') }}>
              <thead>
                <tr style={{ color: c('chrome-600'), fontSize: 12 }}>
                  <th style={{ ...th, textAlign: 'left' }}>Group</th>
                  <th style={th}>Plates</th>
                  <th style={th}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>% used<InfoTip label="About % used in the table" text={RESULT_TIPS.used} /></span></th>
                  <th style={th}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>Steel used<InfoTip label="About steel used in the table" text={RESULT_TIPS.steel} /></span></th>
                  <th style={th}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>Remnants<InfoTip label="About remnants in the table" text={RESULT_TIPS.remnants} /></span></th>
                  <th style={th}>Not nested</th>
                </tr>
              </thead>
              <tbody>
                {groups.flatMap(g => {
                  const k = groupKey(g)
                  const r = results[k]?.result
                  const tag = `${g.grade ?? 'none'}-${g.thicknessMm}`
                  const on = openGroups.has(k)
                  const t = r?.totals
                  const s = r ? splitSum(r).rest : null
                  const notNested = r ? r.tooBig.reduce((a, x) => a + x.qty, 0) + (r.unplaced ?? []).reduce((a, x) => a + x.qty, 0) : 0
                  return [
                    <tr key={`g-${k}`} data-testid={`result-group-${tag}`} aria-expanded={on} tabIndex={0} className="hover:bg-chrome-50"
                      onClick={() => flipGroup(k)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flipGroup(k) } }}
                      style={{ borderTop: `1px solid ${c('chrome-100')}`, cursor: 'pointer', background: on ? c('chrome-50') : undefined, fontWeight: 600 }}>
                      <td style={td}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          {on ? <ChevronDown size={14} style={{ color: c('chrome-600') }} /> : <ChevronRight size={14} style={{ color: c('chrome-600') }} />}
                          <span style={{ fontWeight: 700 }}>{groupLabel(g)}</span>
                          <span data-testid={`result-group-sum-${tag}`} style={{ fontSize: 12, fontWeight: 400, color: r && !r.plates.length ? c('ssi-600') : c('chrome-600') }}>{r ? (r.plates.length ? `${n(t!.pieces)} pcs` : 'No plates') : `${n(g.pieces)} pcs`}</span>
                          {r?.cutShort ? <span data-testid={`cut-short-${tag}`}><InfoTip label="About search cut short" text={cutShortTip} /></span> : null}
                          {groupBadges(k, tag)}
                        </span>
                      </td>
                      <td style={right}>{t ? n(t.plates) : dash}</td>
                      <td style={right}>{t ? pct(t.netAreaM2, t.plateAreaM2) : dash}</td>
                      <td data-testid={`group-steel-${tag}`} style={right}>{r ? steelCell(steelSum(r), r.thicknessMm) : dash}</td>
                      <td style={right}>{s ? n(s.pcs) : dash}</td>
                      <td data-testid={`not-nested-${tag}`} style={{ ...right, color: notNested ? c('ssi-600') : undefined }}>{notNested ? `${n(notNested)} pcs` : dash}</td>
                    </tr>,
                    ...(on ? [<tr key={`b-${k}`} data-testid={`group-body-${tag}`}><td colSpan={COLS} style={{ padding: '8px 14px 14px 34px', background: c('chrome-50') }}>{groupBody(g, k, tag)}</td></tr>] : []),
                  ]
                })}
                <tr data-testid="result-total" style={{ fontWeight: 700, background: c('chrome-50'), borderTop: `1px solid ${c('chrome-200')}` }}>
                  <td style={{ ...td, color: done.length < groups.length ? c('molten-600') : undefined }}>{done.length < groups.length ? `Total, ${done.length} of ${groups.length} groups` : 'Total, all groups'}</td>
                  <td style={right}>{n(all.plates)}</td>
                  <td style={right}>{pct(all.net, all.area)}</td>
                  <td data-testid="result-total-steel" style={right}>{allSteel == null ? dash : <>{`${n(allSteel, 2)} m²`}<span style={{ fontSize: 11, fontWeight: 400, color: c('chrome-600'), marginLeft: 6 }}>{`${n(steelKg, 0)} kg`}</span></>}</td>
                  <td style={right}>{allLo ? n(allLo.pcs) : dash}</td>
                  <td style={{ ...right, color: all.big + all.left ? c('ssi-600') : undefined }}>{all.big + all.left ? `${n(all.big + all.left)} pcs` : dash}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>

      {view && viewPlate && (
        <div data-testid="plate-view-dialog" style={{ position: 'fixed', inset: 0, background: 'rgba(17,24,39,0.45)', zIndex: 60, display: 'flex', alignItems: 'center', justifyContent: 'center' }} onClick={() => setView(null)}>
          <div role="dialog" aria-label={`Plate ${viewPlate.no} · ${groupLabel(groups.find(g => groupKey(g) === view.k) ?? { grade: null, thicknessMm: view.r.thicknessMm })}`} onClick={e => e.stopPropagation()}
            style={{ background: 'white', borderRadius: 10, width: 'min(1180px, 94vw)', maxHeight: '92vh', overflow: 'auto', padding: 16, boxSizing: 'border-box' }}>
            <PlateView plate={viewPlate} result={view.r} geometry={geometry} turnDeg={turnDeg} leftover={leftovers.get(view.r)?.[view.r.plates.indexOf(viewPlate)] ?? null} cutMm={cutMm} machine={machine?.byThickness[view.r.thicknessMm]} marking={machine?.marking ?? false} onClose={() => setView(null)} />
          </div>
        </div>
      )}
    </>
  )
}
