import { randomUUID } from 'crypto'
import type { Prisma } from '@prisma/client'

// CPP-ST-046: one safe storage file name per NC1 upload name, same order as the input.
export function ncStorageNames(originalnames: string[]): string[] {
  const used = new Map<string, number>()
  return originalnames.map(name => {
    let safe = name.replace(/\.nc1$/i, '').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 100)
    if (!safe) safe = 'file'
    const lower = safe.toLowerCase()
    const n = (used.get(lower) ?? 0) + 1
    used.set(lower, n)
    return n === 1 ? safe : `${safe}~${n}`
  })
}

/** Storage keys of one request's NC1 files: `<dir>nc1/<uuid>/<safe>-rev<n>.nc1`. The uuid makes every key unique to this
 *  request, so a rollback deletes only its own files, never one an earlier version (or a carried row) still points at. */
export function ncStorageKeys(dir: string, originalnames: string[], revision: number, requestId: string = randomUUID()): string[] {
  return ncStorageNames(originalnames).map(safe => `${dir}nc1/${requestId}/${safe}-rev${revision}.nc1`)
}

type StoredNcRow = { dispatch_id: number; part_mark: string; original_filename: string; storage_key: string; file_size_bytes: number; file_checksum_sha256: string }

/** Point `dispatchId`'s part rows at the stored NC1 files of earlier rows (carry-forward, kept marks). `sourceOf`: mark →
 *  the dispatch whose row the values came from. Copies that dispatch's newest bom_nc_file row of the mark with the SAME
 *  storage key, no file copy, so a file can be shared by several versions; nothing in this module deletes a shared key.
 *  A source with no stored file (uploads before CPP-ST-046) is skipped: the mark stays "missing" in CP-Plate-Test. */
export async function copyStoredNc(db: Pick<Prisma.TransactionClient, 'bom_nc_file'>, dispatchId: number, sourceOf: Map<string, number>): Promise<number> {
  if (!sourceOf.size) return 0
  const rows: StoredNcRow[] = await db.bom_nc_file.findMany({
    where: { dispatch_id: { in: [...new Set(sourceOf.values())] }, part_mark: { in: [...sourceOf.keys()] } },
    select: { dispatch_id: true, part_mark: true, original_filename: true, storage_key: true, file_size_bytes: true, file_checksum_sha256: true },
    orderBy: { id: 'asc' },
  })
  const pick = new Map<string, StoredNcRow>()
  for (const r of rows) if (sourceOf.get(r.part_mark) === r.dispatch_id) pick.set(r.part_mark, r) // id asc: the newest wins
  if (!pick.size) return 0
  await db.bom_nc_file.createMany({ data: [...pick.values()].map(r => ({ ...r, dispatch_id: dispatchId })), skipDuplicates: true })
  return pick.size
}
