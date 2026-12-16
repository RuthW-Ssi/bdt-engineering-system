# Oracle PR/PO Commitments — Test Report

| Field | Value |
|-------|-------|
| Date | YYYY-MM-DD |
| Tester | |
| Feature | Oracle budget-control import → PURCHASE commitments |
| Branch | dev-t-costing-oracle-commitments |
| Code under test | `git log -1 --oneline` |
| Environment | local: Postgres, backend :3000, Vite :5173 (never QA / production) |
| Oracle export as-of | 2026-12-16 14:07 |
| Skill | `/test-cost-oracle-commitments` |

> Counts and totals only. Never paste vendor names (sample files include individuals).

## Result

**N / N API checks PASS** · Jest N passed · Vitest N passed · both `tsc` clean.

Failures and what was done (delete if none):

| Check | Expected | Actual | Cause | Fix |
|---|---|---|---|---|

## API checks (script in `/test-cost-oracle-commitments` section 3)

| # | Step | Check | Expected | Actual | Result |
|---|---|---|---|---|---|

## Audit points

| Check | Result |
|---|---|
| Totals to the satang: PO 18,665,974.32 (190) · PR 1,630,576.64 (23) · 213 rows | |
| No budget (18, 23,210,735.97) or GL (4) lines imported | |
| Oracle posted after Material Progress replaces it (never summed); revert restores | |
| CC811 for 0X204 imports only 0X204, warns about other activities | |
| Zero matching rows → blocking error, batch not postable | |
| No person vendor string in rows, warnings, logs or this report | |
| Negative amounts kept · unknown account blocks | |
| Guards: 401 without token, 404 unknown project | |
| UI label "ยอดผูกพันจัดซื้อ (PO + PR)", Oracle default source | |

## Frontend / backend

| Check | Result |
|---|---|
| `cd backend && npx jest src/modules/costs` | |
| `cd backend && npx tsc --noEmit` | |
| `npx vitest run src/components/costs src/components/dashboards src/pages/CostDashboards` | |
| `npx tsc -p tsconfig.app.json --noEmit` | |
