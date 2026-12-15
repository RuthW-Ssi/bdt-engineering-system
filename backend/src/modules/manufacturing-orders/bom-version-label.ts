import type { Prisma } from '@prisma/client'
import { isBomVersion, type Scope } from '../mark-rename/bom-lineage.service'
import { uploadNumbersOf } from '../bom-upload/upload-number'

// The zone's newest BOM version as MO History names it (MO follows the BOM,
// 2026-11-26): Full shop → "upload <n>" (same upload number as
// BomDiffService.computeVersionLabels, via the pure helper — the MO module
// must not import bom-upload's Nest module), pre-shop → "rev <N>". Shared by
// MoBomSyncService and MO create; its own file so manufacturing-orders.service
// and mo-bom-sync.service (which injects the MO service) don't import each other.
export async function bomVersionLabel(tx: Pick<Prisma.TransactionClient, 'bom_dispatch'>, scope: Scope): Promise<{ kind: 'Pre-shop' | 'Full shop'; label: string }> {
  const ds = await tx.bom_dispatch.findMany({
    where: { project_id: scope.projectId, zone_id: scope.zoneId, sub_zone_id: scope.subZoneId, status: { not: 'error' }, source: { in: ['BOM_UPLOAD', 'PRE_SHOP'] } },
    select: { id: true, source: true, revision: true },
    orderBy: { id: 'desc' },
  })
  const d = ds.find(isBomVersion)
  if (!d) return { kind: 'Full shop', label: `rev ${ds[0]?.revision ?? 0}` } // never an empty label
  if (d.source !== 'BOM_UPLOAD') return { kind: 'Pre-shop', label: `rev ${d.revision}` }
  const n = (await uploadNumbersOf(tx, [d.id])).get(d.id)
  return { kind: 'Full shop', label: n != null ? `upload ${n}` : `rev ${d.revision}` }
}
