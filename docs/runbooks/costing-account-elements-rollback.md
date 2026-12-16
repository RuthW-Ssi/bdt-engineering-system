# Runbook — costing account elements (2026-12-20)

Migrations:
- `20261220100000_costing_account_elements` — schema + master data (cost_group, cost_element_sub,
  cost_center_line, cost_element.group_code / pending, cost_line.sub_code, 19 account elements).
- `20261220100100_costing_account_elements_data` — re-points existing cost lines to the account
  elements, fills `sub_code`, retires 13 old codes. Backup table: `cost_line_backup_20261220`.

The data migration runs in one transaction and raises (rolls back everything) unless per
(batch, account) count and sum are unchanged, no line is left on a retired element, every line on an
account element has `gl_account = element.code`, and the revenue total is unchanged. A failed deploy
leaves the database as it was; fix the cause (usually a `gl_account` with no account element: add the
element in a new migration first), then `prisma migrate resolve --rolled-back
20261220100100_costing_account_elements_data` and deploy again.

## Roll back the data migration

Run in one transaction (`psql -1`). Lines posted after the migration (ids not in the backup) are left
on their account elements; to keep them, re-activate the old codes only (step 2) and keep the accounts
active too.

```sql
-- 1 put every migrated line back
UPDATE cost_line l
SET element_id = b.element_id, gl_account = b.gl_account, sub_code = NULL
FROM cost_line_backup_20261220 b
WHERE b.id = l.id;

-- 2 re-activate the old codes
UPDATE cost_element SET active = true
WHERE code IN ('MAT-PLT','MAT-STL','MAT-SEC','MAT-PNT','MAT-CON','SUB-FAB','SUB-PNT','LOG-TRN',
               'ERC-LAB','ERC-EQP','ENG-DES','PRJ-INS','PRJ-MGT');

-- 3 check: no line on an account element that came from the backup
SELECT count(*) FROM cost_line l JOIN cost_element e ON e.id = l.element_id
WHERE e.code ~ '^[0-9]+$' AND l.id IN (SELECT id FROM cost_line_backup_20261220);  -- expect 0

-- 4 tell Prisma
--   npx prisma migrate resolve --rolled-back 20261220100100_costing_account_elements_data
```

Then deploy the previous backend (the new code expects account codes). The schema migration can stay;
its own rollback SQL is in the header of its `migration.sql`.

Drop the backup table once the change has been accepted at UAT:
`DROP TABLE cost_line_backup_20261220;`

> **Warning — keep `cost_line_backup_20261220` until UAT sign-off.** It is declared in `schema.prisma`
> (`model cost_line_backup_20261220`, `@@ignore`) only so that `prisma migrate dev` does not generate a
> `DROP TABLE` for it. Do not drop it by hand and do not delete the model first: after sign-off, remove it in
> **one dedicated later migration** that contains `DROP TABLE "cost_line_backup_20261220";` and removes the
> model from `schema.prisma` in the same commit. Never fold that drop into another migration.

## Test the migrations

`backend/scripts/test-account-elements-migration.sh` (local only) clones a pre-migration database
(`BASE_DB`, default `bdt_dev_pre_acc`), loads a production-shaped fixture, applies both migrations and checks
per-(batch, account) count/sum, the sub_code totals, the backup table and `prisma migrate diff`; a second
case (`gl_account` `ACC.56599` with no account element) must make the data migration fail and leave no backup
table.

## Assign a GL account to a placeholder later

Placeholders (`pending = true`): LAB-DIR, LAB-OT, LAB-OUT, MCH-ENR, MCH-MNT, MCH-DEP, OVH-PLT, MAT-WLD,
QLT-NCR, SCR-CRD, REV-CTR. Their ids and group (`group_code` = the old code) never change, so reports
keep grouping them the same way. Write the change as a new migration (it runs on QA and PROD).

**A. The account is not an element yet** (e.g. MCH-ENR → 62311 Energy Charge): turn the placeholder
into the account element in place.

```sql
UPDATE cost_element
SET code = '62311', gl_account = '62311', name = 'Energy Charge - Budget Price', pending = false
WHERE code = 'MCH-ENR' AND pending;
UPDATE cost_line SET gl_account = '62311'
WHERE element_id = (SELECT id FROM cost_element WHERE code = '62311');
```

Files that still say `MCH-ENR` then get "ไม่พบ cost element" — tell the accounting team to use 62311.

**B. The account already exists as an element** (e.g. LAB-OUT → 67299 Outside Service, which is
already an element in group ENG-DES): do not merge. Add a sub-code on the account whose group is the
placeholder's group, and move the placeholder's lines onto it.

```sql
INSERT INTO cost_element_sub (element_id, code, name, group_code, seq)
SELECT id, 'OUT', 'ค่าแรง outsource ผ่านบริษัทจัดหาแรงงาน', 'LAB-OUT', 3 FROM cost_element WHERE code = '67299';
UPDATE cost_line
SET element_id = (SELECT id FROM cost_element WHERE code = '67299'), gl_account = '67299', sub_code = 'OUT'
WHERE element_id = (SELECT id FROM cost_element WHERE code = 'LAB-OUT');
UPDATE cost_element SET active = false WHERE code = 'LAB-OUT';
```

Note: the labour split (D3 / D8 "ค่าแรงพนักงาน") reads the element's group, not the sub's group, so
case B moves those numbers into the account's group — check `labourGroups` before doing it.

## Verify on a copy (fixture)

Before deploying a change to these migrations, run them on a copy of a database that has
lines without `gl_account` on every old code (fallback map), `ACC.`-prefixed and lower-case
`acc.` accounts, and 67212 / 67213 descriptions with `BIF` / `BOF` as a word, and compare
`SELECT batch_id, COALESCE(gl_account, element code), count(*), sum(amount)` before and after.
