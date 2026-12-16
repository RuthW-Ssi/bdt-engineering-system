# Assembly Piece QR — E2E test report 2026-12-16

- Branch `dev-t-assembly-piece-qr` (WP1 6bd7e06, WP2 e3c7af0, WP3 98388af). Local backend (port 3100, `node dist/main`) + local Postgres 16; no remote DB.
- Skill: `/test-assembly-piece-qr` — plan section 5 items 1-9. mcap_machine modes: all OFF.
- Result: **44/44 checks passed** (first run 43/44: my expectation of BU piece status after Kit-FIT was wrong, ISSUED not IN_STOCK; no backend bug).
- Re-run safe: second run after re-seed passed 44/44. P2 skill re-run: **142/142**.
- Jest `src/modules/part-production`: 23 suites / 294 tests passed. `tsc --noEmit` (backend): clean.
- Seed change: `seed-e2e-p2.sql` now also deletes `pp_assembly_piece` rows and `PP_ASM_PIECE` history of PPE2EP2 (otherwise Restrict FKs block re-seeding after any Kit-FIT issue).

| # | Step | Check | Expected | Actual | Result |
|---|---|---|---|---|---|
| 1 | 0 setup | import 3 plates | `[True, 3]` | `[True, 3]` | PASS |
| 2 | 0 setup | accept role suggestions | `200` | `200` | PASS |
| 3 | 0 setup | BU kit READY with 2 sets | `['READY', 2]` | `['READY', 2]` | PASS |
| 4 | 0 setup | Kit-BU 2 sets -> 2 BU pieces IN_STOCK; FIT kit READY 2 | `[2, ['READY', 2]]` | `[2, ['READY', 2]]` | PASS |
| 5 | 0 setup | Kit-BU issue creates no assembly piece | `0` | `0` | PASS |
| 6 | 1 fit x2 | two Kit-FIT issues -> codes H-1/001 and H-1/002, serials 1, 2 | `[['H-1/001', 'H-1/002'], [1, 2]]` | `[['H-1/001', 'H-1/002'], [1, 2]]` | PASS |
| 7 | 1 fit x2 | pieces linked to distinct BU pieces (the two from Kit-BU) | `[2, [31, 32]]` | `[2, [31, 32]]` | PASS |
| 8 | 1 fit x2 | list by assembly: 2 ACTIVE, qty_total 2, remaining 0, over_qty 0 | `[2, 2, 0, 0]` | `[2, 2, 0, 0]` | PASS |
| 9 | 1 fit x2 | history PP_ASM_PIECE null->ACTIVE for both | `2` | `2` | PASS |
| 10 | 2 labels | kit-issue detail: 1 piece_label, qr is a PNG data URL | `[1, True]` | `[1, True]` | PASS |
| 11 | 2 labels | label url carries p, m, s | `[{'p': ['PPE2EP2'], 'm': ['H-1'], 's': ['1']}, '/part-production/assembly-pieces/scan']` | `[{'p': ['PPE2EP2'], 'm': ['H-1'], 's': ['1']}, '/part-production/assembly-pieces/scan']` | PASS |
| 12 | 2 labels | label code / zone / qty_total / piece_id | `['H-1/001', 'Z1', 2, 11]` | `['H-1/001', 'Z1', 2, 11]` | PASS |
| 13 | 2 labels | labels?kit_issue_id agrees; two selectors -> 400 | `[[11], 400]` | `[[11], 400]` | PASS |
| 14 | 2 labels | printed -> print_count 1 | `[200, 1]` | `[200, 1]` | PASS |
| 15 | 3 resolve | resolve (project case-insensitive, mark trimmed/upper-cased) returns the same piece as :id | `[200, 11, 'H-1/001']` | `[200, 11, 'H-1/001']` | PASS |
| 16 | 3 resolve | resolve equals detail by id | `11` | `11` | PASS |
| 17 | 3 resolve | unknown serial 404, unknown project 404 | `[404, 404]` | `[404, 404]` | PASS |
| 18 | 4 detail | Kit-FIT lines: stiffener S-1 heat (remnant of the web plate) H-P2-W | `{('S-1', 'H-P2-W')}` | `{('S-1', 'H-P2-W')}` | PASS |
| 19 | 4 detail | BU chain (Kit-BU lines): W-1 H-P2-W + F-1 flange heats | `["{('W-1', 'H-P2-W')}", True]` | `["{('W-1', 'H-P2-W')}", True]` | PASS |
| 20 | 4 detail | detail: bu_piece id + ISSUED by Kit-FIT, kit_issue code, trace_precision PIECE, bom active, project | `[31, 'ISSUED', 'KI-000056', 'PIECE', True, 'PPE2EP2']` | `[31, 'ISSUED', 'KI-000056', 'PIECE', True, 'PPE2EP2']` | PASS |
| 21 | 5 trace | piece plates are a non-empty subset of assembly plates | `[True, True]` | `[True, True]` | PASS |
| 22 | 5 trace | piece scope: Kit-FIT issue + Kit-BU issue only, its BU piece only, trace_precision PIECE | `['{56, 55}', [31], 'PIECE']` | `['{56, 55}', [31], 'PIECE']` | PASS |
| 23 | 5 trace | assembly graph lists both pieces; unknown piece -> 404 | `['{11, 12}', 404]` | `['{11, 12}', 404]` | PASS |
| 24 | 6 void | void Kit-FIT 1: voided_pieces lists /001; piece VOID; BU piece back IN_STOCK | `[[['H-1/001', 0]], 'VOID', 'IN_STOCK']` | `[[['H-1/001', 0]], 'VOID', 'IN_STOCK']` | PASS |
| 25 | 6 void | void Kit-FIT 2 too: both pieces VOID, both BU pieces IN_STOCK | `[['VOID', 'VOID'], ['IN_STOCK', 'IN_STOCK']]` | `[['VOID', 'VOID'], ['IN_STOCK', 'IN_STOCK']]` | PASS |
| 26 | 6 void | VOID labels are not printed (ACTIVE only) | `[]` | `[]` | PASS |
| 27 | 6 void | re-issue continues after the voided serials: /003 /004 (never reused) | `[['201', '201'], ['H-1/003', 'H-1/004']]` | `[['201', '201'], ['H-1/003', 'H-1/004']]` | PASS |
| 28 | 9 concurrency | two parallel Kit-FIT issues: no duplicate (project, mark, serial); serials 1-4 each once | `['4', '4', 1, 4]` | `['4', '4', 1, 4]` | PASS |
| 29 | 9 concurrency | one ACTIVE piece per BU piece (partial unique index) after re-issue | `['2', '2']` | `['2', '2']` | PASS |
| 30 | 7 manual | generate for a kitted assembly (Kit-FIT ISSUED) -> 409 | `409` | `409` | PASS |
| 31 | 7 manual | generate count 0 -> 400 | `400` | `400` | PASS |
| 32 | 7 manual | section-only assembly Kit-FIT is NA (not in kits list: no plate parts) -> generate over remaining (count 4 of 3) -> 409 | `409` | `409` | PASS |
| 33 | 9 concurrency | four parallel manual generates (count 1) vs remaining 3: [201,201,201,409] | `[201, 201, 201, 409]` | `[201, 201, 201, 409]` | PASS |
| 34 | 9 concurrency | manual serials 1,2,3 each once, codes SEC-1/00n, all manual (kit_issue_id null) | `[[1, 2, 3], ['SEC-1/001', 'SEC-1/002', 'SEC-1/003'], [None, None, None]]` | `[[1, 2, 3], ['SEC-1/001', 'SEC-1/002', 'SEC-1/003'], [None, None, None]]` | PASS |
| 35 | 7 manual | section-only list summary: qty_total 3, active 3, remaining 0 | `[3, 3, 0]` | `[3, 3, 0]` | PASS |
| 36 | 7 manual | generate again -> 409 (nothing remaining) | `409` | `409` | PASS |
| 37 | 7 manual | manual void -> 200 VOID; second void -> 409 | `[200, 'VOID', 409]` | `[200, 'VOID', 409]` | PASS |
| 38 | 7 manual | void without a 5-char reason -> 400 | `400` | `400` | PASS |
| 39 | 7 manual | kit-linked piece cannot be voided manually -> 409 | `409` | `409` | PASS |
| 40 | 7 manual | after a void: generate continues at /004 (serial never reused), 1 piece | `[201, ['SEC-1/004']]` | `[201, ['SEC-1/004']]` | PASS |
| 41 | 7 manual | manual piece detail: no kit issue / BU piece, manual true, PIECE precision | `[None, None, True]` | `[None, None, True]` | PASS |
| 42 | 7 manual | manual pieces never appear in the heat / assembly graphs | `[[], False]` | `[[], False]` | PASS |
| 43 | 8 heat | trace/heat H-P2-W includes assembly_pieces: /001 /002 VOID (kept), /003 /004 ACTIVE | `{'H-1/001': 'VOID', 'H-1/002': 'VOID', 'H-1/003': 'ACTIVE', 'H-1/004': 'ACTIVE'}` | `{'H-1/001': 'VOID', 'H-1/002': 'VOID', 'H-1/003': 'ACTIVE', 'H-1/004': 'ACTIVE'}` | PASS |
| 44 | 8 heat | piece row fields: kit_issue_id, bu_piece_id, zone_id, assembly_mark | `[True, 'H-1', 42]` | `[True, 'H-1', 42]` | PASS |
