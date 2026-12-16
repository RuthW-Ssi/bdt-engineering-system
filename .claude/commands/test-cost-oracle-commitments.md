---
description: E2E test — Oracle budget-control PR/PO import as PURCHASE commitments (POST /costs/oracle-budget-imports) against a LOCAL backend; sample files stay outside the repo
---

# /test-cost-oracle-commitments — Oracle PR/PO commitments import check

Checks the Oracle "Budget Amount" export import (open PR + PO lines → PURCHASE batch) on a **local**
backend/DB only. Never point it at QA or production. It **writes**: it stages batches, posts and reverts
them for 0X225, then discards its own batches. Run it only on a local DB you can lose.

The sample files contain vendor names (some are individuals). They live in
`/mnt/project-files/costing/oracle/` (or wherever you keep them) and must **never** be copied into the repo,
printed, or pasted into a report. The script prints counts and totals only.

Files (in `docs/test-scripts/cost-oracle-commitments/`): `cost-oracle-commitments-test-report-template.md`
(copy and fill), `cost-oracle-commitments-test-report-YYYY-MM-DD.md` (filled reports).

## 1. Environment verification

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/api/v1/healthz    # expect 200
curl -s -X POST http://localhost:3000/api/v1/auth/login -H 'content-type: application/json' \
  -d '{"login":"admin","password":"BdtDev2026!"}' | head -c 80                    # expect {"access_token":...
python3 -c "import requests"
ls "$ORACLE_DIR"/PR-PO-0X225-2026-12-16.xlsx "$ORACLE_DIR"/PR-PO-CC811-Bangpakong-2026-12-16.xlsx
```

`ORACLE_DIR` defaults to `/mnt/project-files/costing/oracle`.

## 2. Test steps

1. Backend unit tests: `cd backend && npx jest src/modules/costs && npx tsc --noEmit`.
2. Frontend: `npx vitest run src/components/costs src/components/dashboards src/pages/CostDashboards`, `npx tsc -p tsconfig.app.json --noEmit`.
3. Start the backend (`cd backend && pnpm start:dev`, local DB only).
4. Run the script of section 3 from a neutral directory with `-I`:
   `cd /tmp && python3 -I /tmp/cost-oracle-e2e.py --base http://localhost:3000/api/v1 --dir /mnt/project-files/costing/oracle`
5. Exit code 1 on any FAIL. Results JSON at `--out` (default `/tmp/cost-oracle-results.json`).
6. Optional UI look: `pnpm dev` → Costs → import: kind "ยอดผูกพันจัดซื้อ (PO + PR)", source defaults to Oracle.
7. Stop what you started, by PID.

## 3. Python assertion script

Save as `/tmp/cost-oracle-e2e.py`:

```python
import argparse, json, os, sys
import requests

ap = argparse.ArgumentParser()
ap.add_argument('--base', default='http://localhost:3000/api/v1')
ap.add_argument('--dir', default=os.environ.get('ORACLE_DIR', '/mnt/project-files/costing/oracle'))
ap.add_argument('--out', default='/tmp/cost-oracle-results.json')
args = ap.parse_args()
B = args.base
results, created = [], []

def check(step, name, expected, actual, tol=None):
    ok = (abs(expected - actual) <= tol) if tol is not None and actual is not None else expected == actual
    results.append({'step': step, 'check': name, 'expected': expected, 'actual': actual, 'pass': ok})
    print(f"{'PASS' if ok else 'FAIL'}  [{step}] {name}: expected={expected!r} actual={actual!r}")

def skip(step, name, reason):
    results.append({'step': step, 'check': name, 'pass': None, 'skip': reason})
    print(f'SKIP  [{step}] {name}: {reason}')

F225, FCC = 'PR-PO-0X225-2026-12-16.xlsx', 'PR-PO-CC811-Bangpakong-2026-12-16.xlsx'

AUTH = {}  # one login per run (login is rate-limited to 5/min); cleanup reuses it

def main():
    r = requests.post(f'{B}/auth/login', json={'login': 'admin', 'password': 'BdtDev2026!'}); r.raise_for_status()
    H = {'Authorization': 'Bearer ' + r.json()['access_token']}
    AUTH.update(H)

    def upload(fname, project, token=True):
        with open(os.path.join(args.dir, fname), 'rb') as f:
            r = requests.post(f'{B}/costs/oracle-budget-imports', headers=H if token else {},
                              data={'project_code': project}, files={'file': (fname, f)})
        if r.status_code == 201: created.append(r.json()['id'])   # tracked at once so finally{} can clean up
        return r

    def batch(id): return requests.get(f'{B}/costs/imports/{id}', headers=H).json()

    # pre-checks: files + projects must exist locally, else SKIP (never crash, never count as a pass)
    files_ok = all(os.path.exists(os.path.join(args.dir, f)) for f in (F225, FCC))
    have = {c: requests.get(f'{B}/costs/projects/{c}', headers=H).status_code == 200 for c in ('0X225', '0X204')}
    if not files_ok: skip('pre', 'sample files present', f'missing in {args.dir}')
    for c, ok in have.items():
        if not ok: skip('pre', f'project {c} exists in local DB', 'create it locally (or restore bdt_dev) to run its checks')

    if files_ok:
        # auth + validation (needs no project)
        check('auth', 'no token -> 401', 401, upload(F225, '0X225', token=False).status_code)
        check('auth', 'unknown project -> 404', 404, upload(F225, '0X999').status_code)

    if files_ok and have['0X225']:
        r = upload(F225, '0X225'); check('0X225', 'status', 201, r.status_code); d = r.json()
        s = d['summary']
        check('0X225', 'kind', 'PURCHASE', d['kind'])
        check('0X225', 'blocking errors', 0, d['error_count'])
        check('0X225', 'rows', 213, d['row_count'])
        check('0X225', 'batch total = PO + PR', 20296550.96, d['total_amount'], 0.005)
        check('0X225', 'PO total', 18665974.32, s['po_total'], 0.005); check('0X225', 'PO lines', 190, s['po_lines'])
        check('0X225', 'PR total', 1630576.64, s['pr_total'], 0.005); check('0X225', 'PR lines', 23, s['pr_lines'])
        check('0X225', 'GL rows skipped', 4, s['gl_skipped'])
        check('0X225', 'budget rows (not imported)', 18, s['budget_lines']); check('0X225', 'budget total', 23210735.97, s['budget_total'], 0.005)
        check('0X225', 'as-of', '2026-12-16 14:07', s['as_of'])
        rows = batch(d['id'])['rows']
        check('0X225', 'no budget/GL source docs', 0, sum(1 for x in rows if not str(x['source_doc']).startswith(('PO ', 'PR '))))
        check('0X225', 'source_doc <= 60 chars', 0, sum(1 for x in rows if len(str(x['source_doc'])) > 60))
        check('0X225', 'PR lines carry remark', True, all(x['remark'] == 'PR ยังไม่ออก PO' for x in rows if x['doc_type'] == 'PR'))
        check('0X225', 'no stored supplier looks like a person', True,
              all(x['supplier'] is None or any(k in x['supplier'].upper() for k in ('CO.', 'LTD', 'LIMITED', 'PCL', 'PUBLIC', 'บริษัท', 'จำกัด', 'หจก', 'ห้างหุ้นส่วน', 'ร้าน')) for x in rows))
        by = {}
        for x in rows: by[(x['element_code'], x['doc_type'])] = round(by.get((x['element_code'], x['doc_type']), 0) + x['amount'], 2)
        EXP = {'MAT-STL': (10317958.10, 42520), 'MAT-SEC': (511482.80, 10070.50), 'MAT-PLT': (0, 1376009.50), 'MAT-PNT': (1214277, 0),
               'MAT-CON': (9880, 0), 'MCH-ENR': (22429.92, 7476.64), 'SUB-FAB': (3210532.50, 24000), 'SUB-PNT': (892624, 0),
               'ERC-LAB': (1800000, 0), 'LOG-TRN': (590000, 170500), 'PRJ-INS': (38027, 0), 'ENG-DES': (54000, 0), 'PRJ-MGT': (4763, 0)}
        for e, (po, pr) in EXP.items():
            check('0X225', f'{e} PO', po, by.get((e, 'PO'), 0), 0.005); check('0X225', f'{e} PR', pr, by.get((e, 'PR'), 0), 0.005)

        # post (latest wins), duplicate, revert restores
        cost = lambda: requests.get(f'{B}/costs/projects/0X225', headers=H).json()['summary']['purchase_cost']
        before = cost()
        # Material Progress = a POSTED PURCHASE batch whose rows have no doc_type; the "replaces, never summed" check needs one
        mp = False
        for b in requests.get(f'{B}/costs/imports', headers=H).json():
            if b['kind'] == 'PURCHASE' and b['status'] == 'POSTED':
                br = batch(b['id']).get('rows', [])
                if any(x.get('project_code') == '0X225' for x in br) and br and not br[0].get('doc_type'): mp = True; break
        check('post', 'post', 201, requests.post(f'{B}/costs/imports/{d["id"]}/post', headers=H).status_code)
        if mp: check('post', 'purchase_cost = Oracle PO + PR (replaces Material Progress, not summed)', 20296550.96, cost(), 0.005)
        else:
            skip('post', 'Oracle replaces Material Progress (not summed)', 'no posted Material Progress batch for 0X225 locally')
            check('post', 'purchase_cost = Oracle PO + PR', 20296550.96, cost(), 0.005)
        d2 = upload(F225, '0X225').json()
        check('post', 'duplicate reported', d['id'], (d2.get('duplicate_of') or {}).get('id'))
        check('post', 'revert posted', 201, requests.post(f'{B}/costs/imports/{d["id"]}/revert', headers=H).status_code)
        check('post', 'purchase_cost back to previous', before, cost(), 0.005)

        # zero rows: project absent from the CC811 file -> unpostable batch (blocking error, no rows)
        z = upload(FCC, '0X225').json()
        check('zero', 'error_count > 0 and row_count == 0', True, z['error_count'] > 0 and z['row_count'] == 0)
        check('zero', 'zero-row batch refuses to post', 400, requests.post(f'{B}/costs/imports/{z["id"]}/post', headers=H).status_code)

    if files_ok and have['0X204']:
        # CC811: only 0X204 imported; 62102 maps to ERC-EQP so there are no blocking errors
        r = upload(FCC, '0X204'); check('CC811', 'status', 201, r.status_code); c = r.json()
        msgs = ' | '.join(c['warnings'])
        check('CC811', 'blocking errors', 0, c['error_count'])
        check('CC811', 'cost-center warning', True, 'Cost Center' in msgs)
        check('CC811', 'other activity codes skipped warning', True, 'Activity Code อื่น' in msgs)
        crow = batch(c['id'])['rows']
        check('CC811', 'only 0X204 rows', True, bool(crow) and all(x['project_code'] == '0X204' for x in crow))
        eq = [x for x in crow if x['element_code'] == 'ERC-EQP' and x['doc_type'] == 'PO']
        check('CC811', 'ERC-EQP PO lines', 4, len(eq)); check('CC811', 'ERC-EQP PO total', 520541.67, round(sum(x['amount'] for x in eq), 2), 0.005)

def cleanup(H):
    # revert posted batches / discard staged ones; an already-reverted one just returns 4xx, which is fine
    for i in created: requests.post(f'{B}/costs/imports/{i}/revert', headers=H)

try:
    try:
        main()
    except Exception as e:
        print(f'ERROR: run aborted: {e!r}')
        raise
    finally:
        if AUTH: cleanup(AUTH)
        elif created: print(f'WARNING: no token, batches {created} NOT cleaned up — revert them by hand')
finally:
    json.dump(results, open(args.out, 'w'), indent=1, ensure_ascii=False)
    bad = [x for x in results if x['pass'] is False]
    sk = [x for x in results if x['pass'] is None]
    ok = len(results) - len(bad) - len(sk)
    print(f"\n{ok} PASS, {len(sk)} SKIP (not passes), {len(bad)} FAIL")
    if sk or not results: print('NOTE: skipped checks were NOT verified — report them as skipped. Local bdt_dev usually has no 0X204, so the CC811/62102 end-to-end checks SKIP; that path is covered only by the real-file Jest spec.')
    if bad or not ok: sys.exit(1)
```

## 4. Report generation

Copy `docs/test-scripts/cost-oracle-commitments/cost-oracle-commitments-test-report-template.md` to
`cost-oracle-commitments-test-report-YYYY-MM-DD.md`, fill it from `/tmp/cost-oracle-results.json`. Counts and totals only — no vendor names.

## 5. Expected values (from the 2026-12-16 export, as-of 14:07)

| Element | PO | PR |
|---|---|---|
| MAT-STL | 10,317,958.10 | 42,520.00 |
| MAT-SEC | 511,482.80 | 10,070.50 |
| MAT-PLT | 0 | 1,376,009.50 |
| MAT-PNT | 1,214,277.00 | 0 |
| MAT-CON | 9,880.00 | 0 |
| MCH-ENR | 22,429.92 | 7,476.64 |
| SUB-FAB | 3,210,532.50 | 24,000.00 |
| SUB-PNT | 892,624.00 | 0 |
| ERC-LAB | 1,800,000.00 | 0 |
| LOG-TRN | 590,000.00 | 170,500.00 |
| PRJ-INS | 38,027.00 | 0 |
| ENG-DES | 54,000.00 | 0 |
| PRJ-MGT | 4,763.00 | 0 |
| **Total** | **18,665,974.32 (190 lines)** | **1,630,576.64 (23 lines)** |

213 rows, GL skipped 4, budget rows 18 (budget_total 23,210,735.97, never imported).
CC811 for 0X204: only 0X204 rows, no blocking errors; account 62102 → ERC-EQP (PO 520,541.67 / 4 lines; mapping pending costing-owner confirmation).

## 6. Re-run notes

- Writes to the local DB (stages/posts/reverts then discards its own batches). Local only.
- The parser's real-file Jest specs read the sample files from `/mnt/project-files/costing/oracle/` and skip when absent.
- A new Oracle export changes the totals; update section 5 and the Jest spec from the audited figures, not from the parser output.
- `Trans Description` is stored unguarded (free text, not vendor-checked): re-check each new export for personal names before importing.
- SKIPs (missing files/projects, no posted Material Progress batch) are reported as skipped, never as passes. Cleanup runs in `finally` (reverts/discards every batch the script staged).
- Oracle and Material Progress share kind PURCHASE: the latest posted batch per project wins, never summed.
