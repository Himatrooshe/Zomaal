import { Logger } from '@nestjs/common';
import { EcommercePaymentStatus } from '@prisma/client';

const logger = new Logger('LightfunnelsPaymentStatus');
const reported = new Set<string>();

/** Only statuses seen from Lightfunnels are mapped; others are logged once per order. */
export function mapLightfunnelsPaymentStatus(
  orderId: string,
  value: string | null | undefined,
): EcommercePaymentStatus {
  const status = (value ?? '').trim().toLowerCase();
  switch (status) {
    case 'paid':
      return EcommercePaymentStatus.PAID;
    case 'partially_refunded':
      return EcommercePaymentStatus.PARTIALLY_REFUNDED;
    case 'refunded':
      return EcommercePaymentStatus.REFUNDED;
    case 'pending':
      return EcommercePaymentStatus.PENDING;
    default: {
      const key = `${orderId}:${status}`;
      if (!reported.has(key)) {
        reported.add(key);
        logger.warn(
          `Unmapped Lightfunnels payment status ${JSON.stringify(status.slice(0, 40))}`,
        );
      }
      return EcommercePaymentStatus.UNKNOWN;
    }
  }
}
