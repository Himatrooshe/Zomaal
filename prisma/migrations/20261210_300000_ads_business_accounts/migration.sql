-- CreateEnum
CREATE TYPE "AdsBusinessAccountStatus" AS ENUM ('PENDING_SELECTION', 'ACTIVE', 'REAUTHORIZATION_REQUIRED', 'DISCONNECTED');

-- AlterTable
ALTER TABLE "AdsCampaign" ADD COLUMN     "productId" TEXT,
ADD COLUMN     "productLinkedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "AdsConnection" ADD COLUMN     "businessAccountId" TEXT;

-- CreateTable
CREATE TABLE "AdsBusinessAccount" (
    "id" TEXT NOT NULL,
    "platform" "AdsPlatform" NOT NULL,
    "status" "AdsBusinessAccountStatus" NOT NULL DEFAULT 'PENDING_SELECTION',
    "externalBusinessId" TEXT,
    "name" TEXT,
    "encryptedAccessToken" TEXT,
    "encryptedRefreshToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMP(3),
    "grantedScopes" TEXT,
    "directory" JSONB,
    "directoryFetchedAt" TIMESTAMP(3),
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disconnectedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "storeId" TEXT NOT NULL,

    CONSTRAINT "AdsBusinessAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdsBusinessAccount_storeId_platform_key" ON "AdsBusinessAccount"("storeId", "platform");

-- CreateIndex
CREATE INDEX "AdsCampaign_productId_idx" ON "AdsCampaign"("productId");

-- CreateIndex
CREATE INDEX "AdsConnection_businessAccountId_idx" ON "AdsConnection"("businessAccountId");

-- AddForeignKey
ALTER TABLE "AdsBusinessAccount" ADD CONSTRAINT "AdsBusinessAccount_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdsConnection" ADD CONSTRAINT "AdsConnection_businessAccountId_fkey" FOREIGN KEY ("businessAccountId") REFERENCES "AdsBusinessAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdsCampaign" ADD CONSTRAINT "AdsCampaign_productId_fkey" FOREIGN KEY ("productId") REFERENCES "WarehouseProduct"("id") ON DELETE SET NULL ON UPDATE CASCADE;
