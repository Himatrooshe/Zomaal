import { Prisma } from '@prisma/client';
import { NotificationEvaluatorService } from './notification-evaluator.service';

const STORE = { id: 'store-1', userId: 'owner-1', baseCurrency: 'MAD' };
const NOW = new Date('2026-10-05T12:00:00.000Z');

function build() {
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    store: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
    },
    staffSalaryPayment: { findMany: jest.fn().mockResolvedValue([]) },
    ecommerceConnection: { findMany: jest.fn().mockResolvedValue([]) },
    user: { findUnique: jest.fn().mockResolvedValue(null) },
    subscription: { findUnique: jest.fn().mockResolvedValue(null) },
  };
  const notifications = {
    reconcile: jest.fn().mockResolvedValue({ raised: 0, resolved: 0 }),
  };
  const currency = {
    convertOrNull: jest.fn(
      async (amount: Prisma.Decimal | string, from: string, to: string) =>
        from === to
          ? new Prisma.Decimal(amount)
          : new Prisma.Decimal(amount).times(10),
    ),
  };
  const service = new NotificationEvaluatorService(
    prisma as never,
    notifications as never,
    currency as never,
  );
  return { service, prisma, notifications, currency };
}

function salesRows(current: string, previous: string, previousOrders = 10) {
  return [
    {
      window: 'current',
      currency: 'MAD',
      orderCount: 3,
      netSales: new Prisma.Decimal(current),
    },
    {
      window: 'previous',
      currency: 'MAD',
      orderCount: previousOrders,
      netSales: new Prisma.Decimal(previous),
    },
  ];
}

describe('NotificationEvaluatorService', () => {
  describe('stockAlerts', () => {
    it('splits low and out-of-stock variants with per-variant dedupe keys', async () => {
      const { service, prisma } = build();
      prisma.$queryRaw.mockResolvedValueOnce([
        {
          variantId: 'v-1',
          variantTitle: 'Default',
          isDefault: true,
          productId: 'p-1',
          productName: 'Product A',
          threshold: 5,
          available: 3,
        },
        {
          variantId: 'v-2',
          variantTitle: 'Red / L',
          isDefault: false,
          productId: 'p-2',
          productName: 'Product B',
          threshold: 5,
          available: 0,
        },
        {
          variantId: 'v-3',
          variantTitle: 'Default',
          isDefault: true,
          productId: 'p-3',
          productName: 'Product C',
          threshold: 5,
          available: -2,
        },
      ]);

      const { low, out } = await service.stockAlerts('store-1');

      expect(low).toEqual([
        expect.objectContaining({
          type: 'LOW_STOCK',
          title: 'Product A is running low',
          message: '3 items left',
          entityType: 'WAREHOUSE_VARIANT',
          entityId: 'v-1',
          dedupeKey: 'LOW_STOCK:v-1',
          metadata: { productId: 'p-1', available: 3, threshold: 5 },
        }),
      ]);
      expect(out.map((o) => o.dedupeKey)).toEqual([
        'OUT_OF_STOCK:v-2',
        'OUT_OF_STOCK:v-3',
      ]);
      expect(out[0].title).toBe('Product B — Red / L is out of stock');
    });

    it('uses singular wording for one item', async () => {
      const { service, prisma } = build();
      prisma.$queryRaw.mockResolvedValueOnce([
        {
          variantId: 'v-1',
          variantTitle: 'Default',
          isDefault: true,
          productId: 'p-1',
          productName: 'Product A',
          threshold: 5,
          available: 1,
        },
      ]);

      const { low } = await service.stockAlerts('store-1');

      expect(low[0].message).toBe('1 item left');
    });
    it('alerts on packaging at or below its minimum level', async () => {
      const { service, prisma } = build();
      prisma.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([
        {
          id: 'pk-1',
          name: 'Medium box',
          unit: 'PIECES',
          minimumLevel: 10,
          available: 4,
        },
        {
          id: 'pk-2',
          name: 'Tape',
          unit: 'ROLLS',
          minimumLevel: 2,
          available: 1,
        },
        {
          id: 'pk-3',
          name: 'Bubble wrap',
          unit: 'METERS',
          minimumLevel: 0,
          available: 0,
        },
      ]);

      const { low, out } = await service.stockAlerts('store-1');

      expect(low).toEqual([
        expect.objectContaining({
          type: 'LOW_STOCK',
          title: 'Medium box is running low',
          message: '4 pieces left',
          entityType: 'PACKAGING_MATERIAL',
          entityId: 'pk-1',
          dedupeKey: 'LOW_STOCK:PACKAGING:pk-1',
          metadata: { available: 4, minimumLevel: 10, unit: 'PIECES' },
        }),
        expect.objectContaining({ message: '1 roll left' }),
      ]);
      expect(out).toEqual([
        expect.objectContaining({
          type: 'OUT_OF_STOCK',
          title: 'Bubble wrap is out of stock',
          dedupeKey: 'OUT_OF_STOCK:PACKAGING:pk-3',
        }),
      ]);
      const calls = prisma.$queryRaw.mock.calls as [Prisma.Sql][];
      const packagingSql = calls[1][0].sql;
      expect(packagingSql).toContain('"lowStockAlert" = true');
      expect(packagingSql).toContain('"isActive" = true');
    });
  });

  describe('salaryAlerts', () => {
    it('queries PENDING payments due before today (UTC) and keys by payment', async () => {
      const { service, prisma } = build();
      prisma.staffSalaryPayment.findMany.mockResolvedValue([
        {
          id: 'pay-1',
          amount: new Prisma.Decimal('3000'),
          paymentDate: new Date('2026-10-01T00:00:00.000Z'),
          staffMember: { id: 'staff-1', name: 'Staff One' },
        },
      ]);

      const alerts = await service.salaryAlerts('store-1', NOW);

      expect(prisma.staffSalaryPayment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: 'PENDING',
            paymentDate: { lt: new Date('2026-10-05T00:00:00.000Z') },
            staffMember: { storeId: 'store-1' },
          },
        }),
      );
      expect(alerts).toEqual([
        expect.objectContaining({
          type: 'SALARY_OVERDUE',
          title: 'Salary overdue for Staff One',
          entityId: 'pay-1',
          dedupeKey: 'SALARY_OVERDUE:pay-1',
          metadata: expect.objectContaining({ amount: '3000.00' }),
        }),
      ]);
    });
  });

  describe('salesDropAlerts', () => {
    it('alerts at a 30%+ drop vs the previous 7 days', async () => {
      const { service, prisma } = build();
      prisma.$queryRaw.mockResolvedValue(salesRows('650', '1000'));

      const alerts = await service.salesDropAlerts(STORE, NOW);

      expect(alerts).toEqual([
        expect.objectContaining({
          type: 'SALES_DROP',
          message: 'Sales are down 35% vs last week.',
          dedupeKey: 'SALES_DROP',
          metadata: {
            currency: 'MAD',
            currentNetSales: '650.00',
            previousNetSales: '1000.00',
            changePercent: '-35.0',
          },
        }),
      ]);
    });

    it('does not alert for a drop under 30%', async () => {
      const { service, prisma } = build();
      prisma.$queryRaw.mockResolvedValue(salesRows('710', '1000'));

      await expect(service.salesDropAlerts(STORE, NOW)).resolves.toEqual([]);
    });

    it('does not alert when last week had too few orders to compare', async () => {
      const { service, prisma } = build();
      prisma.$queryRaw.mockResolvedValue(salesRows('0', '1000', 4));

      await expect(service.salesDropAlerts(STORE, NOW)).resolves.toEqual([]);
    });

    it('does not alert with no previous sales', async () => {
      const { service, prisma } = build();
      prisma.$queryRaw.mockResolvedValue([]);

      await expect(service.salesDropAlerts(STORE, NOW)).resolves.toEqual([]);
    });

    it('converts other currencies to the store base currency before comparing', async () => {
      const { service, prisma, currency } = build();
      prisma.$queryRaw.mockResolvedValue([
        {
          window: 'current',
          currency: 'MAD',
          orderCount: 3,
          netSales: new Prisma.Decimal('500'),
        },
        {
          window: 'previous',
          currency: 'USD',
          orderCount: 10,
          netSales: new Prisma.Decimal('100'),
        },
      ]);

      const alerts = await service.salesDropAlerts(STORE, NOW);

      expect(currency.convertOrNull).toHaveBeenCalledWith(
        expect.anything(),
        'USD',
        'MAD',
      );
      expect(alerts[0].metadata).toEqual(
        expect.objectContaining({
          previousNetSales: '1000.00',
          changePercent: '-50.0',
        }),
      );
    });
  });

  describe('platformAlerts', () => {
    it('flags non-active connections as disconnected and active ones with errors as sync failures', async () => {
      const { service, prisma } = build();
      prisma.ecommerceConnection.findMany.mockResolvedValue([
        {
          id: 'c-1',
          platform: 'SHOPIFY',
          displayName: null,
          status: 'REAUTHORIZATION_REQUIRED',
          lastSyncError: null,
        },
        {
          id: 'c-2',
          platform: 'YOUCAN',
          displayName: null,
          status: 'ACTIVE',
          lastSyncError: 'timeout',
        },
        {
          id: 'c-3',
          platform: 'LIGHTFUNNELS',
          displayName: null,
          status: 'ACTIVE',
          lastSyncError: null,
        },
      ]);

      const [[, disconnected], [, failed]] =
        await service.platformAlerts('store-1');

      expect(disconnected).toEqual([
        expect.objectContaining({
          title: 'Shopify is disconnected',
          dedupeKey: 'PLATFORM_DISCONNECTED:c-1',
        }),
      ]);
      expect(failed).toEqual([
        expect.objectContaining({
          title: 'YouCan sync failed',
          dedupeKey: 'PLATFORM_SYNC_FAILED:c-2',
        }),
      ]);
      // Raw provider errors can carry internal details; never shown to users.
      expect(JSON.stringify(failed)).not.toContain('timeout');
    });
  });

  describe('courierAlerts', () => {
    it('alerts per courier with a stored sync error', async () => {
      const { service, prisma } = build();
      prisma.store.findUnique.mockResolvedValue({
        quickLivraisonConnection: { lastSyncError: 'HTTP 500' },
        forceLogConnection: { lastSyncError: null },
        ozoneExpressConnection: null,
        ameexConnection: { lastSyncError: 'bad key' },
        olivraisonConnection: null,
        cathedisConnection: { lastSyncError: 'login refused' },
        digylogConnection: { lastSyncError: '1 order(s) failed' },
      });

      const alerts = await service.courierAlerts(STORE);

      expect(alerts.map((a) => a.dedupeKey)).toEqual([
        'COURIER_SYNC_FAILED:QUICKLIVRAISON',
        'COURIER_SYNC_FAILED:AMEEX',
        'COURIER_SYNC_FAILED:CATHEDIS',
        'COURIER_SYNC_FAILED:DIGYLOG',
      ]);
      expect(prisma.store.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: STORE.id } }),
      );
    });
  });

  describe('runAll', () => {
    it('reconciles every type for every active store, paging by cursor', async () => {
      const { service, prisma, notifications } = build();
      prisma.store.findMany
        .mockResolvedValueOnce([STORE])
        .mockResolvedValueOnce([]);
      notifications.reconcile.mockResolvedValue({ raised: 1, resolved: 0 });

      const summary = await service.runAll(NOW);

      const types = notifications.reconcile.mock.calls.map((c) => c[1]);
      expect(types.sort()).toEqual(
        [
          'COURIER_SYNC_FAILED',
          'LOW_STOCK',
          'OUT_OF_STOCK',
          'PLATFORM_DISCONNECTED',
          'PLATFORM_SYNC_FAILED',
          'SALARY_OVERDUE',
          'SALES_DROP',
          'TRIAL_ENDING',
          'SUBSCRIPTION_ENDING',
          'SUBSCRIPTION_EXPIRED',
        ].sort(),
      );
      expect(prisma.store.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({ skip: 1, cursor: { id: 'store-1' } }),
      );
      expect(summary).toEqual({
        stores: 1,
        failedStores: 0,
        raised: 10,
        resolved: 0,
      });
    });

    it('keeps going when one store fails', async () => {
      const { service, prisma } = build();
      prisma.store.findMany
        .mockResolvedValueOnce([STORE, { ...STORE, id: 'store-2' }])
        .mockResolvedValueOnce([]);
      prisma.$queryRaw.mockRejectedValueOnce(new Error('boom'));

      const summary = await service.runAll(NOW);

      expect(summary.stores).toBe(2);
      expect(summary.failedStores).toBe(1);
    });
  });

  describe('billingAlerts', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const desired = async (sub: unknown) => {
      const { service, prisma } = build();
      prisma.subscription.findUnique.mockResolvedValue(sub);
      const batches = await service.billingAlerts(STORE, NOW);
      return Object.fromEntries(batches);
    };

    it('warns when the trial ends within 3 days, keyed by end date', async () => {
      const ends = new Date(NOW.getTime() + 2 * DAY);
      const out = await desired({
        planId: null,
        accessEndsAt: ends,
        cancelAtPeriodEnd: false,
        plan: null,
      });

      expect(out.TRIAL_ENDING).toHaveLength(1);
      expect(out.TRIAL_ENDING[0]).toMatchObject({
        title: 'Your free trial ends in 2 days',
        dedupeKey: `TRIAL_ENDING:${ends.toISOString().slice(0, 10)}`,
      });
      expect(out.SUBSCRIPTION_ENDING).toEqual([]);
      expect(out.SUBSCRIPTION_EXPIRED).toEqual([]);
    });

    it('says nothing early in the trial', async () => {
      const out = await desired({
        planId: null,
        accessEndsAt: new Date(NOW.getTime() + 6 * DAY),
        cancelAtPeriodEnd: false,
        plan: null,
      });
      expect(out.TRIAL_ENDING).toEqual([]);
    });

    it('warns before a paid period ends, mentioning cancellation', async () => {
      const out = await desired({
        planId: 'plan-1',
        accessEndsAt: new Date(NOW.getTime() + 1 * DAY),
        cancelAtPeriodEnd: true,
        plan: { name: 'Pro' },
      });
      expect(out.SUBSCRIPTION_ENDING[0]).toMatchObject({
        title: 'Your Pro plan ends in 1 day',
        message: 'Your subscription was cancelled and will not renew.',
      });
    });

    it('raises a critical alert once access has ended', async () => {
      const out = await desired({
        planId: null,
        accessEndsAt: new Date(NOW.getTime() - DAY),
        cancelAtPeriodEnd: false,
        plan: null,
      });
      expect(out.SUBSCRIPTION_EXPIRED[0].title).toBe(
        'Your free trial has ended',
      );
      expect(out.TRIAL_ENDING).toEqual([]);
    });

    it('resolves everything when there is no subscription row', async () => {
      const out = await desired(null);
      expect(out).toEqual({
        TRIAL_ENDING: [],
        SUBSCRIPTION_ENDING: [],
        SUBSCRIPTION_EXPIRED: [],
      });
    });
  });
});
