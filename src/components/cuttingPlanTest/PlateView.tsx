import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as RPointerEvent } from 'react'
import { X, ZoomIn, ZoomOut } from 'lucide-react'
import { InfoTip } from '../bom/InfoTip'
import type { PlateNestPlate, PlateNestResult } from '../../api/cutting-plan-plate-test'
import { markKey } from './plate-qty'
import { footprint, labelPlan, placedShape, panBy, partPath, rectPath, screenScale, ZOOM, zoomAround, zoomBox } from '../../lib/cuttingPlanTest/plateView'
import type { Box, Geometry, VBox, Zoom } from '../../lib/cuttingPlanTest/plateView'
import { KG_PER_M2_PER_MM, remnantText, steelUsedM2 } from '../../lib/cuttingPlanTest/plateRemnant'
import type { PlateLeftover } from '../../lib/cuttingPlanTest/plateRemnant'
import { plateSplit } from '../../lib/cuttingPlanTest/plateSplit'
import { platePathOf } from '../../lib/cuttingPlanTest/plateTime'
import { COLORS } from '../cuttingPlan/plateViewer/colors'
import { machineTime } from './plate-setup'
import type { Machine } from './plate-setup'

// CP-Plate-Test 2D view of one nested plate (CPP-ST-005, 2026-12-01): "this plate, this look, this split of plate area".
// SVG to scale, length across; shapes in a y-up group so the arc maths stays y-up, labels in an unflipped group.
// Tokens only (src/index.css @theme), except the cut path, rapids and pierces: the legacy plate viewer's palette
// (cuttingPlan/plateViewer/colors.ts, Tao 2026-12-02 "2D like the legacy viewer"). No native title tooltips. Nothing is saved.
// CPP-ST-042: zoom (wheel, + / − / Fit) and pan (drag) as a viewBox change; a new view starts at Fit, nothing is saved.
const c = (name: string) => `var(--color-${name})`
const n = (v: number, dp = 0) => v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })
const mm = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })
const byMark = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })
// one text for "% used" here and in the ST-004 result (PlateResult imports it)
export const TIP_SIZE = 'Box of the part as placed. A part Tekla drew slanted is squared to the plate first, so its box can be narrower than in Tekla.' // CPP-ST-035
export const TIP_USED = "Parts' area (holes and cut-outs taken off) ÷ whole plate area. Old reports divide by the used part only, so their % is higher."
// CPP-ST-059: the plate row and the plate dialog header (PlateResult imports it)
export const TIP_ADDED = 'Size added: not one of the sizes you ticked. Some parts did not fit those sizes.'
// CPP-ST-031: the four parts of the split of plate area (Plate tab words); PlateResult imports them
export const SPLIT_TIPS = {
  parts: 'Net part area: outline less holes and cut-outs.',
  remnants: 'Leftover kept for stock: at least Min short side × Min long side, and Remnant gap + kerf from every part. Not counted in % used.',
  scrap: 'Plate area less parts, remnants and loss: thrown away.',
  loss: 'Steel the torch burns away: cut length × kerf, parts and remnant cut lines. Never more than the plate area left after parts and remnants.',
  steel: 'Plate area minus kept remnants (≥ 0.4 m², ≥ 106 × 1,000 mm)',
}
// swatches of the split (token colours); parts and remnants match the 2D view fills
export const SPLIT_COLORS = { parts: 'steel-600', remnants: 'green-600', scrap: 'chrome-200', loss: 'molten-400', steel: 'chrome-600' } as const
const TIPS = {
  used: TIP_USED,
  scrap: 'Plate area with no part and no remnant on it: thrown away.',
  remnant: 'Leftover kept for stock: a rectangle or a trapezoid, at least Min short side × Min long side, Remnant gap + kerf from every part.',
  cutLine: 'Scrap-of-cut line: where the torch cuts the remnant off the plate. Straight lines only; scrap is not cut up.',
  time: 'Our planned path at the machine values of this thickness: cut length ÷ cut feed + rapid length ÷ rapid feed + pierces × pierce time. Every line uses the normal cutting speed; thick plates (20–40 mm) cut some lines at "Very Good" quality (60% speed), so real time there can be 3–13% longer.',
  marking: ' Marking is an estimate: 7 s per piece plus the mark text at 6,350 mm/min.',
  path: 'Our planned torch path, not the machine NC program. From the plate corner (0, 0): the nearest part next; in each part the holes and inside contours first, then the outline; each contour pierced at its point nearest the torch; the scrap-of-cut lines last. Pierce points are not offset by lead-ins.',
}
const ptsAttr = (pts: { x: number; y: number }[]) => pts.map(p => `${p.x},${p.y}`).join(' ')
const thin = { vectorEffect: 'non-scaling-stroke', strokeWidth: 1 } as const
// CPP-ST-042 zoom buttons: the Close button's look, 24 px; a disabled one at 0.4
const zoomBtn = (off: boolean) => ({ height: 24, minWidth: 24, padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: c('chrome-600'), background: 'white', border: `1px solid ${c('chrome-200')}`, borderRadius: 4, cursor: off ? 'default' : 'pointer', opacity: off ? 0.4 : 1 }) as const

// label text width in em: canvas measureText (at 100 px) where there is one; else (tests, no canvas) 0.6 em per character
let measureCtx: OffscreenCanvasRenderingContext2D | null | undefined
function textEm(text: string, family: string): number {
  if (measureCtx === undefined) measureCtx = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1).getContext('2d') : null
  if (!measureCtx) return text.length * 0.6
  measureCtx.font = `500 100px ${family || 'sans-serif'}`
  return measureCtx.measureText(text).width / 100
}

type Piece = { i: number; key: string; mark: string; x: number; y: number; w: number; h: number; rotation: number; d: string | null; paired: boolean }

export function PlateView({ plate, result, geometry, turnDeg, leftover = null, cutMm, machine, marking = false, onClose }: {
  plate: PlateNestPlate
  result: PlateNestResult
  geometry: Map<string, Geometry>
  turnDeg?: Map<string, number> // CPP-ST-035: parts squared up before nesting, by markKey (absent = not turned)
  leftover?: PlateLeftover | null // CPP-ST-012 / ST-014 remnants, cut lines and scrap of this plate; null = not worked out
  cutMm?: Map<string, number> // CPP-ST-031: cut length per piece (mm) by markKey, from the parse reply; absent = Loss not worked out
  machine?: Machine // CPP-D-34 a: machine values of this plate's thickness; a missing value shows the time as "–"
  marking?: boolean // CPP-D-36 b: add marking time
  onClose: () => void
}) {
  // CPP-D-28: off by default. Two toggles like the legacy plate viewer (Tao 2026-12-02)
  const [showRapid, setShowRapid] = useState(false)
  const [showCut, setShowCut] = useState(false)
  const [hover, setHover] = useState<{ key: string; rotation?: number; paired?: boolean } | null>(null)
  const [pinned, setPinned] = useState<string | null>(null)
  const rows = useRef<Record<string, HTMLTableRowElement | null>>({})
  const active = hover?.key ?? pinned
  const [svgEl, setSvgEl] = useState<SVGSVGElement | null>(null)
  const [onScreen, setOnScreen] = useState({ pxPerMm: 0, family: '', w: 0, h: 0 }) // how big the drawing is on screen, at fit
  const [zoom, setZoom] = useState<Zoom>({ z: 1, cx: 0, cy: 0 })
  // a press that moves 4 px or more is a drag: it pans and never pins; the click that follows it is dropped
  const drag = useRef<{ x: number; y: number; start: Zoom; moved: boolean; id: number } | null>(null)
  const dragged = useRef(false)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    if (pinned == null) return
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setPinned(null) }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [pinned])

  const boxes = useMemo(() => new Map(result.parts.map(p => [markKey(p.mark), { mark: p.mark, box: p.box }])), [result])

  // one local path per (mark, rotation); a placement with no outline is drawn as its dashed box (d = null)
  const drawn = useMemo((): { pieces: Piece[]; missing: string[] } | null => {
    try {
      const cache = new Map<string, string>()
      const turned = new Map<string, Geometry>() // turned geometry, once per mark (paired pieces)
      const partOf = new Map(result.parts.map(p => [markKey(p.mark), p]))
      const missing = new Set<string>()
      const pieces = plate.placements.map((q, i): Piece => {
        const key = markKey(q.mark)
        const part = partOf.get(key)
        if (!part) throw new Error(`no box for ${q.mark}`)
        const g = geometry.get(key)
        const ok = g && g.outer.length >= 2 ? g : null
        const s = placedShape(q, part, ok ?? { outer: [], inner: [], holes: [] })
        const { w, h } = footprint(s.box, s.rotation)
        const paired = q.paired === true
        if (!ok) { missing.add(q.mark); return { i, key, mark: q.mark, x: q.x, y: q.y, w, h, rotation: q.rotation, d: null, paired } }
        const tk = `${key}${s.tag}`
        if (s.tag && !turned.has(tk)) turned.set(tk, s.geometry)
        const ck = `${key}${s.tag}@${s.rotation}`
        if (!cache.has(ck)) cache.set(ck, partPath(s.tag ? turned.get(tk)! : ok, s.box, s.rotation))
        const d = cache.get(ck)!
        if (d.includes('NaN')) throw new Error(`bad outline for ${q.mark}`)
        return { i, key, mark: q.mark, x: q.x, y: q.y, w, h, rotation: q.rotation, d, paired }
      })
      return { pieces, missing: [...missing].sort(byMark) }
    } catch {
      return null
    }
  }, [plate, geometry, result])

  // the planned torch path: always worked out, for the pierce count and the machine time; drawn only when a toggle is on
  const path = useMemo(() => (drawn ? platePathOf(plate, result, geometry, leftover) : null), [drawn, plate, result, geometry, leftover])
  const time = path && drawn ? machineTime(path, machine, marking ? drawn.pieces.map(p => p.mark) : null) : null

  const table = useMemo(() => [...plate.marks].sort((a, b) => byMark(a.mark, b.mark)).map(m => ({ ...m, key: markKey(m.mark), box: boxes.get(markKey(m.mark))?.box })), [plate, boxes])
  const total = table.reduce((a, m) => a + m.pcs, 0)

  const L = plate.lengthMm
  const W = plate.widthMm
  const pad = L * 0.02
  const font = L / 100
  const margin = plate.marginMm ?? result.marginMm // a size's own edge margin (CPP-ST-039), else the page value
  const edge = margin + result.kerfMm
  const toggle = { display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: c('chrome-900'), cursor: 'pointer' } as const
  const pct = plate.plateAreaM2 > 0 ? (plate.netAreaM2 / plate.plateAreaM2) * 100 : null

  useEffect(() => {
    if (!svgEl) return
    const read = () => {
      const r = svgEl.getBoundingClientRect()
      setOnScreen({ pxPerMm: screenScale(r.width, r.height, L + 2 * pad, W + 2 * pad), family: getComputedStyle(svgEl).fontFamily, w: r.width, h: r.height })
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(svgEl)
    return () => ro.disconnect()
  }, [svgEl, L, W, pad])
  const full: VBox = useMemo(() => ({ x: -pad, y: -pad, w: L + 2 * pad, h: W + 2 * pad }), [L, W, pad])
  const vb = zoomBox(full, onScreen.w, onScreen.h, zoom)
  // a native wheel listener: React's is passive, so it cannot stop the page scroll while the pointer is on the drawing
  const boxW = onScreen.w
  const boxH = onScreen.h
  useEffect(() => {
    if (!svgEl) return
    const wheel = (e: WheelEvent) => {
      if (!e.deltaY) return
      e.preventDefault()
      const r = svgEl.getBoundingClientRect()
      setZoom(v => zoomAround(full, boxW, boxH, v, e.deltaY < 0 ? ZOOM.step : 1 / ZOOM.step, e.clientX - r.left, e.clientY - r.top))
    }
    svgEl.addEventListener('wheel', wheel, { passive: false })
    return () => svgEl.removeEventListener('wheel', wheel)
  }, [svgEl, full, boxW, boxH])
  const zoomBy = (factor: number) => setZoom(v => zoomAround(full, onScreen.w, onScreen.h, v, factor, onScreen.w / 2, onScreen.h / 2))
  const onPointerDown = (e: RPointerEvent<SVGSVGElement>) => {
    dragged.current = false
    if (e.button !== 0 || zoom.z <= 1) return
    drag.current = { x: e.clientX, y: e.clientY, start: zoom, moved: false, id: e.pointerId }
  }
  const onPointerMove = (e: RPointerEvent<SVGSVGElement>) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < 4) return
    if (!d.moved) { d.moved = true; dragged.current = true; setDragging(true); svgEl?.setPointerCapture?.(d.id) }
    setZoom(panBy(full, onScreen.w, onScreen.h, d.start, dx, dy))
  }
  const endDrag = () => { drag.current = null; setDragging(false) }
  // screen px per mm at the current zoom, for the legacy pixel sizes of arrows and pierce dots and for the labels; before
  // layout (or in tests) the arrows and dots work as if 1,000 px wide
  const scale = onScreen.pxPerMm * zoom.z
  const px = scale || (1000 / (L + 2 * pad)) * zoom.z
  // a label shows only when it fits inside its piece at this zoom, 8 px or more (CPP-ST-042, CPP-D-55 a)
  const labelled = drawn ? drawn.pieces.flatMap(p => {
    const plan = labelPlan(textEm(p.mark, onScreen.family), p.w, p.h, scale)
    return plan ? [{ p, size: plan.fontPx / scale, turn: plan.turn }] : []
  }) : []
  // remnant labels "R1" follow the same rule inside the remnant's box; the dimension texts scale with the zoom, at most
  // 14 px, and hide under 8 px. Before layout (tests) they keep the fixed size.
  const remLabels = (leftover?.remnants ?? []).flatMap(r => {
    const xs = r.pts.map(q => q.x)
    const ys = r.pts.map(q => q.y)
    const cx = r.pts.reduce((a, q) => a + q.x, 0) / r.pts.length
    const cy = r.pts.reduce((a, q) => a + q.y, 0) / r.pts.length
    if (!scale) return [{ r, cx, cy, size: font, turn: false }]
    const plan = labelPlan(textEm(`R${r.no}`, onScreen.family), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), scale)
    return plan ? [{ r, cx, cy, size: plan.fontPx / scale, turn: plan.turn }] : []
  })
  const dimPx = Math.min(14, font * scale)
  const dimSize = !scale ? font : dimPx >= 8 ? dimPx / scale : null

  const act = active ? table.find(m => m.key === active) : undefined
  const turns = active ? [...new Set(drawn?.pieces.filter(p => p.key === active).map(p => p.rotation) ?? [])].sort((a, b) => a - b) : []
  const turned = hover?.rotation ?? (turns.length === 1 ? turns[0] : null)
  const sq = active ? turnDeg?.get(active) : undefined
  const squaredText = sq ? ` · squared ${Math.abs(sq).toFixed(1)}°` : ''
  const turnText = turned != null ? (turned ? ` · turned ${turned}°` : '') : turns.some(t => t) ? ` · turned ${turns.map(t => `${t}°`).join(' / ')}` : ''

  const pin = (key: string) => setPinned(p => (p === key ? null : key))
  const sizeText = (b?: Box) => (b ? `${mm(b.sizeX)} × ${mm(b.sizeY)}` : '-')
  // same cell styles as the result table (PlateResult)
  const th = { padding: '8px 10px', fontWeight: 500, borderTop: `1px solid ${c('chrome-100')}`, whiteSpace: 'nowrap' } as const
  const td = { padding: '8px 10px', verticalAlign: 'top' } as const
  const labelText = { fontSize: 12, color: c('chrome-600') } as const

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, maxWidth: '100%', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px 10px', fontSize: 13, color: c('chrome-900') }}>
        <span style={{ fontWeight: 700 }}>{`Plate ${plate.no}`}</span>
        <span style={{ fontWeight: 600 }}>{`${mm(W)} × ${mm(L)} mm`}</span>
        {plate.added && <InfoTip label="About added size" text={TIP_ADDED} color={c('chrome-400')} />}
        {plate.repeat > 1 && <span data-testid="plate-repeat" style={{ fontSize: 11, color: c('chrome-600'), background: c('chrome-50'), borderRadius: 999, padding: '1px 8px' }}>{`× ${n(plate.repeat)} plates, same layout`}</span>}
        <button onClick={onClose} style={{ marginLeft: 'auto', height: 24, padding: '0 8px', display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: c('chrome-600'), background: 'white', border: `1px solid ${c('chrome-200')}`, borderRadius: 4, cursor: 'pointer' }}>
          <X size={14} />Close
        </button>
      </div>

      <div data-testid="plate-stats" className="tabular-nums" style={{ display: 'flex', alignItems: 'baseline', gap: 20, flexWrap: 'wrap' }}>
        {[{ v: pct, l: '% used', tip: TIPS.used }].map(s => (
          <span key={s.l} style={{ display: 'inline-flex', alignItems: 'baseline', gap: 6 }}>
            <span style={{ fontSize: 16, fontWeight: 700, color: c('chrome-900') }}>{s.v == null ? '-' : `${n(s.v, 1)}%`}</span>
            <span style={{ ...labelText, display: 'inline-flex', alignItems: 'center', gap: 4 }}>{s.l}<InfoTip label={`About ${s.l.toLowerCase()}`} text={s.tip} color={c('chrome-400')} /></span>
          </span>
        ))}
        <span style={{ fontSize: 13, color: c('chrome-600') }}>{`${n(plate.pieces)} pcs per plate · Plate ${n(plate.plateAreaM2, 2)} m²`}</span>
      </div>

      <div data-testid="plate-remnant-stats" className="tabular-nums" style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', fontSize: 13, color: c('chrome-600') }}>
        {(() => {
          const sp = plateSplit(plate, result.kerfMm, leftover, cutMm && (m => cutMm.get(markKey(m))))
          const area = plate.plateAreaM2
          const fig = (key: keyof typeof SPLIT_COLORS, label: string, m2: number, tip: string, kg?: number) => (
            <span key={key} data-testid={`split-${key}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <span aria-hidden style={{ width: 10, height: 10, borderRadius: 2, background: c(SPLIT_COLORS[key]), display: 'inline-block' }} />
              <span>{label}</span>
              <b style={{ color: c('chrome-900') }}>{`${n(m2, 2)} m²${kg == null ? '' : ` · ${n(kg, 0)} kg`}`}</b>
              <span>{`(${area > 0 ? n((m2 / area) * 100, 1) : '0.0'}%)`}</span>
              <InfoTip label={`About ${label.toLowerCase()}`} text={tip} color={c('chrome-400')} />
            </span>
          )
          return <>
            {fig('parts', 'Parts', sp.partsM2, SPLIT_TIPS.parts)}
            {sp.rest ? <>
              {fig('remnants', 'Remnants (reusable)', sp.rest.remnantsM2, SPLIT_TIPS.remnants)}
              {fig('scrap', 'Scrap', sp.rest.scrapM2, SPLIT_TIPS.scrap)}
              {fig('loss', 'Loss', sp.rest.lossM2, SPLIT_TIPS.loss)}
              {plate.repeat > 1 && <span style={{ fontSize: 12, color: c('chrome-400') }}>per plate</span>}
            </> : <span style={{ fontSize: 12, color: c('chrome-400') }}>Remnants not worked out</span>}
            {leftover && (() => { const st = steelUsedM2({ plateAreaM2: plate.plateAreaM2, leftover }); return fig('steel', 'Steel used', st, SPLIT_TIPS.steel, st * result.thicknessMm * KG_PER_M2_PER_MM) })()}
          </>
        })()}
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 12 }}>
          <label style={toggle}>
            <input data-testid="show-rapids" type="checkbox" checked={showRapid} onChange={e => setShowRapid(e.target.checked)} style={{ accentColor: c('chrome-900') }} />
            {`Rapid moves + ${n(path?.pierces ?? 0)} pierce points`}
          </label>
          <label style={toggle}>
            <input data-testid="show-cut" type="checkbox" checked={showCut} onChange={e => setShowCut(e.target.checked)} style={{ accentColor: c('chrome-900') }} />
            Actual cut path
            <InfoTip label="About cutting path" text={TIPS.path} color={c('chrome-400')} align="end" />
          </label>
        </span>
      </div>
      {path && (
        <div data-testid="plate-time" className="tabular-nums" style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap', fontSize: 12, color: c('chrome-600'), marginTop: -4 }}>
          <b style={{ color: c('chrome-900') }}>{`Machine time ${time ? `${n(time.totalMin, 1)} min` : '–'}`}</b>
          {time
            ? <span>{`· cut ${n(time.cutMin, 1)} · rapid ${n(time.rapidMin, 1)} · pierce ${n(time.pierceMin, 1)}${time.markMin != null ? ` · marking ${n(time.markMin, 1)}` : ''} min (planned, per plate)`}</span>
            : <span>{`· enter cut feed, rapid feed and pierce for ${mm(result.thicknessMm)} mm`}</span>}
          <InfoTip label="About machine time" text={TIPS.time + (marking ? TIPS.marking : '')} color={c('chrome-400')} />
        </div>
      )}
      {path && (showRapid || showCut) && (
        <div data-testid="path-summary" className="tabular-nums" style={{ fontSize: 12, color: c('chrome-600'), marginTop: -4 }}>
          {`${n(path.pierces)} pierces · cut ${n(path.cutMm / 1000, 2)} m · rapid ${n(path.rapidMm / 1000, 2)} m (planned, per plate)`}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 24 }}>
        <div data-testid="plate-info" style={{ flex: 1, minWidth: 0, fontSize: 13, color: c('chrome-900'), whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {act
            ? <><span style={{ fontWeight: 600 }}>{act.mark}</span>{` · ${sizeText(act.box)} mm · ${n(act.pcs)} pcs on this plate${squaredText}${turnText}${hover?.paired ? ' · paired' : ''}`}</>
            : <span style={{ fontSize: 12, color: c('chrome-400') }}>Hover or click a part to see its mark and size</span>}
        </div>
        {drawn && (
          <span data-testid="plate-zoom" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            <button aria-label="Zoom out" disabled={zoom.z <= 1} onClick={() => zoomBy(1 / ZOOM.step)} style={zoomBtn(zoom.z <= 1)}><ZoomOut size={14} /></button>
            <span data-testid="plate-zoom-pct" className="tabular-nums" style={{ fontSize: 12, color: c('chrome-600'), minWidth: 44, textAlign: 'center' }}>{`${n(zoom.z * 100)}%`}</span>
            <button aria-label="Zoom in" disabled={zoom.z >= ZOOM.max} onClick={() => zoomBy(ZOOM.step)} style={zoomBtn(zoom.z >= ZOOM.max)}><ZoomIn size={14} /></button>
            <button aria-label="Fit whole plate" disabled={zoom.z <= 1} onClick={() => setZoom({ z: 1, cx: 0, cy: 0 })} style={{ ...zoomBtn(zoom.z <= 1), padding: '0 8px', fontSize: 12 }}>Fit</button>
          </span>
        )}
      </div>

      {drawn?.missing.map(m => <div key={m} data-testid="plate-missing" style={{ fontSize: 12, color: c('ssi-600') }}>{`No outline for ${m}: drawn as its box`}</div>)}

      {!drawn ? (
        <div data-testid="plate-draw-error" style={{ fontSize: 12, color: c('ssi-600') }}>Could not draw this plate.</div>
      ) : (
        <>
        <svg ref={setSvgEl} data-testid="plate-svg" viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`} width="100%" preserveAspectRatio="xMidYMid meet"
          style={{ display: 'block', width: '100%', maxWidth: '100%', height: 'auto', aspectRatio: `${full.w} / ${full.h}`, minHeight: 240, maxHeight: 480, background: 'white', cursor: zoom.z > 1 ? (dragging ? 'grabbing' : 'grab') : undefined, touchAction: 'none' }}
          onClick={() => { if (dragged.current) { dragged.current = false; return } setPinned(null) }}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}>
          <g transform={`matrix(1 0 0 -1 0 ${W})`}>
            <rect data-testid="plate-rect" x={0} y={0} width={L} height={W} fill={c('chrome-50')} stroke={c('chrome-600')} {...thin} />
            {edge > 0 && 2 * edge < W && 2 * edge < L && (
              <>
                <path data-testid="plate-band" fillRule="evenodd" fill={c('chrome-100')} stroke="none"
                  d={`M0,0 H${L} V${W} H0 Z M${edge},${edge} H${L - edge} V${W - edge} H${edge} Z`} />
                <rect data-testid="plate-band-inner" x={edge} y={edge} width={L - 2 * edge} height={W - 2 * edge} fill="none" stroke={c('chrome-400')} strokeDasharray="4 3" {...thin} />
              </>
            )}
            {leftover?.remnants.map(r => (
              <polygon key={`r${r.no}`} data-testid={`remnant-${r.no}`} data-shape={r.shape} points={ptsAttr(r.pts)} fill={c('green-50')} stroke={c('green-600')} {...thin} />
            ))}
            {leftover?.cuts.map((l, i) => (
              <line key={`c${i}`} data-testid="cut-line" x1={l.a.x} y1={l.a.y} x2={l.b.x} y2={l.b.y} stroke={c('ssi-600')} vectorEffect="non-scaling-stroke" strokeWidth={2} strokeLinecap="round" />
            ))}
            {drawn.pieces.map(p => {
              const on = p.key === active
              return (
                <path key={p.i} data-testid={`part-${p.mark}-${p.i}`} aria-label={`${p.mark}, ${sizeText(boxes.get(p.key)?.box).replace(' × ', ' by ')} mm`}
                  d={p.d ?? rectPath(p.w, p.h)} transform={`translate(${p.x} ${p.y})`} fillRule="evenodd"
                  fill={p.d ? (on ? c('molten-100') : c('steel-100')) : 'none'} stroke={on ? c('molten-600') : p.d ? c('steel-600') : c('chrome-400')}
                  strokeDasharray={p.d ? undefined : '4 3'} {...thin} style={{ cursor: dragging ? 'grabbing' : 'pointer' }}
                  onMouseEnter={() => setHover({ key: p.key, rotation: p.rotation, paired: p.paired })} onMouseLeave={() => setHover(null)}
                  onClick={e => { e.stopPropagation(); if (dragged.current) { dragged.current = false; return } pin(p.key); rows.current[p.key]?.scrollIntoView?.({ block: 'nearest' }) }} />
              )
            })}
            {path && (showCut || showRapid) && (
              // drawn as the legacy viewer (plateViewer/draw2d.ts): cuts 2.2 px orange, rapids 1.8 px solid blue, an arrowhead
              // (7 x 8 px) at the middle of each move of 18 px or more, a 2.6 px blue dot with a white ring at every pierce
              <g data-testid="cut-path" style={{ pointerEvents: 'none' }} strokeLinecap="round" strokeLinejoin="round">
                {showCut && <path data-testid="path-cuts" d={path.steps.map(st => st.d).join(' ')} fill="none" stroke={COLORS.cut} vectorEffect="non-scaling-stroke" strokeWidth={2.2} />}
                {showRapid && <>
                  <path data-testid="path-rapids" d={path.rapids.map(r => `M${r.a.x},${r.a.y} L${r.b.x},${r.b.y}`).join(' ')} fill="none" stroke={COLORS.rapid} vectorEffect="non-scaling-stroke" strokeWidth={1.8} />
                  {path.rapids.map((r, i) => {
                    const len = Math.hypot(r.b.x - r.a.x, r.b.y - r.a.y)
                    if (len * px < 18) return null
                    const ux = (r.b.x - r.a.x) / len
                    const uy = (r.b.y - r.a.y) / len
                    const mx = (r.a.x + r.b.x) / 2 + (ux * 3.5) / px
                    const my = (r.a.y + r.b.y) / 2 + (uy * 3.5) / px
                    const bx = mx - (ux * 7) / px
                    const by = my - (uy * 7) / px
                    return <polygon key={i} data-testid="path-arrow" points={ptsAttr([{ x: mx, y: my }, { x: bx - (uy * 4) / px, y: by + (ux * 4) / px }, { x: bx + (uy * 4) / px, y: by - (ux * 4) / px }])} fill={COLORS.rapid} />
                  })}
                  {path.steps.map((st, i) => <circle key={i} data-testid="path-pierce" cx={st.pierce.x} cy={st.pierce.y} r={2.6 / px} fill={COLORS.rapid} stroke="white" vectorEffect="non-scaling-stroke" strokeWidth={1} />)}
                </>}
              </g>
            )}
          </g>
          <g style={{ pointerEvents: 'none' }} fontSize={font}>
            {labelled.map(({ p, size, turn }) => {
              const x = p.x + p.w / 2
              const y = W - (p.y + p.h / 2)
              return <text key={p.i} x={x} y={y} fontSize={size} transform={turn ? `rotate(-90 ${x} ${y})` : undefined} textAnchor="middle" dominantBaseline="central" fontWeight={500} fill={c('chrome-900')}>{p.mark}</text>
            })}
            {remLabels.map(({ r, cx, cy, size, turn }) => (
              <text key={`rl${r.no}`} x={cx} y={W - cy} fontSize={size} transform={turn ? `rotate(-90 ${cx} ${W - cy})` : undefined} textAnchor="middle" dominantBaseline="central" fontWeight={600} fill={c('green-800')}>{`R${r.no}`}</text>
            ))}
            {/* dimensions in the pad: the length under the plate, the width left of it */}
            <g stroke={c('chrome-400')} {...thin}>
              <line x1={0} y1={W + pad * 0.25} x2={L} y2={W + pad * 0.25} />
              <line x1={0} y1={W + pad * 0.1} x2={0} y2={W + pad * 0.4} />
              <line x1={L} y1={W + pad * 0.1} x2={L} y2={W + pad * 0.4} />
              <line x1={-pad * 0.25} y1={0} x2={-pad * 0.25} y2={W} />
              <line x1={-pad * 0.4} y1={0} x2={-pad * 0.1} y2={0} />
              <line x1={-pad * 0.4} y1={W} x2={-pad * 0.1} y2={W} />
            </g>
            {dimSize != null && <>
              <text x={L / 2} y={W + pad * 0.9} fontSize={dimSize} textAnchor="middle" fill={c('chrome-600')}>{`${mm(L)} mm`}</text>
              <text x={-pad * 0.45} y={W / 2} fontSize={dimSize} textAnchor="middle" transform={`rotate(-90 ${-pad * 0.45} ${W / 2})`} fill={c('chrome-600')}>{`${mm(W)} mm`}</text>
            </>}
          </g>
        </svg>
        <div data-testid="plate-zoom-hint" style={{ fontSize: 12, color: c('chrome-400'), marginTop: -4 }}>Scroll to zoom · drag to move</div>
        </>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginTop: 6, flexWrap: 'wrap', ...labelText }}>
        {[
          { l: 'Part', fill: c('steel-100'), border: `1px solid ${c('steel-600')}` },
          { l: `Edge margin ${mm(margin)} mm${plate.marginMm != null ? ' (this size)' : ''} + kerf ${mm(result.kerfMm)} mm`, fill: c('chrome-100'), border: `1px dashed ${c('chrome-400')}` },
          { l: 'Remnant', fill: c('green-50'), border: `1px solid ${c('green-600')}`, tip: TIPS.remnant },
          { l: 'Scrap-of-cut line', line: c('ssi-600'), tip: TIPS.cutLine },
          { l: 'Scrap', fill: c('chrome-50'), border: `1px solid ${c('chrome-600')}`, tip: TIPS.scrap },
          ...(path && showCut ? [{ l: 'Cut', line: COLORS.cut }] : []),
          ...(path && showRapid ? [{ l: 'Rapid (torch off)', line: COLORS.rapid }, { l: 'Pierce', dot: COLORS.rapid }] : []),
        ].map((s: { l: string; fill?: string; border?: string; tip?: string; line?: string; dashed?: boolean; dot?: string }) => (
          <span key={s.l} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            {s.line ? <span style={{ width: 14, height: 0, borderTop: `2px ${s.dashed ? 'dashed' : 'solid'} ${s.line}` }} />
              : s.dot ? <span style={{ width: 6, height: 6, borderRadius: 999, background: s.dot }} />
              : <span style={{ width: 10, height: 10, borderRadius: 2, background: s.fill, border: s.border, boxSizing: 'border-box' }} />}
            {s.l}{s.tip && <InfoTip label={`About ${s.l.toLowerCase()}`} text={s.tip} color={c('chrome-400')} />}
          </span>
        ))}
      </div>

      <div className={table.length > 25 ? 'scroll-thin' : undefined} style={{ marginTop: 6, width: '100%', ...(table.length > 25 ? { maxHeight: 480, overflowY: 'auto' } : {}) }}>
        <table data-testid="plate-parts-table" className="tabular-nums" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: c('chrome-900') }}>
          <thead>
            <tr style={{ color: c('chrome-600'), fontSize: 12 }}>
              {['Mark', 'Pcs on this plate', 'Size (mm)'].map((h, i) => (
                <th key={h} style={{ ...th, textAlign: i === 1 ? 'right' : 'left', position: 'sticky', top: 0, background: 'white' }}>
                  {h === 'Size (mm)'
                    ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>{h}<InfoTip label="About size (mm)" text={TIP_SIZE} color={c('chrome-400')} /></span>
                    : h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.map(m => (
              <tr key={m.key} ref={el => { rows.current[m.key] = el }} data-testid={`plate-part-row-${m.mark}`} aria-selected={m.key === active} tabIndex={0}
                className="hover:bg-chrome-50"
                style={{ cursor: 'pointer', background: m.key === active ? c('molten-50') : undefined, borderTop: `1px solid ${c('chrome-100')}` }}
                onMouseEnter={() => setHover({ key: m.key })} onMouseLeave={() => setHover(null)} onClick={() => pin(m.key)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); pin(m.key) } }}>
                <td style={{ ...td, fontWeight: 600 }}>{m.mark}</td>
                <td style={{ ...td, textAlign: 'right' }}>{n(m.pcs)}</td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>{sizeText(m.box)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr data-testid="plate-parts-total" style={{ fontWeight: 700, borderTop: `1px solid ${c('chrome-200')}` }}>
              <td style={td}>Total</td>
              <td style={{ ...td, textAlign: 'right' }}>{n(total)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
        {plate.repeat > 1 && <div style={{ fontSize: 12, color: c('chrome-400'), marginTop: 4 }}>{`Per plate. All ${n(plate.repeat)} plates of this row have the same parts.`}</div>}
      </div>
      {leftover && leftover.remnants.length > 0 && (
        <table data-testid="plate-remnant-table" className="tabular-nums" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: c('chrome-900') }}>
          <thead>
            <tr style={{ color: c('chrome-600'), fontSize: 12 }}>
              {['Remnant', 'Shape', 'Size (mm)', 'Area (m²)', 'Weight (kg)'].map((h, i) => (
                <th key={h} style={{ ...th, textAlign: i >= 3 ? 'right' : 'left' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {leftover.remnants.map(r => (
              <tr key={r.no} data-testid={`plate-remnant-row-${r.no}`} style={{ borderTop: `1px solid ${c('chrome-100')}` }}>
                <td style={{ ...td, fontWeight: 600, color: c('green-800') }}>{`R${r.no}`}</td>
                <td style={td}>{`${r.shape === 'trapezoid' ? 'Trapezoid' : 'Rectangle'}${r.kind === 'inside' ? ', inside' : ''}`}</td>
                <td style={{ ...td, whiteSpace: 'nowrap' }}>{remnantText(r)}</td>
                <td style={{ ...td, textAlign: 'right' }}>{n(r.areaM2, 2)}</td>
                <td style={{ ...td, textAlign: 'right' }}>{n(r.weightKg)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
