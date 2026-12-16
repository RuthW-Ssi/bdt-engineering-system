-- Capacity Planning R1 (S31-CP-01, 2026-12-20): rough-cut capacity per plant-year scenario — demand lines from the sales plan,
-- capacity per stage, make-or-buy decision per line × stage (× month), vendors. Std values (stage shares, throughput, hours,
-- THB/t ...) are NOT stored here: they are cost_rate rows under CAP-* codes. New tables only; no existing table is altered.
-- Seeds: 5 stages (PAINT has no capacity/shares until the plant confirms) and vendors NP, CSL (no capacity).
-- Plan: capacity-planning/dev-plan-v1.md §3.
-- Rollback:
--   DROP TABLE "cap_decision", "cap_capacity", "cap_demand_line", "cap_vendor", "cap_scenario", "cap_stage" CASCADE;

-- CreateTable
CREATE TABLE "cap_stage" (
    "id" SERIAL NOT NULL,
    "code" VARCHAR(12) NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "name_th" VARCHAR(60) NOT NULL,
    "seq" INTEGER NOT NULL,
    "department" VARCHAR(30) NOT NULL,
    "workcenter_id" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "cap_stage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cap_scenario" (
    "id" SERIAL NOT NULL,
    "plant" VARCHAR(10) NOT NULL DEFAULT 'BIF',
    "year" INTEGER NOT NULL,
    "version" INTEGER NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "status" VARCHAR(12) NOT NULL DEFAULT 'DRAFT',
    "period_from" VARCHAR(7) NOT NULL,
    "period_to" VARCHAR(7) NOT NULL,
    "prod_offset_months" INTEGER NOT NULL DEFAULT 1,
    "priority_rule" VARCHAR(12) NOT NULL DEFAULT 'GP_DESC',
    "rate_as_of" DATE NOT NULL,
    "copied_from_id" INTEGER,
    "source_file" VARCHAR(255),
    "source_sheet" VARCHAR(60),
    "source_checksum" VARCHAR(64),
    "imported_at" TIMESTAMPTZ,
    "result_snapshot" JSONB,
    "approved_uid" INTEGER,
    "approved_at" TIMESTAMPTZ,
    "create_uid" INTEGER,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "write_uid" INTEGER,
    "write_date" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "cap_scenario_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cap_demand_line" (
    "id" SERIAL NOT NULL,
    "scenario_id" INTEGER NOT NULL,
    "line_no" INTEGER NOT NULL,
    "origin" VARCHAR(8) NOT NULL,
    "project_id" INTEGER,
    "name" VARCHAR(200) NOT NULL,
    "customer_name" VARCHAR(200),
    "product_type" VARCHAR(20) NOT NULL,
    "stage_profile" VARCHAR(20) NOT NULL,
    "firmness" VARCHAR(8) NOT NULL,
    "tons_total" DECIMAL(14,3),
    "value_mb_total" DECIMAL(14,4),
    "value_mb_plan" DECIMAL(14,4),
    "gp_pct" DECIMAL(6,4),
    "tons_plan" DECIMAL(14,3),
    "tons_basis" VARCHAR(12),
    "tons_source" VARCHAR(255),
    "monthly_revenue" JSONB NOT NULL DEFAULT '{}',
    "priority_rank" INTEGER,
    "note" VARCHAR(255),
    "write_uid" INTEGER,
    "write_date" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "cap_demand_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cap_capacity" (
    "id" SERIAL NOT NULL,
    "scenario_id" INTEGER NOT NULL,
    "stage_id" INTEGER NOT NULL,
    "period" VARCHAR(7) NOT NULL DEFAULT 'ALL',
    "method" VARCHAR(6) NOT NULL,
    "rate_kg_h" DECIMAL(12,3),
    "machines" DECIMAL(5,2),
    "shifts" DECIMAL(3,1),
    "hours_per_shift" DECIMAL(5,2),
    "work_days" DECIMAL(5,2),
    "utilization" DECIMAL(5,4),
    "direct_ton" DECIMAL(14,3),
    "basis" VARCHAR(12) NOT NULL,
    "source_ref" VARCHAR(255) NOT NULL,
    "note" VARCHAR(255),
    "write_uid" INTEGER,
    "write_date" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "cap_capacity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cap_decision" (
    "id" SERIAL NOT NULL,
    "line_id" INTEGER NOT NULL,
    "stage_id" INTEGER NOT NULL,
    "period" VARCHAR(7) NOT NULL DEFAULT 'ALL',
    "inhouse_pct" DECIMAL(7,4) NOT NULL,
    "vendor_id" INTEGER,
    "origin" VARCHAR(6) NOT NULL,
    "note" VARCHAR(255),
    "write_uid" INTEGER,
    "write_date" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "cap_decision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cap_vendor" (
    "id" SERIAL NOT NULL,
    "code" VARCHAR(12) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "partner_id" INTEGER,
    "capacity_ton_month" DECIMAL(14,3),
    "basis" VARCHAR(12),
    "source_ref" VARCHAR(255),
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "cap_vendor_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cap_stage_code_key" ON "cap_stage"("code");

-- CreateIndex
CREATE UNIQUE INDEX "cap_scenario_plant_year_version_key" ON "cap_scenario"("plant", "year", "version");

-- CreateIndex
CREATE INDEX "cap_demand_line_scenario_id_line_no_idx" ON "cap_demand_line"("scenario_id", "line_no");

-- CreateIndex
CREATE UNIQUE INDEX "cap_capacity_scenario_id_stage_id_period_key" ON "cap_capacity"("scenario_id", "stage_id", "period");

-- CreateIndex
CREATE UNIQUE INDEX "cap_decision_line_id_stage_id_period_key" ON "cap_decision"("line_id", "stage_id", "period");

-- CreateIndex
CREATE UNIQUE INDEX "cap_vendor_code_key" ON "cap_vendor"("code");

-- AddForeignKey
ALTER TABLE "cap_stage" ADD CONSTRAINT "cap_stage_workcenter_id_fkey" FOREIGN KEY ("workcenter_id") REFERENCES "mrp_workcenter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cap_scenario" ADD CONSTRAINT "cap_scenario_copied_from_id_fkey" FOREIGN KEY ("copied_from_id") REFERENCES "cap_scenario"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cap_demand_line" ADD CONSTRAINT "cap_demand_line_scenario_id_fkey" FOREIGN KEY ("scenario_id") REFERENCES "cap_scenario"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cap_demand_line" ADD CONSTRAINT "cap_demand_line_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cap_capacity" ADD CONSTRAINT "cap_capacity_scenario_id_fkey" FOREIGN KEY ("scenario_id") REFERENCES "cap_scenario"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cap_capacity" ADD CONSTRAINT "cap_capacity_stage_id_fkey" FOREIGN KEY ("stage_id") REFERENCES "cap_stage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cap_decision" ADD CONSTRAINT "cap_decision_line_id_fkey" FOREIGN KEY ("line_id") REFERENCES "cap_demand_line"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cap_decision" ADD CONSTRAINT "cap_decision_stage_id_fkey" FOREIGN KEY ("stage_id") REFERENCES "cap_stage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cap_decision" ADD CONSTRAINT "cap_decision_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "cap_vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cap_vendor" ADD CONSTRAINT "cap_vendor_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "res_partner"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Checks (status / enum columns are VARCHAR + CHECK, as elsewhere in this schema)
ALTER TABLE "cap_scenario" ADD CONSTRAINT "cap_scenario_status_check" CHECK ("status" IN ('DRAFT', 'APPROVED', 'SUPERSEDED', 'ARCHIVED')),
  ADD CONSTRAINT "cap_scenario_priority_rule_check" CHECK ("priority_rule" IN ('GP_DESC', 'THBT_DESC', 'MANUAL')),
  ADD CONSTRAINT "cap_scenario_period_check" CHECK ("period_from" ~ '^\d{4}-(0[1-9]|1[0-2])$' AND "period_to" ~ '^\d{4}-(0[1-9]|1[0-2])$' AND "period_from" <= "period_to"),
  ADD CONSTRAINT "cap_scenario_offset_check" CHECK ("prod_offset_months" BETWEEN 0 AND 12);
ALTER TABLE "cap_demand_line" ADD CONSTRAINT "cap_demand_line_origin_check" CHECK ("origin" IN ('IMPORT', 'MANUAL')),
  ADD CONSTRAINT "cap_demand_line_firmness_check" CHECK ("firmness" IN ('FIRM', 'TARGET')),
  ADD CONSTRAINT "cap_demand_line_tons_basis_check" CHECK ("tons_basis" IS NULL OR "tons_basis" IN ('FILE_RATIO', 'THB_PER_TON', 'MANUAL'));
ALTER TABLE "cap_capacity" ADD CONSTRAINT "cap_capacity_method_check" CHECK ("method" IN ('RATE', 'DIRECT')),
  ADD CONSTRAINT "cap_capacity_basis_check" CHECK ("basis" IN ('ASSUMPTION', 'ACTUAL', 'STUDY', 'QUOTE')),
  ADD CONSTRAINT "cap_capacity_source_check" CHECK (length(btrim("source_ref")) > 0),
  ADD CONSTRAINT "cap_capacity_period_check" CHECK ("period" = 'ALL' OR "period" ~ '^\d{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "cap_decision" ADD CONSTRAINT "cap_decision_pct_check" CHECK ("inhouse_pct" >= 0 AND "inhouse_pct" <= 100),
  ADD CONSTRAINT "cap_decision_origin_check" CHECK ("origin" IN ('MANUAL', 'AUTO')),
  ADD CONSTRAINT "cap_decision_period_check" CHECK ("period" = 'ALL' OR "period" ~ '^\d{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "cap_vendor" ADD CONSTRAINT "cap_vendor_basis_check" CHECK ("basis" IS NULL OR "basis" IN ('ASSUMPTION', 'ACTUAL', 'STUDY', 'QUOTE')),
  ADD CONSTRAINT "cap_vendor_capacity_source_check" CHECK ("capacity_ton_month" IS NULL OR ("basis" IS NOT NULL AND "source_ref" IS NOT NULL));

-- One APPROVED scenario (= master plan) per plant-year, enforced by the DB (not in schema.prisma: Prisma has no partial index)
CREATE UNIQUE INDEX "cap_scenario_one_approved" ON "cap_scenario"("plant", "year") WHERE "status" = 'APPROVED';

-- Seed: stages + vendors
INSERT INTO "cap_stage" ("code", "name", "name_th", "seq", "department") VALUES
  ('PLATE_CUT', 'Plate cutting (CNC)', 'ตัดเพลท CNC', 10, 'PART'),
  ('PIPE_CUT', 'Pipe cutting (CNC)', 'ตัดท่อ CNC', 20, 'PART'),
  ('BUILD_UP', 'Build-up (SAW)', 'Build-up (SAW)', 30, 'PART'),
  ('FIT_WELD', 'Fit-up & welding', 'Fit-up และเชื่อม', 40, 'ASSEMBLY'),
  ('PAINT', 'Painting', 'พ่นสี', 50, 'PAINT')
ON CONFLICT ("code") DO NOTHING;
INSERT INTO "cap_vendor" ("code", "name") VALUES ('NP', 'NP'), ('CSL', 'CSL') ON CONFLICT ("code") DO NOTHING;
