-- Guard: courier accounts and parcels move from the owner account to a store.
-- A row whose owner has no store (and, for a parcel, no linked order) has no
-- store to move to. Stop before changing anything rather than delete it; see
-- docs/destructive-migrations.md for how to resolve such rows first.
DO $$
DECLARE
  n bigint;
  orphans bigint := 0;
BEGIN
  SELECT count(*) INTO n FROM "AmeexConnection" t WHERE NOT EXISTS (SELECT 1 FROM "Store" s WHERE s."userId" = t."userId");
  orphans := orphans + n;
  SELECT count(*) INTO n FROM "AmeexShipment" t WHERE NOT EXISTS (SELECT 1 FROM "Store" s WHERE s."userId" = t."userId");
  orphans := orphans + n;
  SELECT count(*) INTO n FROM "ForceLogConnection" t WHERE NOT EXISTS (SELECT 1 FROM "Store" s WHERE s."userId" = t."userId");
  orphans := orphans + n;
  SELECT count(*) INTO n FROM "ForceLogShipment" t WHERE NOT EXISTS (SELECT 1 FROM "Store" s WHERE s."userId" = t."userId") AND NOT EXISTS (SELECT 1 FROM "EcommerceOrderDispatch" d JOIN "EcommerceOrder" o ON o."id" = d."orderId" JOIN "EcommerceConnection" c ON c."id" = o."connectionId" WHERE d."id" = t."dispatchId");
  orphans := orphans + n;
  SELECT count(*) INTO n FROM "OzoneExpressConnection" t WHERE NOT EXISTS (SELECT 1 FROM "Store" s WHERE s."userId" = t."userId");
  orphans := orphans + n;
  SELECT count(*) INTO n FROM "OzoneExpressShipment" t WHERE NOT EXISTS (SELECT 1 FROM "Store" s WHERE s."userId" = t."userId") AND NOT EXISTS (SELECT 1 FROM "EcommerceOrderDispatch" d JOIN "EcommerceOrder" o ON o."id" = d."orderId" JOIN "EcommerceConnection" c ON c."id" = o."connectionId" WHERE d."id" = t."dispatchId");
  orphans := orphans + n;
  SELECT count(*) INTO n FROM "QuickLivraisonConnection" t WHERE NOT EXISTS (SELECT 1 FROM "Store" s WHERE s."userId" = t."userId");
  orphans := orphans + n;
  SELECT count(*) INTO n FROM "QuickLivraisonShipment" t WHERE NOT EXISTS (SELECT 1 FROM "Store" s WHERE s."userId" = t."userId") AND NOT EXISTS (SELECT 1 FROM "EcommerceOrderDispatch" d JOIN "EcommerceOrder" o ON o."id" = d."orderId" JOIN "EcommerceConnection" c ON c."id" = o."connectionId" WHERE d."id" = t."dispatchId");
  orphans := orphans + n;
  SELECT count(*) INTO n FROM "SenditConnection" t WHERE NOT EXISTS (SELECT 1 FROM "Store" s WHERE s."userId" = t."userId");
  orphans := orphans + n;
  SELECT count(*) INTO n FROM "SenditShipment" t WHERE NOT EXISTS (SELECT 1 FROM "Store" s WHERE s."userId" = t."userId") AND NOT EXISTS (SELECT 1 FROM "EcommerceOrderDispatch" d JOIN "EcommerceOrder" o ON o."id" = d."orderId" JOIN "EcommerceConnection" c ON c."id" = o."connectionId" WHERE d."id" = t."dispatchId");
  orphans := orphans + n;
  IF orphans > 0 THEN
    RAISE EXCEPTION 'courier_store_scope: % courier connection/parcel row(s) belong to an account with no store; resolve them before applying this migration', orphans;
  END IF;
END $$;

-- DropForeignKey
ALTER TABLE "AmeexConnection" DROP CONSTRAINT "AmeexConnection_userId_fkey";

-- DropForeignKey
ALTER TABLE "AmeexShipment" DROP CONSTRAINT "AmeexShipment_userId_fkey";

-- DropForeignKey
ALTER TABLE "ForceLogConnection" DROP CONSTRAINT "ForceLogConnection_userId_fkey";

-- DropForeignKey
ALTER TABLE "ForceLogShipment" DROP CONSTRAINT "ForceLogShipment_userId_fkey";

-- DropForeignKey
ALTER TABLE "OzoneExpressConnection" DROP CONSTRAINT "OzoneExpressConnection_userId_fkey";

-- DropForeignKey
ALTER TABLE "OzoneExpressShipment" DROP CONSTRAINT "OzoneExpressShipment_userId_fkey";

-- DropForeignKey
ALTER TABLE "QuickLivraisonConnection" DROP CONSTRAINT "QuickLivraisonConnection_userId_fkey";

-- DropForeignKey
ALTER TABLE "QuickLivraisonShipment" DROP CONSTRAINT "QuickLivraisonShipment_userId_fkey";

-- DropForeignKey
ALTER TABLE "SenditConnection" DROP CONSTRAINT "SenditConnection_userId_fkey";

-- DropForeignKey
ALTER TABLE "SenditShipment" DROP CONSTRAINT "SenditShipment_userId_fkey";

-- DropIndex
DROP INDEX "AmeexConnection_userId_key";

-- DropIndex
DROP INDEX "AmeexShipment_userId_normalizedStatus_updatedAt_idx";

-- DropIndex
DROP INDEX "AmeexShipment_userId_providerCode_key";

-- DropIndex
DROP INDEX "ForceLogConnection_userId_key";

-- DropIndex
DROP INDEX "ForceLogShipment_userId_normalizedStatus_updatedAt_idx";

-- DropIndex
DROP INDEX "ForceLogShipment_userId_providerCode_key";

-- DropIndex
DROP INDEX "OzoneExpressConnection_userId_key";

-- DropIndex
DROP INDEX "OzoneExpressShipment_userId_normalizedStatus_updatedAt_idx";

-- DropIndex
DROP INDEX "OzoneExpressShipment_userId_providerCode_key";

-- DropIndex
DROP INDEX "QuickLivraisonConnection_userId_key";

-- DropIndex
DROP INDEX "QuickLivraisonShipment_userId_normalizedStatus_updatedAt_idx";

-- DropIndex
DROP INDEX "QuickLivraisonShipment_userId_providerCode_key";

-- DropIndex
DROP INDEX "SenditConnection_userId_key";

-- DropIndex
DROP INDEX "SenditShipment_userId_normalizedStatus_updatedAt_idx";

-- DropIndex
DROP INDEX "SenditShipment_userId_providerCode_key";

-- AlterTable
ALTER TABLE "AmeexConnection" ADD COLUMN "storeId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "AmeexShipment" ADD COLUMN "storeId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "ForceLogConnection" ADD COLUMN "storeId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "ForceLogShipment" ADD COLUMN "storeId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "OzoneExpressConnection" ADD COLUMN "storeId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "OzoneExpressShipment" ADD COLUMN "storeId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "QuickLivraisonConnection" ADD COLUMN "storeId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "QuickLivraisonShipment" ADD COLUMN "storeId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "SenditConnection" ADD COLUMN "storeId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "SenditShipment" ADD COLUMN "storeId" TEXT,
ALTER COLUMN "userId" DROP NOT NULL;

-- Backfill: courier accounts move from the owner account to a store.
-- Connections go to the owner's oldest store (the same fallback StoreAccessService uses).
-- A parcel linked to an order goes to that order's store; any other parcel goes to the
-- owner's oldest store. The guard at the top of this file stops the migration, before
-- anything changes, if a row could not be given a store.
UPDATE "AmeexConnection" t SET "storeId" = (SELECT s."id" FROM "Store" s WHERE s."userId" = t."userId" ORDER BY s."createdAt" ASC, s."id" ASC LIMIT 1);
UPDATE "AmeexShipment" t SET "storeId" = (SELECT s."id" FROM "Store" s WHERE s."userId" = t."userId" ORDER BY s."createdAt" ASC, s."id" ASC LIMIT 1) WHERE t."storeId" IS NULL;
ALTER TABLE "AmeexConnection" ALTER COLUMN "storeId" SET NOT NULL;
ALTER TABLE "AmeexShipment" ALTER COLUMN "storeId" SET NOT NULL;
UPDATE "ForceLogConnection" t SET "storeId" = (SELECT s."id" FROM "Store" s WHERE s."userId" = t."userId" ORDER BY s."createdAt" ASC, s."id" ASC LIMIT 1);
UPDATE "ForceLogShipment" t SET "storeId" = c."storeId"
FROM "EcommerceOrderDispatch" d
JOIN "EcommerceOrder" o ON o."id" = d."orderId"
JOIN "EcommerceConnection" c ON c."id" = o."connectionId"
WHERE t."dispatchId" = d."id";
UPDATE "ForceLogShipment" t SET "storeId" = (SELECT s."id" FROM "Store" s WHERE s."userId" = t."userId" ORDER BY s."createdAt" ASC, s."id" ASC LIMIT 1) WHERE t."storeId" IS NULL;
ALTER TABLE "ForceLogConnection" ALTER COLUMN "storeId" SET NOT NULL;
ALTER TABLE "ForceLogShipment" ALTER COLUMN "storeId" SET NOT NULL;
UPDATE "OzoneExpressConnection" t SET "storeId" = (SELECT s."id" FROM "Store" s WHERE s."userId" = t."userId" ORDER BY s."createdAt" ASC, s."id" ASC LIMIT 1);
UPDATE "OzoneExpressShipment" t SET "storeId" = c."storeId"
FROM "EcommerceOrderDispatch" d
JOIN "EcommerceOrder" o ON o."id" = d."orderId"
JOIN "EcommerceConnection" c ON c."id" = o."connectionId"
WHERE t."dispatchId" = d."id";
UPDATE "OzoneExpressShipment" t SET "storeId" = (SELECT s."id" FROM "Store" s WHERE s."userId" = t."userId" ORDER BY s."createdAt" ASC, s."id" ASC LIMIT 1) WHERE t."storeId" IS NULL;
ALTER TABLE "OzoneExpressConnection" ALTER COLUMN "storeId" SET NOT NULL;
ALTER TABLE "OzoneExpressShipment" ALTER COLUMN "storeId" SET NOT NULL;
UPDATE "QuickLivraisonConnection" t SET "storeId" = (SELECT s."id" FROM "Store" s WHERE s."userId" = t."userId" ORDER BY s."createdAt" ASC, s."id" ASC LIMIT 1);
UPDATE "QuickLivraisonShipment" t SET "storeId" = c."storeId"
FROM "EcommerceOrderDispatch" d
JOIN "EcommerceOrder" o ON o."id" = d."orderId"
JOIN "EcommerceConnection" c ON c."id" = o."connectionId"
WHERE t."dispatchId" = d."id";
UPDATE "QuickLivraisonShipment" t SET "storeId" = (SELECT s."id" FROM "Store" s WHERE s."userId" = t."userId" ORDER BY s."createdAt" ASC, s."id" ASC LIMIT 1) WHERE t."storeId" IS NULL;
ALTER TABLE "QuickLivraisonConnection" ALTER COLUMN "storeId" SET NOT NULL;
ALTER TABLE "QuickLivraisonShipment" ALTER COLUMN "storeId" SET NOT NULL;
UPDATE "SenditConnection" t SET "storeId" = (SELECT s."id" FROM "Store" s WHERE s."userId" = t."userId" ORDER BY s."createdAt" ASC, s."id" ASC LIMIT 1);
UPDATE "SenditShipment" t SET "storeId" = c."storeId"
FROM "EcommerceOrderDispatch" d
JOIN "EcommerceOrder" o ON o."id" = d."orderId"
JOIN "EcommerceConnection" c ON c."id" = o."connectionId"
WHERE t."dispatchId" = d."id";
UPDATE "SenditShipment" t SET "storeId" = (SELECT s."id" FROM "Store" s WHERE s."userId" = t."userId" ORDER BY s."createdAt" ASC, s."id" ASC LIMIT 1) WHERE t."storeId" IS NULL;
ALTER TABLE "SenditConnection" ALTER COLUMN "storeId" SET NOT NULL;
ALTER TABLE "SenditShipment" ALTER COLUMN "storeId" SET NOT NULL;

-- CreateTable
CREATE TABLE "OlivraisonConnection" (
    "id" TEXT NOT NULL,
    "encryptedApiKey" TEXT NOT NULL,
    "encryptedSecretKey" TEXT NOT NULL,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSyncedAt" TIMESTAMP(3),
    "lastSyncError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "webhookTokenHash" TEXT NOT NULL,
    "connectedByUserId" TEXT,
    "storeId" TEXT NOT NULL,

    CONSTRAINT "OlivraisonConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OlivraisonShipment" (
    "id" TEXT NOT NULL,
    "providerCode" TEXT NOT NULL,
    "providerId" TEXT,
    "providerStatus" TEXT NOT NULL,
    "normalizedStatus" "ShippingShipmentStatus" NOT NULL,
    "reference" TEXT,
    "recipientName" TEXT,
    "recipientPhone" TEXT,
    "address" TEXT,
    "city" TEXT,
    "codAmount" DECIMAL(20,4),
    "fee" DECIMAL(20,4),
    "currency" TEXT NOT NULL DEFAULT 'MAD',
    "comment" TEXT,
    "lastActionAt" TIMESTAMP(3),
    "providerCreatedAt" TIMESTAMP(3),
    "providerUpdatedAt" TIMESTAMP(3),
    "rawPayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "storeId" TEXT NOT NULL,
    "connectionId" TEXT,
    "dispatchId" TEXT,

    CONSTRAINT "OlivraisonShipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OlivraisonTrackingEvent" (
    "id" TEXT NOT NULL,
    "providerEventKey" TEXT NOT NULL,
    "providerStatus" TEXT NOT NULL,
    "normalizedStatus" "ShippingShipmentStatus" NOT NULL,
    "message" TEXT,
    "actor" TEXT,
    "eventAt" TIMESTAMP(3) NOT NULL,
    "rawPayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "shipmentId" TEXT NOT NULL,

    CONSTRAINT "OlivraisonTrackingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CathedisConnection" (
    "id" TEXT NOT NULL,
    "encryptedUsername" TEXT NOT NULL,
    "encryptedPassword" TEXT NOT NULL,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSyncedAt" TIMESTAMP(3),
    "lastSyncError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "connectedByUserId" TEXT,
    "storeId" TEXT NOT NULL,

    CONSTRAINT "CathedisConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CathedisShipment" (
    "id" TEXT NOT NULL,
    "providerCode" TEXT NOT NULL,
    "providerId" TEXT,
    "providerStatus" TEXT NOT NULL,
    "normalizedStatus" "ShippingShipmentStatus" NOT NULL,
    "reference" TEXT,
    "recipientName" TEXT,
    "recipientPhone" TEXT,
    "address" TEXT,
    "city" TEXT,
    "codAmount" DECIMAL(20,4),
    "fee" DECIMAL(20,4),
    "currency" TEXT NOT NULL DEFAULT 'MAD',
    "comment" TEXT,
    "lastActionAt" TIMESTAMP(3),
    "providerCreatedAt" TIMESTAMP(3),
    "providerUpdatedAt" TIMESTAMP(3),
    "rawPayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "storeId" TEXT NOT NULL,
    "connectionId" TEXT,
    "dispatchId" TEXT,

    CONSTRAINT "CathedisShipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CathedisTrackingEvent" (
    "id" TEXT NOT NULL,
    "providerEventKey" TEXT NOT NULL,
    "providerStatus" TEXT NOT NULL,
    "normalizedStatus" "ShippingShipmentStatus" NOT NULL,
    "message" TEXT,
    "actor" TEXT,
    "eventAt" TIMESTAMP(3) NOT NULL,
    "rawPayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "shipmentId" TEXT NOT NULL,

    CONSTRAINT "CathedisTrackingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OlivraisonConnection_webhookTokenHash_key" ON "OlivraisonConnection"("webhookTokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "OlivraisonConnection_storeId_key" ON "OlivraisonConnection"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "OlivraisonShipment_dispatchId_key" ON "OlivraisonShipment"("dispatchId");

-- CreateIndex
CREATE INDEX "OlivraisonShipment_storeId_normalizedStatus_updatedAt_idx" ON "OlivraisonShipment"("storeId", "normalizedStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "OlivraisonShipment_connectionId_updatedAt_idx" ON "OlivraisonShipment"("connectionId", "updatedAt");

-- CreateIndex
CREATE INDEX "OlivraisonShipment_reference_idx" ON "OlivraisonShipment"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "OlivraisonShipment_storeId_providerCode_key" ON "OlivraisonShipment"("storeId", "providerCode");

-- CreateIndex
CREATE INDEX "OlivraisonTrackingEvent_shipmentId_eventAt_idx" ON "OlivraisonTrackingEvent"("shipmentId", "eventAt");

-- CreateIndex
CREATE UNIQUE INDEX "OlivraisonTrackingEvent_shipmentId_providerEventKey_key" ON "OlivraisonTrackingEvent"("shipmentId", "providerEventKey");

-- CreateIndex
CREATE UNIQUE INDEX "CathedisConnection_storeId_key" ON "CathedisConnection"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "CathedisShipment_dispatchId_key" ON "CathedisShipment"("dispatchId");

-- CreateIndex
CREATE INDEX "CathedisShipment_storeId_normalizedStatus_updatedAt_idx" ON "CathedisShipment"("storeId", "normalizedStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "CathedisShipment_connectionId_updatedAt_idx" ON "CathedisShipment"("connectionId", "updatedAt");

-- CreateIndex
CREATE INDEX "CathedisShipment_reference_idx" ON "CathedisShipment"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "CathedisShipment_storeId_providerCode_key" ON "CathedisShipment"("storeId", "providerCode");

-- CreateIndex
CREATE INDEX "CathedisTrackingEvent_shipmentId_eventAt_idx" ON "CathedisTrackingEvent"("shipmentId", "eventAt");

-- CreateIndex
CREATE UNIQUE INDEX "CathedisTrackingEvent_shipmentId_providerEventKey_key" ON "CathedisTrackingEvent"("shipmentId", "providerEventKey");

-- CreateIndex
CREATE UNIQUE INDEX "AmeexConnection_storeId_key" ON "AmeexConnection"("storeId");

-- CreateIndex
CREATE INDEX "AmeexConnection_userId_idx" ON "AmeexConnection"("userId");

-- CreateIndex
CREATE INDEX "AmeexShipment_storeId_normalizedStatus_updatedAt_idx" ON "AmeexShipment"("storeId", "normalizedStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "AmeexShipment_userId_idx" ON "AmeexShipment"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "AmeexShipment_storeId_providerCode_key" ON "AmeexShipment"("storeId", "providerCode");

-- CreateIndex
CREATE UNIQUE INDEX "ForceLogConnection_storeId_key" ON "ForceLogConnection"("storeId");

-- CreateIndex
CREATE INDEX "ForceLogConnection_userId_idx" ON "ForceLogConnection"("userId");

-- CreateIndex
CREATE INDEX "ForceLogShipment_storeId_normalizedStatus_updatedAt_idx" ON "ForceLogShipment"("storeId", "normalizedStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "ForceLogShipment_userId_idx" ON "ForceLogShipment"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ForceLogShipment_storeId_providerCode_key" ON "ForceLogShipment"("storeId", "providerCode");

-- CreateIndex
CREATE UNIQUE INDEX "OzoneExpressConnection_storeId_key" ON "OzoneExpressConnection"("storeId");

-- CreateIndex
CREATE INDEX "OzoneExpressConnection_userId_idx" ON "OzoneExpressConnection"("userId");

-- CreateIndex
CREATE INDEX "OzoneExpressShipment_storeId_normalizedStatus_updatedAt_idx" ON "OzoneExpressShipment"("storeId", "normalizedStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "OzoneExpressShipment_userId_idx" ON "OzoneExpressShipment"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "OzoneExpressShipment_storeId_providerCode_key" ON "OzoneExpressShipment"("storeId", "providerCode");

-- CreateIndex
CREATE UNIQUE INDEX "QuickLivraisonConnection_storeId_key" ON "QuickLivraisonConnection"("storeId");

-- CreateIndex
CREATE INDEX "QuickLivraisonConnection_userId_idx" ON "QuickLivraisonConnection"("userId");

-- CreateIndex
CREATE INDEX "QuickLivraisonShipment_storeId_normalizedStatus_updatedAt_idx" ON "QuickLivraisonShipment"("storeId", "normalizedStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "QuickLivraisonShipment_userId_idx" ON "QuickLivraisonShipment"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "QuickLivraisonShipment_storeId_providerCode_key" ON "QuickLivraisonShipment"("storeId", "providerCode");

-- CreateIndex
CREATE UNIQUE INDEX "SenditConnection_storeId_key" ON "SenditConnection"("storeId");

-- CreateIndex
CREATE INDEX "SenditConnection_userId_idx" ON "SenditConnection"("userId");

-- CreateIndex
CREATE INDEX "SenditShipment_storeId_normalizedStatus_updatedAt_idx" ON "SenditShipment"("storeId", "normalizedStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "SenditShipment_userId_idx" ON "SenditShipment"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "SenditShipment_storeId_providerCode_key" ON "SenditShipment"("storeId", "providerCode");

-- AddForeignKey
ALTER TABLE "QuickLivraisonConnection" ADD CONSTRAINT "QuickLivraisonConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuickLivraisonConnection" ADD CONSTRAINT "QuickLivraisonConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForceLogConnection" ADD CONSTRAINT "ForceLogConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForceLogConnection" ADD CONSTRAINT "ForceLogConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OzoneExpressConnection" ADD CONSTRAINT "OzoneExpressConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OzoneExpressConnection" ADD CONSTRAINT "OzoneExpressConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AmeexConnection" ADD CONSTRAINT "AmeexConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AmeexConnection" ADD CONSTRAINT "AmeexConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SenditConnection" ADD CONSTRAINT "SenditConnection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SenditConnection" ADD CONSTRAINT "SenditConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SenditShipment" ADD CONSTRAINT "SenditShipment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SenditShipment" ADD CONSTRAINT "SenditShipment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuickLivraisonShipment" ADD CONSTRAINT "QuickLivraisonShipment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuickLivraisonShipment" ADD CONSTRAINT "QuickLivraisonShipment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForceLogShipment" ADD CONSTRAINT "ForceLogShipment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ForceLogShipment" ADD CONSTRAINT "ForceLogShipment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OzoneExpressShipment" ADD CONSTRAINT "OzoneExpressShipment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OzoneExpressShipment" ADD CONSTRAINT "OzoneExpressShipment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AmeexShipment" ADD CONSTRAINT "AmeexShipment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AmeexShipment" ADD CONSTRAINT "AmeexShipment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OlivraisonConnection" ADD CONSTRAINT "OlivraisonConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OlivraisonShipment" ADD CONSTRAINT "OlivraisonShipment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OlivraisonShipment" ADD CONSTRAINT "OlivraisonShipment_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "OlivraisonConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OlivraisonShipment" ADD CONSTRAINT "OlivraisonShipment_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "EcommerceOrderDispatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OlivraisonTrackingEvent" ADD CONSTRAINT "OlivraisonTrackingEvent_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "OlivraisonShipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CathedisConnection" ADD CONSTRAINT "CathedisConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CathedisShipment" ADD CONSTRAINT "CathedisShipment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CathedisShipment" ADD CONSTRAINT "CathedisShipment_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "CathedisConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CathedisShipment" ADD CONSTRAINT "CathedisShipment_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "EcommerceOrderDispatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CathedisTrackingEvent" ADD CONSTRAINT "CathedisTrackingEvent_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "CathedisShipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

