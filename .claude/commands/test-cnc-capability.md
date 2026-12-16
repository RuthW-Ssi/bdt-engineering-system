---
description: E2E test — CNC capability check (Sprint 30): machine config, criteria form, photo upload, QUICK / WEEKLY / MONTHLY tests with server-side verdicts, QC confirm / mismatch, consumable change, void, Cutting Order issue gate (MACHINE_REQUIRED, CAPABILITY_BLOCK, override + 100% QC), modes OFF / WARN / ENFORCE
---

# /test-cnc-capability — CNC capability check E2E

Runs the whole capability flow over HTTP against a **local** backend and **local** Postgres:
machine config (ENFORCE / OFF / WARN) → criteria + test form → Cutting Orders reserved → issue without a machine (400 `MACHINE_REQUIRED`) →
issue with a machine and no test (409 `CAPABILITY_BLOCK`) → photo upload (local storage driver) → test input errors (missing / unknown / duplicate
readings, bad photo key) → failing QUICK (client-sent `result` ignored, server stores FAIL) → passing QUICK → WEEKLY fail then pass (reliable length) →
MONTHLY → consumable change (maintenance log, quick no longer counts) → QC confirm / reject / mismatch → issue OK → void a test → override
(403 without `machine-capability:delete`, 200 with reason → `qc_100`) → `qc100-done` → release clears → mode WARN downgrades → mode OFF skips →
tech mismatch / unconfigured machine → identical-values suspect → overdue weekly (WARN grace, BLOCK, PLAN downgrade, QC pending) → viewer 403.
145 checks. Then re-run the P2 and P1 e2e to show they still pass.

Files (all in `docs/test-scripts/cnc-capability/`):

| File | What |
|---|---|
| `seed-e2e-cap.sql` | Re-runnable seed: users `cap_planner`, `cap_qc`, `cap_lead`, `cap_viewer` (+ `admin` if missing); machines `CAPE-PL1..PL5` (PL3 with 3 days of identical quick readings, PL5 with quick / weekly / monthly history); project `PPCAPE2E` with a plasma nesting (4 plates) + a gas nesting (1 plate) and 5 AVAILABLE plates. Removes the previous run first. |
| `e2e_cnc_capability.py` | Python assertion script (requests), writes `/tmp/cap-e2e-results.json`; at the end sets all CAPE machines back to OFF |
| `cnc-capability-test-report-YYYY-MM-DD.md` | Filled reports |

**Never** point any of this at QA or production — the seed deletes rows and the script writes tests.

## 1. Environment verification

```bash
export DATABASE_URL="postgresql://postgres@localhost:5433/bdt?host=/tmp"   # local Postgres 16
export DIRECT_URL="$DATABASE_URL"
psql "$DATABASE_URL" -Atc "select count(*) from information_schema.tables where table_name like 'mcap\_%'"   # expect 4
psql "$DATABASE_URL" -Atc "select count(*) from mcap_criterion where active"                                  # expect >= 24 (seeded by the migration)
psql "$DATABASE_URL" -Atc "select count(*) from mcap_machine where mode <> 'OFF'"                             # expect 0 (an ENFORCE machine breaks P1 / P2 e2e)
python3 -c "import requests"
```

Tables + criteria come from migration `20261219100000_cnc_capability_check` (or `prisma db push` + that migration's INSERT on a scratch DB).

## 2. Test steps

1. **Seed**
   ```bash
   psql -h /tmp -p 5433 -U postgres -d bdt -v ON_ERROR_STOP=1 -f docs/test-scripts/cnc-capability/seed-e2e-cap.sql
   ```
2. **Backend** (build once; local secret; **local storage driver**; remember the PID):
   ```bash
   cd backend && npx nest build
   DATABASE_URL="$DATABASE_URL" PORT=3100 NODE_ENV=development JWT_SECRET=local-e2e-only \
     FILE_STORAGE_DRIVER=local FILE_STORAGE_LOCAL_PATH=/tmp/cap-e2e-storage API_PUBLIC_URL=http://localhost:3100 FRONTEND_BASE_URL=http://localhost:5173 \
     node dist/main > /tmp/cap-e2e-backend.log 2>&1 &
   echo $! > /tmp/cap-e2e-backend.pid
   ```
3. **API flow + assertions** (neutral directory, `-I`):
   ```bash
   cd /tmp && python3 -I <repo>/docs/test-scripts/cnc-capability/e2e_cnc_capability.py --base http://localhost:3100/api/v1
   ```
   Expect `145/145 checks passed`. Exit code 1 on any FAIL.
4. **P2 and P1 still pass** (wait 60 s between runs — login throttle), re-seeding each first:
   ```bash
   psql -h /tmp -p 5433 -U postgres -d bdt -v ON_ERROR_STOP=1 -f docs/test-scripts/part-production-p2/seed-e2e-p2.sql
   cd /tmp && python3 -I <repo>/docs/test-scripts/part-production-p2/e2e_part_production_p2.py --base http://localhost:3100/api/v1   # 133/133
   psql -h /tmp -p 5433 -U postgres -d bdt -v ON_ERROR_STOP=1 -f docs/test-scripts/part-production-p1/seed-e2e.sql
   cd /tmp && python3 -I <repo>/docs/test-scripts/part-production-p1/e2e_part_production_p1.py --base http://localhost:3100/api/v1   # 61/61
   ```
5. **Stop** what you started, by PID: `kill "$(cat /tmp/cap-e2e-backend.pid)"`.

## 3. Python assertion script

`e2e_cnc_capability.py` (kept as a file so it is diffable):

- `check(step, name, expected, actual)` appends to `results` and prints PASS/FAIL.
- Logs in as `cap_planner` (records tests, issues COs; no QC, no delete), `cap_qc` (QC re-measure, config; no delete), `cap_lead` (void + override; generates / reserves COs), `cap_viewer` (view only).
- Photos: `POST /machine-capability/photos/presigned-upload` → POST the bytes to the returned local-driver URL (host rewritten to `--base`).
- Reads machine / upload / plate / CO ids and CO columns (`machine_id`, `qc_100`, override reason / uid, `qc_100_done_at`) and `cutting_plan_change` rows with `psql -Atc` (override with `--psql`).
- Decisions are read with `GET /machine-capability/check?...&context=RELEASE` (the same `decide()` the issue gate uses).
- PL5's weekly test is aged by one day through SQL to move it past the 2-day grace.
- Ends by setting every `CAPE-%` machine config to OFF (check 21).

## 4. Report generation

Copy the latest report in `docs/test-scripts/cnc-capability/` to `cnc-capability-test-report-<today>.md` and fill: date, commit (`git log -1 --oneline`),
the PASS/FAIL table (generate it from the JSON):

```bash
python3 -c "
import json; d=json.load(open('/tmp/cap-e2e-results.json'))
for i,r in enumerate(d['results'],1): print(f\"| {i} | {r['step']} | {r['check']} | \`{r['expected']}\` | \`{r['actual']}\` | {'PASS' if r['pass'] else 'FAIL'} |\")"
```

plus the P2 / P1 re-run counts and any Jest / tsc counts.

## 5. Expected values reference

Rules (plan §3): QUICK valid only for its Bangkok shift day and only if tested after the last consumable change; WEEKLY due +7 days, MONTHLY +30,
grace 2 days (overdue ≤ 2 = WARN `*_DUE`, > 2 = BLOCK `*_OVERDUE`, never tested = BLOCK `*_NEVER`); WEEKLY / MONTHLY count once QC re-measured (≤ 0.3 mm = CONFIRMED, else
MISMATCH → the worse of operator and QC verdict counts — QC only downgrades); a periodic test waiting for QC never changes the severity, it adds WARN `QC_PENDING`; FAIL stands until a newer PASS / LIMITED of the same level; PLAN context and mode WARN turn BLOCK into WARN (`downgraded`);
mode OFF skips. Criteria at 16 mm: SIZE_DEV_MM `|measured − nominal|` pass ≤ 1.0 / limited ≤ 2.0 (2 readings), SQUARENESS_MM pass ≤ 1.12 / limited ≤ 1.76, KERF_MM recorded only,
weekly ERR_PER_M_MM pass ≤ 0.5 / limited ≤ 1.0 (reliable length = 1.0 mm ÷ error × 1000), monthly 4 readings of SIZE_DEV / SQUARENESS / SURFACE_OK.

| Step | Expected |
|---|---|
| Config | planner PUT → 403; mode `FOO` → 400; ENFORCE without technology → 400 `NO_TECHNOLOGY`; unknown machine 404; board shows modes |
| Form | QUICK PLASMA 16 mm: SQUARENESS 1.12 / 1.76, SIZE needs nominal, KERF not judged, no verdict input; other technology → 400 `MACHINE_TECH_MISMATCH`; second KERF criterion → 409 `CRITERION_EXISTS` |
| CO capability plan | DRAFT detail `capability_plan` PLAN: PLASMA 4 machines, 2 ready (PL2 OFF, PL5), no BLOCK severity, no `can_override`; reserve response ready flags PL1/PL3 false, PL2/PL5 true; gas 0/0; list `capability_by_technology` PLASMA 2/4, GAS 0/0, rows `capability_technology` |
| Gate, no tests | no machine → 400 `MACHINE_REQUIRED`; PL4 → 400 `MACHINE_NOT_CONFIGURED`; PL1 → 409 `CAPABILITY_BLOCK` reasons `MONTHLY_NEVER, NO_QUICK_TODAY, WEEKLY_NEVER`, `can_override` false |
| Photo | key `capability/<yyyy>/<mm>/<uuid>.<ext>`; never-uploaded key → 400 `PHOTO_NOT_FOUND`; 0-byte upload → 400 `PHOTO_EMPTY`; same photo on a 2nd test → 409 `PHOTO_REUSED`; foreign prefix / `..` → 400 `BAD_PHOTO_KEY` |
| Input errors | missing → `MISSING_READINGS`, unknown metric → `UNKNOWN_METRIC`, repeat → `DUPLICATE_READING`, 600 mm / level DAILY / `"abc"` → 400; nothing stored |
| Failing QUICK | body `result: PASS` ignored → `FAIL`, QC `PENDING`; SIZE#1 FAIL (3.0 > 2), SIZE#2 PASS, KERF INFO; decision BLOCK `LATEST_FAIL, MONTHLY_NEVER, NO_QUICK_TODAY, WEEKLY_NEVER` |
| Passing QUICK | PASS, QC `NONE`; BLOCK `MONTHLY_NEVER, WEEKLY_NEVER` |
| Weekly / monthly | weekly 1.5 → FAIL, reliable 666.7, `LATEST_FAIL` (WEEKLY); weekly 0.2 → PASS, 5000.0; 11 of 12 monthly readings → 400; monthly PASS; both pending → still BLOCK `WEEKLY_NEVER, MONTHLY_NEVER` + `QC_PENDING ×2`, issue 409 |
| Consumable | viewer 403; `maintenance_log` row + `last_maintenance_at`; BLOCK `NO_QUICK_TODAY` (message mentions consumable); new quick → quick valid, still BLOCK until QC |
| QC | planner 403; lead QCs own test 403 `QC_SAME_PERSON` (nothing stored); `cap_qc` QCs a non-picked QUICK → CONFIRMED; missing / extra reading 400 `QC_READINGS_MISMATCH`; within 0.3 → CONFIRMED + 4 deltas; again 409; both confirmed → decision OK, due +7 / +30 |
| Issue OK | CO1 200, `capability.verdict` OK, machine stored, no `qc_100`; `qc100-done` 409; failing quick re-measured 103.0 → 100.2 (Δ −2.8) → MISMATCH, qc_result PASS but effective stays FAIL; profile kerf mean 1.95 over 2 quicks |
| Void | `cap_qc` 403, short reason 400, lead 200, again 409, unknown 404, QC on void 409; BLOCK `NO_QUICK_TODAY` (older quick pre-dates the consumable change) |
| Override | planner no reason 409 (`can_override` false), 9-char reason 400, planner + reason 403, lead no reason 409 (`can_override` true), lead + reason (trimmed) 200 `overridden`, `qc_100` true, history rows `capability_override`, `qc_100`, `machine_id`; `qc100-done` planner 403, `cap_qc` 200, again 409; release → DRAFT, machine / override / `qc_100` cleared |
| WARN / OFF | PLAN context → WARN downgraded; PL3 WARN issue 200 with 3 downgraded reasons, no `qc_100`; PL2 OFF issue 200 verdict OK mode OFF; LIMITED boundary: dev 1.0 PASS, 1.5 LIMITED, squareness 1.12 PASS |
| Void FAIL | PL2 newest QUICK FAIL void → 409 `VOID_FAIL_NEEDS_RETEST`; after a newer quick → 200 |
| Gas CO | plasma machine → 400 `MACHINE_TECH_MISMATCH`; PL4 → 400 `MACHINE_NOT_CONFIGURED`; no machine → 200 issued (no ENFORCE machine for GAS), `capability` null |
| Suspect | one differing value → none; identical to the last 3 days → `IDENTICAL_VALUES`, decision carries `SUSPECT` |
| PL5 weekly | 2 days overdue → WARN `WEEKLY_DUE`; 3 days → BLOCK `WEEKLY_OVERDUE`; PLAN → WARN; new weekly → still BLOCK `WEEKLY_OVERDUE` + WARN `QC_PENDING`; QC confirm → OK |
| Lists | PL1: 3 live tests, 6 with void; level filter; void detail keeps the reason; unknown 404 |
| Viewer | 9 reads 200; 7 writes 403; no token 401; config unchanged |
| Teardown | no machine left ENFORCE / WARN |

## 6. Re-run notes

- The seed is re-runnable: it deletes the previous `PPCAPE2E` COs / plates / upload / project, the `CAPE-%` machines with their tests, measurements, maintenance logs and capability configs, and the `PP_CO` / `PP_PLATE` history rows, then re-creates them. Ids change every run — the script reads them.
- **Run the seed again before every run**: the script consumes the data (plates issued, tests recorded and voided).
- Users `cap_*` are kept between runs (password `BdtDev2026!`); their permissions are reset by the seed. The `mcap_criterion` rows are never changed (the script only checks that a duplicate is refused).
- The script logs in 4 times; the login route is throttled (~5 per minute) — wait a minute between consecutive e2e runs.
- An ENFORCE machine makes plasma Cutting Orders require `machine_id`, which the P1 / P2 scripts do not send; the script's teardown sets the CAPE machines to OFF. If a run dies half way, run `psql ... -c "update mcap_machine set mode='OFF'"` before P1 / P2.
- The photo upload uses the local storage driver (`FILE_STORAGE_DRIVER=local`, `API_PUBLIC_URL` = backend URL); with the GCS driver the presigned URL is a PUT to GCS and the script's upload step does not apply.
- Time-dependent: quick tests are valid for the Bangkok calendar day; the PL5 / PL3 histories are seeded relative to "now" in Asia/Bangkok. Re-seed after midnight Bangkok.
