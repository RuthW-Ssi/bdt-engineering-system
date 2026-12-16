# Part Production P2 — End-to-End Test Report (WP9a)

| Field | Value |
|-------|-------|
| Date | 2026-12-16 |
| Tester | Claude (WP9a e2e agent) |
| Sprint | 30 |
| Feature | Part Production P2 (roles, Kit-BU / Kit-FIT, BU pieces, locations, stock moves, WO release kit gate, trace) |
| Branch | dev-t-part-production-p2 |
| Code under test | backend A1–A4 (d92f501); A5/A6 frontend commits do not affect the API |
| Environment | local: Postgres 16 on :5433 (schema via `prisma db push` + A1 migrations), backend `node dist/main` on :3100 |
| Skill | `/test-part-production-p2` |

## Result

**133 / 133 API checks PASS** (133 pass, 0 fail); P1 e2e re-run on the same backend: **61 / 61 PASS**.

History of the run: the first full run was 128/130 — both failures were wrong expectations in the script, not backend bugs:

| Check | Expected | Actual | Cause | Fix |
|---|---|---|---|---|
| generate COs / tags | 4 / 3 | 4 / 4 | 4 Cutting Orders carry one part each = 4 tags; arithmetic slip | expectation corrected |
| spare plate ledger | one TRANSFER row | `TRANSFER none -> WH/Plate` (import placement) then `TRANSFER WH/Plate -> E2E/WH-Rack2` | the plate import writes the initial placement as a ledger row | expectation corrected (by design: every location change has a move) |

**Backend bugs found: none.** Two environment notes: the login route is throttled (HTTP 429 after ~5 logins/minute — the script logs in 3 times, so wait ~1 minute between runs), and the seed cleanup initially failed on a remnant plate that a later Cutting Order had cut (circular plate / CO references) — fixed in the seed with a leaf-first delete loop.

## Scenario

Project `PPE2EP2` (separate from P1's `PPE2E`, so the two e2e suites never trip over each other's foreign keys): zone Z1, assembly **H-1 x2 sets** from a `PRE_SHOP` dispatch: web `W-1` PL16*400 L6000 (1/set), flange `F-1` PL20*200 L6000 (2/set), stiffener `S-1` PL16*150 L380 (2/set).
Nestings: N1 16 mm web plate (leaves a 1000 x 1524 remnant) · N2 two 20 mm flange plates (2 pieces each) · N3 16 mm **cut from the web's remnant**, 5 stiffeners nested (4 needed, 1 left on hand for the tag transfer).
PRE_SHOP MO `MO-PPE2EP2` with the SYS-PRESHOP routing (5 BU ops OP-000..OP-004) and a fit-up op OP-010; WOs: A, B, D, E on OP-000 (1 set each), F on OP-004, G fit-up (2 sets).
Users: `admin`, `pp_viewer` (part-production view), `pp_planner` (part-production view/create/update + orders update, no delete).

## All checks

| # | Step | Check | Expected | Actual | Result |
|---|------|-------|----------|--------|--------|
| 1 | 1 import | unknown location -> row error naming the valid codes | `[False, [2], True]` | `[False, [2], True]` | PASS |
| 2 | 1 import | commit 4 plates | `[True, 4]` | `[True, 4]` | PASS |
| 3 | 1 import | default location WH/Plate | `WH/Plate` | `WH/Plate` | PASS |
| 4 | 2 roles | suggestion: H-1 high, W-1 WEB, F-1 FLANGE, S-1 FIT | `['high', False, [['W-1', 'WEB'], ['F-1', 'FLANGE'], ['S-1', 'FIT']]]` | `['high', False, [['W-1', 'WEB'], ['F-1', 'FLANGE'], ['S-1', 'FIT']]]` | PASS |
| 5 | 2 roles | nothing stored before confirmation | `0` | `0` | PASS |
| 6 | 2 roles | kit before roles: BU kit NA | `NA` | `NA` | PASS |
| 7 | 2 roles | viewer cannot confirm roles (403) | `403` | `403` | PASS |
| 8 | 2 roles | planner accepts suggestions (3 rows created) | `[200, 3]` | `[200, 3]` | PASS |
| 9 | 2 roles | stored roles AUTO | `[['W-1', 'WEB', 'AUTO'], ['F-1', 'FLANGE', 'AUTO'], ['S-1', 'FIT', 'AUTO']]` | `[['W-1', 'WEB', 'AUTO'], ['F-1', 'FLANGE', 'AUTO'], ['S-1', 'FIT', 'AUTO']]` | PASS |
| 10 | 2 roles | kits before cutting: BU 2 sets NOT_STARTED, FIT 2 sets NOT_STARTED | `[['NOT_STARTED', 2, 0], ['NOT_STARTED', 2, 0]]` | `[['NOT_STARTED', 2, 0], ['NOT_STARTED', 2, 0]]` | PASS |
| 11 | 3 cut | generate 4 COs / 4 tags (one part per nesting) | `[4, 4]` | `[4, 4]` | PASS |
| 12 | 3 cut | CO 67 reserve + issue | `[200, 200]` | `[200, 200]` | PASS |
| 13 | 3 cut | CO 68 reserve + issue | `[200, 200]` | `[200, 200]` | PASS |
| 14 | 3 cut | CO 69 reserve + issue | `[200, 200]` | `[200, 200]` | PASS |
| 15 | 3 cut | web CO cut -> remnant 1000x1524 16 mm with heat of the web plate | `[1, 'REMNANT', 1000.0, 1524.0, 16.0, 'H-P2-W']` | `[1, 'REMNANT', 1000.0, 1524.0, 16.0, 'H-P2-W']` | PASS |
| 16 | 3 cut | flange CO 68 cut | `[200, 'CUT']` | `[200, 'CUT']` | PASS |
| 17 | 3 cut | flange CO 69 cut | `[200, 'CUT']` | `[200, 'CUT']` | PASS |
| 18 | 3 cut | stiffener CO reserves the web remnant, issue, cut | `[200, 200, 200]` | `[200, 200, 200]` | PASS |
| 19 | 3 cut | BU kit CUT before sorting (nothing sorted -> 0 ready) | `['CUT', 0, 0]` | `['CUT', 0, 0]` | PASS |
| 20 | 4 sort | sort to a non-KIT location -> 400 | `400` | `400` | PASS |
| 21 | 4 sort | viewer cannot sort (403) | `403` | `403` | PASS |
| 22 | 4 sort | sort W 2 pieces at KIT/Area | `[200, 2, 'KIT/Area']` | `[200, 2, 'KIT/Area']` | PASS |
| 23 | 4 sort | sort F1 2 pieces at KIT/Area | `[200, 2, 'KIT/Area']` | `[200, 2, 'KIT/Area']` | PASS |
| 24 | 4 sort | sort F2 2 pieces at KIT/Area | `[200, 2, 'KIT/Area']` | `[200, 2, 'KIT/Area']` | PASS |
| 25 | 4 sort | sort S 5 pieces at KIT/Area | `[200, 5, 'KIT/Area']` | `[200, 5, 'KIT/Area']` | PASS |
| 26 | 4 kits | BU kit READY, 2 sets ready | `['READY', 0, 2]` | `['READY', 0, 2]` | PASS |
| 27 | 4 kits | FIT kit not ready: stiffeners sorted but no BU piece in stock | `['PARTIAL', 0, 0]` | `['PARTIAL', 0, 0]` | PASS |
| 28 | 4 kits | FIT kit waits for BU pieces (bu_in_stock 0) | `0` | `0` | PASS |
| 29 | 5 gate | gate OFF (default): release OP-004 WO passes, response has no kit_gate | `[201, 'RELEASED', False]` | `[201, 'RELEASED', False]` | PASS |
| 30 | 5 gate | gate OFF writes no EDIT event | `0` | `0` | PASS |
| 31 | 5 gate | viewer cannot set gate mode (403) | `403` | `403` | PASS |
| 32 | 5 gate | planner without delete cannot set gate mode (403) | `403` | `403` | PASS |
| 33 | 5 gate | admin sets BLOCK | `[200, 'BLOCK']` | `[200, 'BLOCK']` | PASS |
| 34 | 5 gate | preview OP-000 WO: BLOCK stage BU, shortage need 1 issued 0 | `['BLOCK', 'BU', [{'assembly_mark': 'H-1', 'need': 1, 'issued': 0, 'released': 0}], True]` | `['BLOCK', 'BU', [{'assembly_mark': 'H-1', 'need': 1, 'issued': 0, 'released': 0}], True]` | PASS |
| 35 | 5 gate | release OP-000 before Kit-BU issue -> 409 KIT_GATE | `[409, 'KIT_GATE', 'BU', [{'assembly_mark': 'H-1', 'need': 1, 'issued': 0, 'released': 0}], True]` | `[409, 'KIT_GATE', 'BU', [{'assembly_mark': 'H-1', 'need': 1, 'issued': 0, 'released': 0}], True]` | PASS |
| 36 | 5 gate | blocked WO stays NOT_STARTED | `NOT_STARTED` | `NOT_STARTED` | PASS |
| 37 | 5 gate | planner sees can_override false | `[409, False]` | `[409, False]` | PASS |
| 38 | 6 kit-bu | issue 3 sets of 2 -> 409 | `409` | `409` | PASS |
| 39 | 6 kit-bu | viewer cannot issue (403) | `403` | `403` | PASS |
| 40 | 6 kit-bu | issue 1 set: status, location, lines (FIFO), 1 BU piece | `[201, 'ISSUED', 'BU/Line', {'F-1': 2, 'W-1': 1}, 1]` | `[201, 'ISSUED', 'BU/Line', {'F-1': 2, 'W-1': 1}, 1]` | PASS |
| 41 | 6 kit-bu | kit BU: ISSUED_PARTIAL, issued 1 ready 1 | `['ISSUED_PARTIAL', 1, 1]` | `['ISSUED_PARTIAL', 1, 1]` | PASS |
| 42 | 6 kit-bu | tag counters: web 1 issued, one flange tag 2 issued | `['1', '2']` | `['1', '2']` | PASS |
| 43 | 6 kit-bu | release OP-000 WO A after the issue passes (gate PASS) | `[201, 'RELEASED', 'PASS', 'BU']` | `[201, 'RELEASED', 'PASS', 'BU']` | PASS |
| 44 | 6 kit-bu | void refused: would leave issued 0 below released 1 (409) | `409` | `409` | PASS |
| 45 | 6 kit-bu | refused void changed nothing | `['ISSUED', 'IN_PROCESS']` | `['ISSUED', 'IN_PROCESS']` | PASS |
| 46 | 6 kit-bu | viewer cannot void (403) | `403` | `403` | PASS |
| 47 | 7 concurrency | parallel issues of the last set: one 201, one 409 | `[201, 409]` | `[201, 409]` | PASS |
| 48 | 7 concurrency | exactly 2 ISSUED BU issues, 2 live pieces, no over-issue (web 2, flanges 4) | `['2', '2', '4', '2']` | `['2', '2', '4', '2']` | PASS |
| 49 | 7 concurrency | kit BU ISSUED, 2 issued 0 ready | `['ISSUED', 2, 0]` | `['ISSUED', 2, 0]` | PASS |
| 50 | 7 concurrency | another BU issue now -> 409 (nothing ready) | `409` | `409` | PASS |
| 51 | 8 void | role change after a BU issue -> 409 | `409` | `409` | PASS |
| 52 | 8 void | void the 2nd issue (no WO holds it) -> 200 VOID | `[200, 'VOID']` | `[200, 'VOID']` | PASS |
| 53 | 8 void | void restores: piece VOID, tags back, kit BU issued 1 ready 1 | `['VOID', '1', '2', ['ISSUED_PARTIAL', 1, 1]]` | `['VOID', '1', '2', ['ISSUED_PARTIAL', 1, 1]]` | PASS |
| 54 | 8 void | release OP-000 WO B now -> 409 (issued 1, released 1) | `[409, [{'assembly_mark': 'H-1', 'need': 1, 'issued': 1, 'released': 1}]]` | `[409, [{'assembly_mark': 'H-1', 'need': 1, 'issued': 1, 'released': 1}]]` | PASS |
| 55 | 8 void | re-issue the last set | `[201, 'ISSUED']` | `[201, 'ISSUED']` | PASS |
| 56 | 8 void | release WO B after the re-issue passes | `[201, 'RELEASED']` | `[201, 'RELEASED']` | PASS |
| 57 | 8 void | void history rows written | `True` | `True` | PASS |
| 58 | 9 bu | viewer cannot mark BU done (403) | `403` | `403` | PASS |
| 59 | 9 bu | BU done at a non-BU_STOCK location -> 400 | `400` | `400` | PASS |
| 60 | 9 bu | BU piece 1 done -> IN_STOCK at BU/Stock | `[200, 'IN_STOCK', 'BU/Stock']` | `[200, 'IN_STOCK', 'BU/Stock']` | PASS |
| 61 | 9 bu | second done on the same piece -> 409 | `409` | `409` | PASS |
| 62 | 9 bu | void of a Kit-BU whose piece is IN_STOCK -> 409 | `409` | `409` | PASS |
| 63 | 9 bu | FIT kit with 1 BU piece in stock: ready 1 | `['PARTIAL', 0, 1]` | `['PARTIAL', 0, 1]` | PASS |
| 64 | 9 bu | BU piece 3 done | `[200, 'IN_STOCK']` | `[200, 'IN_STOCK']` | PASS |
| 65 | 9 bu | build-up board 200 | `200` | `200` | PASS |
| 66 | 9 bu | BU piece scan: heat of every plate in its Kit-BU | `{('W-1', 'H-P2-W'), ('F-1', 'H-P2-F1')}` | `{('W-1', 'H-P2-W'), ('F-1', 'H-P2-F1')}` | PASS |
| 67 | 10 transfer | viewer cannot create a location (403) | `403` | `403` | PASS |
| 68 | 10 transfer | admin creates PLATE_WH / KIT / BU_STOCK locations | `[201, 201, 201]` | `[201, 201, 201]` | PASS |
| 69 | 10 transfer | plate transfer WH/Plate -> E2E/WH-Rack2 | `[200, 'WH/Plate', 'E2E/WH-Rack2']` | `[200, 'WH/Plate', 'E2E/WH-Rack2']` | PASS |
| 70 | 10 transfer | plate location changed | `E2E/WH-Rack2` | `E2E/WH-Rack2` | PASS |
| 71 | 10 transfer | viewer cannot transfer (403) | `403` | `403` | PASS |
| 72 | 10 transfer | plate -> KIT location refused (400) | `400` | `400` | PASS |
| 73 | 10 transfer | consumed plate cannot be transferred (409) | `409` | `409` | PASS |
| 74 | 10 transfer | unknown location (400) | `400` | `400` | PASS |
| 75 | 10 transfer | BU piece IN_STOCK -> BU_STOCK location | `[200, 'BU/Stock', 'E2E/BU-Stock2']` | `[200, 'BU/Stock', 'E2E/BU-Stock2']` | PASS |
| 76 | 10 transfer | BU piece -> KIT location refused (400) | `400` | `400` | PASS |
| 77 | 10 transfer | partial tag transfer refused (400) | `400` | `400` | PASS |
| 78 | 10 transfer | tag S-1 transfer moves the whole on-hand 5 pieces KIT/Area -> E2E/KIT-Bay2 | `[200, 5, 'KIT/Area', 'E2E/KIT-Bay2']` | `[200, 5, 'KIT/Area', 'E2E/KIT-Bay2']` | PASS |
| 79 | 10 transfer | tag transfer back (location is changeable, same on-hand) | `200` | `200` | PASS |
| 80 | 10 transfer | fully issued tag cannot be transferred (409) | `409` | `409` | PASS |
| 81 | 10 transfer | deactivate E2E/KIT-Bay2 | `[200, False]` | `[200, False]` | PASS |
| 82 | 10 transfer | transfer to a deactivated location refused (400) | `400` | `400` | PASS |
| 83 | 11 kit-fit | fit-up WO release before Kit-FIT issue -> 409 stage FIT | `[409, 'KIT_GATE', 'FIT', [{'assembly_mark': 'H-1', 'need': 2, 'issued': 0, 'released': 0}]]` | `[409, 'KIT_GATE', 'FIT', [{'assembly_mark': 'H-1', 'need': 2, 'issued': 0, 'released': 0}]]` | PASS |
| 84 | 11 kit-fit | FIT issue of 3 sets (only 2 exist) -> 409 | `409` | `409` | PASS |
| 85 | 11 kit-fit | FIT issue with a VOID BU piece refused (400/409) | `True` | `True` | PASS |
| 86 | 11 kit-fit | FIT issue 1 set with scanned BU piece 1: stiffeners 2 + piece, to FIT/WIP | `[201, 'FIT', 'FIT/WIP', {'S-1': 2}, [14]]` | `[201, 'FIT', 'FIT/WIP', {'S-1': 2}, [14]]` | PASS |
| 87 | 11 kit-fit | BU piece 1 ISSUED at FIT/WIP | `['ISSUED', 'FIT/WIP']` | `['ISSUED', 'FIT/WIP']` | PASS |
| 88 | 11 kit-fit | void FIT issue allowed while no WO is released | `[200, 'VOID']` | `[200, 'VOID']` | PASS |
| 89 | 11 kit-fit | void puts the BU piece back IN_STOCK and the stiffeners back | `['IN_STOCK', '0']` | `['IN_STOCK', '0']` | PASS |
| 90 | 11 kit-fit | FIT issue 2 sets, oldest BU pieces (auto) | `[201, 2, [14, 16]]` | `[201, 2, [14, 16]]` | PASS |
| 91 | 11 kit-fit | kit FIT ISSUED 2, tag S-1 4 issued 1 left on hand | `['ISSUED', 2, 0, '4']` | `['ISSUED', 2, 0, '4']` | PASS |
| 92 | 11 kit-fit | fit-up WO (2 sets) release passes | `[201, 'RELEASED', 'PASS', 'FIT']` | `[201, 'RELEASED', 'PASS', 'FIT']` | PASS |
| 93 | 11 kit-fit | void FIT issue refused once the fit-up WO is released (409) | `409` | `409` | PASS |
| 94 | 11 kit-fit | refused void: issue still ISSUED | `ISSUED` | `ISSUED` | PASS |
| 95 | 11 kit-fit | scrap an ISSUED BU piece -> 409 | `409` | `409` | PASS |
| 96 | 11 kit-fit | scrap without a reason -> 400 | `400` | `400` | PASS |
| 97 | 11 kit-fit | scrap a VOID BU piece -> 409 | `409` | `409` | PASS |
| 98 | 12 override | WO D (3rd release on OP-000 vs 2 issued sets) -> 409 | `[409, [{'assembly_mark': 'H-1', 'need': 1, 'issued': 2, 'released': 2}]]` | `[409, [{'assembly_mark': 'H-1', 'need': 1, 'issued': 2, 'released': 2}]]` | PASS |
| 99 | 12 override | override with reason but without part-production:delete -> 403 | `403` | `403` | PASS |
| 100 | 12 override | override reason shorter than 10 chars -> 400 | `400` | `400` | PASS |
| 101 | 12 override | admin override with reason releases the WO (overridden, reason echoed) | `[201, 'RELEASED', True, 'urgent: customer waiting for this beam']` | `[201, 'RELEASED', True, 'urgent: customer waiting for this beam']` | PASS |
| 102 | 12 override | override logged in cutting_plan_change (PP_WO_GATE) and in the WO events | `[True, True]` | `[True, True]` | PASS |
| 103 | 12 warn | WARN: short WO releases with result WARN and a shortage | `[201, 'RELEASED', 'WARN', 1]` | `[201, 'RELEASED', 'WARN', 1]` | PASS |
| 104 | 12 warn | WARN writes an EDIT event note on the WO | `1` | `1` | PASS |
| 105 | 12 warn | settings read back | `WARN` | `WARN` | PASS |
| 106 | 13 trace | heat H-P2-W: web plate + remnant (child, same heat), both CONSUMED | `[[45, 49], 'REMNANT', 45, ['CONSUMED', 'CONSUMED']]` | `[[45, 49], 'REMNANT', 45, ['CONSUMED', 'CONSUMED']]` | PASS |
| 107 | 13 trace | heat chain: COs web + stiffener, tags web + stiffener | `[[67, 70], [55, 58]]` | `[[67, 70], [55, 58]]` | PASS |
| 108 | 13 trace | heat chain: BU issues 1/2/3 + FIT issues, VOID kept with status | `{'25': 'ISSUED', '26': 'VOID', '27': 'ISSUED', '28': 'VOID', '29': 'ISSUED'}` | `{'25': 'ISSUED', '26': 'VOID', '27': 'ISSUED', '28': 'VOID', '29': 'ISSUED'}` | PASS |
| 109 | 13 trace | heat chain: BU pieces of the three BU issues and the assembly H-1 | `[[14, 15, 16], ['H-1']]` | `[[14, 15, 16], ['H-1']]` | PASS |
| 110 | 13 trace | heat match is case-insensitive | `2` | `2` | PASS |
| 111 | 13 trace | assembly H-1: all 4 plates up the remnant chain (web, remnant, 2 flange plates) | `[45, 46, 47, 49]` | `[45, 46, 47, 49]` | PASS |
| 112 | 13 trace | assembly H-1: remnant points to the web plate; heats of the 3 mill plates | `[45, "{'H-P2-W', 'H-P2-F1', 'H-P2-F2'}"]` | `[45, "{'H-P2-W', 'H-P2-F1', 'H-P2-F2'}"]` | PASS |
| 113 | 13 trace | assembly H-1: 4 COs (web, 2 flange, stiffener-from-remnant), 4 tags, 3 BU pieces | `[[67, 68, 69, 70], 4, 3]` | `[[67, 68, 69, 70], 4, 3]` | PASS |
| 114 | 13 trace | assembly H-1: 5 kit issues (BU 3 incl. void, FIT 2 incl. void) | `[3, 2]` | `[3, 2]` | PASS |
| 115 | 13 trace | unknown heat -> empty chain | `0` | `0` | PASS |
| 116 | 13 trace | no heat / lot -> 400 | `400` | `400` | PASS |
| 117 | 14 moves | web plate: ISSUE to staging, CUT out of stock | `[['ISSUE', 'WH/Plate', 'PP/Staging'], ['CUT', 'PP/Staging', None]]` | `[['ISSUE', 'WH/Plate', 'PP/Staging'], ['CUT', 'PP/Staging', None]]` | PASS |
| 118 | 14 moves | remnant plate: created into WH/Plate, then ISSUE and CUT for the stiffener CO | `['REMNANT', 'ISSUE', 'CUT']` | `['REMNANT', 'ISSUE', 'CUT']` | PASS |
| 119 | 14 moves | spare plate: import placed it (TRANSFER none -> WH/Plate), then TRANSFER to E2E/WH-Rack2 | `[['TRANSFER', None, 'WH/Plate'], ['TRANSFER', 'WH/Plate', 'E2E/WH-Rack2']]` | `[['TRANSFER', None, 'WH/Plate'], ['TRANSFER', 'WH/Plate', 'E2E/WH-Rack2']]` | PASS |
| 120 | 14 moves | web tag: SORT, KIT_ISSUE (iss 1), KIT_ISSUE + KIT_VOID (iss 2), KIT_ISSUE (iss 3) | `['SORT', 'KIT_ISSUE', 'KIT_ISSUE', 'KIT_VOID', 'KIT_ISSUE']` | `['SORT', 'KIT_ISSUE', 'KIT_ISSUE', 'KIT_VOID', 'KIT_ISSUE']` | PASS |
| 121 | 14 moves | stiffener tag: SORT, 2x TRANSFER, FIT KIT_ISSUE, KIT_VOID, KIT_ISSUE | `['SORT', 'TRANSFER', 'TRANSFER', 'KIT_ISSUE', 'KIT_VOID', 'KIT_ISSUE']` | `['SORT', 'TRANSFER', 'TRANSFER', 'KIT_ISSUE', 'KIT_VOID', 'KIT_ISSUE']` | PASS |
| 122 | 14 moves | BU piece 1: KIT_ISSUE (BU/Line), BU_DONE, TRANSFER, KIT_ISSUE (FIT), KIT_VOID back, KIT_ISSUE (FIT) | `[['KIT_ISSUE', None, 'BU/Line'], ['BU_DONE', 'BU/Line', 'BU/Stock'], ['TRANSFER', 'BU/Stock', 'E2E/BU-Stock2'], ['KIT_ISSUE', 'E2E/BU-Stock2', 'FIT/WIP'], ['KIT_VOID', 'FIT/WIP', 'BU/Stock'], ['KIT_ISSUE', 'BU/Stock', 'FIT/WIP']]` | `[['KIT_ISSUE', None, 'BU/Line'], ['BU_DONE', 'BU/Line', 'BU/Stock'], ['TRANSFER', 'BU/Stock', 'E2E/BU-Stock2'], ['KIT_ISSUE', 'E2E/BU-Stock2', 'FIT/WIP'], ['KIT_VOID', 'FIT/WIP', 'BU/Stock'], ['KIT_ISSUE', 'BU/Stock', 'FIT/WIP']]` | PASS |
| 123 | 14 moves | BU piece 2 (voided): KIT_ISSUE then KIT_VOID out of stock | `[['KIT_ISSUE', None, 'BU/Line'], ['KIT_VOID', 'BU/Line', None]]` | `[['KIT_ISSUE', None, 'BU/Line'], ['KIT_VOID', 'BU/Line', None]]` | PASS |
| 124 | 14 moves | ledger rows of this run are all attributed to a user | `0` | `0` | PASS |
| 125 | 14 moves | ledger has entries for every step (>= 40 rows) | `True` | `True` | PASS |
| 126 | 14 moves | location filter FIT/WIP returns moves in or out | `True` | `True` | PASS |
| 127 | 14 stock | stock on hand: spare plate at E2E/WH-Rack2, 1 stiffener piece, no BU piece in stock | `[True, 1, 0]` | `[True, 1, 0]` | PASS |
| 128 | 14 stock | stock by kind: plates only | `200` | `200` | PASS |
| 129 | 15 viewer | viewer GET kits / issues / pieces / board / stock / moves / locations / trace / settings / gate / roles all 200 | `[200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200]` | `[200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200]` | PASS |
| 130 | 15 viewer | viewer write attempts all 403 | `[403, 403, 403, 403, 403, 403, 403, 403, 403]` | `[403, 403, 403, 403, 403, 403, 403, 403, 403]` | PASS |
| 131 | 15 viewer | viewer cannot release a WO (no orders:update) -> 403 | `403` | `403` | PASS |
| 132 | 15 viewer | no token -> 401 | `401` | `401` | PASS |
| 133 | 15 viewer | viewer writes changed nothing | `['ISSUED', 'ISSUED']` | `['ISSUED', 'ISSUED']` | PASS |

## Coverage map (plan WP9a flow)

| Plan item | Steps |
|---|---|
| confirm roles (suggest + accept, viewer refused, role change locked after a BU issue) | 2, 8 |
| issue / cut CO + sort web, flanges, stiffener (location on sort) | 3, 4 |
| gate OFF = no change; BLOCK: OP-000 release 409 `KIT_GATE` (shape, `can_override`) | 5 |
| Kit-BU issue (FIFO lines, BU piece, counters) -> release passes | 6 |
| void refused when it would drop issued sets below released; allowed otherwise (BU and FIT) | 6, 8, 9, 11 |
| concurrency: two parallel issues for the last set -> one 201, one 409, no over-issue | 7 |
| BU done -> Kit-FIT issue (uses the BU piece) -> fit-up WO release 409 before / passes after | 9, 11 |
| trace by heat (web + remnant, voided issues kept) and by assembly (4 plates up the remnant chain) | 13 |
| transfers plate / tag / BU + invalid transfers (wrong kind, consumed, unknown, deactivated, partial tag, viewer) | 10 |
| stock move ledger: entries for ISSUE, CUT, REMNANT, SORT, KIT_ISSUE, KIT_VOID, BU_DONE, TRANSFER | 14 |
| viewer: reads 200, every write 403 | 15 |
| override: without `part-production:delete` 403; admin + reason (>= 10 chars) passes, logged in WO events and `cutting_plan_change`; WARN releases with a shortage note | 12 |

Not covered here (unit specs only): `scrap` happy path (reduces effective BU sets), FIT issue refused for another assembly's BU piece, mark-rename orphan bucket, production-lot trace.

## Counts

| Suite | Result |
|---|---|
| P2 e2e API | 133/133 |
| P1 e2e API (re-run on the P2 backend) | 61/61 |
