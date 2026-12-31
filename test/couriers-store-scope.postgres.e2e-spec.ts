import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  EcommercePlatform,
  Prisma,
  PrismaClient,
  type ShippingShipmentStatus,
} from '@prisma/client';
import {
  courierBillingSql,
  courierParcelCte,
  type CourierBillingRow,
} from '../src/ecommerce/courier-billing.util';
import { Pool } from 'pg';
import request from 'supertest';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../src/common/validation-pipe.options';
import { StoreAccessService } from '../src/access/store-access.service';
import { ShippingProvider } from '../src/ecommerce/dto/ecommerce-dispatch.dto';
import { EcommerceOrderFinancialService } from '../src/ecommerce/ecommerce-order-financial.service';
import {
  EcommerceService,
  shipmentStatusCte,
  soldOrders,
} from '../src/ecommerce/ecommerce.service';
import { OrderStockService } from '../src/ecommerce/order-stock.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { CathedisService } from '../src/shipping/cathedis.service';
import { DigylogService } from '../src/shipping/digylog.service';
import { CourierStatusSyncService } from '../src/shipping/courier-status-sync.service';
import { QuickLivraisonSyncService } from '../src/shipping/quicklivraison-sync.service';
import { CourierCredentialCipher } from '../src/shipping/courier-credentials';
import { buildCourierOverview } from '../src/shipping/courier-range';
import { NewCourierShipmentsService } from '../src/shipping/new-courier-shipments.service';
import { OlivraisonWebhookController } from '../src/shipping/olivraison-webhook.controller';
import { OlivraisonService } from '../src/shipping/olivraison.service';

// Explicit opt-in to a disposable local database; never use DATABASE_URL.
const url = process.env.COURIERS_TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;

postgres(
  'Olivraison, Cathedis and Digylog, store-scoped, with PostgreSQL',
  () => {
    let db: PrismaClient;
    let pool: Pool;
    let app: INestApplication;
    let server: Server;
    let financial: EcommerceOrderFinancialService;
    let olivraison: OlivraisonService;
    let cathedis: CathedisService;
    let digylog: DigylogService;
    let shipments: NewCourierShipmentsService;
    const users: string[] = [];
    const stores: string[] = [];
    const connections: string[] = [];
    const risk = {
      recordShipmentOutcome: jest.fn().mockResolvedValue(undefined),
    };
    const olivraisonClient = {
      checkCredentials: jest.fn().mockResolvedValue(undefined),
      createPackage: jest.fn(),
      getPackage: jest.fn(),
    };
    const cathedisClient = {
      checkCredentials: jest.fn().mockResolvedValue(undefined),
      searchDeliveries: jest.fn(),
      fetchDelivery: jest.fn(),
      findDelivery: jest.fn(),
      createDelivery: jest.fn(),
    };
    const digylogClient = {
      networks: jest.fn().mockResolvedValue([{ id: '1', name: 'Test' }]),
      stores: jest.fn().mockResolvedValue([{ id: '2', name: 'Test' }]),
      createStandardOrder: jest.fn(),
      getOrder: jest.fn(),
    };
    const settings: Record<string, string> = {
      SHIPPING_CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      OLIVRAISON_WEBHOOK_BASE_URL: 'https://api.zomaal.test/',
    };
    const config = {
      get: (key: string) => settings[key],
    } as unknown as ConfigService;

    beforeAll(async () => {
      const parsed = new URL(url!);
      if (
        !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
        !/(?:test|_ci$)/.test(parsed.pathname)
      ) {
        throw new Error(
          'COURIERS_TEST_DATABASE_URL must identify a dedicated local test database',
        );
      }
      pool = new Pool({ connectionString: url, max: 10 });
      db = new PrismaClient({ adapter: new PrismaPg(pool) });
      for (let index = 0; index < 2; index++) {
        const user = await db.user.create({
          data: { phone: `couriers-test-${randomUUID()}` },
        });
        users.push(user.id);
        const store = await db.store.create({
          data: {
            userId: user.id,
            ownerName: 'Test owner',
            businessName: `Courier fixture ${index}`,
            address: 'Test',
            city: 'Test',
            country: 'MA',
            baseCurrency: 'MAD',
          },
        });
        stores.push(store.id);
        await db.user.update({
          where: { id: user.id },
          data: { activeStoreId: store.id },
        });
        connections.push(
          (
            await db.ecommerceConnection.create({
              data: {
                storeId: store.id,
                platform: EcommercePlatform.MANUAL,
                externalAccountId: `couriers-fixture-${randomUUID()}`,
              },
            })
          ).id,
        );
      }

      const prisma = db as PrismaService;
      const stock = new OrderStockService(prisma);
      financial = new EcommerceOrderFinancialService(prisma, stock, {
        onShipmentStatus: jest.fn().mockResolvedValue(undefined),
      } as never);
      const cipher = new CourierCredentialCipher(config);
      shipments = new NewCourierShipmentsService(
        prisma,
        financial,
        risk as never,
      );
      olivraison = new OlivraisonService(
        prisma,
        olivraisonClient as never,
        cipher,
        shipments,
        config,
      );
      cathedis = new CathedisService(
        prisma,
        cathedisClient as never,
        cipher,
        shipments,
      );
      digylog = new DigylogService(
        prisma,
        digylogClient as never,
        cipher,
        shipments,
      );
      const moduleRef = await Test.createTestingModule({
        controllers: [OlivraisonWebhookController],
        providers: [{ provide: OlivraisonService, useValue: olivraison }],
      }).compile();
      app = moduleRef.createNestApplication();
      app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
      await app.listen(0, '127.0.0.1');
      server = app.getHttpServer() as Server;
    }, 30000);

    afterAll(async () => {
      if (app) await app.close();
      if (db) {
        await db.store.deleteMany({ where: { id: { in: stores } } });
        await db.user.deleteMany({ where: { id: { in: users } } });
        await db.$disconnect();
      }
      if (pool) await pool.end();
    });

    beforeEach(() => {
      jest.clearAllMocks();
    });

    /** A dispatched order with a PENDING dispatch row, as dispatchOrder leaves it. */
    async function dispatchedOrder(provider: string, store = 0) {
      const now = new Date();
      const merchantTracking = `ZM-${randomUUID()}`;
      const order = await db.ecommerceOrder.create({
        data: {
          connectionId: connections[store],
          externalOrderId: randomUUID(),
          orderName: `CR-${randomUUID()}`,
          manualCustomerName: 'Test customer',
          manualCustomerPhone: `06${Math.floor(Math.random() * 1e8)}`,
          currency: 'MAD',
          grossSales: 200,
          discounts: 0,
          refunds: 0,
          netSales: 200,
          shipping: 15,
          tax: 0,
          totalCollected: 215,
          status: 'OPEN',
          financialStatus: 'PENDING',
          processedAt: now,
          providerCreatedAt: now,
          providerUpdatedAt: now,
        },
      });
      const dispatch = await db.ecommerceOrderDispatch.create({
        data: {
          orderId: order.id,
          provider,
          merchantTracking,
          status: 'PENDING',
        },
      });
      return { order, dispatch, merchantTracking };
    }

    async function webhookToken(store = 0) {
      const status = await olivraison.getStatus(stores[store]);
      expect(status.webhookUrl).toMatch(
        /^https:\/\/api\.zomaal\.test\/shipping\/olivraison\/webhook\/[A-Za-z0-9_-]+$/,
      );
      return status.webhookUrl!.split('/').pop()!;
    }

    describe('Olivraison', () => {
      beforeAll(async () => {
        for (const storeId of stores) {
          await olivraison.connect(storeId, users[stores.indexOf(storeId)], {
            apiKey: ' test-api-key ',
            secretKey: 'test-secret-key',
          });
        }
      });

      it('stores credentials encrypted, one connection per store', async () => {
        const rows = await db.olivraisonConnection.findMany({
          where: { storeId: { in: stores } },
        });
        expect(rows).toHaveLength(2);
        for (const row of rows) {
          expect(row.encryptedApiKey).toMatch(/^v1:/);
          expect(row.encryptedApiKey).not.toContain('test-api-key');
          expect(row.encryptedSecretKey).not.toContain('test-secret-key');
        }
        // Reconnecting keeps the same connection and so the same webhook URL.
        const before = await webhookToken();
        await olivraison.connect(stores[0], users[0], {
          apiKey: 'test-api-key',
          secretKey: 'test-secret-key-2',
        });
        expect(await webhookToken()).toBe(before);
        expect(await webhookToken(1)).not.toBe(before);
      });

      it('creates a parcel linked to the order, then applies webhooks once each', async () => {
        const f = await dispatchedOrder('OLIVRAISON');
        const code = `OL-${randomUUID()}`;
        olivraisonClient.createPackage.mockResolvedValue({
          trackingID: code,
          status: 'CREATED',
          name: f.merchantTracking,
          price: 215,
          destination: {
            name: 'Test customer',
            phone: '0600000000',
            city: 'Rabat',
            streetAddress: 'Test street',
          },
        });

        const created = await olivraison.createParcel(stores[0], {
          merchantTracking: f.merchantTracking,
          recipientName: 'Test customer',
          recipientPhone: '0600000000',
          city: 'Rabat',
          address: 'Test street',
          codAmount: 215,
          contents: 'Item x1',
        });
        expect(created.trackingNumber).toBe(code);
        expect(olivraisonClient.createPackage).toHaveBeenCalledWith(
          { apiKey: 'test-api-key', secretKey: 'test-secret-key-2' },
          expect.objectContaining({ name: f.merchantTracking, price: 215 }),
        );

        const stored = await db.olivraisonShipment.findUniqueOrThrow({
          where: {
            storeId_providerCode: { storeId: stores[0], providerCode: code },
          },
        });
        expect(stored.dispatchId).toBe(f.dispatch.id);
        expect(stored.normalizedStatus).toBe('PENDING');
        await db.ecommerceOrderDispatch.update({
          where: { id: f.dispatch.id },
          data: { status: 'DISPATCHED', providerTracking: code },
        });

        const token = await webhookToken();
        const delivered = {
          payload: { order_id: code, status: 'DELIVERED' },
        };
        for (let attempt = 0; attempt < 2; attempt++) {
          await request(server)
            .post(`/shipping/olivraison/webhook/${token}`)
            .send(delivered)
            .expect(200, { received: true, applied: true });
        }
        const first = await financial.getSummary(users[0], f.order.id);
        expect(first.revenue).toBe('215.00');

        // A late "in transit" callback must not undo the delivery.
        await request(server)
          .post(`/shipping/olivraison/webhook/${token}`)
          .send({ payload: { order_id: code, status: 'TRANSIT' } })
          .expect(200);

        const after = await db.olivraisonShipment.findUniqueOrThrow({
          where: { id: stored.id },
          include: { events: true },
        });
        expect(after.normalizedStatus).toBe('DELIVERED');
        // The status-only webhook keeps what the package creation stored.
        expect(after.recipientName).toBe('Test customer');
        expect(after.city).toBe('Rabat');
        expect(after.codAmount?.toFixed(2)).toBe('215.00');
        expect(
          after.events.filter((event) => event.providerStatus === 'DELIVERED'),
        ).toHaveLength(1);
        expect((await financial.getSummary(users[0], f.order.id)).revenue).toBe(
          first.revenue,
        );

        const detail = await shipments.detail('olivraison', stores[0], code);
        expect(detail).toMatchObject({ codAmount: '215.00' });
        expect(detail).not.toHaveProperty('rawPayload');
      });

      it('rejects unknown webhook tokens and keeps each store to its own parcels', async () => {
        await request(server)
          .post(
            `/shipping/olivraison/webhook/${randomBytes(32).toString('base64url')}`,
          )
          .send({ payload: { order_id: 'X', status: 'DELIVERED' } })
          .expect(401);

        const code = `OL-SHARED-${randomUUID()}`;
        // Both stores happen to use the same courier code.
        for (const store of [0, 1]) {
          await request(server)
            .post(`/shipping/olivraison/webhook/${await webhookToken(store)}`)
            .send({
              payload: {
                order_id: code,
                status: store === 0 ? 'PICKUP' : 'REFUSED',
              },
            })
            .expect(200);
        }
        const rows = await db.olivraisonShipment.findMany({
          where: { providerCode: code },
          orderBy: { storeId: 'asc' },
        });
        expect(rows).toHaveLength(2);
        expect(
          rows.find((row) => row.storeId === stores[0])?.normalizedStatus,
        ).toBe('PICKUP_PENDING');
        expect(
          rows.find((row) => row.storeId === stores[1])?.normalizedStatus,
        ).toBe('REFUSED');
        // Refusals feed customer risk for the right store only.
        expect(risk.recordShipmentOutcome).toHaveBeenCalledTimes(1);
        expect(risk.recordShipmentOutcome).toHaveBeenCalledWith(
          expect.objectContaining({ storeId: stores[1], outcome: 'REFUSALS' }),
        );

        const list = await shipments.list('olivraison', stores[0], {
          search: code,
        });
        expect(list.data.map((row) => row.providerCode)).toEqual([code]);
        await expect(
          shipments.detail('olivraison', stores[0], `missing-${randomUUID()}`),
        ).rejects.toThrow();
      });

      it('ignores a webhook without a code or status', async () => {
        await request(server)
          .post(`/shipping/olivraison/webhook/${await webhookToken()}`)
          .send({ payload: { status: 'DELIVERED' } })
          .expect(200, { received: true, applied: false });
      });

      it('disconnecting removes credentials but keeps shipment history', async () => {
        const before = await db.olivraisonShipment.count({
          where: { storeId: stores[1] },
        });
        await olivraison.disconnect(stores[1]);
        expect(
          await db.olivraisonConnection.findUnique({
            where: { storeId: stores[1] },
          }),
        ).toBeNull();
        expect(
          await db.olivraisonShipment.count({ where: { storeId: stores[1] } }),
        ).toBe(before);
      });
    });

    describe('Cathedis', () => {
      beforeAll(async () => {
        await cathedis.connect(stores[0], users[0], {
          username: 'test-user',
          password: 'test-password',
        });
      });

      it('imports deliveries, links the order by nomOrder, and is idempotent', async () => {
        const f = await dispatchedOrder('CATHEDIS');
        const code = `CT-${randomUUID()}`;
        await db.ecommerceOrderDispatch.update({
          where: { id: f.dispatch.id },
          data: { status: 'DISPATCHED', providerTracking: code },
        });
        const delivery = (status: string, updatedOn: string) => ({
          id: 901,
          code,
          nomOrder: f.merchantTracking,
          amount: '215.00',
          recipient: 'Test customer',
          phone: '0600000000',
          'city.name': 'Casablanca',
          deliveryStatus: { id: 4, name: status },
          createdOn: '2026-12-01T09:00:00Z',
          updatedOn,
        });
        cathedisClient.searchDeliveries.mockResolvedValue({
          data: [delivery('Livré', '2026-12-03T10:00:00Z')],
          total: 1,
        });

        const firstRun = await cathedis.sync(stores[0]);
        expect(firstRun).toMatchObject({ success: true, complete: true });
        expect(cathedisClient.searchDeliveries).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({ offset: 0, updatedSince: null }),
        );
        const summary = await financial.getSummary(users[0], f.order.id);
        expect(summary.revenue).toBe('215.00');

        // Second run: same data, and an older status arriving late.
        cathedisClient.searchDeliveries.mockResolvedValue({
          data: [
            delivery('Livré', '2026-12-03T10:00:00Z'),
            delivery('Mise En Distribution', '2026-12-02T10:00:00Z'),
          ],
          total: 2,
        });
        await cathedis.sync(stores[0]);
        // The cursor moved, with a one-hour overlap.
        const cursor = await db.cathedisConnection.findUniqueOrThrow({
          where: { storeId: stores[0] },
        });
        const since = (
          cathedisClient.searchDeliveries.mock.calls.at(-1) as [
            unknown,
            { updatedSince: Date },
          ]
        )[1].updatedSince;
        expect(since.getTime()).toBeLessThan(cursor.lastSyncedAt!.getTime());

        const row = await db.cathedisShipment.findUniqueOrThrow({
          where: {
            storeId_providerCode: { storeId: stores[0], providerCode: code },
          },
          include: { events: true },
        });
        expect(row).toMatchObject({
          dispatchId: f.dispatch.id,
          normalizedStatus: 'DELIVERED',
          providerStatus: 'Livré',
          city: 'Casablanca',
          providerId: '901',
        });
        expect(
          row.events.filter((e) => e.providerStatus === 'Livré'),
        ).toHaveLength(1);
        expect((await financial.getSummary(users[0], f.order.id)).revenue).toBe(
          '215.00',
        );
      });

      it('does not move the cursor when Cathedis fails mid-sync', async () => {
        const before = await db.cathedisConnection.findUniqueOrThrow({
          where: { storeId: stores[0] },
        });
        cathedisClient.searchDeliveries.mockRejectedValue(new Error('boom'));
        await expect(cathedis.sync(stores[0])).rejects.toThrow('boom');
        const after = await db.cathedisConnection.findUniqueOrThrow({
          where: { storeId: stores[0] },
        });
        expect(after.lastSyncedAt).toEqual(before.lastSyncedAt);
        expect(after.lastSyncError).toBe('boom');
      });

      it('feeds the courier details cards for the store and date range', async () => {
        const all = await buildCourierOverview(
          db.cathedisShipment,
          stores[0],
          {},
        );
        expect(all.metrics.deliveredShipments).toBeGreaterThanOrEqual(1);
        expect(all.metrics.deliveredRate).toBe(100);
        const otherStore = await buildCourierOverview(
          db.cathedisShipment,
          stores[1],
          {},
        );
        expect(otherStore.metrics.totalShipments).toBe(0);
        // Created on 2026-12-01 at Cathedis: outside a later range.
        const later = await buildCourierOverview(
          db.cathedisShipment,
          stores[0],
          {
            from: '2026-12-05',
            to: '2026-12-06',
            timezone: 'Asia/Dubai',
          },
        );
        expect(later.metrics.totalShipments).toBe(0);
      });
    });

    describe('Dispatch and the Orders tabs with Blacklist Protection', () => {
      let ecommerce: EcommerceService;

      beforeAll(() => {
        const prisma = db as PrismaService;
        ecommerce = new EcommerceService(
          prisma,
          {} as never,
          {} as never,
          {} as never,
          {
            convertAmount: jest.fn((amount: Prisma.Decimal.Value) =>
              Promise.resolve(new Prisma.Decimal(amount)),
            ),
          } as never,
          {} as never,
          new OrderStockService(prisma),
          financial,
          {
            ensureBlacklistFlag: jest.fn().mockResolvedValue(undefined),
            recordShipmentOutcome: jest.fn().mockResolvedValue(undefined),
          } as never,
          new StoreAccessService(prisma),
          {} as never,
          { getTotals: jest.fn() } as never,
          olivraison,
          cathedis,
          digylog,
        );
      });

      async function manualOrder(city: string | null) {
        const customer = await db.customer.create({
          data: {
            storeId: stores[0],
            name: 'Test customer',
            phone: `bl-${randomUUID()}`,
          },
        });
        const order = await db.ecommerceOrder.create({
          data: {
            connectionId: connections[0],
            externalOrderId: randomUUID(),
            orderName: `BL-${randomUUID()}`,
            customerId: customer.id,
            manualCustomerName: 'Test customer',
            manualCustomerPhone: '0600000000',
            manualShippingAddress: 'Test street',
            shippingCity: city,
            currency: 'MAD',
            grossSales: 200,
            discounts: 0,
            refunds: 0,
            netSales: 200,
            shipping: 15,
            tax: 0,
            totalCollected: 215,
            status: 'OPEN',
            financialStatus: 'PENDING',
            processedAt: new Date('2026-12-08T10:00:00.000Z'),
            providerCreatedAt: new Date('2026-12-08T10:00:00.000Z'),
            providerUpdatedAt: new Date('2026-12-08T10:00:00.000Z'),
            lines: {
              create: {
                externalLineId: randomUUID(),
                name: 'Test item',
                quantity: 1,
                unitPrice: 200,
                totalPrice: 200,
                currency: 'MAD',
              },
            },
          },
        });
        return { order, customer };
      }

      it('holds a blacklisted order, then ships it through Cathedis after Send anyway', async () => {
        const { order, customer } = await manualOrder('Casablanca');
        const held = await db.blacklistedOrder.create({
          data: {
            storeId: stores[0],
            orderId: order.id,
            customerId: customer.id,
            status: 'PENDING',
          },
        });
        const payload = { provider: ShippingProvider.CATHEDIS, options: {} };

        await expect(
          ecommerce.dispatchOrder(users[0], order.id, payload),
        ).rejects.toMatchObject({
          response: { reason: 'BLACKLISTED_ORDER_PENDING' },
        });
        expect(cathedisClient.createDelivery).not.toHaveBeenCalled();
        expect(
          await db.ecommerceOrderDispatch.findUnique({
            where: { orderId: order.id },
          }),
        ).toBeNull();

        // The held order still appears on the Orders screen with the new
        // date and store-account filters.
        const tab = await ecommerce.listOrders(users[0], {
          connectionId: connections[0],
          from: '2026-12-08',
          to: '2026-12-08',
          timezone: 'Asia/Dubai',
          includeDispatched: true,
        });
        expect(tab.data.map((row) => row.id)).toContain(order.id);
        const otherDay = await ecommerce.listOrders(users[0], {
          connectionId: connections[0],
          from: '2026-12-09',
          to: '2026-12-09',
          includeDispatched: true,
        });
        expect(otherDay.data.map((row) => row.id)).not.toContain(order.id);

        await db.blacklistedOrder.update({
          where: { id: held.id },
          data: { status: 'SENT_ANYWAY', decidedAt: new Date() },
        });
        const code = `CT-${randomUUID()}`;
        cathedisClient.createDelivery.mockResolvedValue({ id: 77, code });

        const result = await ecommerce.dispatchOrder(
          users[0],
          order.id,
          payload,
        );

        expect(result).toMatchObject({
          trackingNumber: code,
          provider: 'CATHEDIS',
          status: 'DISPATCHED',
        });
        expect(cathedisClient.createDelivery).toHaveBeenCalledWith(
          expect.anything(),
          expect.objectContaining({
            recipient: 'Test customer',
            nomOrder: result.merchantTracking,
          }),
        );
        const shipment = await db.cathedisShipment.findUniqueOrThrow({
          where: {
            storeId_providerCode: { storeId: stores[0], providerCode: code },
          },
          include: { dispatch: true },
        });
        expect(shipment.dispatch?.orderId).toBe(order.id);
      });

      it('schedules the sync of accounts saved without a connecting user', async () => {
        const storeId = stores[0];
        const encryptedApiKey = 'test';
        await db.subscription.create({
          data: {
            userId: users[0],
            accessEndsAt: new Date(Date.now() + 86_400_000),
          },
        });
        await db.quickLivraisonConnection.create({
          data: { storeId, encryptedApiKey, keyType: 'test' },
        });
        await db.forceLogConnection.create({
          data: { storeId, encryptedApiKey },
        });
        await db.ozoneExpressConnection.create({
          data: { storeId, encryptedApiKey, encryptedCustomerId: 'test' },
        });
        await db.ameexConnection.create({
          data: { storeId, encryptedApiKey, encryptedApiId: 'test' },
        });

        const synced = () => ({
          sync: jest
            .fn()
            .mockResolvedValue({ refreshed: 0, failed: 0, importFailed: 0 }),
        });
        const [forceLog, ozone, ameex] = [synced(), synced(), synced()];
        await new CourierStatusSyncService(
          db as never,
          {} as never,
          forceLog as never,
          ozone as never,
          ameex as never,
          synced() as never,
          synced() as never,
          financial,
        ).syncAllActiveConnections();
        for (const courier of [forceLog, ozone, ameex]) {
          expect(courier.sync).toHaveBeenCalledWith(storeId, expect.anything());
        }

        const quickLivraison = new QuickLivraisonSyncService(
          {} as never,
          {} as never,
          {} as never,
          db as never,
          { get: (_: string, fallback: unknown) => fallback } as never,
        );
        const sync = jest
          .spyOn(quickLivraison, 'sync')
          .mockResolvedValue({ processed: 0 } as never);
        await quickLivraison.syncAllActiveConnections();
        expect(sync).toHaveBeenCalledWith(storeId);
      });

      it('ships an order through Digylog and books it once delivered', async () => {
        await digylog.connect(stores[0], users[0], { apiKey: 'test-token' });
        const saved = await db.digylogConnection.findUniqueOrThrow({
          where: { storeId: stores[0] },
        });
        expect(saved.encryptedToken).not.toContain('test-token');

        const { order } = await manualOrder('Casablanca');
        const code = `DG-${randomUUID()}`;
        digylogClient.createStandardOrder.mockResolvedValue([
          { traking: code },
        ]);
        const result = await ecommerce.dispatchOrder(users[0], order.id, {
          provider: ShippingProvider.DIGYLOG,
          options: {},
        });
        expect(result).toMatchObject({
          trackingNumber: code,
          provider: 'DIGYLOG',
          status: 'DISPATCHED',
        });

        digylogClient.getOrder.mockResolvedValue({
          num: result.merchantTracking,
          status: 'Livrée',
          updatedAt: '2026-12-30 16:10',
        });
        await expect(digylog.sync(stores[0])).resolves.toMatchObject({
          refreshed: 1,
          failed: 0,
        });
        // Delivered parcels are not read again.
        await expect(digylog.sync(stores[0])).resolves.toMatchObject({
          selected: 0,
        });

        const shipment = await db.digylogShipment.findUniqueOrThrow({
          where: {
            storeId_providerCode: { storeId: stores[0], providerCode: code },
          },
          include: { dispatch: true, events: true },
        });
        expect(shipment.dispatch?.orderId).toBe(order.id);
        expect(shipment.normalizedStatus).toBe('DELIVERED');
        expect(shipment.recipientName).toBe('Test customer');
        expect(shipment.events).toHaveLength(2);
        expect(
          await db.ecommerceOrderFinancialEvent.count({
            where: { orderId: order.id },
          }),
        ).toBeGreaterThan(0);
        await expect(digylog.refresh(stores[1], code)).rejects.toThrow(
          'Connect your Digylog account first',
        );
      });

      const couriers = [
        'SENDIT',
        'QUICKLIVRAISON',
        'FORCELOG',
        'OZONEEXPRESS',
        'OLIVRAISON',
        'CATHEDIS',
        'DIGYLOG',
        'AMEEX',
      ] as const;

      /** A parcel of `courier` for a new order, stored as its sync stores it. */
      async function parcel(
        courier: (typeof couriers)[number],
        normalizedStatus: ShippingShipmentStatus,
      ) {
        const { order } = await manualOrder('Casablanca');
        const data = {
          storeId: stores[0],
          providerCode: `PAR-${randomUUID()}`,
          providerStatus: 'TEST',
          normalizedStatus,
          codAmount: 215,
          fee: 25,
          currency: 'MAD',
        };
        if (courier === 'AMEEX') {
          const shipment = await db.ameexShipment.create({
            data: { ...data, rawInfo: undefined } as never,
          });
          await db.ecommerceOrderEvent.create({
            data: {
              orderId: order.id,
              providerEventId: randomUUID(),
              source: 'AMEEX',
              type: 'SHIPPED',
              title: 'Test',
              occurredAt: new Date(),
              metadata: { carrier: 'AMEEX', shipmentId: shipment.id },
            },
          });
          return order;
        }
        const dispatch = await db.ecommerceOrderDispatch.create({
          data: {
            orderId: order.id,
            provider: courier,
            merchantTracking: `ORD-${randomUUID()}`,
            providerTracking: data.providerCode,
            status: 'DISPATCHED',
          },
        });
        const linked = { ...data, dispatchId: dispatch.id };
        const recipient = {
          recipientName: 'Test',
          recipientPhone: '0600000000',
          address: 'Test',
        };
        const create = {
          SENDIT: () =>
            db.senditShipment.create({ data: { ...linked, ...recipient } }),
          QUICKLIVRAISON: () =>
            db.quickLivraisonShipment.create({ data: linked as never }),
          FORCELOG: () => db.forceLogShipment.create({ data: linked }),
          OZONEEXPRESS: () =>
            db.ozoneExpressShipment.create({ data: linked as never }),
          OLIVRAISON: () => db.olivraisonShipment.create({ data: linked }),
          CATHEDIS: () => db.cathedisShipment.create({ data: linked }),
          DIGYLOG: () => db.digylogShipment.create({ data: linked }),
        }[courier];
        await create();
        return order;
      }

      it.each(couriers)(
        'counts a delivered %s parcel in Home totals and courier billing',
        async (courier) => {
          const read = async () => {
            const status = await ecommerce.getOrderStatusSummary(users[0], {});
            const billing = await db.$queryRaw<CourierBillingRow[]>(
              courierBillingSql(stores[0], Prisma.empty),
            );
            const rows = billing.filter(
              (item) =>
                item.courier === courier && item.outcome === 'delivered',
            );
            return {
              delivered: status.delivered.orders,
              parcels: rows.reduce((sum, row) => sum + Number(row.parcels), 0),
              fees: rows.reduce((sum, row) => sum + Number(row.fees), 0),
            };
          };
          const before = await read();
          await parcel(courier, 'DELIVERED');
          expect(await read()).toEqual({
            delivered: before.delivered + 1,
            parcels: before.parcels + 1,
            fees: before.fees + 25,
          });
        },
      );

      it('reads only the parcels and sales of one store', async () => {
        const viaDispatch = await parcel('SENDIT', 'DELIVERED');
        const viaAmeex = await parcel('AMEEX', 'DELIVERED');
        for (const { id } of [viaDispatch, viaAmeex])
          await db.ecommerceOrderFinancialEvent.create({
            data: {
              orderId: id,
              type: 'REVENUE_RECOGNIZED',
              idempotencyKey: randomUUID(),
              currency: 'MAD',
              revenue: 200,
              productCost: 0,
              shippingCost: 0,
              damageCost: 0,
              netProfitImpact: 200,
              reason: 'Test',
            },
          });
        const ids = async (sql: Prisma.Sql) =>
          (await db.$queryRaw<{ id: string }[]>(sql)).map((row) => row.id);
        const sources = [
          (store: string) =>
            Prisma.sql`${courierParcelCte({ storeId: store })} SELECT "orderId" AS id FROM courier_parcel`,
          (store: string) =>
            Prisma.sql`${shipmentStatusCte(store)} SELECT "orderId" AS id FROM shipment_status`,
          (store: string) => Prisma.sql`SELECT id FROM ${soldOrders(store)}`,
        ];
        for (const source of sources) {
          const own = await ids(source(stores[0]));
          expect(own).toEqual(
            expect.arrayContaining([viaDispatch.id, viaAmeex.id]),
          );
          const other = await ids(source(stores[1]));
          expect(other.filter((id) => own.includes(id))).toEqual([]);
        }
        expect(
          (
            await ids(
              Prisma.sql`${courierParcelCte({ orderIds: [viaAmeex.id] })} SELECT "orderId" AS id FROM courier_parcel`,
            )
          ).sort(),
        ).toEqual([viaAmeex.id]);
      });

      it('books a delivered parcel whose accounting was interrupted, once', async () => {
        const order = await parcel('FORCELOG', 'DELIVERED');
        const open = await parcel('DIGYLOG', 'IN_TRANSIT');
        // Ameex: saved as delivered, but the order never got its event.
        const { order: ameexOrder } = await manualOrder('Casablanca');
        await db.ameexShipment.create({
          data: {
            storeId: stores[0],
            providerCode: `PAR-${randomUUID()}`,
            providerStatus: 'TEST',
            normalizedStatus: 'DELIVERED',
            reference: ameexOrder.id,
          },
        });
        const idle = {
          sync: jest.fn().mockResolvedValue({ refreshed: 0, failed: 0 }),
        };
        const schedule = new CourierStatusSyncService(
          db as never,
          {} as never,
          idle as never,
          idle as never,
          {
            sync: jest.fn().mockResolvedValue({ failed: 0, importFailed: 0 }),
          } as never,
          idle as never,
          idle as never,
          financial,
        );
        const booked = (orderId: string) =>
          db.ecommerceOrderFinancialEvent.count({
            where: { orderId, type: 'REVENUE_RECOGNIZED' },
          });
        expect(await booked(order.id)).toBe(0);
        await schedule.syncAllActiveConnections();
        expect(await booked(order.id)).toBe(1);
        await schedule.syncAllActiveConnections();
        expect(await booked(order.id)).toBe(1);
        expect(await booked(open.id)).toBe(0);
        expect(await booked(ameexOrder.id)).toBe(1);
      });

      it('refuses a cancelled blacklisted order without calling the courier', async () => {
        const { order, customer } = await manualOrder('Rabat');
        await db.blacklistedOrder.create({
          data: {
            storeId: stores[0],
            orderId: order.id,
            customerId: customer.id,
            status: 'CANCELLED',
          },
        });
        await expect(
          ecommerce.dispatchOrder(users[0], order.id, {
            provider: ShippingProvider.OLIVRAISON,
            options: {},
          }),
        ).rejects.toMatchObject({
          response: { reason: 'BLACKLISTED_ORDER_CANCELLED' },
        });
        expect(olivraisonClient.createPackage).not.toHaveBeenCalled();
      });

      it('asks for a city before sending to Olivraison, Cathedis or Digylog', async () => {
        const { order } = await manualOrder(null);
        for (const provider of [
          ShippingProvider.OLIVRAISON,
          ShippingProvider.CATHEDIS,
          ShippingProvider.DIGYLOG,
        ]) {
          await expect(
            ecommerce.dispatchOrder(users[0], order.id, {
              provider,
              options: {},
            }),
          ).rejects.toThrow('destination city');
        }
        expect(cathedisClient.createDelivery).not.toHaveBeenCalled();
      });
    });
  },
);
