import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  BlacklistProtectionMode,
  BlacklistSettings,
  BlacklistedOrderStatus,
  EcommerceOrderStatus,
  EcommercePlatform,
  Prisma,
} from '@prisma/client';
import { dateInZone } from '../common/calendar-date.util';
import { OrderEventType } from '../ecommerce/constants/order-event-type';
import { NotificationType } from '../notifications/notification-type';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import { customerPhoneIdentity } from './customer-phone.util';
import { lockDuplicateReviewStore } from './duplicate-review-lock.util';
import type {
  BlacklistDecisionAction,
  BlacklistedOrderCountsDto,
  BlacklistedOrderDto,
  BlacklistedOrdersQueryDto,
  BlacklistedOrdersResponseDto,
} from './dto/blacklist-orders.dto';

/** Open orders flagged at once when a customer becomes blacklisted. */
const OPEN_ORDER_BACKFILL_LIMIT = 200;

const ORDER_SELECT = {
  id: true,
  orderName: true,
  externalOrderId: true,
  status: true,
  fulfillmentStatus: true,
  processedAt: true,
  currency: true,
  totalCollected: true,
  codAmount: true,
  itemCount: true,
  shippingCity: true,
  manualShippingAddress: true,
  connection: { select: { platform: true } },
  dispatch: {
    select: {
      provider: true,
      status: true,
      providerTracking: true,
      merchantTracking: true,
    },
  },
  lines: {
    orderBy: { createdAt: 'asc' },
    select: {
      name: true,
      sku: true,
      quantity: true,
      unitPrice: true,
      totalPrice: true,
    },
  },
} satisfies Prisma.EcommerceOrderSelect;

const FLAG_INCLUDE = {
  order: { select: ORDER_SELECT },
  customer: {
    select: {
      id: true,
      phone: true,
      name: true,
      address: true,
      city: true,
      isBlacklisted: true,
    },
  },
} satisfies Prisma.BlacklistedOrderInclude;

type FlagRow = Prisma.BlacklistedOrderGetPayload<{
  include: typeof FLAG_INCLUDE;
}>;

type OrderForFlag = {
  id: string;
  orderName: string | null;
  status: EcommerceOrderStatus;
  connection: { platform: EcommercePlatform };
  dispatch: { status: string } | null;
};

/**
 * Blacklist Protection: flags orders placed by blacklisted customers (the
 * Blacklisted Orders screen) and applies the store's protection mode —
 * hold for "Send anyway" / "Cancel shipment", cancel automatically, or only
 * warn. Cancelling is Zomaal-side: manual orders become CANCELLED, platform
 * orders stay open on Shopify/YouCan/Lightfunnels but can no longer be
 * dispatched (see assertBlacklistAllowsDispatch).
 *
 * Every write that can change a flag or an order's dispatchability takes the
 * store's duplicate-review advisory lock, which courier dispatch also takes,
 * so a decision and a dispatch (or two decisions) are serialized.
 */
@Injectable()
export class BlacklistProtectionService {
  private readonly logger = new Logger(BlacklistProtectionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * A genuinely new order from a customer who is blacklisted right now.
   * Idempotent: the same order arriving twice (webhook + sync) is flagged
   * and acted on once. Returns the order's flag status.
   */
  async flagNewOrder(params: {
    storeId: string;
    customerId: string;
    orderId: string;
  }): Promise<BlacklistedOrderStatus | null> {
    const settings = await this.settings(params.storeId);
    return this.flag(params, intakeStatus(settings));
  }

  /**
   * The customer just became blacklisted (manually or by crossing a risk
   * limit): flag their open orders that have not gone to a courier yet. Held
   * for a decision when protection is on, never auto-cancelled.
   */
  async flagOpenOrders(storeId: string, customerId: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT o."id" FROM "EcommerceOrder" o
      JOIN "EcommerceConnection" c ON c."id" = o."connectionId"
      LEFT JOIN "EcommerceOrderDispatch" d ON d."orderId" = o."id"
      LEFT JOIN "BlacklistedOrder" b ON b."orderId" = o."id"
      LEFT JOIN "DuplicateOrderReview" r
        ON r."orderId" = o."id" AND r."decision" = 'CANCELLED'
      WHERE c."storeId" = ${storeId}
        AND o."customerId" = ${customerId}
        AND o."status" = 'OPEN'
        AND (d."id" IS NULL OR d."status" = 'FAILED')
        AND LOWER(COALESCE(o."fulfillmentStatus", '')) NOT IN ('fulfilled', 'restocked')
        AND b."id" IS NULL
        AND r."id" IS NULL
      ORDER BY o."processedAt" DESC
      LIMIT ${OPEN_ORDER_BACKFILL_LIMIT}`;
    if (rows.length === 0) return 0;
    const status = heldStatus(await this.settings(storeId));
    let flagged = 0;
    for (const row of rows) {
      const result = await this.flag(
        { storeId, customerId, orderId: row.id },
        status,
      ).catch((err: unknown) => {
        this.logger.warn(
          `Blacklist flag failed for order ${row.id}: ${String(err)}`,
        );
        return null;
      });
      if (result) flagged++;
    }
    return flagged;
  }

  /**
   * Dispatch backstop: intake never fails an order, so a flag can be missing
   * (intake error, or an order older than this feature). Flags it now —
   * held when protection is on — before the dispatch transaction checks it.
   */
  async ensureFlagged(storeId: string, orderId: string): Promise<void> {
    const order = await this.prisma.ecommerceOrder.findFirst({
      where: { id: orderId, connection: { storeId } },
      select: {
        customerId: true,
        customer: { select: { isBlacklisted: true } },
        blacklistFlag: { select: { id: true } },
      },
    });
    if (!order?.customerId || !order.customer?.isBlacklisted) return;
    if (order.blacklistFlag) return;
    await this.flag(
      { storeId, customerId: order.customerId, orderId },
      heldStatus(await this.settings(storeId)),
    );
  }

  /** "Send anyway" / "Cancel shipment". An exact retry returns the same result. */
  async decide(
    storeId: string,
    userId: string,
    orderId: string,
    action: BlacklistDecisionAction,
  ): Promise<BlacklistedOrderDto> {
    const target =
      action === 'CANCEL'
        ? BlacklistedOrderStatus.CANCELLED
        : BlacklistedOrderStatus.SENT_ANYWAY;
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await lockDuplicateReviewStore(tx, storeId);
      const flag = await tx.blacklistedOrder.findFirst({
        where: { orderId, storeId },
        include: {
          order: {
            select: {
              id: true,
              orderName: true,
              status: true,
              connection: { select: { platform: true } },
              dispatch: { select: { status: true } },
            },
          },
        },
      });
      if (!flag) throw new NotFoundException('Blacklisted order not found');
      if (flag.status === target) return; // exact retry
      if (!isOpenFlag(flag.status))
        throw new ConflictException({
          statusCode: 409,
          error: 'Conflict',
          reason: 'BLACKLIST_DECISION_CONFLICT',
          message: `${label(flag.order)} was already ${
            flag.status === BlacklistedOrderStatus.CANCELLED
              ? 'cancelled'
              : 'sent anyway'
          }. Refresh the list.`,
          status: flag.status,
        });
      if (isShipped(flag.order))
        throw new ConflictException(
          `${label(flag.order)} was already sent to a courier, so there is nothing to decide`,
        );
      const { count } = await tx.blacklistedOrder.updateMany({
        where: { id: flag.id, status: flag.status },
        data: {
          status: target,
          automatic: false,
          decidedAt: now,
          decidedByUserId: userId,
        },
      });
      if (count !== 1)
        throw new ConflictException(
          'This order was just decided by someone else. Refresh the list.',
        );
      if (target === BlacklistedOrderStatus.CANCELLED)
        await this.cancelInTx(tx, flag.order, now, false);
      else
        await tx.ecommerceOrderEvent.upsert({
          where: {
            orderId_providerEventId: {
              orderId,
              providerEventId: decisionEventId(orderId),
            },
          },
          create: {
            orderId,
            providerEventId: decisionEventId(orderId),
            source: 'SYSTEM',
            type: OrderEventType.BLACKLIST_ORDER_SENT_ANYWAY,
            title: 'Sent anyway: blacklisted customer',
            message:
              'Released for shipping from the Blacklisted Orders screen.',
            metadata: { decidedByUserId: userId },
            occurredAt: now,
            synthetic: false,
          },
          update: {}, // events are immutable once stored
        });
    });
    await this.notifications
      .resolve(storeId, [notificationKey(orderId)])
      .catch(() => undefined);
    return this.getOrder(storeId, orderId);
  }

  async getOrder(
    storeId: string,
    orderId: string,
  ): Promise<BlacklistedOrderDto> {
    const flag = await this.prisma.blacklistedOrder.findFirst({
      where: { orderId, storeId },
      include: FLAG_INCLUDE,
    });
    if (!flag) throw new NotFoundException('Blacklisted order not found');
    return toDto(flag);
  }

  async listOrders(
    storeId: string,
    query: BlacklistedOrdersQueryDto,
  ): Promise<BlacklistedOrdersResponseDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where = this.listWhere(storeId, query);
    const filtered: Prisma.BlacklistedOrderWhereInput = query.status
      ? { ...where, status: query.status }
      : where;
    const [grouped, total, rows] = await Promise.all([
      this.prisma.blacklistedOrder.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
      }),
      this.prisma.blacklistedOrder.count({ where: filtered }),
      this.prisma.blacklistedOrder.findMany({
        where: filtered,
        include: FLAG_INCLUDE,
        orderBy: [{ order: { processedAt: 'desc' } }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    const byStatus = new Map(grouped.map((g) => [g.status, g._count._all]));
    const counts: BlacklistedOrderCountsDto = {
      all: grouped.reduce((sum, g) => sum + g._count._all, 0),
      pending: byStatus.get(BlacklistedOrderStatus.PENDING) ?? 0,
      sentAnyway: byStatus.get(BlacklistedOrderStatus.SENT_ANYWAY) ?? 0,
      cancelled: byStatus.get(BlacklistedOrderStatus.CANCELLED) ?? 0,
      warned: byStatus.get(BlacklistedOrderStatus.WARNED) ?? 0,
    };
    return { orders: rows.map(toDto), counts, total, page, limit };
  }

  /** Blacklist first-screen cards (all time). */
  async storeCounts(
    storeId: string,
  ): Promise<{ blacklistedOrdersCount: number; pendingOrdersCount: number }> {
    const [blacklistedOrdersCount, pendingOrdersCount] = await Promise.all([
      this.prisma.blacklistedOrder.count({ where: { storeId } }),
      this.prisma.blacklistedOrder.count({
        where: { storeId, status: BlacklistedOrderStatus.PENDING },
      }),
    ]);
    return { blacklistedOrdersCount, pendingOrdersCount };
  }

  /** True when Blacklist Protection or a merchant cancelled the order. */
  async isCancelledBlacklistedOrder(orderId: string): Promise<boolean> {
    const flag = await this.prisma.blacklistedOrder.findUnique({
      where: { orderId },
      select: { status: true },
    });
    return flag?.status === BlacklistedOrderStatus.CANCELLED;
  }

  private listWhere(
    storeId: string,
    query: BlacklistedOrdersQueryDto,
  ): Prisma.BlacklistedOrderWhereInput {
    const range = resolveRange(query);
    const processedAt: Prisma.DateTimeFilter = {};
    if (range.from) processedAt.gte = range.from;
    if (range.to) processedAt.lt = range.to;
    const order: Prisma.EcommerceOrderWhereInput = {
      ...((range.from || range.to) && { processedAt }),
    };
    const where: Prisma.BlacklistedOrderWhereInput = { storeId, order };
    const search = query.search?.trim();
    if (search) {
      const normalized = customerPhoneIdentity(search)?.phone;
      where.OR = [
        { order: { orderName: { contains: search, mode: 'insensitive' } } },
        { order: { externalOrderId: search } },
        { customer: { phone: { contains: search, mode: 'insensitive' } } },
        ...(normalized && normalized !== search
          ? [{ customer: { phone: { contains: normalized } } }]
          : []),
        { customer: { name: { contains: search, mode: 'insensitive' } } },
      ];
    }
    return where;
  }

  private async flag(
    params: { storeId: string; customerId: string; orderId: string },
    requested: { status: BlacklistedOrderStatus; automatic: boolean },
  ): Promise<BlacklistedOrderStatus | null> {
    const { storeId, customerId, orderId } = params;
    const now = new Date();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await lockDuplicateReviewStore(tx, storeId);
      const order = await tx.ecommerceOrder.findFirst({
        where: { id: orderId, connection: { storeId } },
        select: {
          id: true,
          orderName: true,
          status: true,
          connection: { select: { platform: true } },
          dispatch: { select: { status: true } },
          blacklistFlag: { select: { status: true } },
        },
      });
      if (!order) return null;
      if (order.blacklistFlag)
        return { status: order.blacklistFlag.status, created: false, order };
      // Nothing left to hold or cancel once it is with a courier or cancelled.
      const status =
        isShipped(order) || order.status === EcommerceOrderStatus.CANCELLED
          ? BlacklistedOrderStatus.WARNED
          : requested.status;
      const automatic =
        status === BlacklistedOrderStatus.CANCELLED && requested.automatic;
      await tx.blacklistedOrder.create({
        data: {
          storeId,
          orderId,
          customerId,
          status,
          automatic,
          decidedAt: automatic ? now : null,
        },
      });
      if (status === BlacklistedOrderStatus.PENDING)
        await tx.ecommerceOrderEvent.upsert({
          where: {
            orderId_providerEventId: {
              orderId,
              providerEventId: `system-blacklist-held-${orderId}`,
            },
          },
          create: {
            orderId,
            providerEventId: `system-blacklist-held-${orderId}`,
            source: 'SYSTEM',
            type: OrderEventType.BLACKLIST_ORDER_HELD,
            title: 'On hold: blacklisted customer',
            message:
              'Blacklist Protection is holding this order. Choose Send anyway or Cancel shipment.',
            occurredAt: now,
            synthetic: false,
          },
          update: {},
        });
      if (status === BlacklistedOrderStatus.CANCELLED)
        await this.cancelInTx(tx, order, now, true);
      return { status, created: true, order };
    });
    if (!outcome) return null;
    if (outcome.created)
      await this.notifyFlagged(
        storeId,
        customerId,
        outcome.order,
        outcome.status,
      ).catch(() => undefined);
    return outcome.status;
  }

  private async cancelInTx(
    tx: Prisma.TransactionClient,
    order: OrderForFlag,
    now: Date,
    automatic: boolean,
  ): Promise<void> {
    const platform = order.connection.platform;
    const isManual = platform === EcommercePlatform.MANUAL;
    if (isManual)
      await tx.ecommerceOrder.updateMany({
        where: {
          id: order.id,
          status: { not: EcommerceOrderStatus.CANCELLED },
        },
        data: { status: EcommerceOrderStatus.CANCELLED, cancelledAt: now },
      });
    await tx.ecommerceOrderEvent.upsert({
      where: {
        orderId_providerEventId: {
          orderId: order.id,
          providerEventId: decisionEventId(order.id),
        },
      },
      create: {
        orderId: order.id,
        providerEventId: decisionEventId(order.id),
        source: 'SYSTEM',
        type: OrderEventType.BLACKLIST_ORDER_CANCELLED,
        title: automatic
          ? 'Cancelled by Blacklist Protection'
          : 'Shipment cancelled: blacklisted customer',
        message: isManual
          ? null
          : `Cancelled in Zomaal only — cancel it on ${platformName(platform)} too.`,
        metadata: { automatic },
        occurredAt: now,
        synthetic: false,
      },
      update: {},
    });
  }

  private async notifyFlagged(
    storeId: string,
    customerId: string,
    order: OrderForFlag,
    status: BlacklistedOrderStatus,
  ): Promise<void> {
    // WARNED keeps the existing "warn on new order" alert (CustomerRiskService).
    if (status === BlacklistedOrderStatus.PENDING)
      await this.notifications.raise({
        storeId,
        type: NotificationType.BLACKLISTED_CUSTOMER_ORDER,
        title: 'Blacklisted order on hold',
        message: `${label(order)} is from a blacklisted customer. Choose Send anyway or Cancel shipment.`,
        entityType: 'ECOMMERCE_ORDER',
        entityId: order.id,
        metadata: { customerId, blacklistStatus: status },
        dedupeKey: notificationKey(order.id),
      });
    else if (status === BlacklistedOrderStatus.CANCELLED) {
      const isManual = order.connection.platform === EcommercePlatform.MANUAL;
      await this.notifications.raise({
        storeId,
        type: NotificationType.BLACKLISTED_CUSTOMER_ORDER,
        title: 'Blacklisted order cancelled',
        message: isManual
          ? `${label(order)} was cancelled automatically: the customer is blacklisted.`
          : `${label(order)} was cancelled in Zomaal automatically: the customer is blacklisted. Cancel it on ${platformName(order.connection.platform)} too.`,
        entityType: 'ECOMMERCE_ORDER',
        entityId: order.id,
        metadata: { customerId, blacklistStatus: status },
        // Informational: no decision left, so a separate one-shot key.
        dedupeKey: `${notificationKey(order.id)}:auto-cancelled`,
      });
    }
  }

  private settings(storeId: string): Promise<BlacklistSettings> {
    return this.prisma.blacklistSettings.upsert({
      where: { storeId },
      create: { storeId },
      update: {},
    });
  }
}

export function intakeStatus(settings: BlacklistSettings): {
  status: BlacklistedOrderStatus;
  automatic: boolean;
} {
  if (!settings.protectionEnabled)
    return { status: BlacklistedOrderStatus.WARNED, automatic: false };
  switch (settings.protectionMode) {
    case BlacklistProtectionMode.AUTO_CANCEL:
      return { status: BlacklistedOrderStatus.CANCELLED, automatic: true };
    case BlacklistProtectionMode.ASK_FIRST:
      return { status: BlacklistedOrderStatus.PENDING, automatic: false };
    default:
      return { status: BlacklistedOrderStatus.WARNED, automatic: false };
  }
}

/** Orders that were not new when found: held for a decision, never auto-cancelled. */
export function heldStatus(settings: BlacklistSettings): {
  status: BlacklistedOrderStatus;
  automatic: boolean;
} {
  const held =
    settings.protectionEnabled &&
    settings.protectionMode !== BlacklistProtectionMode.WARN_ONLY;
  return {
    status: held
      ? BlacklistedOrderStatus.PENDING
      : BlacklistedOrderStatus.WARNED,
    automatic: false,
  };
}

function resolveRange(query: BlacklistedOrdersQueryDto): {
  from: Date | null;
  to: Date | null;
} {
  const timezone = query.timezone || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format();
  } catch {
    throw new BadRequestException('timezone must be a valid IANA timezone');
  }
  for (const [field, value] of [
    ['from', query.from],
    ['to', query.to],
  ] as const) {
    if (
      value &&
      new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
    )
      throw new BadRequestException(`${field} must be a valid calendar date`);
  }
  if (query.from && query.to && query.from > query.to)
    throw new BadRequestException('from must be on or before to');
  const nextDay = (day: string) => {
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + 1);
    return date.toISOString().slice(0, 10);
  };
  return {
    from: query.from ? dateInZone(query.from, timezone) : null,
    to: query.to ? dateInZone(nextDay(query.to), timezone) : null,
  };
}

function toDto(flag: FlagRow): BlacklistedOrderDto {
  const order = flag.order;
  const platform = order.connection.platform;
  return {
    orderId: order.id,
    orderName: order.orderName,
    externalOrderId: order.externalOrderId,
    platform,
    orderStatus: order.status,
    fulfillmentStatus: order.fulfillmentStatus,
    placedAt: order.processedAt.toISOString(),
    currency: order.currency,
    totalCollected: order.totalCollected.toFixed(2),
    codAmount: order.codAmount?.toFixed(2) ?? null,
    itemCount: order.itemCount,
    lines: order.lines.map((line) => ({
      name: line.name,
      sku: line.sku,
      quantity: line.quantity,
      unitPrice: line.unitPrice.toFixed(2),
      totalPrice: line.totalPrice.toFixed(2),
    })),
    shippingCity: order.shippingCity,
    shippingAddress: order.manualShippingAddress,
    customer: flag.customer,
    dispatch: order.dispatch
      ? {
          provider: order.dispatch.provider,
          status: order.dispatch.status,
          trackingNumber:
            order.dispatch.providerTracking ?? order.dispatch.merchantTracking,
        }
      : null,
    status: flag.status,
    automatic: flag.automatic,
    flaggedAt: flag.createdAt.toISOString(),
    decidedAt: flag.decidedAt?.toISOString() ?? null,
    canDecide: isOpenFlag(flag.status) && !isShipped(order),
    platformCancelRequired:
      flag.status === BlacklistedOrderStatus.CANCELLED &&
      platform !== EcommercePlatform.MANUAL &&
      order.status !== EcommerceOrderStatus.CANCELLED,
  };
}

function isOpenFlag(status: BlacklistedOrderStatus): boolean {
  return (
    status === BlacklistedOrderStatus.PENDING ||
    status === BlacklistedOrderStatus.WARNED
  );
}

function isShipped(order: { dispatch: { status: string } | null }): boolean {
  return !!order.dispatch && order.dispatch.status !== 'FAILED';
}

function decisionEventId(orderId: string): string {
  return `system-blacklist-decision-${orderId}`;
}

export function notificationKey(orderId: string): string {
  return `${NotificationType.BLACKLISTED_CUSTOMER_ORDER}:${orderId}`;
}

function label(order: { orderName: string | null; id: string }): string {
  return order.orderName
    ? `Order ${order.orderName}`
    : `Order ${order.id.slice(0, 8)}`;
}

function platformName(platform: EcommercePlatform): string {
  return platform.charAt(0) + platform.slice(1).toLowerCase();
}
