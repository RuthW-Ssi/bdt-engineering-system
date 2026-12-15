import type { ProgressImportChange } from '../../api/projectProgress'
import { fieldLabel } from '../../lib/fabStageLabels'
import { useStageLabels } from '../../hooks/useProjectProgress'


const th: React.CSSProperties = {
  textAlign: 'left', fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase',
  letterSpacing: '0.04em', color: '#ABABAB', padding: '7px 10px', borderBottom: '1px solid #E0E0E0', whiteSpace: 'nowrap',
}
const td: React.CSSProperties = { padding: '8px 10px', borderBottom: '1px solid #EDEFF2', verticalAlign: 'middle' }
const mono: React.CSSProperties = { fontFamily: 'IBM Plex Mono, ui-monospace, monospace' }

// A phase date (`phase:<id>:plan|actual`) arrives as an ISO date — shown dd/mm like the mark history.
function formatValue(v: unknown, unit?: string | null, field?: string): string {
  if (v == null || v === '') return '—'
  if (field?.startsWith('phase:') && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    const d = new Date(v)
    const p = (n: number) => String(n).padStart(2, '0')
    return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}`
  }
  return unit ? `${v} ${unit}` : String(v)
}

// Renders a { zone, mark, field, old, new }[] diff, grouped by zone then
// mark (matches are pre-sorted by the caller's data source, this just
// groups adjacent rows). Used by BOTH the import review modal (previewing
// what WILL change) and the History detail view (what DID change) — same
// shape, same rendering, so the two never read inconsistently.
export function ProgressDiffTable({ changes, emptyMessage = 'No changes' }: { changes: ProgressImportChange[]; emptyMessage?: string }) {
  useStageLabels() // re-render when stage names arrive
  if (!changes.length) {
    return <div style={{ padding: 16, textAlign: 'center', color: '#8E8E8E', fontSize: 12.5 }}>{emptyMessage}</div>
  }

  return (
    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
      <thead>
        <tr>
          <th style={th}>Zone</th>
          <th style={th}>Mark</th>
          <th style={th}>Field</th>
          <th style={th}>Old</th>
          <th style={{ ...th, width: 1 }} />
          <th style={th}>New</th>
        </tr>
      </thead>
      <tbody>
        {changes.map((c, i) => (
          <tr key={`${c.zone}-${c.mark}-${c.field}-${i}`}>
            <td style={{ ...td, color: '#8E8E8E' }}>{c.zone}</td>
            <td style={{ ...td, ...mono, fontWeight: 600 }}>{c.mark}</td>
            <td style={td}>{c.label ?? fieldLabel(c.field)}</td>
            <td style={{ ...td, ...mono, color: 'var(--color-chrome-400)' }}>{formatValue(c.old, c.unit, c.field)}</td>
            <td style={{ ...td, color: '#ABABAB' }}>→</td>
            <td style={{ ...td, ...mono, fontWeight: 600, color: 'var(--color-chrome-900)' }}>{formatValue(c.new, c.unit, c.field)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
