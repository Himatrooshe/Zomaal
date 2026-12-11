export const OrderEventType = {
  // Order lifecycle
  ORDER_CREATED:          'ORDER_CREATED',
  ORDER_CONFIRMED:        'ORDER_CONFIRMED',
  ORDER_CANCELLED:        'ORDER_CANCELLED',
  ORDER_CLOSED:           'ORDER_CLOSED',
  // Payment
  PAYMENT_PENDING:        'PAYMENT_PENDING',
  PAYMENT_AUTHORIZED:     'PAYMENT_AUTHORIZED',
  PAYMENT_PAID:           'PAYMENT_PAID',
  PAYMENT_PARTIALLY_PAID: 'PAYMENT_PARTIALLY_PAID',
  PAYMENT_REFUNDED:       'PAYMENT_REFUNDED',
  PAYMENT_VOIDED:         'PAYMENT_VOIDED',
  // Fulfillment / shipping
  FULFILLMENT_PENDING:    'FULFILLMENT_PENDING',
  FULFILLMENT_CREATED:    'FULFILLMENT_CREATED',
  LABEL_CREATED:          'LABEL_CREATED',
  PICKED_UP:              'PICKED_UP',
  IN_TRANSIT:             'IN_TRANSIT',
  OUT_FOR_DELIVERY:       'OUT_FOR_DELIVERY',
  DELIVERED:              'DELIVERED',
  DELIVERY_FAILED:        'DELIVERY_FAILED',
  FULFILLMENT_CANCELLED:  'FULFILLMENT_CANCELLED',
  // Returns
  RETURN_REQUESTED:       'RETURN_REQUESTED',
  RETURN_IN_TRANSIT:      'RETURN_IN_TRANSIT',
  RETURNED:               'RETURNED',
  // Customer risk — SYSTEM-sourced, emitted by CustomerRiskService
  CUSTOMER_BLACKLISTED_WARNING: 'CUSTOMER_BLACKLISTED_WARNING',
  // Cancelled from the Duplicate Orders screen (platform orders: Zomaal-side only)
  DUPLICATE_ORDER_CANCELLED: 'DUPLICATE_ORDER_CANCELLED',
  // Blacklist Protection — SYSTEM-sourced, emitted by BlacklistProtectionService.
  // Held = waiting for "Send anyway" / "Cancel shipment" (dispatch blocked).
  BLACKLIST_ORDER_HELD: 'BLACKLIST_ORDER_HELD',
  BLACKLIST_ORDER_SENT_ANYWAY: 'BLACKLIST_ORDER_SENT_ANYWAY',
  // Platform orders: Zomaal-side only, like DUPLICATE_ORDER_CANCELLED.
  BLACKLIST_ORDER_CANCELLED: 'BLACKLIST_ORDER_CANCELLED',
  // Confirmation call outcome — SYSTEM-sourced, recorded by
  // OrderConfirmationService. Deliberately not ORDER_CONFIRMED/ORDER_CANCELLED:
  // these never change the order's shipping status or revenue.
  CONFIRMATION_CONFIRMED: 'CONFIRMATION_CONFIRMED',
  CONFIRMATION_CANCELLED: 'CONFIRMATION_CANCELLED',
  CONFIRMATION_FAILED:    'CONFIRMATION_FAILED',
  CONFIRMATION_RESET:     'CONFIRMATION_RESET',
  // The customer kept part of a returned parcel (Returns "Mark as Sold").
  PARTIALLY_DELIVERED:    'PARTIALLY_DELIVERED',
  // Catch-all
  OTHER:                  'OTHER',
} as const;

export type OrderEventType = typeof OrderEventType[keyof typeof OrderEventType];
