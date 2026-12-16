import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { mcapApi, MODES, TECHNOLOGIES, type Mode, type Technology } from '../api/machine-capability'
import { usePermission } from '../hooks/usePermission'
import { useConfirm } from '../components/ui/ConfirmDialog'
import { apiErrorText } from '../components/partProduction/kitLabels'
import { ResultPill } from '../components/machineCapability/ResultPill'

const th = { textAlign: 'left', padding: '6px 10px', fontSize: 12, color: '#616161', borderBottom: '1px solid #E0E0E0' } as const
const td = { padding: '6px 10px', fontSize: 13, borderBottom: '1px solid #F0F0F0' } as const
const btn = (primary = false) => ({ height: 34, padding: '0 14px', fontSize: 13, fontWeight: 600, borderRadius: 4, cursor: 'pointer', color: primary ? '#fff' : '#1F1F1F', background: primary ? '#C8202A' : '#fff', border: primary ? 'none' : '1px solid #C2C2C2' }) as const

export function CapabilityProfile() {
  const id = Number(useParams().id)
  const qc = useQueryClient()
  const confirm = useConfirm()
  const canUpdate = usePermission('machine-capability', 'update')
  const canCreate = usePermission('machine-capability', 'create')
  const cfg = useQuery({ queryKey: ['mcap', 'config', id], queryFn: () => mcapApi.getConfig(id), enabled: id > 0 })
  const profile = useQuery({ queryKey: ['mcap', 'profile', id], queryFn: () => mcapApi.profile(id), enabled: id > 0 })
  // edits sit on top of the saved config; null = untouched
  const [modeEdit, setMode] = useState<Mode | null>(null)
  const [techsEdit, setTechs] = useState<Technology[] | null>(null)
  const mode = modeEdit ?? cfg.data?.config.mode ?? 'OFF'
  const techs = techsEdit ?? cfg.data?.config.technologies ?? []
  const refresh = () => qc.invalidateQueries({ queryKey: ['mcap'] })

  const save = useMutation({ mutationFn: () => mcapApi.putConfig(id, { mode, technologies: techs }), onSuccess: () => { setMode(null); setTechs(null); refresh() } })
  const changed = useMutation({ mutationFn: () => mcapApi.consumableChanged(id), onSuccess: refresh })

  if (cfg.isLoading) return <div className="flex items-center justify-center" style={{ height: 200 }}><Loader2 className="animate-spin" size={20} /></div>
  if (!cfg.data) return <div className="p-6" style={{ color: '#8E8E8E' }}>Machine not found</div>
  const m = cfg.data.machine
  const toggle = (t: Technology) => setTechs(techs.includes(t) ? techs.filter(x => x !== t) : [...techs, t])

  async function onConsumable() {
    if (await confirm({ title: 'Consumable changed?', message: "Today's quick check stops counting; a new quick check is needed before cutting.", variant: 'warning', confirmLabel: 'Consumable changed' })) changed.mutate()
  }

  return (
    <div style={{ padding: '16px 24px', overflowY: 'auto', height: 'calc(100vh - 56px)' }}>
      <div className="flex items-center gap-3" style={{ marginBottom: 12 }}>
        <Link to="/machine-capability" style={{ fontSize: 13, color: '#1565C0' }}>CNC Capability</Link>
        <span style={{ fontSize: 18, fontWeight: 600 }}>{m.code} {m.name}</span>
        <Link to={`/machines/${m.id}`} style={{ fontSize: 13, color: '#1565C0' }}>Machine page</Link>
      </div>

      <Section title="Check mode">
        <div className="flex items-center gap-3" style={{ flexWrap: 'wrap', fontSize: 13 }}>
          <select aria-label="Mode" value={mode} disabled={!canUpdate} onChange={e => setMode(e.target.value as Mode)} style={{ height: 32, border: '1px solid #C2C2C2', borderRadius: 4, padding: '0 8px' }}>
            {MODES.map(x => <option key={x} value={x}>{x}</option>)}
          </select>
          {TECHNOLOGIES.map(t => <label key={t} className="flex items-center gap-1"><input type="checkbox" checked={techs.includes(t)} disabled={!canUpdate} onChange={() => toggle(t)} />{t}</label>)}
          {canUpdate && <button style={btn(true)} disabled={save.isPending} onClick={() => save.mutate()}>Save</button>}
          {canCreate && <button style={btn()} disabled={changed.isPending} onClick={onConsumable}>Consumable changed</button>}
        </div>
        <div style={{ fontSize: 12, color: '#8E8E8E', marginTop: 6 }}>OFF: no check. WARN: warns at Cutting Order issue. ENFORCE: blocks unless overridden.</div>
        {cfg.data.config.consumable_changed_at && <div style={{ fontSize: 12, color: '#616161', marginTop: 4 }}>Consumable last changed {new Date(cfg.data.config.consumable_changed_at).toLocaleString('en-GB')}</div>}
        {(save.isError || changed.isError) && <div role="alert" style={{ color: '#C8202A', fontSize: 13, marginTop: 6 }}>{apiErrorText(save.error ?? changed.error)}</div>}
      </Section>

      <Section title="Profile">
        {profile.isLoading ? <Loader2 className="animate-spin" size={16} /> : !profile.data?.configured || profile.data.technologies.length === 0 ? (
          <div style={{ fontSize: 13, color: '#8E8E8E' }}>No technology set up yet.</div>
        ) : profile.data.technologies.map(t => (
          <div key={t.technology} style={{ marginBottom: 14 }}>
            <div className="flex items-center gap-3" style={{ marginBottom: 4, fontSize: 13 }}>
              <b>{t.technology}</b><ResultPill result={t.status} />
              <span>Quick until {t.valid_until.quick ?? '-'}</span><span>Weekly due {t.valid_until.weekly ?? '-'}</span><span>Monthly due {t.valid_until.monthly ?? '-'}</span>
              {t.error_per_m_mm != null && <span>Error {t.error_per_m_mm} mm/m</span>}
              {t.max_reliable_len_mm != null && <span>Reliable up to {t.max_reliable_len_mm} mm</span>}
              {t.flags.suspect && <span style={{ color: '#B26A00' }}>Suspect: {t.flags.suspect}</span>}
              {t.flags.after_repair_missing && <span style={{ color: '#B26A00' }}>Monthly check missing after repair</span>}
              {t.flags.qc_pending.map(p => <Link key={p} to={`/machine-capability/tests/${p}`} style={{ color: '#1565C0' }}>QC pending #{p}</Link>)}
            </div>
            <table style={{ borderCollapse: 'collapse', background: '#fff' }}>
              <thead><tr>{['Thickness (mm)', 'Tests', 'Kerf mean (mm)', 'Kerf sd'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
              <tbody>
                {t.bands.length === 0 ? <tr><td style={td} colSpan={4}>No valid quick tests yet</td></tr> : t.bands.map(b => (
                  <tr key={b.band}><td style={td}>{b.band}</td><td style={td}>{b.tests}</td><td style={td}>{b.kerf_mm.mean ?? '-'}</td><td style={td}>{b.kerf_mm.sd ?? '-'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
        {canCreate && <Link to={`/machine-capability/tests/new?machine_id=${id}`} style={{ fontSize: 13, color: '#1565C0' }}>Record a test</Link>}
      </Section>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="bg-white" style={{ border: '1px solid #E8E8E8', borderRadius: 6, padding: 14, marginBottom: 12 }}>
      <h2 style={{ fontSize: 14, fontWeight: 600, marginBottom: 8 }}>{title}</h2>
      {children}
    </section>
  )
}
