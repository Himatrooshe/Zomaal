-- Purchases + Packaging updates (S6): purchase photos, Shop-linked packaging
-- Auto Order settings and attempt log. Additive only.

-- CreateEnum
CREATE TYPE "PackagingAutoOrderStatus" AS ENUM ('PLACED', 'FAILED');

-- AlterEnum
ALTER TYPE "MediaAssetPurpose" ADD VALUE 'PURCHASE_IMAGE';

-- AlterTable
ALTER TABLE "MediaAsset" ADD COLUMN     "merchantPurchaseId" TEXT;

-- AlterTable
ALTER TABLE "PackagingMaterial" ADD COLUMN     "autoOrderArmedAt" TIMESTAMP(3),
ADD COLUMN     "autoOrderEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "autoOrderQuantity" INTEGER;

-- CreateTable
CREATE TABLE "PackagingAutoOrder" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "packagingMaterialId" TEXT NOT NULL,
    "status" "PackagingAutoOrderStatus" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "shopOrderId" TEXT,
    "failureCode" TEXT,
    "failureMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PackagingAutoOrder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PackagingAutoOrder_shopOrderId_key" ON "PackagingAutoOrder"("shopOrderId");

-- CreateIndex
CREATE INDEX "PackagingAutoOrder_packagingMaterialId_createdAt_idx" ON "PackagingAutoOrder"("packagingMaterialId", "createdAt");

-- CreateIndex
CREATE INDEX "PackagingAutoOrder_storeId_createdAt_idx" ON "PackagingAutoOrder"("storeId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MediaAsset_merchantPurchaseId_key" ON "MediaAsset"("merchantPurchaseId");

-- AddForeignKey
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_merchantPurchaseId_fkey" FOREIGN KEY ("merchantPurchaseId") REFERENCES "MerchantPurchase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackagingAutoOrder" ADD CONSTRAINT "PackagingAutoOrder_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackagingAutoOrder" ADD CONSTRAINT "PackagingAutoOrder_packagingMaterialId_fkey" FOREIGN KEY ("packagingMaterialId") REFERENCES "PackagingMaterial"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackagingAutoOrder" ADD CONSTRAINT "PackagingAutoOrder_shopOrderId_fkey" FOREIGN KEY ("shopOrderId") REFERENCES "ShopOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
