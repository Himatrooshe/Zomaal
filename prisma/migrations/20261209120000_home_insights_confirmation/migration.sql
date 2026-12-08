-- CreateEnum
CREATE TYPE "OrderConfirmationStatus" AS ENUM ('PENDING', 'CONFIRMED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "OrderConfirmationMethod" AS ENUM ('AI', 'MANUAL');

-- AlterTable
ALTER TABLE "EcommerceOrder" ADD COLUMN     "confirmationMethod" "OrderConfirmationMethod",
ADD COLUMN     "confirmationReason" TEXT,
ADD COLUMN     "confirmationStatus" "OrderConfirmationStatus" NOT NULL DEFAULT 'PENDING',
ADD COLUMN     "confirmationUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "confirmedByUserId" TEXT;

-- CreateTable
CREATE TABLE "ExchangeRateSnapshot" (
    "date" DATE NOT NULL,
    "base" TEXT NOT NULL DEFAULT 'USD',
    "rates" JSONB NOT NULL,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExchangeRateSnapshot_pkey" PRIMARY KEY ("date")
);

