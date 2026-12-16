# Cost Dashboards — Test Report

| Field | Value |
|-------|-------|
| Date | YYYY-MM-DD |
| Tester | |
| Feature | Cost Dashboards D1 / D3 / D4 / D5 / D8 |
| Branch | dev-t-costing-dashboards |
| Code under test | `git log -1 --oneline` |
| Environment | local: Postgres, backend :3000, Vite :5173 (never QA / production) |
| Month | 2026-11 |
| Skill | `/test-cost-dashboards` |

## Result

**N / N API checks PASS** · Vitest N passed · `tsc` clean · eslint clean on changed files.

Failures and what was done (delete if none):

| Check | Expected | Actual | Cause | Fix |
|---|---|---|---|---|

## API checks (script in `/test-cost-dashboards` section 3)

| # | Step | Check | Expected | Actual | Result |
|---|---|---|---|---|---|

## Frontend

| Check | Result |
|---|---|
| `npx vitest run src/components/dashboards src/pages/CostDashboards src/components/costs` | |
| `npx tsc -p tsconfig.app.json --noEmit` | |
| `npx eslint` on changed files | |
| UI look: each board loads, loading + error states, no console error | |

## Notes

- D8 score for 0X225: 75.00 (labour on LAB-OUT) or 91.67 (labour still on LAB-DIR) — which was seen:
- Data caveats (re-import Material Progress for dates, thresholds are proposals):
