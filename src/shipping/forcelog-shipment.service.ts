import {
  withOrderTransaction,
  transactionPrisma,
} from '../prisma/order-transaction';
import { staleShipmentStatus } from './shipment-status-chronology';
import {
  BadGatewayException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  ShippingShipmentStatus,
  type ForceLogShipment,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { ForceLogParcelDto } from './dto/forcelog-parcel.dto';
import type {
  ForceLogShipmentQueryDto,
  ForceLogSyncQueryDto,
} from './dto/forcelog-shipment-query.dto';
import { ForceLogClient } from './forcelog.client';
import { ForceLogConnectionService } from './forcelog-connection.service';
import {
  normalizeForceLogStatus,
  normalizeForceLogStatusCode,
} from './forcelog-status';
import { EcommerceOrderFinancialService } from '../ecommerce/ecommerce-order-financial.service';
import { CustomerRiskService } from '../customers/customer-risk.service';
import { courierRangeWhere } from './courier-range';

type ProviderRecord = Record<string, unknown>;

type ForceLogSnapshot = {
  providerCode: string;
  providerStatus: string;
  situation: string | null;
  normalizedStatus: ReturnType<typeof normalizeForceLogStatus>;
  reference: string | null;
  recipientName: string | null;
  recipientPhone: string | null;
  address: string | null;
  city: string | null;
  codAmount: Prisma.Decimal | null;
  fee: Prisma.Decimal | null;
  canOpen: boolean | null;
  comment: string | null;
  productNature: string | null;
  providerCreatedAt: Date | null;
  providerUpdatedAt: Date | null;
};

@Injectable()
export class ForceLogShipmentService {
  private readonly logger = new Logger(ForceLogShipmentService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly client: ForceLogClient,
    private readonly connection: ForceLogConnectionService,
    private readonly financialService: EcommerceOrderFinancialService,
    private readonly customerRisk: CustomerRiskService,
  ) {}

  async persistCreatedParcel(
    storeId: string,
    request: ForceLogParcelDto,
    providerResponse: unknown,
  ) {
    const parcel = findNestedRecord(providerResponse, 'NEW-PARCEL');
    if (!parcel) throw malformedResponse('ADD-PARCEL.NEW-PARCEL');
    const snapshot = snapshotFromProvider(parcel, request, 'NEW_PARCEL');
    return this.persistSnapshot(storeId, snapshot, providerResponse, true);
  }

  async reconcileProviderParcel(
    storeId: string,
    providerCode: string,
    providerResponse: unknown,
  ) {
    const parcel =
      findNestedRecord(providerResponse, 'PARCEL') ??
      findTrackingRecord(providerResponse);
    if (!parcel) throw malformedResponse('PARCEL');
    const snapshot = snapshotFromProvider(parcel, undefined, undefined);
    if (snapshot.providerCode !== providerCode) {
      throw new BadGatewayException(
        'ForceLog returned a different parcel tracking number',
      );
    }
    return this.persistSnapshot(storeId, snapshot, providerResponse, false);
  }

  /** Only an authenticated provider confirmation can mark a parcel deleted. */
  async reconcileProviderDeletion(
    storeId: string,
    code: string,
    response: unknown,
  ) {
    const confirmation = findNestedRecord(response, 'DELETE-PARCEL');
    const absence = findNestedRecord(response, 'GET-PARCEL');
    const authenticatedAbsence =
      findNestedRecord(response, 'AUTH')?.RESULT === 'SUCCESS' &&
      absence?.RESULT === 'ERROR' &&
      absence.MESSAGE === 'Parcel code Not Found';
    if (
      !authenticatedAbsence &&
      (confirmation?.RESULT !== 'SUCCESS' ||
        (confirmation.TRACKING_NUMBER && confirmation.TRACKING_NUMBER !== code))
    )
      throw new BadGatewayException(
        'ForceLog did not confirm deletion of this parcel',
      );
    const shipment = await this.prisma.forceLogShipment.findUnique({
      where: { storeId_providerCode: { storeId, providerCode: code } },
      include: { dispatch: { select: { orderId: true } } },
    });
    if (!shipment) return;
    const reconcile = async (tx: PrismaService) => {
      await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`FORCELOG:${storeId}:${code}`}, 0))`;
      const current = await tx.forceLogShipment.findUniqueOrThrow({
        where: { id: shipment.id },
      });
      if (
        authenticatedAbsence &&
        current.normalizedStatus === ShippingShipmentStatus.CANCELLED &&
        current.providerStatus === 'DELETED'
      )
        return;
      // Only a parcel still awaiting pickup can be inferred cancelled from an
      // authenticated missing-record response. Never rewrite delivered history.
      if (
        authenticatedAbsence &&
        current.normalizedStatus !== ShippingShipmentStatus.PENDING
      )
        throw new BadGatewayException(
          'ForceLog parcel was not found; terminal history was preserved',
        );
      const now = new Date();
      await tx.forceLogShipment.update({
        where: { id: shipment.id },
        data: {
          providerStatus: 'DELETED',
          normalizedStatus: ShippingShipmentStatus.CANCELLED,
          situation: 'Parcel deleted at ForceLog',
          providerUpdatedAt: now,
          lastActionAt: now,
        },
      });
      await tx.forceLogTrackingEvent.upsert({
        where: {
          shipmentId_providerEventKey: {
            shipmentId: shipment.id,
            providerEventKey: 'parcel.deleted',
          },
        },
        create: {
          shipmentId: shipment.id,
          providerEventKey: 'parcel.deleted',
          eventType: 'parcel.deleted',
          providerStatus: 'DELETED',
          normalizedStatus: ShippingShipmentStatus.CANCELLED,
          message: 'Parcel deleted at ForceLog',
          actor: 'ForceLog',
          eventAt: now,
          rawPayload: jsonValue(response),
        },
        update: {},
      });
      if (shipment.dispatchId) {
        await tx.ecommerceOrderDispatch.update({
          where: { id: shipment.dispatchId },
          data: { status: 'CANCELLED' },
        });
        // Scoped financial synchronization commits inventory release and ledger
        // corrections with the cancellation; it does not queue external messages.
        await this.financialService
          .forTransaction(tx)
          .syncFromDispatchId(shipment.dispatchId);
      }
    };
    if (shipment.dispatch)
      await withOrderTransaction(
        this.prisma,
        shipment.dispatch.orderId,
        reconcile,
      );
    else
      await this.prisma.$transaction((tx) => reconcile(transactionPrisma(tx)));
  }

  async refresh(storeId: string, providerCode: string) {
    try {
      const response = await this.client.getParcel(
        await this.connection.getApiKey(storeId),
        providerCode,
      );
      await this.reconcileProviderParcel(storeId, providerCode, response);
    } catch (error) {
      if (!(error instanceof BadGatewayException)) throw error;
      const payload = error.getResponse();
      const body =
        payload && typeof payload === 'object' && 'forcelog' in payload
          ? payload.forcelog
          : null;
      if (
        findNestedRecord(body, 'GET-PARCEL')?.MESSAGE !==
        'Parcel code Not Found'
      )
        throw error;
      await this.reconcileProviderDeletion(storeId, providerCode, body);
    }
    return this.getByProviderCode(storeId, providerCode);
  }

  async sync(storeId: string, query: ForceLogSyncQueryDto) {
    const limit = query.limit ?? 20;
    const shipments = await this.prisma.forceLogShipment.findMany({
      where: {
        storeId,
        normalizedStatus: {
          notIn: [
            ShippingShipmentStatus.DELIVERED,
            ShippingShipmentStatus.CANCELLED,
            ShippingShipmentStatus.RETURNED_TO_STOCK,
            ShippingShipmentStatus.RETURNED_TO_SELLER,
          ],
        },
      },
      select: { providerCode: true },
      // Least recently checked first, so every open parcel gets its turn.
      orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
      take: limit,
    });
    const failures: Array<{ providerCode: string; message: string }> = [];
    let refreshed = 0;

    for (const shipment of shipments) {
      try {
        await this.refresh(storeId, shipment.providerCode);
        refreshed += 1;
      } catch (error) {
        failures.push({
          providerCode: shipment.providerCode,
          message: safeErrorMessage(error),
        });
      }
    }

    const syncedAt = new Date();
    const lastSyncError = failures.length
      ? `${failures.length} ForceLog parcel refreshes failed`
      : null;
    await this.connection.updateSyncHealth(
      storeId,
      failures.length === shipments.length && shipments.length > 0
        ? null
        : syncedAt,
      lastSyncError,
    );

    return {
      success: failures.length === 0,
      message: failures.length
        ? 'ForceLog shipments synchronized with partial failures'
        : 'ForceLog shipments synchronized',
      selected: shipments.length,
      refreshed,
      failed: failures.length,
      syncedAt: syncedAt.toISOString(),
      failures,
      limitation:
        'ForceLog has no account-wide parcel-list endpoint; only locally known tracking codes are refreshed.',
    };
  }

  async getByProviderCode(storeId: string, providerCode: string) {
    const shipment = await this.prisma.forceLogShipment.findUnique({
      where: { storeId_providerCode: { storeId, providerCode } },
      include: { events: { orderBy: { eventAt: 'desc' } } },
    });
    if (!shipment) {
      throw new NotFoundException('Stored ForceLog shipment was not found');
    }
    return shipmentDetails(shipment);
  }

  async getTimeline(storeId: string, providerCode: string) {
    const shipment = await this.prisma.forceLogShipment.findUnique({
      where: { storeId_providerCode: { storeId, providerCode } },
      select: {
        providerCode: true,
        providerStatus: true,
        situation: true,
        normalizedStatus: true,
        lastActionAt: true,
        events: { orderBy: { eventAt: 'desc' } },
      },
    });
    if (!shipment) {
      throw new NotFoundException('Stored ForceLog shipment was not found');
    }
    return {
      providerCode: shipment.providerCode,
      providerStatus: shipment.providerStatus,
      situation: shipment.situation,
      normalizedStatus: shipment.normalizedStatus,
      lastActionAt: shipment.lastActionAt?.toISOString() ?? null,
      events: shipment.events.map(eventResponse),
    };
  }

  async list(storeId: string, query: ForceLogShipmentQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const search = query.search?.trim();
    const where: Prisma.ForceLogShipmentWhereInput = {
      storeId,
      ...(query.status ? { normalizedStatus: query.status } : {}),
      ...courierRangeWhere(query),
      ...(search
        ? {
            OR: [
              { providerCode: { contains: search, mode: 'insensitive' } },
              { reference: { contains: search, mode: 'insensitive' } },
              { recipientName: { contains: search, mode: 'insensitive' } },
              { recipientPhone: { contains: search } },
              { address: { contains: search, mode: 'insensitive' } },
              { city: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [total, shipments] = await Promise.all([
      this.prisma.forceLogShipment.count({ where }),
      this.prisma.forceLogShipment.findMany({
        where,
        orderBy: [
          { lastActionAt: { sort: 'desc', nulls: 'last' } },
          { createdAt: 'desc' },
          { id: 'desc' },
        ],
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);
    return {
      data: shipments.map(shipmentSummary),
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  private async persistSnapshot(
    storeId: string,
    snapshot: ForceLogSnapshot,
    providerResponse: unknown,
    created: boolean,
  ) {
    const eventAt = new Date();
    const statusCode =
      normalizeForceLogStatusCode(snapshot.providerStatus) ?? 'UNKNOWN';

    const { shipment, previousStatus, ignored } =
      await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${`FORCELOG:${storeId}:${snapshot.providerCode}`}, 0))`;
        const connection = await tx.forceLogConnection.findUnique({
          where: { storeId },
          select: { id: true },
        });
        const dispatch = snapshot.reference
          ? await tx.ecommerceOrderDispatch.findFirst({
              where: {
                provider: 'FORCELOG',
                merchantTracking: snapshot.reference,
                order: { connection: { storeId } },
              },
              select: { id: true },
            })
          : null;
        const previous = await tx.forceLogShipment.findUnique({
          where: {
            storeId_providerCode: {
              storeId,
              providerCode: snapshot.providerCode,
            },
          },
          select: { normalizedStatus: true, providerUpdatedAt: true },
        });
        if (
          staleShipmentStatus(
            previous,
            snapshot.normalizedStatus,
            snapshot.providerUpdatedAt,
          )
        ) {
          const shipment = await tx.forceLogShipment.findUniqueOrThrow({
            where: {
              storeId_providerCode: {
                storeId,
                providerCode: snapshot.providerCode,
              },
            },
          });
          return {
            shipment,
            previousStatus: previous!.normalizedStatus,
            ignored: true,
          };
        }
        const shipment = await tx.forceLogShipment.upsert({
          where: {
            storeId_providerCode: {
              storeId,
              providerCode: snapshot.providerCode,
            },
          },
          create: {
            storeId,
            connectionId: connection?.id,
            dispatchId: dispatch?.id,
            ...snapshot,
            lastActionAt: eventAt,
          },
          update: {
            connectionId: connection?.id,
            ...(dispatch?.id ? { dispatchId: dispatch.id } : {}),
            ...snapshot,
            lastActionAt: eventAt,
          },
        });
        await tx.forceLogTrackingEvent.upsert({
          where: {
            shipmentId_providerEventKey: {
              shipmentId: shipment.id,
              providerEventKey: `status:${statusCode}`,
            },
          },
          create: {
            shipmentId: shipment.id,
            providerEventKey: `status:${statusCode}`,
            eventType: created ? 'parcel.created' : 'parcel.status_refreshed',
            providerStatus: snapshot.providerStatus,
            normalizedStatus: snapshot.normalizedStatus,
            message: snapshot.situation,
            actor: 'ForceLog',
            eventAt,
            rawPayload: jsonValue(providerResponse),
          },
          update: {
            normalizedStatus: snapshot.normalizedStatus,
            message: snapshot.situation,
            rawPayload: jsonValue(providerResponse),
          },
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
}

function snapshotFromProvider(
  parcel: ProviderRecord,
  request?: ForceLogParcelDto,
  fallbackStatus?: string,
): ForceLogSnapshot {
  const providerCode = requiredString(
    first(parcel, 'TRACKING_NUMBER', 'CODE'),
    'TRACKING_NUMBER',
  );
  const providerStatus =
    optionalString(first(parcel, 'STATUS', 'STATUS_NAME')) ??
    fallbackStatus ??
    'UNKNOWN';
  return {
    providerCode,
    providerStatus,
    situation: optionalString(first(parcel, 'SITUATION', 'PAYMENT_STATUS')),
    normalizedStatus: normalizeForceLogStatus(providerStatus),
    reference:
      optionalString(first(parcel, 'ORDER_NUM', 'REFERENCE')) ??
      request?.ORDER_NUM ??
      null,
    recipientName:
      optionalString(first(parcel, 'RECEIVER', 'RECEIVE')) ??
      request?.RECEIVE ??
      null,
    recipientPhone:
      optionalString(first(parcel, 'PHONE')) ?? request?.PHONE ?? null,
    address:
      optionalString(first(parcel, 'ADDRESS')) ?? request?.ADDRESS ?? null,
    city:
      optionalString(first(parcel, 'CITY_NAME', 'CITY')) ??
      request?.CITY ??
      null,
    codAmount:
      optionalDecimal(first(parcel, 'PRICE', 'COD')) ??
      optionalDecimal(request?.COD),
    fee: optionalDecimal(first(parcel, 'DELIVERY_FEES', 'FEES')),
    canOpen:
      optionalBoolean(first(parcel, 'CAN_OPEN')) ?? request?.CAN_OPEN ?? null,
    comment:
      optionalString(first(parcel, 'COMMENT', 'HOW')) ?? request?.HOW ?? null,
    productNature:
      optionalString(first(parcel, 'PRODUCT_NATURE')) ??
      request?.PRODUCT_NATURE ??
      null,
    providerUpdatedAt: providerDate(
      first(parcel, 'UPDATED_AT', 'UPDATE_TIME', 'LAST_UPDATE', 'DATE_UPDATE'),
    ),
    providerCreatedAt: providerDate(
      first(parcel, 'CREATION_TIME', 'CREATED_AT'),
    ),
  };
}

function shipmentSummary(shipment: ForceLogShipment) {
  return {
    id: shipment.id,
    provider: 'forcelog' as const,
    providerCode: shipment.providerCode,
    providerStatus: shipment.providerStatus,
    situation: shipment.situation,
    normalizedStatus: shipment.normalizedStatus,
    reference: shipment.reference,
    recipientName: shipment.recipientName,
    recipientPhone: shipment.recipientPhone,
    address: shipment.address,
    city: shipment.city,
    codAmount: shipment.codAmount?.toFixed(4) ?? null,
    fee: shipment.fee?.toFixed(4) ?? null,
    currency: shipment.currency,
    productName: shipment.productNature,
    productNature: shipment.productNature,
    note: shipment.comment,
    comment: shipment.comment,
    lastActionAt: shipment.lastActionAt?.toISOString() ?? null,
    providerCreatedAt: shipment.providerCreatedAt?.toISOString() ?? null,
    providerUpdatedAt: shipment.providerUpdatedAt?.toISOString() ?? null,
    createdAt: shipment.createdAt.toISOString(),
    updatedAt: shipment.updatedAt.toISOString(),
  };
}

function shipmentDetails(
  shipment: ForceLogShipment & {
    events: Array<{
      id: string;
      eventType: string;
      providerStatus: string;
      normalizedStatus: ForceLogShipment['normalizedStatus'];
      message: string | null;
      actor: string | null;
      eventAt: Date;
    }>;
  },
) {
  return {
    ...shipmentSummary(shipment),
    address: shipment.address,
    canOpen: shipment.canOpen,
    comment: shipment.comment,
    productNature: shipment.productNature,
    providerCreatedAt: shipment.providerCreatedAt?.toISOString() ?? null,
    providerUpdatedAt: shipment.providerUpdatedAt?.toISOString() ?? null,
    events: shipment.events.map(eventResponse),
  };
}

function eventResponse(event: {
  id: string;
  eventType: string;
  providerStatus: string;
  normalizedStatus: ForceLogShipment['normalizedStatus'];
  message: string | null;
  actor: string | null;
  eventAt: Date;
}) {
  return {
    id: event.id,
    eventType: event.eventType,
    providerStatus: event.providerStatus,
    normalizedStatus: event.normalizedStatus,
    message: event.message,
    actor: event.actor,
    eventAt: event.eventAt.toISOString(),
  };
}

function findNestedRecord(
  value: unknown,
  wantedKey: string,
): ProviderRecord | null {
  const root = record(value);
  if (!root) return null;
  const direct = record(root[wantedKey]);
  if (direct) return direct;
  for (const nested of Object.values(root)) {
    const found = findNestedRecord(nested, wantedKey);
    if (found) return found;
  }
  return null;
}

function findTrackingRecord(value: unknown): ProviderRecord | null {
  const root = record(value);
  if (!root) return null;
  if (first(root, 'TRACKING_NUMBER', 'CODE') !== undefined) return root;
  for (const nested of Object.values(root)) {
    const found = findTrackingRecord(nested);
    if (found) return found;
  }
  return null;
}

function record(value: unknown): ProviderRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as ProviderRecord)
    : null;
}

function first(recordValue: ProviderRecord, ...keys: string[]) {
  for (const key of keys) {
    if (recordValue[key] !== undefined && recordValue[key] !== null) {
      return recordValue[key];
    }
  }
  return undefined;
}

function requiredString(value: unknown, field: string) {
  const result = optionalString(value);
  if (!result) throw malformedResponse(field);
  return result;
}

function optionalString(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number') return String(value);
  return null;
}

function optionalDecimal(value: unknown): Prisma.Decimal | null {
  if (value === undefined || value === null || value === '') return null;
  try {
    return new Prisma.Decimal(value as Prisma.Decimal.Value);
  } catch {
    return null;
  }
}

function optionalBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true' || value === 'YES') {
    return true;
  }
  if (value === 0 || value === '0' || value === 'false' || value === 'NO') {
    return false;
  }
  return null;
}

function providerDate(value: unknown): Date | null {
  const text = optionalString(value);
  if (!text) return null;
  const french =
    /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(
      text,
    );
  if (french) {
    return new Date(
      Date.UTC(
        Number(french[3]),
        Number(french[2]) - 1,
        Number(french[1]),
        Number(french[4] ?? 0),
        Number(french[5] ?? 0),
        Number(french[6] ?? 0),
      ),
    );
  }
  const parsed = new Date(text.includes('T') ? text : text.replace(' ', 'T'));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function jsonValue(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function malformedResponse(field: string) {
  return new BadGatewayException(
    `ForceLog returned a malformed response: missing ${field}`,
  );
}

function safeErrorMessage(error: unknown) {
  return error instanceof Error && error.message.trim()
    ? error.message.slice(0, 500)
    : 'ForceLog parcel refresh failed';
}
