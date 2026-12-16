---
description: E2E test — Part Production P1 (Sprint 30): plate import, Cutting Orders reserve/override/issue/cut + remnants, QR labels, tag sort, kit status by erection sequence, shortage
---

# /test-part-production-p1 — Part Production P1 E2E

Runs the whole P1 flow over HTTP against a **local** backend and **local** Postgres:
import plates (.xlsx dry run → commit) → generate Cutting Orders → candidates → reserve
(plus a grade mismatch with override, a thickness mismatch, a double reservation) → issue →
cut with the planned remnant → labels → sort tags → kit status (first assembly by erection
sequence COMPLETE) → shortage → release / delete / withdraw. 61 checks, then an optional UI
smoke of the 6 pages in headless Chrome.

Files (all in `docs/test-scripts/part-production-p1/`):

| File | What |
|---|---|
| `seed-e2e.sql` | Re-runnable seed: users `admin`, `pp_viewer` (view only), project `PPE2E`, zones, BOM, PLATE upload `PPE2E-PLATE-1`. Removes the previous PPE2E run first. |
| `e2e_part_production_p1.py` | Python assertion script (requests + openpyxl), writes `/tmp/pp-e2e-results.json` |
| `ui-smoke.mjs` | Node 22 + Chrome DevTools protocol page check (no npm deps) |
| `part-production-p1-test-report-YYYY-MM-DD.md` | Filled reports |

**Never** point any of this at QA or production — the seed deletes rows.

## 1. Environment verification

```bash
export DATABASE_URL="postgresql://postgres@localhost:5433/bdt?host=/tmp"   # local Postgres 16 (or your docker DB)
psql "$DATABASE_URL" -Atc "select count(*) from information_schema.tables where table_name like 'pp\_%'"   # expect 4
python3 -c "import requests, openpyxl"                                    # both present
node -v                                                                   # >= 22 (global WebSocket) for the UI smoke
```

The 4 `pp_*` tables come from migration `20261217100000_part_production_p1`
(or `prisma db push` on a local scratch DB).

## 2. Test steps

1. **Seed**
   ```bash
   psql -h /tmp -p 5433 -U postgres -d bdt -v ON_ERROR_STOP=1 -f docs/test-scripts/part-production-p1/seed-e2e.sql
   ```
2. **Backend** (build once, then start; local secret only):
   ```bash
   cd backend && npx nest build
   DATABASE_URL="$DATABASE_URL" PORT=3000 NODE_ENV=development JWT_SECRET=local-e2e-only \
     FILE_STORAGE_DRIVER=local FILE_STORAGE_LOCAL_PATH=/tmp/pp-e2e-storage FRONTEND_BASE_URL=http://localhost:5173 \
     node dist/main > /tmp/pp-e2e-backend.log 2>&1 &
   ```
3. **API flow + assertions** (run from a neutral directory, `-I`):
   ```bash
   cd /tmp && python3 -I <repo>/docs/test-scripts/part-production-p1/e2e_part_production_p1.py --base http://localhost:3000/api/v1
   ```
   Expect `61/61 checks passed`. Exit code 1 on any FAIL.
4. **UI smoke (optional)** — needs the data from step 3:
   ```bash
   pnpm dev &                                                   # :5173, proxies /api → :3000
   google-chrome --headless=new --no-sandbox --remote-debugging-port=9222 --user-data-dir=/tmp/pp-chrome about:blank &
   python3 -c "import json; print(json.load(open('/tmp/pp-e2e-results.json'))['ids'])"   # co[0] = CUT order
   psql ... -Atc "select id from pp_part_tag where qty_sorted=2 limit 1"                   # a sorted tag
   node docs/test-scripts/part-production-p1/ui-smoke.mjs <co[0]> <tag_id> <project>
   ```
   Each page must load with its probe text, no API response ≥ 400, no console error.
   The kits check picks the project in the dropdown and expects B-200, B-100 and unmatched XX-9.
5. **Stop** what you started (backend, vite, chrome) by PID.

## 3. Python assertion script

The script is the file `e2e_part_production_p1.py` (kept as a file so it is diffable). Structure:

- `check(step, name, expected, actual)` appends to `results` and prints PASS/FAIL.
- Logs in as `admin` (everything) and `pp_viewer` (view only → 403 on import/reserve/sort).
- Builds the plate workbooks in memory with openpyxl (sheet `Plates`, template column names).
- Reads project / upload / zone ids from the DB with `psql -Atc` (override with `--psql`).
- Writes `{results, ids}` to `--out` (default `/tmp/pp-e2e-results.json`).

## 4. Report generation

Copy the latest report in `docs/test-scripts/part-production-p1/` to
`part-production-p1-test-report-<today>.md` and fill: date, commit (`git log -1 --oneline`),
the PASS/FAIL table (generate it from the JSON):

```bash
python3 -c "
import json; d=json.load(open('/tmp/pp-e2e-results.json'))
for i,r in enumerate(d['results'],1): print(f\"| {i} | {r['step']} | {r['check']} | \`{r['expected']}\` | \`{r['actual']}\` | {'PASS' if r['pass'] else 'FAIL'} |\")"
```

plus the UI smoke lines and the Jest / Vitest / tsc counts.

## 5. Expected values reference

Seed (project `PPE2E`): zone **Z1 erection 1** holds assembly **B-200** (P-1 ×2); zone **Z2 erection 2** holds
**B-100** (P-1 ×2, P-2 ×1). Erection order is the reverse of mark order on purpose. Profiles `PL12*…` (plate).
Upload `PPE2E-PLATE-1`: nesting **N1** SS400 12 × 1524 × 3048, count 1, parts P-1 nested 2 + P-2 nested 1,
planned remnant 1000 × 1524 ×1; nesting **N2** SS400 12 × 1524 × 6096, count 2, parts P-1 nested 1 + XX-9 nested 1
(XX-9 not in the BOM, project from order number `PPE2E-1`).
Plates file: SC-E2E-001 SS400 12×1524×3048 (fits N1), SC-E2E-002 SM490 12×1524×6096 (grade mismatch for N2),
SC-E2E-003 COIL_CUT SS400 9 mm (wrong thickness).

| Step | Expected |
|---|---|
| Bad file (row 3 no grade) | dry run `ok:false`, errors rows `[3]`; commit → 400; nothing written |
| Good file | dry run created 3, DB unchanged; commit created 3 / updated 0 / skipped 0; re-run dry run unchanged 3 |
| Weight | 12 × 1524 × 3048 × 7.85e-6 = **437.573** kg; location default `WH/Plate` |
| Generate | 3 COs (N1×1, N2×2), 6 tags; second run created 0 / existing 3; upload delete → 409 |
| Shortage before | 1524×3048: co 1 / available 1 / short 0 · 1524×6096: co 2 / available 0 / short 2 |
| Candidates CO1 | SC-E2E-001 (fits) then SC-E2E-002 (problem `grade`); 9 mm plate never listed |
| Reserve | CO1 ← 001 RESERVED; same plate on CO3 → 409; CO2 ← 002 without reason → 400 `code: FIT_MISMATCH`; with reason → RESERVED + `override_reason` history row; CO3 ← 003 (9 mm) → 400 **without** code even with a reason |
| Issue / cut | CO1 ISSUED, plate at `PP/Staging`; `planned_remnants` `[{1000,1524}]`; cut → CUT, already false, 1 remnant REMNANT/AVAILABLE/WH/Plate with parent, heat, mill cert, grade copied; plate CONSUMED; second cut already true, still 1 remnant |
| Labels CO1 | `[(P-1, tag 1, qty 2), (P-2, tag 2, qty 1)]`, QR `data:image/png`, URL ends `/part-production/tags/<id>` |
| Sort | RESERVED CO → 409; qty 3 > 2 → 400; viewer → 403; P-1 = 2 → changed true |
| Tag scan | can_sort true, kit matched, assemblies `[B-200, B-100]` (erection order) |
| Kits | **B-200 COMPLETE** (2/2/2); B-100 PARTIAL (demand 3, cut 1, sorted 0); counts COMPLETE 1 PARTIAL 1; unmatched XX-9 ×2 `NOT_IN_BOM`; zone Z2 filter → only B-100 with the same numbers |
| Kit detail B-100 | P-1: demand 2, cut 0, reserved 1 (CO2), waiting_plate 1 (CO3), not_nested 0; P-2: demand 1, cut 1, sorted 0 |
| Shortage after | only 1524×6096: co 1 / available 0 / short 1 (remnant 1000×1524 too small) |
| Release / delete / withdraw | CO2 → DRAFT, plate 002 AVAILABLE; delete CUT CO → 409; delete DRAFT CO3 ok, generate re-creates 1; withdraw/restore 003 → 200; no token → 401 |

## 6. Re-run notes

- The seed is re-runnable: it deletes the previous PPE2E plates (and remnant family), COs, tags,
  history rows (including those of COs deleted during a run), imports named `pp-e2e-%`, the upload
  and the BOM, then re-creates them. Ids change every run — the script reads them, never hard-codes them.
- Users `admin` and `pp_viewer` are kept between runs (password `BdtDev2026!`).
- A local DB with other plates is fine: candidate checks filter to `SC-E2E-*`, but the shortage
  numbers count **all** AVAILABLE plates of the same thickness — on a shared DB with other 12 mm
  SS400 plates ≥ 1524 × 6096, `available`/`short` in steps 3 and 9 will differ.
- The QR URL base is `FRONTEND_BASE_URL` (defaults to `http://localhost:5173`).
- Chrome may try to reach update hosts through the proxy; that warning is harmless.
