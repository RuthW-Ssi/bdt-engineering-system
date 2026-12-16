-- Costing: cost element = GL account (S31-ACC-T1, 2026-12-20). Plan: costing/plan/account-elements-plan.md.
-- Schema + master data only; cost lines are re-pointed by the next migration (…_costing_account_elements_data).
--   cost_group        roll-up groups = the old element codes (+ PLT-BIF), bucket in "rollup"
--   cost_element      += group_code, pending; new rows code = gl_account = account ('56515' …)
--   cost_element_sub  optional split inside an account (56521 SHP/ACC, 67212/67213 BOF/BIF)
--   cost_line         += sub_code
--   cost_center_line  Oracle cost-center export (CCENTER batch), aggregated, no vendor / description stored
-- Rollback (after rolling back the data migration):
--   DROP TABLE "cost_center_line", "cost_element_sub";
--   ALTER TABLE "cost_line" DROP COLUMN "sub_code";
--   DELETE FROM "cost_element" WHERE "code" ~ '^[0-9]+$';
--   ALTER TABLE "cost_element" DROP CONSTRAINT "cost_element_group_code_fkey", DROP COLUMN "group_code", DROP COLUMN "pending";
--   DROP TABLE "cost_group";

-- CreateTable
CREATE TABLE "cost_group" (
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "rollup" VARCHAR(20) NOT NULL,
    "seq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "cost_group_pkey" PRIMARY KEY ("code")
);

-- AlterTable
ALTER TABLE "cost_element" ADD COLUMN "group_code" VARCHAR(20),
ADD COLUMN "pending" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "cost_line" ADD COLUMN "sub_code" VARCHAR(12);

-- CreateTable
CREATE TABLE "cost_element_sub" (
    "id" SERIAL NOT NULL,
    "element_id" INTEGER NOT NULL,
    "code" VARCHAR(12) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "group_code" VARCHAR(20),
    "seq" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "cost_element_sub_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_center_line" (
    "id" SERIAL NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "cost_center" VARCHAR(10) NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "source" VARCHAR(6) NOT NULL,
    "account_code" VARCHAR(10) NOT NULL,
    "element_id" INTEGER,
    "activity_code" VARCHAR(20),
    "project_id" INTEGER,
    "work_center" VARCHAR(20),
    "amount" DECIMAL(16,2) NOT NULL,
    "line_count" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "cost_center_line_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cost_element_sub_element_id_code_key" ON "cost_element_sub"("element_id", "code");

-- CreateIndex
CREATE INDEX "cost_center_line_cost_center_period_idx" ON "cost_center_line"("cost_center", "period");

-- CreateIndex
CREATE INDEX "cost_center_line_batch_id_idx" ON "cost_center_line"("batch_id");

-- AddForeignKey
ALTER TABLE "cost_element" ADD CONSTRAINT "cost_element_group_code_fkey" FOREIGN KEY ("group_code") REFERENCES "cost_group"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_element_sub" ADD CONSTRAINT "cost_element_sub_element_id_fkey" FOREIGN KEY ("element_id") REFERENCES "cost_element"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_element_sub" ADD CONSTRAINT "cost_element_sub_group_code_fkey" FOREIGN KEY ("group_code") REFERENCES "cost_group"("code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_center_line" ADD CONSTRAINT "cost_center_line_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "cost_import_batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_center_line" ADD CONSTRAINT "cost_center_line_element_id_fkey" FOREIGN KEY ("element_id") REFERENCES "cost_element"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_center_line" ADD CONSTRAINT "cost_center_line_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── Seed: groups = every existing element code (name / seq kept) + PLT-BIF ──────────────────
INSERT INTO "cost_group" ("code", "name", "rollup", "seq")
SELECT "code", "name",
       CASE WHEN "category" IN ('LABOR', 'MACHINE', 'OVERHEAD') THEN 'PLANT' ELSE "category" END,
       "seq"
FROM "cost_element"
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "cost_group" ("code", "name", "rollup", "seq") VALUES
  ('PLT-BIF', 'ผลิตภายในโรงงานบางปะกง (BIF)', 'PLANT', 125)
ON CONFLICT ("code") DO NOTHING;

-- Old codes: group = itself. Placeholders without a GL account stay usable (pending).
UPDATE "cost_element" SET "group_code" = "code" WHERE "group_code" IS NULL AND "code" IN (SELECT "code" FROM "cost_group");
UPDATE "cost_element" SET "pending" = true
WHERE "code" IN ('LAB-DIR', 'LAB-OT', 'LAB-OUT', 'MCH-ENR', 'MCH-MNT', 'MCH-DEP', 'OVH-PLT', 'MAT-WLD', 'QLT-NCR', 'SCR-CRD', 'REV-CTR');

-- ── Seed: account elements (code = gl_account = account). Flags copied from the old code row. ──
INSERT INTO "cost_element" ("code", "name", "category", "is_erection", "gl_account", "seq", "group_code", "pending")
SELECT a.code, a.name, a.category, COALESCE(old."is_erection", false), a.code, a.seq, a.grp, false
FROM (VALUES
  ('56515', 'Plate Usage',                                'MATERIAL',    'MAT-PLT', 21),
  ('56521', 'Steel Accessories Usage',                    'MATERIAL',    'MAT-STL', 11),
  ('56524', 'Secondary Structure Usage',                  'MATERIAL',    'MAT-STL', 12),
  ('56525', '56525 (รอชื่อบัญชี)',                          'MATERIAL',    'MAT-STL', 13),
  ('56523', 'Surface Preparation - Paint Material',       'MATERIAL',    'MAT-PNT', 41),
  ('56130', 'Consumable Usage',                           'MATERIAL',    'MAT-CON', 61),
  ('67210', 'Cutting Steel Plate Service',                'SUBCON',      'SUB-FAB', 131),
  ('67212', 'Fabrication Service',                        'SUBCON',      'SUB-FAB', 132),
  ('67213', 'Surface Preparation and Painting Service',   'SUBCON',      'SUB-PNT', 141),
  ('56170', 'Diesel Usage',                               'LOGISTICS',   'LOG-TRN', 151),
  ('61412', 'Local Trav. - Transportation',               'LOGISTICS',   'LOG-TRN', 152),
  ('66122', 'Transportation Coil Center To Fabricator',   'LOGISTICS',   'LOG-TRN', 153),
  ('66903', 'Other- Local Transport',                     'LOGISTICS',   'LOG-TRN', 154),
  ('67216', 'Others Installation Service',                'ERECTION',    'ERC-LAB', 161),
  ('62102', 'Lease/Rental - Plant Equipment',             'ERECTION',    'ERC-EQP', 171),
  ('67299', 'Outside Service - Others',                   'ENGINEERING', 'ENG-DES', 181),
  ('69337', 'Stamp & Duty',                               'PROJECT',     'PRJ-MGT', 191),
  ('62201', 'Insurance - Assets',                         'PROJECT',     'PRJ-INS', 201),
  ('69324', 'Bank fee - Letter of Guarantee',             'PROJECT',     'PRJ-INS', 202)
) AS a(code, name, category, grp, seq)
LEFT JOIN "cost_element" old ON old."code" = a.grp
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "cost_element_sub" ("element_id", "code", "name", "group_code", "seq")
SELECT e."id", s.code, s.name, s.grp, s.seq
FROM (VALUES
  ('56521', 'SHP', 'Shape (เหล็กรูปพรรณ / โครงสร้างหลัก)', NULL,      1),
  ('56521', 'ACC', 'Accessory (น็อต anchor bolt J-bolt rod)', 'MAT-SEC', 2),
  ('67212', 'BOF', 'จ้างผลิตภายนอก (BOF)',                  NULL,      1),
  ('67212', 'BIF', 'จ้างผลิตภายในโรงงานบางปะกง (BIF)',        'PLT-BIF', 2),
  ('67213', 'BOF', 'จ้างทาสีภายนอก (BOF)',                    NULL,      1),
  ('67213', 'BIF', 'ทาสีภายในโรงงานบางปะกง (BIF)',            'PLT-BIF', 2)
) AS s(account, code, name, grp, seq)
JOIN "cost_element" e ON e."code" = s.account
ON CONFLICT ("element_id", "code") DO NOTHING;
