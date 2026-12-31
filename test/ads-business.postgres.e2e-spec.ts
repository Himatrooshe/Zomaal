import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { AdsPlatform, Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service';
import { PrismaModule } from '../src/prisma/prisma.module';
import { AccessModule } from '../src/access/access.module';
import { BillingModule } from '../src/billing/billing.module';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { AdsController } from '../src/ads/ads.controller';
import { AdsConnectionService } from '../src/ads/ads-connection.service';
import { AdsDashboardService } from '../src/ads/ads-dashboard.service';
import { AdsBusinessService } from '../src/ads/ads-business.service';
import { AdsCampaignLinkService } from '../src/ads/ads-campaign-link.service';
import { AdsRoasService } from '../src/ads/ads-roas.service';
import { AdsSpendService } from '../src/ads/ads-spend.service';
import { AdsTokenEncryptionService } from '../src/ads/ads-token-encryption.service';
import { MetaAdsController } from '../src/ads/meta/meta-ads.controller';
import { MetaAdsOAuthController } from '../src/ads/meta/meta-ads-oauth.controller';
import { MetaAdsApiService } from '../src/ads/meta/meta-ads-api.service';
import { MetaAdsAuthService } from '../src/ads/meta/meta-ads-auth.service';
import { MetaAdsCampaignService } from '../src/ads/meta/meta-ads-campaign.service';
import { CurrencyService } from '../src/currency/currency.service';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../src/common/validation-pipe.options';

const url = process.env.ADS_TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;

// Synthetic provider ids (digits, like Meta's).
const BIZ_A = '7000000001';
const BIZ_B = '7000000002';
const ACC_1 = '8000000001'; // business A, MAD
const ACC_2 = '8000000002'; // business A, USD
const ACC_3 = '8000000003'; // business A, no currency reported
const ACC_4 = '8000000004'; // business B
const ACC_5 = '8000000005'; // no business (personal)
const LEGACY = '8000000009'; // connected before business accounts existed

// Fixed synthetic rates into MAD; anything else has no rate.
const RATES: Record<string, number> = { MAD: 1, USD: 10 };

postgres(
  'Ads business accounts, product links and ROAS with PostgreSQL',
  () => {
    let db: PrismaClient, pool: Pool, app: INestApplication, server: Server;
    let owner: string, viewer: string, outsider: string;
    let actor: string | null;
    let storeId: string, otherStoreId: string;
    let businessAccountId: string;
    const users: string[] = [];

    const adAccount = (
      id: string,
      businessId: string | null,
      currency: string | null = 'MAD',
    ) => ({
      accountId: id,
      name: `Synthetic account ${id.slice(-1)}`,
      currency,
      timezone: 'Asia/Dubai',
      businessId,
      businessName: businessId
        ? `Synthetic business ${businessId.slice(-1)}`
        : null,
    });
    const fake = {
      assertConfigured: jest.fn(),
      buildAuthorizationUrl: (state: string) =>
        `https://www.facebook.com/dialog/oauth?state=${state}`,
      exchangeAuthorizationCode: jest.fn().mockResolvedValue({
        accessToken: 'synthetic-meta-token',
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
      }),
      getGrantedPermissions: jest
        .fn()
        .mockResolvedValue(['ads_read', 'ads_management']),
      listAdAccounts: jest.fn(),
    };
    const allAccounts = () => [
      adAccount(ACC_1, BIZ_A),
      adAccount(ACC_2, BIZ_A, 'USD'),
      adAccount(ACC_3, BIZ_A, null),
      adAccount(LEGACY, BIZ_A),
      adAccount(ACC_4, BIZ_B),
      adAccount(ACC_5, null),
    ];

    beforeAll(async () => {
      const parsed = new URL(url!);
      if (
        !['127.0.0.1', 'localhost'].includes(parsed.hostname) ||
        !/(test|_ci)/.test(parsed.pathname)
      )
        throw new Error('Dedicated local test database required');
      pool = new Pool({ connectionString: url });
      db = new PrismaClient({ adapter: new PrismaPg(pool) });
      for (let i = 0; i < 3; i++)
        users.push(
          (
            await db.user.create({
              data: { phone: `ads-test-${randomUUID()}` },
            })
          ).id,
        );
      [owner, viewer, outsider] = users;
      const store = await db.store.create({
        data: {
          userId: owner,
          ownerName: 'QA',
          businessName: 'Ads QA',
          address: 'QA',
          city: 'QA',
          country: 'MA',
          baseCurrency: 'MAD',
        },
      });
      storeId = store.id;
      otherStoreId = (
        await db.store.create({
          data: {
            userId: outsider,
            ownerName: 'Other',
            businessName: 'Other QA',
            address: 'QA',
            city: 'QA',
            country: 'MA',
          },
        })
      ).id;
      await db.user.update({
        where: { id: owner },
        data: { activeStoreId: storeId },
      });
      await db.user.update({
        where: { id: outsider },
        data: { activeStoreId: otherStoreId },
      });
      for (const userId of [owner, outsider])
        await db.subscription.create({
          data: { userId, accessEndsAt: new Date(Date.now() + 86_400_000) },
        });
      await db.staffMember.create({
        data: {
          userId: viewer,
          storeId,
          name: 'Viewer',
          permissionOverrides: ['ads.view'],
        },
      });

      const module = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({
            isGlobal: true,
            ignoreEnvFile: true,
            load: [
              () => ({
                ADS_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString(
                  'base64',
                ),
              }),
            ],
          }),
          PrismaModule,
          AccessModule,
          BillingModule,
        ],
        controllers: [AdsController, MetaAdsController, MetaAdsOAuthController],
        providers: [
          AdsConnectionService,
          AdsDashboardService,
          AdsBusinessService,
          AdsCampaignLinkService,
          AdsRoasService,
          AdsSpendService,
          AdsTokenEncryptionService,
          MetaAdsAuthService,
          MetaAdsCampaignService,
          { provide: MetaAdsApiService, useValue: fake },
          {
            provide: CurrencyService,
            useValue: {
              convertOrNull: (
                amount: Prisma.Decimal | number | string,
                from: string,
                to: string,
              ) =>
                Promise.resolve(
                  RATES[from] && to === 'MAD'
                    ? new Prisma.Decimal(amount).times(RATES[from])
                    : null,
                ),
            },
          },
        ],
      })
        .overrideProvider(PrismaService)
        .useValue(db)
        .overrideGuard(JwtAuthGuard)
        .useValue({
          canActivate: (ctx: ExecutionContext) => {
            if (!actor) throw new UnauthorizedException();
            ctx.switchToHttp().getRequest<{ user: { userId: string } }>().user =
              {
                userId: actor,
              };
            return true;
          },
        })
        .compile();
      app = module.createNestApplication();
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      await app.listen(0, '127.0.0.1');
      server = app.getHttpServer() as Server;
    });

    afterAll(async () => {
      if (app) await app.close();
      if (db) {
        await db.adsOAuthState.deleteMany({ where: { userId: { in: users } } });
        await db.store.deleteMany({
          where: { id: { in: [storeId, otherStoreId].filter(Boolean) } },
        });
        await db.user.deleteMany({ where: { id: { in: users } } });
        await db.$disconnect();
      }
      if (pool) await pool.end();
    });

    async function connectMeta(status: number, accounts = allAccounts()) {
      fake.listAdAccounts.mockResolvedValue(accounts);
      actor = owner;
      const started = await request(server)
        .post('/ads/meta/auth/start')
        .expect(200);
      const state = new URL(
        (started.body as { authorizationUrl: string }).authorizationUrl,
      ).searchParams.get('state')!;
      return request(server)
        .get('/auth/meta-ads/callback')
        .query({ state, code: 'synthetic-code' })
        .expect(status);
    }

    it('keeps a pre-existing ad account syncing until the merchant connects again', async () => {
      const legacy = await db.adsConnection.create({
        data: {
          storeId,
          platform: AdsPlatform.META,
          externalAdvertiserId: LEGACY,
          displayName: 'Legacy account',
          currency: 'MAD',
          encryptedAccessToken: 'legacy-ciphertext',
        },
      });
      expect(legacy.businessAccountId).toBeNull();
    });

    it('asks the merchant to choose when the login has several businesses', async () => {
      const r = await connectMeta(200);
      const body = r.body as {
        businessAccount: {
          id: string;
          status: string;
          availableBusinessCount: number;
        };
      };
      businessAccountId = body.businessAccount.id;
      expect(body.businessAccount).toMatchObject({
        status: 'PENDING_SELECTION',
        availableBusinessCount: 3, // A, B and the personal (LOGIN) accounts
      });
      expect(JSON.stringify(body)).not.toContain('synthetic-meta-token');
      const row = await db.adsBusinessAccount.findUniqueOrThrow({
        where: { id: businessAccountId },
      });
      expect(row.encryptedAccessToken).not.toContain('synthetic-meta-token');
      // Nothing is imported automatically any more.
      expect(
        await db.adsConnection.count({
          where: { storeId, businessAccountId: { not: null } },
        }),
      ).toBe(0);

      const options = await request(server)
        .get(`/ads/business-accounts/${businessAccountId}/businesses`)
        .expect(200);
      expect(
        (
          options.body as {
            data: {
              externalBusinessId: string;
              kind: string;
              adAccountCount: number;
            }[];
          }
        ).data.map((b) => [b.externalBusinessId, b.kind, b.adAccountCount]),
      ).toEqual([
        [BIZ_A, 'BUSINESS', 4],
        [BIZ_B, 'BUSINESS', 1],
        ['LOGIN', 'LOGIN', 1],
      ]);
    });

    it('lets only ads managers choose the business', async () => {
      actor = viewer;
      await request(server)
        .post(`/ads/business-accounts/${businessAccountId}/select`)
        .send({ externalBusinessId: BIZ_A })
        .expect(403);
      actor = outsider;
      await request(server)
        .get(`/ads/business-accounts/${businessAccountId}/businesses`)
        .expect(404);
    });

    it('selects one business and adopts its pre-existing ad account', async () => {
      actor = owner;
      await request(server)
        .post(`/ads/business-accounts/${businessAccountId}/select`)
        .send({ externalBusinessId: 'unknown' })
        .expect(404);
      const r = await request(server)
        .post(`/ads/business-accounts/${businessAccountId}/select`)
        .send({ externalBusinessId: BIZ_A })
        .expect(200);
      expect(r.body).toMatchObject({
        status: 'ACTIVE',
        externalBusinessId: BIZ_A,
        name: 'Synthetic business 1',
        kind: 'BUSINESS',
        adAccountCount: 4,
        importedAdAccountCount: 1, // the legacy account
      });
      const legacy = await db.adsConnection.findFirstOrThrow({
        where: { storeId, externalAdvertiserId: LEGACY },
      });
      expect(legacy.businessAccountId).toBe(businessAccountId);
      expect(legacy.encryptedAccessToken).not.toBe('legacy-ciphertext');

      // One business per store: no switching once ad accounts are imported.
      await request(server)
        .post(`/ads/business-accounts/${businessAccountId}/select`)
        .send({ externalBusinessId: BIZ_B })
        .expect(409);
    });

    it('imports chosen ad accounts and refuses ones it cannot convert', async () => {
      await request(server)
        .post(`/ads/business-accounts/${businessAccountId}/ad-accounts/import`)
        .send({ externalAdAccountIds: [ACC_4] })
        .expect(404);
      await request(server)
        .post(`/ads/business-accounts/${businessAccountId}/ad-accounts/import`)
        .send({ externalAdAccountIds: [ACC_3] })
        .expect(400);
      actor = viewer;
      await request(server)
        .post(`/ads/business-accounts/${businessAccountId}/ad-accounts/import`)
        .send({ externalAdAccountIds: [ACC_1] })
        .expect(403);
      actor = owner;
      const r = await request(server)
        .post(`/ads/business-accounts/${businessAccountId}/ad-accounts/import`)
        .send({ externalAdAccountIds: [ACC_1, ACC_2] })
        .expect(200);
      const data = (
        r.body as { data: { externalAdvertiserId: string; currency: string }[] }
      ).data;
      expect(data.map((c) => [c.externalAdvertiserId, c.currency])).toEqual([
        [ACC_1, 'MAD'],
        [ACC_2, 'USD'],
      ]);
      expect(JSON.stringify(r.body)).not.toContain('synthetic-meta-token');

      const list = await request(server)
        .get(`/ads/business-accounts/${businessAccountId}/ad-accounts`)
        .expect(200);
      expect(
        (
          list.body as {
            data: { externalAdAccountId: string; imported: boolean }[];
          }
        ).data.map((a) => [a.externalAdAccountId, a.imported]),
      ).toEqual([
        [ACC_1, true],
        [ACC_2, true],
        [ACC_3, false],
        [LEGACY, true],
      ]);
    });

    describe('campaigns, product links and ROAS', () => {
      let productId: string, otherProductId: string, foreignProductId: string;
      let campA: string,
        campB: string,
        campC: string,
        connA: string,
        connB: string;

      beforeAll(async () => {
        connA = (
          await db.adsConnection.findFirstOrThrow({
            where: { storeId, externalAdvertiserId: ACC_1 },
          })
        ).id;
        connB = (
          await db.adsConnection.findFirstOrThrow({
            where: { storeId, externalAdvertiserId: ACC_2 },
          })
        ).id;
        const product = await db.warehouseProduct.create({
          data: { storeId, name: 'Synthetic product', status: 'ACTIVE' },
        });
        productId = product.id;
        otherProductId = (
          await db.warehouseProduct.create({
            data: {
              storeId,
              name: 'Other synthetic product',
              status: 'ACTIVE',
            },
          })
        ).id;
        foreignProductId = (
          await db.warehouseProduct.create({
            data: { storeId: otherStoreId, name: 'Foreign product' },
          })
        ).id;
        const variant = await db.warehouseVariant.create({
          data: {
            storeId,
            productId,
            title: 'Default',
            price: '20',
            costPrice: '5',
          },
        });
        const otherVariant = await db.warehouseVariant.create({
          data: {
            storeId,
            productId: otherProductId,
            title: 'Default',
            price: '5',
            costPrice: '1',
          },
        });
        const shop = await db.ecommerceConnection.create({
          data: {
            storeId,
            platform: 'MANUAL',
            externalAccountId: `manual-${randomUUID()}`,
          },
        });
        const money = (v: string) => new Prisma.Decimal(v);
        async function order(
          processedAt: string,
          events: string[],
          lines: { variantId: string; total: string }[],
        ) {
          const created = await db.ecommerceOrder.create({
            data: {
              connectionId: shop.id,
              externalOrderId: randomUUID(),
              status: 'OPEN',
              financialStatus: 'PENDING',
              currency: 'USD',
              grossSales: money('0'),
              discounts: money('0'),
              refunds: money('0'),
              netSales: money('0'),
              shipping: money('0'),
              tax: money('0'),
              totalCollected: money('0'),
              providerCreatedAt: new Date(processedAt),
              processedAt: new Date(processedAt),
              providerUpdatedAt: new Date(processedAt),
              lines: {
                create: lines.map((l, i) => ({
                  externalLineId: `line-${i}`,
                  name: 'Synthetic line',
                  quantity: 1,
                  unitPrice: money(l.total),
                  totalPrice: money(l.total),
                  currency: 'USD',
                  warehouseVariantId: l.variantId,
                })),
              },
            },
            include: { lines: true },
          });
          for (const [i, type] of events.entries())
            await db.ecommerceOrderFinancialEvent.create({
              data: {
                orderId: created.id,
                type,
                revenue: money('0'),
                productCost: money('0'),
                shippingCost: money('0'),
                damageCost: money('0'),
                netProfitImpact: money('0'),
                currency: 'USD',
                reason: 'synthetic',
                idempotencyKey: `${type}-${i}`,
              },
            });
          return created;
        }
        // Delivered in range: 20 USD of the product (= 200 MAD) + another product.
        await order(
          '2026-12-05T10:00:00Z',
          ['REVENUE_RECOGNIZED'],
          [
            { variantId: variant.id, total: '20' },
            { variantId: otherVariant.id, total: '5' },
          ],
        );
        // Delivered, then returned: no revenue.
        await order(
          '2026-12-06T10:00:00Z',
          ['REVENUE_RECOGNIZED', 'REVENUE_REVERSED'],
          [{ variantId: variant.id, total: '50' }],
        );
        // Delivered before the range.
        await order(
          '2026-11-01T10:00:00Z',
          ['REVENUE_RECOGNIZED'],
          [{ variantId: variant.id, total: '90' }],
        );
        // Partially delivered: the customer kept 3 USD (= 30 MAD) of the product.
        const partial = await order(
          '2026-12-07T10:00:00Z',
          [],
          [{ variantId: variant.id, total: '8' }],
        );
        await db.ecommerceOrderFinancialEvent.create({
          data: {
            orderId: partial.id,
            type: 'PARTIAL_SALE',
            revenue: money('3'),
            productCost: money('0'),
            shippingCost: money('0'),
            damageCost: money('0'),
            netProfitImpact: money('3'),
            currency: 'USD',
            reason: 'synthetic',
            idempotencyKey: `partial-sale:${partial.lines[0].id}`,
          },
        });

        async function campaign(
          connectionId: string,
          name: string,
          status: string,
        ) {
          return (
            await db.adsCampaign.create({
              data: {
                connectionId,
                externalCampaignId: String(Math.floor(Math.random() * 1e12)),
                name,
                status,
                tracked: true,
              },
            })
          ).id;
        }
        campA = await campaign(connA, 'Synthetic A', 'ACTIVE');
        campB = await campaign(connB, 'Synthetic B', 'ACTIVE');
        campC = await campaign(connA, 'Synthetic C', 'PAUSED');
        const snap = (campaignId: string, spend: string, currency: string) =>
          db.adsMetricSnapshot.create({
            data: {
              campaignId,
              date: new Date('2026-12-05T00:00:00Z'),
              spend,
              clicks: 10,
              impressions: 1000,
              results: 1,
              currency,
            },
          });
        await snap(campA, '30', 'MAD'); // 30 MAD
        await snap(campB, '7', 'USD'); // 70 MAD
        await snap(campC, '5', 'MAD');
      });

      it('links one product per campaign within the store', async () => {
        actor = owner;
        await request(server)
          .put(`/ads/campaigns/${campA}/product`)
          .send({})
          .expect(400);
        await request(server)
          .put(`/ads/campaigns/${campA}/product`)
          .send({ productId: foreignProductId })
          .expect(404);
        actor = viewer;
        await request(server)
          .put(`/ads/campaigns/${campA}/product`)
          .send({ productId })
          .expect(403);
        actor = owner;
        const linked = await request(server)
          .put(`/ads/campaigns/${campA}/product`)
          .send({ productId })
          .expect(200);
        expect(linked.body).toMatchObject({
          id: campA,
          linkedProduct: { id: productId, name: 'Synthetic product' },
        });
        await request(server)
          .put(`/ads/campaigns/${campB}/product`)
          .send({ productId })
          .expect(200);
        actor = outsider;
        await request(server)
          .put(`/ads/campaigns/${campA}/product`)
          .send({ productId: null })
          .expect(404);
      });

      it('lists imported campaigns with counts and the linked product', async () => {
        actor = owner;
        const r = await request(server)
          .get(`/ads/connections/${connA}/campaigns?status=active`)
          .expect(200);
        const body = r.body as {
          counts: { all: number; active: number; inactive: number };
          data: { id: string; linkedProduct: { id: string } | null }[];
        };
        expect(body.counts).toEqual({ all: 2, active: 1, inactive: 1 });
        expect(body.data.map((c) => [c.id, c.linkedProduct?.id])).toEqual([
          [campA, productId],
        ]);
        const search = await request(server)
          .get(`/ads/connections/${connA}/campaigns?search=synthetic%20c`)
          .expect(200);
        expect(
          (search.body as { data: { id: string }[] }).data.map((c) => c.id),
        ).toEqual([campC]);
      });

      it('lists the linked campaigns of a product for the product page', async () => {
        const r = await request(server)
          .get(`/ads/products/${productId}/campaigns`)
          .expect(200);
        expect(
          (r.body as { data: { id: string; platform: string }[] }).data
            .map((c) => c.id)
            .sort(),
        ).toEqual([campA, campB].sort());
        const empty = await request(server)
          .get(`/ads/products/${otherProductId}/campaigns`)
          .expect(200);
        expect((empty.body as { data: unknown[] }).data).toEqual([]);
        await request(server)
          .get(`/ads/products/${foreignProductId}/campaigns`)
          .expect(404);
      });

      it('computes ROAS in store currency, splitting shared product revenue by spend', async () => {
        const r = await request(server)
          .get('/ads/campaigns')
          .query({
            platform: 'META',
            from: '2026-12-01',
            to: '2026-12-10',
            timezone: 'Asia/Dubai',
          })
          .expect(200);
        const body = r.body as {
          storeCurrency: string;
          campaigns: {
            id: string;
            metrics: {
              spentInStoreCurrency: string | null;
              revenue: string | null;
              roas: string | null;
            };
          }[];
        };
        expect(body.storeCurrency).toBe('MAD');
        const byId = Object.fromEntries(
          body.campaigns.map((c) => [c.id, c.metrics]),
        );
        // Product revenue: 200 (delivered) + 30 (kept units) = 230 MAD.
        // Spend: A 30 MAD, B 7 USD = 70 MAD. A gets 30%, B 70%.
        expect(byId[campA]).toMatchObject({
          spentInStoreCurrency: '30.00',
          revenue: '69.00',
          roas: '2.30',
        });
        expect(byId[campB]).toMatchObject({
          spentInStoreCurrency: '70.00',
          revenue: '161.00',
          roas: '2.30',
        });
        expect(byId[campC]).toMatchObject({ revenue: null, roas: null });

        const oneAccount = await request(server)
          .get('/ads/campaigns')
          .query({
            platform: 'META',
            connectionId: connB,
            from: '2026-12-01',
            to: '2026-12-10',
          })
          .expect(200);
        expect(
          (oneAccount.body as { campaigns: { id: string }[] }).campaigns.map(
            (c) => c.id,
          ),
        ).toEqual([campB]);

        const stats = await request(server)
          .get('/ads/statistics')
          .query({ metric: 'roas', from: '2026-12-01', to: '2026-12-10' })
          .expect(200);
        expect(stats.body).toMatchObject({ metric: 'roas', total: 2.3 });
        const spent = await request(server)
          .get('/ads/statistics')
          .query({ metric: 'spent', from: '2026-12-01', to: '2026-12-10' })
          .expect(200);
        expect(spent.body).toMatchObject({ currency: 'MAD', total: 105 });
      });

      it('removing a campaign unlinks its product but keeps its spend', async () => {
        const spend = app.get(AdsSpendService);
        const before = await spend.getTotals(
          { id: storeId, baseCurrency: 'MAD' },
          { from: '2026-12-01', to: '2026-12-10' },
        );
        await request(server).delete(`/ads/campaigns/${campB}`).expect(204);
        const row = await db.adsCampaign.findUniqueOrThrow({
          where: { id: campB },
        });
        expect([row.tracked, row.productId]).toEqual([false, null]);
        const after = await spend.getTotals(
          { id: storeId, baseCurrency: 'MAD' },
          { from: '2026-12-01', to: '2026-12-10' },
        );
        expect(after.spend.toFixed(2)).toBe(before.spend.toFixed(2));
        expect(after.spend.toFixed(2)).toBe('105.00');
        // A now carries the whole product revenue.
        const r = await request(server)
          .get('/ads/campaigns')
          .query({ platform: 'META', from: '2026-12-01', to: '2026-12-10' })
          .expect(200);
        const a = (
          r.body as {
            campaigns: { id: string; metrics: { revenue: string } }[];
          }
        ).campaigns.find((c) => c.id === campA);
        expect(a?.metrics.revenue).toBe('230.00');
      });

      it('flags every ad account of the login when the token is revoked', async () => {
        await app.get(AdsConnectionService).markReauthorizationRequired(connA);
        const rows = await db.adsConnection.findMany({
          where: { businessAccountId },
          select: { status: true, encryptedAccessToken: true },
        });
        expect(rows.every((c) => c.status === 'REAUTHORIZATION_REQUIRED')).toBe(
          true,
        );
        expect(rows.every((c) => c.encryptedAccessToken === null)).toBe(true);
        const business = await db.adsBusinessAccount.findUniqueOrThrow({
          where: { id: businessAccountId },
        });
        expect(business.status).toBe('REAUTHORIZATION_REQUIRED');
      });

      it('reconnecting restores the same business and its ad accounts', async () => {
        // A login that cannot see the connected business is refused.
        await connectMeta(400, [adAccount(ACC_4, BIZ_B)]);
        const r = await connectMeta(200);
        expect(r.body).toMatchObject({
          businessAccount: {
            id: businessAccountId,
            status: 'ACTIVE',
            externalBusinessId: BIZ_A,
          },
        });
        const restored = await db.adsConnection.findMany({
          where: { businessAccountId, status: 'ACTIVE' },
          select: { externalAdvertiserId: true },
        });
        expect(restored.map((c) => c.externalAdvertiserId).sort()).toEqual(
          [ACC_1, ACC_2, LEGACY].sort(),
        );
      });

      it('disconnecting the business stops all its ad accounts and unlinks products', async () => {
        const r = await request(server)
          .delete(`/ads/business-accounts/${businessAccountId}`)
          .expect(200);
        expect(r.body).toMatchObject({
          status: 'DISCONNECTED',
          importedAdAccountCount: 0,
        });
        expect(
          await db.adsConnection.count({
            where: { businessAccountId, status: { not: 'DISCONNECTED' } },
          }),
        ).toBe(0);
        expect(await db.adsCampaign.count({ where: { productId } })).toBe(0);
        // History stays in Home and Expenses.
        const totals = await app
          .get(AdsSpendService)
          .getTotals(
            { id: storeId, baseCurrency: 'MAD' },
            { from: null, to: null },
          );
        expect(totals.spend.toFixed(2)).toBe('105.00');
        // A new connection may pick a different business.
        const again = await connectMeta(200);
        expect(again.body).toMatchObject({
          businessAccount: {
            id: businessAccountId,
            status: 'PENDING_SELECTION',
          },
        });
        await request(server)
          .post(`/ads/business-accounts/${businessAccountId}/select`)
          .send({ externalBusinessId: BIZ_B })
          .expect(200);
      });
    });
  },
);
