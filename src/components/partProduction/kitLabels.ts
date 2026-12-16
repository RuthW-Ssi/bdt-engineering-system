import type { GateMode, KitLine, KitStatus, Stage, StageKitSummary, StageStatus } from '../../api/pp-kits'

export const KIT_STATUS_LABEL: Record<KitStatus, string> = {
  NO_PLATE_PARTS: 'No plate parts',
  NOT_STARTED: 'Not started',
  PARTIAL: 'Partial',
  CUT: 'Cut',
  COMPLETE: 'Complete',
}

export const KIT_STATUS_CLASS: Record<KitStatus, string> = {
  NO_PLATE_PARTS: 'bg-gray-100 text-gray-600',
  NOT_STARTED: 'bg-red-100 text-red-700',
  PARTIAL: 'bg-amber-100 text-amber-800',
  CUT: 'bg-blue-100 text-blue-700',
  COMPLETE: 'bg-green-100 text-green-700',
}

// Pieces the assembly still needs before its kit is COMPLETE (sorted into the kit).
export const lineMissing = (l: Pick<KitLine, 'demand' | 'sorted'>) => Math.max(0, l.demand - l.sorted)

// Where the not-yet-sorted pieces of a line stand, with the COs that carry them (backend splits demand in this order).
export function lineStandings(l: KitLine): string[] {
  const cos = (statuses: string[]) => {
    const codes = l.tags.filter(t => statuses.includes(t.co_status)).map(t => t.co_code)
    return codes.length ? ` (${[...new Set(codes)].join(', ')})` : ''
  }
  const out: string[] = []
  if (l.cut > l.sorted) out.push(`${l.cut - l.sorted} cut, waiting to be sorted${cos(['CUT'])}`)
  if (l.issued) out.push(`${l.issued} on issued plate${cos(['ISSUED'])}`)
  if (l.reserved) out.push(`${l.reserved} on reserved plate${cos(['RESERVED'])}`)
  if (l.waiting_plate) out.push(`${l.waiting_plate} waiting for plate${cos(['DRAFT'])}`)
  if (l.not_nested) out.push(`${l.not_nested} not nested`)
  return out
}

// The scan page's default: confirm everything on the tag unless a sorted qty was already recorded.
export function defaultSortQty(qty: number, qtySorted: number): number {
  return qtySorted > 0 ? qtySorted : qty
}

// min = pieces already issued to kits (P2): sorted cannot drop below them.
export function sortQtyError(value: number, qty: number, min = 0): string | null {
  if (!Number.isInteger(value)) return 'Enter a whole number'
  if (value < min || value > qty) return `Must be between ${min} and ${qty}`
  return null
}

// ---- P2: Kit-BU / Kit-FIT ----
export const STAGE_STATUS_LABEL: Record<StageStatus, string> = {
  NA: 'N/A',
  NOT_STARTED: 'Not started',
  PARTIAL: 'Partial',
  CUT: 'Cut',
  READY: 'Ready to issue',
  ISSUED_PARTIAL: 'Partly issued',
  ISSUED: 'Issued',
}
export const STAGE_STATUS_CLASS: Record<StageStatus, string> = {
  NA: 'bg-gray-100 text-gray-400',
  NOT_STARTED: 'bg-red-100 text-red-700',
  PARTIAL: 'bg-amber-100 text-amber-800',
  CUT: 'bg-blue-100 text-blue-700',
  READY: 'bg-green-100 text-green-700',
  ISSUED_PARTIAL: 'bg-teal-100 text-teal-800',
  ISSUED: 'bg-emerald-200 text-emerald-900',
}
export const STAGE_LABEL: Record<Stage, string> = { BU: 'Kit-BU', FIT: 'Kit-FIT' }
export const GATE_MODE_LABEL: Record<GateMode, string> = { OFF: 'Gate off', WARN: 'Gate warn', BLOCK: 'Gate block' }
export const GATE_MODE_CLASS: Record<GateMode, string> = {
  OFF: 'bg-gray-100 text-gray-600',
  WARN: 'bg-amber-100 text-amber-800',
  BLOCK: 'bg-red-100 text-red-700',
}

// "ready/total" cell text: sets ready to issue now, sets issued so far, sets held by a pending 100% QC.
export function setsText(k: Pick<StageKitSummary, 'status' | 'sets_total' | 'sets_issued' | 'sets_ready' | 'sets_qc_hold'>): string {
  if (k.status === 'NA') return '-'
  const held = k.sets_qc_hold ? ` · ${k.sets_qc_hold} waiting QC 100%` : ''
  return `${k.sets_ready} ready · ${k.sets_issued}/${k.sets_total} issued${held}`
}

// Most sets one issue can take: the ready ones, never more than what is left to issue.
export function maxIssueSets(k: Pick<StageKitSummary, 'status' | 'sets_total' | 'sets_issued' | 'sets_ready'>): number {
  if (k.status === 'NA') return 0
  return Math.max(0, Math.min(k.sets_ready, k.sets_total - k.sets_issued))
}

// The dialog opens at 1 set (or 0 when nothing can be issued).
export const defaultIssueSets = (max: number) => (max >= 1 ? 1 : 0)

export function issueSetsError(value: number, max: number): string | null {
  if (max < 1) return 'No set is ready to issue'
  if (!Number.isInteger(value) || value < 1) return 'Enter a whole number of sets (1 or more)'
  if (value > max) return `At most ${max} set(s) can be issued now`
  return null
}

// Backend 409 / 400 messages come back as response.data.message; show them as they are.
export function apiErrorText(err: unknown, fallback = 'Could not save. Try again.'): string {
  const data = (err as { response?: { data?: { message?: string | string[] } } })?.response?.data
  const msg = Array.isArray(data?.message) ? data?.message.join(', ') : data?.message
  return msg || fallback
}

export const BU_STATUS_LABEL: Record<string, string> = {
  IN_PROCESS: 'In process', IN_STOCK: 'In BU stock', ISSUED: 'Issued to fit-up', SCRAPPED: 'Scrapped', VOID: 'Void',
}
export const BU_STATUS_CLASS: Record<string, string> = {
  IN_PROCESS: 'bg-amber-100 text-amber-800', IN_STOCK: 'bg-green-100 text-green-700', ISSUED: 'bg-blue-100 text-blue-700',
  SCRAPPED: 'bg-red-100 text-red-700', VOID: 'bg-gray-100 text-gray-500',
}

// A role set is worth accepting in one click when the suggestion is high confidence and nothing is stored yet.
export function acceptableAssemblies<T extends { confidence: string; confirmed: boolean; locked: boolean }>(list: T[]): T[] {
  return list.filter(a => a.confidence === 'high' && !a.confirmed && !a.locked)
}

// Void needs a reason of 3..200 characters (backend DTO).
export function reasonError(reason: string): string | null {
  const n = reason.trim().length
  if (n < 3) return 'Give a reason (3 characters or more)'
  if (n > 200) return 'Reason is too long (200 characters at most)'
  return null
}
