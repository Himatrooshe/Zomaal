import { ConflictException } from '@nestjs/common';
import { BlacklistedOrderStatus, type Prisma } from '@prisma/client';

export const BLACKLISTED_ORDER_PENDING = 'BLACKLISTED_ORDER_PENDING';
export const BLACKLISTED_ORDER_CANCELLED = 'BLACKLISTED_ORDER_CANCELLED';

/**
 * Blacklist Protection's courier-dispatch hook. Call inside the dispatch
 * transaction after lockDuplicateReviewStore: decisions take the same lock,
 * so "Cancel shipment" and a dispatch can never both win.
 */
export async function assertBlacklistAllowsDispatch(
  tx: Prisma.TransactionClient,
  orderId: string,
): Promise<void> {
  const flag = await tx.blacklistedOrder.findUnique({
    where: { orderId },
    select: { status: true },
  });
  if (flag?.status === BlacklistedOrderStatus.PENDING)
    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      reason: BLACKLISTED_ORDER_PENDING,
      message:
        'This order is from a blacklisted customer. Choose Send anyway or Cancel shipment on the Blacklisted Orders screen first.',
    });
  if (flag?.status === BlacklistedOrderStatus.CANCELLED)
    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      reason: BLACKLISTED_ORDER_CANCELLED,
      message:
        'This order was cancelled by Blacklist Protection and cannot be shipped',
    });
}
