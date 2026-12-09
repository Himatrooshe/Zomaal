-- AlterTable
ALTER TABLE "ReturnRequestLine" ADD COLUMN     "markedSoldAt" TIMESTAMP(3),
ADD COLUMN     "markedSoldByUserId" TEXT;
