import type { KitMissingReason, KitStatus } from '../../api/pp-kits'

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

export function missingReasonText(r: KitMissingReason): string {
  const co = r.co_code ?? (r.co_id != null ? `CO-${String(r.co_id).padStart(6, '0')}` : '')
  switch (r.code) {
    case 'WAITING_PLATE': return co ? `Waiting for plate on ${co}` : 'Waiting for plate'
    case 'ON_CO_RESERVED': return co ? `On ${co} (plate reserved)` : 'On a CO (plate reserved)'
    case 'ON_CO_ISSUED': return co ? `On ${co} (plate issued)` : 'On a CO (plate issued)'
    case 'NOT_NESTED': return 'Not nested'
    default: return String(r.code)
  }
}

// The scan page's default: confirm everything on the tag unless a sorted qty was already recorded.
export function defaultSortQty(qty: number, qtySorted: number): number {
  return qtySorted > 0 ? qtySorted : qty
}

export function sortQtyError(value: number, qty: number): string | null {
  if (!Number.isInteger(value)) return 'Enter a whole number'
  if (value < 0 || value > qty) return `Must be between 0 and ${qty}`
  return null
}
