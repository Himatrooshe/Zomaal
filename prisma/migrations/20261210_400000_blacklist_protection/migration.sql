-- CreateEnum
CREATE TYPE "BlacklistProtectionMode" AS ENUM ('AUTO_CANCEL', 'ASK_FIRST', 'WARN_ONLY');

-- CreateEnum
CREATE TYPE "BlacklistedOrderStatus" AS ENUM ('PENDING', 'SENT_ANYWAY', 'CANCELLED', 'WARNED');

-- AlterTable
ALTER TABLE "BlacklistSettings" ADD COLUMN     "protectionEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "protectionMode" "BlacklistProtectionMode" NOT NULL DEFAULT 'ASK_FIRST';

-- CreateTable
CREATE TABLE "BlacklistedOrder" (
    "id" TEXT NOT NULL,
    "status" "BlacklistedOrderStatus" NOT NULL,
    "automatic" BOOLEAN NOT NULL DEFAULT false,
    "decidedAt" TIMESTAMP(3),
    "decidedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,

    CONSTRAINT "BlacklistedOrder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "BlacklistedOrder_orderId_key" ON "BlacklistedOrder"("orderId");

-- CreateIndex
CREATE INDEX "BlacklistedOrder_storeId_status_idx" ON "BlacklistedOrder"("storeId", "status");

-- CreateIndex
CREATE INDEX "BlacklistedOrder_customerId_idx" ON "BlacklistedOrder"("customerId");

-- AddForeignKey
ALTER TABLE "BlacklistedOrder" ADD CONSTRAINT "BlacklistedOrder_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlacklistedOrder" ADD CONSTRAINT "BlacklistedOrder_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "EcommerceOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlacklistedOrder" ADD CONSTRAINT "BlacklistedOrder_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
