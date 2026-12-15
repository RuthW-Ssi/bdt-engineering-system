import { useMemo, useState } from 'react'
import { STANDARD_PHASE_COLORS, isHexColor } from './statusMeta'

// Swatches come from the app's theme tokens (src/index.css `--color-*`) plus the
// Standard preset's own phase colours; "Custom" takes any #RRGGBB.
const TOKENS: [string, string][] = [
  ['ssi-600', '#C8202A'], ['molten-400', '#BA7517'], ['green-600', '#639922'], ['teal-500', '#14B8A6'],
  ['steel-600', '#185FA5'], ['steel-800', '#0C447C'], ['ssi-800', '#8A1520'], ['chrome-600', '#555555'],
]

export function phaseSwatches(): string[] {
  const root = typeof document !== 'undefined' ? getComputedStyle(document.documentElement) : null
  const fromTokens = TOKENS.map(([name, fallback]) => (root?.getPropertyValue(`--color-${name}`).trim() || fallback).toUpperCase())
  return [...new Set([...STANDARD_PHASE_COLORS, ...fromTokens])]
}

export function PhaseColorPicker({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  const swatches = useMemo(phaseSwatches, [])
  const [draft, setDraft] = useState<string | null>(null) // custom hex being typed
  const shown = draft ?? value
  const valid = isHexColor(shown)
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }} role="group" aria-label="Phase colour">
      {swatches.map(c => (
        <button key={c} type="button" aria-label={`Colour ${c}`} aria-pressed={value.toUpperCase() === c} onClick={() => { setDraft(null); onChange(c) }}
          style={{
            width: 20, height: 20, borderRadius: '50%', background: c, cursor: 'pointer', padding: 0,
            border: value.toUpperCase() === c ? '2px solid var(--color-chrome-900)' : '2px solid white', boxShadow: '0 0 0 1px var(--color-chrome-200)',
          }} />
      ))}
      <span style={{ fontSize: 11.5, color: 'var(--color-chrome-600)', marginLeft: 4 }}>Custom</span>
      <input aria-label="Custom colour hex" value={shown} maxLength={7} placeholder="#RRGGBB"
        onChange={e => {
          const v = e.target.value.startsWith('#') || !e.target.value ? e.target.value : `#${e.target.value}`
          setDraft(v)
          if (isHexColor(v)) { onChange(v.toUpperCase()); setDraft(null) }
        }}
        onBlur={() => setDraft(null)}
        style={{ width: 74, height: 26, border: `1px solid ${valid ? 'var(--color-chrome-100)' : 'var(--color-ssi-600)'}`, borderRadius: 7, padding: '0 8px', font: 'inherit', fontSize: 12, fontFamily: 'IBM Plex Mono, ui-monospace, monospace' }} />
    </div>
  )
}
