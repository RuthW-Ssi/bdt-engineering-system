import { Fragment } from 'react'
import type { ProgressPhaseDef } from '../../api/projectProgress'
import { phaseLetters } from './statusMeta'

// "F 100% · M 100% · T 96%" — every phase with its first letter (two letters
// when two phases would share one). The letter carries the phase name as its
// hover title; a null % (waits for the BOM weight) shows "—".
export function PhasePctList({ phases, pcts, dim, separator = '·' }: {
  phases: ProgressPhaseDef[]
  pcts: Record<number, number | null | undefined>
  dim?: boolean
  separator?: string
}) {
  const letters = phaseLetters(phases)
  return (
    <>
      {phases.map((p, i) => {
        const v = pcts[p.id]
        return (
          <Fragment key={p.id}>
            {i > 0 && <span style={{ color: 'var(--color-chrome-200)', margin: '0 4px' }}>{separator}</span>}
            <span title={p.name} style={{ cursor: 'help' }}>{letters.get(p.id)}</span>{' '}
            <b style={dim ? undefined : { fontSize: 12.5, color: 'var(--color-chrome-900)' }}>{v == null ? '—' : `${v.toFixed(0)}%`}</b>
          </Fragment>
        )
      })}
    </>
  )
}

// "12,500 kg paid · waiting for BOM weight" — kg typed on marks that have no BOM weight yet (BIM placeholder
// marks included). One muted line per kg stage with such kg; nothing when there is none. Not for customers.
export function HeldKgNotes({ phases, rollups }: {
  phases: ProgressPhaseDef[]
  rollups: { phase_id: number; held_by_stage?: { stage_id: number; kg: number }[] }[]
}) {
  const names = new Map(phases.flatMap(p => p.stages).map(s => [s.id, s.name]))
  const lines = rollups.flatMap(r => (r.held_by_stage ?? []).filter(h => h.kg > 0).map(h => ({ id: h.stage_id, kg: h.kg, name: names.get(h.stage_id) ?? 'kg' })))
  if (!lines.length) return null
  return (
    <>
      {lines.map(l => (
        <div key={l.id} style={{ fontSize: 11, color: 'var(--color-chrome-400)', fontWeight: 400, marginTop: 2, whiteSpace: 'nowrap' }}>
          {l.kg.toLocaleString('en-US', { maximumFractionDigits: 0 })} kg {l.name.toLowerCase()} · waiting for BOM weight
        </div>
      ))}
    </>
  )
}
