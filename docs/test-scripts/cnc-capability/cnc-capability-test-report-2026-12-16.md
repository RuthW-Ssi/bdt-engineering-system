# CNC Capability Check — End-to-End Test Report (WP9b)

| Field | Value |
|-------|-------|
| Date | 2026-12-16 |
| Tester | Claude (WP9b e2e agent) |
| Sprint | 30 |
| Feature | CNC capability check (machine config, criteria, tests, QC, decision, Cutting Order issue gate, override + 100% QC) |
| Branch | dev-t-cnc-capability-check |
| Code under test | backend B1 (a939b63) |
| Environment | local: Postgres 16 on :5433 (schema via `prisma db push`, B1 migration `20261219100000_cnc_capability_check` applied), backend `node dist/main` on :3100, file storage driver `local` |
| Skill | `/test-cnc-capability` |

## Result

**134 / 134 API checks PASS**. Re-runs on the same backend: Part Production P2 e2e **133 / 133 PASS**, P1 e2e **61 / 61 PASS**.

**Backend bugs found: none.** One script bug during development (a positional argument put the viewer token into the `trigger` field, so the "viewer cannot record a test" check ran as the planner and got 400); fixed in the script.

Notes from the run (behaviour confirmed, by design):

- A QC MISMATCH re-judges the test from the QC readings, so a QUICK that failed on the operator's numbers but passes on QC's numbers counts as valid again (effective result PASS).
- A WEEKLY / MONTHLY test waiting for QC turns the `*_NEVER` / `*_OVERDUE` BLOCK into a WARN `QC_PENDING` (the Cutting Order can be issued while QC re-measure is open); a failed periodic test never counts as pending.
- Voiding the newest QUICK exposes the older one: an older quick taken before the consumable change still does not count (BLOCK `NO_QUICK_TODAY`).
- An ENFORCE machine makes every plasma Cutting Order need a `machine_id` (400 `MACHINE_REQUIRED`), which breaks the P1 / P2 e2e scripts (they issue without a machine). The capability script therefore sets every CAPE machine back to OFF at its end (check 21); run it any time, then P1 / P2.
- The login route is throttled (about 5 per minute); the script logs in 4 times, wait a minute between consecutive e2e runs.
- LIMITED + reliable-length scope, AFTER_REPAIR and machine status warnings are covered by the Jest unit specs (`capability-rules.spec.ts`), not here; the e2e asserts LIMITED at reading level only (check on PL2).

## Scenario

Project `PPCAPE2E`, one PLATE upload: N1 Plasma 16 mm x4 plates (CO1..CO4), N2 Gas 20 mm x1 plate (CO5). Machines: **PL1** ENFORCE (main flow), **PL2** OFF, **PL3** WARN (seeded with identical QUICK readings on 3 earlier days), **PL4** no capability config, **PL5** ENFORCE (seeded history: quick today, weekly 9 days ago, monthly 5 days ago, both QC-confirmed).
Users: `cap_planner` (machine-capability view/create; part-production view/update), `cap_qc` (machine-capability view/update), `cap_lead` (machine-capability all four incl. delete = void + override; part-production view/create/update), `cap_viewer` (view only).
Criteria are the 24 rows of the migration (QUICK PLASMA at 16 mm: SIZE_DEV pass 1.0 / limited 2.0, SQUARENESS pass 1.12 / limited 1.76, KERF recorded only).

## All checks

| # | Step | Check | Expected | Actual | Result |
|---|------|-------|----------|--------|--------|
| 1 | 1 config | viewer reads an unconfigured machine: configured false, mode OFF | `[200, False, 'OFF']` | `[200, False, 'OFF']` | PASS |
| 2 | 1 config | planner (no update) cannot set config -> 403 | `403` | `403` | PASS |
| 3 | 1 config | unknown mode -> 400 | `400` | `400` | PASS |
| 4 | 1 config | ENFORCE without a technology -> 400 NO_TECHNOLOGY | `[400, 'NO_TECHNOLOGY']` | `[400, 'NO_TECHNOLOGY']` | PASS |
| 5 | 1 config | unknown machine -> 404 | `404` | `404` | PASS |
| 6 | 1 config | cap_qc (update) sets PL1 ENFORCE PLASMA | `[200, True, 'ENFORCE', ['PLASMA']]` | `[200, True, 'ENFORCE', ['PLASMA']]` | PASS |
| 7 | 1 config | cap_qc (update) sets PL2 OFF PLASMA | `[200, True, 'OFF', ['PLASMA']]` | `[200, True, 'OFF', ['PLASMA']]` | PASS |
| 8 | 1 config | cap_qc (update) sets PL3 WARN PLASMA | `[200, True, 'WARN', ['PLASMA']]` | `[200, True, 'WARN', ['PLASMA']]` | PASS |
| 9 | 1 config | cap_qc (update) sets PL5 ENFORCE PLASMA | `[200, True, 'ENFORCE', ['PLASMA']]` | `[200, True, 'ENFORCE', ['PLASMA']]` | PASS |
| 10 | 1 config | board lists the machines with their mode | `{'PL1': 'ENFORCE', 'PL2': 'OFF', 'PL3': 'WARN', 'PL4': 'OFF', 'PL5': 'ENFORCE'}` | `{'PL1': 'ENFORCE', 'PL2': 'OFF', 'PL3': 'WARN', 'PL4': 'OFF', 'PL5': 'ENFORCE'}` | PASS |
| 11 | 1 config | PL4 stays unconfigured | `False` | `False` | PASS |
| 12 | 2 form | active QUICK PLASMA criteria: KERF, SIZE_DEV, SQUARENESS | `['KERF_MM', 'SIZE_DEV_MM', 'SQUARENESS_MM']` | `['KERF_MM', 'SIZE_DEV_MM', 'SQUARENESS_MM']` | PASS |
| 13 | 2 form | form at 16 mm: SQUARENESS limits 1.12 / 1.76, SIZE needs a nominal, KERF not judged, photo required, no verdict field | `[200, 1.12, 1.76, True, False, True, False]` | `[200, 1.12, 1.76, True, False, True, False]` | PASS |
| 14 | 2 form | form for a technology the machine is not set up for -> 400 MACHINE_TECH_MISMATCH | `[400, 'MACHINE_TECH_MISMATCH']` | `[400, 'MACHINE_TECH_MISMATCH']` | PASS |
| 15 | 2 form | planner (no update) cannot create a criterion -> 403 | `403` | `403` | PASS |
| 16 | 2 form | a second active KERF criterion for the same band -> 409 CRITERION_EXISTS | `[409, 'CRITERION_EXISTS']` | `[409, 'CRITERION_EXISTS']` | PASS |
| 17 | 3 co | generate: 5 Cutting Orders (4 plasma + 1 gas), 9 tags | `[200, 5, 9]` | `[200, 5, 9]` | PASS |
| 18 | 3 co | reserve CO 117 with plate P1 | `[200, 'RESERVED']` | `[200, 'RESERVED']` | PASS |
| 19 | 3 co | reserve CO 118 with plate P2 | `[200, 'RESERVED']` | `[200, 'RESERVED']` | PASS |
| 20 | 3 co | reserve CO 119 with plate P3 | `[200, 'RESERVED']` | `[200, 'RESERVED']` | PASS |
| 21 | 3 co | reserve CO 120 with plate P4 | `[200, 'RESERVED']` | `[200, 'RESERVED']` | PASS |
| 22 | 3 co | reserve CO 121 with plate G1 | `[200, 'RESERVED']` | `[200, 'RESERVED']` | PASS |
| 23 | 3 co | machines of CO1 (plasma): machine_required, can_override false for the planner, PL1 BLOCK, PL2 OFF -> OK, PL3 WARN, PL5 WARN, PL4 not listed | `[True, False, 'PLASMA', {'CAPE-PL1': 'BLOCK', 'CAPE-PL2': 'OK', 'CAPE-PL3': 'WARN', 'CAPE-PL5': 'WARN'}]` | `[True, False, 'PLASMA', {'CAPE-PL1': 'BLOCK', 'CAPE-PL2': 'OK', 'CAPE-PL3': 'WARN', 'CAPE-PL5': 'WARN'}]` | PASS |
| 24 | 3 co | machines of CO1 as lead: can_override true | `True` | `True` | PASS |
| 25 | 3 co | machines of the gas CO: no machine required, no machine configured for GAS | `[False, 'GAS', []]` | `[False, 'GAS', []]` | PASS |
| 26 | 4 gate | issue without machine while an ENFORCE machine does PLASMA -> 400 MACHINE_REQUIRED | `[400, 'MACHINE_REQUIRED']` | `[400, 'MACHINE_REQUIRED']` | PASS |
| 27 | 4 gate | issue with an unconfigured machine -> 400 MACHINE_NOT_CONFIGURED | `[400, 'MACHINE_NOT_CONFIGURED']` | `[400, 'MACHINE_NOT_CONFIGURED']` | PASS |
| 28 | 4 gate | issue with PL1, no test on record -> 409 CAPABILITY_BLOCK, can_override false, reasons quick / weekly / monthly | `[409, 'CAPABILITY_BLOCK', False, ['MONTHLY_NEVER', 'NO_QUICK_TODAY', 'WEEKLY_NEVER']]` | `[409, 'CAPABILITY_BLOCK', False, ['MONTHLY_NEVER', 'NO_QUICK_TODAY', 'WEEKLY_NEVER']]` | PASS |
| 29 | 4 gate | blocked issue changed nothing: CO still RESERVED, no machine | `['RESERVED', None, False]` | `['RESERVED', None, False]` | PASS |
| 30 | 4 gate | viewer cannot issue (no part-production update) -> 403 | `403` | `403` | PASS |
| 31 | 5 photo | viewer cannot ask for an upload URL -> 403 | `403` | `403` | PASS |
| 32 | 5 photo | content type text/html refused -> 400 | `400` | `400` | PASS |
| 33 | 5 photo | presigned upload: key under capability/<yyyy>/<mm>/<uuid>.png, POST method | `[200, True, 'POST', True]` | `[200, True, 'POST', True]` | PASS |
| 34 | 5 photo | local-driver upload of the photo works | `True` | `True` | PASS |
| 35 | 5 input | photo key never uploaded -> 400 PHOTO_NOT_FOUND | `[400, 'PHOTO_NOT_FOUND']` | `[400, 'PHOTO_NOT_FOUND']` | PASS |
| 36 | 5 input | a key outside capability/ -> 400 BAD_PHOTO_KEY | `[400, 'BAD_PHOTO_KEY']` | `[400, 'BAD_PHOTO_KEY']` | PASS |
| 37 | 5 input | a key with .. -> 400 BAD_PHOTO_KEY | `[400, 'BAD_PHOTO_KEY']` | `[400, 'BAD_PHOTO_KEY']` | PASS |
| 38 | 5 input | viewer cannot record a test -> 403 | `403` | `403` | PASS |
| 39 | 5 input | test on an unconfigured machine -> 400 MACHINE_NOT_CONFIGURED | `[400, 'MACHINE_NOT_CONFIGURED']` | `[400, 'MACHINE_NOT_CONFIGURED']` | PASS |
| 40 | 5 input | test for a technology the machine does not do -> 400 MACHINE_TECH_MISMATCH | `[400, 'MACHINE_TECH_MISMATCH']` | `[400, 'MACHINE_TECH_MISMATCH']` | PASS |
| 41 | 5 input | missing SQUARENESS reading -> 400 MISSING_READINGS | `[400, 'MISSING_READINGS']` | `[400, 'MISSING_READINGS']` | PASS |
| 42 | 5 input | only 1 of 2 SIZE_DEV readings -> 400 MISSING_READINGS | `[400, 'MISSING_READINGS']` | `[400, 'MISSING_READINGS']` | PASS |
| 43 | 5 input | unknown metric -> 400 UNKNOWN_METRIC | `[400, 'UNKNOWN_METRIC']` | `[400, 'UNKNOWN_METRIC']` | PASS |
| 44 | 5 input | same metric + sample twice -> 400 DUPLICATE_READING | `[400, 'DUPLICATE_READING']` | `[400, 'DUPLICATE_READING']` | PASS |
| 45 | 5 input | thickness 600 mm -> 400 | `400` | `400` | PASS |
| 46 | 5 input | level DAILY -> 400 | `400` | `400` | PASS |
| 47 | 5 input | measured "abc" -> 400 | `400` | `400` | PASS |
| 48 | 5 input | every refused test left nothing behind | `0` | `0` | PASS |
| 49 | 6 fail | client sends result PASS but the readings fail -> server stores FAIL, QC PENDING (first quick of the week), not suspect | `[201, 'FAIL', 'FAIL', 'PENDING', None]` | `[201, 'FAIL', 'FAIL', 'PENDING', None]` | PASS |
| 50 | 6 fail | per-reading verdicts: SIZE#1 FAIL (|103-100|=3 > 2), SIZE#2 PASS, SQUARENESS PASS, KERF INFO | `{'KERF_MM#1': 'INFO', 'SIZE_DEV_MM#1': 'FAIL', 'SIZE_DEV_MM#2': 'PASS', 'SQUARENESS_MM#1': 'PASS'}` | `{'KERF_MM#1': 'INFO', 'SIZE_DEV_MM#1': 'FAIL', 'SIZE_DEV_MM#2': 'PASS', 'SQUARENESS_MM#1': 'PASS'}` | PASS |
| 51 | 6 fail | client-sent per-reading verdict not stored either (measured 3.0 stays FAIL); test code TP-xxxxxx, QR label url | `[True, True, True]` | `[True, True, True]` | PASS |
| 52 | 6 fail | PL1 decision: BLOCK with failed quick + latest FAIL + weekly/monthly never | `['BLOCK', ['LATEST_FAIL', 'MONTHLY_NEVER', 'NO_QUICK_TODAY', 'WEEKLY_NEVER'], 'FAIL', False]` | `['BLOCK', ['LATEST_FAIL', 'MONTHLY_NEVER', 'NO_QUICK_TODAY', 'WEEKLY_NEVER'], 'FAIL', False]` | PASS |
| 53 | 6 fail | issue still 409 CAPABILITY_BLOCK | `[409, 'CAPABILITY_BLOCK']` | `[409, 'CAPABILITY_BLOCK']` | PASS |
| 54 | 7 quick | passing quick: PASS, QC NONE (not the first of the week), no suspect | `[201, 'PASS', 'NONE', None]` | `[201, 'PASS', 'NONE', None]` | PASS |
| 55 | 7 quick | PL1: quick valid until today, but weekly / monthly never tested -> still BLOCK | `['BLOCK', ['MONTHLY_NEVER', 'WEEKLY_NEVER'], True, '2026-12-16']` | `['BLOCK', ['MONTHLY_NEVER', 'WEEKLY_NEVER'], True, '2026-12-16']` | PASS |
| 56 | 7 quick | issue with only a quick check -> 409 | `409` | `409` | PASS |
| 57 | 8 weekly | weekly with error 1.5 mm/m -> FAIL, reliable length 1.0/1.5*1000 = 666.7 mm, QC PENDING | `[201, 'FAIL', 666.7, 'PENDING']` | `[201, 'FAIL', 666.7, 'PENDING']` | PASS |
| 58 | 8 weekly | failed weekly is a LATEST_FAIL for WEEKLY | `True` | `True` | PASS |
| 59 | 8 weekly | weekly with error 0.2 mm/m -> PASS, reliable length 5000.0 mm, QC PENDING | `[201, 'PASS', 5000.0, 'PENDING']` | `[201, 'PASS', 5000, 'PENDING']` | PASS |
| 60 | 8 weekly | newer passing weekly clears LATEST_FAIL; weekly awaits QC (WARN QC_PENDING), monthly never (BLOCK) | `['BLOCK', [['MONTHLY_NEVER', 'BLOCK'], ['QC_PENDING', 'WARN']]]` | `['BLOCK', [['MONTHLY_NEVER', 'BLOCK'], ['QC_PENDING', 'WARN']]]` | PASS |
| 61 | 8 monthly | monthly with 11 of 12 readings -> 400 MISSING_READINGS | `[400, 'MISSING_READINGS']` | `[400, 'MISSING_READINGS']` | PASS |
| 62 | 8 monthly | monthly PASS, QC PENDING, 12 readings | `[201, 'PASS', 'PENDING', 12]` | `[201, 'PASS', 'PENDING', 12]` | PASS |
| 63 | 8 monthly | weekly + monthly recorded and waiting for QC -> WARN only (two QC_PENDING) | `['WARN', ['QC_PENDING', 'QC_PENDING']]` | `['WARN', ['QC_PENDING', 'QC_PENDING']]` | PASS |
| 64 | 9 consumable | viewer cannot report a consumable change -> 403 | `403` | `403` | PASS |
| 65 | 9 consumable | consumable-changed -> 200 with a maintenance log row | `[200, True]` | `[200, True]` | PASS |
| 66 | 9 consumable | maintenance_log row written; machine last_maintenance_at set | `['1', 't']` | `['1', 't']` | PASS |
| 67 | 9 consumable | today's quick no longer counts -> BLOCK NO_QUICK_TODAY (message names the consumable change) | `['BLOCK', True, False]` | `['BLOCK', True, False]` | PASS |
| 68 | 9 consumable | issue 409 again | `409` | `409` | PASS |
| 69 | 9 consumable | new quick after the change: PASS | `[201, 'PASS']` | `[201, 'PASS']` | PASS |
| 70 | 9 consumable | PL1 back to WARN (weekly / monthly waiting for QC) | `['WARN', True]` | `['WARN', True]` | PASS |
| 71 | 10 qc | planner (no update) cannot QC -> 403 | `403` | `403` | PASS |
| 72 | 10 qc | QC leaves out a reading -> 400 QC_READINGS_MISMATCH | `[400, 'QC_READINGS_MISMATCH']` | `[400, 'QC_READINGS_MISMATCH']` | PASS |
| 73 | 10 qc | QC adds a reading the operator never took -> 400 QC_READINGS_MISMATCH | `[400, 'QC_READINGS_MISMATCH']` | `[400, 'QC_READINGS_MISMATCH']` | PASS |
| 74 | 10 qc | weekly QC within 0.3 mm -> CONFIRMED, QC result PASS, 4 deltas | `[200, 'CONFIRMED', 'PASS', 4, True]` | `[200, 'CONFIRMED', 'PASS', 4, True]` | PASS |
| 75 | 10 qc | second QC of the same test -> 409 | `409` | `409` | PASS |
| 76 | 10 qc | monthly QC within 0.3 mm (nominal taken from the operator) -> CONFIRMED | `[200, 'CONFIRMED']` | `[200, 'CONFIRMED']` | PASS |
| 77 | 10 qc | PL1 decision OK: no reasons, quick today, weekly due +7 d, monthly due +30 d, reliable length 5000 | `['OK', [], True, '2026-12-23', '2027-01-15', 5000.0]` | `['OK', [], True, '2026-12-23', '2027-01-15', 5000]` | PASS |
| 78 | 11 issue | issue CO1 with PL1 -> 200 ISSUED, capability OK, not overridden | `[200, 'ISSUED', 'OK', 'ENFORCE', False, []]` | `[200, 'ISSUED', 'OK', 'ENFORCE', False, []]` | PASS |
| 79 | 11 issue | DB: machine PL1 stored, no 100% QC, no override | `[35, False, '', None]` | `[35, False, '', None]` | PASS |
| 80 | 11 issue | history has the machine_id change | `True` | `True` | PASS |
| 81 | 11 issue | qc100-done on an order without 100% QC -> 409 | `409` | `409` | PASS |
| 82 | 12 qc mismatch | QC re-measures the failing quick: SIZE#1 103.0 -> 100.2 (delta -2.8) -> MISMATCH, QC readings count (qc_result PASS, effective PASS) | `[200, 'MISMATCH', 'PASS', 'FAIL', 'PASS', -2.8]` | `[200, 'MISMATCH', 'PASS', 'FAIL', 'PASS', -2.8]` | PASS |
| 83 | 12 profile | profile PL1 PLASMA: status PASS, quick valid today, reliable length 5000, error 0.2 mm/m, band 12-20 with 3 quick tests (MISMATCH one uses QC readings), kerf mean 1.933 | `['PASS', True, 5000.0, 0.2, '12–20', 3, 1.933]` | `['PASS', True, 5000, 0.2, '12–20', 3, 1.933]` | PASS |
| 84 | 12 profile | board: PL1 PLASMA verdict OK | `OK` | `OK` | PASS |
| 85 | 13 void | cap_qc (no delete) cannot void -> 403 | `403` | `403` | PASS |
| 86 | 13 void | reason shorter than 5 characters -> 400 | `400` | `400` | PASS |
| 87 | 13 void | lead voids the post-consumable quick -> 200 voided | `[200, True]` | `[200, True]` | PASS |
| 88 | 13 void | void again -> 409 | `409` | `409` | PASS |
| 89 | 13 void | voiding an unknown test -> 404 | `404` | `404` | PASS |
| 90 | 13 void | QC on a void test -> 409 | `409` | `409` | PASS |
| 91 | 13 void | voided test drops out: the older quick (before the consumable change) does not count -> BLOCK NO_QUICK_TODAY | `['BLOCK', ['NO_QUICK_TODAY']]` | `['BLOCK', ['NO_QUICK_TODAY']]` | PASS |
| 92 | 13 override | issue CO2 with no machine -> 400 MACHINE_REQUIRED | `400` | `400` | PASS |
| 93 | 13 override | planner without reason -> 409 CAPABILITY_BLOCK, can_override false | `[409, 'CAPABILITY_BLOCK', False]` | `[409, 'CAPABILITY_BLOCK', False]` | PASS |
| 94 | 13 override | reason of 9 characters -> 400 | `400` | `400` | PASS |
| 95 | 13 override | planner (no machine-capability delete) with a valid reason -> 403 | `403` | `403` | PASS |
| 96 | 13 override | refused override changed nothing | `['RESERVED', None, False]` | `['RESERVED', None, False]` | PASS |
| 97 | 13 override | lead without reason -> 409 with can_override true | `[409, True]` | `[409, True]` | PASS |
| 98 | 13 override | lead + reason -> 200 ISSUED, capability BLOCK overridden | `[200, 'ISSUED', 'BLOCK', True]` | `[200, 'ISSUED', 'BLOCK', True]` | PASS |
| 99 | 13 override | DB: machine PL1, qc_100 true (not done), reason trimmed, override uid = lead | `[35, True, False, 'urgent job, shift lead agrees', 73]` | `[35, True, False, 'urgent job, shift lead agrees', 73]` | PASS |
| 100 | 13 override | history: capability_override + qc_100 + machine_id rows | `[True, True, True]` | `[True, True, True]` | PASS |
| 101 | 13 override | planner (no machine-capability update) cannot close the 100% QC -> 403 | `403` | `403` | PASS |
| 102 | 13 override | cap_qc closes the 100% QC -> 200, done flag set | `[200, True]` | `[200, True]` | PASS |
| 103 | 13 override | closing it twice -> 409 | `409` | `409` | PASS |
| 104 | 13 release | release of the overridden CO clears machine, override and 100% QC; plate back to AVAILABLE | `[200, 'DRAFT', None, False, '', None, 'AVAILABLE']` | `[200, 'DRAFT', None, False, '', None, 'AVAILABLE']` | PASS |
| 105 | 13 release | release of the clean CO1 clears the machine too | `[200, 'DRAFT', None]` | `[200, 'DRAFT', None]` | PASS |
| 106 | 14 plan | PLAN context never blocks: PL1 verdict WARN, the reason is downgraded | `['WARN', [['NO_QUICK_TODAY', 'WARN', True]]]` | `['WARN', [['NO_QUICK_TODAY', 'WARN', True]]]` | PASS |
| 107 | 14 plan | check without context defaults to PLAN | `['PLAN', 'WARN']` | `['PLAN', 'WARN']` | PASS |
| 108 | 14 warn | PL3 mode WARN, no test today: issue passes, verdict WARN, every BLOCK shown as downgraded WARN | `[200, 'ISSUED', 'WARN', 'WARN', False, ['MONTHLY_NEVER', 'NO_QUICK_TODAY', 'WEEKLY_NEVER'], True]` | `[200, 'ISSUED', 'WARN', 'WARN', False, ['MONTHLY_NEVER', 'NO_QUICK_TODAY', 'WEEKLY_NEVER'], True]` | PASS |
| 109 | 14 warn | DB: machine PL3, no 100% QC (a WARN is not an override) | `[37, False, '']` | `[37, False, '']` | PASS |
| 110 | 15 off | PL2 mode OFF: skipped, OK, no reasons | `['OK', True, []]` | `['OK', True, []]` | PASS |
| 111 | 15 off | issue with the OFF machine -> 200, verdict OK, mode OFF, no reasons | `[200, 'ISSUED', 'OK', 'OFF', []]` | `[200, 'ISSUED', 'OK', 'OFF', []]` | PASS |
| 112 | 15 off | DB: machine PL2 recorded | `36` | `36` | PASS |
| 113 | 15 limited | limits are inclusive: |dev| = 1.0 PASS, 1.5 LIMITED, squareness 1.12 (= limit) PASS -> result LIMITED | `[201, 'LIMITED', {'KERF_MM#1': 'INFO', 'SIZE_DEV_MM#1': 'PASS', 'SIZE_DEV_MM#2': 'LIMITED', 'SQUARENESS_MM#1': 'PASS'}]` | `[201, 'LIMITED', {'KERF_MM#1': 'INFO', 'SIZE_DEV_MM#1': 'PASS', 'SIZE_DEV_MM#2': 'LIMITED', 'SQUARENESS_MM#1': 'PASS'}]` | PASS |
| 114 | 16 gas | gas CO with a plasma machine -> 400 MACHINE_TECH_MISMATCH | `[400, 'MACHINE_TECH_MISMATCH']` | `[400, 'MACHINE_TECH_MISMATCH']` | PASS |
| 115 | 16 gas | gas CO with an unconfigured machine -> 400 MACHINE_NOT_CONFIGURED | `[400, 'MACHINE_NOT_CONFIGURED']` | `[400, 'MACHINE_NOT_CONFIGURED']` | PASS |
| 116 | 16 gas | gas CO without a machine: no ENFORCE machine for GAS -> issued as in P1, no capability block | `[200, 'ISSUED', None]` | `[200, 'ISSUED', None]` | PASS |
| 117 | 16 gas | DB: no machine stored | `None` | `None` | PASS |
| 118 | 17 suspect | quick with one value different from the last 3 days -> not suspect | `[201, None]` | `[201, None]` | PASS |
| 119 | 17 suspect | quick identical to each of the last 3 days -> suspect IDENTICAL_VALUES (still PASS) | `[201, 'IDENTICAL_VALUES', 'PASS']` | `[201, 'IDENTICAL_VALUES', 'PASS']` | PASS |
| 120 | 17 suspect | PL3 decision carries a SUSPECT warning on the quick level | `True` | `True` | PASS |
| 121 | 18 overdue | PL5 weekly 2 days overdue (inside the 2-day grace) -> WARN WEEKLY_DUE | `['WARN', ['WEEKLY_DUE'], 'WARN', 2, '2026-12-14', 'OK']` | `['WARN', ['WEEKLY_DUE'], 'WARN', 2, '2026-12-14', 'OK']` | PASS |
| 122 | 18 overdue | weekly 3 days overdue (past the grace) -> BLOCK WEEKLY_OVERDUE | `['BLOCK', ['WEEKLY_OVERDUE'], 3]` | `['BLOCK', ['WEEKLY_OVERDUE'], 3]` | PASS |
| 123 | 18 overdue | same machine in PLAN context -> WARN (downgraded) | `['WARN', True]` | `['WARN', True]` | PASS |
| 124 | 18 overdue | new weekly recorded, waiting for QC -> WARN QC_PENDING (no longer BLOCK) | `['WARN', ['QC_PENDING']]` | `['WARN', ['QC_PENDING']]` | PASS |
| 125 | 18 overdue | weekly QC-confirmed -> OK | `['OK', []]` | `['OK', []]` | PASS |
| 126 | 19 list | PL1 tests: 3 live (weekly fail, weekly pass, monthly), 6 with the void ones | `[3, 6]` | `[3, 6]` | PASS |
| 127 | 19 list | filter level=MONTHLY -> 1 | `1` | `1` | PASS |
| 128 | 19 list | detail of a void test: voided true, reason kept | `[True, 'readings typed on the wrong machine']` | `[True, 'readings typed on the wrong machine']` | PASS |
| 129 | 19 list | unknown test -> 404 | `404` | `404` | PASS |
| 130 | 20 viewer | viewer GETs all 200 | `[200, 200, 200, 200, 200, 200, 200, 200, 200]` | `[200, 200, 200, 200, 200, 200, 200, 200, 200]` | PASS |
| 131 | 20 viewer | viewer writes all 403 | `[403, 403, 403, 403, 403, 403, 403]` | `[403, 403, 403, 403, 403, 403, 403]` | PASS |
| 132 | 20 viewer | no token -> 401 | `401` | `401` | PASS |
| 133 | 20 viewer | viewer writes changed nothing (PL1 config still ENFORCE) | `ENFORCE` | `ENFORCE` | PASS |
| 134 | 21 teardown | every CAPE machine set back to OFF (no ENFORCE machine left for P1 / P2) | `0` | `0` | PASS |
