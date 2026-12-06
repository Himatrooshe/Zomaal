-- CreateEnum
CREATE TYPE "MetaConversionEventName" AS ENUM ('ORDER_PLACED', 'ORDER_CONFIRMED', 'ORDER_DELIVERED', 'ORDER_CANCELLED');

-- CreateEnum
CREATE TYPE "MetaConversionEventStatus" AS ENUM ('PENDING', 'SENT', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "MetaConversionSettings" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "pixelId" TEXT NOT NULL,
    "pixelName" TEXT,
    "encryptedAccessToken" TEXT NOT NULL,
    "sendOrderPlaced" BOOLEAN NOT NULL DEFAULT true,
    "sendOrderConfirmed" BOOLEAN NOT NULL DEFAULT true,
    "sendOrderDelivered" BOOLEAN NOT NULL DEFAULT true,
    "sendOrderCancelled" BOOLEAN NOT NULL DEFAULT true,
    "trackingStartedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastVerifiedAt" TIMESTAMP(3),
    "lastSentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MetaConversionSettings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MetaConversionEvent" (
    "id" TEXT NOT NULL,
    "eventName" "MetaConversionEventName" NOT NULL,
    "status" "MetaConversionEventStatus" NOT NULL DEFAULT 'PENDING',
    "eventTime" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "rawPayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "storeId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,

    CONSTRAINT "MetaConversionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MetaConversionSettings_storeId_key" ON "MetaConversionSettings"("storeId");

-- CreateIndex
CREATE INDEX "MetaConversionEvent_storeId_status_nextAttemptAt_idx" ON "MetaConversionEvent"("storeId", "status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "MetaConversionEvent_orderId_eventName_key" ON "MetaConversionEvent"("orderId", "eventName");

-- AddForeignKey
ALTER TABLE "MetaConversionSettings" ADD CONSTRAINT "MetaConversionSettings_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaConversionEvent" ADD CONSTRAINT "MetaConversionEvent_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MetaConversionEvent" ADD CONSTRAINT "MetaConversionEvent_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "EcommerceOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

