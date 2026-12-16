import type { CSSProperties } from 'react'

// Number formatting shared by the cost pages.
const thb = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 0 })
const dec2 = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export const fmtTHB = (n: number | null | undefined) => (n == null ? '–' : thb.format(n))
export const fmt2 = (n: number | null | undefined) => (n == null ? '–' : dec2.format(n))
export const fmtPct = (n: number | null | undefined) => (n == null ? '–' : `${dec2.format(n)}%`)
/** Red when actual is over budget (positive variance), green when under. */
export const varianceColor = (v: number) => (v > 0 ? '#C8202A' : v < 0 ? '#1E7F4F' : '#555')

export const KIND_LABEL: Record<string, string> = { ESTIMATE: 'ประมาณการ', BUDGET: 'งบประมาณ', ACTUAL: 'ต้นทุนจริง', OUTPUT: 'ผลผลิต (Production Report)', USAGE: 'เหล็กแผ่นที่ใช้ (Material usage)' }
export const STATUS_STYLE: Record<string, { bg: string; fg: string; label: string }> = {
  STAGED: { bg: '#FFF4E0', fg: '#A15C00', label: 'รอ post' },
  POSTED: { bg: '#E6F4EC', fg: '#1E7F4F', label: 'posted' },
  REVERTED: { bg: '#F5F5F5', fg: '#8E8E8E', label: 'ย้อนแล้ว' },
}

export const th: CSSProperties = { textAlign: 'right', padding: '8px 10px', fontSize: 12, fontWeight: 600, color: '#555', borderBottom: '1px solid #E0E0E0', whiteSpace: 'nowrap', background: '#FAFAFA' }
export const td: CSSProperties = { textAlign: 'right', padding: '8px 10px', fontSize: 13, borderBottom: '1px solid #F0F0F0', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }
export const card: CSSProperties = { background: '#fff', border: '1px solid #E0E0E0', borderRadius: 8, padding: 16 }
