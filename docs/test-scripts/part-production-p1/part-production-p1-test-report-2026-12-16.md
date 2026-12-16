# Part Production P1 — End-to-End Test Report

| Field | Value |
|-------|-------|
| Date | 2026-12-16 |
| Tester | Claude (WP8 integration agent) |
| Sprint | 30 |
| Feature | Part Production P1 (plates, Cutting Orders, part tags, kits) |
| Branch | dev-t-part-production-p1 |
| Code under test | d7e995a + plates withdraw/restore `@HttpCode(200)` (same WP8 commit series) |
| Environment | local: Postgres 16 on :5433 (schema via `prisma db push` + P1 tables), backend `node dist/main` on :3100 then :3000, Vite dev :5173, headless Chrome 158 |
| Skill | `/test-part-production-p1` |

## Result

**61 / 61 API checks PASS** (second clean run after re-seeding, also 61/61) · **8 / 8 UI page checks PASS**.

First run: 58/61. The 3 failures and what was done:

| Check | Expected | Actual | Cause | Fix |
|---|---|---|---|---|
| weight 12×1524×3048×7.85e-6 | 437.588 | 437.573 | my expectation was mis-computed (exact value is 437.573) | expectation corrected |
| withdraw SC-E2E-003 | 200 | 201 | `POST plates/:id/withdraw` lacked `@HttpCode(200)`; every other action POST returns 200 | `@HttpCode(200)` added to withdraw/restore |
| restore SC-E2E-003 | 200 | 201 | same | same |

## Frontend ↔ backend contract mismatches found and fixed (before the run)

The frontend pages were written in parallel against guessed shapes. Fixed by changing the
frontend clients/types to the backend responses, plus four small backend additions (with specs):

| Area | Frontend guessed | Backend returns | Fix |
|---|---|---|---|
| Plate detail | `parent`, `children`, history `create_date/action/user` | `parent_plate`, `child_plates`, `cutting_order`, `import`, history `changed_at/field` | FE types + drawer; BE history now selects `changed_by {id, login, name}` |
| Plate import | `file_name` | no file name; `ok`, `unchanged_count`, `preview` | FE uses picked file name, shows unchanged on dry run |
| CO list | page size 20 (`limit`) | `page_size` 50 | pagination uses `page_size` |
| CO detail | `nesting_info`, `tags[].part_mark/tag_part/bom_matched`, `reserved_by`, `planned_remnants` | `nesting` (+upload project/zone, remnants), `tags[].order_part`, `remnants` (made), no user refs | FE reads `nesting` / `order_part`; BOM-match column dropped (unmatched tags are on Kit Status); BE adds `planned_remnants` (= what Cut done creates by default) and `order_part.tag_part` |
| Candidates | array with `fits`, `mismatch[]` | `{co_id, thick_mm, items[].problems[]}` | client unwraps `items`; fit from `problems` |
| Fit mismatch | `code FIT_MISMATCH` **or** message containing "override" | 400 plain message — the thickness error also contains "overridden", so the override dialog would have opened for thickness | BE: grade/size-only mismatch answers `{code: 'FIT_MISMATCH', message, problems}`; FE matches the code only |
| Shortage | array `{draft_count, available_count}` | `{groups[{co_count, available_plates, short, projects, cutting_orders}], total_cos, total_short}` | FE table rewritten |
| Labels | array or `{labels}` with `part_mark, project, co_code, tag_part` | `{co{code,…}, labels[{tag_id, url, qr, mark, project_code, qty, …}]}` | FE sheet takes CO code from `co.code`; BE adds `tag_part` to each label |
| Kits list | `{items[{assembly_id, assembly_mark, zone_code, missing}], unmatched_tags}` | `{project, counts, assemblies[{id, mark, zone{…}}], unmatched[{mark, reason, reason_text, co_code}], surplus}` | FE types + page |
| Kit detail | `lines[{part_mark, missing, reasons[]}]` | `lines[{key, mark, demand, cut, sorted, issued, reserved, waiting_plate, not_nested, tags[]}]` | FE derives missing = demand − sorted and "where it stands" from the counts + tag CO codes |
| Tag scan | flat `{part_mark, co_id, co_status, co_code}` | `{mark, can_sort, co{…}, plate, kit{matched, reason_text, assemblies[]}}` | FE page uses `can_sort`; now also shows plate and the kits the piece goes to |

## API checks (e2e_part_production_p1.py, clean run)

| # | Step | Check | Expected | Actual | Result |
|---|---|---|---|---|---|
| 1 | 1 import | template xlsx 200 | `200` | `200` | PASS |
| 2 | 1 import | bad file dry run: ok | `False` | `False` | PASS |
| 3 | 1 import | bad file dry run: error rows | `[3]` | `[3]` | PASS |
| 4 | 1 import | bad file commit -> 400 | `400` | `400` | PASS |
| 5 | 1 import | dry run: ok / created_count | `[True, 3]` | `[True, 3]` | PASS |
| 6 | 1 import | dry run writes nothing | `0` | `0` | PASS |
| 7 | 1 import | viewer cannot import (403) | `403` | `403` | PASS |
| 8 | 1 import | commit: created/updated/skipped | `[3, 0, 0]` | `[3, 0, 0]` | PASS |
| 9 | 1 import | commit: import_id set | `True` | `True` | PASS |
| 10 | 1 import | re-import dry run: unchanged 3 | `[0, 0, 3]` | `[0, 0, 3]` | PASS |
| 11 | 1 import | weight computed 12x1524x3048x7.85e-6 | `437.573` | `437.573` | PASS |
| 12 | 1 import | default location | `WH/Plate` | `WH/Plate` | PASS |
| 13 | 1 import | list filter thick 12 AVAILABLE | `2` | `2` | PASS |
| 14 | 2 generate | first run created/existing/tags | `[3, 0, 6]` | `[3, 0, 6]` | PASS |
| 15 | 2 generate | second run is idempotent | `[0, 3]` | `[0, 3]` | PASS |
| 16 | 2 generate | list total / page_size | `[3, 50]` | `[3, 50]` | PASS |
| 17 | 2 generate | all DRAFT | `['DRAFT', 'DRAFT', 'DRAFT']` | `['DRAFT', 'DRAFT', 'DRAFT']` | PASS |
| 18 | 2 generate | cutting plan upload delete blocked (409) | `409` | `409` | PASS |
| 19 | 3 shortage | N1 group co/available/short | `[1, 1, 0]` | `[1, 1, 0]` | PASS |
| 20 | 3 shortage | N2 group co/available/short | `[2, 0, 2]` | `[2, 0, 2]` | PASS |
| 21 | 4 reserve | CO1 candidates (12 mm only, fitting first) | `['SC-E2E-001', 'SC-E2E-002']` | `['SC-E2E-001', 'SC-E2E-002']` | PASS |
| 22 | 4 reserve | SC-E2E-002 problem = grade | `['grade']` | `['grade']` | PASS |
| 23 | 4 reserve | viewer cannot reserve (403) | `403` | `403` | PASS |
| 24 | 4 reserve | CO1 reserve SC-E2E-001 | `[200, 'RESERVED', 17]` | `[200, 'RESERVED', 17]` | PASS |
| 25 | 4 reserve | double reservation of SC-E2E-001 -> 409 | `409` | `409` | PASS |
| 26 | 4 reserve | grade mismatch without reason -> 400 FIT_MISMATCH | `[400, 'FIT_MISMATCH']` | `[400, 'FIT_MISMATCH']` | PASS |
| 27 | 4 reserve | thickness mismatch -> 400 without code even with reason | `[400, None]` | `[400, None]` | PASS |
| 28 | 4 reserve | override reserve stored | `[200, 'RESERVED', 'SM490 is higher grade']` | `[200, 'RESERVED', 'SM490 is higher grade']` | PASS |
| 29 | 4 reserve | override logged in CO history | `True` | `True` | PASS |
| 30 | 5 cut | issue CO1 | `[200, 'ISSUED', 'PP/Staging']` | `[200, 'ISSUED', 'PP/Staging']` | PASS |
| 31 | 5 cut | planned_remnants (1 per plate) | `[{'length_mm': 1000, 'width_mm': 1524}]` | `[{'length_mm': 1000, 'width_mm': 1524}]` | PASS |
| 32 | 5 cut | cut CO1 default remnants | `[200, False, 'CUT', 1]` | `[200, False, 'CUT', 1]` | PASS |
| 33 | 5 cut | remnant copies traceability | `['REMNANT', 'AVAILABLE', 'WH/Plate', 17, 'H-E2E-1', 'MC-1', 'SS400']` | `['REMNANT', 'AVAILABLE', 'WH/Plate', 17, 'H-E2E-1', 'MC-1', 'SS400']` | PASS |
| 34 | 5 cut | parent plate CONSUMED | `CONSUMED` | `CONSUMED` | PASS |
| 35 | 5 cut | second cut is idempotent | `[200, True]` | `[200, True]` | PASS |
| 36 | 5 cut | only one remnant exists | `1` | `1` | PASS |
| 37 | 5 cut | plate detail child_plates | `[20]` | `[20]` | PASS |
| 38 | 6 labels | label marks / tag_part / qty | `[['P-1', 1, 2], ['P-2', 2, 1]]` | `[['P-1', 1, 2], ['P-2', 2, 1]]` | PASS |
| 39 | 6 labels | QR png + scan URL | `[True, True]` | `[True, True]` | PASS |
| 40 | 6 labels | co code + plate code | `['CO-000029', 'BP-000017']` | `['CO-000029', 'BP-000017']` | PASS |
| 41 | 7 sort | sort on RESERVED CO -> 409 | `409` | `409` | PASS |
| 42 | 7 sort | sort above qty -> 400 | `400` | `400` | PASS |
| 43 | 7 sort | viewer cannot sort (403) | `403` | `403` | PASS |
| 44 | 7 sort | sort P-1 tag 2/2 | `[200, 2, True]` | `[200, 2, True]` | PASS |
| 45 | 7 sort | tag scan: can_sort, kit assemblies in erection order | `[True, True, ['B-200', 'B-100']]` | `[True, True, ['B-200', 'B-100']]` | PASS |
| 46 | 8 kits | B-200 (zone Z1, erection 1) COMPLETE | `['COMPLETE', 2, 2, 2]` | `['COMPLETE', 2, 2, 2]` | PASS |
| 47 | 8 kits | B-100 (zone Z2) PARTIAL | `['PARTIAL', 3, 1, 0]` | `['PARTIAL', 3, 1, 0]` | PASS |
| 48 | 8 kits | counts | `{'NO_PLATE_PARTS': 0, 'NOT_STARTED': 0, 'PARTIAL': 1, 'CUT': 0, 'COMPLETE': 1}` | `{'NO_PLATE_PARTS': 0, 'NOT_STARTED': 0, 'PARTIAL': 1, 'CUT': 0, 'COMPLETE': 1}` | PASS |
| 49 | 8 kits | unmatched XX-9 tags NOT_IN_BOM | `[['XX-9', 'NOT_IN_BOM'], ['XX-9', 'NOT_IN_BOM']]` | `[['XX-9', 'NOT_IN_BOM'], ['XX-9', 'NOT_IN_BOM']]` | PASS |
| 50 | 8 kits | zone filter after allocation | `[['B-100', 'PARTIAL', 1]]` | `[['B-100', 'PARTIAL', 1]]` | PASS |
| 51 | 8 kits | B-100 P-1 line: reserved 1 + waiting 1 | `[2, 0, 1, 1, 0]` | `[2, 0, 1, 1, 0]` | PASS |
| 52 | 8 kits | B-100 P-2 line: cut 1 not sorted | `[1, 1, 0]` | `[1, 1, 0]` | PASS |
| 53 | 8 kits | after sorting P-2, B-100 still PARTIAL (P-1 short) | `PARTIAL` | `PARTIAL` | PASS |
| 54 | 9 shortage | only N2 seq 2 waits; remnant 1000x1524 does not fit | `[[1524, 6096, 1, 0, 1]]` | `[[1524, 6096, 1, 0, 1]]` | PASS |
| 55 | 9 release | release CO2 -> DRAFT, plate back AVAILABLE | `[200, 'DRAFT', 'AVAILABLE']` | `[200, 'DRAFT', 'AVAILABLE']` | PASS |
| 56 | 9 delete | delete CUT CO -> 409 | `409` | `409` | PASS |
| 57 | 9 delete | delete DRAFT CO | `[200, True]` | `[200, True]` | PASS |
| 58 | 9 delete | generate re-creates the deleted CO | `[1, 2]` | `[1, 2]` | PASS |
| 59 | 9 withdraw | withdraw SC-E2E-003 | `[200, 'WITHDRAWN']` | `[200, 'WITHDRAWN']` | PASS |
| 60 | 9 withdraw | restore SC-E2E-003 | `[200, 'AVAILABLE']` | `[200, 'AVAILABLE']` | PASS |
| 61 | 9 auth | no token -> 401 | `401` | `401` | PASS |

## UI smoke (ui-smoke.mjs, logged in as admin)

| Page | Probe | API ≥ 400 | Console errors | Result |
|---|---|---|---|---|
| /part-production/plates | SC-E2E-001 | none | none | PASS |
| /part-production/cutting-orders | CO code of the cut order | none | none | PASS |
| /part-production/cutting-orders?tab=shortage | "short" | none | none | PASS |
| /part-production/cutting-orders/:id | "Remnants made" | none | none | PASS |
| /part-production/cutting-orders/:id/tags/print | P-1 | none | none | PASS |
| /part-production/kits | "Pick a project" | none | none | PASS |
| /part-production/tags/:id | "Goes to kit" | none | none | PASS |
| /part-production/kits (project picked) | B-200, B-100, unmatched XX-9 | none | none | PASS |

Not exercised in the browser (covered by Vitest): the import panel file pick, withdraw dialog, override-reason
dialog, cut dialog submit, sort confirm button.

## Test suites

| Suite | Result |
|---|---|
| Backend Jest (all) | 171 suites, 3020 tests — pass |
| Backend Jest part-production | 8 suites, 129 tests — pass (new: FIT_MISMATCH code, thickness has no code, planned_remnants, label tag_part) |
| Root Vitest (all) | 132 files, 1357 tests — pass |
| `tsc --noEmit` backend / frontend (`tsconfig.app.json`) | clean / clean |
| eslint on changed frontend files | clean |

## Data left in the local DB

Users `admin` (id varies) and `pp_viewer`; project `PPE2E` with its zones, BOM, upload `PPE2E-PLATE-1`,
plates `SC-E2E-00x` + 1 remnant, 3 Cutting Orders and their tags/history from the last run. `seed-e2e.sql`
removes all of it (and the history of COs deleted during a run) before re-creating, so a re-run starts clean.

## Open items

- Shortage counts every AVAILABLE plate of the thickness; on a shared DB the step-3/9 numbers depend on other stock.
- CO detail has no BOM-match per tag (the column the page had guessed); unmatched tags are listed on Kit Status. Add a per-tag match to the CO detail only if the shop asks for it.
- CO detail returns `reserved_uid/issued_uid/cut_uid` only (no user names); the page shows times, and names are in the history table.
