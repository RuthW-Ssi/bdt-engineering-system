-- Project costing, level 1 (UAP2026 PJ 1.1.12, 2026-12-15): cost elements, Excel import batches
-- and cost lines per project (zone optional). New tables only; no existing table changes.
-- Cost elements are a DRAFT list (BSD) — accounting confirms or edits them at UAT.

-- CreateTable
CREATE TABLE "cost_element" (
    "id" SERIAL NOT NULL,
    "code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "category" VARCHAR(20) NOT NULL,
    "is_erection" BOOLEAN NOT NULL DEFAULT false,
    "gl_account" VARCHAR(40),
    "seq" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cost_element_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_import_batch" (
    "id" SERIAL NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "checksum" VARCHAR(64) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'STAGED',
    "row_count" INTEGER NOT NULL DEFAULT 0,
    "error_count" INTEGER NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(16,2) NOT NULL DEFAULT 0,
    "rows" JSONB NOT NULL,
    "errors" JSONB NOT NULL,
    "create_uid" INTEGER NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "posted_uid" INTEGER,
    "posted_at" TIMESTAMPTZ,
    "reverted_uid" INTEGER,
    "reverted_at" TIMESTAMPTZ,

    CONSTRAINT "cost_import_batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_line" (
    "id" SERIAL NOT NULL,
    "batch_id" INTEGER NOT NULL,
    "project_id" INTEGER NOT NULL,
    "zone_id" INTEGER,
    "element_id" INTEGER NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "description" VARCHAR(255),
    "qty" DECIMAL(16,3),
    "uom" VARCHAR(20),
    "amount" DECIMAL(16,2) NOT NULL,
    "gl_account" VARCHAR(40),
    "source_doc" VARCHAR(60),
    "remark" VARCHAR(255),

    CONSTRAINT "cost_line_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cost_element_code_key" ON "cost_element"("code");

-- CreateIndex
CREATE INDEX "cost_import_batch_kind_status_idx" ON "cost_import_batch"("kind", "status");

-- CreateIndex
CREATE INDEX "cost_line_project_id_idx" ON "cost_line"("project_id");

-- CreateIndex
CREATE INDEX "cost_line_batch_id_idx" ON "cost_line"("batch_id");

-- AddForeignKey
ALTER TABLE "cost_line" ADD CONSTRAINT "cost_line_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "cost_import_batch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_line" ADD CONSTRAINT "cost_line_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_line" ADD CONSTRAINT "cost_line_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "project_zone"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_line" ADD CONSTRAINT "cost_line_element_id_fkey" FOREIGN KEY ("element_id") REFERENCES "cost_element"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Seed: draft cost elements (same codes as bdt-costing-data-request-v0.1.xlsx) + revenue for margin.
INSERT INTO "cost_element" ("code", "name", "category", "is_erection", "seq") VALUES
  ('MAT-STL', 'เหล็กโครงสร้างหลัก (H-beam, รูปพรรณ, ท่อ)', 'MATERIAL', false, 10),
  ('MAT-PLT', 'เหล็กแผ่น', 'MATERIAL', false, 20),
  ('MAT-SEC', 'วัสดุรอง: น็อต anchor bolt J-bolt rod', 'MATERIAL', false, 30),
  ('MAT-PNT', 'สีและ fireproof', 'MATERIAL', false, 40),
  ('MAT-WLD', 'ลวดเชื่อม flux แก๊ส', 'MATERIAL', false, 50),
  ('MAT-CON', 'วัสดุสิ้นเปลืองอื่น (ใบตัด หัวตัด)', 'MATERIAL', false, 60),
  ('LAB-DIR', 'ค่าแรงทางตรงโรงงาน', 'LABOR', false, 70),
  ('LAB-OT', 'ค่าล่วงเวลา', 'LABOR', false, 80),
  ('MCH-ENR', 'ไฟฟ้า ลม ออกซิเจน แก๊สตัด', 'MACHINE', false, 90),
  ('MCH-MNT', 'ซ่อมบำรุงเครื่องจักร', 'MACHINE', false, 100),
  ('MCH-DEP', 'ค่าเสื่อมราคาเครื่องจักร', 'MACHINE', false, 110),
  ('OVH-PLT', 'โสหุ้ยโรงงาน (ปันส่วน)', 'OVERHEAD', false, 120),
  ('SUB-FAB', 'จ้างเหมาผลิตภายนอก', 'SUBCON', false, 130),
  ('SUB-PNT', 'จ้างเหมาทาสี / sandblast', 'SUBCON', false, 140),
  ('LOG-TRN', 'ขนส่งไปหน้างาน', 'LOGISTICS', false, 150),
  ('ERC-LAB', 'ค่าแรงติดตั้ง (BTC / ผู้รับเหมา)', 'ERECTION', true, 160),
  ('ERC-EQP', 'เครน boom lift นั่งร้าน', 'ERECTION', true, 170),
  ('ENG-DES', 'ออกแบบ / detail / shop drawing', 'ENGINEERING', false, 180),
  ('PRJ-MGT', 'บริหารโครงการ', 'PROJECT', false, 190),
  ('PRJ-INS', 'ประกันภัย ค้ำประกัน', 'PROJECT', false, 200),
  ('QLT-NCR', 'แก้งาน / NCR', 'QUALITY', false, 210),
  ('SCR-CRD', 'รายได้ขายเศษเหล็ก (ติดลบ)', 'MATERIAL', false, 220),
  ('REV-CTR', 'รายได้ตามสัญญา (ใช้คำนวณกำไร)', 'REVENUE', false, 900);
