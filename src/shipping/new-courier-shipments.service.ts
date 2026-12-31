import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, ShippingShipmentStatus } from '@prisma/client';
import { CustomerRiskService } from '../customers/customer-risk.service';
import { EcommerceOrderFinancialService } from '../ecommerce/ecommerce-order-financial.service';
import { PrismaService } from '../prisma/prisma.service';
import { courierRangeWhere } from './courier-range';
import type { CourierDateRangeQueryDto } from './dto/courier-range.dto';
import { staleShipmentStatus } from './shipment-status-chronology';

export type NewCourier = 'olivraison' | 'cathedis' | 'digylog';

/** Dispatch.provider values for the couriers built on this service. */
export const NEW_COURIER_DISPATCH_PROVIDER: Record<NewCourier, string> = {
  olivraison: 'OLIVRAISON',
  cathedis: 'CATHEDIS',
  digylog: 'DIGYLOG',
};

const LABEL: Record<NewCourier, string> = {
  olivraison: 'Olivraison',
  cathedis: 'Cathedis',
  digylog: 'Digylog',
};

export type NewCourierSnapshot = {
  providerCode: string;
  providerId?: string | null;
  providerStatus: string;
  normalizedStatus: ShippingShipmentStatus;
  reference?: string | null;
  recipientName?: string | null;
  recipientPhone?: string | null;
  address?: string | null;
  city?: string | null;
  codAmount?: Prisma.Decimal | null;
  fee?: Prisma.Decimal | null;
  comment?: string | null;
  providerCreatedAt?: Date | null;
  providerUpdatedAt?: Date | null;
};

export type NewCourierEvent = {
  /** Stable key so a replayed webhook or repeated sync is stored once. */
  key: string;
  message?: string | null;
  actor?: string | null;
  eventAt?: Date | null;
};

export type NewCourierListQuery = CourierDateRangeQueryDto & {
  search?: string;
  status?: ShippingShipmentStatus;
  page?: number;
  limit?: number;
};

/**
 * The couriers' tables have identical columns, so one set of delegate types
 * (Olivraison's) describes them all.
 */
type Delegates = {
  connection: Prisma.OlivraisonConnectionDelegate;
  shipment: Prisma.OlivraisonShipmentDelegate;
  event: Prisma.OlivraisonTrackingEventDelegate;
};
type ShipmentWhere = Prisma.OlivraisonShipmentWhereInput;

/**
 * Persistence shared by Olivraison, Cathedis and Digylog, whose tables have the
 * same shape. Follows the rules every courier uses: one row per (store, tracking
 * code), an advisory lock per parcel, stale or terminal-regressing updates
 * ignored, events keyed so replays are idempotent, and the same financial and
 * customer-risk effects whether the status came from a webhook or a sync.
 */
@Injectable()
export class NewCourierShipmentsService {
  private readonly logger = new Logger(NewCourierShipmentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly financialService: EcommerceOrderFinancialService,
    private readonly customerRisk: CustomerRiskService,
  ) {}

  async persist(
    courier: NewCourier,
    storeId: string,
    snapshot: NewCourierSnapshot,
    rawPayload: unknown,
    event?: NewCourierEvent,
  ) {
    const eventKey = event?.key ?? `status:${snapshot.providerStatus}`;
    const eventAt = event?.eventAt ?? snapshot.providerUpdatedAt ?? new Date();

    const { shipment, previousStatus, ignored } =
      await this.prisma.$transaction(async (tx) => {
        const db = delegates(tx, courier);
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`${courier.toUpperCase()}:${storeId}:${snapshot.providerCode}`}, 0))`;
        const connection = await db.connection.findUnique({
          where: { storeId },
          select: { id: true },
        });
        const dispatch = snapshot.reference
          ? await tx.ecommerceOrderDispatch.findFirst({
              where: {
                provider: NEW_COURIER_DISPATCH_PROVIDER[courier],
                merchantTracking: snapshot.reference,
                order: { connection: { storeId } },
              },
              select: { id: true },
            })
          : null;
        const key = {
          storeId_providerCode: {
            storeId,
            providerCode: snapshot.providerCode,
          },
        };
        const previous = await db.shipment.findUnique({
          where: key,
          select: { normalizedStatus: true, providerUpdatedAt: true },
        });
        if (
          staleShipmentStatus(
            previous,
            snapshot.normalizedStatus,
            snapshot.providerUpdatedAt,
          )
        ) {
          return {
            shipment: await db.shipment.findUniqueOrThrow({ where: key }),
            previousStatus: previous!.normalizedStatus,
            ignored: true,
          };
        }
        const data = { ...snapshot, rawPayload: jsonValue(rawPayload) };
        const shipment = (await db.shipment.upsert({
          where: key,
          create: {
            storeId,
            connectionId: connection?.id,
            dispatchId: dispatch?.id,
            ...data,
            lastActionAt: eventAt,
          },
          update: {
            connectionId: connection?.id,
            ...(dispatch?.id ? { dispatchId: dispatch.id } : {}),
            // A partial update (a webhook carries only code and status) keeps
            // the recipient, COD and dates already stored.
            ...withoutEmpty(snapshot),
            rawPayload: data.rawPayload,
            lastActionAt: eventAt,
          },
        })) as { id: string; dispatchId: string | null };
        await db.event.upsert({
          where: {
            shipmentId_providerEventKey: {
              shipmentId: shipment.id,
              providerEventKey: eventKey,
            },
          },
          create: {
            shipmentId: shipment.id,
            providerEventKey: eventKey,
            providerStatus: snapshot.providerStatus,
            normalizedStatus: snapshot.normalizedStatus,
            message: event?.message ?? null,
            actor: event?.actor ?? LABEL[courier],
            eventAt,
            rawPayload: jsonValue(rawPayload),
          },
          update: {},
        });
        return {
          shipment,
          previousStatus: previous?.normalizedStatus ?? null,
          ignored: false,
        };
      });

    if (ignored) return shipment;
    if (shipment.dispatchId) {
      try {
        await this.financialService.syncFromDispatchId(shipment.dispatchId);
      } catch (err) {
        this.logger.warn(
          `Financial sync failed for dispatch ${shipment.dispatchId}: ${String(err)}`,
        );
      }
    }
    if (
      previousStatus !== snapshot.normalizedStatus &&
      (snapshot.normalizedStatus === ShippingShipmentStatus.REFUSED ||
        snapshot.normalizedStatus === ShippingShipmentStatus.UNREACHABLE)
    ) {
      await this.customerRisk
        .recordShipmentOutcome({
          storeId,
          phone: snapshot.recipientPhone,
          name: snapshot.recipientName,
          outcome:
            snapshot.normalizedStatus === ShippingShipmentStatus.REFUSED
              ? 'REFUSALS'
              : 'NO_ANSWER',
        })
        .catch((err) =>
          this.logger.warn(`Customer risk tracking failed: ${String(err)}`),
        );
    }
    return shipment;
  }

  async list(courier: NewCourier, storeId: string, query: NewCourierListQuery) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const search = query.search?.trim();
    const where: ShipmentWhere = {
      storeId,
      ...(query.status ? { normalizedStatus: query.status } : {}),
      ...courierRangeWhere(query),
      ...(search
        ? {
            OR: [
              'providerCode',
              'reference',
              'recipientName',
              'recipientPhone',
              'city',
            ].map(
              (field): ShipmentWhere => ({
                [field]: { contains: search, mode: 'insensitive' },
              }),
            ),
          }
        : {}),
    };
    const db = delegates(this.prisma, courier);
    const [total, rows] = await Promise.all([
      db.shipment.count({ where }) as Promise<number>,
      db.shipment.findMany({
        where,
        orderBy: [{ providerCreatedAt: 'desc' }, { createdAt: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }) as Promise<Record<string, unknown>[]>,
    ]);
    return {
      data: rows.map(present),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async detail(courier: NewCourier, storeId: string, code: string) {
    const row = (await delegates(this.prisma, courier).shipment.findUnique({
      where: { storeId_providerCode: { storeId, providerCode: code } },
      include: { events: { orderBy: { eventAt: 'desc' } } },
    })) as Record<string, unknown> | null;
    if (!row)
      throw new NotFoundException(`${LABEL[courier]} shipment not found`);
    return present(row);
  }

  async timeline(courier: NewCourier, storeId: string, code: string) {
    const row = await this.detail(courier, storeId, code);
    return {
      providerCode: row.providerCode,
      providerStatus: row.providerStatus,
      normalizedStatus: row.normalizedStatus,
      lastActionAt: row.lastActionAt,
      events: row.events ?? [],
    };
  }

  /** Non-terminal parcels to refresh, oldest refresh first. */
  activeCodes(courier: NewCourier, storeId: string, limit: number) {
    return delegates(this.prisma, courier).shipment.findMany({
      where: {
        storeId,
        normalizedStatus: {
          notIn: [
            ShippingShipmentStatus.DELIVERED,
            ShippingShipmentStatus.CANCELLED,
            ShippingShipmentStatus.RETURNED_TO_SELLER,
            ShippingShipmentStatus.RETURNED_TO_STOCK,
          ],
        },
      },
      orderBy: { updatedAt: 'asc' },
      take: limit,
      select: { providerCode: true, providerId: true, reference: true },
    }) as Promise<
      {
        providerCode: string;
        providerId: string | null;
        reference: string | null;
      }[]
    >;
  }
}

export function delegates(
  client: PrismaService | Prisma.TransactionClient,
  courier: NewCourier,
): Delegates {
  switch (courier) {
    case 'olivraison':
      return {
        connection: client.olivraisonConnection,
        shipment: client.olivraisonShipment,
        event: client.olivraisonTrackingEvent,
      };
    case 'cathedis':
      return {
        connection: client.cathedisConnection,
        shipment: client.cathedisShipment,
        event: client.cathedisTrackingEvent,
      } as unknown as Delegates;
    case 'digylog':
      return {
        connection: client.digylogConnection,
        shipment: client.digylogShipment,
        event: client.digylogTrackingEvent,
      } as unknown as Delegates;
  }
}

function present(row: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === 'rawPayload') continue;
    if (value instanceof Prisma.Decimal) out[key] = value.toFixed(2);
    else if (value instanceof Date) out[key] = value.toISOString();
    else if (key === 'events' && Array.isArray(value))
      out[key] = value.map((item: object) => present(item));
    else out[key] = value;
  }
  return out;
}

function jsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? {})) as Prisma.InputJsonValue;
}

function withoutEmpty<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, item]) => item !== null && item !== undefined,
    ),
  ) as Partial<T>;
}
