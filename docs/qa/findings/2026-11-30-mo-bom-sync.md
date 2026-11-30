# QA Findings — MO follows the BOM (mo-bom-sync)

- **feature:** MO/WO take pre-shop / Full shop data from the BOM page; BOM update modal; WO accept / remove decisions
- **branch under review:** `dev-t-mo-bom-sync` (worktree `bdt-app-mo-bom-sync`), HEAD `59bb61c` (merge of `origin/dev` at 2026-11-26 23:32). Change set = `git diff origin/dev HEAD`: 57 files, +4437 / −1744, 3 migrations. **Not pushed to `origin`** (no `origin/dev-t-mo-bom-sync`), so no CI run exists.
- **date:** 2026-11-30
- **reviewer:** qa (release-gate, review-only)
- **scope:** QA lens only: release readiness, test-evidence coverage, migration safety on the shared DB, doc alignment. Judged against the wiki spec `wiki/features/mo-bom-sync-plan.md` (decisions 1-17, rulings 1-25) in place of a Notion DoD (see QA-07). Security's parallel pass is out of scope.

## Decision: **WARN**

No Critical/High findings. 4 Medium findings need Tao's explicit OK, or a fix, before the dev → staging merge (that merge auto-migrates the shared Supabase DB).

| # | Finding | Severity |
|---|---|---|
| QA-01 | Deploy window on the shared DB: MOs created by the old backend after the migration get `has_preshop_op = false` (op 000 hidden under new code) and `bom_cutoff_at = NULL` | Medium |
| QA-02 | No full test-suite result recorded on HEAD (after `e0e3464`, `0742d74` and the `origin/dev` merge); CI not run | Medium |
| QA-03 | Wiki drift: test summary + spec do not cover `e0e3464`, `0742d74`, the browser UI QA run, or Tao's 11-30 approval; status headers stale | Medium |
| QA-04 | New BOM update entry points use hard-coded hex colours, not theme tokens (UI QA bug #4 still open) | Low |
| QA-05 | A rename still shows first as "ลบ <mark>" in the info / History cards (UI QA bug #3 still open) | Low |
| QA-06 | Pre-PR read-only Supabase SELECT (named in the test summary's gaps) not evidenced | Low |
| QA-07 | Notion task DoD not checked in this review | Low |
| QA-08 | 3 BLOCKED cases (H3, H4, J1) + Separate Full shop flow only partly live | Info |
| QA-09 | Already disclosed to Tao: rename paired after a WO exists keeps lines separate; accept with qty_done > kept qty; 6 cases not in the manual guide | Info |
| QA-10 | MO Complete dialog subtitle shows raw enum `IN_PROGRESS → DONE` (pre-existing line, not in this diff) | Info |
| QA-11 | No test skill / in-repo test report: `.claude/commands/test-mo-bom-sync.md` and `docs/test-scripts/mo-bom-sync/` are missing; the evidence lives only in `/tmp` | Medium |

## QA-11 — No test skill or in-repo test report

- **where:** `bdt-app/CLAUDE.md` §6 "Test skills" (the rule applies when a feature returns computed or diffed data, or takes more than 5 min to test by hand); `docs/test-scripts/` has no `mo-bom-sync/`; `.claude/commands/` has no `test-mo-bom-sync.md`.
- **what:** This feature computes diffs and decisions, and the manual run took the longest of any in the project (46 API cases + 55 UI steps). The scripts and raw evidence (`/tmp/mobs2/*.py`, `evidence.log`, `/tmp/qa-mo/`) are in `/tmp`. They are lost on reboot, and the run cannot be repeated for the regression check Tao always does after a refactor.
- **severity:** Medium (follows the 2026-10-20 precedent; the wiki summary itself is OK).
- **fix_route:** tester. Move the matrix scripts into `.claude/commands/test-mo-bom-sync.md` and put a dated report in `docs/test-scripts/mo-bom-sync/`. This can follow the staging merge if Tao agrees.

## Checklist

| # | Check | Result |
|---|---|---|
| 1 | Notion task DoD all checked | not checked (QA-07); spec "what success looks like" 6/6 met live (summary items 1-7; item 3 Separate flow live in matrix G1-G4) |
| 2 | Wiki test summary exists | yes: `wiki/tech/testing/per-feature/mo-bom-sync.md`, content through 2026-11-27 re-test 2 (header still says 11-26) |
| 3 | Summary case matrix PASS | 43 PASS / 0 FAIL / 3 BLOCKED (46); C7, F6 fixed and re-tested |
| 4 | Raw test report | `/tmp/mobs2/` (case-results, evidence.log) + `/tmp/qa-mo/qa-report.md` (UI run). Both in /tmp, not in the repo |
| 5 | Backend coverage on changed files | no `backend/coverage/coverage-summary.json` on disk; not re-run (anti-pattern #2) |
| 6 | CI green | not available: branch not pushed, `gh run list` returns nothing (QA-02) |
| 7 | Wiki diff for changed area | yes for the build up to 11-27; missing the last two fixes (QA-03) |
| 8 | Manual test evidence | yes: browser UI run of Tao's test script (51 PASS / 2 FAIL, both fixed: `0742d74` cascade, guide error); live API re-check of the cascade fix (remove from WO-A kept WO-B, then Accept → 0 open decisions); Tao reviewed report v3 + test guide and approved shipping 2026-11-30 |
| 9 | Smoke test | Playwright UI run above is the smoke evidence |
| 10 | Security block | not part of this review |

### Migration review (shared Supabase DB)

All three migrations are **additive**: 7 new columns on `manufacturing_order` / `mo_assembly_line`, no DROP, no type change, no new FK or unique constraint, no rename.
- `20261127000000_mo_bom_sync`: `has_preshop_op BOOLEAN NOT NULL DEFAULT false` (metadata-only on PG 11+), 3 nullable columns, backfill `has_preshop_op = true WHERE shop_type = 'PRE_SHOP'`. Correct for existing rows.
- `20261127010000_mo_bom_follow`: `follows_bom NOT NULL DEFAULT false`, `bom_cutoff_at` nullable, backfill `bom_cutoff_at = now()` for every existing MO. This is the intended ruling 16 ("only BOM changes from now on").
- `20261127020000_mo_bom_ack_id`: `bom_ack_history_id INTEGER` nullable; the backfill only touches rows with `bom_ack_at` set. That column is new in the first migration, so on Supabase it is a no-op.
- Order: they come after dev's latest migration `20261126120000_cutting_plan_feedback`, so there is no ordering conflict. The tables are small, so the UPDATEs lock only briefly.
- Safe to apply. The one risk is the time between the migration and the new code going live (QA-01).

## QA-01 — Deploy window: rows written by the old backend miss the new backfills

- **where:** `backend/prisma/migrations/20261127000000_mo_bom_sync/migration.sql` (backfill `has_preshop_op`), `20261127010000_mo_bom_follow/migration.sql` (backfill `bom_cutoff_at`); readers: `manufacturing-orders.service.ts:269`, `:1722-1726` (`moOperations` keys op 000 on `has_preshop_op`), `mo-bom-updates.ts:101` (`cutoffOf`), `bom-lineage.service.ts:42` ("no cutoff → it counts").
- **what:** The backfills run once, when the staging merge migrates the shared DB. Until the new backend serves every environment that writes to that DB, the old backend keeps creating MOs. (a) An old-code PRE_SHOP MO gets `has_preshop_op = false` (the column default). Under the new code its op 000 Build-up(Pre-Shop) disappears from `moOperations`, and op-000 WO create checks fail. (b) It also gets `follows_bom = false` with `bom_cutoff_at = NULL`, so it is a legacy MO with **no** cutoff, and every supersession counts for decisions and the Complete gate. In practice (b) is low impact, because such an MO's lines point at rows that were current when it was created. (a) is a real data mismatch.
- **severity:** Medium (it needs an old-code PRE_SHOP MO to be created during the window; this is POC traffic, but the result is a silent op loss).
- **evidence:** default `false` in the migration and schema; the backfill is a one-time `UPDATE`; staging and production share one Supabase DB (project rule "staging merge auto-migrates the single shared DB").
- **fix_route:** devops / data. Either keep staging → main back-to-back with no MO creation in between, or re-run the two idempotent backfills right after the main deploy: `UPDATE manufacturing_order SET has_preshop_op = true WHERE shop_type = 'PRE_SHOP' AND has_preshop_op = false AND follows_bom = false;` and `UPDATE manufacturing_order SET bom_cutoff_at = created_at WHERE bom_cutoff_at IS NULL AND follows_bom = false;` (Tao confirms before any write on Supabase).

## QA-02 — No suite result on HEAD; CI not run

- **where:** test summary "Unit tests" (run on HEAD `e05ec81`); branch HEAD `59bb61c`.
- **what:** The last recorded full backend + frontend runs are at `e05ec81` (2026-11-26). After that came about 20 commits, including `e0e3464` and `0742d74`, which each added spec cases (`work-orders.service.spec.ts`, `BomUpdateModal.test.tsx`), and a merge of `origin/dev` (50 files, overlap on `schema.prisma`). No full-suite or `tsc -b` result is recorded for HEAD, and CI cannot run because the branch is not pushed. The re-tests after the fixes were live API and UI checks, not suite runs.
- **severity:** Medium
- **evidence:** summary line "Full suites on HEAD e05ec81"; `git ls-remote` / `git log origin/dev-t-mo-bom-sync` → unknown revision; `gh run list --branch dev-t-mo-bom-sync` → empty.
- **fix_route:** tester. Run the backend `npx jest`, frontend `pnpm test` and `tsc -b` on HEAD (or push and let CI run on the PR), record the counts in the wiki summary, and do not merge to staging until they are green (the known `auth.service.spec` failure excepted).

## QA-03 — Wiki drift after 2026-11-27

- **where:** `wiki/tech/testing/per-feature/mo-bom-sync.md`; `wiki/features/mo-bom-sync-plan.md`.
- **what:** Neither page mentions `e0e3464` (accept refuses qty 0; WO complete errors name the mark) or `0742d74` (BOM update Remove from WO uses `cascade: false`, so it touches this WO only; the strip counts marks). Neither mentions the browser UI QA run (51/2 and its two fixes), the live re-check of the cascade fix, or Tao's 2026-11-30 approval of report v3. The new `cascade` option on `POST /wo/:id/remove-mark` is a behaviour/API change: the default is still the sibling cascade on the WO page. Spec header: "built ... (not merged), 2026-11-26"; summary header "Last updated: 2026-11-26" with content through 11-27. Report v3 is not linked (the spec links v2).
- **severity:** Medium (role heuristic 3: implementation changed, wiki didn't).
- **evidence:** `grep -r "0742d74\|e0e3464"` over the knowledge base → no match.
- **fix_route:** wiki-integrator. Add a "Re-test 3 / UI QA (2026-11-27..30)" section to the summary, add the two fixes plus the `cascade` flag to the spec, update both status headers, and link report v3.

## QA-04 — Hex colours on the new BOM update entry points

- **where:** `src/pages/MoDetail.tsx:198` (button `#FAC775 / #FAEEDA / #854F0B`), `:201` (badge `#C8202A`), `:258` ("Open BOM update" `#854F0B`); `src/pages/MoList.tsx` list notice (`#854F0B / #FAC775 / #FAEEDA`).
- **what:** Commit `4fd4861` made the BOM update modal use tokens only, but these new entry points added in the same diff still use raw hex. That breaks the project rule that new UI colours are theme tokens. This was UI QA bug #4 and it is still open.
- **severity:** Low (looks right today; theme drift risk).
- **evidence:** `git diff origin/dev HEAD -- src/pages/MoDetail.tsx src/pages/MoList.tsx` → the hex values listed above appear on added lines.
- **fix_route:** fe. Switch them to the `molten-*` / `--color-*` tokens the banner already uses.

## QA-05 — Rename shows first as a delete

- **where:** MO History / BOM update info cards (UI QA bug #3, screenshots 058, 079, 085); sync history writer `mo-bom-sync.service.ts`.
- **what:** A rename upload writes "ลบ ESB-RF21" in the first card and "ชื่อ mark ESB-RF21 → ESB-RF20" in a second card. The end users are very low-tech, so they may read the first card as "the mark was deleted". Still open.
- **severity:** Low (UX; the data is correct).
- **evidence:** `/tmp/qa-mo/qa-report.md` Bugs #3.
- **fix_route:** be (drop the "ลบ X" line once the rename explains it) or Tao accepts as is.

## QA-06 — Pre-PR Supabase read-only check not evidenced

- **where:** test summary "Gaps": "Before dev → staging: read-only Supabase SELECT of live MOs and their line sources (memory rule), ask first".
- **what:** No record that it was run. The migrations are additive and the backfills are correct for any data, so data loss is not a risk. The check is still a named gate, and it would show how many live PRE_SHOP MOs and live WO marks the cutoff and op-000 rules will touch.
- **severity:** Low
- **evidence:** no Supabase query result in the summary, the spec or the report.
- **fix_route:** data. Run it (read-only, after Tao OKs it) before opening the dev → staging PR.

## QA-07 — Notion DoD not checked

- **where:** role checklist #1.
- **what:** This review judged against the wiki spec (decisions 1-17, success list), not a Notion task DoD. Notion tracking gaps for same-day follow-ups are a known pattern.
- **severity:** Low
- **fix_route:** orchestrator, at wrap-up: confirm the Notion feature/task rows exist and are closed against the spec.

## QA-08 — Blocked / partly live cases (info)

H3 (bom-compare rev0_lines needs a Full shop in a legacy zone), H4 (legacy-MO cutoff, unit tests only: no legacy MO can be created through the API any more) and J1 (forced sync failure) are BLOCKED with stated reasons. Separate MAIN → ACC Full shop was later run live (matrix G2/G3, re-test T26, UI run B3/B4), so the original "unit only" gap in the summary is closed. No action needed beyond QA-03's doc update.

## QA-09 — Disclosed open items (info)

Tao was told about these and approved shipping with them: (1) a rename paired after a WO exists for the "added" mark keeps the lines separate and writes no MO History rename row; (2) pre-existing: accept with qty_done > kept qty leaves done > planned until progress is edited down; (3) the legacy cutoff is unit-tested only; (4) 6 cases are not in the manual guide but are covered by the API matrix. QA agrees none of these is a blocker.

## QA-10 — Raw enum in the MO Complete dialog (info)

`src/pages/MoDetail.tsx:363` `subtitle={`${mo.status} → DONE`}` shows "IN_PROGRESS → DONE" (UI QA bug #2). The line is pre-existing and not part of this diff. Fix separately (fe).

## Sign-off

- **decision:** WARN
- **checks_performed:** 1 no (QA-07) · 2 yes · 3 yes · 4 yes (outside the repo) · 5 no artifact · 6 not available (QA-02) · 7 partial (QA-03) · 8 yes · 9 yes (Playwright UI run) · 10 n/a
- **approved_for_ship:** false until Tao accepts the WARN (or QA-01 and QA-02 are handled)
- **user_overrode:** false
