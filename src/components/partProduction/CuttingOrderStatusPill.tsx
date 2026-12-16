import type { CoStatus } from '../../api/pp-cutting-orders'

const COLORS: Record<CoStatus, { bg: string; fg: string }> = {
  DRAFT: { bg: '#F5F5F5', fg: '#616161' },
  RESERVED: { bg: '#FFF4E0', fg: '#B26A00' },
  ISSUED: { bg: '#E3F0FF', fg: '#1565C0' },
  CUT: { bg: '#E6F4EA', fg: '#1E7B34' },
}

export function CuttingOrderStatusPill({ status }: { status: CoStatus }) {
  const c = COLORS[status]
  return <span style={{ background: c.bg, color: c.fg, borderRadius: 999, padding: '2px 10px', fontSize: 12, fontWeight: 600 }}>{status}</span>
}
