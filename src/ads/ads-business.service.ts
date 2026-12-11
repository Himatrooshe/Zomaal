import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AdsBusinessAccount,
  AdsBusinessAccountStatus,
  AdsConnectionStatus,
  AdsPlatform,
  Prisma,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { StoreAccessService } from '../access/store-access.service';
import {
  AdsTokenEncryptionService,
  adsAccessTokenContext,
  adsRefreshTokenContext,
} from './ads-token-encryption.service';
import {
  disconnectConnections,
  toConnectionSummary,
} from './ads-connection.service';
import type {
  AdsBusinessAccountDto,
  AdsBusinessAdAccountDto,
  AdsBusinessKind,
  AdsBusinessOptionDto,
} from './dto/ads-business.dto';

/** One ad account as the provider reported it during authorization. */
export interface DiscoveredAdAccount {
  id: string;
  name: string | null;
  currency: string | null;
  timezone: string | null;
}

/**
 * A provider business (Meta Business Manager, TikTok Business Center,
 * Snapchat organization) or, with kind LOGIN, the ad accounts the login
 * reaches outside any business (always the case for Google).
 */
export interface DiscoveredBusiness {
  id: string;
  name: string | null;
  kind: AdsBusinessKind;
  adAccounts: DiscoveredAdAccount[];
}

export interface AdsGrant {
  accessToken: string;
  refreshToken: string | null;
  accessTokenExpiresAt: Date | null;
  grantedScopes: string[];
}

interface Directory {
  businesses: DiscoveredBusiness[];
}

type Tx = Prisma.TransactionClient;

/** Id used for the LOGIN pseudo-business (ad accounts outside any business). */
export const LOGIN_BUSINESS_ID = 'LOGIN';

const CURRENCY = /^[A-Z]{3}$/;

export function businessTokenContext(
  platform: AdsPlatform,
  businessAccountId: string,
) {
  return {
    access: adsAccessTokenContext(platform, `business:${businessAccountId}`),
    refresh: adsRefreshTokenContext(platform, `business:${businessAccountId}`),
  };
}

/**
 * Groups discovered ad accounts by business. Accounts with no business go
 * into one LOGIN pseudo-business. Empty businesses are dropped.
 */
export function groupByBusiness(
  accounts: (DiscoveredAdAccount & {
    businessId: string | null;
    businessName: string | null;
  })[],
): DiscoveredBusiness[] {
  const businesses = new Map<string, DiscoveredBusiness>();
  for (const { businessId, businessName, ...account } of accounts) {
    const id = businessId ?? LOGIN_BUSINESS_ID;
    const business = businesses.get(id) ?? {
      id,
      name: businessId ? businessName : null,
      kind: businessId ? ('BUSINESS' as const) : ('LOGIN' as const),
      adAccounts: [],
    };
    if (!business.adAccounts.some((a) => a.id === account.id)) {
      business.adAccounts.push(account);
    }
    businesses.set(id, business);
  }
  return [...businesses.values()].filter((b) => b.adAccounts.length > 0);
}

// Connection rule: a store connects ONE business account per platform, then
// imports the ad accounts it wants from that business. Tokens belong to the
// login, so the business row keeps the grant and every imported ad account
// gets its own encrypted copy (the per-platform sync code reads tokens from
// AdsConnection). Ad accounts connected before this flow have no business;
// they keep working and are adopted the next time the merchant connects.
@Injectable()
export class AdsBusinessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: AdsTokenEncryptionService,
    private readonly storeAccess: StoreAccessService,
  ) {}

  /** Called by each platform's OAuth callback after the code exchange. */
  async recordGrant(
    storeId: string,
    platform: AdsPlatform,
    grant: AdsGrant,
    businesses: DiscoveredBusiness[],
  ): Promise<AdsBusinessAccountDto> {
    if (businesses.length === 0) {
      throw new BadRequestException(
        'No active ad account was found for this login. Check your access in the ad platform and connect again.',
      );
    }
    const row = await this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "AdsBusinessAccount" WHERE "storeId" = ${storeId} AND "platform" = ${platform}::"AdsPlatform" FOR UPDATE`;
        const existing = await tx.adsBusinessAccount.findUnique({
          where: { storeId_platform: { storeId, platform } },
        });
        const kept =
          existing &&
          existing.status !== AdsBusinessAccountStatus.DISCONNECTED &&
          existing.externalBusinessId
            ? existing.externalBusinessId
            : null;
        if (kept && !businesses.some((b) => b.id === kept)) {
          throw new BadRequestException(
            'This login cannot reach the business account already connected to this store. ' +
              'Disconnect it in Zomaal first to connect a different business account.',
          );
        }
        const selectedId =
          kept ?? (businesses.length === 1 ? businesses[0].id : null);
        const selected = businesses.find((b) => b.id === selectedId) ?? null;
        const id = existing?.id ?? randomUUID();
        const context = businessTokenContext(platform, id);
        const data = {
          status: selected
            ? AdsBusinessAccountStatus.ACTIVE
            : AdsBusinessAccountStatus.PENDING_SELECTION,
          externalBusinessId: selected?.id ?? null,
          name: selected?.name ?? null,
          encryptedAccessToken: this.encryption.encrypt(
            grant.accessToken,
            context.access,
          ),
          encryptedRefreshToken: grant.refreshToken
            ? this.encryption.encrypt(grant.refreshToken, context.refresh)
            : null,
          accessTokenExpiresAt: grant.accessTokenExpiresAt,
          grantedScopes: grant.grantedScopes.join(','),
          directory: { businesses } as unknown as Prisma.InputJsonValue,
          directoryFetchedAt: new Date(),
          disconnectedAt: null,
        };
        const saved = existing
          ? await tx.adsBusinessAccount.update({
              where: { id },
              data: {
                ...data,
                ...(kept ? {} : { connectedAt: new Date() }),
              },
            })
          : await tx.adsBusinessAccount.create({
              data: { id, storeId, platform, ...data },
            });
        if (selected) await this.attachAdAccounts(tx, saved, selected, grant);
        return saved;
      },
      { timeout: 30000 },
    );
    return this.toDto(row);
  }

  async list(
    userId: string,
    platform?: AdsPlatform,
  ): Promise<AdsBusinessAccountDto[]> {
    const store = await this.storeAccess.requireStore(userId);
    const rows = await this.prisma.adsBusinessAccount.findMany({
      where: { storeId: store.id, ...(platform ? { platform } : {}) },
      orderBy: { platform: 'asc' },
    });
    return Promise.all(rows.map((row) => this.toDto(row)));
  }

  async listBusinesses(
    userId: string,
    id: string,
  ): Promise<AdsBusinessOptionDto[]> {
    const row = await this.owned(userId, id);
    return directoryOf(row).businesses.map((business) => ({
      externalBusinessId: business.id,
      name: business.name,
      kind: business.kind,
      adAccountCount: business.adAccounts.length,
      selected: business.id === row.externalBusinessId,
    }));
  }

  /** "Business Manager" screen: choose the store's one business. */
  async selectBusiness(
    userId: string,
    id: string,
    externalBusinessId: string,
  ): Promise<AdsBusinessAccountDto> {
    await this.owned(userId, id);
    const row = await this.prisma.$transaction(
      async (tx) => {
        const current = await this.lock(tx, id);
        if (current.externalBusinessId === externalBusinessId) return current;
        if (
          current.status !== AdsBusinessAccountStatus.PENDING_SELECTION &&
          current.status !== AdsBusinessAccountStatus.ACTIVE
        ) {
          throw new ConflictException(
            'Connect this platform again before choosing a business account',
          );
        }
        const imported = await tx.adsConnection.count({
          where: {
            businessAccountId: id,
            status: { not: AdsConnectionStatus.DISCONNECTED },
          },
        });
        if (imported > 0) {
          throw new ConflictException(
            'Only one business account can be connected. Disconnect the current one first.',
          );
        }
        const business = directoryOf(current).businesses.find(
          (b) => b.id === externalBusinessId,
        );
        if (!business) {
          throw new NotFoundException(
            'Business account not found for this login',
          );
        }
        const saved = await tx.adsBusinessAccount.update({
          where: { id },
          data: {
            status: AdsBusinessAccountStatus.ACTIVE,
            externalBusinessId: business.id,
            name: business.name,
          },
        });
        await this.attachAdAccounts(tx, saved, business, this.grantOf(saved));
        return saved;
      },
      { timeout: 30000 },
    );
    return this.toDto(row);
  }

  async listAdAccounts(
    userId: string,
    id: string,
  ): Promise<AdsBusinessAdAccountDto[]> {
    const row = await this.owned(userId, id);
    const business = selectedBusiness(row);
    if (!business) return [];
    const connections = await this.prisma.adsConnection.findMany({
      where: {
        storeId: row.storeId,
        platform: row.platform,
        externalAdvertiserId: { in: business.adAccounts.map((a) => a.id) },
      },
      include: {
        _count: { select: { campaigns: { where: { tracked: true } } } },
      },
    });
    const byId = new Map(connections.map((c) => [c.externalAdvertiserId, c]));
    return business.adAccounts.map((account) => {
      const connection = byId.get(account.id);
      const imported =
        !!connection &&
        connection.businessAccountId === row.id &&
        connection.status !== AdsConnectionStatus.DISCONNECTED;
      return {
        externalAdAccountId: account.id,
        name: account.name,
        currency: account.currency,
        timezone: account.timezone,
        imported,
        connectionId: imported ? connection.id : null,
        status: imported ? connection.status : null,
        trackedCampaignCount: imported ? connection._count.campaigns : 0,
      };
    });
  }

  /** "Import N accounts": adds ad accounts from the selected business. */
  async importAdAccounts(
    userId: string,
    id: string,
    externalAdAccountIds: string[],
  ) {
    await this.owned(userId, id);
    const connections = await this.prisma.$transaction(
      async (tx) => {
        const row = await this.lock(tx, id);
        if (row.status !== AdsBusinessAccountStatus.ACTIVE) {
          throw new ConflictException(
            row.status === AdsBusinessAccountStatus.PENDING_SELECTION
              ? 'Choose a business account first'
              : 'Connect this platform again before importing ad accounts',
          );
        }
        const business = selectedBusiness(row)!;
        const accounts = externalAdAccountIds.map((externalId) => {
          const account = business.adAccounts.find((a) => a.id === externalId);
          if (!account) {
            throw new NotFoundException(
              `Ad account ${externalId} is not in the connected business account`,
            );
          }
          if (!account.currency || !CURRENCY.test(account.currency)) {
            throw new BadRequestException(
              `The ad platform did not report a currency for ad account ${externalId}, so its spend cannot be converted`,
            );
          }
          return account;
        });
        const grant = this.grantOf(row);
        const saved: Awaited<ReturnType<Tx['adsConnection']['upsert']>>[] = [];
        for (const account of accounts) {
          const data = {
            businessAccountId: row.id,
            status: AdsConnectionStatus.ACTIVE,
            displayName: account.name,
            currency: account.currency,
            timezone: account.timezone,
            ...this.connectionTokens(row.platform, account.id, grant),
            grantedScopes: grant.grantedScopes.join(','),
            lastVerifiedAt: new Date(),
            disconnectedAt: null,
            lastSyncError: null,
          };
          saved.push(
            await tx.adsConnection.upsert({
              where: {
                storeId_platform_externalAdvertiserId: {
                  storeId: row.storeId,
                  platform: row.platform,
                  externalAdvertiserId: account.id,
                },
              },
              create: {
                storeId: row.storeId,
                platform: row.platform,
                externalAdvertiserId: account.id,
                ...data,
              },
              update: data,
            }),
          );
        }
        return saved;
      },
      { timeout: 30000 },
    );
    return connections.map(toConnectionSummary);
  }

  /** "Disconnect business account": stops syncing all its ad accounts. */
  async disconnect(userId: string, id: string): Promise<AdsBusinessAccountDto> {
    await this.owned(userId, id);
    const row = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, id);
      const connections = await tx.adsConnection.findMany({
        where: { businessAccountId: id },
        select: { id: true },
      });
      await disconnectConnections(
        tx,
        connections.map((c) => c.id),
      );
      return tx.adsBusinessAccount.update({
        where: { id },
        data: {
          status: AdsBusinessAccountStatus.DISCONNECTED,
          encryptedAccessToken: null,
          encryptedRefreshToken: null,
          accessTokenExpiresAt: null,
          disconnectedAt: new Date(),
        },
      });
    });
    return this.toDto(row);
  }

  /**
   * After a refresh that rotated tokens, copy them to the business row and
   * the sibling ad accounts so none of them keeps a stale refresh token.
   */
  async shareRefreshedTokens(
    tx: Tx,
    businessAccountId: string,
    platform: AdsPlatform,
    grant: Omit<AdsGrant, 'grantedScopes'>,
    exceptConnectionId: string,
  ): Promise<void> {
    const business = await tx.adsBusinessAccount.findUnique({
      where: { id: businessAccountId },
    });
    if (
      !business ||
      business.status === AdsBusinessAccountStatus.DISCONNECTED ||
      !business.encryptedAccessToken
    )
      return;
    const context = businessTokenContext(platform, business.id);
    await tx.adsBusinessAccount.update({
      where: { id: business.id },
      data: {
        encryptedAccessToken: this.encryption.encrypt(
          grant.accessToken,
          context.access,
        ),
        ...(grant.refreshToken
          ? {
              encryptedRefreshToken: this.encryption.encrypt(
                grant.refreshToken,
                context.refresh,
              ),
            }
          : {}),
        accessTokenExpiresAt: grant.accessTokenExpiresAt,
      },
    });
    const siblings = await tx.adsConnection.findMany({
      where: {
        businessAccountId,
        id: { not: exceptConnectionId },
        status: AdsConnectionStatus.ACTIVE,
      },
      select: { id: true, externalAdvertiserId: true },
    });
    for (const sibling of siblings) {
      const tokens = this.connectionTokens(
        platform,
        sibling.externalAdvertiserId,
        { ...grant, grantedScopes: [] },
      );
      await tx.adsConnection.update({
        where: { id: sibling.id },
        data: grant.refreshToken
          ? tokens
          : {
              encryptedAccessToken: tokens.encryptedAccessToken,
              accessTokenExpiresAt: tokens.accessTokenExpiresAt,
            },
      });
    }
  }

  async toDto(row: AdsBusinessAccount): Promise<AdsBusinessAccountDto> {
    const business = selectedBusiness(row);
    const imported = await this.prisma.adsConnection.count({
      where: {
        businessAccountId: row.id,
        status: { not: AdsConnectionStatus.DISCONNECTED },
      },
    });
    return {
      id: row.id,
      platform: row.platform,
      status: row.status,
      externalBusinessId: row.externalBusinessId,
      name: row.name,
      kind: business?.kind ?? null,
      adAccountCount: business?.adAccounts.length ?? 0,
      importedAdAccountCount: imported,
      availableBusinessCount: directoryOf(row).businesses.length,
      connectedAt: row.connectedAt.toISOString(),
      directoryFetchedAt: row.directoryFetchedAt?.toISOString() ?? null,
    };
  }

  /**
   * Gives every ad account of the selected business that is already in
   * Zomaal (imported, or connected before this flow) the new grant. Ad
   * accounts that left the business lose access until it is restored.
   */
  private async attachAdAccounts(
    tx: Tx,
    row: AdsBusinessAccount,
    business: DiscoveredBusiness,
    grant: AdsGrant,
  ) {
    const visible = new Map(business.adAccounts.map((a) => [a.id, a]));
    const connections = await tx.adsConnection.findMany({
      where: {
        storeId: row.storeId,
        platform: row.platform,
        status: { not: AdsConnectionStatus.DISCONNECTED },
        OR: [{ businessAccountId: row.id }, { businessAccountId: null }],
      },
    });
    for (const connection of connections) {
      const account = visible.get(connection.externalAdvertiserId);
      if (!account) {
        if (connection.businessAccountId !== row.id) continue; // other legacy account
        await tx.adsConnection.update({
          where: { id: connection.id },
          data: {
            status: AdsConnectionStatus.REAUTHORIZATION_REQUIRED,
            encryptedAccessToken: null,
            encryptedRefreshToken: null,
            accessTokenExpiresAt: null,
            lastSyncError:
              'This ad account is no longer in the connected business account',
          },
        });
        continue;
      }
      await tx.adsConnection.update({
        where: { id: connection.id },
        data: {
          businessAccountId: row.id,
          status: AdsConnectionStatus.ACTIVE,
          displayName: account.name ?? connection.displayName,
          currency: account.currency ?? connection.currency,
          timezone: account.timezone ?? connection.timezone,
          ...this.connectionTokens(row.platform, account.id, grant),
          grantedScopes: grant.grantedScopes.join(','),
          lastVerifiedAt: new Date(),
          lastSyncError: null,
        },
      });
    }
  }

  private connectionTokens(
    platform: AdsPlatform,
    externalAdvertiserId: string,
    grant: AdsGrant,
  ) {
    return {
      encryptedAccessToken: this.encryption.encrypt(
        grant.accessToken,
        adsAccessTokenContext(platform, externalAdvertiserId),
      ),
      encryptedRefreshToken: grant.refreshToken
        ? this.encryption.encrypt(
            grant.refreshToken,
            adsRefreshTokenContext(platform, externalAdvertiserId),
          )
        : null,
      accessTokenExpiresAt: grant.accessTokenExpiresAt,
    };
  }

  private grantOf(row: AdsBusinessAccount): AdsGrant {
    if (!row.encryptedAccessToken) {
      throw new ConflictException('Connect this platform again');
    }
    const context = businessTokenContext(row.platform, row.id);
    return {
      accessToken: this.encryption.decrypt(
        row.encryptedAccessToken,
        context.access,
      ),
      refreshToken: row.encryptedRefreshToken
        ? this.encryption.decrypt(row.encryptedRefreshToken, context.refresh)
        : null,
      accessTokenExpiresAt: row.accessTokenExpiresAt,
      grantedScopes: row.grantedScopes ? row.grantedScopes.split(',') : [],
    };
  }

  private async owned(userId: string, id: string) {
    const store = await this.storeAccess.requireStore(userId);
    const row = await this.prisma.adsBusinessAccount.findFirst({
      where: { id, storeId: store.id },
    });
    if (!row) throw new NotFoundException('Business account not found');
    return row;
  }

  private async lock(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT "id" FROM "AdsBusinessAccount" WHERE "id" = ${id} FOR UPDATE`;
    return tx.adsBusinessAccount.findUniqueOrThrow({ where: { id } });
  }
}

function directoryOf(row: AdsBusinessAccount): Directory {
  const value = row.directory as unknown as Directory | null;
  return value && Array.isArray(value.businesses) ? value : { businesses: [] };
}

function selectedBusiness(row: AdsBusinessAccount): DiscoveredBusiness | null {
  if (!row.externalBusinessId) return null;
  return (
    directoryOf(row).businesses.find((b) => b.id === row.externalBusinessId) ??
    null
  );
}
