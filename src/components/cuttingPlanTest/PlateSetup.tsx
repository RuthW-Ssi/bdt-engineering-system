import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { ChevronDown, ChevronRight, Loader2, Pencil, Plus, X } from 'lucide-react'
import { InfoTip } from '../bom/InfoTip'
import { checkValue, groupKey, groupLabel, groupStatus, kerfRow, MACHINE_SOURCE, NO_ROW_KERF, DEFAULT_MODE, MAX_STOCK_SIZES, NEST_MODES, overCaps, putSize, settingsGaps, suggestedMachine, tipText, usedSizesFor } from './plate-setup'
import type { Field, KerfSource, Machine, MachineConfig, PlateConfig, RemnantPick, StockSize, UsedSize } from './plate-setup'
import { PlateRemnantPicker } from './PlateRemnantPicker'
import type { PlateNestMode, PlateNestSuggestion, PlateUsedSize } from '../../api/cutting-plan-plate-test'

// CP-Plate-Test step 2 (CPP-ST-003): stock plates and machine values. Tokens only (src/index.css @theme).
const c = (name: string) => `var(--color-${name})`
const card = { background: 'white', border: `1px solid ${c('chrome-100')}`, borderRadius: 8, padding: '14px 16px' } as const
// border as longhands, so `bad` can swap only the colour (no shorthand/longhand mix, no black border after a fix)
const input = { height: 28, fontSize: 12, borderWidth: 1, borderStyle: 'solid', borderColor: c('chrome-200'), borderRadius: 4, background: 'white', padding: '0 6px', color: c('chrome-900') } as const
const bad = { borderColor: c('ssi-400') } as const
const errLine = { fontSize: 11, color: c('ssi-600'), marginTop: 2 } as const
// CPP-ST-060: a value still to type: amber (molten-600), the same slot as errLine; red stays for a refused value
const warnLine = { fontSize: 11, color: c('molten-600'), marginTop: 2 } as const
const link = { fontSize: 11, color: c('steel-800'), background: 'none', border: 'none', cursor: 'pointer', padding: 0, display: 'inline-flex', alignItems: 'center', gap: 3 } as const
const mm = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })
const plain = (v: number | null) => (v == null ? '' : String(v))
const sizeText = (s: { widthMm: number; lengthMm: number }) => `${mm(s.widthMm)} × ${mm(s.lengthMm)}`

// CPP-ST-032 (designer 2026-12-02); a plain string so the file still only exports components and constants (fast refresh)
export const MODE_TIP = 'Most parts: uses the least steel used, then the fewest plates, then the fewest plate sizes. Most parts + remnants: keeps as much of the leftover as reusable remnants, so the least is thrown away. Changing the mode clears the result.'
const TIPS = {
  // CPP-ST-032 (designer 2026-12-02)
  mode: MODE_TIP,
  stock: 'Plate sizes this group may be cut from, width × length in mm.',
  use: 'Only checked sizes are used when you run nesting.',
  spacing: 'Smallest gap between two parts, on top of the kerf, per thickness.',
  // CPP-ST-054 (CPP-D-109 a): edge margin per thickness
  margin: 'Smallest gap between a part and the plate edge, before the kerf, per thickness. A stock size can have its own.',
  // CPP-ST-039 (CPP-D-48 a): edge margin per stock size
  sizeMargin: "Leave empty to use this thickness's Edge margin. Type a smaller value for a narrow strip the factory cuts close to the edge.",
  kerf: 'Width the torch burns away, per thickness. Added between parts and at the plate edge.',
  cutFeed: 'Torch speed while cutting, per thickness. Used for machine time.',
  rapidFeed: 'Head speed when moving between cuts, per thickness.',
  pierce: 'Time to pierce the plate at the start of each cut, per thickness.',
  marking: 'Adds marking time: one start of 7 s per piece plus the mark text at 6,350 mm/min. The text length is an estimate (10 mm of stroke per character). Off by default: most legacy plates had no marking.',
  // CPP-ST-012 (CPP-D-10 b): defaults from the legacy remnant listing (1,031 rows): gap median 17-19 mm, smallest kept 106 x 1,000 mm
  remnantGap: 'Smallest gap between a part and a remnant edge, on top of the kerf. The remnant cut line runs this far from every part. 18 mm from legacy nesting data.',
  remnantShort: 'A leftover is kept as a remnant only if its short side is at least this. 106 mm from legacy nesting data.',
  remnantSlant: 'A slanted cut smaller than this is cut straight instead.',
  remnantLong: 'A leftover is kept as a remnant only if its long side is at least this. 1,000 mm from legacy nesting data.',
  remnantArea: 'A cut-off piece smaller than this is scrap, not a remnant. 0.4 m² suggested.',
  // CPP-ST-035 (CPP-D-62 a)
  // CPP-ST-043 (CPP-D-47 b)
  // CPP-D-121 b: a suggestion only, never used by itself
  suggest: 'A longer plate lets slanted parts sit head to tail in pairs, so less steel is used. This is a suggestion from one trial run: tick it to add the size to this group\'s checked sizes, then run again.',
  used: "Plate sizes in past Plate uploads of this grade and thickness, most plates first. Tick one to add it to this group's stock.",
  square: 'A part Tekla drew slanted is turned square to the plate only if that makes it at least this much narrower. 0 = turn whenever it gets narrower. 20 mm suggested.',
}


/** Machine value ⓘ: what it does, where the suggestion came from (exact thickness only), the suggestion once changed. */
function machineTip(base: string, t: number, f: keyof Machine, value: number | null, unit: string): string {
  const s = suggestedMachine(t)?.[f]
  if (s == null) return `${base} No legacy value for ${mm(t)} mm: type one. Until then the machine time shows "–".`
  return `${base} ${MACHINE_SOURCE}, ${mm(t)} mm. You can change it.${value !== s ? ` Suggested value: ${s.toLocaleString('en-US')} ${unit}` : ''}`
}

/** A number typed and checked on blur: a refused value shows a short message and goes back to the last good value. */
function NumberField({ label, field, value, onCommit, tip, width = 64, testId, placeholder = 'mm', show = plain, warn }: {
  label: string; field: Field; value: number | null; onCommit: (v: number | null) => void; tip: string; width?: number; testId: string; placeholder?: string
  show?: (v: number | null) => string
  warn?: string // CPP-ST-060: shown while the value is empty
}) {
  const [text, setText] = useState(show(value))
  const [shown, setShown] = useState(value)
  const [err, setErr] = useState<string | null>(null)
  if (shown !== value) { setShown(value); setText(show(value)) } // a suggestion or a reset from outside
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column' }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <span style={{ fontSize: 12, color: c('chrome-600') }}>{label}</span>
        <InfoTip label={`About ${label.toLowerCase()}`} text={tip} />
        <input data-testid={testId} aria-label={label} value={text} placeholder={placeholder} inputMode="decimal"
          onChange={e => { setText(e.target.value); setErr(null) }}
          onBlur={() => {
            const r = checkValue(field, text)
            if (!r.ok) { setErr(r.message); setText(show(value)); return }
            setText(show(r.value))
            if (r.value !== value) onCommit(r.value)
          }}
          style={{ ...input, width, ...(err ? bad : {}) }} />
      </span>
      {err && <span role="alert" style={errLine}>{err}</span>}
      {!err && warn && value == null && <span data-testid={`${testId}-warn`} style={warnLine}>{warn}</span>}
    </span>
  )
}

// m / mg: the size's own edge margin as typed / as kept (CPP-ST-039); mg null = the page edge margin. errOn: which box the
// err line is about (the margin box, or the size boxes)
type Row = { w: string; l: string; use: boolean; good: [number, number] | null; err?: string; errOn?: 'margin'; m: string; mg: number | null }
const toRows = (stock: StockSize[]): Row[] => stock.map(s => ({ w: String(s.widthMm), l: String(s.lengthMm), use: s.use, good: [s.widthMm, s.lengthMm], m: plain(s.marginMm ?? null), mg: s.marginMm ?? null }))
const committed = (rows: Row[]): StockSize[] => rows.filter(r => r.good).map(r => ({ widthMm: r.good![0], lengthMm: r.good![1], use: r.use, ...(r.mg != null ? { marginMm: r.mg } : {}) }))
const half = (r: Row) => (r.good ? r.w !== String(r.good[0]) || r.l !== String(r.good[1]) : r.w.trim() !== '' || r.l.trim() !== '')

// CPP-ST-043: the sizes used before, for the stock editor. status: loading / error / ready (the call for the whole page)
export type UsedState = { status: 'loading' | 'error' | 'ready'; list: PlateUsedSize[] }
type UsedView = { status: UsedState['status']; sizes: UsedSize[] }
const USED_LINES = 8
const same = (a: { widthMm: number; lengthMm: number }, w: number, l: number) => a.widthMm === w && a.lengthMm === l

/** Stock sizes of one group: a one-line summary with the Use boxes, Edit opens the inputs (CP-Shape-Test pattern). */
function StockEditor({ label, stock, pageMargin, onChange, used }: { label: string; stock: StockSize[]; pageMargin: number | null; onChange: (s: StockSize[]) => void; used?: UsedView }) {
  const [showAllUsed, setShowAllUsed] = useState(false)
  const [rows, setRows] = useState<Row[] | null>(stock.length ? null : []) // null = summary; an empty list opens on the inputs
  const editing = rows ?? (stock.length ? null : [])
  const check = { accentColor: c('chrome-900') } as const
  // the list was changed from outside (the auto fill): show it, unless a size is half typed
  const [seen, setSeen] = useState(stock)
  if (seen !== stock) {
    setSeen(stock)
    if (rows && !rows.some(half) && JSON.stringify(committed(rows)) !== JSON.stringify(stock)) setRows(stock.length ? null : [])
  }

  if (!editing) return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        {stock.map((s, i) => (
          <label key={`${s.widthMm}x${s.lengthMm}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap', color: s.use ? c('chrome-900') : c('chrome-400') }}>
            <input type="checkbox" checked={s.use} style={check} aria-label={`Use ${sizeText(s)} for ${label}`}
              onChange={() => onChange(stock.map((x, k) => (k === i ? { ...x, use: !x.use } : x)))} />
            {sizeText(s)}
            {s.marginMm != null && <span style={{ color: s.use ? c('chrome-600') : c('chrome-400') }}>{` · edge ${mm(s.marginMm)}`}</span>}
          </label>
        ))}
        <button onClick={() => setRows(toRows(stock))} aria-label={`Edit stock sizes of ${label}`} style={link}><Pencil size={11} />Edit</button>
      </div>
      {!stock.some(s => s.use) && <div style={{ fontSize: 12, color: c('molten-600'), marginTop: 4 }}>Check at least one size</div>}
    </div>
  )

  const set = (next: Row[]) => {
    setRows(next)
    const a = committed(next)
    if (JSON.stringify(a) !== JSON.stringify(stock)) onChange(a)
  }
  const blur = (i: number) => {
    const r = editing[i]
    const back = (err: string): Row => ({ ...r, err, errOn: undefined, w: r.good ? String(r.good[0]) : '', l: r.good ? String(r.good[1]) : '' })
    for (const v of [r.w, r.l]) {
      const k = checkValue('stockLength', v) // either side may hold the longer one; the width cap is checked after normalising
      if (!k.ok) { setRows(editing.map((x, j) => (j === i ? back(k.message) : x))); return }
    }
    if (!r.w.trim() || !r.l.trim()) return // half filled: wait for the other side
    const list = committed(editing)
    const at = r.good ? editing.slice(0, i).filter(x => x.good).length : -1
    const res = putSize(list, at, Number(r.w), Number(r.l))
    if (typeof res === 'string') { setRows(editing.map((x, j) => (j === i ? back(res) : x))); return }
    const s = res[at < 0 ? res.length - 1 : at]
    set(editing.map((x, j) => (j === i ? { ...r, err: undefined, errOn: undefined, w: String(s.widthMm), l: String(s.lengthMm), good: [s.widthMm, s.lengthMm] } : x)))
  }
  // the size's own margin (CPP-ST-039): the page margin rule (0 to 500 mm); empty = the page value; refused = back to the last good one
  const blurMargin = (i: number) => {
    const r = editing[i]
    const k = checkValue('margin', r.m)
    if (!k.ok) { setRows(editing.map((x, j) => (j === i ? { ...r, err: k.message, errOn: 'margin', m: plain(r.mg) } : x))); return }
    set(editing.map((x, j) => (j === i ? { ...r, m: plain(k.value), mg: k.value } : x)))
  }
  // Enter commits the size exactly as leaving the box does (Tao's review 2026-12-02)
  const enter = (e: KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') e.currentTarget.blur() }
  const edit = (i: number, patch: Partial<Row>) => setRows(editing.map((x, j) => (j === i ? { ...x, ...patch, err: undefined, errOn: undefined } : x)))
  const sizeBad = (r: Row) => (r.err && r.errOn !== 'margin' ? bad : {})
  const head = { fontSize: 11, color: c('chrome-600') } as const
  const done = committed(editing).length > 0 && !editing.some(half)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {editing.length > 0 && (
        <div data-testid="stock-edit-head" style={{ display: 'flex', alignItems: 'center', gap: 4, ...head }}>
          <span style={{ width: 24 }}>Use</span>
          <span style={{ width: 198 }}>Width × Length (mm)</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>Edge margin (mm)<InfoTip label={`About edge margin of a size for ${label}`} text={TIPS.sizeMargin} /></span>
        </div>
      )}
      {editing.map((r, i) => (
        <div key={i}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input type="checkbox" checked={r.use} style={check} aria-label={`Use size ${i + 1} for ${label}`}
              onChange={() => set(editing.map((x, j) => (j === i ? { ...x, use: !x.use } : x)))} />
            <input aria-label={`Size ${i + 1} width (mm) for ${label}`} value={r.w} inputMode="decimal" onChange={e => edit(i, { w: e.target.value })} onBlur={() => blur(i)} onKeyDown={enter} style={{ ...input, width: 72, ...sizeBad(r) }} />
            <span style={{ fontSize: 11, color: c('chrome-600') }}>×</span>
            <input aria-label={`Size ${i + 1} length (mm) for ${label}`} value={r.l} inputMode="decimal" onChange={e => edit(i, { l: e.target.value })} onBlur={() => blur(i)} onKeyDown={enter} style={{ ...input, width: 72, ...sizeBad(r) }} />
            <span style={{ fontSize: 11, color: c('chrome-600') }}>mm</span>
            <input aria-label={`Size ${i + 1} edge margin (mm) for ${label}`} value={r.m} inputMode="decimal" placeholder={plain(pageMargin)}
              onChange={e => edit(i, { m: e.target.value })} onBlur={() => blurMargin(i)} onKeyDown={enter}
              style={{ ...input, width: 56, marginLeft: 8, ...(r.err && r.errOn === 'margin' ? bad : {}) }} />
            <button onClick={() => set(editing.filter((_, j) => j !== i))} aria-label={`Remove size ${i + 1} of ${label}`}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: c('chrome-400'), display: 'inline-flex' }}><X size={12} /></button>
          </div>
          {r.err && <div role="alert" style={errLine}>{r.err}</div>}
        </div>
      ))}
      {!committed(editing).length && <div style={{ fontSize: 12, color: c('molten-600') }}>Enter a stock size</div>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {editing.length < MAX_STOCK_SIZES
          ? <button onClick={() => setRows([...editing, { w: '', l: '', use: true, good: null, m: '', mg: null }])}
              style={{ ...link, border: `1px dashed ${c('chrome-200')}`, borderRadius: 4, padding: '1px 6px' }}><Plus size={10} />Add size</button>
          : <span style={{ fontSize: 11, color: c('chrome-400') }}>{`Up to ${MAX_STOCK_SIZES} sizes`}</span>}
        {done && <button style={{ ...link, fontWeight: 600 }} onClick={() => setRows(null)}>Done</button>}
      </div>
      {used && usedList(used)}
    </div>
  )

  // CPP-ST-043 (CPP-D-47 b): sizes used before. Ticked = in the stock with Use on. Tick: a size already in the list only
  // gets its Use box checked, else it is added with Use checked; untick removes it (same as its ✕). One click, one change.
  function usedList(u: UsedView) {
    const list = committed(editing!)
    const full = list.length >= MAX_STOCK_SIZES
    const toggleUsed = (s: UsedSize) => {
      const rows = editing!
      const i = rows.findIndex(r => r.good && r.good[0] === s.widthMm && r.good[1] === s.lengthMm)
      const on = i >= 0 && rows[i].use
      if (on) { set(rows.filter((_, j) => j !== i)); return }
      if (i >= 0) { set(rows.map((x, j) => (j === i ? { ...x, use: true } : x))); return }
      if (full) return
      // an empty row left by Add size gives its place to the ticked size
      set([...rows.filter(r => r.good || r.w.trim() || r.l.trim()), { w: String(s.widthMm), l: String(s.lengthMm), use: true, good: [s.widthMm, s.lengthMm], m: '', mg: null }])
    }
    const small = { fontSize: 12, color: c('chrome-600') } as const
    return (
      <div data-testid={`used-sizes-${label}`} style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 600, color: c('chrome-600') }}>
          Sizes used before<InfoTip label={`About sizes used before for ${label}`} text={TIPS.used} />
        </div>
        {u.status === 'loading' ? <div style={{ ...small, display: 'inline-flex', alignItems: 'center', gap: 4 }}><Loader2 size={12} className="animate-spin" />Reading sizes used before…</div>
          : u.status === 'error' ? <div style={{ fontSize: 12, color: c('molten-600') }}>Could not read sizes used before</div>
          : !u.sizes.length ? <div style={small}>No Plate uploads for this grade and thickness yet</div>
          : <>
              {(showAllUsed ? u.sizes : u.sizes.slice(0, USED_LINES)).map(s => {
                const ticked = list.some(x => same(x, s.widthMm, s.lengthMm) && x.use)
                const big = overCaps(s)
                const off = big || (!ticked && full)
                return (
                  <label key={`${s.widthMm}x${s.lengthMm}`} data-testid={`used-${s.widthMm}x${s.lengthMm}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, whiteSpace: 'nowrap', cursor: off ? 'default' : 'pointer', color: off ? c('chrome-400') : c('chrome-900') }}>
                    <input type="checkbox" checked={ticked} disabled={off} style={check} aria-label={`Size used before ${sizeText(s)} for ${label}`} onChange={() => toggleUsed(s)} />
                    {sizeText(s)}
                    <span style={{ color: off ? c('chrome-400') : c('chrome-600') }}>{` · ${s.plates.toLocaleString('en-US')} ${s.plates === 1 ? 'plate' : 'plates'}${big ? ' · too big for this page' : ''}`}</span>
                  </label>
                )
              })}
              {u.sizes.length > USED_LINES && !showAllUsed && (
                <button onClick={() => setShowAllUsed(true)} style={{ ...link, fontSize: 12, alignSelf: 'flex-start' }}>{`Show all ${u.sizes.length.toLocaleString('en-US')}`}</button>
              )}
              {full && <div style={{ fontSize: 11, color: c('chrome-400') }}>{`Up to ${MAX_STOCK_SIZES} sizes: remove one to add another`}</div>}
            </>}
      </div>
    )
  }
}

/** CPP-D-121 b: "Try W × L: pairs fit, about N kg less steel", one tick-box that adds the size to the checked sizes. Never ticked by itself. */
function SuggestRow({ label, stock, sug, onChange }: { label: string; stock: StockSize[]; sug: PlateNestSuggestion; onChange: (s: StockSize[]) => void }) {
  const i = stock.findIndex(x => x.widthMm === sug.widthMm && x.lengthMm === sug.lengthMm)
  const ticked = i >= 0 && stock[i].use
  const full = i < 0 && stock.length >= MAX_STOCK_SIZES
  const toggle = () => {
    if (ticked) { onChange(stock.filter((_, j) => j !== i)); return }
    if (i >= 0) { onChange(stock.map((x, j) => (j === i ? { ...x, use: true } : x))); return }
    const next = putSize(stock, -1, sug.widthMm, sug.lengthMm)
    if (typeof next !== 'string') onChange(next)
  }
  return (
    <div data-testid={`suggest-${label}`} style={{ marginTop: 4, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, whiteSpace: 'nowrap', cursor: full ? 'default' : 'pointer', color: full ? c('chrome-400') : c('chrome-900') }}>
        <input type="checkbox" checked={ticked} disabled={full} style={{ accentColor: c('chrome-900') }} aria-label={`Try size ${sizeText(sug)} for ${label}`} onChange={toggle} />
        {`Try ${sizeText(sug)}: pairs fit, about ${sug.steelSavedKg.toLocaleString('en-US')} kg less steel`}
      </label>
      <InfoTip label={`About the suggested size for ${label}`} text={TIPS.suggest} />
    </div>
  )
}

type G = { grade: string | null; thicknessMm: number; pieces: number }
export function PlateSetup({ mode = DEFAULT_MODE, onMode, showMode = true, groups, cfg, machine, kerfError, onThickness, onStock, onPicks, onMachine, onRemnant, onSquare, kerfs, kerfLoading = false, usedSizes, suggestions }: {
  mode?: PlateNestMode; onMode?: (m: PlateNestMode) => void // CPP-ST-032 (absent: Most parts, no change handler)
  showMode?: boolean // layout C: the mode sits in the page's top card, not here
  groups: G[]; cfg: PlateConfig; machine: MachineConfig; kerfError: boolean
  suggestions?: Record<string, PlateNestSuggestion> // CPP-D-121 b: by group key, from the last result of that group (absent: no row)
  usedSizes?: UsedState // CPP-ST-043: sizes used in past Plate uploads (absent: the list is not shown)
  kerfs?: KerfSource; kerfLoading?: boolean // CPP-ST-060: tells a kerf the table lacks from one that is still loading
  onRemnant: (field: keyof PlateConfig['remnant'], v: number | null) => void
  onSquare?: (v: number | null) => void // CPP-ST-035
  onThickness: (t: number, field: 'marginMm' | 'spacingMm' | 'kerfMm', v: number | null) => void
  onStock: (key: string, s: StockSize[]) => void
  onPicks?: (key: string, p: RemnantPick[]) => void // CPP-ST-057 (absent: no remnant list)
  onMachine: (m: MachineConfig) => void
}) {
  const ts = Object.keys(cfg.byThickness).map(Number).sort((a, b) => a - b)
  const notReady = groups.filter(g => { const s = cfg.stock[groupKey(g)] ?? []; return !s.some(x => x.use) }).length
  const pieces = groups.reduce((a, g) => a + g.pieces, 0)
  const line = (label: string, children: ReactNode, tip?: string) => (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
      <div style={{ width: 150, flexShrink: 0, fontSize: 12, fontWeight: 600, color: c('chrome-900'), display: 'flex', alignItems: 'center', gap: 4, minHeight: 28 }}>
        {label}{tip && <InfoTip label={`About ${label.toLowerCase()}`} text={tip} />}
      </div>
      <div style={{ display: 'flex', gap: 20, flexWrap: 'wrap', alignItems: 'flex-start' }}>{children}</div>
    </div>
  )
  // CPP-ST-060: every value is filled on load; the fields sit in a collapsed Advanced settings, opened by itself once per
  // missing nesting value (machine-only gaps never open it)
  const gaps = settingsGaps(cfg, machine, kerfLoading, !!onSquare)
  const nEmpty = gaps.nest.length + gaps.machine.length
  const [open, setOpen] = useState(false)
  const seen = useRef(new Set<string>())
  const scrollTo = useRef<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const nestKey = gaps.nest.join(',')
  useEffect(() => {
    const now = new Set(nestKey ? nestKey.split(',') : [])
    for (const k of [...seen.current]) if (!now.has(k)) seen.current.delete(k) // a filled spot can open it again when it empties
    const fresh = [...now].filter(k => !seen.current.has(k))
    if (fresh.length) { fresh.forEach(k => seen.current.add(k)); scrollTo.current = fresh[0]; setOpen(true) }
  }, [nestKey])
  useEffect(() => {
    if (!open || !scrollTo.current) return
    const el = box.current?.querySelector(`[data-testid="${scrollTo.current}"]`)
    scrollTo.current = null
    ;(el as HTMLElement | null)?.scrollIntoView?.({ block: 'nearest' }) // no focus
  })
  const kerfWarn = (t: number) => (kerfLoading ? undefined
    : kerfs === 'error' || kerfError ? 'Kerf table could not be loaded: type one'
    : Array.isArray(kerfs) && !kerfRow(kerfs, t) && t !== NO_ROW_KERF.thicknessMm ? `No kerf in the kerf table for ${mm(t)} mm: type one`
    : 'Enter a value')
  const needsKerf = (t: number) => (kerfLoading ? undefined : cfg.byThickness[t].kerfMm == null ? 'Needs kerf first' : 'Enter a value')
  const machWarn = (t: number, f: keyof Machine) => (suggestedMachine(t)?.[f] == null ? `No legacy value for ${mm(t)} mm: type one` : 'Enter a value')
  const th = { padding: '8px 10px', fontWeight: 500, borderTop: `1px solid ${c('chrome-100')}`, textAlign: 'left', whiteSpace: 'nowrap' } as const
  const td = { padding: '8px 10px', verticalAlign: 'top' } as const
  return (
    <>
      <div data-testid="plate-settings" style={{ ...card, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {showMode && <div style={{ fontSize: 13, fontWeight: 600, color: c('chrome-900') }}>Run settings</div>}
        {showMode && line('Nesting mode', (
          <div role="radiogroup" aria-label="Nesting mode" style={{ display: 'flex', gap: 28, flexWrap: 'wrap' }}>
            {NEST_MODES.map(m => (
              <label key={m.id} style={{ display: 'inline-flex', alignItems: 'flex-start', gap: 6, cursor: m.ready ? 'pointer' : 'default' }}>
                <input type="radio" name="nesting-mode" value={m.id} checked={mode === m.id} disabled={!m.ready} onChange={() => { if (m.ready) onMode?.(m.id) }}
                  style={{ accentColor: c('chrome-900'), marginTop: 2 }} />
                <span style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: 12, color: m.ready ? c('chrome-900') : c('chrome-400') }}>{m.name}</span>
                  <span style={{ fontSize: 11, color: m.ready ? c('chrome-600') : c('chrome-400') }}>{m.sub}</span>
                </span>
              </label>
            ))}
          </div>
        ), TIPS.mode)}
        <div style={{ ...(showMode ? { borderTop: `1px solid ${c('chrome-100')}`, paddingTop: 10 } : {}), display: 'flex', flexDirection: 'column', gap: 12 }}>
          <button type="button" data-testid="advanced-toggle" aria-expanded={open} onClick={() => setOpen(o => !o)}
            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, textAlign: 'left', fontSize: 13, fontWeight: 600, color: c('chrome-900') }}>
            {open ? <ChevronDown size={14} style={{ color: c('chrome-600') }} /> : <ChevronRight size={14} style={{ color: c('chrome-600') }} />}
            Advanced settings
            {kerfLoading
              ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, fontWeight: 400, color: c('chrome-600') }}><Loader2 size={12} className="animate-spin" />Loading kerf values…</span>
              : nEmpty > 0 && <span data-testid="advanced-count" style={{ color: c('molten-600') }}>{` · ${nEmpty} ${nEmpty === 1 ? 'value needs' : 'values need'} input`}</span>}
          </button>
          {!open && !kerfLoading && nEmpty === 0 && <div style={{ fontSize: 12, color: c('chrome-600'), marginTop: -8, marginLeft: 20 }}>Filled with suggested values. Open to change them.</div>}
          {open && (
            <div ref={box} data-testid="advanced-settings" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {line('Edge margin, spacing and kerf by thickness', ts.map(t => {
                const v = cfg.byThickness[t]
                return (
                  <span key={t} style={{ display: 'inline-flex', alignItems: 'flex-start', gap: 8 }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: c('chrome-900'), lineHeight: '28px' }}>{`${mm(t)} mm`}</span>
                    <NumberField label={`Edge margin ${mm(t)} mm`} field="margin" value={v.marginMm} onCommit={x => onThickness(t, 'marginMm', x)} tip={tipText(TIPS.margin, cfg, `margin-${t}`, v.marginMm)} testId={`margin-${t}`} warn={needsKerf(t)} />
                    <NumberField label={`Spacing ${mm(t)} mm`} field="spacing" value={v.spacingMm} onCommit={x => onThickness(t, 'spacingMm', x)} tip={tipText(TIPS.spacing, cfg, `spacing-${t}`, v.spacingMm)} testId={`spacing-${t}`} warn={needsKerf(t)} />
                    <NumberField label={`Kerf ${mm(t)} mm`} field="kerf" value={v.kerfMm} onCommit={x => onThickness(t, 'kerfMm', x)} tip={tipText(TIPS.kerf, cfg, `kerf-${t}`, v.kerfMm)} testId={`kerf-${t}`} warn={kerfWarn(t)} />
                  </span>
                )
              }))}
              {kerfError && <div data-testid="kerf-error" style={{ fontSize: 12, color: c('molten-600'), marginLeft: 162 }}>Kerf suggestions could not be loaded</div>}
              {line('Remnants', <>
                <NumberField label="Remnant gap (mm)" field="remnantGap" value={cfg.remnant.gapMm} onCommit={v => onRemnant('gapMm', v)} tip={TIPS.remnantGap} testId="remnant-gap" warn="Enter a value" />
                <NumberField label="Min short side (mm)" field="remnantSide" value={cfg.remnant.minShortMm} onCommit={v => onRemnant('minShortMm', v)} tip={TIPS.remnantShort} width={72} testId="remnant-min-short" warn="Enter a value" />
                <NumberField label="Min long side (mm)" field="remnantSide" value={cfg.remnant.minLongMm} onCommit={v => onRemnant('minLongMm', v)} tip={TIPS.remnantLong} width={72} testId="remnant-min-long" warn="Enter a value" />
                <NumberField label="Min remnant area (m²)" field="remnantArea" value={cfg.remnant.minAreaM2} onCommit={v => onRemnant('minAreaM2', v)} tip={TIPS.remnantArea} width={72} testId="remnant-min-area" warn="Enter a value" placeholder="m²" />
                <NumberField label="Slant tolerance (mm)" field="remnantSlant" value={cfg.remnant.slantMm} onCommit={v => onRemnant('slantMm', v)} tip={TIPS.remnantSlant} width={72} testId="remnant-slant" warn="Enter a value" />
                <span style={{ fontSize: 12, color: c('chrome-600'), lineHeight: '28px' }}>same for every group</span>
              </>)}
              {onSquare && line('Slanted parts', <>
                <NumberField label="Square up if narrower by (mm)" field="square" value={cfg.squareMm} onCommit={onSquare} tip={TIPS.square} width={72} testId="square-mm" warn="Enter a value" />
                <span style={{ fontSize: 12, color: c('chrome-600'), lineHeight: '28px' }}>same for every group</span>
              </>)}
              {line('Machine times by thickness', [...ts.map(t => {
                const v = machine.byThickness[t] ?? { cutFeedMmMin: null, rapidFeedMmMin: null, pierceMin: null }
                const set = (f: keyof Machine, x: number | null) => onMachine({ ...machine, byThickness: { ...machine.byThickness, [t]: { ...v, [f]: x } } })
                const tip = (base: string, f: keyof Machine, unit: string) => machineTip(base, t, f, v[f], unit)
                return (
                  <span key={t} style={{ display: 'inline-flex', alignItems: 'flex-start', gap: 8 }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: c('chrome-900'), lineHeight: '28px' }}>{`${mm(t)} mm`}</span>
                    <NumberField label={`Cut feed ${mm(t)} mm`} field="cutFeed" value={v.cutFeedMmMin} onCommit={x => set('cutFeedMmMin', x)} tip={tip(TIPS.cutFeed, 'cutFeedMmMin', 'mm/min')} width={72} testId={`cut-feed-${t}`} warn={machWarn(t, 'cutFeedMmMin')} placeholder="mm/min" />
                    <NumberField label={`Rapid feed ${mm(t)} mm`} field="rapidFeed" value={v.rapidFeedMmMin} onCommit={x => set('rapidFeedMmMin', x)} tip={tip(TIPS.rapidFeed, 'rapidFeedMmMin', 'mm/min')} width={72} testId={`rapid-feed-${t}`} warn={machWarn(t, 'rapidFeedMmMin')} placeholder="mm/min" />
                    <NumberField label={`Pierce ${mm(t)} mm`} field="pierce" value={v.pierceMin} onCommit={x => set('pierceMin', x)} tip={tip(TIPS.pierce, 'pierceMin', 'min')} width={56} testId={`pierce-${t}`} warn={machWarn(t, 'pierceMin')} placeholder="min" show={x => (x == null ? '' : x.toFixed(2))} />
                  </span>
                )
              }),
              <label key="marking" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: c('chrome-900'), lineHeight: '28px', cursor: 'pointer' }}>
                <input data-testid="include-marking" type="checkbox" checked={machine.marking} onChange={e => onMachine({ ...machine, marking: e.target.checked })} style={{ accentColor: c('chrome-900') }} />
                Include marking
                <InfoTip label="About include marking" text={TIPS.marking} />
              </label>])}
            </div>
          )}
        </div>
      </div>

      <div data-testid="plate-stock" style={{ ...card, padding: 0 }}>
        <div style={{ padding: '10px 12px', fontSize: 13, color: c('chrome-600') }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span><b style={{ color: c('chrome-900') }}>{`${groups.length} ${groups.length === 1 ? 'group' : 'groups'}`}</b>{` · ${pieces.toLocaleString('en-US')} pcs`}</span>
          </div>
          {notReady > 0 && <div data-testid="plate-not-ready" style={{ fontSize: 12, color: c('molten-600') }}>{`${notReady} of ${groups.length} groups need stock sizes`}</div>}
        </div>
        <table className="tabular-nums" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: c('chrome-900') }}>
          <thead>
            <tr style={{ color: c('chrome-600'), fontSize: 12 }}>
              <th style={th}>Group</th>
              <th style={{ ...th, textAlign: 'right' }}>Pcs</th>
              <th style={th}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>Stock sizes (mm)<InfoTip label="About stock sizes" text={TIPS.stock} /> · Use<InfoTip label="About use" text={TIPS.use} /></span>
              </th>
              <th style={th}>Status</th>
            </tr>
          </thead>
          <tbody>
            {groups.map(g => {
              const k = groupKey(g)
              const status = groupStatus(g, cfg)
              return (
                <tr key={k} data-testid={`stock-${g.grade ?? 'none'}-${g.thicknessMm}`} style={{ borderTop: `1px solid ${c('chrome-100')}` }}>
                  <td style={{ ...td, fontWeight: 600, whiteSpace: 'nowrap' }}>{groupLabel(g)}</td>
                  <td style={{ ...td, textAlign: 'right' }}>{g.pieces.toLocaleString('en-US')}</td>
                  <td style={td}><StockEditor label={groupLabel(g).replace(' · ', ' ')} stock={cfg.stock[k] ?? []} pageMargin={cfg.byThickness[g.thicknessMm]?.marginMm ?? null} onChange={s => onStock(k, s)}
                    used={usedSizes && { status: usedSizes.status, sizes: usedSizes.status === 'ready' ? usedSizesFor(g, usedSizes.list) : [] }} />
                    {suggestions?.[k] && <SuggestRow label={groupLabel(g).replace(' · ', ' ')} stock={cfg.stock[k] ?? []} sug={suggestions[k]} onChange={s => onStock(k, s)} />}
                    {onPicks && <PlateRemnantPicker grade={g.grade} thicknessMm={g.thicknessMm} label={groupLabel(g).replace(' · ', ' ')} picks={cfg.remnantPicks?.[k] ?? []} onChange={p => onPicks(k, p)} />}</td>
                  <td style={{ ...td, whiteSpace: 'nowrap', color: status === 'Ready' ? c('green-800') : c('molten-600') }}>{status}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </>
  )
}
