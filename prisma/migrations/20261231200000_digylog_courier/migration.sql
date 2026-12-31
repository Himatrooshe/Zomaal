-- CreateTable
CREATE TABLE "DigylogConnection" (
    "id" TEXT NOT NULL,
    "encryptedToken" TEXT NOT NULL,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSyncedAt" TIMESTAMP(3),
    "lastSyncError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "connectedByUserId" TEXT,
    "storeId" TEXT NOT NULL,

    CONSTRAINT "DigylogConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DigylogShipment" (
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

    CONSTRAINT "DigylogShipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DigylogTrackingEvent" (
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

    CONSTRAINT "DigylogTrackingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DigylogConnection_storeId_key" ON "DigylogConnection"("storeId");

-- CreateIndex
CREATE UNIQUE INDEX "DigylogShipment_dispatchId_key" ON "DigylogShipment"("dispatchId");

-- CreateIndex
CREATE INDEX "DigylogShipment_storeId_normalizedStatus_updatedAt_idx" ON "DigylogShipment"("storeId", "normalizedStatus", "updatedAt");

-- CreateIndex
CREATE INDEX "DigylogShipment_connectionId_updatedAt_idx" ON "DigylogShipment"("connectionId", "updatedAt");

-- CreateIndex
CREATE INDEX "DigylogShipment_reference_idx" ON "DigylogShipment"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "DigylogShipment_storeId_providerCode_key" ON "DigylogShipment"("storeId", "providerCode");

-- CreateIndex
CREATE INDEX "DigylogTrackingEvent_shipmentId_eventAt_idx" ON "DigylogTrackingEvent"("shipmentId", "eventAt");

-- CreateIndex
CREATE UNIQUE INDEX "DigylogTrackingEvent_shipmentId_providerEventKey_key" ON "DigylogTrackingEvent"("shipmentId", "providerEventKey");

-- AddForeignKey
ALTER TABLE "DigylogConnection" ADD CONSTRAINT "DigylogConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigylogShipment" ADD CONSTRAINT "DigylogShipment_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigylogShipment" ADD CONSTRAINT "DigylogShipment_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "DigylogConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigylogShipment" ADD CONSTRAINT "DigylogShipment_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "EcommerceOrderDispatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DigylogTrackingEvent" ADD CONSTRAINT "DigylogTrackingEvent_shipmentId_fkey" FOREIGN KEY ("shipmentId") REFERENCES "DigylogShipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

