---
description: E2E test — Capacity Planning R1 (Sprint 31): CAP-* rates, scenario with prefilled capacity, sales-plan import (dry-run + commit), demand / load / totals against the 2027 expected values, auto-suggest S1 + S2, compare, approve (snapshot, supersede, read-only 409), permissions and money-field stripping, bad files, change log
---

# /test-capacity-planning — Capacity Planning E2E

Runs the capacity planning flow over HTTP against a **local** backend and **local** Postgres, with the real sales workbook
("Sale plan 2027 - REV1.xlsx", sheet `รายได้ 2027`) passed as `--sales-file` (it holds customer names and values: it is not in
the repo, plan Q13). Plan: `capacity-planning/dev-plan-v1.md` §4, §5, §7.2. 100 checks.

Files (all in `docs/test-scripts/capacity-planning/`):

| File | What |
|---|---|
| `seed-e2e-capacity.sql` | Re-runnable: users `cpl_planner` (view/create/update + `costs:view`), `cpl_lead` (all incl. delete = approve), `cpl_viewer` (view only, no `costs:view`), `cpl_none` (no grant); removes every scenario of plant `TST` and its change log |
| `cap-rates-2027-v0.1.xlsx` | The 34 CAP-* rates as a "Rate register" workbook (for `POST /costs/rates/import` on a shared DB, then approve in the Rates panel) |
| `e2e_capacity_planning.py` | Python assertion script (requests); writes `/tmp/cpl-e2e-results.json` |
| `capacity-planning-test-report-template.md` / `-YYYY-MM-DD.md` | Report template / filled reports |

**Never** point any of this at QA or production — the seed deletes rows and step 11 changes a rate value for a moment.

## 1. Environment verification

```bash
export DATABASE_URL="postgresql://bdt:bdt@localhost:5432/bdt_cap"; export DIRECT_URL="$DATABASE_URL"   # LOCAL Postgres 16
psql "$DATABASE_URL" -Atc "select count(*) from cap_stage"                                            # expect 5 (migration 20261220100000)
psql "$DATABASE_URL" -Atc "select count(*) from cost_rate where rate_code like 'CAP-%' and status='APPROVED'"   # expect 34
python3 -c "import requests"
ls "<path to>/sale-plan-2027-rev1.xlsx"
```

No CAP-* rates yet → `cd backend && pnpm seed:capacity-rates --approve` (local only; without `--approve` it inserts DRAFTs).
Scratch DB without the migration history: `npx prisma db push` (schema of `dev`) then
`psql -f backend/prisma/migrations/20261220100000_capacity_planning/migration.sql` (the full migration chain does not replay on an empty DB).

## 2. Test steps

1. **Seed** `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/test-scripts/capacity-planning/seed-e2e-capacity.sql`
2. **Backend** (build once, local secret, remember the PID):
   ```bash
   cd backend && npx nest build
   DATABASE_URL="$DATABASE_URL" DIRECT_URL="$DATABASE_URL" PORT=3100 NODE_ENV=development JWT_SECRET=local-e2e-only \
     FILE_STORAGE_DRIVER=local FILE_STORAGE_LOCAL_PATH=/tmp/cpl-storage node dist/main > /tmp/cpl-backend.log 2>&1 &
   echo $! > /tmp/cpl-backend.pid
   ```
3. **API flow + assertions** (neutral directory, `-I`):
   ```bash
   cd /tmp && python3 -I <repo>/docs/test-scripts/capacity-planning/e2e_capacity_planning.py \
     --sales-file <path>/sale-plan-2027-rev1.xlsx --base http://localhost:3100/api/v1 --psql "psql $DATABASE_URL -Atc"
   ```
   Expect `100/100 checks passed`; exit code 1 on any FAIL. Steps inside the script:
   params → S1 (`prefill_capacity`) → dry-run import (nothing written) → import → Hirose `BU-only` → demand / totals / load →
   auto-suggest dry-run then apply → copy S2, PUT capacity 2 shifts + fit-up DIRECT 130 (a row without `source_ref` → 400) →
   auto-suggest S2 → compare → approve S1 (planner 403, lead 200) → 11 writes on the APPROVED S1 → 409 → approve S2 (S1 SUPERSEDED,
   one APPROVED in the DB) → CAP-THBT-PEB value changed: APPROVED S2 unchanged, a DRAFT copy S3 moves (value restored) → S3: KIT_OUT preset,
   foreign line 404, manual line (no note 400, note 201), re-import keeps MANUAL line and preset, delete S3 → 401 / 403 / money fields
   → bad files (.txt, garbage, unknown sheet, no file → 400) → history.
4. **Jest** `cd backend && npx jest src/modules/capacity-planning` (unit: calc, auto-suggest, parser incl. the real workbook when
   `CAP_SALES_FILE` or the default path exists, rates, money helper, service rules, controller metadata).
5. **Stop** what you started: `kill "$(cat /tmp/cpl-backend.pid)"`; re-run the seed to remove the `TST` scenarios.

## 3. Python assertion script

`e2e_capacity_planning.py` (a file, so it is diffable): `check(step, name, expected, actual, tol=None)` appends to `results`, prints
PASS/FAIL (numeric checks with a tolerance), writes the JSON in a `finally`, exits 1 on any FAIL. Four logins (planner, lead, viewer, none).
Reads the DB only for the one-APPROVED count and to change / restore the CAP-THBT-PEB value (`--psql`).

## 4. Report generation

Copy `capacity-planning-test-report-template.md` to `capacity-planning-test-report-<today>.md` and fill: date, commit
(`git log -1 --oneline`), environment, the PASS/FAIL table generated from the JSON:

```bash
python3 -c "
import json; d=json.load(open('/tmp/cpl-e2e-results.json'))
for i,r in enumerate(d['results'],1): print(f\"| {i} | {r['step']} | {r['check']} | \`{r['expected']}\`{' ±'+str(r['tol']) if r['tol'] is not None else ''} | \`{r['actual']}\` | {'PASS' if r['pass'] else 'FAIL'} |\")"
```

plus the Jest / tsc counts.

## 5. Expected values reference (2027, offset 1, rates of plan §3.7)

| Check | Expected | Tolerance |
|---|---|---|
| Lines parsed | 17 (13 FIRM, 4 TARGET) | exact |
| Total tons_plan / FIRM | 14,099.81 / 8,626.00 | ±0.05 |
| Line 1 / line 2 tons_plan (FILE_RATIO) | 1,190.00 / 161.00 | ±0.01 |
| Lines 14–17 tons_plan (THB/t) | 805.27 / 1,073.69 / 2,612.53 / 982.31 | ±0.01 |
| Hirose after `stage_profile = BU-only` | 5,000 t, no fit-up load | exact |
| Year load PLATE / PIPE / BU / FIT | 12,015.85 / 308.00 / 10,195.88 / 9,099.81 | ±0.05 |
| Capacity 1 shift t/year | 2,630.78 / 1,242.65 / 1,331.56 / 1,300.00 | ±0.05 |
| Capacity 1 shift t/month | 219.23 / 103.55 / 110.96 / 108.33 | ±0.01 |
| Hours per month, 1 shift | 197.08 | ±0.005 |
| Overloaded months before auto-suggest | 12 / 0 / 12 / 12 | exact |

Monthly load `2026-12` … `2027-11` (±0.1):

| Stage | Dec | Jan | Feb | Mar | Apr | May | Jun | Jul | Aug | Sep | Oct | Nov |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| PLATE_CUT | 587.2 | 655.5 | 1215.8 | 990.1 | 1016.4 | 1124.3 | 1253.8 | 979.5 | 862.6 | 1143.0 | 1143.0 | 1044.7 |
| PIPE_CUT | 0.0 | 53.5 | 84.3 | 66.5 | 12.9 | 12.9 | 12.9 | 12.9 | 12.9 | 12.9 | 12.9 | 12.9 |
| BUILD_UP | 440.4 | 480.1 | 1018.8 | 853.3 | 884.5 | 965.4 | 1062.6 | 856.8 | 769.2 | 979.5 | 979.5 | 905.7 |
| FIT_WELD | 734.0 | 876.7 | 985.2 | 683.9 | 659.3 | 794.2 | 956.2 | 613.2 | 467.1 | 817.6 | 817.6 | 694.7 |

Auto-suggest, all stages, no manual rows (in-house / outsourced t, ±0.1; same for `GP_DESC` and `THBT_DESC`):

| Scenario | PLATE_CUT | PIPE_CUT | BUILD_UP | FIT_WELD |
|---|---|---|---|---|
| S1: 1 shift | 2,630.8 / 9,385.1 | 308.0 / 0.0 | 1,331.6 / 8,864.3 | 1,300.0 / 7,799.8 |
| S2: 2 shifts on plate, pipe, BU; fit-up DIRECT 130 t/month | 5,261.6 / 6,754.3 | 308.0 / 0.0 | 2,663.1 / 7,532.8 | 1,560.0 / 7,539.8 |

S1 `GP_DESC` fit-up in-house of the first three lines (Formosa, WH 40x100, SRT): 170.0 / 63.0 / 151.1. After auto-suggest 0 overloaded
months on every stage. Compare S1 → S2: fit-up in-house +260.0, outsourced −260.0.

Rules checked: every write on APPROVED / SUPERSEDED / ARCHIVED → 409; ids of another scenario → 404; approve needs `delete`;
one APPROVED per plant-year (DB partial unique index); APPROVED is computed with its snapshot rates; viewer without `costs:view` gets no
`gp_pct` / `value_mb_*` / `monthly_revenue` / `thb_per_ton` and THB/t rate values are null.

## 6. Re-run notes

- The seed is re-runnable: it deletes every `TST` scenario (cascade: lines, capacity, decisions) and its `CAP_*` change-log rows. The
  BIF plant is never touched. Scenario ids change every run; versions restart at 1 after the seed.
- Without re-seeding, a second run starts at version 4+ and the `S1 version` check fails — always seed first.
- Users `cpl_*` are kept (password `BdtDev2026!`); their grants are reset by the seed.
- Step 11 sets `CAP-THBT-PEB` v1 to 50,000 and restores 76,554 in a `finally`; the seed also restores it if a run died in between.
- The login route is throttled (~5 per minute) and the script logs in 4 times — wait a minute between consecutive runs.
- The CAP-* rates must be effective on `rate_as_of` (the script uses 2026-12-20; the seed script's rates start 2026-12-01).
- A Dec 2027 column with 0 load and `tail_month_incomplete: true` is expected (January 2028 revenue is not in the file, plan Q7).
