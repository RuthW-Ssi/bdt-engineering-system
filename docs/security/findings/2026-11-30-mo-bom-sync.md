# Security review: MO follows the BOM, 2026-11-30

- Branch: `dev-t-mo-bom-sync` @ `59bb61c` (origin/dev merged in). Diff is `git diff origin/dev HEAD -- backend/src/ src/ backend/prisma/` (57 files).
- Scope:
  - New endpoints: `GET /mo/zone-bom-summary`, `GET /mo/:id/bom-updates`, `POST /mo/:id/bom-updates/ack`.
  - Changed endpoints: `POST /wo/:id/accept-new-version` (`target_assembly_id`, `qty_by_wo`), `POST /wo/:id/remove-mark` (`cascade`), MO create/update (client lines now ignored), `POST /mo/:id/preshop` (now always refused).
  - Services: `MoBomSyncService` (runs after a BOM save commits), `BomLineageService`, `mo-bom-updates.ts`.
  - Migrations: `20261127000000_mo_bom_sync`, `20261127010000_mo_bom_follow`, `20261127020000_mo_bom_ack_id`.
- Reviewer role: security (review-only, OWASP API Top 10 2023). I did not query any remote DB.

## Verdict: WARN (0 Critical, 0 High, 2 Medium, 2 Low, 2 Info)

## Checks with no finding

- **Authentication and function-level authorization (API2/API5).** Both controllers carry `@UseGuards(JwtAuthGuard, PermissionGuard)` at class level.
  - Every new or changed route has `@RequiresPermission`: `orders:view` on the two GETs; `orders:update` on ack, accept-new-version, remove-mark and preshop.
  - The global `ApiRateLimitGuard` covers these routes.
  - None of the routes is `@CustomerAccessible`, so the global customer interceptor denies customer accounts.
  - `zone-bom-summary` is declared before `:id`, so Nest never parses it as an MO id.
- **DTO validation (API3).** The global `ValidationPipe({ whitelist: true, transform: true })` strips unknown properties.
  - `AckBomUpdatesDto.seen_history_id`: `@IsOptional @IsInt @IsPositive`.
  - `AcceptVersionDto.target_assembly_id`: `@IsInt @IsPositive`.
  - `qty_by_wo`: `@IsArray @ValidateNested({each}) @Type`. Each entry has `work_order_id` (`@IsInt @IsPositive`) and `qty` (`@IsNumber @Min(0)`). `@IsNumber` rejects NaN and Infinity by default.
  - `RemoveMarkDto.cascade`: `@IsBoolean`.
  - Query params go through `ParseIntPipe`.
- **Mass assignment.** MO create and update now ignore `assembly_lines`, `shop_type` and `preshop_assemblies` (no `dto.assembly_lines` / `dto.shop_type` reads remain in the service). Lines are built server-side from the zone's BOM. `project_id`/`zone_id`/`sub_zone_id` go through `assertZone`. `follows_bom`, `bom_cutoff_at`, `bom_ack_*` and `has_preshop_op` are set by the server only.
- **BOLA / object references in the new inputs (API1).**
  - **`seen_history_id`:** checked against `mo_status_history WHERE id AND mo_id` before the write. The UPDATE sub-select repeats `AND mo_id = ${id}`, and `GREATEST` stops an ack from moving backwards (`manufacturing-orders.service.ts:1373-1390`).
  - **`target_assembly_id`:** must equal `BomLineageService.successorOf(mark row).row.id`, else 409 (`work-orders.service.ts` `acceptTarget`). A caller cannot point a mark at an arbitrary `bom_assembly`.
  - **`qty_by_wo`:** every `work_order_id` must be this WO, a sibling in the accept (same MO, not DONE/CANCELLED), or an open WO of the same MO and operation already on the target row. Anything else returns 400 (`stray` check).
  - **`qty_by_wo` quantities:** each qty must be > 0 and ≥ `qty_done`. The per-operation total must be ≤ the new BOM qty, checked inside the tx after `FOR UPDATE` on the MO row and on the counted marks.
- **Raw SQL (A03).** Every new `$queryRaw` / `$executeRaw` is a tagged template with interpolated numbers: the advisory locks (`ZONE_MO_LOCK`, int pair), the `FOR UPDATE` on `manufacturing_order` and `work_order_mark`, and the ack UPDATE. The diff adds no `$queryRawUnsafe` / `$executeRawUnsafe`.
- **Lock ordering.** Sync, MO create and accept all take the MO lock before mark rows: sync and create take the zone lock first, then the MO row (`FOR UPDATE`); accept takes the MO row, then the marks. The BOM pre-shop lock is held in the BOM-save tx and released before the sync tx starts, so lock ordering is consistent and I found no deadlock cycle.
- **`POST /mo/:id/preshop`.** It now always returns 400 after `requireMo`, so the MO page can no longer write BOM data.
- **Error messages.** New 400/409 texts name MO codes, history row ids and quantities only. They expose no stack traces, SQL or internal paths. `afterBomChange` logs `err.message` + stack on the server only, and the HTTP response does not include them.
- **Audit trail (A09).** Sync, create, ack, rename-undo and reopen/revert each write a `mo_status_history` row. Accept writes `work_order_event` rows (`ACCEPT_VERSION` / `EDIT` with field-level `changes`). The actor comes from JWT `user.login`.
- **Migrations.** All three are additive: nullable or defaulted columns only. The backfill UPDATEs write only to the new columns (`has_preshop_op`, `bom_cutoff_at`, `bom_ack_history_id`). No DROP, no type change, no data loss.
- **Frontend.** The diff adds no `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `console.*`. History and BOM-update text renders as React text nodes.

## Findings

### F-1: Per-request work grows with MO count and superseded rows (MO list badge, BOM-update read)
- **Severity:** Medium · **OWASP:** API4:2023 Unrestricted Resource Consumption
- **Where:**
  - `backend/src/modules/manufacturing-orders/manufacturing-orders.service.ts:236` (badge loop in `findAll`)
  - `backend/src/modules/manufacturing-orders/mo-bom-updates.ts:105-106` (`bomUpdates` passes no `LineageCache`)
  - `backend/src/modules/mark-rename/bom-lineage.service.ts:113` (`successorOf` → `currentZoneBom`)
- **What:**
  - `GET /mo` is unpaginated, which was already true. It now runs `bomBadge` for every non-CANCELLED ASSEMBLY MO, DONE MOs included, 5 at a time. Each call runs at least 2 queries (marks + history).
  - For every distinct superseded row on an open WO, it also runs `successorOf` (a findUnique) and `diffRows` (two snapshot loads plus a dispatch read). The shared cache covers only the zone BOM and the rename lists.
  - `GET /mo/:id/bom-updates` and `openDecisionCount` (called by Complete) pass no cache at all. After a full re-upload of a large zone, every mark's row is superseded, so the request re-reads the full zone BOM and the rename list once per distinct row: O(rows × zone size) queries.
- **Why:** The list endpoint is the busiest MO page. Its latency and DB load now grow linearly with MO history (DONE MOs never drop out) and with how many rows have been superseded. Any user with `orders:view` can trigger it, limited only by the global rate limit.
- **Fix (be):**
  - Pass `newLineageCache()` in `bomUpdates` and `openDecisionCount` too.
  - Memoize `successorOf` / `diffRows` per assembly id in the cache.
  - Skip the badge for DONE MOs, or compute it only for the visible page / on demand.
  - Long term, paginate `GET /mo`. This links to R-003.

### F-2: `acceptNewVersion` has no work-order status guard (DONE / CANCELLED WO can be re-pointed)
- **Severity:** Medium · **OWASP:** API6:2023 Unrestricted Access to Sensitive Business Flows / A04:2021 Insecure Design
- **Where:** `backend/src/modules/work-orders/work-orders.service.ts:1541-1549`. Compare `removeMark` at `:1047`, which does refuse DONE/CANCELLED.
- **What:**
  - The primary WO is loaded with `select: { id, mo_id, source_routing_op_id }`, and its status is never checked. A direct API call with `orders:update` can therefore accept a new version on a DONE or CANCELLED WO's mark. That rewrites the mark's `bom_assembly_id`, `bom_dispatch_id_snapshot` and `qty_planned`, plus its QC fields and parts.
  - The status guard itself was already missing on origin/dev. This change makes it matter more:
    - Decision 15 ("a DONE WO is information only, never moved by an accept") is enforced only for siblings (`others` filter) and in the UI.
    - `assertWithinBomQty` excludes DONE WOs from the pool but still counts the primary WO's new qty.
    - The new `target_assembly_id` path skips the old "already on latest / outdated" gate.
- **Why:** This is an integrity issue. Finished production records (qty, BOM row, QC) can be changed after Done, which goes against the documented rule that a WO is immutable once completed.
- **Fix (be):** Refuse with 409 when `wo.status` is `DONE` or `CANCELLED` at the top of `acceptNewVersion`, as `removeMark` does. Add a spec case.

### F-3: `qty_by_wo` has no array size cap and `qty` has no upper bound
- **Severity:** Low · **OWASP:** API4:2023
- **Where:** `backend/src/modules/work-orders/dto/accept-version.dto.ts:13` (`qty`), `:57` (`qty_by_wo`)
- **What:**
  - There is no `@ArrayMaxSize` on `qty_by_wo` and no `@Max` on `qty`. A large array is rejected only after validation and a `stray` lookup, which runs `targetRowMarks` once.
  - When the target row's BOM qty is null, the total check is skipped. A huge `qty` (for example 1e13) then overflows `Decimal(12,3)` and returns a 500 instead of a 400.
- **Fix (be):** Add `@ArrayMaxSize(200)` (or the MO's WO ceiling) and `@Max(99_999_999)` (fits `Decimal(12,3)`).

### F-4: `zone-bom-summary` does not check that `zone_id` belongs to `project_id`
- **Severity:** Low · **OWASP:** API1:2023 BOLA (R-001 pattern)
- **Where:** `backend/src/modules/manufacturing-orders/manufacturing-orders.controller.ts:166`, `manufacturing-orders.service.ts:1398`
- **What:** The service queries `bom_assembly` filtered on both ids, so a mismatched pair just returns `{ assemblies: 0, shop_type: null }`. No data leaks. The response is a count and a type only, and the caller already needs `orders:view`. Still, unlike MO create (`assertZone`), the scope is not validated.
- **Fix (be):** Call `assertZone(projectId, zoneId)` first and return 400 on a mismatch. This keeps the API consistent and removes guessable zone probing.

### F-5: BOM-domain permission causes MO-domain writes; sync failures are only logged
- **Severity:** Info · **OWASP:** A04:2021 / A09:2021
- **Where:** `backend/src/modules/bom-upload/after-bom-change.ts:10-20`. Callers: `bom-upload.service.ts`, `bom-preshop.service.ts`, `mark-rename.service.ts`.
- **What:**
  - A user with only `boms:create` (or rename rights) indirectly changes the zone's MO. The sync re-points or soft-removes lines, adds lines, flips Pre-shop to Full shop, reopens a DONE MO to IN_PROGRESS (or reverts it), and bumps the MO revision.
  - This is by design (rulings 16-25). It runs in its own tx under the zone lock, and every change is written to History under the real login. A BOM save cannot pass input into the MO beyond what was saved to the BOM.
  - `afterBomChange` swallows sync errors after logging them. If the sync fails, the MO silently lags the BOM until the next save, and nothing alerts anyone.
- **Fix (devops/be, optional):** Add a log-based alert on `MO sync after BOM change failed`. Document in the RBAC design (R-004) that `boms:create` implies MO line changes.

### F-6: Duplicate MO line hard-deleted without its own History item
- **Severity:** Info · **OWASP:** A09:2021
- **Where:** `backend/src/modules/manufacturing-orders/mo-bom-sync.service.ts:100`
- **What:** When a rename pairing re-points a line onto a row that already has an unused line (one an earlier sync added), the sync deletes that line with `mo_assembly_line.delete`. The net state is correct (one line on the successor), and the sync History row records the move. The disappearance of the extra line itself is not itemized.
- **Fix (be, optional):** Push an item such as `ลบ <mark> (ซ้ำ)`, or soft-remove the line instead of deleting it.

## Risk register

No new risk class. F-1 adds to R-003 (resource consumption / unpaginated lists). F-4 is an R-001 instance. F-2 is a business-integrity gap, tracked here and routed to be.
