import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { InfoTip } from '../bom/InfoTip'
import { getPlateRemnants } from '../../api/cutting-plan-plate-test'
import type { PlateRegisterRemnant } from '../../api/cutting-plan-plate-test'
import { checkPickCount } from './plate-setup'
import type { RemnantPick } from './plate-setup'

// CP-Plate-Test (CPP-ST-057, CPP-D-112 a, REQ-025): remnants of the Plate tab register that the nest may use before any new plate.
// Read only: nothing is reserved or marked used in the register. Tokens only (src/index.css @theme).
const c = (name: string) => `var(--color-${name})`
const link = { fontSize: 11, color: c('steel-800'), background: 'none', border: 'none', cursor: 'pointer', padding: 0 } as const
const mm = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })
const TIP = "Offcuts of the Plate tab register with the same grade and thickness and 1 or more available. Set a count to let the nest cut parts from them before it opens a new plate. Nothing is reserved in the register."

function CountBox({ r, label, value, onCommit }: { r: PlateRegisterRemnant; label: string; value: number; onCommit: (n: number) => void }) {
  const [text, setText] = useState(value ? String(value) : '')
  const [err, setErr] = useState<string | null>(null)
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column' }}>
      <input aria-label={`Count of ${r.offcutNo} for ${label}`} inputMode="numeric" value={text} placeholder="0"
        onChange={e => { setText(e.target.value); setErr(null) }}
        onBlur={() => {
          const k = checkPickCount(text, r.available)
          if (!k.ok) { setErr(k.message); setText(value ? String(value) : ''); return }
          setText(k.value ? String(k.value) : '')
          if (k.value !== value) onCommit(k.value)
        }}
        style={{ height: 28, width: 56, fontSize: 12, borderWidth: 1, borderStyle: 'solid', borderColor: err ? c('ssi-400') : c('chrome-200'), borderRadius: 4, background: 'white', padding: '0 6px', color: c('chrome-900') }} />
      {err && <span role="alert" style={{ fontSize: 11, color: c('ssi-600'), marginTop: 2 }}>{err}</span>}
    </span>
  )
}

function RemnantList({ grade, thicknessMm, label, picks, onChange }: { grade: string | null; thicknessMm: number; label: string; picks: RemnantPick[]; onChange: (p: RemnantPick[]) => void }) {
  // enabled only while open (this component mounts on open); kept for the page visit, nothing in the register changes while the page is used
  const q = useQuery({ queryKey: ['cp-plate-test', 'remnants', grade, thicknessMm], queryFn: () => getPlateRemnants(grade, thicknessMm), staleTime: Infinity, gcTime: Infinity, refetchOnWindowFocus: false, retry: false })
  const small = { fontSize: 12, color: c('chrome-600') } as const
  const th = { padding: '4px 8px', fontWeight: 500, textAlign: 'left', whiteSpace: 'nowrap', fontSize: 11, color: c('chrome-600') } as const
  const td = { padding: '4px 8px', verticalAlign: 'top', fontSize: 12 } as const
  if (q.isError) return <div style={{ fontSize: 12, color: c('molten-600') }}>Could not read remnants</div>
  if (!q.data) return <div style={{ ...small, display: 'inline-flex', alignItems: 'center', gap: 4 }}><Loader2 size={12} className="animate-spin" />Reading remnants…</div>
  if (!q.data.length) return <div style={small}>No remnants in the register for this grade and thickness</div>
  const set = (r: PlateRegisterRemnant, count: number) => {
    const rest = picks.filter(p => p.id !== r.id)
    onChange(count > 0 ? [...rest, { id: r.id, offcutNo: r.offcutNo, widthMm: r.widthMm!, lengthMm: r.lengthMm!, count }] : rest)
  }
  return (
    <table data-testid={`remnants-${label}`} className="tabular-nums" style={{ borderCollapse: 'collapse', color: c('chrome-900') }}>
      <thead><tr>
        <th style={th}>Offcut no.</th><th style={th}>Width × length (mm)</th><th style={{ ...th, textAlign: 'right' }}>Area (m²)</th>
        <th style={{ ...th, textAlign: 'right' }}>Available</th><th style={th}>Project / zone</th><th style={th}>Count</th>
      </tr></thead>
      <tbody>
        {q.data.map(r => {
          const off = r.reason != null
          const dim = off ? c('chrome-400') : c('chrome-900')
          return (
            <tr key={r.id} data-testid={`remnant-${r.offcutNo}`} style={{ borderTop: `1px solid ${c('chrome-100')}`, color: dim }}>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>{r.offcutNo}</td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>{r.widthMm != null && r.lengthMm != null ? `${mm(Math.min(r.widthMm, r.lengthMm))} × ${mm(Math.max(r.widthMm, r.lengthMm))}` : '-'}</td>
              <td style={{ ...td, textAlign: 'right' }}>{r.areaM2 != null ? r.areaM2.toFixed(3) : '-'}</td>
              <td style={{ ...td, textAlign: 'right' }}>{r.available.toLocaleString('en-US')}</td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}>{[r.projectCode, r.zoneCode].filter(Boolean).join(' / ') || '-'}</td>
              <td style={td}>{off ? <span data-testid={`remnant-reason-${r.offcutNo}`} style={{ fontSize: 11, maxWidth: 320, display: 'inline-block' }}>{r.reason}</span>
                : <CountBox r={r} label={label} value={picks.find(p => p.id === r.id)?.count ?? 0} onCommit={n => set(r, n)} />}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

/** The 'Remnants from register' link of one group row and its list. */
export function PlateRemnantPicker({ grade, thicknessMm, label, picks, onChange }: { grade: string | null; thicknessMm: number; label: string; picks: RemnantPick[]; onChange: (p: RemnantPick[]) => void }) {
  const [open, setOpen] = useState(false)
  const n = picks.reduce((a, p) => a + p.count, 0)
  return (
    <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <button type="button" aria-expanded={open} aria-label={`Remnants from register for ${label}`} onClick={() => setOpen(!open)} style={link}>Remnants from register</button>
        <InfoTip label={`About remnants from register for ${label}`} text={TIP} />
        {n > 0 && <span data-testid={`picked-${label}`} style={{ fontSize: 11, color: c('chrome-600') }}>{`${n.toLocaleString('en-US')} picked`}</span>}
      </span>
      {open && <RemnantList grade={grade} thicknessMm={thicknessMm} label={label} picks={picks} onChange={onChange} />}
    </div>
  )
}
