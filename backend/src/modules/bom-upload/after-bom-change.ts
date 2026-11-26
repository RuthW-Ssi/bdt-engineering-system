import type { Logger } from '@nestjs/common'
import type { MoBomSyncService } from '../manufacturing-orders/mo-bom-sync.service'

export type BomChangeScope = { projectId: number; zoneId: number; subZoneId: number | null }

/** Runs the zone's MO sync AFTER a BOM save has committed. The sync runs in its own
 *  transaction; any failure is logged and swallowed so the BOM save itself never fails. */
export async function afterBomChange(sync: MoBomSyncService, scope: BomChangeScope, actor: string, logger: Logger): Promise<void> {
  try {
    await sync.syncZone(scope, actor)
  } catch (err) {
    logger.error(`MO sync after BOM change failed (project ${scope.projectId}, zone ${scope.zoneId}, sub-zone ${scope.subZoneId ?? '-'}): ${err instanceof Error ? err.message : String(err)}`, err instanceof Error ? err.stack : undefined)
  }
}
