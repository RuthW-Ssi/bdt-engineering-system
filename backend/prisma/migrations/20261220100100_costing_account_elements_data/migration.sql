-- Costing: re-point existing cost lines from the old element codes to the account elements (S31-ACC-T2, 2026-12-20).
-- Runs on every environment by RULE — never by batch id. Totals per (batch, account) must not move; the
-- DO block at the end raises (and the whole migration rolls back) if they do.
-- Rollback: docs/runbooks/costing-account-elements-rollback.md (restores from cost_line_backup_20261220).
--
-- 1 backup (id, element_id, gl_account)        4 re-point lines whose account is a non-pending account element
-- 2 gl_account 'ACC.56521' → '56521'            (lines without gl_account on an old non-pending code use the fallback
-- 3 sub_code (before re-pointing, from the       map below and get gl_account filled)
--   old code / description)                     5 retire the 13 old non-pending codes (active = false)
--                                               6 guard

-- 1 ─ backup
-- Explicit columns / PK so schema.prisma can declare it (model cost_line_backup_20261220, @@ignore).
CREATE TABLE "cost_line_backup_20261220" (
    "id" INTEGER NOT NULL,
    "element_id" INTEGER NOT NULL,
    "gl_account" VARCHAR(40),

    CONSTRAINT "cost_line_backup_20261220_pkey" PRIMARY KEY ("id")
);
INSERT INTO "cost_line_backup_20261220" ("id", "element_id", "gl_account")
SELECT "id", "element_id", "gl_account" FROM "cost_line";

-- Fallback account for lines that carry no gl_account, per old code (sub = fixed sub_code, NULL = from description).
CREATE TEMP TABLE _acc_fallback (code VARCHAR(20) PRIMARY KEY, account VARCHAR(10) NOT NULL, sub VARCHAR(12));
INSERT INTO _acc_fallback VALUES
  ('MAT-PLT', '56515', NULL), ('MAT-STL', '56521', 'SHP'), ('MAT-SEC', '56521', 'ACC'), ('MAT-PNT', '56523', NULL),
  ('MAT-CON', '56130', NULL), ('SUB-FAB', '67212', NULL), ('SUB-PNT', '67213', NULL), ('LOG-TRN', '66903', NULL),
  ('ERC-LAB', '67216', NULL), ('ERC-EQP', '62102', NULL), ('ENG-DES', '67299', NULL), ('PRJ-INS', '62201', NULL),
  ('PRJ-MGT', '69337', NULL);

-- Target account per line: the normalised gl_account, else the fallback of a non-pending old code, else NULL (stays).
CREATE TEMP TABLE _acc_line AS
SELECT l."id", e."code" AS old_code, e."category" AS old_category, l."batch_id", l."amount", l."description",
       CASE
         WHEN NULLIF(btrim(l."gl_account"), '') IS NOT NULL THEN regexp_replace(btrim(l."gl_account"), '^ACC\.', '', 'i')
         WHEN NOT e."pending" THEN fb.account
       END AS account,
       (NULLIF(btrim(l."gl_account"), '') IS NULL AND NOT e."pending" AND fb.account IS NOT NULL) AS via_fallback
FROM "cost_line" l
JOIN "cost_element" e ON e."id" = l."element_id"
LEFT JOIN _acc_fallback fb ON fb.code = e."code";

-- "Before" snapshot per (batch, account key); key = target account, else the line's (unchanged) element code.
CREATE TEMP TABLE _acc_before AS
SELECT "batch_id", COALESCE(account, old_code) AS acct, count(*) AS n, sum("amount") AS amt
FROM _acc_line GROUP BY 1, 2;

CREATE TEMP TABLE _acc_revenue AS
SELECT COALESCE(sum(l."amount"), 0) AS amt
FROM "cost_line" l JOIN "cost_element" e ON e."id" = l."element_id" WHERE e."category" = 'REVENUE';

-- Only lines whose target is a live, non-pending account element move.
CREATE TEMP TABLE _acc_move AS
SELECT a."id", a.account, a.via_fallback, t."id" AS new_element_id,
       CASE
         WHEN a.account = '56521' THEN CASE WHEN a.old_code = 'MAT-SEC' THEN 'ACC' ELSE 'SHP' END
         WHEN a.account IN ('67212', '67213') THEN
           CASE WHEN a."description" ~* '\mBIF\M' THEN 'BIF' WHEN a."description" ~* '\mBOF\M' THEN 'BOF' END
       END AS sub_code
FROM _acc_line a
JOIN "cost_element" t ON t."code" = a.account AND t."active" AND NOT t."pending";

-- 2 ─ normalise every gl_account (also on lines that do not move)
UPDATE "cost_line" SET "gl_account" = regexp_replace(btrim("gl_account"), '^ACC\.', '', 'i')
WHERE "gl_account" ~* '^\s*ACC\.';

-- 3 ─ sub_code (computed above from the old code / description, before re-pointing)
UPDATE "cost_line" l SET "sub_code" = m.sub_code
FROM _acc_move m WHERE m."id" = l."id" AND m.sub_code IS NOT NULL;

-- 4 ─ re-point (+ gl_account for fallback lines)
UPDATE "cost_line" l SET "element_id" = m.new_element_id, "gl_account" = m.account
FROM _acc_move m WHERE m."id" = l."id";

-- 5 ─ retire the old codes that now live as accounts (rows kept: ids unchanged, never renamed)
UPDATE "cost_element" SET "active" = false
WHERE "code" IN ('MAT-PLT', 'MAT-STL', 'MAT-SEC', 'MAT-PNT', 'MAT-CON', 'SUB-FAB', 'SUB-PNT', 'LOG-TRN',
                 'ERC-LAB', 'ERC-EQP', 'ENG-DES', 'PRJ-INS', 'PRJ-MGT');

-- 6 ─ guard (+ NOTICE totals per account / sub_code)
DO $$
DECLARE
  bad_totals INT;
  on_retired INT;
  bad_gl INT;
  rev_before NUMERIC;
  rev_after NUMERIC;
  r RECORD;
BEGIN
  SELECT count(*) INTO bad_totals FROM (
    SELECT "batch_id", COALESCE(NULLIF(btrim(l."gl_account"), ''), e."code") AS acct, count(*) AS n, sum(l."amount") AS amt
    FROM "cost_line" l JOIN "cost_element" e ON e."id" = l."element_id" GROUP BY 1, 2
  ) a FULL JOIN _acc_before b ON b."batch_id" = a."batch_id" AND b.acct = a.acct
  WHERE a.n IS DISTINCT FROM b.n OR a.amt IS DISTINCT FROM b.amt;
  IF bad_totals > 0 THEN
    RAISE EXCEPTION 'costing account migration: % (batch, account) totals changed — rolled back', bad_totals;
  END IF;

  SELECT count(*) INTO on_retired FROM "cost_line" l JOIN "cost_element" e ON e."id" = l."element_id" WHERE NOT e."active";
  IF on_retired > 0 THEN
    RAISE EXCEPTION 'costing account migration: % lines still on a retired element (gl_account with no account element?) — rolled back', on_retired;
  END IF;

  SELECT count(*) INTO bad_gl FROM "cost_line" l JOIN "cost_element" e ON e."id" = l."element_id"
  WHERE NOT e."pending" AND l."gl_account" IS DISTINCT FROM e."code";
  IF bad_gl > 0 THEN
    RAISE EXCEPTION 'costing account migration: % lines on an account element with a different gl_account — rolled back', bad_gl;
  END IF;

  SELECT amt INTO rev_before FROM _acc_revenue;
  SELECT COALESCE(sum(l."amount"), 0) INTO rev_after
  FROM "cost_line" l JOIN "cost_element" e ON e."id" = l."element_id" WHERE e."category" = 'REVENUE';
  IF rev_before IS DISTINCT FROM rev_after THEN
    RAISE EXCEPTION 'costing account migration: revenue changed % → % — rolled back', rev_before, rev_after;
  END IF;

  -- Totals per (account, sub_code) after re-pointing, for the deploy log (compare with the expected UAT numbers).
  FOR r IN
    SELECT "gl_account" AS acct, COALESCE("sub_code", '-') AS sub, count(*) AS n, sum("amount") AS amt
    FROM "cost_line" WHERE "gl_account" IN ('56521', '67212', '67213')
    GROUP BY 1, 2 ORDER BY 1, 2
  LOOP
    RAISE NOTICE 'costing account migration: % / % : % lines, %', r.acct, r.sub, r.n, r.amt;
  END LOOP;
END $$;

DROP TABLE _acc_fallback, _acc_line, _acc_before, _acc_revenue, _acc_move;
