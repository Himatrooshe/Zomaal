import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  ExecutionContext,
  INestApplication,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { PermissionGuard } from '../src/access/permission.guard';
import { StoreAccessService } from '../src/access/store-access.service';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { EcommerceController } from '../src/ecommerce/ecommerce.controller';
import { EcommerceOrderTimelineService } from '../src/ecommerce/ecommerce-order-timeline.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { BarcodeService } from '../src/warehouse/barcode.service';
import { ProductController } from '../src/warehouse/product.controller';
import { ProductService } from '../src/warehouse/product.service';

// Explicit opt-in to a disposable local database; never use DATABASE_URL.
const url = process.env.BACKFILL_TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;

postgres('Backfills started by staff of one store', () => {
  let db: PrismaClient;
  let app: INestApplication;
  let server: Server;
  let staff: string;
  const users: string[] = [];
  const stores: Array<{ id: string; connectionId: string; productId: string }> =
    [];

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
      !/(?:test|_ci$)/.test(parsed.pathname)
    ) {
      throw new Error(
        'BACKFILL_TEST_DATABASE_URL must identify a dedicated local test database',
      );
    }
    db = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url! }),
    });
    const newUser = async () => {
      const { id } = await db.user.create({
        data: { phone: `backfill-${randomUUID()}` },
      });
      users.push(id);
      return id;
    };
    for (const name of ['first', 'second']) {
      const { id } = await db.store.create({
        data: {
          userId: await newUser(),
          ownerName: 'Test owner',
          businessName: name,
          address: 'Test',
          city: 'Test',
          country: 'Morocco',
          baseCurrency: 'MAD',
        },
      });
      const connection = await db.ecommerceConnection.create({
        data: {
          storeId: id,
          platform: 'MANUAL',
          externalAccountId: randomUUID(),
        },
      });
      const product = await db.warehouseProduct.create({
        data: { storeId: id, name: 'Test product' },
      });
      stores.push({
        id,
        connectionId: connection.id,
        productId: product.id,
      });
    }
    staff = await newUser();
    const role = await db.role.create({
      data: {
        storeId: stores[0].id,
        name: 'Editor',
        permissions: ['orders.edit', 'products.edit'],
      },
    });
    await db.staffMember.create({
      data: {
        userId: staff,
        storeId: stores[0].id,
        roleId: role.id,
        name: 'Test staff',
      },
    });

    const module = await Test.createTestingModule({
      controllers: [EcommerceController, ProductController],
      providers: [
        EcommerceOrderTimelineService,
        ProductService,
        BarcodeService,
        StoreAccessService,
        PermissionGuard,
        { provide: PrismaService, useValue: db },
      ],
    })
      .useMocker(() => ({}))
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          const req = context.switchToHttp().getRequest<{
            headers: Record<string, string>;
            user?: { userId: string };
          }>();
          const userId = req.headers['x-test-user'];
          if (!userId) throw new UnauthorizedException();
          req.user = { userId };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  }, 30_000);

  afterEach(async () => {
    const storeId = { in: stores.map(({ id }) => id) };
    await db.ecommerceOrder.deleteMany({ where: { connection: { storeId } } });
    await db.warehouseVariant.deleteMany({ where: { storeId } });
  });

  afterAll(async () => {
    if (app) await app.close();
    if (db) {
      await db.store.deleteMany({
        where: { id: { in: stores.map(({ id }) => id) } },
      });
      await db.user.deleteMany({ where: { id: { in: users } } });
      await db.$disconnect();
    }
    jest.restoreAllMocks();
  });

  const run = async (path: string) =>
    (
      await request(server)
        .post(path)
        .set('x-test-user', staff)
        .expect((res) => expect([200, 201]).toContain(res.status))
    ).body as unknown;

  /** Fails every write of one row, as a broken record would. */
  function failFor(
    model: object,
    method: 'upsert' | 'update',
    fails: (args: never) => boolean,
  ) {
    const target = model as Record<string, (args: never) => unknown>;
    const real = target[method];
    let attempts = 0;
    const spy = jest.spyOn(target, method).mockImplementation((args) => {
      if (!fails(args)) return real.call(model, args);
      attempts += 1;
      throw new Error('broken record');
    });
    return { attempts: () => attempts, restore: () => spy.mockRestore() };
  }

  describe('order timelines', () => {
    const path = '/ecommerce/orders/timeline/backfill';
    const at = new Date('2026-12-01T10:00:00.000Z');
    const addOrders = (store: number, count: number) =>
      db.ecommerceOrder.createMany({
        data: Array.from({ length: count }, () => ({
          connectionId: stores[store].connectionId,
          externalOrderId: randomUUID(),
          orderName: 'Test',
          currency: 'MAD',
          grossSales: 10,
          discounts: 0,
          refunds: 0,
          netSales: 10,
          shipping: 0,
          tax: 0,
          totalCollected: 10,
          status: 'OPEN' as const,
          financialStatus: 'PENDING' as const,
          processedAt: at,
          providerCreatedAt: at,
          providerUpdatedAt: at,
        })),
      });
    const events = (store: number) =>
      db.ecommerceOrderEvent.count({
        where: { order: { connectionId: stores[store].connectionId } },
      });

    it('writes and counts only the orders of the own store, once', async () => {
      await addOrders(0, 3);
      await addOrders(1, 2);
      expect(await run(path)).toEqual({ processed: 3, skipped: 0 });
      const written = await events(0);
      expect(written).toBeGreaterThanOrEqual(3);
      expect(await events(1)).toBe(0);

      expect(await run(path)).toEqual({ processed: 0, skipped: 0 });
      expect(await events(0)).toBe(written);
      expect(await events(1)).toBe(0);
    });

    it('works in batches and tries an order that fails only once', async () => {
      await addOrders(0, 205);
      // The last one of the first batch, where a loop would get stuck.
      const { id: broken } = await db.ecommerceOrder.findFirstOrThrow({
        where: { connectionId: stores[0].connectionId },
        orderBy: { id: 'asc' },
        skip: 199,
      });
      const failure = failFor(
        db.ecommerceOrderEvent,
        'upsert',
        (args: { create: { orderId?: string } }) =>
          args.create.orderId === broken,
      );
      const read = jest.spyOn(db.ecommerceOrder, 'findMany');
      try {
        expect(await run(path)).toEqual({ processed: 204, skipped: 1 });
        for (const { value } of read.mock.results as Array<{
          value: Promise<unknown[]>;
        }>)
          expect((await value).length).toBeLessThanOrEqual(200);
      } finally {
        failure.restore();
        read.mockRestore();
      }
      expect(failure.attempts()).toBe(1);
      // Only the order that failed is left for the next call.
      expect(await run(path)).toEqual({ processed: 1, skipped: 0 });
    });
  });

  describe('product codes', () => {
    const path = '/warehouse/products/backfill-product-codes';
    const addVariants = (store: number, count: number) =>
      db.warehouseVariant.createMany({
        data: Array.from({ length: count }, () => ({
          storeId: stores[store].id,
          productId: stores[store].productId,
          title: 'Test',
          price: 10,
          costPrice: 5,
        })),
      });
    const missing = (store: number) =>
      db.warehouseVariant.count({
        where: { storeId: stores[store].id, productCode: null },
      });

    it('writes and counts only the variants of the own store, once', async () => {
      await addVariants(0, 3);
      await addVariants(1, 2);
      expect(await run(path)).toEqual({ processed: 3, skipped: 0 });
      expect([await missing(0), await missing(1)]).toEqual([0, 2]);
      expect(await run(path)).toEqual({ processed: 0, skipped: 0 });
      expect(await missing(1)).toBe(2);
    });

    it('works in batches and tries a variant that fails only once', async () => {
      await addVariants(0, 205);
      const { id: broken } = await db.warehouseVariant.findFirstOrThrow({
        where: { storeId: stores[0].id },
        orderBy: { id: 'asc' },
        skip: 199,
      });
      const failure = failFor(
        db.warehouseVariant,
        'update',
        (args: { where: { id: string } }) => args.where.id === broken,
      );
      try {
        expect(await run(path)).toEqual({ processed: 204, skipped: 1 });
      } finally {
        failure.restore();
      }
      expect(failure.attempts()).toBe(1);
      expect(await run(path)).toEqual({ processed: 1, skipped: 0 });
    });
  });
});
