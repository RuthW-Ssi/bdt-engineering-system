# Capacity Planning — E2E Test Report (2026-12-16)

| | |
|---|---|
| Date | 2026-12-16 |
| Commit | `08ca269 [S31-CP-07] capacity-planning permission key, controller, module wiring (+CP-08 vendor/stage/capacity endpoints)` + uncommitted test skill / report (CP-15) |
| Branch | dev-t-capacity-planning |
| Environment | local Postgres 16 + local backend (port 3100), sales workbook `sale-plan-2027-rev1.xlsx` sheet `รายได้ 2027` |
| Runner | `/test-capacity-planning` |
| Result | 100/100 checks passed |

## Unit tests

| Suite | Result |
|---|---|
| `npx jest src/modules/capacity-planning` | 7 suites / 73 tests passed (real workbook tests ran) |
| full backend `npx jest` | 204 suites / 3,434 passed, 1 skipped (pre-existing) |
| `npx tsc --noEmit` (backend) | clean |

## E2E checks

| # | Step | Check | Expected | Actual | Result |
|---|---|---|---|---|---|
| 1 | 1 params | CAP-* rates in effect | `34` | `34` | PASS |
| 2 | 1 params | missing = paint shares + AirTruss/AirBuild THB/t | `[['STAGE_SHARE', 'PAINT'], ['THB_PER_TON', 'ALL'], ['THB_PER_TON', 'ALL']]` | `[['STAGE_SHARE', 'PAINT'], ['THB_PER_TON', 'ALL'], ['THB_PER_TON', 'ALL']]` | PASS |
| 3 | 2 create | POST scenario 201 | `201` | `201` | PASS |
| 4 | 2 create | S1 version / status / period | `[1, 'DRAFT', '2026-12', '2027-12']` | `[1, 'DRAFT', '2026-12', '2027-12']` | PASS |
| 5 | 2 capacity | PLATE_CUT t/month | `219.23` ±0.01 | `219.232` | PASS |
| 6 | 2 capacity | PLATE_CUT t/year | `2630.78` ±0.05 | `2630.782` | PASS |
| 7 | 2 capacity | PIPE_CUT t/month | `103.55` ±0.01 | `103.555` | PASS |
| 8 | 2 capacity | PIPE_CUT t/year | `1242.65` ±0.05 | `1242.654` | PASS |
| 9 | 2 capacity | BUILD_UP t/month | `110.96` ±0.01 | `110.964` | PASS |
| 10 | 2 capacity | BUILD_UP t/year | `1331.56` ±0.05 | `1331.562` | PASS |
| 11 | 2 capacity | FIT_WELD t/month | `108.33` ±0.01 | `108.333` | PASS |
| 12 | 2 capacity | FIT_WELD t/year | `1300.0` ±0.05 | `1299.996` | PASS |
| 13 | 2 capacity | paint has no capacity row | `['PAINT']` | `['PAINT']` | PASS |
| 14 | 2 capacity | fit-up DIRECT with source | `['DIRECT', 'ACTUAL', 'CAP-CAP-FIT v1']` | `['DIRECT', 'ACTUAL', 'CAP-CAP-FIT v1']` | PASS |
| 15 | 2 capacity | hours per month 1 shift | `197.08` ±0.005 | `197.08` | PASS |
| 16 | 3 dry-run | status 200 | `200` | `200` | PASS |
| 17 | 3 dry-run | lines / FIRM / TARGET | `[17, 13, 4]` | `[17, 13, 4]` | PASS |
| 18 | 3 dry-run | no row errors | `[]` | `[]` | PASS |
| 19 | 3 dry-run | total tons | `14099.81` ±0.05 | `14099.807` | PASS |
| 20 | 3 dry-run | file THB/t AirPEB (money, planner has costs:view) | `76554` | `76554` | PASS |
| 21 | 3 dry-run | nothing written | `0` | `0` | PASS |
| 22 | 4 import | status 200 + 17 imported | `[200, 17]` | `[200, 17]` | PASS |
| 23 | 4 import | source file + sheet + sha256 | `['sale-plan-2027-rev1.xlsx', 'รายได้ 2027', 64]` | `['sale-plan-2027-rev1.xlsx', 'รายได้ 2027', 64]` | PASS |
| 24 | 5 demand | line 1 / 2 tons (FILE_RATIO) | `[1190.0, 161.0, 'FILE_RATIO']` | `[1190, 161, 'FILE_RATIO']` | PASS |
| 25 | 5 demand | THB/t lines 14–17 | `[805.27, 1073.69, 2612.53, 982.31]` | `[805.27, 1073.69, 2612.53, 982.31]` | PASS |
| 26 | 5 demand | THB/t source | `CAP-THBT-PEB v1` | `CAP-THBT-PEB v1` | PASS |
| 27 | 5 demand | tail month incomplete | `True` | `True` | PASS |
| 28 | 5 demand | set Hirose BU-only 200 | `200` | `200` | PASS |
| 29 | 5 demand | Hirose BU-only 5,000 t, fit-up 0 | `['BU-only', 5000.0, 0]` | `['BU-only', 5000, 0]` | PASS |
| 30 | 6 totals | total tons | `14099.81` ±0.05 | `14099.807` | PASS |
| 31 | 6 totals | FIRM tons | `8626.0` ±0.05 | `8626` | PASS |
| 32 | 6 load | PLATE_CUT year load | `12015.85` ±0.05 | `12015.846` | PASS |
| 33 | 6 load | PIPE_CUT year load | `308.0` ±0.05 | `308` | PASS |
| 34 | 6 load | BUILD_UP year load | `10195.88` ±0.05 | `10195.884` | PASS |
| 35 | 6 load | FIT_WELD year load | `9099.81` ±0.05 | `9099.807` | PASS |
| 36 | 6 load | overloaded months before auto-suggest | `[12, 0, 12, 12]` | `[12, 0, 12, 12]` | PASS |
| 37 | 6 approve-check | S1 can be approved (no blocking flags) | `True` | `True` | PASS |
| 38 | 6 load | FIT_WELD monthly load Dec–Nov (max |Δ|) | `0` ±0.1 | `0.045999999999935426` | PASS |
| 39 | 6 load | PLATE_CUT Feb 2027 | `1215.8` ±0.1 | `1215.845` | PASS |
| 40 | 6 load | department=ASSEMBLY → fit-up only | `['FIT_WELD']` | `['FIT_WELD']` | PASS |
| 41 | 7 auto dry | status 200, rows > 0 | `[200, True]` | `[200, True]` | PASS |
| 42 | 7 auto dry | nothing written | `0` | `0` | PASS |
| 43 | 7 auto | apply 200 | `200` | `200` | PASS |
| 44 | 7 auto | S1 PLATE_CUT in-house | `2630.8` ±0.1 | `2630.781` | PASS |
| 45 | 7 auto | S1 PLATE_CUT outsourced | `9385.1` ±0.1 | `9385.065` | PASS |
| 46 | 7 auto | S1 PIPE_CUT in-house | `308.0` ±0.1 | `308` | PASS |
| 47 | 7 auto | S1 PIPE_CUT outsourced | `0.0` ±0.1 | `0` | PASS |
| 48 | 7 auto | S1 BUILD_UP in-house | `1331.6` ±0.1 | `1331.562` | PASS |
| 49 | 7 auto | S1 BUILD_UP outsourced | `8864.3` ±0.1 | `8864.322` | PASS |
| 50 | 7 auto | S1 FIT_WELD in-house | `1300.0` ±0.1 | `1299.996` | PASS |
| 51 | 7 auto | S1 FIT_WELD outsourced | `7799.8` ±0.1 | `7799.812` | PASS |
| 52 | 7 auto | overloaded months after | `[0, 0, 0, 0]` | `[0, 0, 0, 0]` | PASS |
| 53 | 7 auto | fit-up in-house Formosa / WH 40x100 / SRT | `[170.0, 63.0, 151.1]` | `[170, 63, 151.1]` | PASS |
| 54 | 7 auto | cells are AUTO | `AUTO` | `AUTO` | PASS |
| 55 | 7 auto | Σ in + out = load per stage | `True` | `True` | PASS |
| 56 | 8 copy | S2 201, version 2, DRAFT, copied_from | `[201, 2, 'DRAFT', 7]` | `[201, 2, 'DRAFT', 7]` | PASS |
| 57 | 8 copy | deep copy: same totals | `1300.0` ±0.1 | `1299.996` | PASS |
| 58 | 8 capacity | row without source_ref → 400 | `400` | `400` | PASS |
| 59 | 8 capacity | PUT 2 shifts 200 | `200` | `200` | PASS |
| 60 | 8 auto | S2 PLATE_CUT in-house | `5261.6` ±0.1 | `5261.562` | PASS |
| 61 | 8 auto | S2 PLATE_CUT outsourced | `6754.3` ±0.1 | `6754.284` | PASS |
| 62 | 8 auto | S2 PIPE_CUT in-house | `308.0` ±0.1 | `308` | PASS |
| 63 | 8 auto | S2 PIPE_CUT outsourced | `0.0` ±0.1 | `0` | PASS |
| 64 | 8 auto | S2 BUILD_UP in-house | `2663.1` ±0.1 | `2663.124` | PASS |
| 65 | 8 auto | S2 BUILD_UP outsourced | `7532.8` ±0.1 | `7532.76` | PASS |
| 66 | 8 auto | S2 FIT_WELD in-house | `1560.0` ±0.1 | `1560` | PASS |
| 67 | 8 auto | S2 FIT_WELD outsourced | `7539.8` ±0.1 | `7539.808` | PASS |
| 68 | 9 compare | fit-up in-house +260 | `260.0` ±0.1 | `260.004` | PASS |
| 69 | 9 compare | fit-up outsourced −260 | `-260.0` ±0.1 | `-260.004` | PASS |
| 70 | 9 compare | 17 lines with labels A/B | `17` | `17` | PASS |
| 71 | 10 approve | planner (no delete) approve → 403 | `403` | `403` | PASS |
| 72 | 10 approve | lead approve S1 200 APPROVED | `[200, 'APPROVED']` | `[200, 'APPROVED']` | PASS |
| 73 | 10 read-only | every write on APPROVED → 409 | `[409, 409, 409, 409, 409, 409, 409, 409, 409, 409, 409]` | `[409, 409, 409, 409, 409, 409, 409, 409, 409, 409, 409]` | PASS |
| 74 | 10 approve | approve S2 200 | `200` | `200` | PASS |
| 75 | 10 approve | S1 SUPERSEDED, S2 APPROVED | `['SUPERSEDED', 'APPROVED']` | `['SUPERSEDED', 'APPROVED']` | PASS |
| 76 | 10 approve | DB: one APPROVED for TST 2027 | `1` | `1` | PASS |
| 77 | 11 snapshot | APPROVED S2 total unchanged after rate change | `14099.81` ±0.05 | `14099.807` | PASS |
| 78 | 11 snapshot | DRAFT copy uses live rates (total moves) | `True` | `True` | PASS |
| 79 | 12 preset | KIT_OUT preset 200 → label KIT_OUT | `[200, 'KIT_OUT']` | `[200, 'KIT_OUT']` | PASS |
| 80 | 12 ownership | decision on a foreign line → 404 | `404` | `404` | PASS |
| 81 | 12 ownership | decision on a line of S1 via S3 → 404 | `404` | `404` | PASS |
| 82 | 12 manual line | manual tons without note → 400 | `400` | `400` | PASS |
| 83 | 12 manual line | manual line 201, line_no 18 | `[201, 18]` | `[201, 18]` | PASS |
| 84 | 12 manual line | MANUAL basis, 50 t in May (offset 1) | `['MANUAL', 50.0]` | `['MANUAL', 50]` | PASS |
| 85 | 12 re-import | MANUAL line kept, preset re-attached | `[18, 'KIT_OUT']` | `[18, 'KIT_OUT']` | PASS |
| 86 | 12 delete | lead deletes DRAFT S3 | `200` | `200` | PASS |
| 87 | 13 perm | no token → 401 | `401` | `401` | PASS |
| 88 | 13 perm | user without grant → 403 | `403` | `403` | PASS |
| 89 | 13 perm | viewer POST scenario → 403 | `403` | `403` | PASS |
| 90 | 13 money | viewer (no costs:view): no MB / GP / revenue / THB/t | `[False, False, False, False]` | `[False, False, False, False]` | PASS |
| 91 | 13 money | viewer still sees tons | `1190.0` | `1190` | PASS |
| 92 | 13 money | planner (costs:view) sees GP | `0.08` | `0.08` | PASS |
| 93 | 13 money | viewer params: THB/t value hidden | `None` | `None` | PASS |
| 94 | 13 money | viewer compare/history carry no money keys | `False` | `False` | PASS |
| 95 | 14 file | .txt → 400 | `400` | `400` | PASS |
| 96 | 14 file | garbage .xlsx commit → 400 | `400` | `400` | PASS |
| 97 | 14 file | unknown sheet commit → 400 with row list | `[400, 1]` | `[400, 1]` | PASS |
| 98 | 14 file | no file → 400 | `400` | `400` | PASS |
| 99 | 15 history | S2 history has scenario, line?, capacity, decision rows | `True` | `True` | PASS |
| 100 | 15 history | S1 history: line edit (Hirose profile) + import + status | `True` | `True` | PASS |

## Notes / deviations
- Scratch DB built with `prisma db push` (dev schema) + the capacity migration SQL: the full migration chain does not replay on an
  empty DB (an old data migration needs `activity` rows). Migration applied cleanly; `prisma migrate diff` DB → schema = empty.
- CAP-* rates loaded with `pnpm seed:capacity-rates --approve` (34 rows, effective 2026-12-01).
- DB checks done by hand on the same DB: a second APPROVED for TST 2027 → `cap_scenario_one_approved` violation; status `FOO` →
  check violation; the rollback `DROP TABLE ...` runs (inside a rolled-back transaction).
- Backend log: no errors during the run.
