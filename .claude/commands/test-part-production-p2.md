---
description: E2E test — Part Production P2 (Sprint 30): roles, Kit-BU / Kit-FIT issue + void, BU pieces, locations + transfers, stock move ledger, WO release kit gate (OFF/WARN/BLOCK + override), heat <-> assembly trace
---

# /test-part-production-p2 — Part Production P2 E2E

Runs the whole P2 flow over HTTP against a **local** backend and **local** Postgres:
plate import (unknown location refused) → confirm web / flange roles → Cutting Orders (web + flanges, stiffeners cut
from the web's **remnant**) → sort at a kit location → kit gate BLOCK (OP-000 release 409 `KIT_GATE`) → Kit-BU issue →
release passes → two parallel issues for the last set (one 409) → void (refused when a released WO relies on the set,
allowed otherwise) → BU done → transfers (plate, tag, BU, invalid ones) → Kit-FIT issue (consumes the BU piece) →
fit-up WO release → override (403 without `part-production:delete`, admin + reason passes) → WARN → trace by heat and by
assembly → stock move ledger → viewer 403 on every write, plus the QC 100% kit hold (S30-QC100). 142 checks. Then re-run the P1 e2e to show it still passes.

Files (all in `docs/test-scripts/part-production-p2/`):

| File | What |
|---|---|
| `seed-e2e-p2.sql` | Re-runnable seed: users `admin`, `pp_viewer` (view only), `pp_planner` (view/create/update + orders update, **no delete**); project `PPE2EP2`, assembly H-1 ×2 sets (PRE_SHOP dispatch), cutting plan `PPE2EP2-PLATE-1`, `MO-PPE2EP2` with the SYS-PRESHOP routing (OP-000..OP-004) + fit-up op OP-010 and 6 WOs. Removes the previous PPE2EP2 run first. |
| `e2e_part_production_p2.py` | Python assertion script (requests + openpyxl), writes `/tmp/pp-e2e-p2-results.json` |
| `part-production-p2-test-report-YYYY-MM-DD.md` | Filled reports |

P1's files are in `docs/test-scripts/part-production-p1/` (`/test-part-production-p1`). P2 uses its **own project** (`PPE2EP2`),
so the two seeds and scripts can be run in any order; P2 plates are 16 / 20 / 25 mm, so P1's 12 mm shortage numbers are unaffected.

**Never** point any of this at QA or production — the seed deletes rows.

## 1. Environment verification

```bash
export DATABASE_URL="postgresql://postgres@localhost:5433/bdt?host=/tmp"   # local Postgres 16 (or your docker DB)
export DIRECT_URL="$DATABASE_URL"
psql "$DATABASE_URL" -Atc "select count(*) from information_schema.tables where table_name like 'pp\_%'"   # expect 11 (4 P1 + 7 P2)
psql "$DATABASE_URL" -Atc "select count(*) from pp_location"                                              # expect >= 7 (seeded defaults)
python3 -c "import requests, openpyxl"                                                                     # both present
```

The P2 tables come from migrations `20261218100000_part_production_p2` and `20261218110000_preshop_buildup_steps`
(or `prisma db push` on a local scratch DB). The seed creates the SYS-PRESHOP routing (5 BU ops) and 4 work centers itself
when the local DB has none (a real DB already has them; nothing existing is changed).

## 2. Test steps

1. **Seed**
   ```bash
   psql -h /tmp -p 5433 -U postgres -d bdt -v ON_ERROR_STOP=1 -f docs/test-scripts/part-production-p2/seed-e2e-p2.sql
   ```
2. **Backend** (build once, then start; local secret only; remember the PID):
   ```bash
   cd backend && npx nest build
   DATABASE_URL="$DATABASE_URL" PORT=3100 NODE_ENV=development JWT_SECRET=local-e2e-only \
     FILE_STORAGE_DRIVER=local FILE_STORAGE_LOCAL_PATH=/tmp/pp-e2e-storage FRONTEND_BASE_URL=http://localhost:5173 \
     node dist/main > /tmp/pp-e2e-p2-backend.log 2>&1 &
   echo $! > /tmp/pp-e2e-p2-backend.pid
   ```
3. **API flow + assertions** (run from a neutral directory, `-I`):
   ```bash
   cd /tmp && python3 -I <repo>/docs/test-scripts/part-production-p2/e2e_part_production_p2.py --base http://localhost:3100/api/v1
   ```
   Expect `142/142 checks passed`. Exit code 1 on any FAIL.
4. **P1 still passes** — re-seed P1, then run its script against the same backend:
   ```bash
   psql -h /tmp -p 5433 -U postgres -d bdt -v ON_ERROR_STOP=1 -f docs/test-scripts/part-production-p1/seed-e2e.sql
   cd /tmp && python3 -I <repo>/docs/test-scripts/part-production-p1/e2e_part_production_p1.py --base http://localhost:3100/api/v1
   ```
   Expect `61/61 checks passed`.
5. **Stop** what you started, by PID: `kill "$(cat /tmp/pp-e2e-p2-backend.pid)"`.

## 3. Python assertion script

The script is the file `e2e_part_production_p2.py` (kept as a file so it is diffable). Structure:

- `check(step, name, expected, actual)` appends to `results` and prints PASS/FAIL.
- Logs in as `admin` (everything), `pp_viewer` (view only → 403 on every write) and `pp_planner` (no `delete` → cannot override the gate or set its mode).
- Builds the plate workbook in memory with openpyxl (sheet `Plates`, template column names).
- Reads project / upload / zone / assembly / WO ids from the DB with `psql -Atc` (override with `--psql`).
- The concurrency step fires two `POST /kits/issue` (1 set) in two threads while exactly one set is ready.
- Moves ledger checks read `GET /stock/moves?item_type=&item_id=` and compare `(reason, from, to)` per item.
- Writes `{results, ids}` to `--out` (default `/tmp/pp-e2e-p2-results.json`).

## 4. Report generation

Copy the latest report in `docs/test-scripts/part-production-p2/` to
`part-production-p2-test-report-<today>.md` and fill: date, commit (`git log -1 --oneline`),
the PASS/FAIL table (generate it from the JSON):

```bash
python3 -c "
import json; d=json.load(open('/tmp/pp-e2e-p2-results.json'))
for i,r in enumerate(d['results'],1): print(f\"| {i} | {r['step']} | {r['check']} | \`{r['expected']}\` | \`{r['actual']}\` | {'PASS' if r['pass'] else 'FAIL'} |\")"
```

plus the P1 re-run count and any Jest / Vitest / tsc counts.

## 5. Expected values reference

Seed (project `PPE2EP2`, zone Z1): assembly **H-1 ×2 sets** from a `PRE_SHOP` dispatch. Per set: web **W-1** PL16*400 L6000 ×1,
flange **F-1** PL20*200 L6000 ×2, stiffener **S-1** PL16*150 L380 ×2 → demand 2 / 4 / 4. Roles suggested: W-1 WEB, F-1 FLANGE, S-1 FIT, confidence high.
Nestings: **N1** 16 mm 1524×6096 ×1 (W-1 ×2, planned remnant 1000×1524) · **N2** 20 mm 1524×6096 ×2 (F-1 ×2 per plate) ·
**N3** 16 mm 1524×1000 ×1 (S-1 ×5 nested, 4 needed) = cut from the remnant of N1's plate.
Plates imported: `P2E-W1` 16 mm heat `H-P2-W`, `P2E-F1` / `P2E-F2` 20 mm heats `H-P2-F1` / `H-P2-F2`, `P2E-X1` 25 mm spare (transfer tests).
WOs of `MO-PPE2EP2`: A, B, D, E on OP-000 (1 set each), F on OP-004, G fit-up OP-010 (2 sets).

| Step | Expected |
|---|---|
| Import | row with unknown location → `ok:false`, error row 2 lists the valid codes; 4 plates created at `WH/Plate` |
| Roles | GET: H-1 high, nothing stored; viewer PUT → 403; `accept_suggestions` creates 3 rows (AUTO); kits before cutting: BU and FIT `NOT_STARTED`, 2 sets |
| Cut | 4 COs / 4 tags; web CO cut → 1 remnant 1000×1524 16 mm with heat `H-P2-W`; stiffener CO reserves that remnant; BU kit `CUT` before sorting |
| Sort | location must be a KIT location (else 400); after sorting BU `READY` ready 2; FIT `PARTIAL`, ready 0, `bu_in_stock` 0 |
| QC 100% hold | flange CO 1 flagged `qc_100` by SQL: BU kit `CUT` ready 1 `sets_qc_hold` 1, tag `qc_hold` true; 2 sets → 409 `QC100_PENDING` listing the flange tag; scanned held tag → 409 `QC100_PENDING`; nothing written; planner qc100-done → 403; admin qc100-done → 200; BU kit `READY` ready 2, hold 0 |
| Gate OFF | release WO F (OP-004): 201, no `kit_gate` key, no EDIT event. Viewer / planner cannot set the mode (403) |
| Gate BLOCK | release WO A (OP-000) → 409 `KIT_GATE`, stage `BU`, shortage `{H-1, need 1, issued 0, released 0}`, `can_override` true for admin / false for planner |
| Kit-BU issue 1 | 3 sets → 409; viewer → 403; 1 set → `KI-…` ISSUED at `BU/Line`, lines F-1 ×2 (older tag first) + W-1 ×1, 1 BU piece; kit BU `ISSUED_PARTIAL` issued 1 ready 1; WO A releases (`kit_gate.result` PASS); void of that issue → 409 |
| Concurrency | two parallel 1-set issues → statuses `[201, 409]`; 2 ISSUED BU issues, web issued 2, flanges issued 4; one more → 409 |
| Void | role change after a BU issue → 409; void of the 2nd issue → 200 VOID, piece VOID, counters back, kit BU issued 1 ready 1; WO B → 409 (issued 1, released 1); re-issue; WO B passes |
| BU done | location must be BU_STOCK (else 400); done → IN_STOCK at `BU/Stock`; repeat → 409; void of a Kit-BU with an IN_STOCK piece → 409; FIT ready 1 with one piece, then 2 |
| Transfers | plate WH→`E2E/WH-Rack2` ok; plate → KIT location 400; consumed plate 409; unknown 400; BU piece → `E2E/BU-Stock2` ok, → KIT 400; tag S-1 whole on-hand 5 → `E2E/KIT-Bay2`, partial qty 400, fully issued tag 409; deactivated location 400; viewer 403 |
| Kit-FIT | fit-up WO G before issue → 409 stage `FIT` need 2; 3 sets → 409; VOID piece refused; 1 set with scanned BU piece → stiffeners S-1 ×2 to `FIT/WIP`, piece ISSUED; void allowed (piece back IN_STOCK); 2 sets → pieces auto; WO G passes (PASS, FIT); void now → 409; scrap of an ISSUED / VOID piece 409, without reason 400 |
| Override | WO D (3rd release on OP-000 vs 2 sets) 409 shortage `{need 1, issued 2, released 2}`; planner + reason → 403; reason < 10 chars → 400; admin + reason → 201 `overridden:true`; one `PP_WO_GATE` history row + WO event with the reason |
| WARN | WO E releases with `kit_gate.result` WARN, 1 shortage, 1 EDIT event |
| Trace by heat `H-P2-W` | plates web + remnant (child, CONSUMED), COs web + stiffener, tags web + stiffener, kit issues 5 with VOID kept, 3 BU pieces, assembly H-1; case-insensitive; unknown heat → empty; no param → 400 |
| Trace by assembly | 4 plates (web, remnant, 2 flange), 4 COs, 4 tags, 3 BU pieces, 3 BU + 2 FIT issues |
| Moves ledger | web plate `ISSUE WH/Plate→PP/Staging`, `CUT PP/Staging→∅`; remnant `REMNANT, ISSUE, CUT`; spare plate import placement + `TRANSFER`; web tag `SORT, KIT_ISSUE, KIT_ISSUE, KIT_VOID, KIT_ISSUE`; stiffener tag `SORT, TRANSFER ×2, KIT_ISSUE, KIT_VOID, KIT_ISSUE`; BU piece 1 `KIT_ISSUE, BU_DONE, TRANSFER, KIT_ISSUE, KIT_VOID, KIT_ISSUE` with the right locations; voided BU piece ends `→∅` |
| Stock | spare plate at `E2E/WH-Rack2`, 1 stiffener on hand, 0 BU pieces in stock |
| Viewer | 12 reads 200; 9 writes 403; WO release 403; no token 401 |

## 6. Re-run notes

- The seed is re-runnable: it deletes the previous PPE2EP2 plates (leaf-first loop, remnant chain), COs, tags, kit issues / lines / BU pieces,
  stock moves of those items, roles, setting, history rows (`PP_*` entities), the MO (cascades WOs), locations `E2E/%`, imports named `pp-e2e-p2-%`,
  the upload and the BOM, then re-creates them. Ids change every run — the script reads them, never hard-codes them.
- **Run the seed again before every run**: the script consumes the data (plates cut, WOs released, gate mode left at WARN).
- Users `admin`, `pp_viewer`, `pp_planner` are kept between runs (password `BdtDev2026!`); `pp_viewer` / `pp_planner` permissions are reset by the seed.
- The login route is throttled (HTTP 429 after about 5 logins per minute; the script logs in 3 times) — wait a minute between consecutive runs.
- SYS-PRESHOP / work centers / `RT-PPE2EP2` created by the seed stay (shared infrastructure, only created when missing).
- Switching between P1 and P2 needs no cleanup: they use different projects, plate numbers (`SC-E2E-*` vs `P2E-*`) and thicknesses.
- The QR URL base is `FRONTEND_BASE_URL` (defaults to `http://localhost:5173`).
- S30-ASMQR: a Kit-FIT issue now also creates assembly pieces (`pp_assembly_piece`); the seed deletes them (+ `PP_ASM_PIECE` history). The P2 script still passes unchanged (142/142); `/test-assembly-piece-qr` reuses this seed (re-seed between the two).
