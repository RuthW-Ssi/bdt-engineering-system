import type { CSSProperties, ReactNode } from 'react'
import { NO_DATA, PALETTE } from './dashFormat'
import { Loader2 } from 'lucide-react'
import { card } from '../costs/costFormat'
import type { DashState } from '../../api/costDashboards'

// Shared building blocks for the cost dashboards (port of the approved gen.py layout).
// Rule: a null value renders "–" with a caption; status is always carried by text, never colour alone.
const CHIP: Record<DashState, { fg: string; bg: string }> = {
  ok: { fg: PALETTE.ok, bg: '#E7F5EE' },
  warn: { fg: PALETTE.warn, bg: '#FDF2E3' },
  bad: { fg: PALETTE.bad, bg: '#FDECEA' },
  na: { fg: '#4B5563', bg: '#F3F4F6' },
}

const note: CSSProperties = { margin: 0, fontSize: 12, color: '#4B5563' }


export function QBadge({ q }: { q?: string }) {
  if (!q) return null
  return <span style={{ display: 'inline-block', fontSize: 11, fontWeight: 600, color: PALETTE.acc, background: '#E8F0F8', borderRadius: 4, padding: '1px 6px', marginRight: 6 }}>{q}</span>
}

export function StatusChip({ state, text }: { state: DashState; text: string }) {
  const c = CHIP[state]
  return <span data-state={state} style={{ fontSize: 12, color: c.fg, background: c.bg, borderRadius: 999, padding: '3px 10px', whiteSpace: 'nowrap' }}>{text}</span>
}

export function KpiCard({ label, value, sub, status, q }: { label: string; value: string; sub?: string; status?: DashState | null; q?: string }) {
  const color = status ? PALETTE[status] : '#111827'
  return (
    <div style={{ ...card, display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
      <p style={note}><QBadge q={q} />{label}</p>
      <p style={{ margin: 0, fontSize: 24, fontWeight: 700, color }}>{value}</p>
      {sub && <p style={note}>{sub}</p>}
    </div>
  )
}

export function KpiRow({ children }: { children: ReactNode }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>{children}</div>
}

export function PanelGrid({ children }: { children: ReactNode }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 480px), 1fr))', gap: 12 }}>{children}</div>
}

export function Panel({ title, q, note: caption, span, children }: { title: string; q?: string; note?: string; span?: 1 | 2; children: ReactNode }) {
  return (
    <section style={{ ...card, display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, ...(span === 2 ? { gridColumn: '1 / -1' } : {}) }}>
      <div>
        <h2 style={{ margin: '0 0 4px', fontSize: 15, fontWeight: 600, color: '#111827' }}><QBadge q={q} />{title}</h2>
        {caption && <p style={note}>{caption}</p>}
      </div>
      {children}
    </section>
  )
}

export function QuestionStrip({ question }: { question: string }) {
  return <div style={{ background: '#E8F0F8', borderRadius: 8, padding: '10px 14px', fontSize: 13, color: '#163a5c' }}><b>ตอบคำถาม:</b> {question}</div>
}

export function Caption({ children }: { children: ReactNode }) {
  return <p style={note}>{children}</p>
}

export function Empty({ text = NO_DATA }: { text?: string }) {
  return <p style={{ margin: 0, fontSize: 13, color: '#6B7280' }}>{text}</p>
}

/** Loading / error wrapper for a query result; renders children once data is there. */
export function QueryState({ loading, error, label, children }: { loading: boolean; error: unknown; label: string; children: ReactNode }) {
  if (loading) return <div role="status" aria-label="กำลังโหลด" className="flex items-center justify-center" style={{ height: 200 }}><Loader2 className="animate-spin" size={20} /></div>
  if (error) return <div role="alert" style={{ padding: 16, color: PALETTE.bad, fontSize: 14 }}>โหลดข้อมูล{label}ไม่ได้ — ลองรีเฟรชหน้านี้</div>
  return <>{children}</>
}

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12, color: '#374151' }}>
      {items.map(i => <span key={i.label} style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span style={{ width: 12, height: 12, borderRadius: 3, background: i.color }} />{i.label}</span>)}
    </div>
  )
}


/** Horizontally scrollable table wrapper. */
export function DashTable({ children, minWidth = 520 }: { children: ReactNode; minWidth?: number }) {
  return <div style={{ overflowX: 'auto' }}><table style={{ width: '100%', minWidth, borderCollapse: 'collapse' }}>{children}</table></div>
}

// ── SVG charts: viewBox 0 0 560 180, plot area x 40..552, baseline y 156 ──
const X0 = 40, W = 512, BASE = 156, H = 130
function Svg({ label, children }: { label: string; children: ReactNode }) {
  return (
    <svg viewBox="0 0 560 180" role="img" aria-label={label} style={{ width: '100%', height: 'auto', display: 'block' }}>
      {children}
      <line x1={X0} y1={BASE} x2={552} y2={BASE} stroke="#9CA3AF" strokeWidth={1} />
    </svg>
  )
}
const xLabel = (x: number, t: string) => <text key={t + x} x={x} y={172} textAnchor="middle" fontSize={11} fill="#4B5563">{t}</text>
const maxOf = (vals: (number | null)[]) => Math.max(0, ...vals.filter((v): v is number => v != null))

export interface BarDatum { label: string; value: number | null; color?: string }

/** Bars of non-negative values; a null value draws no bar (never a zero-height one). */
export function Bars({ data, ariaLabel, format = String, refLine }: { data: BarDatum[]; ariaLabel: string; format?: (n: number) => string; refLine?: number | null }) {
  if (!data.length || data.every(d => d.value == null)) return <Empty />
  const max = Math.max(maxOf(data.map(d => d.value)), refLine ?? 0) || 1
  const w = W / data.length
  return (
    <Svg label={ariaLabel}>
      {data.map((d, i) => {
        const x = X0 + i * w + w * 0.2, bw = w * 0.6
        const h = d.value == null ? 0 : Math.max(0, (d.value / max) * H)
        return (
          <g key={`${d.label}-${i}`}>
            {d.value != null && <rect x={x} y={BASE - h} width={bw} height={h} rx={3} fill={d.color ?? PALETTE.acc}><title>{`${d.label}: ${format(d.value)}`}</title></rect>}
            {d.value != null && data.length <= 12 && <text x={x + bw / 2} y={BASE - h - 4} textAnchor="middle" fontSize={10} fill="#374151">{format(d.value)}</text>}
            {xLabel(x + bw / 2, d.label)}
          </g>
        )
      })}
      {refLine != null && <line x1={X0} y1={BASE - (refLine / max) * H} x2={552} y2={BASE - (refLine / max) * H} stroke={PALETTE.warn} strokeDasharray="4 4" />}
    </Svg>
  )
}

export interface LineSeries { name: string; color: string; points: (number | null)[]; dashed?: boolean }

/** Polylines over shared x labels; null points are skipped (the line breaks, never drops to 0). */
export function Lines({ series, labels, ariaLabel }: { series: LineSeries[]; labels: string[]; ariaLabel: string }) {
  const all = series.flatMap(s => s.points)
  if (labels.length < 1 || all.every(v => v == null)) return <Empty />
  const max = maxOf(all) || 1
  const step = labels.length > 1 ? W / (labels.length - 1) : 0
  const px = (i: number) => (labels.length > 1 ? X0 + i * step : X0 + W / 2)
  const py = (v: number) => BASE - (v / max) * H
  return (
    <Svg label={ariaLabel}>
      {series.map(s => {
        const segs: string[][] = [[]]
        s.points.forEach((v, i) => { if (v == null) segs.push([]); else segs[segs.length - 1].push(`${px(i).toFixed(1)},${py(v).toFixed(1)}`) })
        return (
          <g key={s.name}>
            {segs.filter(g => g.length > 1).map((g, k) => <polyline key={k} points={g.join(' ')} fill="none" stroke={s.color} strokeWidth={2} strokeDasharray={s.dashed ? '5 4' : undefined} />)}
            {s.points.map((v, i) => v != null && <circle key={i} cx={px(i)} cy={py(v)} r={3} fill={s.color}><title>{`${s.name} ${labels[i]}: ${v}`}</title></circle>)}
          </g>
        )
      })}
      {labels.map((l, i) => (labels.length <= 12 || i % 2 === 0) && xLabel(px(i), l))}
    </Svg>
  )
}

export interface StackSeries { name: string; color: string; values: (number | null)[] }

/** One stacked column per label; null parts and all-null columns draw nothing. */
export function StackedBars({ labels, stacks, ariaLabel }: { labels: string[]; stacks: StackSeries[]; ariaLabel: string }) {
  const totals = labels.map((_, i) => stacks.reduce((a, s) => a + (s.values[i] ?? 0), 0))
  if (!labels.length || stacks.every(s => s.values.every(v => v == null))) return <Empty />
  const max = Math.max(...totals) || 1
  const w = W / labels.length
  return (
    <Svg label={ariaLabel}>
      {labels.map((l, i) => {
        const x = X0 + i * w + w * 0.2, bw = w * 0.6
        let y = BASE
        return (
          <g key={`${l}-${i}`}>
            {stacks.map(s => {
              const v = s.values[i]
              if (v == null || v <= 0) return null
              const h = (v / max) * H
              y -= h
              return <rect key={s.name} x={x} y={y} width={bw} height={h} fill={s.color}><title>{`${s.name} ${l}: ${v}`}</title></rect>
            })}
            {xLabel(x + bw / 2, l)}
          </g>
        )
      })}
    </Svg>
  )
}

