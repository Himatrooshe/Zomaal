import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { EcommercePlatform, PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { StoreAccessService } from '../src/access/store-access.service';
import { EcommerceMetricsService } from '../src/ecommerce/ecommerce-metrics.service';
import { EcommerceSyncService } from '../src/ecommerce/ecommerce-sync.service';
import { LightfunnelsRevenueAdapter } from '../src/ecommerce/lightfunnels-revenue.adapter';
import { ShopifyRevenueAdapter } from '../src/ecommerce/shopify-revenue.adapter';
import { YouCanRevenueAdapter } from '../src/ecommerce/youcan-revenue.adapter';
import { LightfunnelsConnectionService } from '../src/lightfunnels/lightfunnels-connection.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { ShopifyConnectionService } from '../src/shopify/shopify-connection.service';
import { YouCanConnectionService } from '../src/youcan/youcan-connection.service';
import { YouCanDataService } from '../src/youcan/youcan-data.service';

// Explicit opt-in to a disposable local database; never use DATABASE_URL.
const url = process.env.PLATFORM_SYNC_TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;

postgres('Platform sync for an owner with several stores', () => {
  let db: PrismaClient;
  let pool: Pool;
  let userId: string;
  let sync: EcommerceSyncService;
  let metrics: EcommerceMetricsService;
  let shopify: ShopifyConnectionService;
  /** Each store: its ID, and its connection ID per platform. */
  const stores: Array<{ id: string; tag: string; links: string[] }> = [];
  const calls: string[] = [];
  const platforms = [
    EcommercePlatform.SHOPIFY,
    EcommercePlatform.YOUCAN,
    EcommercePlatform.LIGHTFUNNELS,
  ];

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
      !/(?:test|_ci$)/.test(parsed.pathname)
    ) {
      throw new Error(
        'PLATFORM_SYNC_TEST_DATABASE_URL must identify a dedicated local test database',
      );
    }
    pool = new Pool({ connectionString: url, max: 5 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    const user = await db.user.create({
      data: { phone: `platform-sync-${randomUUID()}` },
    });
    userId = user.id;
    await db.subscription.create({
      data: { userId, accessEndsAt: new Date(Date.now() + 86_400_000) },
    });
    const active = {
      status: 'ACTIVE' as const,
      grantedScopes: 'orders,products,customers',
      accessTokenExpiresAt: new Date(Date.now() + 86_400_000),
    };
    for (const name of ['first', 'second']) {
      const tag = `${name}-${randomUUID()}`;
      const store = await db.store.create({
        data: {
          userId,
          ownerName: 'Test owner',
          businessName: name,
          address: 'Test',
          city: 'Test',
          country: 'MA',
          baseCurrency: 'MAD',
        },
      });
      const links: string[] = [];
      for (const platform of platforms) {
        const link = await db.ecommerceConnection.create({
          data: { storeId: store.id, platform, externalAccountId: tag },
        });
        links.push(link.id);
      }
      const base = { storeId: store.id, encryptedAccessToken: tag };
      await db.shopifyConnection.create({
        data: {
          ...active,
          ...base,
          shopDomain: `${tag}.myshopify.com`,
          ecommerceConnectionId: links[0],
        },
      });
      await db.youCanConnection.create({
        data: {
          ...active,
          ...base,
          externalStoreId: tag,
          currencyCode: 'MAD',
          ecommerceConnectionId: links[1],
        },
      });
      await db.lightfunnelsConnection.create({
        data: {
          status: active.status,
          grantedScopes: active.grantedScopes,
          ...base,
          externalAccountId: tag,
          ecommerceConnectionId: links[2],
        },
      });
      stores.push({ id: store.id, tag, links });
    }

    const prisma = db as PrismaService;
    const access = new StoreAccessService(prisma);
    const config = {
      get: (_: string, fallback: unknown) => fallback,
    } as unknown as ConfigService;
    const encryption = { decrypt: (token: string) => token } as never;
    // Every platform answers with the data of the account the token is for.
    const now = new Date(Date.now() - 1000).toISOString();
    const money = { shopMoney: { amount: '10.00', currencyCode: 'MAD' } };
    shopify = new ShopifyConnectionService(
      prisma,
      config,
      {
        normalizeShopDomain: (domain: string) => domain,
        isUnauthorizedError: () => false,
        graphqlRequest: (_: string, token: string, query: string) => {
          calls.push(token);
          if (query.includes('ZomaalHomeCounts'))
            return Promise.resolve({
              productsCount: { count: token.startsWith('first') ? 1 : 2 },
              customersCount: { count: 0 },
            });
          return Promise.resolve({
            orders: {
              nodes: [
                {
                  id: `gid://shopify/Order/${token}`,
                  name: token,
                  createdAt: now,
                  updatedAt: now,
                  processedAt: now,
                  cancelledAt: null,
                  currencyCode: 'MAD',
                  displayFinancialStatus: 'PENDING',
                  displayFulfillmentStatus: 'UNFULFILLED',
                  currentSubtotalLineItemsQuantity: 1,
                  subtotalLineItemsQuantity: 1,
                  subtotalPriceSet: money,
                  currentSubtotalPriceSet: money,
                  totalDiscountsSet: money,
                  currentTotalDiscountsSet: money,
                  totalRefundedSet: money,
                  totalShippingPriceSet: money,
                  currentShippingPriceSet: money,
                  totalTaxSet: money,
                  currentTotalTaxSet: money,
                  totalPriceSet: money,
                  currentTotalPriceSet: money,
                  totalReceivedSet: money,
                  netPaymentSet: money,
                  lineItems: { nodes: [] },
                },
              ],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          });
        },
      } as never,
      encryption,
      access,
    );
    const youCan = new YouCanConnectionService(
      prisma,
      config,
      {
        isUnauthorizedError: () => false,
        getJson: (_: string, token: string) => {
          calls.push(token);
          return Promise.resolve({
            data: [],
            meta: {
              pagination: { current_page: 1, total_pages: 1, total: 0 },
            },
          });
        },
      } as never,
      encryption,
      access,
    );
    const lightfunnels = new LightfunnelsConnectionService(
      prisma,
      {
        isUnauthorizedError: () => false,
        graphql: (token: string) => {
          calls.push(token);
          return Promise.resolve({
            orders: {
              edges: [],
              pageInfo: { hasNextPage: false, endCursor: null },
            },
          });
        },
      } as never,
      encryption,
      access,
    );
    sync = new EcommerceSyncService(
      prisma,
      new LightfunnelsRevenueAdapter(lightfunnels),
      new ShopifyRevenueAdapter(shopify),
      new YouCanRevenueAdapter(youCan),
      config,
      {
        recordStatusChange: jest.fn(),
        backfillOrder: jest.fn(),
      } as never,
      {
        upsertCustomer: jest.fn().mockResolvedValue(null),
        ensureBlacklistFlag: jest.fn(),
      } as never,
    );
    metrics = new EcommerceMetricsService(
      prisma,
      shopify,
      new YouCanDataService(youCan),
      lightfunnels,
    );
  }, 30000);

  afterAll(async () => {
    if (db) {
      await db.store.deleteMany({ where: { userId } });
      await db.user.deleteMany({ where: { id: userId } });
      await db.$disconnect();
    }
    if (pool) await pool.end();
  });

  beforeEach(async () => {
    calls.length = 0;
    // The owner is looking at the second store.
    await db.user.update({
      where: { id: userId },
      data: { activeStoreId: stores[1].id },
    });
  });

  it('gives every store the orders of its own accounts', async () => {
    // Exactly the connections of this owner, as the schedule selects them.
    const others = await db.ecommerceConnection.findMany({
      where: { storeId: { notIn: stores.map((store) => store.id) } },
      select: { id: true },
    });
    const findMany = jest
      .spyOn(db.ecommerceConnection, 'findMany')
      .mockResolvedValueOnce(
        await db.ecommerceConnection.findMany({
          where: { storeId: { in: stores.map((store) => store.id) } },
        }),
      );
    expect(others.some(({ id }) => stores[0].links.includes(id))).toBe(false);
    const result = await sync.syncAllActiveConnections();
    findMany.mockRestore();

    expect(result.failures).toEqual([]);
    for (const store of stores) {
      const orders = await db.ecommerceOrder.findMany({
        where: { connection: { storeId: store.id } },
        select: { orderName: true },
      });
      expect(orders).toEqual([{ orderName: store.tag }]);
      // Shopify, YouCan and Lightfunnels, once each, with this store's token.
      expect(calls.filter((token) => token === store.tag)).toHaveLength(3);
    }
  });

  it('counts the products of the right store', async () => {
    for (const [index, store] of stores.entries()) {
      const result = await metrics.refreshConnectionMetrics(
        store.id,
        store.links[0],
      );
      expect(result.productCount).toBe(index + 1);
    }
  });

  it('does not sync or refresh a connection of a store that is not selected', async () => {
    await expect(
      sync.syncConnection(stores[1].id, stores[0].links[0]),
    ).rejects.toThrow('E-commerce connection not found');
    await expect(
      metrics.refreshConnectionMetrics(stores[1].id, stores[0].links[0]),
    ).rejects.toThrow('E-commerce connection not found');
    expect(calls).toEqual([]);
  });

  it('answers a Shopify webhook with the token of that shop', async () => {
    await shopify.graphqlForShopDomain(
      `${stores[0].tag}.myshopify.com`,
      'query { shop { name } }',
    );
    expect(calls).toEqual([stores[0].tag]);
  });
});
