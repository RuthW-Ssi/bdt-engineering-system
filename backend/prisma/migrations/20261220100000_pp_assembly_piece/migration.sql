-- Part Production — Assembly piece QR (2026-12-20): one row (and one printed QR label) per physical assembly piece.
-- Kit-FIT issue of n sets creates n pieces (serial MAX+1 per project + mark key under PP_KIT_LOCK, never reused);
-- manual generate for assemblies without a Kit-FIT. New table only; existing rows are not changed. Backfill: one ACTIVE
-- piece per set of every ISSUED Kit-FIT issue (VOID issues get none), BU piece paired by line order. Known gap: a
-- backfilled mark with total qty > 999 gets 3-digit codes (none in the local dev DB at write time — check before deploy).
-- Plan: part-production/assembly-qr-dev-plan.md §2.
-- Rollback:
--   DROP TABLE "pp_assembly_piece" CASCADE;
--   DELETE FROM "cutting_plan_change" WHERE "entity" = 'PP_ASM_PIECE';

-- CreateTable
CREATE TABLE "pp_assembly_piece" (
    "id" SERIAL NOT NULL,
    "project_id" INTEGER NOT NULL,
    "zone_id" INTEGER NOT NULL,
    "assembly_mark" VARCHAR(60) NOT NULL,
    "mark_key" VARCHAR(60) NOT NULL,
    "serial_no" INTEGER NOT NULL,
    "code" VARCHAR(70) NOT NULL,
    "bom_assembly_id" INTEGER,
    "kit_issue_id" INTEGER,
    "bu_piece_id" INTEGER,
    "status" VARCHAR(8) NOT NULL DEFAULT 'ACTIVE',
    "void_uid" INTEGER,
    "void_at" TIMESTAMPTZ,
    "void_reason" VARCHAR(200),
    "print_count" INTEGER NOT NULL DEFAULT 0,
    "last_print_at" TIMESTAMPTZ,
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "write_date" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "pp_assembly_piece_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pp_assembly_piece_kit_issue_id_idx" ON "pp_assembly_piece"("kit_issue_id");

-- CreateIndex
CREATE INDEX "pp_assembly_piece_project_id_zone_id_mark_key_status_idx" ON "pp_assembly_piece"("project_id", "zone_id", "mark_key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "pp_assembly_piece_project_id_mark_key_serial_no_key" ON "pp_assembly_piece"("project_id", "mark_key", "serial_no");

-- AddForeignKey
ALTER TABLE "pp_assembly_piece" ADD CONSTRAINT "pp_assembly_piece_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_assembly_piece" ADD CONSTRAINT "pp_assembly_piece_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "project_zone"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_assembly_piece" ADD CONSTRAINT "pp_assembly_piece_kit_issue_id_fkey" FOREIGN KEY ("kit_issue_id") REFERENCES "pp_kit_issue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_assembly_piece" ADD CONSTRAINT "pp_assembly_piece_bu_piece_id_fkey" FOREIGN KEY ("bu_piece_id") REFERENCES "pp_bu_piece"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pp_assembly_piece" ADD CONSTRAINT "pp_assembly_piece_create_uid_fkey" FOREIGN KEY ("create_uid") REFERENCES "res_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CHECK constraints and partial unique index (not expressible in schema.prisma)
ALTER TABLE "pp_assembly_piece" ADD CONSTRAINT "pp_assembly_piece_status_check"
    CHECK ("status" IN ('ACTIVE', 'VOID'));
ALTER TABLE "pp_assembly_piece" ADD CONSTRAINT "pp_assembly_piece_serial_no_check"
    CHECK ("serial_no" > 0);
ALTER TABLE "pp_assembly_piece" ADD CONSTRAINT "pp_assembly_piece_void_check"
    CHECK (("status" = 'VOID') = ("void_at" IS NOT NULL));
-- One ACTIVE assembly piece per BU piece.
CREATE UNIQUE INDEX "pp_assembly_piece_bu_active_key" ON "pp_assembly_piece"("bu_piece_id")
    WHERE "status" = 'ACTIVE' AND "bu_piece_id" IS NOT NULL;

-- Backfill: n sets of each ISSUED Kit-FIT issue → n ACTIVE pieces. Serial per (project, mark key) in issue id then set
-- order; the n-th set takes the issue's n-th BU line (by line id = pick order), else no BU piece. mark_key mirrors
-- markKey() (strip whitespace, upper); code mirrors pieceCode() with the 3-digit minimum.
INSERT INTO "pp_assembly_piece" (
    "project_id", "zone_id", "assembly_mark", "mark_key", "serial_no", "code", "bom_assembly_id", "kit_issue_id",
    "bu_piece_id", "status", "create_uid", "create_date", "write_date"
)
SELECT s."project_id", s."zone_id", btrim(s."assembly_mark"), s."mark_key", s."serial_no",
       btrim(s."assembly_mark") || '/' || lpad(s."serial_no"::text, GREATEST(3, length(s."serial_no"::text)), '0'),
       s."bom_assembly_id", s."id", bu."bu_piece_id", 'ACTIVE', s."issued_uid", s."issued_at", CURRENT_TIMESTAMP
FROM (
    SELECT i."id", i."project_id", i."zone_id", i."assembly_mark", i."bom_assembly_id", i."issued_uid", i."issued_at", g.n,
           k."mark_key",
           (row_number() OVER (PARTITION BY i."project_id", k."mark_key" ORDER BY i."id", g.n))::int AS "serial_no"
    FROM "pp_kit_issue" i
    CROSS JOIN LATERAL generate_series(1, i."sets") AS g(n)
    CROSS JOIN LATERAL (SELECT upper(regexp_replace(i."assembly_mark", '\s+', '', 'g')) AS "mark_key") k
    WHERE i."stage" = 'FIT' AND i."status" = 'ISSUED'
) s
LEFT JOIN (
    SELECT l."issue_id", l."bu_piece_id", row_number() OVER (PARTITION BY l."issue_id" ORDER BY l."id") AS n
    FROM "pp_kit_issue_line" l
    WHERE l."bu_piece_id" IS NOT NULL
) bu ON bu."issue_id" = s."id" AND bu.n = s.n;
