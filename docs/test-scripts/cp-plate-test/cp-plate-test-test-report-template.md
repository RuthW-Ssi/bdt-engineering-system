# CP-Plate-Test — Test Report

> Copy this file to `cp-plate-test-test-report-YYYY-MM-DD.md`, or run `/test-cp-plate-test` to fill it in.
> No project, customer or mark names in this file (CPP-D-12): write "Set A" / "Set B".

## 1. Test metadata

| Field | Value |
|-------|-------|
| Date | YYYY-MM-DD |
| Tester | |
| Branch | |
| Commit | `git rev-parse --short HEAD` |
| API | http://localhost:3000/api/v1 |
| Values | kerf 2.5 · spacing legacy gap − kerf · edge margin 12.5 · pilot stock (+ 1,524 × 6,000 for 6 / 10 / 20 mm) |

## 2. Results

| # | Check group | Expected | Actual | Pass / Fail |
|---|-------------|----------|--------|-------------|
| 1 | Set A parse, no BOM | 17 files, 17 marks, 0 left out, NC1 quantities: 75 pcs | | |
| 2 | Set A groups + plates | 4 groups, 1 plate each (see the skill's reference) | | |
| 3 | Set A totals | 4 plates, 75 pcs, 34.07 m², net 1.8878 m², 5.54 % | | |
| 4 | Set B parse + zone BOM | 166 files, 166 marks, 0 left out; BOM rev (printed), 166 plate marks, 217 shape marks / 2,192 pcs, 3,232 pcs | | |
| 5 | Set B groups + plates | 6 groups as in the skill's reference | | |
| 6 | Set B HY370 10 mm plate 2 | 1,524 × 6,000, 143 pcs, 63.1 %, 5.77 m² (slots read as slots, CPP-ST-038 / CPP-D-63 a) | | |
| 7 | Invariants, both sets | not cut short, nothing too big or left off, % ≤ 100 | | |
| 8 | Determinism | two runs byte-identical | | |
| 9 | No part squared up at 20 mm (CPP-ST-035) | Set A and Set B: every part narrows by less than 20 mm | | |

## 3. Bug log

| # | Check | Expected | Actual | Note |
|---|-------|----------|--------|------|

## 4. Summary

| Passed | Failed | Total |
|--------|--------|-------|
| | | 116 |
