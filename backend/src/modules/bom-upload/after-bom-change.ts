import type { Logger } from '@nestjs/common'
import type { MoBomSyncService } from '../manufacturing-orders/mo-bom-sync.service'

export type BomChangeScope = { projectId: number; zoneId: number; subZoneId: number | null }

/** Runs the zone's MO sync AFTER a BOM save has committed. The sync runs in its own
 *  transaction; any failure is logged and swallowed so the BOM save itself never fails.
 *  `undone`: an assembly rename Engineering just undid — recorded on the MO after
 *  the sync (live test bug 2), under the same never-throw rule. */
export async function afterBomChange(sync: MoBomSyncService, scope: BomChangeScope, actor: string, logger: Logger, undone?: { from: string; to: string }): Promise<void> {
  const swallow = async (what: string, run: () => Promise<unknown>) => {
    try {
      await run()
    } catch (err) {
      logger.error(`${what} failed (project ${scope.projectId}, zone ${scope.zoneId}, sub-zone ${scope.subZoneId ?? '-'}): ${err instanceof Error ? err.message : String(err)}`, err instanceof Error ? err.stack : undefined)
    }
  }
  await swallow('MO sync after BOM change', () => sync.syncZone(scope, actor))
  if (undone) await swallow('MO history for rename undo', () => sync.renameUndone(scope, undone, actor))
}
