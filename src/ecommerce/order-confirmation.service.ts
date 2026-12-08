import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { StoreAccessService } from '../access/store-access.service';
import { PrismaService } from '../prisma/prisma.service';
import { OrderEventType } from './constants/order-event-type';
import {
  OrderConfirmationResponseDto,
  UpdateOrderConfirmationDto,
} from './dto/order-confirmation.dto';
import {
  effectiveConfirmation,
  type ConfirmationReason,
} from './order-confirmation.util';

const EVENT: Record<
  UpdateOrderConfirmationDto['status'],
  { type: string; title: string }
> = {
  CONFIRMED: {
    type: OrderEventType.CONFIRMATION_CONFIRMED,
    title: 'Order confirmed with the customer',
  },
  CANCELLED: {
    type: OrderEventType.CONFIRMATION_CANCELLED,
    title: 'Customer cancelled during confirmation',
  },
  FAILED: {
    type: OrderEventType.CONFIRMATION_FAILED,
    title: 'Confirmation failed',
  },
  PENDING: {
    type: OrderEventType.CONFIRMATION_RESET,
    title: 'Confirmation reset to pending',
  },
};

const REASON_LABEL: Record<ConfirmationReason, string> = {
  NO_ANSWER: 'No answer',
  WRONG_NUMBER: 'Wrong number',
  FAKE_ORDER: 'Fake order',
  CUSTOMER_REFUSED: 'Customer refused',
  CUSTOMER_CANCELLED: 'Customer cancelled',
  DUPLICATE_ORDER: 'Duplicate order',
  OUT_OF_STOCK: 'Out of stock',
  OTHER: 'Other',
};

/**
 * Records the outcome of the confirmation call for an order. This is a
 * Zomaal-side record only: it never cancels the order on the store platform
 * and never touches stock or financials.
 */
@Injectable()
export class OrderConfirmationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storeAccess: StoreAccessService,
  ) {}

  async update(
    userId: string,
    orderId: string,
    dto: UpdateOrderConfirmationDto,
  ): Promise<OrderConfirmationResponseDto> {
    const store = await this.storeAccess.requireStore(userId);
    const order = await this.prisma.ecommerceOrder.findFirst({
      where: { id: orderId, connection: { storeId: store.id } },
      select: {
        id: true,
        status: true,
        fulfillmentStatus: true,
        confirmationStatus: true,
        confirmationMethod: true,
        dispatch: { select: { status: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');

    if (dto.status === 'CONFIRMED' && order.status === 'CANCELLED') {
      throw new ConflictException('A cancelled order cannot be confirmed');
    }
    const sentToCourier =
      order.dispatch !== null && order.dispatch.status !== 'FAILED';
    if (dto.status !== 'CONFIRMED' && sentToCourier) {
      throw new ConflictException(
        'This order was already sent to a courier, so its confirmation can no longer change',
      );
    }

    const reason =
      dto.status === 'FAILED' || dto.status === 'CANCELLED'
        ? (dto.reason ?? null)
        : null;
    const now = new Date();
    const event = EVENT[dto.status];
    const message =
      [reason ? REASON_LABEL[reason] : null, dto.note ?? null]
        .filter(Boolean)
        .join(' — ') || null;

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.ecommerceOrder.update({
        where: { id: order.id },
        data: {
          confirmationStatus: dto.status,
          confirmationMethod: dto.status === 'CONFIRMED' ? 'MANUAL' : null,
          confirmationReason: reason,
          confirmationUpdatedAt: now,
          confirmedByUserId: dto.status === 'PENDING' ? null : userId,
        },
        select: {
          id: true,
          status: true,
          fulfillmentStatus: true,
          confirmationStatus: true,
          confirmationMethod: true,
          confirmationReason: true,
          confirmationUpdatedAt: true,
          dispatch: { select: { status: true } },
        },
      });
      const providerEventId = `system-confirmation-${randomUUID()}`;
      await tx.ecommerceOrderEvent.create({
        data: {
          orderId: order.id,
          providerEventId,
          source: 'SYSTEM',
          type: event.type,
          title: event.title,
          message,
          actor: 'MERCHANT',
          metadata: { confirmationStatus: dto.status, reason },
          occurredAt: now,
          synthetic: false,
        },
      });
      return saved;
    });

    const effective = effectiveConfirmation(updated);
    return {
      orderId: updated.id,
      status: effective.status,
      method: effective.method,
      reason: toReason(updated.confirmationReason),
      inferred: effective.inferred,
      updatedAt: updated.confirmationUpdatedAt?.toISOString() ?? null,
    };
  }
}

export function toReason(value: string | null): ConfirmationReason | null {
  return value && value in REASON_LABEL ? (value as ConfirmationReason) : null;
}
