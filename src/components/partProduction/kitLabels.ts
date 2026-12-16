import type { KitLine, KitStatus } from '../../api/pp-kits'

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

export function sortQtyError(value: number, qty: number): string | null {
  if (!Number.isInteger(value)) return 'Enter a whole number'
  if (value < 0 || value > qty) return `Must be between 0 and ${qty}`
  return null
}
