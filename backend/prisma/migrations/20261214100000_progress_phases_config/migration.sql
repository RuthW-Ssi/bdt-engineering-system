-- Progress stages, slice A (2026-12-14, wiki project-progress-stages-plan): phases above fab stages.
-- Additive only. DDL, then: 4 phases per project, 3 new stages per project, preset phases, verify.

-- CreateTable
CREATE TABLE "project_progress_phase" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "seq" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "has_dates" BOOLEAN NOT NULL DEFAULT false,
    "departments" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "legacy_key" VARCHAR(20),
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "write_uid" INTEGER NOT NULL,
    "write_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_progress_phase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bom_assembly_phase_date" (
    "assembly_id" INTEGER NOT NULL,
    "phase_id" INTEGER NOT NULL,
    "plan_date" DATE,
    "actual_date" DATE,
    "write_uid" INTEGER NOT NULL,
    "write_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bom_assembly_phase_date_pkey" PRIMARY KEY ("assembly_id","phase_id")
);

-- CreateTable
CREATE TABLE "progress_preset_phase" (
    "id" SERIAL NOT NULL,
    "preset_id" INTEGER NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "seq" INTEGER NOT NULL,
    "has_dates" BOOLEAN NOT NULL DEFAULT false,
    "departments" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "legacy_key" VARCHAR(20),

    CONSTRAINT "progress_preset_phase_pkey" PRIMARY KEY ("id")
);

-- AlterTable (phase_id nullable until backfilled below)
ALTER TABLE "project_fab_stage" ADD COLUMN "phase_id" INTEGER,
ADD COLUMN "input_type" VARCHAR(10) NOT NULL DEFAULT 'pct',
ADD COLUMN "status_values" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "status_done" VARCHAR(40);

ALTER TABLE "bom_assembly_stage_progress" ADD COLUMN "pcs" INTEGER,
ADD COLUMN "kg" DECIMAL(12,3),
ADD COLUMN "status_value" VARCHAR(40);

ALTER TABLE "fab_stage_preset_item" ADD COLUMN "phase_id" INTEGER,
ADD COLUMN "input_type" VARCHAR(10) NOT NULL DEFAULT 'pct',
ADD COLUMN "status_values" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "status_done" VARCHAR(40);

ALTER TABLE "project_fab_stage_change" ADD COLUMN "phase_id" INTEGER;

-- CreateIndex
CREATE INDEX "project_progress_phase_project_id_active_idx" ON "project_progress_phase"("project_id", "active");
CREATE INDEX "bom_assembly_phase_date_phase_id_idx" ON "bom_assembly_phase_date"("phase_id");
CREATE INDEX "progress_preset_phase_preset_id_idx" ON "progress_preset_phase"("preset_id");

-- 1. Four phases per project; every existing stage (inactive too) joins Fabrication.
WITH ph(name, seq, has_dates, departments, key) AS (VALUES
  ('Fabrication', 1, true, ARRAY['BDP']::TEXT[], 'fabrication'),
  ('Transportation', 2, true, ARRAY['BSC']::TEXT[], 'transport'),
  ('Material Payment', 3, false, ARRAY[]::TEXT[], 'payment'),
  ('Erection', 4, true, ARRAY['BTC']::TEXT[], 'erection'))
INSERT INTO "project_progress_phase" ("project_id", "name", "seq", "has_dates", "departments", "legacy_key", "create_uid", "write_uid")
SELECT p."id", ph.name, ph.seq, ph.has_dates, ph.departments, ph.key, 1, 1 FROM "project" p CROSS JOIN ph;

UPDATE "project_fab_stage" s SET "phase_id" = ph."id"
FROM "project_progress_phase" ph WHERE ph."project_id" = s."project_id" AND ph."legacy_key" = 'fabrication';

WITH st(phase_key, name, input_type, key) AS (VALUES
  ('transport', 'Loaded', 'pcs', 'loaded_pcs'),
  ('payment', 'Paid', 'kg', 'payment_status'),
  ('erection', 'Erected', 'pcs', 'erected_pcs'))
INSERT INTO "project_fab_stage" ("project_id", "phase_id", "name", "weight", "seq", "input_type", "legacy_key", "create_uid", "write_uid")
SELECT ph."project_id", ph."id", st.name, 100, 1, st.input_type, st.key, 1, 1
FROM "project_progress_phase" ph JOIN st ON st.phase_key = ph."legacy_key";

-- 2. Presets: a Fabrication preset phase holding the current items, plus the same 3 phases.
WITH ph(name, seq, has_dates, departments, key) AS (VALUES
  ('Fabrication', 1, true, ARRAY['BDP']::TEXT[], 'fabrication'),
  ('Transportation', 2, true, ARRAY['BSC']::TEXT[], 'transport'),
  ('Material Payment', 3, false, ARRAY[]::TEXT[], 'payment'),
  ('Erection', 4, true, ARRAY['BTC']::TEXT[], 'erection'))
INSERT INTO "progress_preset_phase" ("preset_id", "name", "seq", "has_dates", "departments", "legacy_key")
SELECT pr."id", ph.name, ph.seq, ph.has_dates, ph.departments, ph.key FROM "fab_stage_preset" pr CROSS JOIN ph;

UPDATE "fab_stage_preset_item" i SET "phase_id" = pp."id"
FROM "progress_preset_phase" pp WHERE pp."preset_id" = i."preset_id" AND pp."legacy_key" = 'fabrication';

WITH st(phase_key, name, input_type) AS (VALUES
  ('transport', 'Loaded', 'pcs'), ('payment', 'Paid', 'kg'), ('erection', 'Erected', 'pcs'))
INSERT INTO "fab_stage_preset_item" ("preset_id", "phase_id", "name", "weight", "seq", "input_type")
SELECT pp."preset_id", pp."id", st.name, 100, 1, st.input_type
FROM "progress_preset_phase" pp JOIN st ON st.phase_key = pp."legacy_key";

-- 3. Rename the seeded preset.
UPDATE "fab_stage_preset" SET "name" = 'Standard' WHERE "name" = 'Standard 10 stages'
  AND NOT EXISTS (SELECT 1 FROM "fab_stage_preset" WHERE "name" = 'Standard');

-- Constraints once backfilled.
ALTER TABLE "project_fab_stage" ALTER COLUMN "phase_id" SET NOT NULL;
ALTER TABLE "fab_stage_preset_item" ALTER COLUMN "phase_id" SET NOT NULL;
CREATE INDEX "project_fab_stage_phase_id_idx" ON "project_fab_stage"("phase_id");
CREATE INDEX "fab_stage_preset_item_phase_id_idx" ON "fab_stage_preset_item"("phase_id");

-- AddForeignKey
ALTER TABLE "project_progress_phase" ADD CONSTRAINT "project_progress_phase_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "project_fab_stage" ADD CONSTRAINT "project_fab_stage_phase_id_fkey" FOREIGN KEY ("phase_id") REFERENCES "project_progress_phase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bom_assembly_phase_date" ADD CONSTRAINT "bom_assembly_phase_date_assembly_id_fkey" FOREIGN KEY ("assembly_id") REFERENCES "bom_assembly"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bom_assembly_phase_date" ADD CONSTRAINT "bom_assembly_phase_date_phase_id_fkey" FOREIGN KEY ("phase_id") REFERENCES "project_progress_phase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "progress_preset_phase" ADD CONSTRAINT "progress_preset_phase_preset_id_fkey" FOREIGN KEY ("preset_id") REFERENCES "fab_stage_preset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "fab_stage_preset_item" ADD CONSTRAINT "fab_stage_preset_item_phase_id_fkey" FOREIGN KEY ("phase_id") REFERENCES "progress_preset_phase"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 4. Verify.
DO $$
DECLARE n INTEGER;
BEGIN
  SELECT count(*) INTO n FROM "project_fab_stage" WHERE "phase_id" IS NULL;
  IF n > 0 THEN RAISE EXCEPTION 'progress phases: % stage(s) without a phase', n; END IF;

  SELECT count(*) INTO n FROM "project" p
  WHERE (SELECT count(*) FROM "project_progress_phase" ph WHERE ph."project_id" = p."id") <> 4
     OR (SELECT count(DISTINCT ph."legacy_key") FROM "project_progress_phase" ph WHERE ph."project_id" = p."id") <> 4;
  IF n > 0 THEN RAISE EXCEPTION 'progress phases: % project(s) without exactly one phase per legacy_key', n; END IF;

  SELECT count(*) INTO n FROM (
    SELECT s."phase_id" FROM "project_fab_stage" s WHERE s."active" GROUP BY s."phase_id" HAVING sum(s."weight") <> 100
  ) t;
  IF n > 0 THEN RAISE EXCEPTION 'progress phases: % phase(s) whose active stage weights are not 100', n; END IF;
END $$;
