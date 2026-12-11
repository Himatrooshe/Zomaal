import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BlacklistSettings,
  BlacklistedOrderStatus,
  Customer,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { StoreAccessService } from '../access/store-access.service';
import { UpdateBlacklistSettingsDto } from './dto/blacklist.dto';
import {
  computeRiskDistances,
  hasCrossedRiskLimit,
} from './customer-risk.util';
// Plain constants file, no NestJS module involved — safe to import directly
// rather than duplicating the event type as a raw string.
import { OrderEventType } from '../ecommerce/constants/order-event-type';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationType } from '../notifications/notification-type';
import { DuplicateOrdersService } from './duplicate-orders.service';
import { BlacklistProtectionService } from './blacklist-protection.service';

import { customerPhoneIdentity } from './customer-phone.util';

export type RiskCategory =
  | 'RETURNS'
  | 'CANCELLATIONS'
  | 'REFUSALS'
  | 'NO_ANSWER';

const COUNTER_FIELD: Record<RiskCategory, keyof Customer> = {
  RETURNS: 'returnsCount',
  CANCELLATIONS: 'cancellationsCount',
  REFUSALS: 'refusalsCount',
  NO_ANSWER: 'noAnswerCount',
};

const CATEGORY_LABEL: Record<RiskCategory, string> = {
  RETURNS: 'return',
  CANCELLATIONS: 'cancellation',
  REFUSALS: 'refusal',
  NO_ANSWER: 'no-answer',
};

/**
 * Core Customer/BlacklistSettings engine. Reused by every place a risk
 * signal originates: e-commerce sync (Shopify/YouCan/Lightfunnels), the
 * Shopify webhook path, manual order creation, ReturnRequestService, and
 * each courier's status-transition webhook. None of those call sites live
 * in this module, so this stays free of any dependency on EcommerceModule/
 * ShippingModule to avoid a circular module dependency — callers there are
 * responsible for their own side effects (e.g. inserting the "blacklisted
 * customer placed a new order" SYSTEM timeline event) using the
 * isBlacklisted flag this returns.
 */
@Injectable()
export class CustomerRiskService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storeAccess: StoreAccessService,
    private readonly notifications: NotificationsService,
    private readonly duplicates: DuplicateOrdersService,
    private readonly protection: BlacklistProtectionService,
  ) {}

  /**
   * Resolves-or-creates the Customer identified by (storeId, phone). Returns
   * null when there is no phone to identify them by — every call site must
   * treat that as "cannot track this order/shipment as a customer" rather
   * than fail the caller's own operation.
   */
  async upsertCustomer(params: {
    storeId: string;
    phone: string | null | undefined;
    name?: string | null;
    address?: string | null;
    city?: string | null;
  }): Promise<Customer | null> {
    if (!params.phone?.trim()) return null;
    const store = await this.prisma.store.findUniqueOrThrow({
      where: { id: params.storeId },
      select: { country: true },
    });
    const identity = customerPhoneIdentity(params.phone, store.country)!;
    const phone = identity.phone;
    return this.prisma.$transaction(async (tx) => {
      // All formats of the same phone take one lock, including the first insert.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'customer-phone:' + params.storeId + ':' + phone}, 0))::text`;
      const candidates = await tx.$queryRaw<Customer[]>`SELECT * FROM "Customer"
        WHERE "storeId" = ${params.storeId}
        AND regexp_replace("phone", '[^0-9]', '', 'g') = ANY(${identity.digitAliases}::text[])
        ORDER BY "createdAt", id FOR UPDATE`;
      const equivalent = candidates.filter(
        (c) => customerPhoneIdentity(c.phone, store.country)?.phone === phone,
      );
      if (equivalent.length > 1)
        throw new ConflictException(
          'Multiple historical customer records use this phone. Reconcile their histories before adding another order.',
        );
      const metadata = {
        ...(params.name !== undefined && { name: params.name?.trim() || null }),
        ...(params.address !== undefined && {
          address: params.address?.trim() || null,
        }),
        ...(params.city !== undefined && { city: params.city?.trim() || null }),
      };
      // Rename a single legacy formatted row in place: stable ID, risk and history.
      if (equivalent[0] && equivalent[0].phone !== phone)
        return tx.customer.update({
          where: { id: equivalent[0].id },
          data: { phone, ...metadata },
        });
      return tx.customer.upsert({
        where: { storeId_phone: { storeId: params.storeId, phone } },
        create: {
          storeId: params.storeId,
          phone,
          name: params.name?.trim() || null,
          address: params.address?.trim() || null,
          city: params.city?.trim() || null,
        },
        update: metadata,
      });
    });
  }

  /**
   * Called once per genuinely new order (not a re-sync of an existing one).
   * Bumps totalOrders and, if the customer is already blacklisted and the
   * store has "Warn on new order" on, writes a SYSTEM order-timeline event
   * directly (not via EcommerceOrderTimelineService — that service lives in
   * EcommerceModule, which ShopifyModule cannot depend on without a module
   * cycle, since EcommerceModule already depends on ShopifyModule; a single
   * upsert here needs no more than the Prisma access this service already
   * has). Every caller (sync, Shopify webhook, manual order creation)
   * shares this one implementation instead of duplicating the warning logic.
   */
  async recordNewOrder(params: {
    storeId: string;
    customerId: string;
    isBlacklisted: boolean;
    orderId: string;
    occurredAt: Date;
  }): Promise<void> {
    await this.prisma.customer.updateMany({
      where: { id: params.customerId },
      data: { totalOrders: { increment: 1 } },
    });

    // Never fail order ingestion because duplicate detection failed.
    await this.duplicates
      .checkNewOrder({
        storeId: params.storeId,
        customerId: params.customerId,
        orderId: params.orderId,
      })
      .catch(() => undefined);

    if (!params.isBlacklisted) {
      return;
    }

    // Blacklist Protection flags the order (Blacklisted Orders screen) and
    // holds or cancels it per the store's mode. Held/cancelled orders get
    // their own alert; only flagged-only (WARNED) orders keep the warning.
    const flagged = await this.protection
      .flagNewOrder({
        storeId: params.storeId,
        customerId: params.customerId,
        orderId: params.orderId,
      })
      .catch(() => null);
    if (
      flagged === BlacklistedOrderStatus.PENDING ||
      flagged === BlacklistedOrderStatus.CANCELLED
    ) {
      return;
    }

    const settings = await this.getSettings(params.storeId);
    if (!settings.warnOnNewOrder) {
      return;
    }

    const occurredAt = Number.isNaN(params.occurredAt.getTime())
      ? new Date()
      : params.occurredAt;
    await this.prisma.ecommerceOrderEvent.upsert({
      where: {
        orderId_providerEventId: {
          orderId: params.orderId,
          providerEventId: `system-blacklist-warning-${params.orderId}`,
        },
      },
      create: {
        orderId: params.orderId,
        providerEventId: `system-blacklist-warning-${params.orderId}`,
        source: 'SYSTEM',
        type: OrderEventType.CUSTOMER_BLACKLISTED_WARNING,
        title: 'Blacklisted customer placed a new order',
        occurredAt,
        synthetic: false,
      },
      update: {}, // events are immutable once stored — never overwrite
    });

    // Never fail order ingestion because an alert couldn't be written.
    await this.raiseBlacklistedOrderAlert(params).catch(() => undefined);
  }

  private async raiseBlacklistedOrderAlert(params: {
    storeId: string;
    customerId: string;
    orderId: string;
  }): Promise<void> {
    const order = await this.prisma.ecommerceOrder.findUnique({
      where: { id: params.orderId },
      select: { orderName: true },
    });
    const label = order?.orderName ? `Order ${order.orderName}` : 'A new order';
    await this.notifications.raise({
      storeId: params.storeId,
      type: NotificationType.BLACKLISTED_CUSTOMER_ORDER,
      title: 'Blacklisted customer placed an order',
      message: `${label} is from a blacklisted customer. Review it before shipping.`,
      entityType: 'ECOMMERCE_ORDER',
      entityId: params.orderId,
      metadata: { customerId: params.customerId },
      dedupeKey: `${NotificationType.BLACKLISTED_CUSTOMER_ORDER}:${params.orderId}`,
    });
  }

  /**
   * Increments one risk counter and auto-blacklists if the store's
   * configured limit is crossed. Returns the customer's blacklist state
   * after the increment, so the caller can decide whether to surface a
   * warning (e.g. "blacklisted customer placed a new order").
   */
  async incrementRiskCounter(
    storeId: string,
    customerId: string,
    category: RiskCategory,
  ): Promise<{ isBlacklisted: boolean }> {
    const field = COUNTER_FIELD[category];
    const customer = await this.prisma.customer.update({
      where: { id: customerId },
      data: { [field]: { increment: 1 } },
    });

    if (customer.isBlacklisted) {
      return { isBlacklisted: true };
    }

    const settings = await this.getSettings(storeId);
    const crossed = this.evaluateThreshold(customer, settings);
    if (!crossed) {
      return { isBlacklisted: false };
    }

    await this.prisma.customer.update({
      where: { id: customerId },
      data: {
        isBlacklisted: true,
        blacklistReason: this.autoBlacklistReason(customer),
        blacklistedAt: new Date(),
      },
    });
    // Never fail the courier/returns caller over flagging open orders.
    await this.protection
      .flagOpenOrders(storeId, customerId)
      .catch(() => undefined);
    return { isBlacklisted: true };
  }

  /**
   * Takes back one counted incident (e.g. a return that turned out to be a
   * delivery: the customer kept everything). Never below zero. Does not lift
   * a blacklist: that stays a merchant decision.
   */
  async decrementRiskCounter(
    storeId: string,
    customerId: string,
    category: RiskCategory,
  ): Promise<void> {
    const field = COUNTER_FIELD[category];
    await this.prisma.customer.updateMany({
      where: { id: customerId, storeId, [field]: { gt: 0 } },
      data: { [field]: { decrement: 1 } },
    });
  }

  /**
   * An order moved to CANCELLED on its platform. A duplicate the merchant
   * cancelled from the Duplicate Orders screen is the merchant's cleanup,
   * not the customer's behaviour, so it doesn't count against them.
   */
  async recordCancellation(
    storeId: string,
    customerId: string,
    orderId: string,
  ): Promise<{ isBlacklisted: boolean } | null> {
    if (await this.duplicates.isCancelledDuplicate(orderId)) return null;
    // Same for "Cancel shipment" / auto-cancel by Blacklist Protection.
    if (await this.protection.isCancelledBlacklistedOrder(orderId)) return null;
    return this.incrementRiskCounter(storeId, customerId, 'CANCELLATIONS');
  }

  /**
   * The Refusals/No Answer counters, fed by Zomaal's own courier
   * integrations (Sendit/QuickLivraison/ForceLog/OzoneExpress/Ameex) —
   * scoped to those on purpose, see CustomerRiskService's class comment.
   * Shipments carry `userId`, not `storeId`, so this resolves the store
   * itself rather than making every one of the ~8 call sites across five
   * courier services do it. No-ops (never throws) when the user has no
   * store or no phone — a courier webhook must never 500 over this.
   */
  async recordShipmentOutcome(params: {
    /** The shipment's store. Courier shipments are store-scoped. */
    storeId?: string;
    /** Legacy callers: resolves the user's active store instead. */
    userId?: string;
    phone: string | null | undefined;
    name?: string | null;
    outcome: Extract<RiskCategory, 'REFUSALS' | 'NO_ANSWER'>;
  }): Promise<void> {
    // Must never throw — courier webhooks call this. Soft-fail when the user
    // has no active store yet.
    let store: { id: string };
    if (params.storeId) {
      store = { id: params.storeId };
    } else if (params.userId) {
      try {
        store = await this.storeAccess.requireStore(params.userId);
      } catch {
        return;
      }
    } else {
      return;
    }

    const customer = await this.upsertCustomer({
      storeId: store.id,
      phone: params.phone,
      name: params.name,
    });
    if (!customer) return;

    await this.incrementRiskCounter(store.id, customer.id, params.outcome);
  }

  async addToBlacklist(
    storeId: string,
    customerId: string,
    reason?: string,
  ): Promise<Customer> {
    const customer = await this.requireCustomer(storeId, customerId);
    const updated = await this.prisma.customer.update({
      where: { id: customer.id },
      data: {
        isBlacklisted: true,
        blacklistReason: reason?.trim() || this.autoBlacklistReason(customer),
        blacklistedAt: new Date(),
      },
    });
    if (!customer.isBlacklisted)
      await this.protection
        .flagOpenOrders(storeId, customer.id)
        .catch(() => undefined);
    return updated;
  }

  /**
   * Courier-dispatch backstop for Blacklist Protection: flags (and holds,
   * when protection is on) an order from a blacklisted customer that intake
   * did not flag. Call before the dispatch transaction, which then enforces
   * the flag with assertBlacklistAllowsDispatch.
   */
  async ensureBlacklistFlag(storeId: string, orderId: string): Promise<void> {
    await this.protection.ensureFlagged(storeId, orderId);
  }

  /**
   * Blacklist Customers "Add to blacklist" by phone. Reuses the store's
   * customer with the same normalized number (or creates one, so their
   * future orders are caught). Already blacklisted: returned unchanged.
   */
  async addPhoneToBlacklist(
    storeId: string,
    params: { phone: string; name?: string; reason?: string },
  ): Promise<Customer> {
    const store = await this.prisma.store.findUniqueOrThrow({
      where: { id: storeId },
      select: { country: true },
    });
    const identity = customerPhoneIdentity(params.phone, store.country);
    if (!identity || !/^\+\d{6,15}$/.test(identity.phone))
      throw new BadRequestException('phone must be a valid phone number');
    const existing = await this.prisma.customer.findUnique({
      where: { storeId_phone: { storeId, phone: identity.phone } },
      select: { id: true },
    });
    const customer = await this.upsertCustomer({
      storeId,
      phone: identity.phone,
      // Never overwrite an existing customer's name from this form.
      ...(!existing && params.name && { name: params.name }),
    });
    if (!customer) throw new BadRequestException('phone is required');
    if (customer.isBlacklisted) return customer;
    return this.addToBlacklist(storeId, customer.id, params.reason);
  }

  /** Resets all four risk counters to zero — "monitored again from zero". */
  async removeFromBlacklist(
    storeId: string,
    customerId: string,
  ): Promise<Customer> {
    await this.requireCustomer(storeId, customerId);
    return this.prisma.customer.update({
      where: { id: customerId },
      data: {
        isBlacklisted: false,
        blacklistReason: null,
        blacklistedAt: null,
        returnsCount: 0,
        cancellationsCount: 0,
        refusalsCount: 0,
        noAnswerCount: 0,
      },
    });
  }

  /** Creates the default (all-zero, i.e. auto-blacklist off) row on first read. */
  async getSettings(storeId: string): Promise<BlacklistSettings> {
    return this.prisma.blacklistSettings.upsert({
      where: { storeId },
      create: { storeId },
      update: {},
    });
  }

  async updateSettings(
    storeId: string,
    dto: UpdateBlacklistSettingsDto,
  ): Promise<BlacklistSettings> {
    await this.getSettings(storeId); // ensure the row exists
    return this.prisma.blacklistSettings.update({
      where: { storeId },
      data: dto,
    });
  }

  private async requireCustomer(
    storeId: string,
    customerId: string,
  ): Promise<Customer> {
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, storeId },
    });
    if (!customer) {
      throw new NotFoundException('Customer not found');
    }
    return customer;
  }

  private evaluateThreshold(
    customer: Customer,
    settings: BlacklistSettings,
  ): boolean {
    return hasCrossedRiskLimit(computeRiskDistances(customer, settings));
  }

  private autoBlacklistReason(customer: Customer): string {
    const parts: string[] = [];
    if (customer.returnsCount > 0) {
      parts.push(
        `${customer.returnsCount} ${CATEGORY_LABEL.RETURNS}${customer.returnsCount === 1 ? '' : 's'}`,
      );
    }
    if (customer.cancellationsCount > 0) {
      parts.push(
        `${customer.cancellationsCount} ${CATEGORY_LABEL.CANCELLATIONS}${customer.cancellationsCount === 1 ? '' : 's'}`,
      );
    }
    if (customer.refusalsCount > 0) {
      parts.push(
        `${customer.refusalsCount} ${CATEGORY_LABEL.REFUSALS}${customer.refusalsCount === 1 ? '' : 's'}`,
      );
    }
    if (customer.noAnswerCount > 0) {
      parts.push(`${customer.noAnswerCount} ${CATEGORY_LABEL['NO_ANSWER']}`);
    }
    return parts.length > 0 ? parts.join(', ') : 'Risk threshold reached';
  }
}
