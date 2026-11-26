-- MO follows the BOM (rulings 16-17): MOs created from the zone's BOM follow it
-- fully; the sync and the BOM update decisions only act on BOM changes after the cutoff.
ALTER TABLE "manufacturing_order" ADD COLUMN "follows_bom" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "manufacturing_order" ADD COLUMN "bom_cutoff_at" TIMESTAMPTZ;

UPDATE "manufacturing_order" SET "bom_cutoff_at" = now() WHERE "bom_cutoff_at" IS NULL;
