import { Prisma } from '@prisma/client';
import type {
  OrderConfirmationMethod,
  OrderConfirmationStatus,
} from '@prisma/client';

/** Why a confirmation call failed or the customer cancelled. */
export const CONFIRMATION_REASONS = [
  'NO_ANSWER',
  'WRONG_NUMBER',
  'FAKE_ORDER',
  'CUSTOMER_REFUSED',
  'CUSTOMER_CANCELLED',
  'DUPLICATE_ORDER',
  'OUT_OF_STOCK',
  'OTHER',
] as const;
export type ConfirmationReason = (typeof CONFIRMATION_REASONS)[number];

/** Buckets shown on the Home "Confirmation" tab. */
export type ConfirmationBucket =
  | 'aiConfirmed'
  | 'manualConfirmed'
  | 'pending'
  | 'cancelled'
  | 'failed';

export interface EffectiveConfirmation {
  status: OrderConfirmationStatus;
  method: OrderConfirmationMethod | null;
  /** true when the status was derived, not recorded by a person or the AI. */
  inferred: boolean;
}

const FULFILLED = new Set(['fulfilled', 'restocked']);

/**
 * The recorded confirmation outcome, or the one implied by the order's state
 * while nothing was recorded: a cancelled order counts as cancelled, and an
 * order already handed to a courier or fulfilled counts as manually confirmed
 * (the merchant confirmed it before shipping).
 */
export function effectiveConfirmation(order: {
  status: string;
  fulfillmentStatus: string | null;
  confirmationStatus: OrderConfirmationStatus;
  confirmationMethod: OrderConfirmationMethod | null;
  dispatch?: { status: string } | null;
}): EffectiveConfirmation {
  if (order.confirmationStatus !== 'PENDING') {
    return {
      status: order.confirmationStatus,
      method: order.confirmationMethod,
      inferred: false,
    };
  }
  if (order.status === 'CANCELLED') {
    return { status: 'CANCELLED', method: null, inferred: true };
  }
  const shipped =
    (order.dispatch && order.dispatch.status !== 'FAILED') ||
    FULFILLED.has((order.fulfillmentStatus ?? '').toLowerCase());
  if (shipped) {
    return { status: 'CONFIRMED', method: 'MANUAL', inferred: true };
  }
  return { status: 'PENDING', method: null, inferred: true };
}

/**
 * SQL for the same rule as effectiveConfirmation, returning a
 * ConfirmationBucket. Expects `orders` (EcommerceOrder) and `dispatch`
 * (LEFT JOIN EcommerceOrderDispatch) in scope.
 */
export const CONFIRMATION_BUCKET_SQL = Prisma.sql`
  CASE
    WHEN orders."confirmationStatus" = 'CONFIRMED' AND orders."confirmationMethod" = 'AI' THEN 'aiConfirmed'
    WHEN orders."confirmationStatus" = 'CONFIRMED' THEN 'manualConfirmed'
    WHEN orders."confirmationStatus" = 'CANCELLED' THEN 'cancelled'
    WHEN orders."confirmationStatus" = 'FAILED' THEN 'failed'
    WHEN orders."status" = 'CANCELLED' THEN 'cancelled'
    WHEN (dispatch."id" IS NOT NULL AND dispatch."status" <> 'FAILED')
      OR LOWER(COALESCE(orders."fulfillmentStatus", '')) IN ('fulfilled', 'restocked')
      THEN 'manualConfirmed'
    ELSE 'pending'
  END
`;
