-- CPP-ST-046 (CPP-D-83, CPP-D-84 a): NC1 files of every BOM upload. Additive only: one new table, its index and FK. No existing table changes.
CREATE TABLE "bom_nc_file" (
    "id" SERIAL NOT NULL,
    "dispatch_id" INTEGER NOT NULL,
    "part_mark" VARCHAR(255) NOT NULL,
    "original_filename" VARCHAR(255) NOT NULL,
    "storage_key" VARCHAR(500) NOT NULL,
    "file_size_bytes" INTEGER NOT NULL,
    "file_checksum_sha256" VARCHAR(64) NOT NULL,
    "create_date" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "bom_nc_file_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "bom_nc_file_dispatch_id_storage_key_key" ON "bom_nc_file"("dispatch_id", "storage_key");
ALTER TABLE "bom_nc_file" ADD CONSTRAINT "bom_nc_file_dispatch_id_fkey" FOREIGN KEY ("dispatch_id") REFERENCES "bom_dispatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
