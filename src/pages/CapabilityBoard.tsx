import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { mcapApi, type BoardTech } from '../api/machine-capability'
import { usePermission } from '../hooks/usePermission'
import { dueLabel, techChipLabel } from '../components/machineCapability/capabilityRules'
import { ResultPill } from '../components/machineCapability/ResultPill'

const th = { textAlign: 'left', padding: '8px 12px', fontSize: 12, color: '#616161', borderBottom: '1px solid #E0E0E0' } as const
const td = { padding: '8px 12px', fontSize: 13, borderBottom: '1px solid #F0F0F0', verticalAlign: 'top' } as const

export function TechChip({ t }: { t: BoardTech }) {
  const notes = [
    t.quick && !t.quick.valid ? 'Quick check not valid today' : null,
    dueLabel('Weekly', t.weekly),
    dueLabel('Monthly', t.monthly),
    ...t.reasons.map(r => r.message),
  ].filter(Boolean) as string[]
  return (
    <div style={{ marginBottom: 6 }} title={notes.join('\n')}>
      <ResultPill result={t.status} label={techChipLabel(t)} />
      {t.verdict === 'BLOCK' && <span style={{ color: '#C8202A', fontSize: 11, marginLeft: 6, fontWeight: 600 }}>BLOCKED</span>}
      {notes.slice(0, 2).map(n => <div key={n} style={{ fontSize: 11, color: '#8E8E8E' }}>{n}</div>)}
    </div>
  )
}

export function CapabilityBoard() {
  const board = useQuery({ queryKey: ['mcap', 'board'], queryFn: mcapApi.board, refetchInterval: 60000 })
  const canCreate = usePermission('machine-capability', 'create')
  const d = board.data
  return (
    <div style={{ padding: '16px 24px', overflowY: 'auto', height: 'calc(100vh - 56px)' }}>
      <div className="flex items-center justify-between" style={{ marginBottom: 12 }}>
        <span style={{ fontSize: 18, fontWeight: 600 }}>CNC Capability</span>
        <div className="flex items-center gap-3">
          {d && <Link to="/machine-capability/criteria" style={{ fontSize: 13, color: '#1565C0' }}>Criteria</Link>}
          {d && d.qc_pending > 0 && <span style={{ fontSize: 13, color: '#B26A00', fontWeight: 600 }}>QC pending: {d.qc_pending}</span>}
          {canCreate && <Link to="/machine-capability/tests/new" style={{ height: 34, display: 'inline-flex', alignItems: 'center', padding: '0 14px', fontSize: 13, fontWeight: 600, borderRadius: 4, color: '#fff', background: '#C8202A' }}>New test</Link>}
        </div>
      </div>
      {board.isLoading ? <div className="flex items-center justify-center" style={{ height: 200 }}><Loader2 className="animate-spin" size={20} /></div> : !d || d.items.length === 0 ? (
        <div style={{ color: '#8E8E8E', fontSize: 14, padding: 24 }}>No machines found</div>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse', background: '#fff' }}>
          <thead><tr>{['Machine', 'Mode', 'Technologies (as of ' + d.today + ')', 'Consumable changed'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
          <tbody>
            {d.items.map(m => (
              <tr key={m.machine_id}>
                <td style={td}><Link to={`/machine-capability/machines/${m.machine_id}`} style={{ color: '#C8202A', fontWeight: 600 }}>{m.code}</Link><div style={{ fontSize: 11, color: '#8E8E8E' }}>{m.name}</div></td>
                <td style={td}>{m.configured ? m.mode : 'Not set up'}</td>
                <td style={td}>{m.techs.length === 0 ? <span style={{ color: '#8E8E8E' }}>-</span> : m.techs.map(t => <TechChip key={t.technology} t={t} />)}</td>
                <td style={td}>{m.consumable_changed_at ? new Date(m.consumable_changed_at).toLocaleString('en-GB') : '-'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
