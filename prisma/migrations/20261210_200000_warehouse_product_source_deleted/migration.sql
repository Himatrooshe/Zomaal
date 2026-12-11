-- Products: record where each warehouse product came from (edit lock for
-- products imported from an ecom store) and support soft delete.
-- Additive only: a new enum, two new columns with safe defaults, one index.

-- CreateEnum
CREATE TYPE "WarehouseProductSource" AS ENUM ('MANUAL', 'SHOPIFY', 'YOUCAN', 'LIGHTFUNNELS');

-- AlterTable
ALTER TABLE "WarehouseProduct" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "source" "WarehouseProductSource" NOT NULL DEFAULT 'MANUAL';

-- Backfill: platform imports were the only products created with an
-- "import:<PLATFORM>:<externalId>" idempotency key. Everything else
-- (manual create, bundles) keeps the MANUAL default. Re-running this
-- UPDATE is harmless: it only rewrites rows to the same value.
UPDATE "WarehouseProduct"
SET "source" = CASE split_part("idempotencyKey", ':', 2)
    WHEN 'SHOPIFY' THEN 'SHOPIFY'::"WarehouseProductSource"
    WHEN 'YOUCAN' THEN 'YOUCAN'::"WarehouseProductSource"
    WHEN 'LIGHTFUNNELS' THEN 'LIGHTFUNNELS'::"WarehouseProductSource"
  END
WHERE "idempotencyKey" LIKE 'import:%'
  AND split_part("idempotencyKey", ':', 2) IN ('SHOPIFY', 'YOUCAN', 'LIGHTFUNNELS');

-- CreateIndex
CREATE INDEX "WarehouseProduct_storeId_deletedAt_idx" ON "WarehouseProduct"("storeId", "deletedAt");
