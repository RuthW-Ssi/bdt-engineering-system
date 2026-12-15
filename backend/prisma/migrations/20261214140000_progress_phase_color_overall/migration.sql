-- Progress stages, slice C (2026-12-14, wiki project-progress-stages-plan): per-phase colour;
-- every phase with dates counts in the combined %. Standard phase order becomes Fabrication, Material Payment, Transportation, Erection.
-- Additive columns + seq updates; nothing about any mark's values changes.

-- Fingerprint of every project's stored values and config shape BEFORE the change.
CREATE TEMP TABLE "_m3_before" AS
SELECT p."id" AS project_id,
  (SELECT count(*) FROM "bom_assembly_stage_progress" sp JOIN "project_fab_stage" s ON s."id" = sp."stage_id" WHERE s."project_id" = p."id") AS n_rows,
  (SELECT coalesce(sum(sp."pct"), 0) FROM "bom_assembly_stage_progress" sp JOIN "project_fab_stage" s ON s."id" = sp."stage_id" WHERE s."project_id" = p."id") AS sum_pct,
  (SELECT coalesce(sum(sp."pcs"), 0) FROM "bom_assembly_stage_progress" sp JOIN "project_fab_stage" s ON s."id" = sp."stage_id" WHERE s."project_id" = p."id") AS sum_pcs,
  (SELECT coalesce(sum(sp."kg"), 0) FROM "bom_assembly_stage_progress" sp JOIN "project_fab_stage" s ON s."id" = sp."stage_id" WHERE s."project_id" = p."id") AS sum_kg,
  (SELECT coalesce(sum(s."weight"), 0) FROM "project_fab_stage" s WHERE s."project_id" = p."id" AND s."active") AS sum_weight,
  (SELECT count(*) FROM "project_progress_phase" ph WHERE ph."project_id" = p."id") AS n_phases
FROM "project" p;

-- AlterTable
ALTER TABLE "project_progress_phase" ADD COLUMN "color" VARCHAR(7) NOT NULL DEFAULT '#8E8E8E';
ALTER TABLE "progress_preset_phase" ADD COLUMN "color" VARCHAR(7) NOT NULL DEFAULT '#8E8E8E';

-- Existing phases by legacy_key: today's 3D hexes.
UPDATE "project_progress_phase" SET
  "color" = CASE "legacy_key" WHEN 'fabrication' THEN '#D48A0F' WHEN 'transport' THEN '#2F6DB5'
                              WHEN 'payment' THEN '#2E9E9E' WHEN 'erection' THEN '#6A4FC7' ELSE "color" END
WHERE "legacy_key" IS NOT NULL;
UPDATE "progress_preset_phase" SET
  "color" = CASE "legacy_key" WHEN 'fabrication' THEN '#D48A0F' WHEN 'transport' THEN '#2F6DB5'
                              WHEN 'payment' THEN '#2E9E9E' WHEN 'erection' THEN '#6A4FC7' ELSE "color" END
WHERE "legacy_key" IS NOT NULL;

-- Standard order: Fabrication, Material Payment, Transportation, Erection — the Standard preset
-- and every project linked to it.
UPDATE "progress_preset_phase" pp SET "seq" = CASE pp."legacy_key" WHEN 'fabrication' THEN 1 WHEN 'payment' THEN 2 WHEN 'transport' THEN 3 WHEN 'erection' THEN 4 ELSE pp."seq" END
FROM "fab_stage_preset" pr WHERE pr."id" = pp."preset_id" AND pr."name" = 'Standard' AND pp."legacy_key" IS NOT NULL;

UPDATE "project_progress_phase" ph SET "seq" = CASE ph."legacy_key" WHEN 'fabrication' THEN 1 WHEN 'payment' THEN 2 WHEN 'transport' THEN 3 WHEN 'erection' THEN 4 ELSE ph."seq" END
FROM "project" p JOIN "fab_stage_preset" pr ON pr."id" = p."fab_stage_preset_id"
WHERE p."id" = ph."project_id" AND pr."name" = 'Standard' AND ph."legacy_key" IS NOT NULL;

-- Verify: nothing about any project's values or numbers moved.
DO $$
DECLARE n INTEGER;
BEGIN
  SELECT count(*) INTO n FROM "_m3_before" b JOIN "project" p ON p."id" = b.project_id
  WHERE b.n_rows <> (SELECT count(*) FROM "bom_assembly_stage_progress" sp JOIN "project_fab_stage" s ON s."id" = sp."stage_id" WHERE s."project_id" = p."id")
     OR b.sum_pct <> (SELECT coalesce(sum(sp."pct"), 0) FROM "bom_assembly_stage_progress" sp JOIN "project_fab_stage" s ON s."id" = sp."stage_id" WHERE s."project_id" = p."id")
     OR b.sum_pcs <> (SELECT coalesce(sum(sp."pcs"), 0) FROM "bom_assembly_stage_progress" sp JOIN "project_fab_stage" s ON s."id" = sp."stage_id" WHERE s."project_id" = p."id")
     OR b.sum_kg <> (SELECT coalesce(sum(sp."kg"), 0) FROM "bom_assembly_stage_progress" sp JOIN "project_fab_stage" s ON s."id" = sp."stage_id" WHERE s."project_id" = p."id")
     OR b.sum_weight <> (SELECT coalesce(sum(s."weight"), 0) FROM "project_fab_stage" s WHERE s."project_id" = p."id" AND s."active")
     OR b.n_phases <> (SELECT count(*) FROM "project_progress_phase" ph WHERE ph."project_id" = p."id");
  IF n > 0 THEN RAISE EXCEPTION 'M3: % project(s) whose stored values / config shape changed', n; END IF;

  -- Every Standard-linked project is in the new order.
  SELECT count(*) INTO n FROM "project" p JOIN "fab_stage_preset" pr ON pr."id" = p."fab_stage_preset_id" AND pr."name" = 'Standard'
  WHERE (SELECT string_agg(ph."legacy_key", ',' ORDER BY ph."seq", ph."id") FROM "project_progress_phase" ph WHERE ph."project_id" = p."id" AND ph."legacy_key" IS NOT NULL) <> 'fabrication,payment,transport,erection';
  IF n > 0 THEN RAISE EXCEPTION 'M3: % Standard project(s) not in the new phase order', n; END IF;
END $$;
