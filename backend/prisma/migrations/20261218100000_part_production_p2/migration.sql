-- Part Production P2 (2026-12-18): locations, stock-move ledger, web/flange part roles, Kit-BU / Kit-FIT issues,
-- build-up (BU) pieces, per-project kit gate setting. New tables + 2 columns on pp_part_tag + FK pp_plate.location →
-- pp_location.code. Existing rows are not changed; every distinct pp_plate.location gets a pp_location row first,
-- so the FK cannot fail. History rows go to cutting_plan_change (PP_KIT_ISSUE / PP_BU / PP_ROLE / PP_SETTING).
-- Plan: part-production/p2-dev-plan.md §2.
-- Rollback:
--   ALTER TABLE "pp_plate" DROP CONSTRAINT "pp_plate_location_fkey";
--   ALTER TABLE "pp_part_tag" DROP CONSTRAINT "pp_part_tag_kit_location_fkey", DROP CONSTRAINT "pp_part_tag_qty_issued_check",
--     DROP COLUMN "kit_location", DROP COLUMN "qty_issued";
--   DROP TABLE "pp_stock_move", "pp_kit_issue_line", "pp_bu_piece", "pp_kit_issue", "pp_part_role", "pp_project_setting", "pp_location" CASCADE;

-- CreateTable
CREATE TABLE "pp_location" (
    "id" SERIAL NOT NULL,
    "code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "kind" VARCHAR(14) NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "create_uid" INTEGER,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pp_location_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pp_location_code_key" ON "pp_location"("code");

-- CreateIndex
CREATE INDEX "pp_location_kind_idx" ON "pp_location"("kind");

-- Seed: one default location per kind. Codes = the constants in backend/src/modules/part-production/locations.ts
-- (WH/Plate and PP/Staging are the strings P1 already writes to pp_plate.location).
INSERT INTO "pp_location" ("code", "name", "kind", "is_default") VALUES
    ('WH/Plate',    'Plate warehouse',     'PLATE_WH',      true),
    ('PP/Staging',  'Cutting staging',     'PLATE_STAGING', true),
    ('PP/Part-WIP', 'Cut parts (unsorted)', 'PART_WIP',     true),
    ('KIT/Area',    'Kit area',            'KIT',           true),
    ('BU/Line',     'Build-up line',       'BU_WIP',        true),
    ('BU/Stock',    'Build-up stock',      'BU_STOCK',      true),
    ('FIT/WIP',     'Fit-up WIP',          'FIT_WIP',       true)
ON CONFLICT ("code") DO NOTHING;

-- Any other location text already on a plate becomes a (non-default) plate warehouse, so the FK below cannot fail.
INSERT INTO "pp_location" ("code", "name", "kind", "is_default")
SELECT DISTINCT p."location", LEFT(p."location", 80), 'PLATE_WH', false
FROM "pp_plate" p
WHERE NOT EXISTS (SELECT 1 FROM "pp_location" l WHERE l."code" = p."location");

-- AddForeignKey
ALTER TABLE "pp_plate" ADD CONSTRAINT "pp_plate_location_fkey" FOREIGN KEY ("location") REFERENCES "pp_location"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "pp_part_tag" ADD COLUMN     "kit_location" VARCHAR(40),
ADD COLUMN     "qty_issued" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "pp_part_role" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "zone_id" INTEGER NOT NULL,
    "assembly_mark" VARCHAR(60) NOT NULL,
    "part_mark" VARCHAR(60) NOT NULL,
    "role" VARCHAR(8) NOT NULL,
    "source" VARCHAR(8) NOT NULL,
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "write_uid" INTEGER,
    "write_date" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "pp_part_role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pp_kit_issue" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "zone_id" INTEGER NOT NULL,
    "assembly_mark" VARCHAR(60) NOT NULL,
    "bom_assembly_id" INTEGER,
    "stage" VARCHAR(3) NOT NULL,
    "sets" INTEGER NOT NULL,
    "status" VARCHAR(8) NOT NULL DEFAULT 'ISSUED',
    "to_location" VARCHAR(40) NOT NULL,
    "issued_uid" INTEGER NOT NULL,
    "issued_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "void_uid" INTEGER,
    "void_at" TIMESTAMPTZ,
    "void_reason" VARCHAR(200),

    CONSTRAINT "pp_kit_issue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pp_kit_issue_line" (
    "id" SERIAL NOT NULL,
    "issue_id" INTEGER NOT NULL,
    "tag_id" INTEGER,
    "bu_piece_id" INTEGER,
    "part_mark" VARCHAR(60) NOT NULL,
    "qty" INTEGER NOT NULL,

    CONSTRAINT "pp_kit_issue_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pp_bu_piece" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "zone_id" INTEGER NOT NULL,
    "assembly_mark" VARCHAR(60) NOT NULL,
    "bom_assembly_id" INTEGER,
    "kit_issue_id" INTEGER NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'IN_PROCESS',
    "location" VARCHAR(40) NOT NULL,
    "done_uid" INTEGER,
    "done_at" TIMESTAMPTZ,
    "scrap_reason" VARCHAR(200),
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "write_date" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "pp_bu_piece_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pp_stock_move" (
    "id" SERIAL NOT NULL,
    "item_type" VARCHAR(5) NOT NULL,
    "plate_id" INTEGER,
    "tag_id" INTEGER,
    "bu_piece_id" INTEGER,
    "qty" INTEGER NOT NULL,
    "from_location" VARCHAR(40),
    "to_location" VARCHAR(40),
    "reason" VARCHAR(12) NOT NULL,
    "ref_type" VARCHAR(12),
    "ref_id" INTEGER,
    "note" VARCHAR(200),
    "move_uid" INTEGER NOT NULL,
    "move_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pp_stock_move_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pp_project_setting" (
    "project_id" INTEGER NOT NULL,
    "kit_gate_mode" VARCHAR(5) NOT NULL DEFAULT 'OFF',
    "write_uid" INTEGER,
    "write_date" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "pp_project_setting_pkey" PRIMARY KEY ("project_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pp_part_role_project_id_zone_id_assembly_mark_part_mark_key" ON "pp_part_role"("project_id", "zone_id", "assembly_mark", "part_mark");

-- CreateIndex
CREATE INDEX "pp_kit_issue_project_id_zone_id_assembly_mark_stage_idx" ON "pp_kit_issue"("project_id", "zone_id", "assembly_mark", "stage");

-- CreateIndex
CREATE INDEX "pp_kit_issue_line_tag_id_idx" ON "pp_kit_issue_line"("tag_id");

-- CreateIndex
CREATE INDEX "pp_kit_issue_line_bu_piece_id_idx" ON "pp_kit_issue_line"("bu_piece_id");

-- CreateIndex
CREATE UNIQUE INDEX "pp_kit_issue_line_issue_id_tag_id_key" ON "pp_kit_issue_line"("issue_id", "tag_id");

-- CreateIndex
CREATE INDEX "pp_bu_piece_project_id_assembly_mark_status_idx" ON "pp_bu_piece"("project_id", "assembly_mark", "status");

-- CreateIndex
CREATE INDEX "pp_bu_piece_kit_issue_id_idx" ON "pp_bu_piece"("kit_issue_id");

-- CreateIndex
CREATE INDEX "pp_stock_move_plate_id_idx" ON "pp_stock_move"("plate_id");

-- CreateIndex
CREATE INDEX "pp_stock_move_tag_id_idx" ON "pp_stock_move"("tag_id");

-- CreateIndex
CREATE INDEX "pp_stock_move_bu_piece_id_idx" ON "pp_stock_move"("bu_piece_id");

-- CreateIndex
CREATE INDEX "pp_stock_move_to_location_move_at_idx" ON "pp_stock_move"("to_location", "move_at");

-- AddForeignKey
ALTER TABLE "pp_part_tag" ADD CONSTRAINT "pp_part_tag_kit_location_fkey" FOREIGN KEY ("kit_location") REFERENCES "pp_location"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_location" ADD CONSTRAINT "pp_location_create_uid_fkey" FOREIGN KEY ("create_uid") REFERENCES "res_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_part_role" ADD CONSTRAINT "pp_part_role_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_part_role" ADD CONSTRAINT "pp_part_role_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "project_zone"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_part_role" ADD CONSTRAINT "pp_part_role_create_uid_fkey" FOREIGN KEY ("create_uid") REFERENCES "res_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_kit_issue" ADD CONSTRAINT "pp_kit_issue_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_kit_issue" ADD CONSTRAINT "pp_kit_issue_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "project_zone"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_kit_issue" ADD CONSTRAINT "pp_kit_issue_to_location_fkey" FOREIGN KEY ("to_location") REFERENCES "pp_location"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_kit_issue" ADD CONSTRAINT "pp_kit_issue_issued_uid_fkey" FOREIGN KEY ("issued_uid") REFERENCES "res_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_kit_issue_line" ADD CONSTRAINT "pp_kit_issue_line_issue_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "pp_kit_issue"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_kit_issue_line" ADD CONSTRAINT "pp_kit_issue_line_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "pp_part_tag"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_kit_issue_line" ADD CONSTRAINT "pp_kit_issue_line_bu_piece_id_fkey" FOREIGN KEY ("bu_piece_id") REFERENCES "pp_bu_piece"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_bu_piece" ADD CONSTRAINT "pp_bu_piece_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_bu_piece" ADD CONSTRAINT "pp_bu_piece_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "project_zone"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_bu_piece" ADD CONSTRAINT "pp_bu_piece_kit_issue_id_fkey" FOREIGN KEY ("kit_issue_id") REFERENCES "pp_kit_issue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_bu_piece" ADD CONSTRAINT "pp_bu_piece_location_fkey" FOREIGN KEY ("location") REFERENCES "pp_location"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_bu_piece" ADD CONSTRAINT "pp_bu_piece_create_uid_fkey" FOREIGN KEY ("create_uid") REFERENCES "res_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_stock_move" ADD CONSTRAINT "pp_stock_move_plate_id_fkey" FOREIGN KEY ("plate_id") REFERENCES "pp_plate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_stock_move" ADD CONSTRAINT "pp_stock_move_tag_id_fkey" FOREIGN KEY ("tag_id") REFERENCES "pp_part_tag"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_stock_move" ADD CONSTRAINT "pp_stock_move_bu_piece_id_fkey" FOREIGN KEY ("bu_piece_id") REFERENCES "pp_bu_piece"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_stock_move" ADD CONSTRAINT "pp_stock_move_from_location_fkey" FOREIGN KEY ("from_location") REFERENCES "pp_location"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_stock_move" ADD CONSTRAINT "pp_stock_move_to_location_fkey" FOREIGN KEY ("to_location") REFERENCES "pp_location"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_stock_move" ADD CONSTRAINT "pp_stock_move_move_uid_fkey" FOREIGN KEY ("move_uid") REFERENCES "res_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_project_setting" ADD CONSTRAINT "pp_project_setting_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CHECK constraints and partial unique index (not expressible in schema.prisma)
ALTER TABLE "pp_location" ADD CONSTRAINT "pp_location_kind_check"
    CHECK ("kind" IN ('PLATE_WH', 'PLATE_STAGING', 'PART_WIP', 'KIT', 'BU_WIP', 'BU_STOCK', 'FIT_WIP'));
-- A default must be active; at most one default per kind.
ALTER TABLE "pp_location" ADD CONSTRAINT "pp_location_default_active_check"
    CHECK (NOT "is_default" OR "active");
CREATE UNIQUE INDEX "pp_location_default_per_kind_key" ON "pp_location"("kind") WHERE "is_default";

ALTER TABLE "pp_part_tag" ADD CONSTRAINT "pp_part_tag_qty_issued_check"
    CHECK ("qty_issued" BETWEEN 0 AND "qty_sorted");

ALTER TABLE "pp_part_role" ADD CONSTRAINT "pp_part_role_role_check"
    CHECK ("role" IN ('WEB', 'FLANGE', 'FIT'));
ALTER TABLE "pp_part_role" ADD CONSTRAINT "pp_part_role_source_check"
    CHECK ("source" IN ('AUTO', 'MANUAL'));

ALTER TABLE "pp_kit_issue" ADD CONSTRAINT "pp_kit_issue_stage_check"
    CHECK ("stage" IN ('BU', 'FIT'));
ALTER TABLE "pp_kit_issue" ADD CONSTRAINT "pp_kit_issue_sets_check"
    CHECK ("sets" > 0);
ALTER TABLE "pp_kit_issue" ADD CONSTRAINT "pp_kit_issue_status_check"
    CHECK ("status" IN ('ISSUED', 'VOID'));
-- VOID ⇔ void_at set.
ALTER TABLE "pp_kit_issue" ADD CONSTRAINT "pp_kit_issue_void_check"
    CHECK (("status" = 'VOID') = ("void_at" IS NOT NULL));

ALTER TABLE "pp_kit_issue_line" ADD CONSTRAINT "pp_kit_issue_line_qty_check"
    CHECK ("qty" > 0);
-- Exactly one of tag / BU piece; a BU piece line is always qty 1.
ALTER TABLE "pp_kit_issue_line" ADD CONSTRAINT "pp_kit_issue_line_item_check"
    CHECK (num_nonnulls("tag_id", "bu_piece_id") = 1);
ALTER TABLE "pp_kit_issue_line" ADD CONSTRAINT "pp_kit_issue_line_bu_qty_check"
    CHECK ("bu_piece_id" IS NULL OR "qty" = 1);

ALTER TABLE "pp_bu_piece" ADD CONSTRAINT "pp_bu_piece_status_check"
    CHECK ("status" IN ('IN_PROCESS', 'IN_STOCK', 'ISSUED', 'SCRAPPED', 'VOID'));

ALTER TABLE "pp_stock_move" ADD CONSTRAINT "pp_stock_move_item_type_check"
    CHECK ("item_type" IN ('PLATE', 'TAG', 'BU'));
-- Exactly one item id, and it matches item_type.
ALTER TABLE "pp_stock_move" ADD CONSTRAINT "pp_stock_move_item_check"
    CHECK (num_nonnulls("plate_id", "tag_id", "bu_piece_id") = 1
       AND ("item_type" = 'PLATE') = ("plate_id" IS NOT NULL)
       AND ("item_type" = 'TAG') = ("tag_id" IS NOT NULL)
       AND ("item_type" = 'BU') = ("bu_piece_id" IS NOT NULL));
ALTER TABLE "pp_stock_move" ADD CONSTRAINT "pp_stock_move_qty_check"
    CHECK ("qty" > 0);
ALTER TABLE "pp_stock_move" ADD CONSTRAINT "pp_stock_move_ends_check"
    CHECK ("from_location" IS NOT NULL OR "to_location" IS NOT NULL);
ALTER TABLE "pp_stock_move" ADD CONSTRAINT "pp_stock_move_reason_check"
    CHECK ("reason" IN ('ISSUE', 'RELEASE', 'CUT', 'REMNANT', 'SORT', 'KIT_ISSUE', 'KIT_VOID', 'BU_DONE', 'SCRAP', 'TRANSFER'));

ALTER TABLE "pp_project_setting" ADD CONSTRAINT "pp_project_setting_kit_gate_mode_check"
    CHECK ("kit_gate_mode" IN ('OFF', 'WARN', 'BLOCK'));
