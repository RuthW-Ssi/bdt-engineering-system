import { isAxiosError } from 'axios'
import type { BoardTech, CapabilityBlock, FormCriterion, MeasurementIn, PeriodicState, TestResult } from '../../api/machine-capability'

export const CAPABILITY_REASON_MIN = 10
/** The override reason must be at least 10 characters after trimming (the backend rule). */
export const isValidCapabilityReason = (v: string) => v.trim().length >= CAPABILITY_REASON_MIN

export const RESULT_TONE: Record<TestResult | 'NONE', { bg: string; fg: string }> = {
  PASS: { bg: '#E6F4EA', fg: '#1E7B34' },
  LIMITED: { bg: '#FFF4E0', fg: '#B26A00' },
  FAIL: { bg: '#FDE7E9', fg: '#C8202A' },
  NONE: { bg: '#F0F0F0', fg: '#616161' },
}

/** Board chip text for one technology of a machine: the system status, or "No test" when nothing counts yet. */
export function techChipLabel(t: Pick<BoardTech, 'technology' | 'status'>): string {
  return `${t.technology} ${t.status ?? 'No test'}`
}

/** "Weekly overdue 3d" / "Weekly due 2026-12-20" / null when the level is not required. */
export function dueLabel(name: string, p: PeriodicState | null): string | null {
  if (!p) return null
  if (p.overdue_days != null && p.overdue_days > 0) return `${name} overdue ${p.overdue_days}d`
  if (p.pending_qc_id != null) return `${name} QC pending`
  return p.due_date ? `${name} due ${p.due_date}` : null
}

export interface ReadingRow { nominal: string; measured: string }
export type ReadingDraft = Record<number, ReadingRow[]>

const num = (s: string) => (s.trim() === '' || !Number.isFinite(Number(s)) ? null : Number(s))

/** Empty rows for each criterion: min_readings of them. */
export function emptyDraft(criteria: FormCriterion[]): ReadingDraft {
  return Object.fromEntries(criteria.map(c => [c.criterion_id, Array.from({ length: c.min_readings }, () => ({ nominal: '', measured: '' }))]))
}

/** Rows that are filled in (and valid numbers) become measurements; partly-filled rows are reported. */
export function buildMeasurements(criteria: FormCriterion[], draft: ReadingDraft): { measurements: MeasurementIn[]; error: string | null } {
  const measurements: MeasurementIn[] = []
  for (const c of criteria) {
    const rows = draft[c.criterion_id] ?? []
    let filled = 0
    rows.forEach((r, i) => {
      const m = num(r.measured)
      const n = num(r.nominal)
      if (m == null || (c.needs_nominal && n == null)) return
      filled++
      measurements.push({ metric: c.metric, sample_no: i + 1, measured: m, ...(c.needs_nominal ? { nominal: n } : {}) })
    })
    if (filled < c.min_readings) return { measurements: [], error: `${c.metric}: ${c.min_readings} reading(s) needed, ${filled} filled${c.needs_nominal ? ' (nominal and measured)' : ''}` }
  }
  return { measurements, error: null }
}

/** What stops the submit button: no photo, or missing readings. The verdict is never an input. */
export function submitError(criteria: FormCriterion[], draft: ReadingDraft, hasPhoto: boolean): string | null {
  if (!hasPhoto) return 'Take a photo of the test piece'
  return buildMeasurements(criteria, draft).error
}

export function limitText(c: FormCriterion): string {
  if (!c.judged) return 'recorded only'
  const u = c.unit
  if (c.eval === 'RANGE') return `pass ${c.pass_limit}-${c.limited_limit} ${u}`
  return `pass ≤ ${c.pass_limit} ${u}, limited ≤ ${c.limited_limit} ${u}`
}

/** The issue call answers a capability BLOCK with 409 { code: 'CAPABILITY_BLOCK', reasons, can_override }. */
export function asCapabilityBlock(err: unknown): CapabilityBlock | null {
  if (!isAxiosError(err) || err.response?.status !== 409 || err.response.data?.code !== 'CAPABILITY_BLOCK') return null
  return err.response.data as CapabilityBlock
}


/** "No CNC ready" chip: the technology has machines configured (total > 0) but none passes the check today. */
export function noCncReady(r: { ready: number; total: number } | null | undefined): boolean {
  return !!r && r.total > 0 && r.ready === 0
}

/** The machines of a PLAN that are not ready, for the warning banner. */
export function planNotReady<T extends { ready: boolean }>(items: T[]): T[] {
  return items.filter(i => !i.ready)
}

/** Readable (Thai + English) text for the new capability error codes; any other error falls back to the backend message. */
export function capabilityErrorText(err: unknown, fallback = 'Could not save. Try again.'): string {
  const d = (isAxiosError(err) ? err.response?.data : (err as { response?: { data?: unknown } })?.response?.data) as
    { code?: string; message?: string | string[]; max_bytes?: number; size?: number; content_type?: string | null } | undefined
  switch (d?.code) {
    case 'QC_SAME_PERSON': return 'คนที่ทดสอบไม่สามารถทำ QC เองได้ — ต้องให้คนอื่นวัดซ้ำ / The person who recorded the test cannot QC it. Ask someone else to re-measure.'
    case 'PHOTO_REUSED': return 'รูปนี้ถูกใช้กับการทดสอบอื่นแล้ว — ถ่ายรูปชิ้นทดสอบนี้ใหม่ / This photo is already on another test. Take a new photo of this test piece.'
    case 'PHOTO_EMPTY': return 'ไฟล์รูปว่างเปล่า — ถ่ายรูปใหม่ / The photo file is empty. Take the photo again.'
    case 'PHOTO_TOO_LARGE': {
      const mb = (n?: number) => (n ? `${Math.round((n / 1024 / 1024) * 10) / 10} MB` : '')
      return `รูปใหญ่เกินไป (${mb(d.size)}, สูงสุด ${mb(d.max_bytes) || '8 MB'}) — ลดความละเอียดแล้วถ่ายใหม่ / The photo is too large (${mb(d.size)}, max ${mb(d.max_bytes) || '8 MB'}). Take it at a lower resolution.`
    }
    case 'PHOTO_TYPE': return `ชนิดไฟล์รูปไม่รองรับ (${d.content_type ?? 'ไม่ทราบ'}) — ใช้ JPEG, PNG หรือ WebP / Unsupported photo type (${d.content_type ?? 'unknown'}). Use JPEG, PNG or WebP.`
    case 'VOID_FAIL_NEEDS_RETEST': return 'ผลทดสอบนี้ FAIL — ต้องบันทึกการทดสอบใหม่ของเครื่องเดิมก่อน จึงจะยกเลิกอันนี้ได้ / This test failed. Record a new test on the same machine first, then void this one.'
    default: {
      const m = d?.message
      return (Array.isArray(m) ? m.join(', ') : m) || fallback
    }
  }
}
