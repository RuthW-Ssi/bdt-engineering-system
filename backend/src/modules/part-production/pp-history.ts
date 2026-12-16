import { Prisma } from '@prisma/client'

// Part Production history rows go to the existing cutting_plan_change table (no new history table).
// Always written with the caller's transaction client, so a change and its history commit or roll back together.
export const PP_ENTITY = {
  PLATE: 'PP_PLATE',
  CO: 'PP_CO',
  TAG: 'PP_TAG',
  // P2
  KIT_ISSUE: 'PP_KIT_ISSUE',
  BU: 'PP_BU',
  ROLE: 'PP_ROLE',
  SETTING: 'PP_SETTING',
  LOCATION: 'PP_LOCATION',
  WO_GATE: 'PP_WO_GATE', // WO release kit-gate override (entity_id = work_order.id)
  ASM_PIECE: 'PP_ASM_PIECE', // assembly piece QR (pp_assembly_piece)
} as const
export type PpEntity = (typeof PP_ENTITY)[keyof typeof PP_ENTITY]

export interface PpChange {
  entity: PpEntity
  entityId: number
  field: string // ≤ 40 chars (cutting_plan_change.field)
  oldValue?: unknown
  newValue?: unknown
}

type HistoryClient = Pick<Prisma.TransactionClient, 'cutting_plan_change'>

const FIELD_MAX = 40

// null/undefined → null; strings as-is; Decimal/number/boolean → String(); Date → ISO; objects → JSON.
export function historyValue(v: unknown): string | null {
  if (v === null || v === undefined) return null
  if (typeof v === 'string') return v
  if (v instanceof Date) return v.toISOString()
  if (typeof v === 'object' && !Prisma.Decimal.isDecimal(v)) return JSON.stringify(v)
  return String(v)
}

/** Writes one or more history rows inside `tx`. Returns the number of rows written. */
export async function logPpChanges(tx: HistoryClient, uid: number, changes: PpChange | PpChange[]): Promise<number> {
  const list = Array.isArray(changes) ? changes : [changes]
  if (!list.length) return 0
  const data = list.map(c => {
    if (c.field.length > FIELD_MAX) throw new Error(`History field name too long (${c.field.length} > ${FIELD_MAX}): ${c.field}`)
    return {
      entity: c.entity,
      entity_id: c.entityId,
      field: c.field,
      old_value: historyValue(c.oldValue),
      new_value: historyValue(c.newValue),
      changed_by_uid: uid,
    }
  })
  const res = await tx.cutting_plan_change.createMany({ data })
  return res.count
}
