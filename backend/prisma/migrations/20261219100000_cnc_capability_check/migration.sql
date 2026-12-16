-- CNC capability check (S30-CAP-B1, 2026-12-19): per-machine capability config, versioned acceptance criteria,
-- capability tests + measurements, and the machine / override / 100% QC columns on pp_cutting_order.
-- New tables only + 6 nullable/defaulted columns; existing rows are not changed. No mcap_machine rows = every machine
-- OFF = Cutting Order issue behaves exactly as before.
-- Plan: part-production/p2-dev-plan.md §2 B, §3 (Capability), §6 Q10–17.
-- Rollback:
--   ALTER TABLE "pp_cutting_order" DROP CONSTRAINT "pp_cutting_order_machine_id_fkey",
--     DROP CONSTRAINT "pp_cutting_order_cap_override_check", DROP CONSTRAINT "pp_cutting_order_qc_100_done_check",
--     DROP COLUMN "machine_id", DROP COLUMN "capability_override_reason", DROP COLUMN "capability_override_uid",
--     DROP COLUMN "qc_100", DROP COLUMN "qc_100_done_uid", DROP COLUMN "qc_100_done_at";
--   DROP TABLE "mcap_measurement", "mcap_test", "mcap_criterion", "mcap_machine" CASCADE;

-- AlterTable
ALTER TABLE "pp_cutting_order" ADD COLUMN     "capability_override_reason" VARCHAR(200),
ADD COLUMN     "capability_override_uid" INTEGER,
ADD COLUMN     "machine_id" INTEGER,
ADD COLUMN     "qc_100" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "qc_100_done_at" TIMESTAMPTZ,
ADD COLUMN     "qc_100_done_uid" INTEGER;

-- CreateTable
CREATE TABLE "mcap_machine" (
    "machine_id" INTEGER NOT NULL,
    "mode" VARCHAR(8) NOT NULL DEFAULT 'OFF',
    "technologies" VARCHAR(12)[],
    "workcenter_id" INTEGER,
    "consumable_changed_at" TIMESTAMPTZ,
    "write_uid" INTEGER,
    "write_date" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "mcap_machine_pkey" PRIMARY KEY ("machine_id")
);

-- CreateTable
CREATE TABLE "mcap_criterion" (
    "id" SERIAL NOT NULL,
    "level" VARCHAR(8) NOT NULL,
    "technology" VARCHAR(12) NOT NULL,
    "thick_min_mm" DECIMAL(6,2),
    "thick_max_mm" DECIMAL(6,2),
    "metric" VARCHAR(24) NOT NULL,
    "unit" VARCHAR(8) NOT NULL,
    "eval" VARCHAR(8) NOT NULL,
    "pass_base" DECIMAL(8,3),
    "pass_per_thk" DECIMAL(8,3) NOT NULL DEFAULT 0,
    "limited_base" DECIMAL(8,3),
    "limited_per_thk" DECIMAL(8,3) NOT NULL DEFAULT 0,
    "min_readings" INTEGER NOT NULL DEFAULT 1,
    "basis" VARCHAR(10) NOT NULL,
    "source_ref" VARCHAR(120),
    "version" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "valid_from" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "create_uid" INTEGER,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcap_criterion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcap_test" (
    "id" SERIAL NOT NULL,
    "machine_id" INTEGER NOT NULL,
    "level" VARCHAR(8) NOT NULL,
    "technology" VARCHAR(12) NOT NULL,
    "thick_mm" DECIMAL(6,2) NOT NULL,
    "trigger" VARCHAR(14) NOT NULL,
    "tested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "shift_date" DATE NOT NULL,
    "operator_uid" INTEGER NOT NULL,
    "photo_key" VARCHAR(300) NOT NULL,
    "result" VARCHAR(8) NOT NULL,
    "max_reliable_len_mm" DECIMAL(10,1),
    "criteria_snapshot" JSONB NOT NULL,
    "suspect" VARCHAR(20),
    "qc_status" VARCHAR(10) NOT NULL DEFAULT 'NONE',
    "qc_result" VARCHAR(8),
    "qc_uid" INTEGER,
    "qc_at" TIMESTAMPTZ,
    "void_uid" INTEGER,
    "void_at" TIMESTAMPTZ,
    "void_reason" VARCHAR(200),

    CONSTRAINT "mcap_test_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcap_measurement" (
    "id" SERIAL NOT NULL,
    "test_id" INTEGER NOT NULL,
    "source" VARCHAR(8) NOT NULL,
    "metric" VARCHAR(24) NOT NULL,
    "sample_no" SMALLINT NOT NULL,
    "nominal" DECIMAL(10,3),
    "measured" DECIMAL(10,3) NOT NULL,
    "verdict" VARCHAR(8) NOT NULL,

    CONSTRAINT "mcap_measurement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mcap_criterion_level_technology_active_idx" ON "mcap_criterion"("level", "technology", "active");

-- CreateIndex
CREATE INDEX "mcap_test_machine_id_technology_level_tested_at_idx" ON "mcap_test"("machine_id", "technology", "level", "tested_at" DESC);

-- CreateIndex
CREATE INDEX "mcap_test_qc_status_idx" ON "mcap_test"("qc_status");

-- CreateIndex (one photo proves one test — a reused photo key is refused, S30-CAP-AUD #4)
CREATE UNIQUE INDEX "mcap_test_photo_key_key" ON "mcap_test"("photo_key");

-- CreateIndex
CREATE UNIQUE INDEX "mcap_measurement_test_id_source_metric_sample_no_key" ON "mcap_measurement"("test_id", "source", "metric", "sample_no");

-- CreateIndex
CREATE INDEX "pp_cutting_order_machine_id_idx" ON "pp_cutting_order"("machine_id");

-- AddForeignKey
ALTER TABLE "pp_cutting_order" ADD CONSTRAINT "pp_cutting_order_machine_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "equipment_resource"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcap_machine" ADD CONSTRAINT "mcap_machine_machine_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "equipment_resource"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcap_machine" ADD CONSTRAINT "mcap_machine_workcenter_id_fkey" FOREIGN KEY ("workcenter_id") REFERENCES "mrp_workcenter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcap_test" ADD CONSTRAINT "mcap_test_machine_id_fkey" FOREIGN KEY ("machine_id") REFERENCES "equipment_resource"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mcap_measurement" ADD CONSTRAINT "mcap_measurement_test_id_fkey" FOREIGN KEY ("test_id") REFERENCES "mcap_test"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CHECK constraints (not expressible in schema.prisma)
ALTER TABLE "mcap_machine" ADD CONSTRAINT "mcap_machine_mode_check" CHECK ("mode" IN ('OFF', 'WARN', 'ENFORCE'));
ALTER TABLE "mcap_machine" ADD CONSTRAINT "mcap_machine_technologies_check"
    CHECK ("technologies" <@ ARRAY['PLASMA', 'GAS', 'PIPE_PLASMA', 'DRILL']::VARCHAR(12)[]);

ALTER TABLE "mcap_criterion" ADD CONSTRAINT "mcap_criterion_level_check" CHECK ("level" IN ('QUICK', 'WEEKLY', 'MONTHLY'));
ALTER TABLE "mcap_criterion" ADD CONSTRAINT "mcap_criterion_technology_check" CHECK ("technology" IN ('PLASMA', 'GAS', 'PIPE_PLASMA', 'DRILL'));
ALTER TABLE "mcap_criterion" ADD CONSTRAINT "mcap_criterion_eval_check" CHECK ("eval" IN ('ABS_DEV', 'MAX', 'RANGE'));
ALTER TABLE "mcap_criterion" ADD CONSTRAINT "mcap_criterion_basis_check" CHECK ("basis" IN ('ASSUMPTION', 'STANDARD', 'STUDY'));
ALTER TABLE "mcap_criterion" ADD CONSTRAINT "mcap_criterion_min_readings_check" CHECK ("min_readings" BETWEEN 1 AND 50);
ALTER TABLE "mcap_criterion" ADD CONSTRAINT "mcap_criterion_version_check" CHECK ("version" >= 1);
ALTER TABLE "mcap_criterion" ADD CONSTRAINT "mcap_criterion_band_check"
    CHECK ("thick_min_mm" IS NULL OR "thick_max_mm" IS NULL OR "thick_min_mm" <= "thick_max_mm");
-- both limits or neither (null = recorded only)
ALTER TABLE "mcap_criterion" ADD CONSTRAINT "mcap_criterion_limits_check" CHECK (("pass_base" IS NULL) = ("limited_base" IS NULL));

ALTER TABLE "mcap_test" ADD CONSTRAINT "mcap_test_level_check" CHECK ("level" IN ('QUICK', 'WEEKLY', 'MONTHLY'));
ALTER TABLE "mcap_test" ADD CONSTRAINT "mcap_test_technology_check" CHECK ("technology" IN ('PLASMA', 'GAS', 'PIPE_PLASMA', 'DRILL'));
ALTER TABLE "mcap_test" ADD CONSTRAINT "mcap_test_trigger_check"
    CHECK ("trigger" IN ('SHIFT_START', 'CONSUMABLE', 'SCHEDULED', 'AFTER_REPAIR', 'RETEST'));
ALTER TABLE "mcap_test" ADD CONSTRAINT "mcap_test_result_check" CHECK ("result" IN ('PASS', 'LIMITED', 'FAIL'));
ALTER TABLE "mcap_test" ADD CONSTRAINT "mcap_test_qc_result_check" CHECK ("qc_result" IS NULL OR "qc_result" IN ('PASS', 'LIMITED', 'FAIL'));
ALTER TABLE "mcap_test" ADD CONSTRAINT "mcap_test_qc_status_check" CHECK ("qc_status" IN ('NONE', 'PENDING', 'CONFIRMED', 'MISMATCH'));
-- QC done ⇔ who/when/what recorded
ALTER TABLE "mcap_test" ADD CONSTRAINT "mcap_test_qc_done_check"
    CHECK (("qc_status" IN ('CONFIRMED', 'MISMATCH')) = ("qc_uid" IS NOT NULL AND "qc_at" IS NOT NULL AND "qc_result" IS NOT NULL));
ALTER TABLE "mcap_test" ADD CONSTRAINT "mcap_test_void_check"
    CHECK (("void_at" IS NULL) = ("void_uid" IS NULL) AND ("void_at" IS NULL) = ("void_reason" IS NULL));
ALTER TABLE "mcap_test" ADD CONSTRAINT "mcap_test_suspect_check" CHECK ("suspect" IS NULL OR "suspect" IN ('IDENTICAL_VALUES'));
ALTER TABLE "mcap_test" ADD CONSTRAINT "mcap_test_photo_key_check"
    CHECK ("photo_key" LIKE 'capability/%' AND "photo_key" NOT LIKE '%..%');
ALTER TABLE "mcap_test" ADD CONSTRAINT "mcap_test_thick_check" CHECK ("thick_mm" > 0);

ALTER TABLE "mcap_measurement" ADD CONSTRAINT "mcap_measurement_source_check" CHECK ("source" IN ('OPERATOR', 'QC'));
ALTER TABLE "mcap_measurement" ADD CONSTRAINT "mcap_measurement_verdict_check" CHECK ("verdict" IN ('PASS', 'LIMITED', 'FAIL', 'INFO'));
ALTER TABLE "mcap_measurement" ADD CONSTRAINT "mcap_measurement_sample_check" CHECK ("sample_no" >= 1);

ALTER TABLE "pp_cutting_order" ADD CONSTRAINT "pp_cutting_order_cap_override_check"
    CHECK (("capability_override_reason" IS NULL) = ("capability_override_uid" IS NULL)
       AND ("capability_override_reason" IS NULL OR "machine_id" IS NOT NULL));
ALTER TABLE "pp_cutting_order" ADD CONSTRAINT "pp_cutting_order_qc_100_done_check"
    CHECK (("qc_100_done_at" IS NULL) = ("qc_100_done_uid" IS NULL) AND ("qc_100_done_at" IS NULL OR "qc_100"));

-- Criteria seed (§6 Q11) — basis ASSUMPTION, to be approved by QC before any machine is set to ENFORCE.
-- Size ±1.0 pass / ±2.0 limited; squareness u ≤ 0.8 + 0.02 t pass, ≤ 1.2 + 0.035 t limited (ISO 9013 range 4/5,
-- from memory, unverified); weekly error 0.5 / 1.0 mm per metre. Kerf (RANGE) and the metrics without a number in Q11
-- have no limits yet: their readings are recorded (verdict INFO) for the machine profile, not judged.
-- Skipped when any criterion already exists (re-run safe).
INSERT INTO "mcap_criterion" ("level", "technology", "metric", "unit", "eval", "pass_base", "pass_per_thk", "limited_base", "limited_per_thk", "min_readings", "basis", "source_ref")
SELECT v.* FROM (VALUES
    -- QUICK: test piece per shift (plate cutters)
    ('QUICK',   'PLASMA',      'KERF_MM',            'mm',   'RANGE',   NULL::DECIMAL, 0::DECIMAL, NULL::DECIMAL, 0::DECIMAL, 1, 'ASSUMPTION', 'Q11: kerf range empty until measured'),
    ('QUICK',   'PLASMA',      'SIZE_DEV_MM',        'mm',   'ABS_DEV', 1.0,  0,     2.0,  0,     2, 'ASSUMPTION', 'Q11: size ±1.0 / ±2.0'),
    ('QUICK',   'PLASMA',      'SQUARENESS_MM',      'mm',   'MAX',     0.8,  0.02,  1.2,  0.035, 1, 'ASSUMPTION', 'Q11: ISO 9013 range 4/5 (unverified)'),
    ('QUICK',   'GAS',         'KERF_MM',            'mm',   'RANGE',   NULL, 0,     NULL, 0,     1, 'ASSUMPTION', 'Q11: kerf range empty until measured'),
    ('QUICK',   'GAS',         'SIZE_DEV_MM',        'mm',   'ABS_DEV', 1.0,  0,     2.0,  0,     2, 'ASSUMPTION', 'Q11: size ±1.0 / ±2.0'),
    ('QUICK',   'GAS',         'SQUARENESS_MM',      'mm',   'MAX',     0.8,  0.02,  1.2,  0.035, 1, 'ASSUMPTION', 'Q11: ISO 9013 range 4/5 (unverified)'),
    ('QUICK',   'PIPE_PLASMA', 'KERF_MM',            'mm',   'RANGE',   NULL, 0,     NULL, 0,     1, 'ASSUMPTION', 'Q11: kerf range empty until measured'),
    ('QUICK',   'PIPE_PLASMA', 'SIZE_DEV_MM',        'mm',   'ABS_DEV', 1.0,  0,     2.0,  0,     2, 'ASSUMPTION', 'Q11: size ±1.0 / ±2.0'),
    ('QUICK',   'DRILL',       'HOLE_DIA_DEV_MM',    'mm',   'ABS_DEV', NULL, 0,     NULL, 0,     2, 'ASSUMPTION', 'no number yet — recorded only'),
    ('QUICK',   'DRILL',       'HOLE_POS_DEV_MM',    'mm',   'ABS_DEV', NULL, 0,     NULL, 0,     2, 'ASSUMPTION', 'no number yet — recorded only'),
    -- WEEKLY: long test cut (plate cutters)
    ('WEEKLY',  'PLASMA',      'ERR_PER_M_MM',       'mm/m', 'MAX',     0.5,  0,     1.0,  0,     1, 'ASSUMPTION', 'Q11: weekly 0.5 / 1.0 mm per metre'),
    ('WEEKLY',  'PLASMA',      'STRAIGHTNESS_MM',    'mm',   'MAX',     NULL, 0,     NULL, 0,     1, 'ASSUMPTION', 'no number yet — recorded only'),
    ('WEEKLY',  'PLASMA',      'AXIS_SQUARENESS_MM', 'mm',   'MAX',     NULL, 0,     NULL, 0,     1, 'ASSUMPTION', 'no number yet — recorded only'),
    ('WEEKLY',  'PLASMA',      'REPEAT_MM',          'mm',   'MAX',     NULL, 0,     NULL, 0,     1, 'ASSUMPTION', 'no number yet — recorded only'),
    ('WEEKLY',  'GAS',         'ERR_PER_M_MM',       'mm/m', 'MAX',     0.5,  0,     1.0,  0,     1, 'ASSUMPTION', 'Q11: weekly 0.5 / 1.0 mm per metre'),
    ('WEEKLY',  'GAS',         'STRAIGHTNESS_MM',    'mm',   'MAX',     NULL, 0,     NULL, 0,     1, 'ASSUMPTION', 'no number yet — recorded only'),
    ('WEEKLY',  'GAS',         'AXIS_SQUARENESS_MM', 'mm',   'MAX',     NULL, 0,     NULL, 0,     1, 'ASSUMPTION', 'no number yet — recorded only'),
    ('WEEKLY',  'GAS',         'REPEAT_MM',          'mm',   'MAX',     NULL, 0,     NULL, 0,     1, 'ASSUMPTION', 'no number yet — recorded only'),
    -- MONTHLY: EN 1090-2 style, four samples; SURFACE_OK 1 = acceptable, 0 = not (RANGE 1..1)
    ('MONTHLY', 'PLASMA',      'SQUARENESS_MM',      'mm',   'MAX',     0.8,  0.02,  1.2,  0.035, 4, 'ASSUMPTION', 'Q11: ISO 9013 range 4/5 (unverified)'),
    ('MONTHLY', 'PLASMA',      'SIZE_DEV_MM',        'mm',   'ABS_DEV', 1.0,  0,     2.0,  0,     4, 'ASSUMPTION', 'Q11: size ±1.0 / ±2.0'),
    ('MONTHLY', 'PLASMA',      'SURFACE_OK',         'bool', 'RANGE',   1,    0,     1,    0,     4, 'ASSUMPTION', 'EN 1090-2 visual: 1 ok / 0 not'),
    ('MONTHLY', 'GAS',         'SQUARENESS_MM',      'mm',   'MAX',     0.8,  0.02,  1.2,  0.035, 4, 'ASSUMPTION', 'Q11: ISO 9013 range 4/5 (unverified)'),
    ('MONTHLY', 'GAS',         'SIZE_DEV_MM',        'mm',   'ABS_DEV', 1.0,  0,     2.0,  0,     4, 'ASSUMPTION', 'Q11: size ±1.0 / ±2.0'),
    ('MONTHLY', 'GAS',         'SURFACE_OK',         'bool', 'RANGE',   1,    0,     1,    0,     4, 'ASSUMPTION', 'EN 1090-2 visual: 1 ok / 0 not')
) AS v("level", "technology", "metric", "unit", "eval", "pass_base", "pass_per_thk", "limited_base", "limited_per_thk", "min_readings", "basis", "source_ref")
WHERE NOT EXISTS (SELECT 1 FROM "mcap_criterion");
