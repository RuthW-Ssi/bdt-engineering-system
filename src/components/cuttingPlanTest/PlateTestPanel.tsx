import { useState } from 'react'
import { isAxiosError } from 'axios'
import { FlaskConical, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { PLATE_NC_MAX_BYTES, PLATE_NC_MAX_FILES, readPlateNc } from '../../api/cutting-plan-plate-test'
import type { PlateParseResult, PlatePart } from '../../api/cutting-plan-plate-test'
import { FileDropzone } from '../bom/FileDropzone'
import type { FileRejection } from '../bom/FileDropzone'
import { InfoTip } from '../bom/InfoTip'
import { getErrorMessage } from '../../lib/getErrorMessage'

// CP-Plate-Test (CPP-ST-001, 2026-11-30): sibling of CP-Shape-Test for plates. Step 1 reads Tekla NC1 plate files into
// parts, grouped by grade + thickness. Nothing is saved: the result lives in this component only (no storage, no URL).
const c = (name: string) => `var(--color-${name})`
const card = { background: 'white', border: `1px solid ${c('chrome-100')}`, borderRadius: 8, padding: '14px 16px' } as const
// Number helpers take whatever the API sent: null, undefined, NaN or Infinity (JSON turns Infinity into null) show "-".
type Num = number | null | undefined
const finite = (v: Num): v is number => typeof v === 'number' && Number.isFinite(v)
const n = (v: Num, dp = 0) => (finite(v) ? v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp }) : '-')
const mm = (v: Num) => (finite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '-')
const kg = (v: Num) => (!finite(v) ? '-' : v >= 1000 ? `${n(v / 1000, 2)} t` : `${n(v, 1)} kg`) // 19.0 kg, 1.25 t
// a sum with one missing value is unknown ("-"), not that value read as 0
const sum = (vs: Num[]) => vs.reduce<number>((s, v) => s + (finite(v) ? v : NaN), 0)
const plural = (v: Num, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`
const KB = PLATE_NC_MAX_BYTES / 1024
const LIMITS = `up to ${n(PLATE_NC_MAX_FILES)} files, ${KB} KB each`
const WARN_LINES = 8
const holesText = (p: PlatePart) => p.holes.length ? [...p.holes].reverse().map(h => `Ø${mm(h.diameterMm)} × ${n(h.count)}`).join(' · ') : null
const groupKey = (g: { grade: string | null; thicknessMm: number }) => `${g.grade ?? ''}|${g.thicknessMm}`

function Step({ n: num, title, hint }: { n: number; title: string; hint?: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      <span style={{ width: 20, height: 20, borderRadius: 999, background: c('chrome-900'), color: 'white', fontSize: 11, fontWeight: 700, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>{num}</span>
      <span style={{ fontSize: 14, fontWeight: 600, color: c('chrome-900') }}>{title}</span>
      {hint && <span style={{ fontSize: 12, color: c('chrome-600') }}>{hint}</span>}
    </div>
  )
}

interface Run { dropped: number; result: PlateParseResult; leftOut: { file: string; reason: string }[] }

export function PlateTestPanel() {
  const [run, setRun] = useState<Run | null>(null)
  const [reading, setReading] = useState<number | null>(null) // files being read
  const [showAll, setShowAll] = useState(false)

  async function onFiles(accepted: File[], rejected: FileRejection[]) {
    // FileDropzone's size text is in MB; the limit here is KB
    const dropLeftOut = rejected.map(r => ({
      file: r.file.name,
      reason: r.reason.startsWith('File exceeds') ? `File exceeds ${KB} KB (${Math.ceil(r.file.size / 1024)} KB)` : r.reason,
    }))
    let dropped = rejected.length // plus the files the server counts: non-plate NC files are not counted
    const empty: PlateParseResult = { files: 0, parts: [], groups: [], warnings: [] }
    if (!accepted.length) { setRun({ dropped, result: empty, leftOut: dropLeftOut }); setShowAll(false); return }
    setReading(accepted.length)
    try {
      const result = await readPlateNc(accepted)
      dropped += result.files
      setRun({ dropped, result, leftOut: [...dropLeftOut, ...result.warnings] })
      setShowAll(false)
    } catch (e) {
      toast.error(isAxiosError(e) && e.response?.status === 413
        ? `Too many files or files too big: ${LIMITS}.`
        : getErrorMessage(e, 'Could not read the NC files'))
    } finally { setReading(null) }
  }

  const r = run?.result
  const parts = r?.parts ?? []
  const pieces = sum(parts.map(p => p.qty))
  const weight = sum((r?.groups ?? []).map(g => g.weightKg))
  const area = sum((r?.groups ?? []).map(g => g.areaM2))
  const allRead = run ? parts.length === run.dropped : false
  const leftOut = run?.leftOut ?? []
  const shownLeftOut = showAll ? leftOut : leftOut.slice(0, WARN_LINES)

  const th = { padding: '8px 10px', fontWeight: 500, borderTop: `1px solid ${c('chrome-100')}`, whiteSpace: 'nowrap' } as const
  const td = { padding: '8px 10px' } as const
  const right = { ...td, textAlign: 'right' } as const
  // tipEnd: the tooltip opens leftwards, so it is not clipped at the right edge
  const cols: { h: string; tip?: string; right?: boolean; tipEnd?: boolean }[] = [
    { h: 'Mark' }, { h: 'Grade' }, { h: 'Thickness (mm)', right: true }, { h: 'Outer size (mm)', right: true },
    { h: 'Pcs', tip: 'Quantity written in the NC1 file.', right: true },
    { h: 'Area (m²)', tip: 'Per piece: outline less cut-outs. Holes are not taken off.', right: true },
    { h: 'Weight (kg)', tip: 'Per piece. Holes are not taken off. The group line shows the total weight.', right: true },
    { h: 'Cut length (mm)', tip: 'Per piece: torch path round the outline and every hole.', right: true, tipEnd: true },
    { h: 'Holes (mm)', tip: 'Holes per piece, by diameter. Round holes drawn as two half-arcs are counted too.', tipEnd: true },
  ]

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
      <div style={{ ...card, display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
        <FlaskConical size={18} style={{ color: c('steel-600') }} />
        <div style={{ flex: 1, minWidth: 260 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: c('chrome-900') }}>CP-Plate-Test · our own plate cutting plans</div>
          <div style={{ fontSize: 12, color: c('chrome-600') }}>Test bench: reads Tekla NC1 plate files to make our own plate cutting plans. Nothing is saved.</div>
        </div>
      </div>

      <Step n={1} title="Parts" hint="drop the NC1 files of one zone" />
      {/* a flex row: the Part List drop zone (next story) sits beside this one */}
      <div style={{ display: 'flex', gap: 16 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <FileDropzone acceptedFormats={['.nc1', '.nc']} maxFiles={PLATE_NC_MAX_FILES} maxSizeBytes={PLATE_NC_MAX_BYTES} disabled={reading != null}
            hint={`.nc1 or .nc plate files from Tekla · ${LIMITS} · dropping again replaces the list`} onFilesAdded={onFiles} />
        </div>
      </div>
      {reading != null && (
        <div data-testid="plate-reading" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: c('chrome-600') }}>
          <Loader2 size={14} className="animate-spin" />{`Reading ${plural(reading, 'file')}…`}
        </div>
      )}
      {!run && reading == null && <div style={{ fontSize: 12, color: c('chrome-600') }}>Each file becomes one row, grouped by grade and thickness.</div>}

      {run && leftOut.length > 0 && (
        <div data-testid="plate-warnings" style={{ background: c('molten-50'), border: `1px solid ${c('molten-100')}`, borderRadius: 8, padding: 12, fontSize: 12, color: c('molten-600') }}>
          <div style={{ fontWeight: 700 }}>{`Left out: ${n(leftOut.length)} of ${n(run.dropped)} ${run.dropped === 1 ? 'file' : 'files'}`}</div>
          {shownLeftOut.map((w, i) => <div key={i}>{`${w.file} - ${w.reason}`}</div>)}
          {leftOut.length > WARN_LINES && !showAll && (
            <button onClick={() => setShowAll(true)} style={{ background: 'none', border: 'none', padding: 0, marginTop: 4, cursor: 'pointer', fontSize: 12, color: c('steel-800') }}>{`Show all ${n(leftOut.length)}`}</button>
          )}
        </div>
      )}

      {run && !parts.length && <div style={{ fontSize: 12, color: c('chrome-600') }}>{leftOut.length ? 'No plate parts read. Check the files listed above.' : 'No plate files found.'}</div>}

      {run && parts.length > 0 && r && (
        <>
          <div data-testid="plate-totals" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 }}>
            {[
              { v: `${n(parts.length)} of ${n(run.dropped)}`, l: 'Files read', color: allRead ? c('green-800') : c('molten-600') },
              { v: n(r.groups.length), l: 'Groups', tip: 'Grade + thickness. Each group is nested on its own plates.' },
              { v: n(parts.length), l: 'Parts' },
              { v: n(pieces), l: 'Pieces', tip: 'Quantity written in the NC1 files. The Part List step will set the real quantity.' },
              { v: kg(weight), l: 'Weight', tip: 'Plate area × NC1 unit weight (thickness × 7,850 kg/m³). Holes are not taken off, as in the Tekla Part List.' },
              { v: finite(area) ? `${n(area, 2)} m²` : '-', l: 'Area', tip: 'Plate outline less its cut-outs, all pieces. Holes are not taken off, as in the Tekla Part List.', tipEnd: true },
            ].map((t: { v: string; l: string; color?: string; tip?: string; tipEnd?: boolean }) => (
              <div key={t.l} style={card}>
                <div className="tabular-nums" style={{ fontSize: 20, fontWeight: 700, color: t.color ?? c('chrome-900') }}>{t.v}</div>
                <div style={{ fontSize: 12, color: c('chrome-600'), display: 'flex', alignItems: 'center', gap: 4 }}>{t.l}{t.tip && <InfoTip label={`About ${t.l.toLowerCase()}`} text={t.tip} align={t.tipEnd ? 'end' : 'start'} />}</div>
              </div>
            ))}
          </div>

          <div data-testid="plate-parts" style={{ ...card, padding: 0 }}>
            <div style={{ padding: '10px 12px', fontSize: 13, color: c('chrome-600') }}>
              <b style={{ color: c('chrome-900') }}>{plural(run.dropped, 'file')}</b>{` · ${plural(r.groups.length, 'group')} · ${plural(parts.length, 'part')} · ${n(pieces)} pcs`}
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table className="tabular-nums" style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, color: c('chrome-900') }}>
                <thead>
                  <tr style={{ color: c('chrome-600'), fontSize: 12 }}>
                    {cols.map(col => (
                      <th key={col.h} style={{ ...th, textAlign: col.right ? 'right' : 'left' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>{col.h}{col.tip && <InfoTip label={`About ${col.h.toLowerCase()}`} text={col.tip} align={col.tipEnd ? 'end' : 'start'} />}</span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {r.groups.flatMap(g => [
                    <tr key={`g-${groupKey(g)}`} data-testid={`group-${g.grade ?? 'none'}-${g.thicknessMm}`}>
                      <td colSpan={cols.length} style={{ padding: '14px 12px 6px', borderTop: `1px solid ${c('chrome-100')}`, background: c('chrome-50') }}>
                        <span style={{ fontSize: 13, fontWeight: 700, color: c('chrome-900') }}>{`${g.grade ?? 'No grade'} · ${mm(g.thicknessMm)} mm`}</span>
                        <span style={{ fontSize: 12, color: c('chrome-600'), marginLeft: 10 }}>{`${plural(g.parts, 'part')} · ${n(g.pieces)} pcs · ${kg(g.weightKg)}`}</span>
                      </td>
                    </tr>,
                    ...parts.filter(p => groupKey(p) === groupKey(g)).map(p => (
                      <tr key={`${p.mark}|${p.file}`} data-testid={`part-${p.mark}`} style={{ borderTop: `1px solid ${c('chrome-100')}` }}>
                        <td style={{ ...td, fontWeight: 600, whiteSpace: 'nowrap' }}>{p.mark}</td>
                        <td style={td}>{p.grade ?? <span style={{ color: c('chrome-400') }}>-</span>}</td>
                        <td style={right}>{mm(p.thicknessMm)}</td>
                        <td style={{ ...right, whiteSpace: 'nowrap' }}>{`${mm(p.widthMm)} × ${mm(p.lengthMm)}`}</td>
                        <td style={right}>{n(p.qty)}</td>
                        <td style={right}>{n(p.areaM2, 3)}</td>
                        <td style={right}>{n(p.weightKg, 2)}</td>
                        <td style={right}>{n(p.cutLengthMm)}</td>
                        <td style={{ ...td, maxWidth: 220 }}>{holesText(p) ?? <span style={{ color: c('chrome-400') }}>-</span>}</td>
                      </tr>
                    )),
                  ])}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  )
}
