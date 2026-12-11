import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AdsBusinessAccountStatus,
  AdsConnection,
  AdsConnectionStatus,
  AdsPlatform,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AdsTokenEncryptionService, adsAccessTokenContext } from './ads-token-encryption.service';
import { StoreAccessService } from '../access/store-access.service';

// Generic across every ad platform — TikTok today, Meta/Google/Snapchat
// later reuse this unchanged (they'd add their own *AdsAuthService for the
// OAuth dance, then call the same read/disconnect logic here).
//
// Unlike YouCanConnectionService, there is no in-process token refresh
// queue: TikTok's Marketing API access tokens are long-lived with no
// refresh_token issued (see tiktok-ads-api.service.ts). A 401 from TikTok
// marks the connection REAUTHORIZATION_REQUIRED — the merchant must
// reconnect, there is nothing to silently refresh.
@Injectable()
export class AdsConnectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokenEncryption: AdsTokenEncryptionService,
    private readonly storeAccess: StoreAccessService,
  ) {}

  async listForStore(userId: string, platform?: AdsPlatform) {
    const store = await this.requireStore(userId);
    const connections = await this.prisma.adsConnection.findMany({
      where: { storeId: store.id, ...(platform ? { platform } : {}) },
      orderBy: [{ platform: 'asc' }, { installedAt: 'asc' }],
      include: {
        _count: { select: { campaigns: { where: { tracked: true } } } },
      },
    });
    return connections.map(({ _count, ...connection }) => ({
      ...toConnectionSummary(connection),
      trackedCampaignCount: _count.campaigns,
    }));
  }

  async getAccessToken(connection: AdsConnection): Promise<string> {
    if (
      connection.status !== AdsConnectionStatus.ACTIVE ||
      !connection.encryptedAccessToken
    ) {
      throw new ConflictException(
        `Reconnect ${connection.platform} before using this feature`,
      );
    }
    return this.tokenEncryption.decrypt(
      connection.encryptedAccessToken,
      adsAccessTokenContext(connection.platform, connection.externalAdvertiserId),
    );
  }

  async markReauthorizationRequired(connectionId: string): Promise<void> {
    await this.prisma.$transaction((tx) =>
      markGrantRevoked(tx, connectionId),
    );
  }

  async disconnect(userId: string, connectionId: string) {
    const store = await this.requireStore(userId);
    const connection = await this.prisma.adsConnection.findFirst({
      where: { id: connectionId, storeId: store.id },
    });
    if (!connection) {
      throw new NotFoundException('Ads connection not found');
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      await disconnectConnections(tx, [connection.id]);
      return tx.adsConnection.findUniqueOrThrow({
        where: { id: connection.id },
      });
    });
    return toConnectionSummary(updated);
  }

  private async requireStore(userId: string): Promise<{ id: string }> {
    const store = await this.storeAccess.requireStore(userId);
    return { id: store.id };
  }
}

export function toConnectionSummary(connection: AdsConnection) {
  return {
    id: connection.id,
    platform: connection.platform,
    status: connection.status,
    externalAdvertiserId: connection.externalAdvertiserId,
    displayName: connection.displayName,
    currency: connection.currency,
    installedAt: connection.installedAt.toISOString(),
    lastSyncedAt: connection.lastSyncedAt?.toISOString() ?? null,
    lastSyncError: connection.lastSyncError,
    businessAccountId: connection.businessAccountId,
  };
}

type Tx = Prisma.TransactionClient;

/**
 * The ad account currency that spend is reported in. Sync refuses to guess
 * one: spend labelled with the wrong currency would be converted wrongly in
 * Home and Expenses. The error is recorded as the connection's sync error.
 */
export function requireAccountCurrency(connection: {
  platform: AdsPlatform;
  currency: string | null;
}): string {
  const currency = connection.currency?.trim().toUpperCase();
  if (!currency || !/^[A-Z]{3}$/.test(currency)) {
    throw new ConflictException(
      `${connection.platform} did not report this ad account's currency; connect it again`,
    );
  }
  return currency;
}

/**
 * Disconnects ad accounts: tokens are wiped and their campaigns are
 * untracked and unlinked from products. Synced spend history is kept, so
 * Home and Expenses still show money that was really spent.
 */
export async function disconnectConnections(tx: Tx, ids: string[]) {
  if (ids.length === 0) return;
  await tx.adsConnection.updateMany({
    where: {
      id: { in: ids },
      status: { not: AdsConnectionStatus.DISCONNECTED },
    },
    data: {
      status: AdsConnectionStatus.DISCONNECTED,
      encryptedAccessToken: null,
      encryptedRefreshToken: null,
      accessTokenExpiresAt: null,
      disconnectedAt: new Date(),
    },
  });
  await tx.adsCampaign.updateMany({
    where: { connectionId: { in: ids } },
    data: { tracked: false, productId: null, productLinkedAt: null },
  });
}

/**
 * The provider rejected this ad account's token. Every ad account of the
 * same business account shares that grant, so all of them (and the business
 * row) need the merchant to connect again.
 */
export async function markGrantRevoked(tx: Tx, connectionId: string) {
  const connection = await tx.adsConnection.findUnique({
    where: { id: connectionId },
    select: { businessAccountId: true },
  });
  const revoked = {
    encryptedAccessToken: null,
    encryptedRefreshToken: null,
    accessTokenExpiresAt: null,
  };
  await tx.adsConnection.updateMany({
    where: { id: connectionId, status: AdsConnectionStatus.ACTIVE },
    data: { status: AdsConnectionStatus.REAUTHORIZATION_REQUIRED, ...revoked },
  });
  const businessAccountId = connection?.businessAccountId;
  if (!businessAccountId) return;
  await tx.adsBusinessAccount.updateMany({
    where: {
      id: businessAccountId,
      status: {
        in: [
          AdsBusinessAccountStatus.ACTIVE,
          AdsBusinessAccountStatus.PENDING_SELECTION,
        ],
      },
    },
    data: {
      status: AdsBusinessAccountStatus.REAUTHORIZATION_REQUIRED,
      ...revoked,
    },
  });
  await tx.adsConnection.updateMany({
    where: { businessAccountId, status: AdsConnectionStatus.ACTIVE },
    data: { status: AdsConnectionStatus.REAUTHORIZATION_REQUIRED, ...revoked },
  });
}
