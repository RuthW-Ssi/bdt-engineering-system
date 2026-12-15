-- Project costing level 2 draft (2026-12-15): production output from the plant's Production Report
-- and project name aliases. New tables only; no existing table changes.

-- CreateTable
CREATE TABLE "production_output" (
    "id" SERIAL NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "project_id" INTEGER NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "lot" VARCHAR(120) NOT NULL,
    "process" VARCHAR(160) NOT NULL,
    "pcs" DECIMAL(14,3) NOT NULL DEFAULT 0,
    "kg" DECIMAL(16,3) NOT NULL DEFAULT 0,

    CONSTRAINT "production_output_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_alias" (
    "id" SERIAL NOT NULL,
    "alias" VARCHAR(120) NOT NULL,
    "project_id" INTEGER NOT NULL,
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_alias_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "production_output_project_id_period_idx" ON "production_output"("project_id", "period");

-- CreateIndex
CREATE INDEX "production_output_batch_id_idx" ON "production_output"("batch_id");

-- CreateIndex
CREATE UNIQUE INDEX "project_alias_alias_key" ON "project_alias"("alias");

-- AddForeignKey
ALTER TABLE "production_output" ADD CONSTRAINT "production_output_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "cost_import_batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "production_output" ADD CONSTRAINT "production_output_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_alias" ADD CONSTRAINT "project_alias_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Seed: the plant's Production Report calls 0X224 "Celestica" (only if that project exists).
INSERT INTO "project_alias" ("alias", "project_id", "create_uid")
SELECT 'celestica', "id", "create_uid" FROM "project" WHERE "project_code" = '0X224'
ON CONFLICT ("alias") DO NOTHING;
