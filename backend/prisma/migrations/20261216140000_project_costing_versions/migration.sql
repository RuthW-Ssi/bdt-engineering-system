-- Project costing versions (2026-12-16): V1 budget freeze + standard-rate register.
-- New tables only; no existing table changes, no seed data.

-- CreateTable
CREATE TABLE "cost_version" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "code" VARCHAR(4) NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "batch_id" INTEGER,
    "total_amount" DECIMAL(16,2),
    "note" VARCHAR(255),
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cost_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_rate" (
    "id" SERIAL NOT NULL,
    "rate_code" VARCHAR(20) NOT NULL,
    "version" INTEGER NOT NULL,
    "product_type" VARCHAR(80) NOT NULL,
    "process" VARCHAR(80) NOT NULL,
    "workcenter" VARCHAR(120),
    "rate_type" VARCHAR(30) NOT NULL,
    "uom" VARCHAR(20) NOT NULL,
    "value" DECIMAL(18,6) NOT NULL,
    "basis" VARCHAR(12) NOT NULL,
    "source_period" VARCHAR(7),
    "source_ref" VARCHAR(255),
    "sample_size" INTEGER,
    "file_version" VARCHAR(20),
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "status" VARCHAR(10) NOT NULL DEFAULT 'DRAFT',
    "change_note" VARCHAR(255),
    "changed_uid" INTEGER NOT NULL,
    "approved_uid" INTEGER,
    "approved_at" TIMESTAMPTZ,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cost_rate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cost_version_project_id_code_id_idx" ON "cost_version"("project_id", "code", "id");

-- CreateIndex
CREATE INDEX "cost_rate_status_idx" ON "cost_rate"("status");

-- CreateIndex
CREATE UNIQUE INDEX "cost_rate_rate_code_version_key" ON "cost_rate"("rate_code", "version");

-- AddForeignKey
ALTER TABLE "cost_version" ADD CONSTRAINT "cost_version_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_version" ADD CONSTRAINT "cost_version_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "cost_import_batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
