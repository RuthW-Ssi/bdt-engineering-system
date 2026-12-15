-- A project's stages come from a preset (2026-12-08, option ข): remember which and when.
ALTER TABLE "project" ADD COLUMN     "fab_preset_applied_at" TIMESTAMPTZ,
ADD COLUMN     "fab_stage_preset_id" INTEGER;

ALTER TABLE "project" ADD CONSTRAINT "project_fab_stage_preset_id_fkey" FOREIGN KEY ("fab_stage_preset_id") REFERENCES "fab_stage_preset"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Link every project whose current list is exactly a preset's list (names, weights, order).
WITH project_sig AS (
  SELECT "project_id", string_agg(lower(trim("name")) || ':' || "weight", '|' ORDER BY "seq", "id") AS sig
  FROM "project_fab_stage" WHERE "active" GROUP BY "project_id"
), preset_sig AS (
  SELECT "preset_id", string_agg(lower(trim("name")) || ':' || "weight", '|' ORDER BY "seq", "id") AS sig
  FROM "fab_stage_preset_item" GROUP BY "preset_id"
)
UPDATE "project" p
SET "fab_stage_preset_id" = ps."preset_id", "fab_preset_applied_at" = now()
FROM project_sig s JOIN preset_sig ps ON ps.sig = s.sig
WHERE s."project_id" = p."id";
