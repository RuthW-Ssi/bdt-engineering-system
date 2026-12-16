# Capacity Planning — E2E Test Report (YYYY-MM-DD)

| | |
|---|---|
| Date | YYYY-MM-DD |
| Commit | `git log -1 --oneline` |
| Branch | dev-t-capacity-planning |
| Environment | local Postgres 16 + local backend (port 3100), sales workbook `<file>` sheet `รายได้ 2027` |
| Runner | `/test-capacity-planning` |
| Result | NN/NN checks passed |

## Unit tests

| Suite | Result |
|---|---|
| `npx jest src/modules/capacity-planning` | NN passed |
| full backend `npx jest` | NN suites / NN tests passed |
| `npx tsc --noEmit` (backend) | clean |

## E2E checks

| # | Step | Check | Expected | Actual | Result |
|---|---|---|---|---|---|

## Notes / deviations
