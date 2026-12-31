import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { dateInZone } from '../common/calendar-date.util';
import { PrismaService } from '../prisma/prisma.service';
import { CourierCredentialCipher } from './courier-credentials';
import {
  DigylogClient,
  digylogMessage,
  type DigylogChoice,
  type DigylogRecord,
} from './digylog.client';
import { normalizeDigylogStatus } from './new-courier-status';
import {
  NewCourierShipmentsService,
  type NewCourierSnapshot,
} from './new-courier-shipments.service';
import { asRecord, instant, money, pick, text } from './new-courier-values';

const PROVIDER = 'Digylog';
const TIMEZONE = 'Africa/Casablanca';
/** `sentType`: hand the order to the delivery service straight away. */
const SEND_TO_DELIVERY = 1;
/** `port`: the COD amount already includes what the customer pays. */
const SHIPPING_PAID_BY_SELLER = 2;

export type DigylogDispatchInput = {
  merchantTracking: string;
  recipientName: string;
  recipientPhone: string;
  city: string;
  address: string;
  codAmount: number;
  contents: string;
  note?: string | null;
  allowOpen: boolean;
  allowTry: boolean;
  /** ID or name; needed only when the account has several. */
  network?: string | null;
  store?: string | null;
};

@Injectable()
export class DigylogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: DigylogClient,
    private readonly cipher: CourierCredentialCipher,
    private readonly shipments: NewCourierShipmentsService,
  ) {}

  async connect(
    storeId: string,
    userId: string,
    credentials: { apiKey: string },
  ) {
    const token = credentials.apiKey.trim();
    await this.client.networks(token);
    const data = {
      encryptedToken: this.cipher.encrypt(token),
      connectedByUserId: userId,
    };
    await this.prisma.digylogConnection.upsert({
      where: { storeId },
      create: { storeId, ...data },
      update: { ...data, connectedAt: new Date(), lastSyncError: null },
    });
    return this.getStatus(storeId);
  }

  async getStatus(storeId: string) {
    const connection = await this.prisma.digylogConnection.findUnique({
      where: { storeId },
      select: { connectedAt: true, lastSyncedAt: true, lastSyncError: true },
    });
    return {
      connected: Boolean(connection),
      connectedAt: connection?.connectedAt.toISOString() ?? null,
      lastSyncedAt: connection?.lastSyncedAt?.toISOString() ?? null,
      lastSyncError: connection?.lastSyncError ?? null,
      message: connection
        ? 'Digylog account is connected'
        : 'Digylog account is not connected',
    };
  }

  async disconnect(storeId: string) {
    await this.prisma.digylogConnection.deleteMany({ where: { storeId } });
    return {
      connected: false,
      connectedAt: null,
      message: 'Digylog account disconnected',
    };
  }

  async createParcel(storeId: string, input: DigylogDispatchInput) {
    const token = await this.token(storeId);
    const [networks, stores] = await Promise.all([
      this.client.networks(token),
      this.client.stores(token),
    ]);
    const network = choose(networks, input.network, 'network');
    const store = choose(stores, input.store, 'store');
    const response = await this.client.createStandardOrder(token, {
      network: Number(network.id),
      store: store.id,
      sentType: SEND_TO_DELIVERY,
      // A retry must not create a second parcel for the same order.
      checkDuplicate: 1,
      orders: [
        {
          num: input.merchantTracking,
          name: input.recipientName,
          phone: input.recipientPhone,
          address: input.address,
          city: input.city,
          price: input.codAmount,
          openproduct: input.allowOpen ? 1 : 0,
          // Digylog accepts "try" only together with "open".
          ...(input.allowOpen ? { cantry: input.allowTry ? 1 : 0 } : {}),
          port: SHIPPING_PAID_BY_SELLER,
          note: input.note ?? '',
          refs: [{ designation: input.contents, quantity: 1 }],
        },
      ],
    });
    const created = findCreatedOrder(response);
    if (!created) {
      throw new BadGatewayException({
        message: 'Digylog did not return a tracking number for the order',
        digylog: digylogMessage(response),
      });
    }
    const status = statusText(created.record) ?? 'Créée';
    await this.shipments.persist(
      'digylog',
      storeId,
      {
        providerCode: created.tracking,
        providerStatus: status,
        normalizedStatus: normalizeDigylogStatus(status),
        reference: input.merchantTracking,
        recipientName: input.recipientName,
        recipientPhone: input.recipientPhone,
        address: input.address,
        city: input.city,
        codAmount: money(input.codAmount),
        comment: input.note ?? null,
      },
      response,
      { key: 'order.created', message: 'Order created from Zomaal' },
    );
    return { trackingNumber: created.tracking, digylog: response };
  }

  async refresh(storeId: string, code: string) {
    const token = await this.token(storeId);
    await this.refreshWith(token, storeId, code);
    return this.shipments.detail('digylog', storeId, code);
  }

  /** Refreshes parcels that are still moving; Digylog has no order list API. */
  async sync(storeId: string, limit = 50) {
    const token = await this.token(storeId);
    const parcels = await this.shipments.activeCodes('digylog', storeId, limit);
    const failures: { code: string; message: string }[] = [];
    for (const { providerCode } of parcels) {
      try {
        await this.refreshWith(token, storeId, providerCode);
      } catch (error) {
        failures.push({ code: providerCode, message: errorText(error) });
        // Move it to the back of the queue so it cannot block the others.
        await this.prisma.digylogShipment.updateMany({
          where: { storeId, providerCode },
          data: { updatedAt: new Date() },
        });
      }
    }
    const syncedAt = new Date();
    await this.prisma.digylogConnection.updateMany({
      where: { storeId },
      data: {
        lastSyncedAt: syncedAt,
        lastSyncError: failures.length
          ? `${failures.length} order(s) failed to refresh`
          : null,
      },
    });
    return {
      success: failures.length === 0,
      syncedAt: syncedAt.toISOString(),
      selected: parcels.length,
      refreshed: parcels.length - failures.length,
      failed: failures.length,
      failures,
    };
  }

  private async refreshWith(token: string, storeId: string, code: string) {
    const response = await this.client.getOrder(token, code);
    const snapshot = snapshotFromOrder(response, code);
    if (!snapshot) {
      throw new BadGatewayException('Digylog returned no status for the order');
    }
    await this.shipments.persist('digylog', storeId, snapshot, response);
  }

  private async token(storeId: string): Promise<string> {
    const connection = await this.prisma.digylogConnection.findUnique({
      where: { storeId },
      select: { encryptedToken: true },
    });
    if (!connection) {
      throw new ConflictException('Connect your Digylog account first');
    }
    return this.cipher.decrypt(connection.encryptedToken, PROVIDER);
  }
}

/** Reads `/order/:traking/infos`; null when it carries no status. */
export function snapshotFromOrder(
  body: unknown,
  code: string,
): NewCourierSnapshot | null {
  const outer = asRecord(Array.isArray(body) ? body[0] : body);
  const inner = asRecord(outer.data ?? outer.order);
  const record: DigylogRecord = Object.keys(inner).length ? inner : outer;
  const status = statusText(record);
  if (!status) return null;
  return {
    providerCode: code,
    providerStatus: status,
    normalizedStatus: normalizeDigylogStatus(status),
    reference: text(pick(record, 'num'), 120),
    recipientName: text(pick(record, 'name')),
    recipientPhone: text(pick(record, 'phone'), 40),
    address: text(pick(record, 'address')),
    city: text(pick(record, 'city.name', 'city'), 120),
    codAmount: money(pick(record, 'price')),
    fee: money(pick(record, 'deliveryCost', 'deliverycost')),
    comment: text(pick(record, 'motif', 'note')),
    providerCreatedAt: digylogInstant(pick(record, 'createdAt')),
    providerUpdatedAt: digylogInstant(pick(record, 'updatedAt')),
  };
}

function statusText(record: DigylogRecord): string | null {
  const value = pick(record, 'status');
  // A bare status ID says nothing without Digylog's list; do not guess.
  return typeof value === 'number' ? null : text(value, 120);
}

/** "2026-04-05 16:10" is Moroccan local time. */
export function digylogInstant(value: unknown): Date | null {
  const local =
    typeof value === 'string' &&
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!local) return instant(value);
  const [, day, hours, minutes, seconds] = local;
  if (Number.isNaN(Date.parse(`${day}T00:00:00Z`))) return null;
  return new Date(
    dateInZone(day, TIMEZONE).getTime() +
      (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds ?? 0)) *
        1000,
  );
}

/** Finds the created order wherever the answer nests it, never in `errors`. */
function findCreatedOrder(
  value: unknown,
): { tracking: string; record: DigylogRecord } | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findCreatedOrder(item);
      if (found) return found;
    }
    return null;
  }
  const record = asRecord(value);
  const tracking = text(pick(record, 'traking', 'tracking'), 120);
  if (tracking) return { tracking, record };
  for (const [key, child] of Object.entries(record)) {
    if (key === 'errors' || !child || typeof child !== 'object') continue;
    const found = findCreatedOrder(child);
    if (found) return found;
  }
  return null;
}

function choose(
  available: DigylogChoice[],
  wanted: string | null | undefined,
  kind: 'network' | 'store',
): DigylogChoice {
  if (available.length === 0) {
    throw new BadRequestException(
      `Your Digylog account has no ${kind}. Add one in Digylog, then try again.`,
    );
  }
  const key = wanted?.trim().toLowerCase();
  const match = key
    ? available.find(
        (item) => item.id === key || item.name.trim().toLowerCase() === key,
      )
    : available.length === 1
      ? available[0]
      : undefined;
  if (match) return match;
  const option = kind === 'network' ? 'digylogNetwork' : 'digylogStore';
  throw new BadRequestException({
    statusCode: 400,
    error: 'Bad Request',
    reason: `DIGYLOG_${kind.toUpperCase()}_REQUIRED`,
    message: `Choose a Digylog ${kind} with options.${option}`,
    choices: available,
  });
}

function errorText(error: unknown): string {
  return error instanceof Error
    ? error.message.slice(0, 300)
    : 'Refresh failed';
}
