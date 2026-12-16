import { useState } from 'react'
import { buildCutBody, prefillRemnants, type RemnantDraft } from './CuttingOrderRules'
import type { CuttingOrderRemnantPlan } from '../../api/pp-cutting-orders'

interface Props {
  planned: CuttingOrderRemnantPlan[] | undefined
  busy: boolean
  onCancel: () => void
  onSubmit: (body: CutBody) => void
}
type CutBody = Extract<ReturnType<typeof buildCutBody>, { ok: true }>['body']

// Cut done: remnant rows prefilled from the plan's remnants; "no remnant" sends none.
export function CuttingOrderCutDialog({ planned, busy, onCancel, onSubmit }: Props) {
  const [noRemnant, setNoRemnant] = useState(false)
  const [rows, setRows] = useState<RemnantDraft[]>(() => prefillRemnants(planned))
  const [error, setError] = useState('')

  function submit() {
    const r = buildCutBody(noRemnant, rows)
    if (!r.ok) { setError(r.error); return }
    setError('')
    onSubmit(r.body)
  }
  const set = (i: number, k: keyof RemnantDraft, v: string) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, [k]: v } : r)))
  const inp = { width: 110, height: 30, fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, padding: '0 6px' } as const

  return (
    <div className="fixed inset-0 flex items-center justify-center" style={{ background: 'rgba(0,0,0,0.4)', zIndex: 50 }} role="dialog" aria-label="Cut done">
      <div className="bg-white rounded-md p-5" style={{ width: 480, maxHeight: '90vh', overflowY: 'auto' }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, marginBottom: 4 }}>Cut done</h2>
        <p style={{ fontSize: 12, color: '#8E8E8E', marginBottom: 12 }}>The plate is consumed, its tags become cut and each remnant below becomes an available plate. This cannot be undone.</p>
        <label className="flex items-center gap-2" style={{ fontSize: 13, marginBottom: 10 }}>
          <input type="checkbox" checked={noRemnant} onChange={e => setNoRemnant(e.target.checked)} />No remnant
        </label>
        {!noRemnant && (
          <div className="flex flex-col gap-2">
            {rows.length === 0 && <div style={{ fontSize: 12, color: '#8E8E8E' }}>The plan has no remnants. Add one, or tick "No remnant".</div>}
            {rows.map((r, i) => (
              <div key={i} className="flex items-center gap-2">
                <input aria-label={`Remnant ${i + 1} length`} value={r.length_mm} onChange={e => set(i, 'length_mm', e.target.value)} style={inp} inputMode="decimal" />
                <span style={{ fontSize: 12 }}>L x</span>
                <input aria-label={`Remnant ${i + 1} width`} value={r.width_mm} onChange={e => set(i, 'width_mm', e.target.value)} style={inp} inputMode="decimal" />
                <span style={{ fontSize: 12 }}>W mm</span>
                <button onClick={() => setRows(rs => rs.filter((_, j) => j !== i))} style={{ fontSize: 12, color: '#C8202A', background: 'none', border: 'none' }}>Remove</button>
              </div>
            ))}
            <button onClick={() => setRows(rs => [...rs, { length_mm: '', width_mm: '' }])} style={{ fontSize: 12, color: '#1565C0', background: 'none', border: 'none', textAlign: 'left' }}>+ Add remnant</button>
          </div>
        )}
        {error && <div role="alert" style={{ color: '#C8202A', fontSize: 12, marginTop: 8 }}>{error}</div>}
        <div className="flex justify-end gap-2 mt-4">
          <button onClick={onCancel} style={{ height: 34, padding: '0 14px', fontSize: 13, border: '1px solid #C2C2C2', borderRadius: 4, background: '#fff' }}>Cancel</button>
          <button onClick={submit} disabled={busy} style={{ height: 34, padding: '0 14px', fontSize: 13, fontWeight: 600, color: '#fff', background: '#C8202A', border: 'none', borderRadius: 4, opacity: busy ? 0.5 : 1 }}>
            {busy ? 'Saving...' : 'Confirm cut'}
          </button>
        </div>
      </div>
    </div>
  )
}
