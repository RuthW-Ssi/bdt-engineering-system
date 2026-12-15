import { useState } from 'react'
import { Info } from 'lucide-react'

// An ⓘ icon with the app's custom hover tooltip (aria-label + onMouseEnter/
// Leave + role="tooltip", see DrawingUploadModal's BOM-mark warning) — never
// the native `title` attribute. Shared by the BOM rename UI (2026-10-21).
// align 'end' (CPP-ST-001, 2026-12-01): the tooltip hangs off the icon's right edge and opens leftwards, for icons near
// the right edge of a table or card. Default 'start' = the original look.
export function InfoTip({ label, text, size = 12, color = '#8E8E8E', align = 'start' }: { label: string; text: string; size?: number; color?: string; align?: 'start' | 'end' }) {
  const [open, setOpen] = useState(false)
  return (
    <span style={{ position: 'relative', display: 'inline-flex' }}>
      <span
        tabIndex={0}
        aria-label={label}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        style={{ display: 'inline-flex', cursor: 'help', color, outline: 'none' }}
      >
        <Info size={size} />
      </span>
      {open && (
        <div role="tooltip" style={{ position: 'absolute', ...(align === 'end' ? { right: 0, left: 'auto' } : { left: 0 }), top: '100%', marginTop: 4, zIndex: 20, width: 'max-content', maxWidth: 240, whiteSpace: 'pre-line', background: 'var(--color-chrome-900)', color: 'white', fontSize: 11, fontWeight: 400, lineHeight: 1.4, textAlign: 'left', textTransform: 'none', letterSpacing: 'normal', borderRadius: 6, padding: '6px 8px', boxShadow: '0 4px 8px color-mix(in srgb, var(--color-chrome-900) 18%, transparent)' }}>
          {text}
        </div>
      )}
    </span>
  )
}
