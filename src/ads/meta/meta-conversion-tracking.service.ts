import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import {
  MetaConversionEventName,
  MetaConversionEventStatus,
  Prisma,
  type MetaConversionSettings,
} from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { StoreAccessService } from '../../access/store-access.service';
import { activeAccountWhere } from '../../billing/subscription-status.util';
import { SHIPMENT_STATUS_CTE } from '../../ecommerce/shipment-status.sql';
import { AdsTokenEncryptionService } from '../ads-token-encryption.service';
import type {
  MetaConversionTrackingDto,
  ScheduledMetaConversionsResponse,
  UpdateMetaConversionTrackingDto,
} from '../dto/meta-conversion-tracking.dto';
import {
  META_CAPI_MAX_BATCH,
  MetaConversionsApiService,
  type MetaServerEvent,
} from './meta-conversions-api.service';

// Meta rejects events whose event_time is more than 7 days old.
const META_EVENT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 5 * 60 * 1000;
const CREDENTIALS_RETRY_MS = 6 * 60 * 60 * 1000;
const MAX_BATCHES_PER_STORE = 4;

// Standard Purchase on delivery lets Meta optimize for real revenue; the
// other outcomes are custom events merchants can build conversions from.
export const META_EVENT_NAMES: Record<MetaConversionEventName, string> = {
  ORDER_PLACED: 'OrderPlaced',
  ORDER_CONFIRMED: 'OrderConfirmed',
  ORDER_DELIVERED: 'Purchase',
  ORDER_CANCELLED: 'OrderCancelled',
};

const DUE_EVENT_SELECT = {
  id: true,
  eventName: true,
  eventTime: true,
  attempts: true,
  order: {
    select: {
      id: true,
      orderName: true,
      externalOrderId: true,
      currency: true,
      netSales: true,
      shippingCity: true,
      customerId: true,
      customer: { select: { phone: true, name: true, city: true } },
    },
  },
} satisfies Prisma.MetaConversionEventSelect;

type DueEvent = Prisma.MetaConversionEventGetPayload<{
  select: typeof DUE_EVENT_SELECT;
}>;

@Injectable()
export class MetaConversionTrackingService {
  private readonly logger = new Logger(MetaConversionTrackingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storeAccess: StoreAccessService,
    private readonly encryption: AdsTokenEncryptionService,
    private readonly capi: MetaConversionsApiService,
  ) {}

  async get(userId: string): Promise<MetaConversionTrackingDto> {
    const access = await this.storeAccess.require(userId);
    return this.toDto(access.storeId);
  }

  async update(
    userId: string,
    dto: UpdateMetaConversionTrackingDto,
  ): Promise<MetaConversionTrackingDto> {
    const access = await this.storeAccess.require(userId);
    const storeId = access.storeId;
    const existing = await this.prisma.metaConversionSettings.findUnique({
      where: { storeId },
    });

    const pixelChanged = !existing || existing.pixelId !== dto.pixelId;
    const newToken = dto.accessToken?.trim() || null;
    if (pixelChanged && !newToken) {
      throw new BadRequestException(
        'accessToken is required when setting up or changing the pixel',
      );
    }

    const token =
      newToken ??
      this.encryption.decrypt(
        existing!.encryptedAccessToken,
        conversionTokenContext(storeId),
      );
    // Only a token Meta accepts for this pixel is stored.
    const pixel = await this.capi.verifyPixel(dto.pixelId, token);
    const now = new Date();

    const toggles = {
      sendOrderPlaced: dto.orderPlaced ?? existing?.sendOrderPlaced ?? true,
      sendOrderConfirmed:
        dto.orderConfirmed ?? existing?.sendOrderConfirmed ?? true,
      sendOrderDelivered:
        dto.orderDelivered ?? existing?.sendOrderDelivered ?? true,
      sendOrderCancelled:
        dto.orderCancelled ?? existing?.sendOrderCancelled ?? true,
    };
    const credentials = {
      pixelId: pixel.id,
      pixelName: pixel.name,
      ...(newToken
        ? {
            encryptedAccessToken: this.encryption.encrypt(
              newToken,
              conversionTokenContext(storeId),
            ),
          }
        : {}),
      lastVerifiedAt: now,
      lastError: null,
    };

    await this.prisma.$transaction(async (tx) => {
      await tx.metaConversionSettings.upsert({
        where: { storeId },
        create: {
          storeId,
          ...credentials,
          encryptedAccessToken: credentials.encryptedAccessToken!,
          ...toggles,
          trackingStartedAt: now,
        },
        update: { ...credentials, ...toggles },
      });
      // Credentials are valid again: anything parked by a rejected token
      // goes out on the next run.
      await tx.metaConversionEvent.updateMany({
        where: { storeId, status: MetaConversionEventStatus.PENDING },
        data: { nextAttemptAt: now },
      });
    });

    return this.toDto(storeId);
  }

  async remove(userId: string): Promise<MetaConversionTrackingDto> {
    const access = await this.storeAccess.require(userId);
    await this.prisma.$transaction([
      this.prisma.metaConversionEvent.deleteMany({
        where: {
          storeId: access.storeId,
          status: MetaConversionEventStatus.PENDING,
        },
      }),
      this.prisma.metaConversionSettings.deleteMany({
        where: { storeId: access.storeId },
      }),
    ]);
    return this.toDto(access.storeId);
  }

  /** POST /internal/ads/meta/conversions/run (Cloud Scheduler). */
  async runScheduled(): Promise<ScheduledMetaConversionsResponse> {
    const result: ScheduledMetaConversionsResponse = {
      storesProcessed: 0,
      eventsQueued: 0,
      eventsSent: 0,
      eventsSkipped: 0,
      eventsFailed: 0,
    };
    const stores = await this.prisma.metaConversionSettings.findMany({
      where: { store: { user: activeAccountWhere() } },
    });

    for (const settings of stores) {
      try {
        result.eventsQueued += await this.enqueue(settings);
        const sent = await this.sendDue(settings);
        result.eventsSent += sent.sent;
        result.eventsSkipped += sent.skipped;
        result.eventsFailed += sent.failed;
        result.storesProcessed += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Meta conversions run failed for store ${settings.storeId}: ${message}`,
        );
      }
    }
    return result;
  }

  /**
   * Queues one event per (order, outcome) for orders processed since tracking
   * started. Idempotent: the (orderId, eventName) unique key drops repeats.
   */
  async enqueue(settings: MetaConversionSettings): Promise<number> {
    const parts: Prisma.Sql[] = [];
    if (settings.sendOrderPlaced) {
      parts.push(Prisma.sql`
        SELECT "orderId", 'ORDER_PLACED' AS "eventName", "processedAt" AS "eventTime"
        FROM candidates`);
    }
    if (settings.sendOrderConfirmed) {
      parts.push(Prisma.sql`
        SELECT "orderId", 'ORDER_CONFIRMED', now()
        FROM candidates
        WHERE "normalizedStatus" IS NOT NULL
          AND "normalizedStatus" <> 'CANCELLED'::"ShippingShipmentStatus"`);
    }
    if (settings.sendOrderDelivered) {
      parts.push(Prisma.sql`
        SELECT "orderId", 'ORDER_DELIVERED', now()
        FROM candidates
        WHERE "normalizedStatus" = 'DELIVERED'::"ShippingShipmentStatus"`);
    }
    if (settings.sendOrderCancelled) {
      parts.push(Prisma.sql`
        SELECT "orderId", 'ORDER_CANCELLED', now()
        FROM candidates
        WHERE "status" = 'CANCELLED'
           OR "normalizedStatus" IN (
             'CANCELLED'::"ShippingShipmentStatus",
             'REFUSED'::"ShippingShipmentStatus"
           )`);
    }
    if (parts.length === 0) return 0;

    return this.prisma.$executeRaw(Prisma.sql`
      ${SHIPMENT_STATUS_CTE},
      candidates AS (
        SELECT o."id" AS "orderId", o."status", o."processedAt", ss."normalizedStatus"
        FROM "EcommerceOrder" o
        INNER JOIN "EcommerceConnection" c ON c."id" = o."connectionId"
        LEFT JOIN shipment_status ss ON ss."orderId" = o."id"
        WHERE c."storeId" = ${settings.storeId}
          AND o."processedAt" >= ${settings.trackingStartedAt}
      )
      INSERT INTO "MetaConversionEvent"
        ("id", "eventName", "status", "eventTime", "nextAttemptAt",
         "createdAt", "updatedAt", "storeId", "orderId")
      SELECT gen_random_uuid()::text, e."eventName"::"MetaConversionEventName",
             'PENDING'::"MetaConversionEventStatus", e."eventTime", now(),
             now(), now(), ${settings.storeId}, e."orderId"
      FROM (${Prisma.join(parts, ' UNION ALL ')}) e
      ON CONFLICT ("orderId", "eventName") DO NOTHING
    `);
  }

  async sendDue(
    settings: MetaConversionSettings,
    now: Date = new Date(),
  ): Promise<{ sent: number; skipped: number; failed: number }> {
    const totals = { sent: 0, skipped: 0, failed: 0 };
    let token: string;
    try {
      token = this.encryption.decrypt(
        settings.encryptedAccessToken,
        conversionTokenContext(settings.storeId),
      );
    } catch {
      await this.recordCredentialError(
        settings.storeId,
        'Stored access token could not be read. Re-enter it in Conversion Tracking.',
      );
      return totals;
    }

    for (let batch = 0; batch < MAX_BATCHES_PER_STORE; batch += 1) {
      const due = await this.prisma.metaConversionEvent.findMany({
        where: {
          storeId: settings.storeId,
          status: MetaConversionEventStatus.PENDING,
          nextAttemptAt: { lte: now },
        },
        orderBy: { createdAt: 'asc' },
        take: META_CAPI_MAX_BATCH,
        select: DUE_EVENT_SELECT,
      });
      if (due.length === 0) break;

      const sendable: Array<{
        id: string;
        attempts: number;
        event: MetaServerEvent;
      }> = [];
      const skipped: Array<{ id: string; reason: string }> = [];
      for (const row of due) {
        const built = buildServerEvent(row, now);
        if ('skip' in built) skipped.push({ id: row.id, reason: built.skip });
        else
          sendable.push({
            id: row.id,
            attempts: row.attempts,
            event: built.event,
          });
      }

      for (const { id, reason } of skipped) {
        await this.prisma.metaConversionEvent.update({
          where: { id },
          data: {
            status: MetaConversionEventStatus.SKIPPED,
            lastError: reason,
          },
        });
      }
      totals.skipped += skipped.length;
      if (sendable.length === 0) continue;

      const result = await this.capi.sendEvents(
        settings.pixelId,
        token,
        sendable.map((s) => s.event),
      );
      const ids = sendable.map((s) => s.id);

      if (result.ok) {
        await this.prisma.$transaction([
          this.prisma.metaConversionEvent.updateMany({
            where: { id: { in: ids } },
            data: {
              status: MetaConversionEventStatus.SENT,
              sentAt: now,
              attempts: { increment: 1 },
              lastError: null,
              rawPayload: result.raw as Prisma.InputJsonValue,
            },
          }),
          this.prisma.metaConversionSettings.update({
            where: { storeId: settings.storeId },
            data: { lastSentAt: now, lastError: null },
          }),
        ]);
        totals.sent += ids.length;
        continue;
      }

      if (result.credentialsInvalid) {
        // Park everything until the merchant re-enters the token; events
        // older than Meta's window are skipped on the next attempt.
        await this.prisma.metaConversionEvent.updateMany({
          where: { id: { in: ids } },
          data: {
            nextAttemptAt: new Date(now.getTime() + CREDENTIALS_RETRY_MS),
            lastError: result.message,
          },
        });
        await this.recordCredentialError(settings.storeId, result.message);
        break;
      }

      // Throttling/outage or a rejected batch: back off per event, give up
      // after MAX_ATTEMPTS.
      for (const { id, attempts } of sendable) {
        const nextAttempts = attempts + 1;
        const giveUp = nextAttempts >= MAX_ATTEMPTS;
        await this.prisma.metaConversionEvent.update({
          where: { id },
          data: {
            attempts: nextAttempts,
            lastError: result.message,
            rawPayload: result.raw as Prisma.InputJsonValue,
            ...(giveUp
              ? { status: MetaConversionEventStatus.FAILED }
              : {
                  nextAttemptAt: new Date(
                    now.getTime() + RETRY_BASE_MS * 2 ** attempts,
                  ),
                }),
          },
        });
        if (giveUp) totals.failed += 1;
      }
      if (!result.retryable) {
        await this.prisma.metaConversionSettings.update({
          where: { storeId: settings.storeId },
          data: { lastError: result.message },
        });
      }
      break;
    }
    return totals;
  }

  private async recordCredentialError(storeId: string, message: string) {
    await this.prisma.metaConversionSettings.update({
      where: { storeId },
      data: { lastError: message },
    });
  }

  private async toDto(storeId: string): Promise<MetaConversionTrackingDto> {
    const settings = await this.prisma.metaConversionSettings.findUnique({
      where: { storeId },
    });
    if (!settings) {
      return {
        configured: false,
        active: false,
        pixelId: null,
        pixelName: null,
        hasAccessToken: false,
        events: {
          orderPlaced: true,
          orderConfirmed: true,
          orderDelivered: true,
          orderCancelled: true,
        },
        trackingStartedAt: null,
        lastSentAt: null,
        lastError: null,
        pendingEvents: 0,
      };
    }
    const pendingEvents = await this.prisma.metaConversionEvent.count({
      where: { storeId, status: MetaConversionEventStatus.PENDING },
    });
    const events = {
      orderPlaced: settings.sendOrderPlaced,
      orderConfirmed: settings.sendOrderConfirmed,
      orderDelivered: settings.sendOrderDelivered,
      orderCancelled: settings.sendOrderCancelled,
    };
    return {
      configured: true,
      active:
        Object.values(events).some(Boolean) && settings.lastError === null,
      pixelId: settings.pixelId,
      pixelName: settings.pixelName,
      hasAccessToken: true,
      events,
      trackingStartedAt: settings.trackingStartedAt.toISOString(),
      lastSentAt: settings.lastSentAt?.toISOString() ?? null,
      lastError: settings.lastError,
      pendingEvents,
    };
  }
}

export function conversionTokenContext(storeId: string): string {
  return `ads:META:conversions:${storeId}:access-token`;
}

/** Meta normalization: trim + lowercase, then SHA-256 hex. */
export function hashForMeta(value: string): string {
  return createHash('sha256').update(value.trim().toLowerCase()).digest('hex');
}

/** E.164 → digits only, as Meta expects for `ph`. */
export function normalizePhoneForMeta(
  phone: string | null | undefined,
): string | null {
  if (!phone || !phone.trim().startsWith('+')) return null;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 8 ? digits : null;
}

export function buildServerEvent(
  row: DueEvent,
  now: Date,
): { event: MetaServerEvent } | { skip: string } {
  if (now.getTime() - row.eventTime.getTime() > META_EVENT_MAX_AGE_MS) {
    return { skip: "Older than Meta's 7-day event window" };
  }
  const order = row.order;
  const phone = normalizePhoneForMeta(order.customer?.phone);
  if (!phone) {
    return { skip: 'Order has no customer phone to match on' };
  }

  const userData: Record<string, string[]> = { ph: [hashForMeta(phone)] };
  if (order.customerId) userData.external_id = [hashForMeta(order.customerId)];
  const city = (order.customer?.city ?? order.shippingCity ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
  if (city) userData.ct = [hashForMeta(city)];
  const nameParts = (order.customer?.name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (nameParts.length > 0) userData.fn = [hashForMeta(nameParts[0])];
  if (nameParts.length > 1)
    userData.ln = [hashForMeta(nameParts[nameParts.length - 1])];

  return {
    event: {
      event_name: META_EVENT_NAMES[row.eventName],
      event_time: Math.floor(row.eventTime.getTime() / 1000),
      event_id: row.id,
      action_source: 'system_generated',
      user_data: userData,
      custom_data: {
        currency: order.currency,
        // Outbound API payload only; the stored amount stays Decimal.
        value: Number(order.netSales.toFixed(2)),
        order_id: order.orderName ?? order.externalOrderId,
      },
    },
  };
}
