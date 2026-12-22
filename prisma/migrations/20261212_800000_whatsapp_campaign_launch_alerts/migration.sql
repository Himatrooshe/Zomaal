-- CreateEnum
CREATE TYPE "WhatsAppMessageKind" AS ENUM ('SHIPMENT_STATUS', 'CAMPAIGN_LAUNCH');


-- AlterTable
ALTER TABLE "WhatsAppMessage" ADD COLUMN     "adsCampaignId" TEXT,
ADD COLUMN     "kind" "WhatsAppMessageKind" NOT NULL DEFAULT 'SHIPMENT_STATUS',
ALTER COLUMN "trigger" DROP NOT NULL;


-- AlterTable
ALTER TABLE "WhatsAppTemplate" ADD COLUMN     "kind" "WhatsAppMessageKind" NOT NULL DEFAULT 'SHIPMENT_STATUS',
ALTER COLUMN "trigger" DROP NOT NULL;


-- CreateTable
CREATE TABLE "WhatsAppCampaignAlertSetting" (
    "storeId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "enabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppCampaignAlertSetting_pkey" PRIMARY KEY ("storeId")
);


-- CreateIndex
CREATE INDEX "WhatsAppMessage_adsCampaignId_idx" ON "WhatsAppMessage"("adsCampaignId");


-- AddForeignKey
ALTER TABLE "WhatsAppMessage" ADD CONSTRAINT "WhatsAppMessage_adsCampaignId_fkey" FOREIGN KEY ("adsCampaignId") REFERENCES "AdsCampaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "WhatsAppCampaignAlertSetting" ADD CONSTRAINT "WhatsAppCampaignAlertSetting_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;
