---
description: E2E test — Cost Dashboards (D1 portfolio, D5 production, D8 completeness, D4 purchases) over HTTP against a LOCAL backend with the 0X225 / 0X224 data loaded
---

# /test-cost-dashboards — Cost Dashboards API check

Read-only check of the four dashboard endpoints on a **local** backend whose DB holds the real
costing import (budget V1, Actual Nov 2026, Output, Material Progress, nesting). Nothing is written.
Never point it at QA or production. Frontend logic is covered by Vitest
(`npx vitest run src/components/dashboards src/pages/CostDashboards src/components/costs`); this skill covers the numbers
the backend returns.

Files (in `docs/test-scripts/cost-dashboards/`): `cost-dashboards-test-report-template.md` (copy and fill),
`cost-dashboards-test-report-YYYY-MM-DD.md` (filled reports).

## 1. Environment verification

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/api/v1/healthz    # expect 200
curl -s -X POST http://localhost:3000/api/v1/auth/login -H 'content-type: application/json' \
  -d '{"login":"admin","password":"BdtDev2026!"}' | head -c 80                    # expect {"access_token":...
python3 -c "import requests"
psql "$DATABASE_URL" -Atc "select count(*) from cost_import_batch where status='POSTED'"   # > 0 (data imported)
```

## 2. Test steps

1. Start the backend (`cd backend && pnpm start:dev`, local DB only).
2. Run the script of section 3 (from a neutral directory, `-I`):
   `cd /tmp && python3 -I /tmp/cost-dashboards-e2e.py --base http://localhost:3000/api/v1 --month 2026-11`
3. Exit code 1 on any FAIL. Results JSON at `--out` (default `/tmp/cost-dashboards-results.json`).
4. Run the frontend unit tests, `npx tsc -p tsconfig.app.json --noEmit` and eslint on changed files.
5. Optional UI look: `pnpm dev`, open `/dashboards/d1` ... `/dashboards/d8`, confirm each board shows loading then data, no console error.
6. Stop what you started, by PID.

## 3. Python assertion script

Save as `/tmp/cost-dashboards-e2e.py`:

```python
#!/usr/bin/env python3
import argparse, json, sys
import requests

ap = argparse.ArgumentParser()
ap.add_argument('--base', default='http://localhost:3000/api/v1')
ap.add_argument('--month', default='2026-11')
ap.add_argument('--out', default='/tmp/cost-dashboards-results.json')
args = ap.parse_args()
B, M = args.base, args.month
results = []

def check(step, name, expected, actual, tol=None):
    ok = (abs(expected - actual) <= tol) if tol is not None and actual is not None else expected == actual
    results.append({'step': step, 'check': name, 'expected': expected, 'actual': actual, 'pass': ok})
    print(f"{'PASS' if ok else 'FAIL'}  [{step}] {name}: expected={expected!r} actual={actual!r}")

r = requests.post(f'{B}/auth/login', json={'login': 'admin', 'password': 'BdtDev2026!'})
r.raise_for_status()
H = {'Authorization': 'Bearer ' + r.json()['access_token']}
get = lambda p, **kw: requests.get(B + p, headers=H, **kw)
by = lambda rows, code: next((x for x in rows if x['project_code'] == code), None)

# auth
check('auth', 'no token -> 401', 401, requests.get(f'{B}/costs/dashboards/portfolio').status_code)
check('auth', 'bad month -> 400', 400, get('/costs/dashboards/production', params={'month': '2026-13'}).status_code)

# D5 production
r = get('/costs/dashboards/production', params={'month': M}); check('D5', 'status', 200, r.status_code); d = r.json()
p = by(d['projects'], '0X225'); q = by(d['projects'], '0X224')
check('D5', '0X225 basis', 'cnc cut', (p['basis'] or '').lower())
check('D5', '0X225 THB/kg', 51.78, p['thb_per_kg'], 0.01)
check('D5', '0X225 labour/kg', 32.67, p['thb_per_kg_parts']['labour'], 0.01)
check('D5', '0X225 machine/kg', 19.12, p['thb_per_kg_parts']['machine'], 0.01)
check('D5', '0X225 conversion total', 515343.74, p['conversion']['total'], 0.01)
check('D5', '0X224 THB/kg', 5.79, q['thb_per_kg'], 0.01)
check('D5', '0X230 no output -> null', None, (by(d['projects'], '0X230') or {}).get('thb_per_kg'))
check('D5', 'plant output kg', 89088.10, d['plant']['output_kg'], 0.01)
check('D5', 'plant THB/kg', 10.93, d['plant']['thb_per_kg'], 0.01)
check('D5', 'unallocated', 199926.62, d['plant']['unallocated'], 0.01)
costed = [t for t in d['trend'] if t['thb_per_kg'] is not None]
check('D5', 'only Nov has THB/kg in trend', [M], [t['period'] for t in costed])
for t in d['trend']:
    if t['thb_per_kg'] is None:
        check('D5', f"trend {t['period']} parts null", None, t['thb_per_kg_parts'])
    else:
        s = sum(t['thb_per_kg_parts'].values())
        check('D5', f"trend {t['period']} parts sum = THB/kg", t['thb_per_kg'], s, 0.01)
y = p['yield']
check('D5', '0X225 yield %', 78.40, y['yield_pct'], 0.01)
check('D5', '0X225 yield gap pts', 13.60, y['gap_pts'], 0.01)
check('D5', '0X225 variance kg ~8,931', 8931, y['variance_kg'], 1)
check('D5', '0X225 variance THB ~209,500', 209500, y['variance_thb'], 1)

# D1 portfolio
r = get('/costs/dashboards/portfolio', params={'month': M}); check('D1', 'status', 200, r.status_code); d = r.json()
p = by(d['projects'], '0X225'); q = by(d['projects'], '0X224')
check('D1', '0X225 contract', 25250000, p['contract_value'], 0.01)
check('D1', '0X225 budget cost', 23597094.45, p['budget_cost'], 0.01)
check('D1', '0X225 margin', 1652905.55, p['budget_margin'], 0.01)
check('D1', '0X225 margin %', 6.55, p['budget_margin_pct'], 0.01)
check('D1', '0X225 known cost', 11729400.64, p['known_cost'], 0.01)
check('D1', '0X225 used %', 49.71, p['used_pct'], 0.01)
check('D1', '0X225 work null without progress', None, p['work_pct'])
check('D1', '0X224 no budget: margin null', None, q['budget_margin'])
check('D1', '0X224 known cost', 1365695.17, q['known_cost'], 0.01)
check('D1', '0X224 cost light na', 'na', q['lights']['cost']['state'])
check('D1', 'forecast_margin null', None, d['kpis']['forecast_margin'])
check('D1', 'schedule null', None, d['kpis']['schedule'])
codes = {(a['code'], a['project_code']) for a in d['alerts']}
check('D1', 'alert YIELD_BELOW_PLAN 0X225', True, ('YIELD_BELOW_PLAN', '0X225') in codes)
check('D1', 'alert NO_BUDGET 0X224', True, ('NO_BUDGET', '0X224') in codes)

# D8 completeness
r = get('/costs/dashboards/completeness', params={'month': M}); check('D8', 'status', 200, r.status_code); d = r.json()
p = by(d['projects'], '0X225'); q = by(d['projects'], '0X224')
# 75.00 once labour sits on LAB-OUT; 91.67 while it is still on LAB-DIR (see PR notes)
check('D8', '0X225 score in {75.00, 91.67}', True, round(p['score_pct'], 2) in (75.0, 91.67))
check('D8', '0X224 score', 58.33, q['score_pct'], 0.01)
check('D8', '0X225 budget cell ok', 'ok', p['cells']['budget']['state'])
check('D8', '0X225 purchase cell warn', 'warn', p['cells']['purchase']['state'])
check('D8', '0X224 budget cell bad', 'bad', q['cells']['budget']['state'])
check('D8', 'rates approved/total', [0, 56], [d['kpis']['rates_approved'], d['kpis']['rates_total']])
check('D8', 'actual months', [1, 11], [d['kpis']['actual_months'], d['kpis']['expected_months']])

# D4 purchases
r = get('/costs/projects/0X225/purchases'); check('D4', 'status', 200, r.status_code); d = r.json()
check('D4', 'project code', '0X225', d['project']['project_code'])
check('D4', 'items listed', True, d['kpis']['items'] > 0 and len(d['items']) == d['kpis']['items'])
check('D4', 'statuses valid', True, all(i['status'] in ('late', 'overdue', 'waiting', 'ok', 'unknown') for i in d['items']))
check('D4', 'no dates -> late KPI null', True, d['has_dates'] or d['kpis']['late_items'] is None)
check('D4', 'unknown project -> 404', 404, get('/costs/projects/NOPE-0/purchases').status_code)

# D4 budget vs PO (cost detail)
r = get('/costs/projects/0X225'); check('D4', 'cost detail status', 200, r.status_code); d = r.json()
mats = [e for e in d['by_element'] if e['category'] == 'MATERIAL']
bud = sum(e['budget'] for e in mats); po = sum(e['purchase'] for e in mats)
check('D4', 'material budget', 15660959.88, bud, 0.01)
check('D4', 'material PO', 11214056.90, po, 0.01)
check('D4', 'PO / budget %', 71.61, po / bud * 100, 0.01)
pct = {e['code']: e['purchase'] / e['budget'] * 100 for e in mats if e['budget'] > 0}
for c, v in {'MAT-STL': 85.05, 'MAT-SEC': 68.43, 'MAT-PNT': 28.58, 'MAT-PLT': 0}.items():
    check('D4', f'{c} % of budget', v, pct.get(c), 0.01)
check('D4', 'no element over budget', [], [e['code'] for e in mats if e['budget'] > 0 and e['purchase'] > e['budget']])

json.dump({'results': results}, open(args.out, 'w'), ensure_ascii=False, indent=1)
bad = [x for x in results if not x['pass']]
print(f"\n{len(results) - len(bad)}/{len(results)} checks passed")
sys.exit(1 if bad else 0)
```

## 4. Report generation

Copy `docs/test-scripts/cost-dashboards/cost-dashboards-test-report-template.md` to
`cost-dashboards-test-report-<today>.md` and fill the header (date, `git log -1 --oneline`, environment).
Generate the table rows from the JSON:

```bash
python3 -c "
import json; d=json.load(open('/tmp/cost-dashboards-results.json'))
for i,r in enumerate(d['results'],1): print(f\"| {i} | {r['step']} | {r['check']} | \`{r['expected']}\` | \`{r['actual']}\` | {'PASS' if r['pass'] else 'FAIL'} |\")"
```

Add the Vitest / tsc / eslint results and any UI observations.

## 5. Expected values reference

| Endpoint | Expected (0X225 unless noted; month 2026-11) |
|---|---|
| production | basis cnc cut; conversion 515,343.74; **51.78 THB/kg** (labour 32.67 + machine 19.12 + overhead 0); 0X224 5.79; 0X230 null; plant output 89,088.10 kg, 10.93 THB/kg, unallocated 199,926.62; trend: only Nov has THB/kg and parts (sum = THB/kg +-0.01), other months null |
| production yield | 78.40 %, gap 13.60 pts, variance ~8,931 kg ~209,500 THB (+-1) |
| portfolio | contract 25,250,000; budget 23,597,094.45; **margin 1,652,905.55 (6.55 %)**; **known cost 11,729,400.64**; used 49.71 %; work null; 0X224 no budget (margin null, known 1,365,695.17, cost light na); alerts YIELD_BELOW_PLAN 0X225, NO_BUDGET 0X224; forecast_margin and schedule null |
| completeness | 0X225 score **75.00** with labour on LAB-OUT, **91.67** while on LAB-DIR (the move is pending; either passes); 0X224 58.33; rates 0/56; actual months 1/11 |
| purchases | 404 for unknown project; without dates (`has_dates` false) late KPIs null; statuses late / overdue / waiting / ok / unknown |
| D4 material | budget 15,660,959.88 (PLT 1,550,786.96, STL 12,330,386.35, SEC 547,093.74, PNT 1,232,692.83); PO 11,214,056.90 (STL 10,487,348.10, SEC 374,383.80, PNT 352,325.00) = **71.61 %**; STL 85.05, SEC 68.43, PNT 28.58, PLT 0; none over budget |

> Rates 0/56, the 0X230 no-output case and actual months 1/11 come from the spec setup and were not yet checked against a real DB load. Confirm them on the first real run and correct this table if they differ.

Source of budgets: `costing/budget-v1-0X225-from-cost-sheet.xlsx`. Thresholds (gap 10 pts, data 80 %, yield 5 pts) are proposals, not policy.

## 6. Re-run notes

- Read-only: safe to re-run any number of times, no seed or cleanup.
- Values depend on the imported costing data. If the DB holds different imports (another month, re-posted batch,
  approved rates), D5/D1/D8 numbers move; compare against the report of the last known-good run and explain the diff.
- Purchase dates (late / on time) need Material Progress re-imported after the dates parser deploy; until then
  `has_dates` is false and the check only asserts the KPIs are null.
- The month must exist in the data; `--month 2026-11` is the reference month.
- After editing a dashboard component, also rerun the Vitest suites and tsc (step 4 of section 2).
- PURCHASE (D4, purchase KPIs) can now come from the Oracle PR/PO import (`/test-cost-oracle-commitments`) instead of Material Progress; the latest posted batch per project wins, so after an Oracle import the D4 PO figures and `has_dates` change (PR lines have no PO date). Compare against an Oracle-based report, not the Material Progress numbers above.
