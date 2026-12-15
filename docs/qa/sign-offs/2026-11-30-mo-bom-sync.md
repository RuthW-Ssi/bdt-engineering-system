# Sign-off: MO follows the BOM (mo-bom-sync), 2026-11-30

- **decision:** WARN (QA WARN + security WARN; 0 Critical, 0 High)
- **user_overrode:** true — Tao approved the ship ("ok commit push merg เข้า Dev Staging Main ได้เลย", 2026-11-30) after the WARN items were fixed or disclosed
- **forced_ship:** false
- **checks_performed:** full backend jest + frontend vitest on HEAD 4c12c7f (load-only timeouts pass alone), `tsc -b` + backend `tsc --noEmit`, live API matrix 43/0/3, browser UI QA 51/2 (both fixed, re-checked)
- **fixed before ship (8dd9add):** security F-2 (accept on DONE/CANCELLED WO → 409), F-3 (qty_by_wo bounds), QA-02 (suites on HEAD), QA-04 (theme tokens)
- **QA-01 closed:** read-only Supabase check after the deploy: 0 MOs created since the migration, 0 legacy MOs without cutoff, 0 PRE_SHOP MOs missing op 000 — no backfill write needed
- **open, disclosed:** QA-05 (rename shows "ลบ" card first), QA-11 (no in-repo test skill), F-1 (MO list badge cost), F-4 (zone ∈ project check), F-5 / F-6 (info)
- **approved_for_ship:** true
- **PRs:** #335 → dev (66dd170), #336 → staging (f49b636; migrations OK, Cloud Run build FAILED — `cutting-plan-dxf.ts` TS2339 hidden by local incremental builds), #337 → dev type fix, #338 → staging (8a3efbf, Cloud Run OK), #332 → main (28156da, Vercel OK)
- **findings:** [QA](../findings/2026-11-30-mo-bom-sync.md) · [security](../../security/findings/2026-11-30-mo-bom-sync.md)
