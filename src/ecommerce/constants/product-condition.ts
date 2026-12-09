// Recorded by the warehouse scan-and-condition workflow when a shipment
// comes back. GOOD/RETURNED restock the item; DAMAGED moves it to the
// damaged bucket; LOST/MISSING create no inventory movement — there is
// nothing physical to place in a bucket. SOLD means the customer kept the
// product (partial delivery, "Mark as Sold"): it never comes back, leaves
// stock as delivered and is recorded as a partial sale. Only the Mark as
// Sold endpoint can record SOLD.
export const ProductCondition = {
  GOOD: 'GOOD',
  DAMAGED: 'DAMAGED',
  LOST: 'LOST',
  RETURNED: 'RETURNED',
  MISSING: 'MISSING',
  SOLD: 'SOLD',
} as const;

export type ProductCondition =
  (typeof ProductCondition)[keyof typeof ProductCondition];

export const PRODUCT_CONDITIONS = Object.values(ProductCondition);

/** Conditions staff can record when checking a return (everything but SOLD). */
export const VERIFIABLE_CONDITIONS = PRODUCT_CONDITIONS.filter(
  (condition) => condition !== ProductCondition.SOLD,
);
