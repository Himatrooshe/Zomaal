-- Purchase photos (MediaAssetPurpose.PURCHASE_IMAGE, owned through
-- "merchantPurchaseId"). Kept apart from 20261212_600000 because PostgreSQL
-- cannot use an enum value in the transaction that adds it. Constraints are
-- replaced, not data: every existing row already satisfies the new checks
-- because "merchantPurchaseId" was only just added and is NULL everywhere.
BEGIN;

ALTER TABLE "MediaAsset" DROP CONSTRAINT "MediaAsset_attachment_check";
ALTER TABLE "MediaAsset" DROP CONSTRAINT "MediaAsset_purpose_check";
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_attachment_check" CHECK (
  ("status" = 'TEMPORARY' AND num_nonnulls("productId", "variantId", "expenseId", "salaryPaymentId", "packagingMaterialId", "merchantPurchaseId") = 0)
  OR
  ("status" = 'ATTACHED' AND num_nonnulls("productId", "variantId", "expenseId", "salaryPaymentId", "packagingMaterialId", "merchantPurchaseId") <= 1)
);
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_purpose_check" CHECK (
  ("purpose" IN ('PRODUCT_MAIN', 'PRODUCT_GALLERY') AND num_nonnulls("variantId", "expenseId", "salaryPaymentId", "packagingMaterialId", "merchantPurchaseId") = 0)
  OR ("purpose" = 'VARIANT' AND num_nonnulls("productId", "expenseId", "salaryPaymentId", "packagingMaterialId", "merchantPurchaseId") = 0)
  OR ("purpose" = 'RECEIPT' AND num_nonnulls("productId", "variantId", "packagingMaterialId", "merchantPurchaseId") = 0)
  OR ("purpose" = 'PACKAGING' AND num_nonnulls("productId", "variantId", "expenseId", "salaryPaymentId", "merchantPurchaseId") = 0)
  OR ("purpose" = 'PURCHASE_IMAGE' AND num_nonnulls("productId", "variantId", "expenseId", "salaryPaymentId", "packagingMaterialId") = 0)
);

COMMIT;
