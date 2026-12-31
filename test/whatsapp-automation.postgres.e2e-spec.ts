import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { AdsPlatform, Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import request from 'supertest';
import { AccessModule } from '../src/access/access.module';
import { AdsCampaignDiscoveryService } from '../src/ads/ads-campaign-discovery.service';
import { AdsConnectionService } from '../src/ads/ads-connection.service';
import { GoogleAdsApiService } from '../src/ads/google/google-ads-api.service';
import { GoogleAdsCampaignService } from '../src/ads/google/google-ads-campaign.service';
import { MetaAdsApiService } from '../src/ads/meta/meta-ads-api.service';
import { MetaAdsAuthService } from '../src/ads/meta/meta-ads-auth.service';
import { MetaAdsCampaignService } from '../src/ads/meta/meta-ads-campaign.service';
import { SnapchatAdsApiService } from '../src/ads/snapchat/snapchat-ads-api.service';
import { SnapchatAdsService } from '../src/ads/snapchat/snapchat-ads.service';
import { TikTokAdsCampaignService } from '../src/ads/tiktok/tiktok-ads-campaign.service';
import { AppInfoModule } from '../src/app-info/app-info.module';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { BillingModule } from '../src/billing/billing.module';
import { calendarDay } from '../src/common/calendar-date.util';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../src/common/validation-pipe.options';
import { PrismaModule } from '../src/prisma/prisma.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { REDIS_CLIENT } from '../src/redis/redis.constants';
import { MetaWhatsAppApiService } from '../src/whatsapp/meta-whatsapp-api.service';
import { WhatsAppModule } from '../src/whatsapp/whatsapp.module';
import {
  WhatsAppTokenEncryptionService,
  whatsAppAccessTokenContext,
} from '../src/whatsapp/whatsapp-token-encryption.service';

const url = process.env.WHATSAPP_TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;

// Synthetic values only: no real Meta ids, tokens or phone numbers.
const WABA_ID = '100000000000001';
const PHONE_NUMBER_ID = '100000000000002';
const BUSINESS_PHONE = '+212600000009';
const OWNER_PHONE = '+212600000001';
const AD_ACCOUNT_A = '200000000000001';
const AD_ACCOUNT_B = '200000000000002';
const HOUR = 3_600_000;

postgres('WhatsApp automation, campaign launch alerts and settings', () => {
  let db: PrismaClient;
  let pool: Pool;
  let app: INestApplication;
  let server: Server;
  let actor: string | null = null;
  let owner: string;
  let staff: string;
  let storeId: string;
  let connectionA: string;
  let connectionB: string;
  const schedulerSecret = randomBytes(24).toString('hex');
  const users: string[] = [];

  const metaWhatsApp = {
    isEnabled: () => true,
    listTemplates: jest.fn().mockResolvedValue([]),
    createTemplate: jest.fn(() =>
      Promise.resolve({ id: `tpl-${randomUUID()}`, status: 'PENDING' }),
    ),
    sendTemplate: jest.fn(() =>
      Promise.resolve({ messageId: `wamid.${randomUUID()}`, raw: {} }),
    ),
  };
  /** What the fake Meta Ads API returns for each ad account. */
  const liveCampaigns = new Map<string, string[]>();
  const metaAdsApi = {
    isEnabled: () => true,
    isUnauthorizedError: () => false,
    listCampaigns: jest.fn((_token: string, account: string) =>
      Promise.resolve(
        (liveCampaigns.get(account) ?? []).map((name, i) => ({
          externalCampaignId: `${account}${i}`,
          name,
          status: 'ACTIVE',
          objective: 'OUTCOME_SALES',
          budget: null,
          startDate: null,
          endDate: null,
          raw: { synthetic: true },
        })),
      ),
    ),
  };

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      !['127.0.0.1', 'localhost'].includes(parsed.hostname) ||
      !/(test|_ci)/.test(parsed.pathname)
    )
      throw new Error('Dedicated local test database required');
    pool = new Pool({ connectionString: url });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });

    // A run killed before afterAll leaves its synthetic owner behind.
    await db.store.deleteMany({ where: { user: { phone: OWNER_PHONE } } });
    await db.user.deleteMany({ where: { phone: OWNER_PHONE } });
    owner = (await db.user.create({ data: { phone: OWNER_PHONE } })).id;
    staff = (
      await db.user.create({ data: { phone: `wa-staff-${randomUUID()}` } })
    ).id;
    users.push(owner, staff);
    const store = await db.store.create({
      data: {
        userId: owner,
        ownerName: 'QA',
        businessName: 'QA Store',
        address: 'QA',
        city: 'QA',
        country: 'MA',
      },
    });
    storeId = store.id;
    await db.user.update({
      where: { id: owner },
      data: { activeStoreId: storeId },
    });
    await db.subscription.create({
      data: { userId: owner, accessEndsAt: new Date(Date.now() + 86_400_000) },
    });
    await db.staffMember.create({
      data: { userId: staff, storeId, name: 'Staff', permissionOverrides: [] },
    });

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          load: [
            () => ({
              WHATSAPP_ENABLED: 'true',
              WHATSAPP_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
              WHATSAPP_SCHEDULER_ENABLED: 'true',
              WHATSAPP_SCHEDULER_SECRET: schedulerSecret,
              SUPPORT_WHATSAPP: '+00000000000',
              HELP_CENTER_URL: 'https://example.com/help',
              ABOUT_APP_TEXT: '  Configured about text  ',
            }),
          ],
        }),
        PrismaModule,
        AccessModule,
        BillingModule,
        WhatsAppModule,
        AppInfoModule,
      ],
      providers: [
        // Real Meta campaign mirroring and discovery; only the provider API
        // and token lookup are faked. Other platforms are disabled stubs.
        AdsCampaignDiscoveryService,
        MetaAdsCampaignService,
        { provide: MetaAdsApiService, useValue: metaAdsApi },
        {
          provide: MetaAdsAuthService,
          useValue: { getValidAccessToken: () => Promise.resolve('ads-token') },
        },
        {
          provide: AdsConnectionService,
          useValue: { markReauthorizationRequired: jest.fn() },
        },
        { provide: GoogleAdsApiService, useValue: { isEnabled: () => false } },
        { provide: GoogleAdsCampaignService, useValue: {} },
        {
          provide: SnapchatAdsApiService,
          useValue: { isEnabled: () => false },
        },
        { provide: SnapchatAdsService, useValue: {} },
        { provide: TikTokAdsCampaignService, useValue: {} },
      ],
    })
      .overrideProvider(PrismaService)
      .useValue(db)
      .overrideProvider(MetaWhatsAppApiService)
      .useValue(metaWhatsApp)
      // CI has no Redis; the real client would spend its reconnect attempts
      // inside beforeAll. Callers already handle a Redis that is not ready.
      .overrideProvider(REDIS_CLIENT)
      .useValue({ isReady: false })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          if (!actor) throw new UnauthorizedException();
          ctx.switchToHttp().getRequest<{ user: { userId: string } }>().user = {
            userId: actor,
          };
          return true;
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;

    const encryption = app.get(WhatsAppTokenEncryptionService);
    await db.whatsAppConnection.create({
      data: {
        storeId,
        wabaId: WABA_ID,
        phoneNumberId: PHONE_NUMBER_ID,
        displayPhoneNumber: BUSINESS_PHONE,
        encryptedAccessToken: encryption.encrypt(
          'synthetic-token',
          whatsAppAccessTokenContext(WABA_ID),
        ),
        language: 'fr',
      },
    });
    await db.whatsAppPricing.upsert({
      where: { currency: 'MAD' },
      create: { currency: 'MAD', pricePerMessage: new Prisma.Decimal('0.5') },
      update: { pricePerMessage: new Prisma.Decimal('0.5') },
    });
    await db.whatsAppBalanceEntry.create({
      data: {
        storeId,
        type: 'TOP_UP',
        amount: new Prisma.Decimal('10'),
        currency: 'MAD',
        idempotencyKey: `qa-topup-${randomUUID()}`,
      },
    });

    // Ad account A was imported a day ago: its campaigns are the baseline.
    connectionA = (
      await db.adsConnection.create({
        data: {
          storeId,
          platform: AdsPlatform.META,
          externalAdvertiserId: AD_ACCOUNT_A,
          currency: 'MAD',
          encryptedAccessToken: 'not-used-by-the-fake',
        },
      })
    ).id;
    await db.adsCampaign.create({
      data: {
        connectionId: connectionA,
        externalCampaignId: `${AD_ACCOUNT_A}0`,
        name: 'Existing campaign',
        status: 'ACTIVE',
        createdAt: new Date(Date.now() - 24 * HOUR),
      },
    });
    liveCampaigns.set(AD_ACCOUNT_A, ['Existing campaign']);
  });

  afterAll(async () => {
    if (app) await app.close();
    if (db) {
      await db.store.deleteMany({ where: { userId: { in: users } } });
      await db.user.deleteMany({ where: { id: { in: users } } });
      await db.$disconnect();
    }
    if (pool) await pool.end();
  });

  const as = (userId: string | null) => {
    actor = userId;
  };
  const dispatch = () =>
    request(server)
      .post('/internal/whatsapp/dispatch')
      .set('x-zomaal-scheduler-secret', schedulerSecret);
  const discovery = () => app.get(AdsCampaignDiscoveryService);
  const alerts = () =>
    db.whatsAppMessage.findMany({
      where: { storeId, kind: 'CAMPAIGN_LAUNCH' },
      include: { adsCampaign: true },
      orderBy: { createdAt: 'asc' },
    });

  it('lists the shipment statuses with the Figma labels, in display order', async () => {
    as(owner);
    const res = await request(server)
      .get('/whatsapp/status-settings')
      .expect(200);
    const body = res.body as {
      campaignLaunch: Record<string, unknown>;
      data: Array<{ trigger: string; label: string }>;
    };
    expect(body.data.map((s) => [s.label, s.trigger])).toEqual([
      ['Order Received', 'PICKED_UP'],
      ['In Transit', 'IN_TRANSIT'],
      ['Distributed', 'AT_WAREHOUSE'],
      ['In delivery', 'OUT_FOR_DELIVERY'],
      ['Reschedule', 'POSTPONED'],
      ['Canceled', 'CANCELLED'],
      ['Denied', 'REFUSED'],
      ['Delivered', 'DELIVERED'],
    ]);
    expect(body.campaignLaunch).toMatchObject({
      enabled: false,
      enabledAt: null,
      recipientConfigured: true,
      templateName: 'zomaal_campaign_launched',
      templateStatus: 'NOT_SUBMITTED',
    });
  });

  it('keeps campaign alerts owner-only', async () => {
    as(staff);
    await request(server)
      .put('/whatsapp/status-settings/campaign-launch')
      .send({ enabled: true })
      .expect(403);
    as(null);
    await request(server)
      .put('/whatsapp/status-settings/campaign-launch')
      .send({ enabled: true })
      .expect(401);
  });

  it('does not refresh ad accounts while alerts are off', async () => {
    metaAdsApi.listCampaigns.mockClear();
    await expect(discovery().discover(AdsPlatform.META)).resolves.toEqual({
      connectionsChecked: 0,
      connectionsFailed: 0,
      campaignsSeen: 0,
    });
    expect(metaAdsApi.listCampaigns).not.toHaveBeenCalled();
  });

  it('turns alerts on and submits the new template to Meta for approval', async () => {
    as(owner);
    await request(server)
      .put('/whatsapp/status-settings/campaign-launch')
      .send({ enabled: 'yes' })
      .expect(400);
    const res = await request(server)
      .put('/whatsapp/status-settings/campaign-launch')
      .send({ enabled: true })
      .expect(200);
    expect(res.body).toMatchObject({
      enabled: true,
      enabledAt: expect.any(String) as unknown,
      templateStatus: 'PENDING',
    });
    const submitted = metaWhatsApp.createTemplate.mock.calls.filter(
      (call: unknown[]) =>
        (call[2] as { name: string }).name === 'zomaal_campaign_launched',
    );
    expect(submitted).toHaveLength(3);
    // The trigger route still works next to the campaign-launch route.
    await request(server)
      .put('/whatsapp/status-settings/DELIVERED')
      .send({ enabled: true })
      .expect(200);
  });

  it('never alerts for an ad account’s first import or for existing campaigns', async () => {
    // Meta approves the template (normally a template status webhook).
    await db.whatsAppTemplate.updateMany({
      where: { storeId, name: 'zomaal_campaign_launched' },
      data: { status: 'APPROVED' },
    });
    // Ad account B is imported for the first time after alerts were enabled.
    connectionB = (
      await db.adsConnection.create({
        data: {
          storeId,
          platform: AdsPlatform.META,
          externalAdvertiserId: AD_ACCOUNT_B,
          currency: 'MAD',
          encryptedAccessToken: 'not-used-by-the-fake',
        },
      })
    ).id;
    liveCampaigns.set(AD_ACCOUNT_B, ['Imported 1', 'Imported 2']);

    await expect(discovery().discover(AdsPlatform.META)).resolves.toEqual({
      connectionsChecked: 2,
      connectionsFailed: 0,
      campaignsSeen: 3,
    });
    expect(
      await db.adsCampaign.count({ where: { connectionId: connectionB } }),
    ).toBe(2);
    const run = await dispatch().expect(200);
    expect(run.body).toMatchObject({
      campaignAlerts: { queued: 0, skipped: 0 },
    });
    expect(await alerts()).toHaveLength(0);
  });

  it('sends one charged owner alert for a newly launched campaign', async () => {
    liveCampaigns.set(AD_ACCOUNT_A, ['Existing campaign', 'Spring\nLaunch']);
    await discovery().discover(AdsPlatform.META);
    metaWhatsApp.sendTemplate.mockClear();

    const run = await dispatch().expect(200);
    expect(run.body).toMatchObject({
      campaignAlerts: { queued: 1, skipped: 0 },
      sent: 1,
    });
    expect(metaWhatsApp.sendTemplate).toHaveBeenCalledTimes(1);
    expect(metaWhatsApp.sendTemplate).toHaveBeenCalledWith(
      'synthetic-token',
      PHONE_NUMBER_ID,
      {
        to: OWNER_PHONE,
        templateName: 'zomaal_campaign_launched',
        language: 'fr',
        bodyParameters: ['Spring Launch', 'Meta', 'QA Store'],
      },
    );
    const [alert] = await alerts();
    expect(alert).toMatchObject({
      status: 'SENT',
      trigger: null,
      orderId: null,
      recipientPhone: OWNER_PHONE,
    });
    expect(alert.adsCampaign?.name).toBe('Spring\nLaunch');
    expect(alert.cost?.toFixed(2)).toBe('0.50');
    const charge = await db.whatsAppBalanceEntry.findFirst({
      where: { storeId, messageId: alert.id, type: 'MESSAGE' },
    });
    expect(charge?.amount.toFixed(2)).toBe('-0.50');
  });

  it('never alerts twice for the same campaign on re-sync', async () => {
    metaWhatsApp.sendTemplate.mockClear();
    await discovery().discover(AdsPlatform.META);
    await discovery().discover(AdsPlatform.META);
    await dispatch().expect(200);
    await dispatch().expect(200);
    expect(metaWhatsApp.sendTemplate).not.toHaveBeenCalled();
    expect(await alerts()).toHaveLength(1);
  });

  it('reports campaign alerts in messages, analytics and the dashboard date filter', async () => {
    as(owner);
    const messages = await request(server)
      .get('/whatsapp/messages')
      .query({ kind: 'CAMPAIGN_LAUNCH' })
      .expect(200);
    expect((messages.body as { data: unknown[] }).data).toHaveLength(1);
    expect((messages.body as { data: unknown[] }).data[0]).toMatchObject({
      kind: 'CAMPAIGN_LAUNCH',
      trigger: null,
      order: null,
      campaign: { name: 'Spring\nLaunch', platform: 'META' },
      text: expect.stringContaining('Spring Launch') as unknown,
    });

    const today = calendarDay(new Date(), 'Asia/Dubai')
      .toISOString()
      .slice(0, 10);
    const analytics = await request(server)
      .get('/whatsapp/analytics')
      .query({ from: today, to: today, timezone: 'Asia/Dubai' })
      .expect(200);
    expect(analytics.body).toMatchObject({
      timezone: 'Asia/Dubai',
      totals: { sent: 1, cost: '0.50' },
      campaignLaunch: { sent: 1, delivered: 0, failed: 0, skipped: 0 },
    });
    expect(
      (
        analytics.body as { byTrigger: Array<{ sent: number }> }
      ).byTrigger.every((t) => t.sent === 0),
    ).toBe(true);

    const dashboard = await request(server)
      .get('/whatsapp/dashboard')
      .query({ from: '2020-01-01', to: '2020-01-31', timezone: 'Asia/Dubai' })
      .expect(200);
    expect(dashboard.body).toMatchObject({
      balance: '9.50',
      period: {
        from: '2019-12-31T20:00:00.000Z',
        to: '2020-01-31T20:00:00.000Z',
        timezone: 'Asia/Dubai',
        sent: 0,
      },
      today: { sent: 1 },
    });
    await request(server)
      .get('/whatsapp/dashboard')
      .query({ timezone: 'Not/AZone' })
      .expect(400);
    await request(server)
      .get('/whatsapp/analytics')
      .query({ from: '2026-02-30' })
      .expect(400);
  });

  it('stops alerts and discovery when turned off; turning it on again never replays', async () => {
    as(owner);
    await request(server)
      .put('/whatsapp/status-settings/campaign-launch')
      .send({ enabled: false })
      .expect(200);
    liveCampaigns.set(AD_ACCOUNT_A, [
      'Existing campaign',
      'Spring\nLaunch',
      'While off',
    ]);
    metaAdsApi.listCampaigns.mockClear();
    await discovery().discover(AdsPlatform.META);
    expect(metaAdsApi.listCampaigns).not.toHaveBeenCalled();

    // The campaign gets stored by a manual refresh while alerts are off.
    const campaigns = app.get(MetaAdsCampaignService);
    await campaigns.refreshCampaigns(
      await db.adsConnection.findUniqueOrThrow({ where: { id: connectionA } }),
    );
    await dispatch().expect(200);
    expect(await alerts()).toHaveLength(1);

    await request(server)
      .put('/whatsapp/status-settings/campaign-launch')
      .send({ enabled: true })
      .expect(200);
    await dispatch().expect(200);
    expect(await alerts()).toHaveLength(1);
  });

  it('skips the alert without charging when the owner phone is not usable', async () => {
    await db.user.update({
      where: { id: owner },
      data: { phone: `not-a-phone-${randomUUID()}` },
    });
    liveCampaigns.set(AD_ACCOUNT_A, [
      'Existing campaign',
      'Spring\nLaunch',
      'While off',
      'No phone',
    ]);
    await discovery().discover(AdsPlatform.META);
    metaWhatsApp.sendTemplate.mockClear();
    const run = await dispatch().expect(200);
    expect(run.body).toMatchObject({
      campaignAlerts: { queued: 0, skipped: 1 },
    });
    expect(metaWhatsApp.sendTemplate).not.toHaveBeenCalled();
    const last = (await alerts()).at(-1)!;
    expect(last).toMatchObject({
      status: 'SKIPPED',
      errorCode: 'OWNER_PHONE_MISSING',
      cost: null,
    });
    await db.user.update({
      where: { id: owner },
      data: { phone: OWNER_PHONE },
    });
  });

  it('rejects scheduler calls without the shared secret', async () => {
    await request(server)
      .post('/internal/whatsapp/dispatch')
      .set('x-zomaal-scheduler-secret', 'wrong')
      .expect(401);
  });

  it('returns per-chip notification totals with the list', async () => {
    as(owner);
    // Dispatch already raised a real low-balance warning; it is checked
    // here, then the counts are tested on a known set of rows.
    await expect(
      db.notification.count({
        where: { storeId, type: 'WHATSAPP_BALANCE_LOW', resolvedAt: null },
      }),
    ).resolves.toBe(1);
    await db.notification.deleteMany({ where: { storeId } });
    const rows: Prisma.NotificationCreateManyInput[] = [
      ['CRITICAL', 'INVENTORY'],
      ['WARNING', 'INVENTORY'],
      ['WARNING', 'SALES'],
      ['INFO', 'BILLING'],
    ].map(([severity, category], i) => ({
      storeId,
      type: 'LOW_STOCK',
      severity: severity as Prisma.NotificationCreateManyInput['severity'],
      category: category as Prisma.NotificationCreateManyInput['category'],
      title: `QA ${i}`,
    }));
    await db.notification.createMany({ data: rows });
    const read = await db.notification.findFirstOrThrow({
      where: { storeId, title: 'QA 1' },
    });
    await db.notificationRead.create({
      data: { notificationId: read.id, userId: owner },
    });

    const all = await request(server)
      .get('/notifications')
      .query({ tab: 'CRITICAL' })
      .expect(200);
    expect((all.body as { counts: unknown }).counts).toEqual({
      all: 4,
      critical: 1,
      warning: 2,
      inventory: 2,
    });
    expect((all.body as { items: unknown[] }).items).toHaveLength(1);
    const unread = await request(server)
      .get('/notifications')
      .query({ unreadOnly: true })
      .expect(200);
    expect((unread.body as { counts: unknown }).counts).toEqual({
      all: 3,
      critical: 1,
      warning: 1,
      inventory: 1,
    });
  });

  it('serves the About section from configuration, null when unset', async () => {
    as(null);
    const res = await request(server).get('/app/info').expect(200);
    expect(res.body).toMatchObject({
      appName: 'Zomaal',
      supportWhatsApp: '+00000000000',
      helpCenterUrl: 'https://example.com/help',
      aboutText: 'Configured about text',
      supportPhone: null,
      dataDeletionUrl: null,
      privacyPolicyUrl: null,
    });
  });
});
