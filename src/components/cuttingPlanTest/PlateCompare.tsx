import { useEffect, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { Fold } from './PlateFold'
import { InfoTip } from '../bom/InfoTip'
import { getPlateSpUpload, getPlateSpUploads } from '../../api/cutting-plan-plate-test'
import type { PlateNestMode, PlateSpUpload } from '../../api/cutting-plan-plate-test'
import { groupKey, groupLabel, modeName } from './plate-setup'
import type { StockSize } from './plate-setup'
import { markKey } from './plate-qty'
import type { GroupRun } from './PlateResult'
import { LEGACY_REMNANT } from '../../lib/cuttingPlanTest/plateRemnant'
import { compareRuns, duplicateMarks, pickStockSizes } from '../../lib/cuttingPlanTest/plateCompare'
import type { Figures, GroupCompare, OurRun, Verdict } from '../../lib/cuttingPlanTest/plateCompare'

// CP-Plate-Test (CPP-ST-034, CPP-D-40/41/42/58/60/61): our nest result next to the Plate uploads Smart Production made for the
// same parts. The ticked uploads are added together (plateCompare.ts); nothing is stored. Tokens only (src/index.css @theme).
const c = (name: string) => `var(--color-${name})`
const th = { padding: '8px 6px', fontWeight: 500, borderTop: `1px solid ${c('chrome-100')}`, whiteSpace: 'normal', verticalAlign: 'bottom', textAlign: 'right' } as const
const td = { padding: '8px 6px', verticalAlign: 'top', textAlign: 'right' } as const
const n = (v: number, dp = 0) => v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })
const mm = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })
const sizeText = (s: { widthMm: number; lengthMm: number }) => `${mm(s.widthMm)} × ${mm(s.lengthMm)}`
const plateText = (k: number) => `${n(k)} ${k === 1 ? 'plate' : 'plates'}`
const signed = (v: number, dp: number) => `${v < 0 ? '−' : v > 0 ? '+' : ''}${n(Math.abs(v), dp)}`
const WARN_LINES = 8
const SHOW_UPLOADS = 8

export const SP_UPLOADS_TIP = 'Tick every upload that holds parts of this zone. Ticked uploads are added together into one Smart Production set.'
export const SP_TOTAL_TIP = 'Worked out on the total of every like-for-like group we nested completely. Within ±0.5% is a tie. The groups below do not change it.'
export const SP_ROW_TIP = "Smart Production stores only each remnant's size and area, so its shape (rectangle or trapezoid) cannot be checked. Remnants under Min short side × Min long side are counted as scrap, the same rule as ours."
const judgedOn = (mode: PlateNestMode) => `${modeName(mode)} · judged on ${mode === 'parts-offcut' ? 'scrap + loss' : 'plate area'}`

const CHIP: Record<Verdict | 'notLike', { bg: string; fg: string; text: string }> = {
  win: { bg: 'green-50', fg: 'green-800', text: 'Win' },
  tie: { bg: 'chrome-50', fg: 'chrome-600', text: 'Tie' },
  lose: { bg: 'ssi-50', fg: 'ssi-600', text: 'Lose' },
  notLike: { bg: 'molten-50', fg: 'molten-600', text: 'Not like-for-like' },
}
function Chip({ kind, testid }: { kind: keyof typeof CHIP; testid?: string }) {
  const k = CHIP[kind]
  return <span data-testid={testid} style={{ display: 'inline-block', fontSize: 11, fontWeight: 700, padding: '1px 8px', borderRadius: 999, background: c(k.bg), color: c(k.fg) }}>{k.text}</span>
}

const rev = (u: { version: string; revision: string }) => `v${u.version} rev ${u.revision}`
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] // fixed names: the locale spells September 'Sept'
const day = (iso: string) => { const d = new Date(iso); return `${String(d.getDate()).padStart(2, '0')} ${MONTHS[d.getMonth()]} ${d.getFullYear()}` }
const uploadLine = (u: PlateSpUpload) => [rev(u), u.lot || u.description, day(u.createDate), plateText(u.plates)].filter(Boolean).join(' · ')
const msg = (e: unknown) => (e instanceof Error ? e.message : 'unknown error')

const dash = <span style={{ color: c('chrome-400') }}>–</span>
const notReported = <span style={{ color: c('chrome-400') }}>– not reported</span>
const split = (v: number, area: number) => (<><div>{n(v, 2)}</div><div style={{ color: c('chrome-600'), fontSize: 12 }}>{area > 0 ? `${n((v / area) * 100, 1)}%` : '-'}</div></>)
const splitOrNull = (v: number | null, area: number, none: React.ReactNode) => (v == null ? none : split(v, area))
const diff = (a: number | null, b: number | null) => {
  if (a == null || b == null) return dash
  const d = a - b
  return <>{`${signed(d, 2)} m²`}{Math.abs(b) > 0 ? ` (${signed((d / b) * 100, 1)}%)` : ''}</>
}

type Row = Figures & { remnantPieces?: number }
const COLS: { id: 'plates' | 'area' | 'parts' | 'remnants' | 'scrap' | 'loss' | 'scrapLoss'; head: string }[] = [
  { id: 'plates', head: 'Plates' }, { id: 'area', head: 'Plate area (m²)' }, { id: 'parts', head: 'Parts' }, { id: 'remnants', head: 'Remnants (reusable)' },
  { id: 'scrap', head: 'Scrap' }, { id: 'loss', head: 'Loss' }, { id: 'scrapLoss', head: 'Scrap + Loss (m²)' },
]

export function PlateCompare({ projectId, zoneId, mode, groups, results, cutMm, remnant, onUseSizes, onVerdicts }: {
  projectId: number | null; zoneId: number | null; mode: PlateNestMode
  groups: { grade: string | null; thicknessMm: number }[]
  results: Record<string, GroupRun>
  cutMm?: Map<string, number>
  remnant: { minShortMm: number | null; minLongMm: number | null }
  onUseSizes: (key: string, stock: StockSize[]) => void
  onVerdicts?: (v: Record<string, Verdict | 'notLike'>) => void // layout C: the per-group verdict joins the result table
}) {
  const [foldOpen, setFoldOpen] = useState(false)
  const runs: OurRun[] = groups.flatMap(g => {
    const r = results[groupKey(g)]?.result
    return r ? [{ grade: g.grade, thicknessMm: g.thicknessMm, result: r, cutMm: cutMm ? (m: string) => cutMm.get(markKey(m)) : undefined }] : []
  })
  const hasResult = runs.length > 0
  const [ran, setRan] = useState(false) // a result was shown once: an empty list now means it was cleared
  // eslint-disable-next-line react-hooks/set-state-in-effect -- a one-way latch on a prop change, as in PreshopUploadModal
  useEffect(() => { if (hasResult) setRan(true) }, [hasResult])
  const [picked, setPicked] = useState<number[]>([])
  const [showAllUploads, setShowAllUploads] = useState(false)
  const [showAllLines, setShowAllLines] = useState<Record<string, boolean>>({})
  const [notes, setNotes] = useState<Record<string, { text: string; warn: boolean }>>({})
  const started = ran || hasResult
  const listQ = useQuery({ queryKey: ['cp-plate-test', 'sp-uploads', projectId, zoneId], queryFn: () => getPlateSpUploads(projectId!, zoneId!), enabled: started && projectId != null && zoneId != null, staleTime: Infinity, retry: false, refetchOnWindowFocus: false })
  const ids = [...picked].sort((a, b) => a - b)
  const upQs = useQueries({ queries: ids.map(id => ({ queryKey: ['cp-plate-test', 'sp-upload', id], queryFn: () => getPlateSpUpload(id), staleTime: Infinity, retry: false, refetchOnWindowFocus: false })) })
  // a group's "Stock set" note goes when its new result arrives
  // eslint-disable-next-line react-hooks/set-state-in-effect -- drops notes when their result arrives; returns the same object when nothing goes
  useEffect(() => { setNotes(p => { const keep = Object.fromEntries(Object.entries(p).filter(([k]) => !results[k]?.result)); return Object.keys(keep).length === Object.keys(p).length ? p : keep }) }, [results])

  const list = listQ.data ?? []
  const loading = upQs.some(q => q.isLoading)
  const failedUps = upQs.flatMap((q, i) => (q.isError ? [{ id: ids[i], error: msg(q.error) }] : []))
  const datas = upQs.flatMap(q => (q.data ? [q.data] : []))
  const rule = { minShortMm: remnant.minShortMm ?? LEGACY_REMNANT.minShortMm, minLongMm: remnant.minLongMm ?? LEGACY_REMNANT.minLongMm }
  const cmp = hasResult && datas.length > 0 ? compareRuns(mode, runs, datas, rule) : null
  const disabled = !started
  const verdictKey = JSON.stringify((cmp?.groups ?? []).map(g => [g.key, g.verdict ?? 'notLike']))
  // eslint-disable-next-line react-hooks/exhaustive-deps -- verdictKey stands for cmp.groups
  useEffect(() => { onVerdicts?.(Object.fromEntries(JSON.parse(verdictKey))) }, [verdictKey])
  useEffect(() => () => onVerdicts?.({}), []) // eslint-disable-line react-hooks/exhaustive-deps
  const dups = duplicateMarks(datas)
  const upName = (id: number) => { const u = list.find(x => x.id === id); return u ? rev(u) : `upload ${id}` }

  const toggle = (id: number) => setPicked(p => (p.includes(id) ? p.filter(x => x !== id) : [...p, id]))
  const applySizes = (g: GroupCompare) => {
    const { picked: sizes, leftOut } = pickStockSizes(g.spSizes)
    onUseSizes(g.key, sizes.map(s => ({ widthMm: s.widthMm, lengthMm: s.lengthMm, use: true })))
    setNotes(p => ({
      ...p,
      [g.key]: leftOut.length
        ? { text: `Stock set to ${n(sizes.length)} of the uploads' ${n(g.spSizes.length)} sizes. Run nesting again. Left out: ${leftOut.map(s => `${sizeText(s)} (${plateText(s.plates)})`).join(' · ')}.`, warn: true }
        : { text: `Stock set to the uploads' ${n(sizes.length)} ${sizes.length === 1 ? 'size' : 'sizes'}. Run nesting again.`, warn: false },
    }))
  }
  const movedText = (k: number) => `${n(k)} Smart Production ${k === 1 ? 'remnant' : 'remnants'} under ${n(rule.minShortMm)} × ${n(rule.minLongMm)} mm counted as scrap`

  const shownUploads = showAllUploads ? list : list.slice(0, SHOW_UPLOADS)
  const modeTwo = mode === 'parts-offcut'
  const cols = COLS.filter(k => k.id !== 'scrapLoss' || modeTwo)
  const deciding = modeTwo ? 'scrapLoss' : 'area'
  const hl = (id: string) => (id === deciding ? { background: c('chrome-50') } : {})
  const cell = (id: (typeof COLS)[number]['id'], f: Row, sp: boolean) => {
    switch (id) {
      case 'plates': return n(f.plates)
      case 'area': return n(f.plateAreaM2, 2)
      case 'parts': return split(f.partsM2, f.plateAreaM2)
      case 'remnants': return split(f.remnantsM2, f.plateAreaM2)
      case 'scrap': return splitOrNull(f.scrapM2, f.plateAreaM2, dash)
      case 'loss': return splitOrNull(f.lossM2, f.plateAreaM2, sp ? notReported : dash)
      case 'scrapLoss': return n(f.scrapLossM2, 2)
    }
  }
  const diffCell = (id: (typeof COLS)[number]['id'], o: Row, s: Row) => {
    const pairs = { plates: [o.plates, s.plates], area: [o.plateAreaM2, s.plateAreaM2], parts: [o.partsM2, s.partsM2], remnants: [o.remnantsM2, s.remnantsM2], scrap: [o.scrapM2, s.scrapM2], loss: [o.lossM2, s.lossM2], scrapLoss: [o.scrapLossM2, s.scrapLossM2] } as const
    const [a, b] = pairs[id]
    return id === 'plates' ? (a == null || b == null ? dash : signed(a - b, 0)) : diff(a, b)
  }

  const totalLine = (t: NonNullable<typeof cmp>['total']) => {
    if (!t) return null
    const d = t.sp !== 0 ? ` · ${signed(((t.ours - t.sp) / t.sp) * 100, 1)}%` : ''
    return `${modeTwo ? 'Total scrap + loss' : 'Total plate area'}: ours ${n(t.ours, 2)} m² · Smart Production ${n(t.sp, 2)} m²${d}`
  }
  const groupBlocks = groups.flatMap(g => {
    const k = groupKey(g)
    const gc = cmp?.groups.find(x => x.key === k)
    const note = !results[k]?.result ? notes[k] : undefined
    if (!gc && !note) return []
    return [{ g, k, gc, note }]
  })

  const summary = disabled ? 'Run nesting first'
    : !list.length ? (listQ.isPending ? 'Reading the uploads…' : 'No matching upload')
    : cmp ? `${n(picked.length)} of ${n(list.length)} uploads · ${n(cmp.counts.win)} win · ${n(cmp.counts.tie)} tie · ${n(cmp.counts.lose)} lose`
    : `${n(picked.length)} of ${n(list.length)} uploads picked`
  return (
    <Fold testId="plate-compare" title="Compare with Smart Production" open={foldOpen} onToggle={() => setFoldOpen(o => !o)} summary={summary}>
      <div style={{ display: 'grid', gap: 10, fontSize: 13, color: c('chrome-900') }}>
        {disabled && <div data-testid="compare-run-first" style={{ color: c('chrome-600') }}>Run nesting first, then pick the uploads.</div>}
        {started && listQ.isPending && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: c('chrome-400') }}><Loader2 size={12} className="animate-spin" />Reading the uploads…</span>}
        {started && listQ.isError && <div style={{ color: c('molten-600') }}>{`Could not read the uploads: ${msg(listQ.error)}`}</div>}
        {started && listQ.isSuccess && list.length === 0 && <div data-testid="compare-no-upload" style={{ color: c('chrome-600') }}>No matching upload</div>}
        {list.length > 0 && (
          <div data-testid="compare-picker">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>Smart Production uploads<InfoTip label="About Smart Production uploads" text={SP_UPLOADS_TIP} color={c('chrome-600')} /></span>
              <span data-testid="compare-picked" style={{ color: c('chrome-600'), fontSize: 12 }}>{`${n(picked.length)} of ${n(list.length)} picked · combined`}</span>
              <button type="button" data-testid="compare-pick-all" disabled={disabled} onClick={() => setPicked(list.map(u => u.id))} style={{ background: 'none', border: 'none', padding: 0, cursor: disabled ? 'default' : 'pointer', fontSize: 12, color: c('steel-800') }}>Pick all</button>
            </div>
            {shownUploads.map(u => (
              <label key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 0', cursor: disabled ? 'default' : 'pointer' }}>
                <input type="checkbox" data-testid={`compare-upload-${u.id}`} disabled={disabled} checked={picked.includes(u.id)} onChange={() => toggle(u.id)} style={{ accentColor: c('chrome-900') }} />
                <span>{uploadLine(u)}</span>
              </label>
            ))}
            {list.length > SHOW_UPLOADS && !showAllUploads && (
              <button type="button" onClick={() => setShowAllUploads(true)} style={{ background: 'none', border: 'none', padding: 0, marginTop: 4, cursor: 'pointer', fontSize: 12, color: c('steel-800') }}>{`Show all ${n(list.length)}`}</button>
            )}
          </div>
        )}
        {dups.length > 0 && (
          <div data-testid="compare-duplicates" style={{ color: c('molten-600'), fontSize: 12 }}>
            <div style={{ fontWeight: 600 }}>Same mark in more than one picked upload</div>
            {dups.slice(0, WARN_LINES).map((d, i) => <div key={i}>{`${d.mark} (${d.grade ?? 'No grade'} ${mm(d.thicknessMm)} mm): ${d.uploadIds.map(upName).join(', ')}`}</div>)}
            {dups.length > WARN_LINES && <div>{`and ${n(dups.length - WARN_LINES)} more`}</div>}
            <div>If one upload replaces another, untick the old one.</div>
          </div>
        )}
        {started && list.length > 0 && !hasResult && <div data-testid="compare-cleared" style={{ color: c('chrome-600') }}>Run nesting again to compare</div>}
        {loading && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: c('chrome-400') }}><Loader2 size={12} className="animate-spin" />Reading the uploads…</span>}
        {failedUps.map(f => {
          const u = list.find(x => x.id === f.id)
          return <div key={f.id} data-testid={`compare-failed-${f.id}`} style={{ color: c('molten-600') }}>{`Could not read ${u ? rev(u) : `upload ${f.id}`}: ${f.error}. Untick it or try again.`}</div>
        })}

        {cmp && (
          <div data-testid="compare-summary" style={{ display: 'grid', gap: 4 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600 }}>{judgedOn(mode)}<InfoTip label="About the verdict" text={SP_TOTAL_TIP} color={c('chrome-600')} /></div>
            {cmp.total
              ? <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}><span data-testid="compare-total">{totalLine(cmp.total)}</span><Chip kind={cmp.total.verdict} testid="compare-total-verdict" /></div>
              : <div data-testid="compare-total" style={{ color: c('chrome-600') }}>No like-for-like group to total</div>}
            <div data-testid="compare-counts" style={{ color: c('chrome-600'), fontSize: 12 }}>{`${n(cmp.counts.win)} win · ${n(cmp.counts.tie)} tie · ${n(cmp.counts.lose)} lose · ${n(cmp.counts.notLike)} not like-for-like (left out)`}</div>
            {cmp.movedPieces > 0 && <div data-testid="compare-moved-total" style={{ color: c('chrome-600'), fontSize: 12 }}>{`${n(cmp.movedPieces)} Smart Production ${cmp.movedPieces === 1 ? 'remnant' : 'remnants'} counted as scrap in all`}</div>}
          </div>
        )}

        {groupBlocks.map(({ g, k, gc, note }) => (
          <div key={k} data-testid={`compare-group-${g.grade ?? 'none'}-${g.thicknessMm}`} style={{ border: `1px solid ${c('chrome-100')}`, borderRadius: 6, overflow: 'hidden' }}>
            <div style={{ background: c('chrome-50'), padding: '8px 10px', display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700 }}>
              <span>{groupLabel(g)}</span>
              {gc && <Chip kind={gc.verdict ?? 'notLike'} testid={`compare-verdict-${g.grade ?? 'none'}-${g.thicknessMm}`} />}
              {gc && (
                <button type="button" data-testid={`compare-use-sizes-${g.grade ?? 'none'}-${g.thicknessMm}`} onClick={() => applySizes(gc)} style={{ marginLeft: 'auto', height: 28, padding: '0 10px', fontSize: 12, fontWeight: 600, background: 'white', color: c('steel-800'), border: `1px solid ${c('chrome-200')}`, borderRadius: 6, cursor: 'pointer' }}>Use upload plate sizes</button>
              )}
            </div>
            {gc && (
              <div className="scroll-thin" style={{ overflowX: 'auto' }}>
                <table className="tabular-nums" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: c('chrome-900') }}>
                  <thead>
                    <tr style={{ color: c('chrome-600'), fontSize: 12 }}>
                      <th style={{ ...th, textAlign: 'left' }} />
                      {cols.map(col => <th key={col.id} style={{ ...th, ...hl(col.id), ...(col.id === deciding ? { fontWeight: 700 } : {}) }}>{col.head}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    <tr style={{ borderTop: `1px solid ${c('chrome-100')}` }}>
                      <td style={{ ...td, textAlign: 'left' }}>{`Ours · ${modeName(mode)}`}</td>
                      {cols.map(col => <td key={col.id} style={{ ...td, ...hl(col.id) }}>{cell(col.id, gc.ours, false)}</td>)}
                    </tr>
                    <tr style={{ borderTop: `1px solid ${c('chrome-100')}` }}>
                      <td style={{ ...td, textAlign: 'left' }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>Smart Production<InfoTip label="About Smart Production remnants" text={SP_ROW_TIP} color={c('chrome-600')} /></span></td>
                      {cols.map(col => <td key={col.id} style={{ ...td, ...hl(col.id) }}>{cell(col.id, gc.sp, true)}</td>)}
                    </tr>
                    <tr style={{ borderTop: `1px solid ${c('chrome-100')}` }}>
                      <td style={{ ...td, textAlign: 'left' }}>Difference</td>
                      {cols.map(col => <td key={col.id} style={{ ...td, ...hl(col.id), color: c('chrome-900') }}>{diffCell(col.id, gc.ours, gc.sp)}</td>)}
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
            <div style={{ padding: '0 10px 8px', display: 'grid', gap: 2 }}>
              {gc && gc.sp.movedPieces > 0 && <div data-testid={`compare-moved-${g.grade ?? 'none'}-${g.thicknessMm}`} style={{ color: c('chrome-600'), fontSize: 12 }}>{movedText(gc.sp.movedPieces)}</div>}
              {gc && gc.differing.length > 0 && (
                <div data-testid={`compare-differing-${g.grade ?? 'none'}-${g.thicknessMm}`} style={{ color: c('molten-600'), fontSize: 12 }}>
                  {(showAllLines[k] ? gc.differing : gc.differing.slice(0, WARN_LINES)).map((l, i) => <div key={i}>{l}</div>)}
                  {gc.differing.length > WARN_LINES && !showAllLines[k] && (
                    <button type="button" onClick={() => setShowAllLines(p => ({ ...p, [k]: true }))} style={{ background: 'none', border: 'none', padding: 0, marginTop: 4, cursor: 'pointer', fontSize: 12, color: c('steel-800') }}>{`Show all ${n(gc.differing.length)}`}</button>
                  )}
                  <div>Left out of the total.</div>
                </div>
              )}
              {note && <div data-testid={`compare-note-${g.grade ?? 'none'}-${g.thicknessMm}`} style={{ fontSize: 12, color: c(note.warn ? 'molten-600' : 'chrome-600') }}>{note.text}</div>}
            </div>
          </div>
        ))}
        {cmp && cmp.onlyOurs.length > 0 && <div data-testid="compare-only-ours" style={{ color: c('chrome-600'), fontSize: 12 }}>{`Only in our parts: ${cmp.onlyOurs.join(', ')}`}</div>}
        {cmp && cmp.onlySp.length > 0 && <div data-testid="compare-only-sp" style={{ color: c('chrome-600'), fontSize: 12 }}>{`Only in the picked uploads: ${cmp.onlySp.join(', ')}`}</div>}
      </div>
    </Fold>
  )
}
