import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { userWithActiveAccountWhere } from '../billing/subscription-status.util';
import { EcommerceOrderFinancialService } from '../ecommerce/ecommerce-order-financial.service';
import { PrismaService } from '../prisma/prisma.service';
import { RateLimitService } from '../redis/rate-limit.service';
import { AmeexShipmentService } from './ameex-shipment.service';
import { CathedisService } from './cathedis.service';
import { DigylogService } from './digylog.service';
import { ForceLogShipmentService } from './forcelog-shipment.service';
import { OzoneExpressShipmentService } from './ozoneexpress-shipment.service';

type CallbackCourier = 'FORCELOG' | 'OZONEEXPRESS' | 'AMEEX' | 'DIGYLOG';
type Courier = CallbackCourier | 'CATHEDIS';

const MAX_STORES = 200;
const REPAIR_WINDOW_MS = 7 * 86_400_000;
const PARCELS_PER_STORE = 100;
// Ameex accepts at most 25 codes per tracking request; its import pages, newest
// parcels included, already carry the current status.
const AMEEX_SYNC = { limit: 25, maxImportPages: 2 };
const MAX_CODE_LENGTH = 100;

/**
 * Keeps ForceLog, OzoneExpress, Ameex, Cathedis and Digylog parcels current from callbacks and a
 * schedule. A callback is only a hint that something changed: OzoneExpress and
 * Ameex do not sign them, and ForceLog signs with a secret each merchant would have to
 * share. The status is therefore always read back from the courier with the
 * store's own credentials, and nothing in the callback is stored. Cathedis has
 * no callbacks, so its parcels depend on the schedule alone.
 */
@Injectable()
export class CourierStatusSyncService {
  private readonly logger = new Logger(CourierStatusSyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: RateLimitService,
    private readonly forceLog: ForceLogShipmentService,
    private readonly ozone: OzoneExpressShipmentService,
    private readonly ameex: AmeexShipmentService,
    private readonly cathedis: CathedisService,
    private readonly digylog: DigylogService,
    private readonly financial: EcommerceOrderFinancialService,
  ) {}

  async handleForceLogWebhook(payload: unknown) {
    const code = parcelCode(asRecord(asRecord(payload)?.data)?.parcel_code);
    if (code) {
      const shipments = await this.prisma.forceLogShipment.findMany({
        where: { providerCode: code, connectionId: { not: null } },
        select: { storeId: true, providerCode: true },
      });
      await this.refreshAll('FORCELOG', code, shipments);
    }
    return { received: true };
  }

  async handleOzoneExpressWebhook(payload: unknown) {
    const code = parcelCode(asRecord(payload)?.orderId);
    if (code) {
      const shipments = await this.prisma.ozoneExpressShipment.findMany({
        where: { providerCode: code, connectionId: { not: null } },
        select: { storeId: true, providerCode: true },
      });
      await this.refreshAll('OZONEEXPRESS', code, shipments);
    }
    return { received: true };
  }

  async handleAmeexWebhook(payload: unknown) {
    const code = parcelCode(asRecord(payload)?.CODE);
    if (code) {
      const shipments = await this.prisma.ameexShipment.findMany({
        where: { providerCode: code, connectionId: { not: null } },
        select: { storeId: true, providerCode: true },
      });
      await this.refreshAll('AMEEX', code, shipments);
    }
    return { received: true };
  }

  /**
   * Before saving a webhook, Digylog sends `{ type: "subscribe", key }` and
   * expects the same key back. Its other events do not name a parcel.
   */
  async handleDigylogWebhook(payload: unknown) {
    const body = asRecord(payload);
    if (body?.type === 'subscribe') {
      return typeof body.key === 'string' && /^[0-9a-f]{64}$/i.test(body.key)
        ? { key: body.key }
        : { received: true };
    }
    const code = parcelCode(asRecord(body?.payload)?.traking);
    if (code) {
      const shipments = await this.prisma.digylogShipment.findMany({
        where: { providerCode: code, connectionId: { not: null } },
        select: { storeId: true, providerCode: true },
      });
      await this.refreshAll('DIGYLOG', code, shipments);
    }
    return { received: true };
  }

  async syncAllActiveConnections() {
    const query = {
      // The store owns the connection; its own userId is only history.
      where: { store: { user: userWithActiveAccountWhere(new Date()) } },
      select: { storeId: true },
      orderBy: { lastSyncedAt: { sort: 'asc', nulls: 'first' } },
      take: MAX_STORES,
    } as const;
    const [forceLog, ozone, ameex, cathedis, digylog] = await Promise.all([
      this.prisma.forceLogConnection.findMany(query),
      this.prisma.ozoneExpressConnection.findMany(query),
      this.prisma.ameexConnection.findMany(query),
      this.prisma.cathedisConnection.findMany(query),
      this.prisma.digylogConnection.findMany(query),
    ]);
    // The couriers are independent, so a slow one does not delay the others.
    const [
      forceLogResult,
      ozoneResult,
      ameexResult,
      cathedisResult,
      digylogResult,
    ] = await Promise.all([
      this.syncStores('FORCELOG', forceLog),
      this.syncStores('OZONEEXPRESS', ozone),
      this.syncStores('AMEEX', ameex),
      this.syncStores('CATHEDIS', cathedis),
      this.syncStores('DIGYLOG', digylog),
    ]);
    // Covers every courier, including those with their own schedule.
    const accounting = await this.financial.repairInterruptedOutcomes(
      new Date(Date.now() - REPAIR_WINDOW_MS),
    );
    return {
      forceLog: forceLogResult,
      ozoneExpress: ozoneResult,
      ameex: ameexResult,
      cathedis: cathedisResult,
      digylog: digylogResult,
      accounting,
    };
  }

  private async syncStores(
    courier: Courier,
    connections: Array<{ storeId: string }>,
  ) {
    const totals = {
      stores: connections.length,
      refreshed: 0,
      failedParcels: 0,
      failedStores: 0,
    };
    for (const { storeId } of connections) {
      try {
        const result = await this.syncStore(courier, storeId);
        totals.refreshed += result.refreshed;
        totals.failedParcels += result.failed;
      } catch (error) {
        totals.failedStores += 1;
        this.logger.warn(
          `Scheduled ${courier} sync failed for store ${storeId}: ${message(error)}`,
        );
      }
    }
    return totals;
  }

  private async syncStore(courier: Courier, storeId: string) {
    if (courier === 'CATHEDIS') {
      const { imported, failed } = await this.cathedis.sync(storeId);
      return { refreshed: imported, failed };
    }
    if (courier === 'AMEEX') {
      const result = await this.ameex.sync(storeId, AMEEX_SYNC);
      return {
        refreshed: result.refreshed,
        failed: result.failed + result.importFailed,
      };
    }
    if (courier === 'DIGYLOG') {
      return this.digylog.sync(storeId, PARCELS_PER_STORE);
    }
    const service = courier === 'FORCELOG' ? this.forceLog : this.ozone;
    return service.sync(storeId, { limit: PARCELS_PER_STORE });
  }

  private async refreshAll(
    courier: CallbackCourier,
    code: string,
    shipments: Array<{ storeId: string; providerCode: string }>,
  ) {
    if (shipments.length === 0) return;
    // The endpoint is public: bound how often one parcel can call the courier.
    await this.rateLimit.assert(
      `courier-webhook:${courier}:${code}`,
      10,
      60,
      'Too many updates for this parcel',
    );
    let failed = false;
    for (const { storeId, providerCode } of shipments) {
      try {
        await this.service(courier).refresh(storeId, providerCode);
      } catch (error) {
        failed = true;
        this.logger.warn(
          `${courier} webhook refresh failed for store ${storeId}: ${message(error)}`,
        );
      }
    }
    // A non-2xx answer lets the courier retry; the schedule covers the rest.
    if (failed) {
      throw new ServiceUnavailableException(
        'The parcel status could not be confirmed with the courier',
      );
    }
  }

  private service(courier: CallbackCourier) {
    return {
      FORCELOG: this.forceLog,
      OZONEEXPRESS: this.ozone,
      AMEEX: this.ameex,
      DIGYLOG: this.digylog,
    }[courier];
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parcelCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const code = value.trim();
  return code && code.length <= MAX_CODE_LENGTH ? code : null;
}

function message(error: unknown) {
  return error instanceof Error ? error.message.slice(0, 500) : 'unknown error';
}
