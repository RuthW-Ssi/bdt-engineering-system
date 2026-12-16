-- Part Production P1 (2026-12-17): individual plate stock + Excel imports, Cutting Orders (one per physical plate
-- of a nesting), part QR tags. New tables only; no existing table or row is changed, no backfill.
-- History rows go to the existing cutting_plan_change table (entity PP_PLATE / PP_CO / PP_TAG).
-- Rollback: DROP TABLE "pp_part_tag", "pp_plate", "pp_cutting_order", "pp_plate_import" CASCADE;

-- CreateTable
CREATE TABLE "pp_plate_import" (
    "id" SERIAL NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "checksum" VARCHAR(64) NOT NULL,
    "row_count" INTEGER NOT NULL DEFAULT 0,
    "created_count" INTEGER NOT NULL DEFAULT 0,
    "updated_count" INTEGER NOT NULL DEFAULT 0,
    "skipped_count" INTEGER NOT NULL DEFAULT 0,
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pp_plate_import_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pp_plate" (
    "id" SERIAL NOT NULL,
    "source_plate_no" VARCHAR(60),
    "source_type" VARCHAR(12) NOT NULL,
    "grade" VARCHAR(30) NOT NULL,
    "thick_mm" DECIMAL(10,2) NOT NULL,
    "width_mm" DECIMAL(10,2) NOT NULL,
    "length_mm" DECIMAL(10,2) NOT NULL,
    "weight_kg" DECIMAL(12,3) NOT NULL,
    "heat_no" VARCHAR(60),
    "coil_no" VARCHAR(60),
    "production_lot" VARCHAR(60),
    "slab_heat_no" VARCHAR(60),
    "grn_ref" VARCHAR(60),
    "mill_cert_no" VARCHAR(100),
    "supplier" VARCHAR(120),
    "location" VARCHAR(40) NOT NULL DEFAULT 'WH/Plate',
    "status" VARCHAR(12) NOT NULL DEFAULT 'AVAILABLE',
    "parent_plate_id" INTEGER,
    "source_co_id" INTEGER,
    "import_id" INTEGER,
    "remark" VARCHAR(255),
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "write_uid" INTEGER,
    "write_date" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "pp_plate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pp_cutting_order" (
    "id" SERIAL NOT NULL,
    "nesting_id" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL DEFAULT 1,
    "status" VARCHAR(10) NOT NULL DEFAULT 'DRAFT',
    "plate_id" INTEGER,
    "override_reason" VARCHAR(200),
    "reserved_uid" INTEGER,
    "reserved_at" TIMESTAMPTZ,
    "issued_uid" INTEGER,
    "issued_at" TIMESTAMPTZ,
    "cut_uid" INTEGER,
    "cut_at" TIMESTAMPTZ,
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "write_date" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "pp_cutting_order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pp_part_tag" (
    "id" SERIAL NOT NULL,
    "co_id" INTEGER NOT NULL,
    "order_part_id" INTEGER NOT NULL,
    "qty" INTEGER NOT NULL,
    "qty_sorted" INTEGER NOT NULL DEFAULT 0,
    "sorted_uid" INTEGER,
    "sorted_at" TIMESTAMPTZ,

    CONSTRAINT "pp_part_tag_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pp_plate_source_plate_no_key" ON "pp_plate"("source_plate_no");

-- CreateIndex
CREATE INDEX "pp_plate_status_grade_thick_mm_idx" ON "pp_plate"("status", "grade", "thick_mm");

-- CreateIndex
CREATE INDEX "pp_plate_heat_no_idx" ON "pp_plate"("heat_no");

-- CreateIndex
CREATE INDEX "pp_plate_parent_plate_id_idx" ON "pp_plate"("parent_plate_id");

-- CreateIndex
CREATE UNIQUE INDEX "pp_cutting_order_plate_id_key" ON "pp_cutting_order"("plate_id");

-- CreateIndex
CREATE INDEX "pp_cutting_order_status_idx" ON "pp_cutting_order"("status");

-- CreateIndex
CREATE UNIQUE INDEX "pp_cutting_order_nesting_id_seq_key" ON "pp_cutting_order"("nesting_id", "seq");

-- CreateIndex
CREATE INDEX "pp_part_tag_order_part_id_idx" ON "pp_part_tag"("order_part_id");

-- CreateIndex
CREATE UNIQUE INDEX "pp_part_tag_co_id_order_part_id_key" ON "pp_part_tag"("co_id", "order_part_id");

-- AddForeignKey
ALTER TABLE "pp_plate_import" ADD CONSTRAINT "pp_plate_import_create_uid_fkey" FOREIGN KEY ("create_uid") REFERENCES "res_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_plate" ADD CONSTRAINT "pp_plate_parent_plate_id_fkey" FOREIGN KEY ("parent_plate_id") REFERENCES "pp_plate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_plate" ADD CONSTRAINT "pp_plate_source_co_id_fkey" FOREIGN KEY ("source_co_id") REFERENCES "pp_cutting_order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_plate" ADD CONSTRAINT "pp_plate_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "pp_plate_import"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_plate" ADD CONSTRAINT "pp_plate_create_uid_fkey" FOREIGN KEY ("create_uid") REFERENCES "res_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_cutting_order" ADD CONSTRAINT "pp_cutting_order_nesting_id_fkey" FOREIGN KEY ("nesting_id") REFERENCES "cutting_plan_nesting"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_cutting_order" ADD CONSTRAINT "pp_cutting_order_plate_id_fkey" FOREIGN KEY ("plate_id") REFERENCES "pp_plate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_cutting_order" ADD CONSTRAINT "pp_cutting_order_create_uid_fkey" FOREIGN KEY ("create_uid") REFERENCES "res_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_part_tag" ADD CONSTRAINT "pp_part_tag_co_id_fkey" FOREIGN KEY ("co_id") REFERENCES "pp_cutting_order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_part_tag" ADD CONSTRAINT "pp_part_tag_order_part_id_fkey" FOREIGN KEY ("order_part_id") REFERENCES "cutting_plan_order_part"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- CHECK constraints (not expressible in schema.prisma)
ALTER TABLE "pp_plate" ADD CONSTRAINT "pp_plate_source_type_check"
    CHECK ("source_type" IN ('MILL_PLATE', 'COIL_CUT', 'REMNANT', 'PURCHASED'));
ALTER TABLE "pp_plate" ADD CONSTRAINT "pp_plate_status_check"
    CHECK ("status" IN ('AVAILABLE', 'RESERVED', 'ISSUED', 'CONSUMED', 'WITHDRAWN'));
ALTER TABLE "pp_plate" ADD CONSTRAINT "pp_plate_heat_or_lot_check"
    CHECK ("heat_no" IS NOT NULL OR "production_lot" IS NOT NULL);
ALTER TABLE "pp_plate" ADD CONSTRAINT "pp_plate_dims_check"
    CHECK ("thick_mm" > 0 AND "width_mm" > 0 AND "length_mm" > 0 AND "weight_kg" >= 0);

ALTER TABLE "pp_cutting_order" ADD CONSTRAINT "pp_cutting_order_status_check"
    CHECK ("status" IN ('DRAFT', 'RESERVED', 'ISSUED', 'CUT'));
-- DRAFT ⇔ no plate: every non-DRAFT CO holds exactly one plate.
ALTER TABLE "pp_cutting_order" ADD CONSTRAINT "pp_cutting_order_draft_plate_check"
    CHECK (("status" = 'DRAFT') = ("plate_id" IS NULL));
ALTER TABLE "pp_cutting_order" ADD CONSTRAINT "pp_cutting_order_seq_check"
    CHECK ("seq" >= 1);

ALTER TABLE "pp_part_tag" ADD CONSTRAINT "pp_part_tag_qty_check"
    CHECK ("qty" >= 0);
ALTER TABLE "pp_part_tag" ADD CONSTRAINT "pp_part_tag_qty_sorted_check"
    CHECK ("qty_sorted" BETWEEN 0 AND "qty");
