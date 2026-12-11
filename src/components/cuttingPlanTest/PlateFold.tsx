import type { ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'

// CP-Plate-Test layout C (Tao 2026-12-11): a section folded to one line. The body stays mounted when folded
// (display: none), so what was typed or picked inside it is not lost. Chevron as in the result table.
const c = (name: string) => `var(--color-${name})`

export function Fold({ title, summary, open, onToggle, testId, children }: {
  title: string; summary?: ReactNode; open: boolean; onToggle: () => void; testId?: string; children: ReactNode
}) {
  return (
    <div data-testid={testId} style={{ background: 'white', border: `1px solid ${c('chrome-100')}`, borderRadius: 8 }}>
      <button type="button" aria-expanded={open} onClick={onToggle}
        style={{ width: '100%', background: 'none', border: 'none', padding: '11px 14px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 10, textAlign: 'left', fontSize: 13, color: c('chrome-600') }}>
        {open ? <ChevronDown size={14} style={{ color: c('chrome-600'), flexShrink: 0 }} /> : <ChevronRight size={14} style={{ color: c('chrome-600'), flexShrink: 0 }} />}
        <span style={{ fontWeight: 700, color: c('chrome-900'), minWidth: 72 }}>{title}</span>
        <span data-testid={testId ? `${testId}-summary` : undefined} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>{summary}</span>
      </button>
      <div style={{ display: open ? 'flex' : 'none', flexDirection: 'column', gap: 16, padding: '4px 14px 14px', minWidth: 0 }}>{children}</div>
    </div>
  )
}
