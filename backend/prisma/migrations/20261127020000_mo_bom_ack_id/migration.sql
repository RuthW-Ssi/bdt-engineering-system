-- BOM update ack by History row id: information = rows with a higher id.
ALTER TABLE "manufacturing_order" ADD COLUMN "bom_ack_history_id" INTEGER;

-- existing acks: the newest History row at or before the ack time
UPDATE "manufacturing_order" mo SET "bom_ack_history_id" = (
  SELECT max(h."id") FROM "mo_status_history" h WHERE h."mo_id" = mo."id" AND h."changed_at" <= mo."bom_ack_at"
) WHERE mo."bom_ack_at" IS NOT NULL;
