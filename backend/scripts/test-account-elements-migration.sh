#!/usr/bin/env bash
# Migration test for 20261220100000_costing_account_elements + 20261220100100_costing_account_elements_data.
# Local only — never point it at QA / production. Creates disposable databases and drops them at the end.
#
#   BASE_DB   template database at the schema BEFORE these two migrations (default: bdt_dev_pre_acc).
#             The older migration history is not replayable from an empty database (some seed-dependent
#             migrations), so the test clones this database and wipes its cost data.
#   PGHOST / PGPORT / PGUSER / PGPASSWORD   default: parsed from backend/.env DATABASE_URL.
#
# Cases: (1) production-shaped fixture → A + B → per-(batch, account) count/sum unchanged, expected sub_code
# totals, backup table + schema parity (no DROP for it in `prisma migrate diff`); (2) a line with gl 'ACC.56599'
# (no account element) → B must fail and leave no backup table.
set -euo pipefail
cd "$(dirname "$0")/.."
MIG=prisma/migrations
A=20261220100000_costing_account_elements
B=20261220100100_costing_account_elements_data
BASE_DB=${BASE_DB:-bdt_dev_pre_acc}

if [[ -z "${PGPASSWORD:-}" && -f .env ]]; then
  url=$(grep -E '^DATABASE_URL=' .env | head -1 | sed -E 's/^DATABASE_URL="?//; s/"?$//')
  re='^postgres(ql)?://([^:]+):([^@]*)@([^:/]+):?([0-9]*)/'
  if [[ $url =~ $re ]]; then
    export PGUSER=${PGUSER:-${BASH_REMATCH[2]}} PGPASSWORD=${BASH_REMATCH[3]} PGHOST=${PGHOST:-${BASH_REMATCH[4]}} PGPORT=${PGPORT:-${BASH_REMATCH[5]:-5432}}
  fi
fi
export PGHOST=${PGHOST:-127.0.0.1} PGPORT=${PGPORT:-5432} PGUSER=${PGUSER:-postgres}
case "$PGHOST" in 127.0.0.1|localhost) ;; *) echo "refusing to run against PGHOST=$PGHOST (local only)"; exit 2;; esac

SUF=$$
DB_OK=bdt_migtest_ok_$SUF
DB_BAD=bdt_migtest_bad_$SUF
cleanup() { for d in $DB_OK $DB_BAD; do psql -q -d postgres -c "DROP DATABASE IF EXISTS $d" >/dev/null 2>&1 || true; done; }
trap cleanup EXIT
fail() { echo "FAIL: $*"; exit 1; }
sql() { psql -q -v ON_ERROR_STOP=1 -At "$@"; }

psql -q -d postgres -Atc "select 1 from pg_database where datname='$BASE_DB'" | grep -q 1 \
  || fail "base database $BASE_DB not found (set BASE_DB to a copy of the schema before $A)"
[[ $(sql -d "$BASE_DB" -c "select count(*) from information_schema.tables where table_name='cost_group'") == 0 ]] \
  || fail "$BASE_DB already has the account-element schema — use the pre-migration copy"

# Fixture: every old code of production, gl_account NULL / plain / 'ACC.'-prefixed, BIF/BOF in descriptions.
FIXTURE=$(cat <<'SQL'
TRUNCATE cost_import_batch CASCADE;
CREATE TEMP TABLE _fx_batch (n INT PRIMARY KEY, kind TEXT, status TEXT);
INSERT INTO _fx_batch VALUES (1, 'BUDGET', 'POSTED'), (2, 'PURCHASE', 'POSTED'), (3, 'ACTUAL', 'POSTED'), (4, 'PURCHASE', 'REVERTED');
INSERT INTO cost_import_batch (id, kind, file_name, checksum, status, rows, errors, create_uid)
SELECT 9000 + n, kind, 'fx' || n, 'fx' || n, status, '[]', '[]', 1 FROM _fx_batch;
CREATE TEMP TABLE _fx_line (batch INT, el TEXT, gl TEXT, descr TEXT, amt NUMERIC);
INSERT INTO _fx_line VALUES
  -- batch 1 BUDGET: plain gl
  (1, 'MAT-PLT', '56515', 'plate',                                   1000.10),
  (1, 'MAT-PLT', '56515', 'plate 2',                                  500.05),
  (1, 'MAT-STL', '56521', 'H-beam',                                   100.10),
  (1, 'MAT-SEC', '56521', 'anchor bolt',                               10.01),
  (1, 'MAT-STL', '56524', 'secondary',                                 77.70),
  (1, 'SUB-FAB', '67212', 'Fabrication Service : Fabrication BIF',   3000.01),
  (1, 'SUB-FAB', '67212', 'Fabrication Service : Fabrication BOF',   4000.02),
  (1, 'SUB-PNT', '67213', 'Surface Preparation : Painting BIF',       600.06),
  (1, 'SUB-PNT', '67213', 'Surface Preparation : Painting BOF',       700.07),
  -- batch 2 PURCHASE: 'ACC.'-prefixed gl
  (2, 'MAT-STL', 'ACC.56521', 'H 200x100',                            200.20),
  (2, 'MAT-SEC', 'ACC.56521', 'nut',                                   20.02),
  (2, 'MAT-STL', 'ACC.56524', 'purlin',                                33.30),
  (2, 'SUB-FAB', 'ACC.67212', 'job BIF',                             2000.02),
  (2, 'SUB-FAB', 'ACC.67212', 'job BOF',                             1000.01),
  (2, 'SUB-PNT', 'ACC.67213', 'paint BIF',                            300.03),
  (2, 'MAT-PLT', 'ACC.56515', 'plate',                               9000.90),
  (2, 'MAT-PNT', 'acc.56523', 'paint lower-case',                      44.40),
  (2, 'LOG-TRN', 'ACC.66122', 'transport',                             55.50),
  (2, 'MCH-ENR', 'ACC.56170', 'diesel 1',                               1.01),
  (2, 'MCH-ENR', 'ACC.56170', 'diesel 2',                               2.02),
  (2, 'MCH-ENR', 'ACC.56170', 'diesel 3',                               3.03),
  (2, 'MCH-ENR', 'ACC.56170', 'diesel 4',                               4.04),
  (2, 'MCH-ENR', 'ACC.56170', 'diesel 5',                               5.05),
  (2, 'MCH-ENR', 'ACC.56170', 'diesel 6',                               6.06),
  (2, 'MCH-ENR', 'ACC.56170', 'diesel 7',                               7.07),
  (2, 'MCH-ENR', 'ACC.56170', 'diesel 8',                               8.08),
  (2, 'MCH-ENR', 'ACC.56170', 'diesel 9',                               9.09),
  -- batch 3 ACTUAL: no gl_account (fallback map) + pending placeholders + revenue
  (3, 'MAT-STL', NULL,        'shape no gl',                           50.05),
  (3, 'MAT-SEC', NULL,        'accessory no gl',                        5.50),
  (3, 'MAT-CON', NULL,        'consumable',                            12.12),
  (3, 'SUB-FAB', NULL,        'fab BIF no gl',                          7.07),
  (3, 'LAB-OUT', NULL,        'agency labour',                      18000.18),
  (3, 'MCH-DEP', NULL,        'depreciation',                         123.45),
  (3, 'MCH-ENR', NULL,        'electricity',                          234.56),
  (3, 'REV-CTR', NULL,        'revenue',                           999999.99),
  -- batch 4 REVERTED
  (4, 'LAB-DIR', NULL,        'direct labour',                       4000.40);
INSERT INTO cost_line (batch_id, project_id, element_id, period, description, amount, gl_account)
SELECT 9000 + f.batch, (SELECT min(id) FROM project), e.id, '2026-11', f.descr, f.amt, f.gl
FROM _fx_line f JOIN cost_element e ON e.code = f.el;
SQL
)
# Independent expectation of the (batch, account) key — NOT copied from the migration: normalised gl, else the
# fallback account of a non-pending old code, else the old code itself.
SNAPSHOT=$(cat <<'SQL'
CREATE TABLE _expected AS
SELECT l.batch_id, COALESCE(NULLIF(upper(regexp_replace(btrim(l.gl_account), '^acc\.', '', 'i')), ''),
         CASE e.code WHEN 'MAT-PLT' THEN '56515' WHEN 'MAT-STL' THEN '56521' WHEN 'MAT-SEC' THEN '56521' WHEN 'MAT-PNT' THEN '56523'
           WHEN 'MAT-CON' THEN '56130' WHEN 'SUB-FAB' THEN '67212' WHEN 'SUB-PNT' THEN '67213' WHEN 'LOG-TRN' THEN '66903'
           WHEN 'ERC-LAB' THEN '67216' WHEN 'ERC-EQP' THEN '62102' WHEN 'ENG-DES' THEN '67299' WHEN 'PRJ-INS' THEN '62201'
           WHEN 'PRJ-MGT' THEN '69337' END,
         e.code) AS acct, count(*) AS n, sum(l.amount) AS amt
FROM cost_line l JOIN cost_element e ON e.id = l.element_id GROUP BY 1, 2;
SQL
)

mk() { psql -q -d postgres -c "CREATE DATABASE $1 TEMPLATE $BASE_DB" >/dev/null; sql -d "$1" -c "$FIXTURE" >/dev/null; sql -d "$1" -c "$SNAPSHOT" >/dev/null; }
apply() { psql -q -v ON_ERROR_STOP=1 -1 -d "$1" -f "$MIG/$2/migration.sql"; }

echo "== case 1: production-shaped fixture"
mk "$DB_OK"
echo "lines: $(sql -d "$DB_OK" -c 'select count(*) from cost_line')  base: $BASE_DB"
apply "$DB_OK" "$A"
apply "$DB_OK" "$B" 2>&1 | grep -E 'NOTICE' | sed 's/^.*NOTICE: */  NOTICE: /'

# 1a per-(batch, account): count and sum unchanged
bad=$(sql -d "$DB_OK" -c "
SELECT count(*) FROM (
  SELECT l.batch_id, COALESCE(l.gl_account, e.code) AS acct, count(*) AS n, sum(l.amount) AS amt
  FROM cost_line l JOIN cost_element e ON e.id = l.element_id GROUP BY 1, 2) a
FULL JOIN _expected x ON x.batch_id = a.batch_id AND x.acct = a.acct
WHERE a.n IS DISTINCT FROM x.n OR a.amt IS DISTINCT FROM x.amt")
[[ $bad == 0 ]] || fail "1a: $bad (batch, account) totals differ"
echo "ok 1a  per-(batch, account) count/sum unchanged ($(sql -d "$DB_OK" -c 'select count(*) from _expected') keys)"

# 1b expected (account, sub_code) totals — hand-computed from the fixture
got=$(sql -d "$DB_OK" -F '|' -c "
SELECT gl_account, COALESCE(sub_code, '-'), count(*), sum(amount) FROM cost_line
WHERE gl_account IN ('56521', '67212', '67213') GROUP BY 1, 2 ORDER BY 1, 2")
want='56521|ACC|3|35.53
56521|SHP|3|350.35
67212|BIF|3|5007.10
67212|BOF|2|5000.03
67213|BIF|2|900.09
67213|BOF|1|700.07'
[[ $got == "$want" ]] || { echo "--- got"; echo "$got"; echo "--- want"; echo "$want"; fail "1b: sub_code totals differ"; }
echo "ok 1b  sub_code totals: 56521 SHP/ACC, 67212 + 67213 BIF/BOF"

# 1c mapping details
chk() { [[ $(sql -d "$DB_OK" -c "$2") == "$3" ]] || fail "$1"; echo "ok $1"; }
chk "1c1 9 MCH-ENR lines → account 56170 (Diesel), none left on MCH-ENR with a gl" \
  "SELECT (SELECT count(*) FROM cost_line l JOIN cost_element e ON e.id=l.element_id WHERE e.code='56170' AND l.batch_id=9002)
        || '/' || (SELECT count(*) FROM cost_line l JOIN cost_element e ON e.id=l.element_id WHERE e.code='MCH-ENR' AND l.gl_account IS NOT NULL)" "9/0"
chk "1c2 pending placeholders keep their lines (LAB-OUT, MCH-DEP, MCH-ENR, REV-CTR, LAB-DIR), gl_account NULL" \
  "SELECT string_agg(e.code || ':' || count, ',' ORDER BY e.code) FROM (SELECT e.code, count(*) FROM cost_line l JOIN cost_element e ON e.id=l.element_id
     WHERE e.pending GROUP BY 1) e" "LAB-DIR:1,LAB-OUT:1,MCH-DEP:1,MCH-ENR:1,REV-CTR:1"
chk "1c3 no gl_account keeps an 'ACC.' prefix; none on a retired element" \
  "SELECT (SELECT count(*) FROM cost_line WHERE gl_account ~* '^ACC\\.') || '/' || (SELECT count(*) FROM cost_line l JOIN cost_element e ON e.id=l.element_id WHERE NOT e.active)" "0/0"
chk "1c4 13 old codes retired" "SELECT count(*) FROM cost_element WHERE NOT active" "13"
chk "1c5 revenue unchanged" "SELECT sum(l.amount) FROM cost_line l JOIN cost_element e ON e.id=l.element_id WHERE e.category='REVENUE'" "999999.99"
chk "1c6 backup table holds every line with the OLD element" \
  "SELECT count(*) || '/' || count(*) FILTER (WHERE b.element_id = (SELECT id FROM cost_element WHERE code='MAT-STL')) FROM cost_line_backup_20261220 b" "36/5"

# 1d the backup table must not be dropped by the next `prisma migrate dev`: diff DB → schema.prisma
URL="postgresql://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/$DB_OK?schema=public"
diff_out=$(DATABASE_URL="$URL" DIRECT_URL="$URL" npx prisma migrate diff --from-url "$URL" --to-schema-datamodel prisma/schema.prisma --script 2>&1) || true
if grep -qi 'cost_line_backup_20261220' <<<"$diff_out"; then echo "$diff_out"; fail "1d: prisma diff touches cost_line_backup_20261220"; fi
echo "ok 1d  prisma migrate diff (scratch DB → schema.prisma) does not touch the backup table"
echo "$diff_out" | grep -ci 'drop table' | sed 's/^/     (DROP TABLE statements for other tables in the diff: /; s/$/)/'

echo "== case 2: gl 'ACC.56599' (no account element) on MAT-STL → B must fail and leave nothing behind"
mk "$DB_BAD"
sql -d "$DB_BAD" -c "INSERT INTO cost_line (batch_id, project_id, element_id, period, description, amount, gl_account)
  SELECT 9002, (SELECT min(id) FROM project), id, '2026-11', 'unknown account', 1.00, 'ACC.56599' FROM cost_element WHERE code='MAT-STL'" >/dev/null
apply "$DB_BAD" "$A"
if out=$(apply "$DB_BAD" "$B" 2>&1); then fail "2: migration B succeeded on an unknown account"; fi
grep -q 'still on a retired element' <<<"$out" || { echo "$out"; fail "2: B failed for the wrong reason"; }
echo "ok 2a  migration B raised: $(grep -o 'costing account migration:[^—]*' <<<"$out" | head -1)"
chk2() { [[ $(sql -d "$DB_BAD" -c "$1") == "$2" ]] || fail "$3"; echo "ok $3"; }
chk2 "SELECT to_regclass('cost_line_backup_20261220') IS NULL" "t" "2b  no backup table left behind"
chk2 "SELECT count(*) FROM cost_element WHERE NOT active" "0" "2c  no element retired"
chk2 "SELECT count(*) FROM cost_line WHERE gl_account ~* '^ACC\\.'" "19" "2d  lines untouched (19 'ACC.' lines still there)"
echo "ALL PASSED"
