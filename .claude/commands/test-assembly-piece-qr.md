---
description: E2E test — Assembly Piece QR (Sprint 30, S30-ASMQR): one QR per physical assembly piece (mark/001), Kit-FIT issue/void hooks, labels, resolve, detail, manual generate/void, piece-scoped trace
---

# /test-assembly-piece-qr — Assembly Piece QR E2E

Runs over HTTP against a **local** backend and **local** Postgres. It reuses the P2 seed (project `PPE2EP2`, assembly H-1 x2 sets) and
drives plate import -> roles -> cut -> sort -> Kit-BU 2 sets -> BU done -> Kit-FIT x2 (pieces H-1/001, H-1/002) -> labels -> resolve -> detail ->
trace -> void + parallel re-issue (H-1/003, H-1/004) -> manual generate / void on a section-only assembly (SEC-1, inserted by the script) -> trace/heat.
Covers plan section 5 items 1-9 (44 checks). Then re-run the P2 skill to show it still passes.

Files (`docs/test-scripts/assembly-piece-qr/`): `e2e_assembly_piece_qr.py` (assertions, writes `/tmp/pp-e2e-asmqr-results.json`),
`assembly-piece-qr-test-report-YYYY-MM-DD.md` (filled reports). Seed = `docs/test-scripts/part-production-p2/seed-e2e-p2.sql` (it also deletes
`pp_assembly_piece` rows of PPE2EP2). **Never** point this at QA or production.

## 1. Environment verification

```bash
export DATABASE_URL="postgresql://postgres@localhost:5433/bdt?host=/tmp"; export DIRECT_URL="$DATABASE_URL"
psql "$DATABASE_URL" -Atc "select to_regclass('pp_assembly_piece')"                 # expect pp_assembly_piece
psql "$DATABASE_URL" -Atc "select mode, count(*) from mcap_machine group by 1"       # expect only OFF (else: update mcap_machine set mode='OFF' locally)
python3 -c "import requests, openpyxl"
```

## 2. Test steps

1. Seed: `psql -h /tmp -p 5433 -U postgres -d bdt -v ON_ERROR_STOP=1 -f docs/test-scripts/part-production-p2/seed-e2e-p2.sql`
2. Backend (build, start, remember the PID):
   ```bash
   cd backend && npx nest build
   DATABASE_URL="$DATABASE_URL" PORT=3100 NODE_ENV=development JWT_SECRET=local-e2e-only FILE_STORAGE_DRIVER=local \
     FILE_STORAGE_LOCAL_PATH=/tmp/pp-e2e-storage FRONTEND_BASE_URL=http://localhost:5173 node dist/main > /tmp/pp-e2e-asmqr-backend.log 2>&1 &
   echo $! > /tmp/pp-e2e-asmqr-backend.pid
   ```
3. Run: `cd /tmp && python3 -I <repo>/docs/test-scripts/assembly-piece-qr/e2e_assembly_piece_qr.py` — expect `44/44 checks passed`.
4. P2 still passes: re-seed, then `python3 -I <repo>/docs/test-scripts/part-production-p2/e2e_part_production_p2.py` — expect `142/142`.
5. Stop: `kill "$(cat /tmp/pp-e2e-asmqr-backend.pid)"`.

## 3. Python assertion script

`e2e_assembly_piece_qr.py` (a file, diffable). `check(step, name, expected, actual)` records PASS/FAIL; logs in **once** as admin;
ids come from `psql -Atc`. Concurrency: two parallel Kit-FIT issues, four parallel manual generates.

## 4. Report generation

Copy the latest report to `assembly-piece-qr-test-report-<today>.md`, fill date, commit, Jest / tsc counts and the table from the JSON:

```bash
python3 -c "
import json; d=json.load(open('/tmp/pp-e2e-asmqr-results.json'))
for i,r in enumerate(d['results'],1): print(f\"| {i} | {r['step']} | {r['check']} | \`{r['expected']}\` | \`{r['actual']}\` | {'PASS' if r['pass'] else 'FAIL'} |\")"
```

## 5. Expected values reference

| Plan item | Expected |
|---|---|
| 1 Kit-FIT x2 | codes `H-1/001`, `H-1/002`; distinct BU pieces (the two from Kit-BU); qty_total 2 remaining 0; 2 history rows null->ACTIVE; Kit-BU creates no piece |
| 2 labels | kit-issue detail `piece_labels` qr `data:image/png;base64,`; url `/part-production/assembly-pieces/scan?p=PPE2EP2&m=H-1&s=1`; 2 selectors -> 400; printed -> print_count 1 |
| 3 resolve | `project_code=ppe2ep2&mark=%20h-1%20&serial=1` -> same piece as `:id`; unknown serial / project 404 |
| 4 detail | Kit-FIT lines `{S-1/H-P2-W}`; BU chain `W-1/H-P2-W` + `F-1/H-P2-F1|F2`; BU piece ISSUED; precision PIECE |
| 5 trace | piece plates non-empty and a subset of assembly plates; kit issues = its FIT + its Kit-BU; unknown 404 |
| 6 void | voided_pieces `H-1/001`; piece VOID; BU piece IN_STOCK; VOID not in labels; re-issue (2 parallel) -> `/003` `/004` |
| 7 manual | kitted H-1 generate 409; count 0 400; over remaining 409; SEC-1 (qty 3, no parts) ok; manual void 200 then 409; kit piece manual void 409; next serial after void `/004`; manual pieces absent from heat / assembly graphs |
| 8 heat | trace/heat `H-P2-W` assembly_pieces: 001, 002 VOID; 003, 004 ACTIVE |
| 9 concurrency | 4 FIT serials unique; one ACTIVE piece per BU piece; 4 parallel generates vs remaining 3 -> `[201,201,201,409]` |

## 6. Re-run notes

- Re-seed before every run (the script consumes the data); the seed removes pieces, history (`PP_ASM_PIECE`) and SEC-1 (it lives in the PPE2EP2 dispatch).
- Login throttle ~5/min: this script logs in once; wait about a minute between runs and before the P2 script (3 logins).
- All `mcap_machine` modes must be OFF. Serials are never reused, so numbers depend on a fresh seed (ids differ, codes do not).
- The QR base is `FRONTEND_BASE_URL` (default `http://localhost:5173`). Uses the P2 project, so run P2 and this skill one after the other with a re-seed in between.
