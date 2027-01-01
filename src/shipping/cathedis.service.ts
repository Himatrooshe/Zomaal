import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  CathedisClient,
  type CathedisCredentials,
  type CathedisRecord,
} from './cathedis.client';
import { CourierCredentialCipher } from './courier-credentials';
import { normalizeCathedisStatus } from './new-courier-status';
import {
  NewCourierShipmentsService,
  type NewCourierSnapshot,
} from './new-courier-shipments.service';
import { instant, money, pick, text } from './new-courier-values';

const PROVIDER = 'Cathedis';
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
export const CATHEDIS_WEIGHT_RANGES = [
  'Entre 1.2 Kg et 5 Kg',
  'Entre 6Kg et 10Kg',
  'Entre 11Kg et 29Kg',
] as const;

export type CathedisDispatchInput = {
  merchantTracking: string;
  recipientName: string;
  recipientPhone: string;
  city: string;
  sector?: string | null;
  address: string;
  codAmount: number;
  contents: string;
  note?: string | null;
  allowOpen: boolean;
  fragile: boolean;
  rangeWeight?: string | null;
};

@Injectable()
export class CathedisService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: CathedisClient,
    private readonly cipher: CourierCredentialCipher,
    private readonly shipments: NewCourierShipmentsService,
  ) {}

  async connect(
    storeId: string,
    userId: string,
    credentials: CathedisCredentials,
  ) {
    const clean = {
      username: credentials.username.trim(),
      password: credentials.password,
    };
    await this.client.checkCredentials(clean);
    const encrypted = {
      encryptedUsername: this.cipher.encrypt(clean.username),
      encryptedPassword: this.cipher.encrypt(clean.password),
    };
    await this.prisma.cathedisConnection.upsert({
      where: { storeId },
      create: { storeId, connectedByUserId: userId, ...encrypted },
      update: {
        ...encrypted,
        connectedByUserId: userId,
        connectedAt: new Date(),
      },
    });
    return this.getStatus(storeId);
  }

  async getStatus(storeId: string) {
    const connection = await this.prisma.cathedisConnection.findUnique({
      where: { storeId },
      select: { connectedAt: true, lastSyncedAt: true, lastSyncError: true },
    });
    if (!connection) {
      return {
        connected: false,
        connectedAt: null,
        lastSyncedAt: null,
        lastSyncError: null,
        message: 'Cathedis account is not connected',
      };
    }
    return {
      connected: true,
      connectedAt: connection.connectedAt.toISOString(),
      lastSyncedAt: connection.lastSyncedAt?.toISOString() ?? null,
      lastSyncError: connection.lastSyncError,
      message: 'Cathedis account is connected',
    };
  }

  async disconnect(storeId: string) {
    await this.prisma.cathedisConnection.deleteMany({ where: { storeId } });
    return {
      connected: false,
      connectedAt: null,
      message: 'Cathedis account disconnected',
    };
  }

  /**
   * Imports deliveries from the Cathedis account, newest change first. After
   * the first run only deliveries changed since the last successful sync are
   * read again.
   */
  async sync(storeId: string) {
    const connection = await this.prisma.cathedisConnection.findUnique({
      where: { storeId },
      select: { lastSyncedAt: true },
    });
    if (!connection)
      throw new ConflictException('Connect your Cathedis account first');
    const credentials = await this.credentials(storeId);
    const startedAt = new Date();
    const since = connection.lastSyncedAt
      ? new Date(connection.lastSyncedAt.getTime() - 60 * 60 * 1000)
      : null;
    let imported = 0;
    let pages = 0;
    let reachedEnd = false;
    const failures: { code: string; message: string }[] = [];
    try {
      for (; pages < MAX_PAGES; pages += 1) {
        const page = await this.client.searchDeliveries(credentials, {
          offset: pages * PAGE_SIZE,
          limit: PAGE_SIZE,
          updatedSince: since,
        });
        for (const delivery of page.data) {
          const snapshot = snapshotFromDelivery(delivery);
          if (!snapshot) continue;
          try {
            await this.shipments.persist(
              'cathedis',
              storeId,
              snapshot,
              delivery,
              {
                key: eventKey(snapshot),
                eventAt: snapshot.providerUpdatedAt,
              },
            );
            imported += 1;
          } catch (error) {
            failures.push({
              code: snapshot.providerCode,
              message: errorText(error),
            });
          }
        }
        if (page.data.length < PAGE_SIZE) {
          reachedEnd = true;
          break;
        }
      }
    } catch (error) {
      await this.prisma.cathedisConnection.updateMany({
        where: { storeId },
        data: { lastSyncError: errorText(error) },
      });
      throw error;
    }
    // Only move the cursor when every changed delivery was read and stored,
    // so the next run picks up whatever this one missed.
    const complete = reachedEnd && failures.length === 0;
    await this.prisma.cathedisConnection.updateMany({
      where: { storeId },
      data: {
        ...(complete ? { lastSyncedAt: startedAt } : {}),
        lastSyncError: failures.length
          ? `${failures.length} delivery(ies) failed to import`
          : null,
      },
    });
    return {
      success: failures.length === 0,
      syncedAt: startedAt.toISOString(),
      complete,
      imported,
      failed: failures.length,
      failures,
    };
  }

  async refresh(storeId: string, code: string) {
    const credentials = await this.credentials(storeId);
    const existing = await this.prisma.cathedisShipment.findUnique({
      where: { storeId_providerCode: { storeId, providerCode: code } },
      select: { providerId: true },
    });
    const delivery =
      (existing?.providerId
        ? await this.client.fetchDelivery(credentials, existing.providerId)
        : null) ?? (await this.client.findDelivery(credentials, { code }));
    const snapshot = delivery ? snapshotFromDelivery(delivery) : null;
    if (!snapshot) throw new NotFoundException('Cathedis delivery not found');
    await this.shipments.persist('cathedis', storeId, snapshot, delivery, {
      key: eventKey(snapshot),
      eventAt: snapshot.providerUpdatedAt,
    });
    return this.shipments.detail('cathedis', storeId, snapshot.providerCode);
  }

  cities() {
    return this.client.cities();
  }

  async createParcel(storeId: string, input: CathedisDispatchInput) {
    const rangeWeight = input.rangeWeight ?? CATHEDIS_WEIGHT_RANGES[0];
    if (!(CATHEDIS_WEIGHT_RANGES as readonly string[]).includes(rangeWeight)) {
      throw new BadRequestException(
        `rangeWeight must be one of: ${CATHEDIS_WEIGHT_RANGES.join(', ')}`,
      );
    }
    const credentials = await this.credentials(storeId);
    const delivery = {
      recipient: input.recipientName.slice(0, 255),
      address: input.address.slice(0, 255),
      phone: input.recipientPhone,
      city: input.city,
      sector: input.sector?.trim() || 'Autre',
      amount: input.codAmount.toFixed(2),
      caution: '0',
      fragile: input.fragile ? '1' : '0',
      declaredValue: '0',
      nomOrder: input.merchantTracking,
      comment: (input.note ?? '').slice(0, 255),
      rangeWeight,
      subject: input.contents.slice(0, 255) || input.merchantTracking,
      paymentType: 'ESPECES',
      deliveryType: 'Livraison CRBT',
      packageCount: '1',
      allowOpening: input.allowOpen ? '1' : '0',
    };
    const saved = await this.client.createDelivery(credentials, delivery);
    const snapshot = snapshotFromDelivery({ ...delivery, ...saved });
    if (!snapshot)
      throw new ConflictException('Cathedis returned no delivery id');
    snapshot.reference = input.merchantTracking;
    await this.shipments.persist('cathedis', storeId, snapshot, saved, {
      key: 'delivery.created',
      message: 'Delivery created from Zomaal',
    });
    return { trackingNumber: snapshot.providerCode, cathedis: saved };
  }

  private async credentials(storeId: string): Promise<CathedisCredentials> {
    const connection = await this.prisma.cathedisConnection.findUnique({
      where: { storeId },
    });
    if (!connection)
      throw new ConflictException('Connect your Cathedis account first');
    return {
      username: this.cipher.decrypt(connection.encryptedUsername, PROVIDER),
      password: this.cipher.decrypt(connection.encryptedPassword, PROVIDER),
    };
  }
}

export function snapshotFromDelivery(
  delivery: CathedisRecord,
): NewCourierSnapshot | null {
  const id = text(pick(delivery, 'id'), 60);
  const code = text(pick(delivery, 'code'), 120) ?? id;
  if (!code) return null;
  // A new delivery has no status yet; one we cannot read stays UNKNOWN rather
  // than being shown as awaiting pickup.
  const status =
    text(
      pick(
        delivery,
        'deliveryStatus.name',
        'deliveryStatus.code',
        'deliveryStatus',
      ),
      120,
    ) ??
    (pick(delivery, 'deliveryStatus') === undefined
      ? 'En Attente Ramassage'
      : 'UNKNOWN');
  return {
    providerCode: code,
    providerId: id,
    providerStatus: status,
    normalizedStatus: normalizeCathedisStatus(status),
    reference: text(pick(delivery, 'nomOrder'), 120),
    recipientName: text(pick(delivery, 'recipient')),
    recipientPhone: text(pick(delivery, 'phone'), 40),
    address: text(pick(delivery, 'address')),
    city: text(pick(delivery, 'city.name', 'city'), 120),
    codAmount: money(pick(delivery, 'amount')),
    fee: money(pick(delivery, 'fraisLivraison', 'deliveryFee', 'fee')),
    comment: text(pick(delivery, 'comment')),
    providerCreatedAt: instant(pick(delivery, 'createdOn')),
    providerUpdatedAt: instant(pick(delivery, 'updatedOn')),
  };
}

/** One event per status; a replayed sync or refresh maps to the same key. */
function eventKey(snapshot: NewCourierSnapshot): string {
  return `status:${snapshot.providerStatus}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 300) : 'Import failed';
}
