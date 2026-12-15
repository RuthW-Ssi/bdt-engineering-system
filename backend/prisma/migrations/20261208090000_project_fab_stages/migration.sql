-- Per-project fabrication stages (2026-12-08, wiki project-fab-stages-plan).
-- DDL, then: default 10 stages per project, copy values, rewrite History field names, verify, seed preset.

-- CreateTable
CREATE TABLE "project_fab_stage" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "weight" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "legacy_key" VARCHAR(20),
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "write_uid" INTEGER NOT NULL,
    "write_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_fab_stage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bom_assembly_stage_progress" (
    "assembly_id" INTEGER NOT NULL,
    "stage_id" INTEGER NOT NULL,
    "pct" INTEGER NOT NULL DEFAULT 0,
    "write_uid" INTEGER NOT NULL,
    "write_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bom_assembly_stage_progress_pkey" PRIMARY KEY ("assembly_id","stage_id")
);

-- CreateTable
CREATE TABLE "fab_stage_preset" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "write_uid" INTEGER NOT NULL,
    "write_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fab_stage_preset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fab_stage_preset_item" (
    "id" SERIAL NOT NULL,
    "preset_id" INTEGER NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "weight" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,

    CONSTRAINT "fab_stage_preset_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_fab_stage_change" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "stage_id" INTEGER,
    "action" VARCHAR(20) NOT NULL,
    "old_value" TEXT,
    "new_value" TEXT,
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_fab_stage_change_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "project_fab_stage_project_id_active_idx" ON "project_fab_stage"("project_id", "active");

-- CreateIndex
CREATE INDEX "bom_assembly_stage_progress_stage_id_idx" ON "bom_assembly_stage_progress"("stage_id");

-- CreateIndex
CREATE UNIQUE INDEX "fab_stage_preset_name_key" ON "fab_stage_preset"("name");

-- CreateIndex
CREATE INDEX "fab_stage_preset_item_preset_id_idx" ON "fab_stage_preset_item"("preset_id");

-- CreateIndex
CREATE INDEX "project_fab_stage_change_project_id_create_date_idx" ON "project_fab_stage_change"("project_id", "create_date");

-- AddForeignKey
ALTER TABLE "project_fab_stage" ADD CONSTRAINT "project_fab_stage_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bom_assembly_stage_progress" ADD CONSTRAINT "bom_assembly_stage_progress_assembly_id_fkey" FOREIGN KEY ("assembly_id") REFERENCES "bom_assembly"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bom_assembly_stage_progress" ADD CONSTRAINT "bom_assembly_stage_progress_stage_id_fkey" FOREIGN KEY ("stage_id") REFERENCES "project_fab_stage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fab_stage_preset_item" ADD CONSTRAINT "fab_stage_preset_item_preset_id_fkey" FOREIGN KEY ("preset_id") REFERENCES "fab_stage_preset"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- 1. The standard 10 stages for every existing project (legacy_key = old column).
WITH legacy(key, name, weight, seq) AS (VALUES
  ('cut', 'Cut', 10, 1), ('buildup', 'Build-Up', 10, 2), ('weld1', 'Weld', 15, 3),
  ('fitup_drill', 'Fitup/Drill', 10, 4), ('weld2', 'Weld (2)', 15, 5), ('qc_inspection', 'QC Insp', 10, 6),
  ('primer', 'Primer', 10, 7), ('fireproof', 'Fireproof', 5, 8), ('top_coat', 'TOP', 10, 9), ('qc_final', 'QC Final', 5, 10))
INSERT INTO "project_fab_stage" ("project_id", "name", "weight", "seq", "legacy_key", "create_uid", "write_uid")
SELECT p."id", l.name, l.weight, l.seq, l.key, 1, 1 FROM "project" p CROSS JOIN legacy l;

-- 2. Copy every non-zero stage value into a stage row.
INSERT INTO "bom_assembly_stage_progress" ("assembly_id", "stage_id", "pct", "write_uid", "write_date")
SELECT bp."assembly_id", s."id", v.pct, bp."write_uid", bp."write_date"
FROM "bom_assembly_progress" bp
JOIN "bom_assembly" a ON a."id" = bp."assembly_id"
JOIN "bom_dispatch" d ON d."id" = a."dispatch_id"
CROSS JOIN LATERAL (VALUES
  ('cut', bp."cut"), ('buildup', bp."buildup"), ('weld1', bp."weld1"), ('fitup_drill', bp."fitup_drill"),
  ('weld2', bp."weld2"), ('qc_inspection', bp."qc_inspection"), ('primer', bp."primer"),
  ('fireproof', bp."fireproof"), ('top_coat', bp."top_coat"), ('qc_final', bp."qc_final")) v(key, pct)
JOIN "project_fab_stage" s ON s."project_id" = d."project_id" AND s."legacy_key" = v.key
WHERE v.pct > 0;

-- 3. History entries on fab fields now name the stage: 'cut' → 'stage:<id>'.
UPDATE "progress_change_entry" e
SET "field" = 'stage:' || s."id"
FROM "bom_assembly" a, "bom_dispatch" d, "project_fab_stage" s
WHERE a."id" = e."assembly_id" AND d."id" = a."dispatch_id"
  AND s."project_id" = d."project_id" AND s."legacy_key" = e."field";

-- 4. Verify — abort the whole migration on any mismatch.
DO $$
DECLARE bad_pct INT; old_cells INT; new_rows INT; left_legacy INT;
BEGIN
  SELECT count(*) INTO bad_pct FROM "bom_assembly_progress" bp
  WHERE (bp."cut"*10 + bp."buildup"*10 + bp."weld1"*15 + bp."fitup_drill"*10 + bp."weld2"*15
       + bp."qc_inspection"*10 + bp."primer"*10 + bp."fireproof"*5 + bp."top_coat"*10 + bp."qc_final"*5)
     <> COALESCE((SELECT sum(sp."pct" * s."weight") FROM "bom_assembly_stage_progress" sp
                  JOIN "project_fab_stage" s ON s."id" = sp."stage_id" WHERE sp."assembly_id" = bp."assembly_id"), 0);
  SELECT count(*) INTO old_cells FROM "bom_assembly_progress" bp
  CROSS JOIN LATERAL (VALUES (bp."cut"), (bp."buildup"), (bp."weld1"), (bp."fitup_drill"), (bp."weld2"),
    (bp."qc_inspection"), (bp."primer"), (bp."fireproof"), (bp."top_coat"), (bp."qc_final")) v(pct) WHERE v.pct > 0;
  SELECT count(*) INTO new_rows FROM "bom_assembly_stage_progress";
  SELECT count(*) INTO left_legacy FROM "progress_change_entry"
  WHERE "field" IN ('cut','buildup','weld1','fitup_drill','weld2','qc_inspection','primer','fireproof','top_coat','qc_final');
  IF bad_pct > 0 OR old_cells <> new_rows OR left_legacy > 0 THEN
    RAISE EXCEPTION 'fab stage migration check failed: % marks with a different fab %%, % old cells vs % new rows, % History entries left on legacy names',
      bad_pct, old_cells, new_rows, left_legacy;
  END IF;
END $$;

-- 5. The standard list as the first reusable preset.
INSERT INTO "fab_stage_preset" ("name", "create_uid", "write_uid") VALUES ('Standard 10 stages', 1, 1);
INSERT INTO "fab_stage_preset_item" ("preset_id", "name", "weight", "seq")
SELECT p."id", v.name, v.weight, v.seq FROM "fab_stage_preset" p
CROSS JOIN (VALUES ('Cut', 10, 1), ('Build-Up', 10, 2), ('Weld', 15, 3), ('Fitup/Drill', 10, 4), ('Weld (2)', 15, 5),
  ('QC Insp', 10, 6), ('Primer', 10, 7), ('Fireproof', 5, 8), ('TOP', 10, 9), ('QC Final', 5, 10)) v(name, weight, seq)
WHERE p."name" = 'Standard 10 stages';
