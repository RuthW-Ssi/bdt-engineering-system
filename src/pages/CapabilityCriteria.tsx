import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BASES, mcapApi, TECHNOLOGIES, type Criterion, type CriterionBody, type Technology } from '../api/machine-capability'
import { usePermission } from '../hooks/usePermission'
import { apiErrorText } from '../components/partProduction/kitLabels'

const th = { textAlign: 'left', padding: '6px 10px', fontSize: 12, color: '#616161', borderBottom: '1px solid #E0E0E0' } as const
const td = { padding: '6px 10px', fontSize: 13, borderBottom: '1px solid #F0F0F0' } as const
const inp = { border: '1px solid #C2C2C2', borderRadius: 4, height: 30, padding: '0 6px', fontSize: 13, width: 90 } as const
const lim = (base: number | null, per: number) => (base == null ? 'recorded only' : per ? `${base} + ${per}/mm` : String(base))
const numOrNull = (s: string) => (s.trim() === '' ? null : Number(s))

// Criteria are versioned: "New version" never edits a row, it deactivates it and adds the next one.
export function CapabilityCriteria() {
  const qc = useQueryClient()
  const canUpdate = usePermission('machine-capability', 'update')
  const [tech, setTech] = useState<Technology | ''>('')
  const [showOld, setShowOld] = useState(false)
  const [edit, setEdit] = useState<Criterion | null>(null)
  const list = useQuery({ queryKey: ['mcap', 'criteria', tech, showOld], queryFn: () => mcapApi.listCriteria({ technology: tech || undefined, include_inactive: showOld || undefined }) })
  return (
    <div style={{ padding: '16px 24px', overflowY: 'auto', height: 'calc(100vh - 56px)' }}>
      <div className="flex items-center gap-3" style={{ marginBottom: 12 }}>
        <Link to="/machine-capability" style={{ fontSize: 13, color: '#1565C0' }}>CNC Capability</Link>
        <span style={{ fontSize: 18, fontWeight: 600 }}>Criteria</span>
        <select aria-label="Technology" value={tech} onChange={e => setTech(e.target.value as Technology | '')} style={{ height: 32, border: '1px solid #C2C2C2', borderRadius: 4, padding: '0 8px', fontSize: 13 }}>
          <option value="">All technologies</option>
          {TECHNOLOGIES.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        <label className="flex items-center gap-1" style={{ fontSize: 13 }}><input type="checkbox" checked={showOld} onChange={e => setShowOld(e.target.checked)} />Show old versions</label>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', background: '#fff' }}>
        <thead><tr>{['Technology', 'Level', 'Metric', 'Thickness', 'Eval', 'Pass', 'Limited', 'Readings', 'Basis', 'Ver', ''].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
        <tbody>
          {(list.data ?? []).map(c => (
            <tr key={c.id} style={{ opacity: c.active ? 1 : 0.5 }}>
              <td style={td}>{c.technology}</td><td style={td}>{c.level}</td><td style={td}>{c.metric} ({c.unit})</td>
              <td style={td}>{c.thick_min_mm ?? 0}-{c.thick_max_mm ?? '∞'}</td><td style={td}>{c.eval}</td>
              <td style={td}>{lim(c.pass_base, c.pass_per_thk)}</td><td style={td}>{lim(c.limited_base, c.limited_per_thk)}</td>
              <td style={td}>{c.min_readings}</td><td style={td}>{c.basis}</td><td style={td}>v{c.version}{c.active ? '' : ' (old)'}</td>
              <td style={td}>{canUpdate && c.active && <button style={{ fontSize: 13, color: '#C8202A', background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => setEdit(c)}>New version</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit && <VersionDialog from={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); qc.invalidateQueries({ queryKey: ['mcap', 'criteria'] }) }} />}
    </div>
  )
}

function VersionDialog({ from, onClose, onSaved }: { from: Criterion; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    pass_base: from.pass_base?.toString() ?? '', pass_per_thk: String(from.pass_per_thk), limited_base: from.limited_base?.toString() ?? '', limited_per_thk: String(from.limited_per_thk),
    min_readings: String(from.min_readings), basis: from.basis, source_ref: from.source_ref ?? '',
  })
  const save = useMutation({
    mutationFn: () => {
      const body: CriterionBody = {
        replaces_id: from.id, level: from.level, technology: from.technology, thick_min_mm: from.thick_min_mm, thick_max_mm: from.thick_max_mm,
        metric: from.metric, unit: from.unit, eval: from.eval, pass_base: numOrNull(f.pass_base), pass_per_thk: Number(f.pass_per_thk) || 0,
        limited_base: numOrNull(f.limited_base), limited_per_thk: Number(f.limited_per_thk) || 0, min_readings: Number(f.min_readings), basis: f.basis,
        ...(f.source_ref.trim() ? { source_ref: f.source_ref.trim() } : {}),
      }
      return mcapApi.createCriterion(body)
    },
    onSuccess: onSaved,
  })
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value })
  const valid = Number(f.min_readings) >= 1 && (f.pass_base.trim() === '') === (f.limited_base.trim() === '')
  return (
    <div className="fixed inset-0 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.4)', zIndex: 50 }} role="dialog" aria-label="New criterion version">
      <div className="bg-white rounded-md p-5" style={{ width: 460 }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>New version: {from.technology} {from.level} {from.metric}</h2>
        <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 13 }}>
          <label>Pass limit<input aria-label="Pass base" style={inp} value={f.pass_base} onChange={set('pass_base')} /></label>
          <label>Pass per mm thick<input aria-label="Pass per thk" style={inp} value={f.pass_per_thk} onChange={set('pass_per_thk')} /></label>
          <label>Limited limit<input aria-label="Limited base" style={inp} value={f.limited_base} onChange={set('limited_base')} /></label>
          <label>Limited per mm thick<input aria-label="Limited per thk" style={inp} value={f.limited_per_thk} onChange={set('limited_per_thk')} /></label>
          <label>Min readings<input aria-label="Min readings" type="number" style={inp} value={f.min_readings} onChange={set('min_readings')} /></label>
          <label>Basis<select aria-label="Basis" style={inp} value={f.basis} onChange={set('basis')}>{BASES.map(b => <option key={b}>{b}</option>)}</select></label>
          <label style={{ gridColumn: '1 / 3' }}>Source<input aria-label="Source" style={{ ...inp, width: '100%' }} value={f.source_ref} onChange={set('source_ref')} /></label>
        </div>
        <div style={{ fontSize: 12, color: '#8E8E8E', marginTop: 6 }}>Leave both limits empty to record the metric without judging it. The old version is kept for history.</div>
        {save.isError && <div role="alert" style={{ color: '#C8202A', fontSize: 13, marginTop: 6 }}>{apiErrorText(save.error)}</div>}
        <div className="flex justify-end gap-2 mt-3">
          <button style={{ height: 34, padding: '0 14px', border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff' }} onClick={onClose}>Cancel</button>
          <button style={{ height: 34, padding: '0 14px', borderRadius: 4, border: 'none', color: '#fff', background: '#C8202A', opacity: valid ? 1 : 0.5 }} disabled={!valid || save.isPending} onClick={() => save.mutate()}>Save new version</button>
        </div>
      </div>
    </div>
  )
}
