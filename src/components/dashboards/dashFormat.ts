import type { CSSProperties } from 'react'

export const PALETTE = { ok: '#1E7B4F', warn: '#B45309', bad: '#B42318', na: '#6B7280', acc: '#1F4E79', accLight: '#C7D2DE' } as const
export const SERIES_COLORS = ['#1F4E79', '#7A9CC0', '#D9A441', '#1E7B4F', '#B42318', '#6B7280']
// Proposed thresholds mirroring backend constants — proposals, not policy.
export const THRESHOLDS = { GAP_RED_PTS: 10, DATA_WARN_PCT: 80, YIELD_RED_PTS: 5 } as const
export const NO_DATA = 'ยังไม่มีข้อมูล'

/** "–" for null/undefined/NaN, otherwise the formatter result. */
export const orDash = (n: number | null | undefined, f: (v: number) => string) => (n == null || Number.isNaN(n) ? '–' : f(n))

export const dashTh: CSSProperties = { textAlign: 'left', padding: 8, fontSize: 13, fontWeight: 600, color: '#4B5563', borderBottom: '1px solid #D1D5DB', background: '#F9FAFB', whiteSpace: 'nowrap' }
export const dashTd: CSSProperties = { padding: 8, fontSize: 13, color: '#111827', borderBottom: '1px solid #EEF0F3', fontVariantNumeric: 'tabular-nums' }
export const dashNum: CSSProperties = { textAlign: 'right' }

/** YYYY-MM → short Thai label like "พ.ย. 26". */
const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']
export function monthLabel(p: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})$/.exec(p ?? '')
  return m ? `${TH_MONTHS[+m[2] - 1]} ${m[1].slice(2)}` : '–'
}
