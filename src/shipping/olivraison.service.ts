import {
  BadGatewayException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CourierCredentialCipher } from './courier-credentials';
import { normalizeOlivraisonStatus } from './new-courier-status';
import {
  NewCourierShipmentsService,
  type NewCourierSnapshot,
} from './new-courier-shipments.service';
import { asRecord, instant, money, pick, text } from './new-courier-values';
import {
  OlivraisonClient,
  type OlivraisonCredentials,
} from './olivraison.client';

const PROVIDER = 'Olivraison';

export type OlivraisonDispatchInput = {
  merchantTracking: string;
  recipientName: string;
  recipientPhone: string;
  city: string;
  address: string;
  codAmount: number;
  contents: string;
  note?: string | null;
};

@Injectable()
export class OlivraisonService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly client: OlivraisonClient,
    private readonly cipher: CourierCredentialCipher,
    private readonly shipments: NewCourierShipmentsService,
    private readonly config: ConfigService,
  ) {}

  async connect(
    storeId: string,
    userId: string,
    credentials: OlivraisonCredentials,
  ) {
    const clean = {
      apiKey: credentials.apiKey.trim(),
      secretKey: credentials.secretKey.trim(),
    };
    await this.client.checkCredentials(clean);
    const existing = await this.prisma.olivraisonConnection.findUnique({
      where: { storeId },
      select: { id: true },
    });
    const id = existing?.id ?? randomUUID();
    const encrypted = {
      encryptedApiKey: this.cipher.encrypt(clean.apiKey),
      encryptedSecretKey: this.cipher.encrypt(clean.secretKey),
    };
    await this.prisma.olivraisonConnection.upsert({
      where: { storeId },
      create: {
        id,
        storeId,
        connectedByUserId: userId,
        webhookTokenHash: hashToken(this.webhookToken(id)),
        ...encrypted,
      },
      update: {
        ...encrypted,
        connectedByUserId: userId,
        connectedAt: new Date(),
      },
    });
    return this.getStatus(storeId);
  }

  async getStatus(storeId: string) {
    const connection = await this.prisma.olivraisonConnection.findUnique({
      where: { storeId },
    });
    if (!connection) {
      return {
        connected: false,
        connectedAt: null,
        lastSyncedAt: null,
        lastSyncError: null,
        message: 'Olivraison account is not connected',
        webhookUrl: null,
      };
    }
    return {
      connected: true,
      connectedAt: connection.connectedAt.toISOString(),
      lastSyncedAt: connection.lastSyncedAt?.toISOString() ?? null,
      lastSyncError: connection.lastSyncError,
      message: 'Olivraison account is connected',
      webhookUrl: this.webhookUrl(connection.id),
    };
  }

  async disconnect(storeId: string) {
    await this.prisma.olivraisonConnection.deleteMany({ where: { storeId } });
    return {
      connected: false,
      connectedAt: null,
      message: 'Olivraison account disconnected',
    };
  }

  async cities(storeId: string) {
    return this.client.getCities(await this.credentials(storeId));
  }

  /** Creates the package at Olivraison and stores it against the order. */
  async createParcel(storeId: string, input: OlivraisonDispatchInput) {
    const credentials = await this.credentials(storeId);
    const response = await this.client.createPackage(credentials, {
      name: input.merchantTracking,
      description: input.contents.slice(0, 255) || input.merchantTracking,
      comment: input.note ?? '',
      price: input.codAmount,
      inventory: false,
      destination: {
        name: input.recipientName,
        phone: input.recipientPhone,
        city: input.city,
        streetAddress: input.address,
      },
    });
    const record = asRecord(response.data ?? response.package ?? response);
    const snapshot = snapshotFromPackage(record, input.merchantTracking);
    if (!snapshot) {
      throw new BadGatewayException(
        'Olivraison created the package without returning its tracking ID',
      );
    }
    await this.shipments.persist('olivraison', storeId, snapshot, response, {
      key: 'package.created',
      message: 'Package created from Zomaal',
    });
    return { trackingNumber: snapshot.providerCode, olivraison: response };
  }

  async refresh(storeId: string, code: string) {
    const credentials = await this.credentials(storeId);
    const response = await this.client.getPackage(credentials, code);
    const snapshot = snapshotFromPackage(
      asRecord(response.data ?? response.package ?? response),
    );
    if (!snapshot) throw new NotFoundException('Olivraison package not found');
    snapshot.providerCode = code;
    await this.shipments.persist('olivraison', storeId, snapshot, response);
    return this.shipments.detail('olivraison', storeId, code);
  }

  /** Refreshes parcels that are still moving; Olivraison has no list API. */
  async sync(storeId: string, limit = 50) {
    const codes = await this.shipments.activeCodes(
      'olivraison',
      storeId,
      limit,
    );
    const failures: { code: string; message: string }[] = [];
    let refreshed = 0;
    for (const { providerCode } of codes) {
      try {
        await this.refresh(storeId, providerCode);
        refreshed += 1;
      } catch (error) {
        failures.push({ code: providerCode, message: errorText(error) });
      }
    }
    const syncedAt = new Date();
    await this.prisma.olivraisonConnection.updateMany({
      where: { storeId },
      data: {
        lastSyncedAt: syncedAt,
        lastSyncError: failures.length
          ? `${failures.length} package(s) failed to refresh`
          : null,
      },
    });
    return {
      success: failures.length === 0,
      syncedAt: syncedAt.toISOString(),
      selected: codes.length,
      refreshed,
      failed: failures.length,
      failures,
    };
  }

  /**
   * Status callback from Olivraison: `{ payload: { order_id, status, ... } }`.
   * The store is identified by the secret token in the webhook URL.
   */
  async handleWebhook(token: string, body: unknown) {
    const connection = await this.prisma.olivraisonConnection.findUnique({
      where: { webhookTokenHash: hashToken(token) },
      select: { id: true, storeId: true },
    });
    if (!connection || !safeEqual(this.webhookToken(connection.id), token)) {
      throw new UnauthorizedException('Unknown Olivraison webhook');
    }
    const payload = asRecord(asRecord(body).payload ?? body);
    const code = text(
      pick(payload, 'order_id', 'trackingID', 'trackingId', 'tracking_id'),
      120,
    );
    const status = text(pick(payload, 'status', 'state'), 120);
    if (!code || !status) return { received: true, applied: false };
    const sentAt = instant(
      pick(payload, 'updatedAt', 'updated_at', 'date', 'return_status_date'),
    );
    const existing = await this.prisma.olivraisonShipment.findUnique({
      where: {
        storeId_providerCode: {
          storeId: connection.storeId,
          providerCode: code,
        },
      },
      select: { reference: true },
    });
    const snapshot: NewCourierSnapshot = {
      ...(snapshotFromPackage(payload) ?? {}),
      providerCode: code,
      providerStatus: status,
      normalizedStatus: normalizeOlivraisonStatus(status),
      reference:
        existing?.reference ?? text(pick(payload, 'name', 'reference'), 120),
      providerUpdatedAt: sentAt,
    };
    // Without a provider timestamp a replayed callback must map to the same
    // event, so the key is the status alone.
    await this.shipments.persist(
      'olivraison',
      connection.storeId,
      snapshot,
      body,
      {
        key: sentAt
          ? `webhook:${status}:${sentAt.toISOString()}`
          : `status:${status}`,
        eventAt: sentAt,
        actor: text(pick(payload, 'current_driver.name')) ?? PROVIDER,
      },
    );
    return { received: true, applied: true };
  }

  private async credentials(storeId: string): Promise<OlivraisonCredentials> {
    const connection = await this.prisma.olivraisonConnection.findUnique({
      where: { storeId },
    });
    if (!connection) {
      throw new ConflictException('Connect your Olivraison account first');
    }
    return {
      apiKey: this.cipher.decrypt(connection.encryptedApiKey, PROVIDER),
      secretKey: this.cipher.decrypt(connection.encryptedSecretKey, PROVIDER),
    };
  }

  /** Deterministic per connection, so the URL can be shown again later. */
  private webhookToken(connectionId: string): string {
    const secret =
      this.config.get<string>('SHIPPING_CREDENTIAL_ENCRYPTION_KEY') ?? '';
    return createHmac('sha256', secret)
      .update(`olivraison-webhook:${connectionId}`)
      .digest('base64url');
  }

  private webhookUrl(connectionId: string): string | null {
    const base = (
      this.config.get<string>('OLIVRAISON_WEBHOOK_BASE_URL') ?? ''
    ).replace(/\/+$/, '');
    return base
      ? `${base}/shipping/olivraison/webhook/${this.webhookToken(connectionId)}`
      : null;
  }
}

function snapshotFromPackage(
  record: Record<string, unknown>,
  fallbackReference?: string,
): NewCourierSnapshot | null {
  const code = text(
    pick(record, 'trackingID', 'trackingId', 'tracking_id', 'order_id', 'code'),
    120,
  );
  if (!code) return null;
  const status =
    text(pick(record, 'status', 'state', 'currentStatus'), 120) ?? 'CREATED';
  return {
    providerCode: code,
    providerId: text(pick(record, 'id', '_id'), 120),
    providerStatus: status,
    normalizedStatus: normalizeOlivraisonStatus(status),
    reference:
      text(pick(record, 'name', 'reference'), 120) ?? fallbackReference ?? null,
    recipientName: text(pick(record, 'destination.name', 'customerName')),
    recipientPhone: text(pick(record, 'destination.phone', 'phone'), 40),
    address: text(pick(record, 'destination.streetAddress', 'address')),
    city: text(pick(record, 'destination.city', 'city'), 120),
    codAmount: money(pick(record, 'price', 'amount', 'cod')),
    fee: money(pick(record, 'deliveryPrice', 'deliveryFee', 'fees', 'fee')),
    comment: text(pick(record, 'comment', 'description')),
    providerCreatedAt: instant(pick(record, 'createdAt', 'created_at')),
    providerUpdatedAt: instant(
      pick(record, 'updatedAt', 'updated_at', 'updateAt'),
    ),
  };
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function errorText(error: unknown): string {
  return error instanceof Error
    ? error.message.slice(0, 300)
    : 'Refresh failed';
}
