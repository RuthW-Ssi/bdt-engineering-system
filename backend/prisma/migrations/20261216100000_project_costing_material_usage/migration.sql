-- Project costing (2026-12-16): steel plate actually consumed per nest, from the nesting
-- team's "Material usage" workbooks. New table only; no existing table changes.
-- cost_import_batch.kind gains the value 'USAGE' (VARCHAR, no enum change needed).

-- CreateTable
CREATE TABLE "material_usage" (
    "id" SERIAL NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "project_id" INTEGER NOT NULL,
    "label" VARCHAR(255) NOT NULL,
    "period" VARCHAR(7),
    "lot" VARCHAR(40),
    "cutting_plan" VARCHAR(100) NOT NULL,
    "plate_id" VARCHAR(40) NOT NULL,
    "source_ref" VARCHAR(60),
    "nc_file" VARCHAR(60),
    "quality" VARCHAR(40),
    "thickness_mm" DECIMAL(8,2),
    "width_mm" DECIMAL(10,2),
    "length_mm" DECIMAL(10,2),
    "plate_kg" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "gross_kg" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "net_kg" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "scrap_kg" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "loss_kg" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "offcut_m" DECIMAL(12,3) NOT NULL DEFAULT 0,

    CONSTRAINT "material_usage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "material_usage_project_id_idx" ON "material_usage"("project_id");

-- CreateIndex
CREATE INDEX "material_usage_batch_id_idx" ON "material_usage"("batch_id");

-- AddForeignKey
ALTER TABLE "material_usage" ADD CONSTRAINT "material_usage_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "cost_import_batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "material_usage" ADD CONSTRAINT "material_usage_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
