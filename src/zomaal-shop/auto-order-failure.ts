/** Why Auto Order could not place a Shop order (shown to the merchant). */
export type AutoOrderFailureCode =
  | 'SHOP_ITEM_REMOVED'
  | 'SHOP_ITEM_UNAVAILABLE'
  | 'VARIANT_REQUIRED'
  | 'OUT_OF_STOCK'
  | 'ADDRESS_REQUIRED'
  | 'COD_DISABLED'
  | 'COD_RESTRICTED'
  | 'ACCOUNT_SUSPENDED'
  | 'SUBSCRIPTION_INACTIVE'
  | 'PLAN_FEATURE_REQUIRED'
  | 'QUANTITY_REQUIRED'
  | 'ORDER_FAILED';

export class AutoOrderFailure extends Error {
  constructor(
    readonly code: AutoOrderFailureCode,
    message: string,
  ) {
    super(message);
    this.name = 'AutoOrderFailure';
  }
}
