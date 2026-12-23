-- Zomaal Shop (S7): My Cart "Auto Order" choice saved on the order. Additive only.

-- AlterTable
ALTER TABLE "ShopOrder" ADD COLUMN     "autoOrderMinStockLevel" INTEGER;
