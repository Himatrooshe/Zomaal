import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { EcommercePlatform, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import request from 'supertest';
import { CustomersController } from '../src/customers/customers.controller';
import { DuplicateOrdersController } from '../src/customers/duplicate-orders.controller';
import { CustomersService } from '../src/customers/customers.service';
import { CustomerRiskService } from '../src/customers/customer-risk.service';
import { DuplicateOrdersService } from '../src/customers/duplicate-orders.service';
import { BlacklistProtectionService } from '../src/customers/blacklist-protection.service';
import { CustomerExportService } from '../src/customers/customer-export.service';
import type { BlacklistedOrdersResponseDto } from '../src/customers/dto/blacklist-orders.dto';
import { assertBlacklistAllowsDispatch } from '../src/customers/blacklist-dispatch-guard.util';
import { lockDuplicateReviewStore } from '../src/customers/duplicate-review-lock.util';
import { NotificationsService } from '../src/notifications/notifications.service';
import { StoreAccessService } from '../src/access/store-access.service';
import { PermissionGuard } from '../src/access/permission.guard';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { PrismaService } from '../src/prisma/prisma.service';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../src/common/validation-pipe.options';

const url = process.env.CUSTOMERS_TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;
postgres('Blacklist Protection and customer export with PostgreSQL', () => {
  let db: PrismaClient, pool: Pool, app: INestApplication, server: Server;
  let owner: string, store: string, customer: string, manual: string;
  let shopify: string;
  let actor: string | null = null;
  let risk: CustomerRiskService, protection: BlacklistProtectionService;
  const users: string[] = [];
  const notifications = {
    raise: jest.fn().mockResolvedValue({ id: 'local-only' }),
    resolve: jest.fn().mockResolvedValue(1),
  };

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) ||
      !/(?:test|_ci$)/.test(parsed.pathname)
    )
      throw new Error('Dedicated local Customers test database required');
    pool = new Pool({ connectionString: url, max: 20 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    const prisma = db as PrismaService;
    const access = new StoreAccessService(prisma);
    const notify = notifications as unknown as NotificationsService;
    const duplicates = new DuplicateOrdersService(prisma, notify);
    protection = new BlacklistProtectionService(prisma, notify);
    risk = new CustomerRiskService(
      prisma,
      access,
      notify,
      duplicates,
      protection,
    );
    const customers = new CustomersService(prisma, risk, protection);
    const exporter = new CustomerExportService(prisma, risk);
    const module = await Test.createTestingModule({
      controllers: [DuplicateOrdersController, CustomersController],
      providers: [
        PermissionGuard,
        { provide: StoreAccessService, useValue: access },
        { provide: CustomersService, useValue: customers },
        { provide: CustomerRiskService, useValue: risk },
        { provide: DuplicateOrdersService, useValue: duplicates },
        { provide: BlacklistProtectionService, useValue: protection },
        { provide: CustomerExportService, useValue: exporter },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(ctx: ExecutionContext) {
          ctx.switchToHttp().getRequest<{ user: { userId: string } }>().user = {
            userId: actor ?? owner,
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

  beforeEach(async () => {
    owner = (
      await db.user.create({
        data: { phone: `blacklist-owner-${randomUUID()}` },
      })
    ).id;
    users.push(owner);
    store = (
      await db.store.create({
        data: {
          userId: owner,
          ownerName: 'QA',
          businessName: 'Blacklist regressions',
          address: 'Test',
          city: 'Test',
          country: 'Morocco',
        },
      })
    ).id;
    await db.user.update({
      where: { id: owner },
      data: { activeStoreId: store },
    });
    customer = (
      await db.customer.create({
        data: { storeId: store, phone: '+212600000401', name: 'QA' },
      })
    ).id;
    manual = (
      await db.ecommerceConnection.create({
        data: { storeId: store, platform: 'MANUAL', externalAccountId: store },
      })
    ).id;
    shopify = (
      await db.ecommerceConnection.create({
        data: {
          storeId: store,
          platform: EcommercePlatform.SHOPIFY,
          externalAccountId: `qa-${randomUUID()}`,
        },
      })
    ).id;
    actor = null;
    notifications.raise.mockClear();
    notifications.resolve.mockClear();
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.user.deleteMany({ where: { id: { in: users } } });
      await db.$disconnect();
    }
    await pool?.end();
  });

  async function order(
    extra: { connectionId?: string; processedAt?: Date; name?: string } = {},
  ) {
    return db.ecommerceOrder.create({
      data: {
        connectionId: extra.connectionId ?? manual,
        customerId: customer,
        externalOrderId: randomUUID(),
        orderName: extra.name ?? '#QA',
        status: 'OPEN',
        financialStatus: 'PENDING',
        currency: 'MAD',
        itemCount: 1,
        grossSales: '100',
        discounts: '0',
        refunds: '0',
        netSales: '100',
        shipping: '0',
        tax: '0',
        totalCollected: '100',
        providerCreatedAt: extra.processedAt ?? new Date(),
        providerUpdatedAt: new Date(),
        processedAt: extra.processedAt ?? new Date(),
        lines: {
          create: {
            externalLineId: randomUUID(),
            name: 'Synthetic product',
            quantity: 1,
            unitPrice: '100',
            totalPrice: '100',
            currency: 'MAD',
          },
        },
      },
    });
  }

  async function protect(mode: 'AUTO_CANCEL' | 'ASK_FIRST' | 'WARN_ONLY') {
    await request(server)
      .put('/customers/blacklist/settings')
      .send({ protectionEnabled: true, protectionMode: mode })
      .expect(200);
  }

  async function blacklist() {
    await db.customer.update({
      where: { id: customer },
      data: { isBlacklisted: true, blacklistedAt: new Date() },
    });
  }

  function intake(orderId: string) {
    return risk.recordNewOrder({
      storeId: store,
      customerId: customer,
      isBlacklisted: true,
      orderId,
      occurredAt: new Date(),
    });
  }

  /** The dispatch transaction's blacklist step, as EcommerceService runs it. */
  function dispatchClaim(orderId: string) {
    return db.$transaction(async (tx) => {
      await lockDuplicateReviewStore(tx, store);
      await assertBlacklistAllowsDispatch(tx, orderId);
      await tx.ecommerceOrderDispatch.create({
        data: {
          orderId,
          provider: 'SENDIT',
          merchantTracking: `ORD-${orderId.slice(0, 8)}`,
          status: 'PENDING',
        },
      });
    });
  }

  it('settings default to off and validate the new fields', async () => {
    const res = await request(server)
      .get('/customers/blacklist/settings')
      .expect(200);
    expect(res.body).toMatchObject({
      protectionEnabled: false,
      protectionMode: 'ASK_FIRST',
    });
    for (const body of [
      { protectionEnabled: null },
      { protectionEnabled: 'yes' },
      { protectionMode: 'NUKE' },
      { protectionMode: null },
    ])
      await request(server)
        .put('/customers/blacklist/settings')
        .send(body)
        .expect(400);
  });

  it('protection off keeps today: flagged WARNED with the warning event', async () => {
    await blacklist();
    const o = await order();
    await intake(o.id);
    const flag = await db.blacklistedOrder.findUniqueOrThrow({
      where: { orderId: o.id },
    });
    expect(flag.status).toBe('WARNED');
    const types = (
      await db.ecommerceOrderEvent.findMany({ where: { orderId: o.id } })
    ).map((e) => e.type);
    expect(types).toEqual(['CUSTOMER_BLACKLISTED_WARNING']);
    await expect(dispatchClaim(o.id)).resolves.toBeUndefined();
  });

  it('the same order arriving twice at once is flagged, held and alerted once', async () => {
    await protect('ASK_FIRST');
    await blacklist();
    const o = await order();
    await Promise.all([
      intake(o.id),
      intake(o.id),
      protection.flagNewOrder({
        storeId: store,
        customerId: customer,
        orderId: o.id,
      }),
    ]);
    expect(await db.blacklistedOrder.count({ where: { orderId: o.id } })).toBe(
      1,
    );
    const events = await db.ecommerceOrderEvent.findMany({
      where: { orderId: o.id },
    });
    expect(events.map((e) => e.type)).toEqual(['BLACKLIST_ORDER_HELD']);
    expect(notifications.raise).toHaveBeenCalledTimes(1);
    await expect(dispatchClaim(o.id)).rejects.toMatchObject({
      response: { reason: 'BLACKLISTED_ORDER_PENDING' },
    });
  });

  it('Send anyway and Cancel at the same time: exactly one wins, state and audit agree', async () => {
    await protect('ASK_FIRST');
    await blacklist();
    for (let round = 0; round < 5; round++) {
      const o = await order({ connectionId: round % 2 ? shopify : manual });
      await intake(o.id);
      const path = `/customers/blacklist/orders/${o.id}/decision`;
      const [send, cancel] = await Promise.all([
        request(server).post(path).send({ action: 'SEND_ANYWAY' }),
        request(server).post(path).send({ action: 'CANCEL' }),
      ]);
      expect([send.status, cancel.status].sort()).toEqual([200, 409]);
      const winner = send.status === 200 ? 'SENT_ANYWAY' : 'CANCELLED';
      const flag = await db.blacklistedOrder.findUniqueOrThrow({
        where: { orderId: o.id },
      });
      expect(flag).toMatchObject({ status: winner, decidedByUserId: owner });
      const decision = await db.ecommerceOrderEvent.findMany({
        where: {
          orderId: o.id,
          providerEventId: `system-blacklist-decision-${o.id}`,
        },
      });
      expect(decision).toHaveLength(1);
      expect(decision[0].type).toBe(
        winner === 'CANCELLED'
          ? 'BLACKLIST_ORDER_CANCELLED'
          : 'BLACKLIST_ORDER_SENT_ANYWAY',
      );
      const stored = await db.ecommerceOrder.findUniqueOrThrow({
        where: { id: o.id },
      });
      // Manual orders are cancelled; platform orders stay open on the platform.
      expect(stored.status).toBe(
        winner === 'CANCELLED' && round % 2 === 0 ? 'CANCELLED' : 'OPEN',
      );
      // An exact retry of the winning action returns the same result.
      const retry = await request(server)
        .post(path)
        .send({ action: winner === 'CANCELLED' ? 'CANCEL' : 'SEND_ANYWAY' })
        .expect(200);
      expect(retry.body).toMatchObject({
        status: winner,
        canDecide: false,
        platformCancelRequired: winner === 'CANCELLED' && round % 2 === 1,
      });
    }
  });

  it('Cancel shipment racing a dispatch never ships a cancelled order', async () => {
    await protect('WARN_ONLY');
    await blacklist();
    for (let round = 0; round < 5; round++) {
      const o = await order();
      await intake(o.id);
      const [cancel, dispatch] = await Promise.allSettled([
        request(server)
          .post(`/customers/blacklist/orders/${o.id}/decision`)
          .send({ action: 'CANCEL' }),
        dispatchClaim(o.id),
      ]);
      const cancelled =
        cancel.status === 'fulfilled' && cancel.value.status === 200;
      const shipped = dispatch.status === 'fulfilled';
      expect(cancelled !== shipped).toBe(true);
      const dispatches = await db.ecommerceOrderDispatch.count({
        where: { orderId: o.id },
      });
      expect(dispatches).toBe(shipped ? 1 : 0);
    }
  });

  it('Cancel shipment also needs orders.cancel; Send anyway does not', async () => {
    await protect('ASK_FIRST');
    await blacklist();
    const staff = (
      await db.user.create({
        data: { phone: `blacklist-staff-${randomUUID()}` },
      })
    ).id;
    users.push(staff);
    const member = await db.staffMember.create({
      data: {
        name: 'Synthetic staff',
        userId: staff,
        storeId: store,
        permissionOverrides: ['customers.blacklist'],
      },
    });
    const [first, second] = [await order(), await order()];
    await intake(first.id);
    await intake(second.id);
    actor = staff;
    const denied = await request(server)
      .post(`/customers/blacklist/orders/${first.id}/decision`)
      .send({ action: 'CANCEL' })
      .expect(403);
    expect(denied.body).toMatchObject({
      reason: 'PERMISSION_DENIED',
      missingPermissions: ['orders.cancel'],
    });
    expect(
      await db.blacklistedOrder.findUniqueOrThrow({
        where: { orderId: first.id },
      }),
    ).toMatchObject({ status: 'PENDING' });
    await request(server)
      .post(`/customers/blacklist/orders/${first.id}/decision`)
      .send({ action: 'SEND_ANYWAY' })
      .expect(200);

    await db.staffMember.update({
      where: { id: member.id },
      data: { permissionOverrides: ['customers.blacklist', 'orders.cancel'] },
    });
    await request(server)
      .post(`/customers/blacklist/orders/${second.id}/decision`)
      .send({ action: 'CANCEL' })
      .expect(200);

    await db.staffMember.update({
      where: { id: member.id },
      data: { permissionOverrides: ['orders.cancel'] },
    });
    await request(server)
      .post(`/customers/blacklist/orders/${second.id}/decision`)
      .send({ action: 'CANCEL' })
      .expect(403);
  });

  it('auto-cancel cancels a manual order and it never counts as a customer cancellation', async () => {
    await protect('AUTO_CANCEL');
    await blacklist();
    const o = await order();
    await intake(o.id);
    const stored = await db.ecommerceOrder.findUniqueOrThrow({
      where: { id: o.id },
    });
    expect(stored.status).toBe('CANCELLED');
    expect(
      await db.blacklistedOrder.findUniqueOrThrow({ where: { orderId: o.id } }),
    ).toMatchObject({ status: 'CANCELLED', automatic: true });
    await expect(
      risk.recordCancellation(store, customer, o.id),
    ).resolves.toBeNull();
    expect(
      (await db.customer.findUniqueOrThrow({ where: { id: customer } }))
        .cancellationsCount,
    ).toBe(0);
    await request(server)
      .post(`/customers/blacklist/orders/${o.id}/decision`)
      .send({ action: 'SEND_ANYWAY' })
      .expect(409);
  });

  it('add by local phone reuses the customer and holds their open orders', async () => {
    await protect('AUTO_CANCEL');
    const open = await order();
    const shipped = await order();
    await db.ecommerceOrderDispatch.create({
      data: {
        orderId: shipped.id,
        provider: 'SENDIT',
        merchantTracking: 'ORD-QA',
        status: 'DISPATCHED',
      },
    });
    const res = await request(server)
      .post('/customers/blacklist')
      .send({ phone: '0600000401', name: 'Ignored for existing' })
      .expect(201);
    expect(res.body).toMatchObject({
      id: customer,
      name: 'QA',
      isBlacklisted: true,
    });
    const flags = await db.blacklistedOrder.findMany({
      where: { storeId: store },
    });
    // Held for a decision (never auto-cancelled), the shipped one left alone.
    expect(flags.map((f) => [f.orderId, f.status])).toEqual([
      [open.id, 'PENDING'],
    ]);
    // Adding again is a no-op.
    await request(server)
      .post('/customers/blacklist')
      .send({ phone: '+212 600-000-401' })
      .expect(201);
    expect(await db.blacklistedOrder.count({ where: { storeId: store } })).toBe(
      1,
    );
  });

  it('add by phone creates an unknown customer and rejects invalid numbers', async () => {
    const res = await request(server)
      .post('/customers/blacklist')
      .send({ phone: '0700000402', reason: 'Fraud report' })
      .expect(201);
    expect(res.body).toMatchObject({
      phone: '+212700000402',
      isBlacklisted: true,
      blacklistReason: 'Fraud report',
      totalOrders: 0,
    });
    for (const phone of ['', 'not-a-phone', '12', null])
      await request(server)
        .post('/customers/blacklist')
        .send({ phone })
        .expect(400);
  });

  it('crossing a risk limit flags the customer’s open orders', async () => {
    await protect('ASK_FIRST');
    await request(server)
      .put('/customers/blacklist/settings')
      .send({ refusalsLimit: 1 })
      .expect(200);
    const o = await order();
    await risk.incrementRiskCounter(store, customer, 'REFUSALS');
    expect(
      await db.blacklistedOrder.findUniqueOrThrow({ where: { orderId: o.id } }),
    ).toMatchObject({ status: 'PENDING' });
  });

  it('dispatch backstop flags an order intake missed', async () => {
    await protect('ASK_FIRST');
    await blacklist();
    const o = await order();
    await risk.ensureBlacklistFlag(store, o.id);
    await risk.ensureBlacklistFlag(store, o.id);
    expect(await db.blacklistedOrder.count({ where: { orderId: o.id } })).toBe(
      1,
    );
    await expect(dispatchClaim(o.id)).rejects.toMatchObject({
      response: { reason: 'BLACKLISTED_ORDER_PENDING' },
    });
  });

  it('Blacklisted Orders list filters by local date, status and search with tab counts', async () => {
    await protect('ASK_FIRST');
    await blacklist();
    // Asia/Dubai is UTC+4 all year: 21:00 UTC on Dec 1 is Dec 2 locally.
    const lateUtc = await order({
      processedAt: new Date('2026-12-01T21:00:00Z'),
      name: '#LATE',
    });
    const inDay = await order({
      processedAt: new Date('2026-12-02T10:00:00Z'),
      name: '#INDAY',
    });
    const before = await order({
      processedAt: new Date('2026-12-01T19:00:00Z'),
      name: '#BEFORE',
    });
    for (const o of [lateUtc, inDay, before]) await intake(o.id);
    await request(server)
      .post(`/customers/blacklist/orders/${inDay.id}/decision`)
      .send({ action: 'SEND_ANYWAY' })
      .expect(200);

    const day = {
      from: '2026-12-02',
      to: '2026-12-02',
      timezone: 'Asia/Dubai',
    };
    const all = await request(server)
      .get('/customers/blacklist/orders')
      .query(day)
      .expect(200);
    const body = all.body as BlacklistedOrdersResponseDto;
    expect(body.counts).toEqual({
      all: 2,
      pending: 1,
      sentAnyway: 1,
      cancelled: 0,
      warned: 0,
    });
    expect(body.orders.map((o) => o.orderId)).toEqual([
      inDay.id,
      lateUtc.id,
    ]);
    expect(body.orders[0]).toMatchObject({
      totalCollected: '100.00',
      customer: { id: customer, phone: '+212600000401', isBlacklisted: true },
      lines: [{ name: 'Synthetic product', unitPrice: '100.00' }],
    });

    const pending = await request(server)
      .get('/customers/blacklist/orders')
      .query({ ...day, status: 'PENDING' })
      .expect(200);
    expect(pending.body).toMatchObject({ total: 1, counts: { all: 2 } });

    const searched = await request(server)
      .get('/customers/blacklist/orders')
      .query({ search: '0600000401' })
      .expect(200);
    expect((searched.body as BlacklistedOrdersResponseDto).counts.all).toBe(3);

    const screen = await request(server)
      .get('/customers/blacklist')
      .expect(200);
    expect(screen.body).toMatchObject({
      totalBlacklisted: 1,
      blacklistedOrdersCount: 3,
      pendingOrdersCount: 2,
      protectionEnabled: true,
    });

    for (const query of [
      { from: '2026-12-03', to: '2026-12-02' },
      { from: '2026-02-30' },
      { timezone: 'Not/AZone' },
      { status: 'NOPE' },
      { page: '0' },
    ])
      await request(server)
        .get('/customers/blacklist/orders')
        .query(query)
        .expect(400);
    await request(server)
      .get(`/customers/blacklist/orders/${randomUUID()}`)
      .expect(404);
  });

  it('streams the customer list as CSV with the list’s search', async () => {
    const rows = Array.from({ length: 1203 }, (_, i) => ({
      storeId: store,
      phone: `+2126${String(10000000 + i).padStart(8, '0')}`,
      name: i === 0 ? '=cmd|calc' : `Synthetic ${i}`,
      address: i === 1 ? 'Line, with "quotes"' : null,
    }));
    await db.customer.createMany({ data: rows });
    const res = await request(server)
      .get('/customers/export')
      .buffer(true)
      .parse((r, cb) => {
        let body = '';
        r.setEncoding('utf8');
        r.on('data', (c: string) => (body += c));
        r.on('end', () => cb(null, body));
      })
      .expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(
      /attachment; filename="zomaal-customers-\d{4}-\d{2}-\d{2}\.csv"/,
    );
    const csv = res.body as string;
    const lines = csv.split('\r\n').filter(Boolean);
    expect(lines[0]).toMatch(/^\uFEFFPhone,Name,Address,City,Total orders/);
    // Every customer once: 1203 synthetic + the fixture customer.
    expect(lines).toHaveLength(1 + 1204);
    expect(new Set(lines.slice(1).map((l) => l.split(',')[0])).size).toBe(1204);
    expect(csv).toContain(`'=cmd|calc`);
    expect(csv).toContain('"Line, with ""quotes"""');

    const filtered = await request(server)
      .get('/customers/export')
      .query({ search: '0600000401' })
      .buffer(true)
      .parse((r, cb) => {
        let body = '';
        r.setEncoding('utf8');
        r.on('data', (c: string) => (body += c));
        r.on('end', () => cb(null, body));
      })
      .expect(200);
    expect(
      (filtered.body as string).split('\r\n').filter(Boolean),
    ).toHaveLength(2);
  });
});
