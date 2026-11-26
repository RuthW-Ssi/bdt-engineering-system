-- MO follows the BOM: op 000 is a stored fact, assembly lines soft-remove, BOM ack time.
ALTER TABLE "manufacturing_order" ADD COLUMN "has_preshop_op" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "manufacturing_order" ADD COLUMN "bom_ack_at" TIMESTAMPTZ;
ALTER TABLE "mo_assembly_line" ADD COLUMN "removed_at" TIMESTAMPTZ;
ALTER TABLE "mo_assembly_line" ADD COLUMN "removed_reason" TEXT;

UPDATE "manufacturing_order" SET "has_preshop_op" = true WHERE "shop_type" = 'PRE_SHOP';
