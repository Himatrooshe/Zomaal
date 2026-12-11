import { BadRequestException, NotFoundException } from '@nestjs/common';
import { CustomerRiskService } from './customer-risk.service';

const DEFAULT_SETTINGS = {
  storeId: 'store-1',
  returnsLimit: 0,
  cancellationsLimit: 0,
  refusalsLimit: 0,
  noAnswerLimit: 0,
  useCombinedLimit: false,
  combinedLimit: 0,
  warnOnNewOrder: true,
};

function build() {
  const tx = {
    store: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ country: 'Morocco' }),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    customer: {
      upsert: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      findFirst: jest.fn(),
    },
    blacklistSettings: {
      upsert: jest.fn().mockResolvedValue(DEFAULT_SETTINGS),
      update: jest.fn(),
    },
    ecommerceOrderEvent: {
      upsert: jest.fn(),
    },
    ecommerceOrder: {
      findUnique: jest.fn().mockResolvedValue({ orderName: '#1001' }),
    },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((fn: (db: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const notifications = { raise: jest.fn().mockResolvedValue({ id: 'n-1' }) };
  const duplicates = {
    checkNewOrder: jest.fn().mockResolvedValue(undefined),
    isCancelledDuplicate: jest.fn().mockResolvedValue(false),
  };
  const protection = {
    flagNewOrder: jest.fn().mockResolvedValue('WARNED'),
    flagOpenOrders: jest.fn().mockResolvedValue(0),
    ensureFlagged: jest.fn().mockResolvedValue(undefined),
    isCancelledBlacklistedOrder: jest.fn().mockResolvedValue(false),
  };
  const service = new CustomerRiskService(
    prisma as never,
    {
      require: jest.fn(),
      requireOwner: jest.fn(),
      requireStore: jest.fn(),
      touchLastActive: jest.fn(),
    } as never,
    notifications as never,
    duplicates as never,
    protection as never,
  );
  return { service, prisma, notifications, duplicates, protection };
}

describe('CustomerRiskService', () => {
  describe('upsertCustomer', () => {
    it('returns null without touching the database when there is no phone', async () => {
      const { service, prisma } = build();

      const result = await service.upsertCustomer({
        storeId: 'store-1',
        phone: null,
        name: 'Ahmed',
      });

      expect(result).toBeNull();
      expect(prisma.customer.upsert).not.toHaveBeenCalled();
    });

    it('returns null for a blank/whitespace-only phone', async () => {
      const { service, prisma } = build();

      const result = await service.upsertCustomer({
        storeId: 'store-1',
        phone: '   ',
      });

      expect(result).toBeNull();
      expect(prisma.customer.upsert).not.toHaveBeenCalled();
    });

    it('upserts by (storeId, phone) with trimmed values', async () => {
      const { service, prisma } = build();
      prisma.customer.upsert.mockResolvedValue({ id: 'customer-1' });

      await service.upsertCustomer({
        storeId: 'store-1',
        phone: ' +212612345678 ',
        name: ' Ahmed Alaoui ',
        address: ' 123 Rue Hassan II ',
        city: ' Casablanca ',
      });

      expect(prisma.customer.upsert).toHaveBeenCalledWith({
        where: {
          storeId_phone: { storeId: 'store-1', phone: '+212612345678' },
        },
        create: {
          storeId: 'store-1',
          phone: '+212612345678',
          name: 'Ahmed Alaoui',
          address: '123 Rue Hassan II',
          city: 'Casablanca',
        },
        update: {
          name: 'Ahmed Alaoui',
          address: '123 Rue Hassan II',
          city: 'Casablanca',
        },
      });
    });

    it('only updates fields that were actually supplied', async () => {
      const { service, prisma } = build();
      prisma.customer.upsert.mockResolvedValue({ id: 'customer-1' });

      await service.upsertCustomer({
        storeId: 'store-1',
        phone: '+212600000001',
      });

      const call = prisma.customer.upsert.mock.calls[0][0];
      expect(call.update).toEqual({});
    });
  });

  describe('incrementRiskCounter — auto-blacklist', () => {
    it('increments the right counter and does not blacklist while every limit is disabled', async () => {
      const { service, prisma } = build();
      prisma.customer.update.mockResolvedValueOnce({
        id: 'customer-1',
        isBlacklisted: false,
        returnsCount: 1,
        cancellationsCount: 0,
        refusalsCount: 0,
        noAnswerCount: 0,
      });

      const result = await service.incrementRiskCounter(
        'store-1',
        'customer-1',
        'RETURNS',
      );

      expect(prisma.customer.update).toHaveBeenNthCalledWith(1, {
        where: { id: 'customer-1' },
        data: { returnsCount: { increment: 1 } },
      });
      expect(result).toEqual({ isBlacklisted: false });
      expect(prisma.customer.update).toHaveBeenCalledTimes(1);
    });

    it('auto-blacklists once the crossed category reaches its configured limit', async () => {
      const { service, prisma } = build();
      prisma.customer.update
        .mockResolvedValueOnce({
          id: 'customer-1',
          isBlacklisted: false,
          returnsCount: 3,
          cancellationsCount: 0,
          refusalsCount: 0,
          noAnswerCount: 0,
        })
        .mockResolvedValueOnce({}); // the blacklisting update
      prisma.blacklistSettings.upsert.mockResolvedValue({
        ...DEFAULT_SETTINGS,
        returnsLimit: 3,
      });

      const result = await service.incrementRiskCounter(
        'store-1',
        'customer-1',
        'RETURNS',
      );

      expect(result).toEqual({ isBlacklisted: true });
      expect(prisma.customer.update).toHaveBeenNthCalledWith(2, {
        where: { id: 'customer-1' },
        data: {
          isBlacklisted: true,
          blacklistReason: '3 returns',
          blacklistedAt: expect.any(Date),
        },
      });
    });

    it('does not re-blacklist (or re-check thresholds) a customer already blacklisted', async () => {
      const { service, prisma } = build();
      prisma.customer.update.mockResolvedValueOnce({
        id: 'customer-1',
        isBlacklisted: true,
        returnsCount: 5,
        cancellationsCount: 0,
        refusalsCount: 0,
        noAnswerCount: 0,
      });

      const result = await service.incrementRiskCounter(
        'store-1',
        'customer-1',
        'RETURNS',
      );

      expect(result).toEqual({ isBlacklisted: true });
      expect(prisma.customer.update).toHaveBeenCalledTimes(1); // only the increment
      expect(prisma.blacklistSettings.upsert).not.toHaveBeenCalled();
    });

    it('respects combined mode over the individual category limits', async () => {
      const { service, prisma } = build();
      prisma.customer.update
        .mockResolvedValueOnce({
          id: 'customer-1',
          isBlacklisted: false,
          returnsCount: 1,
          cancellationsCount: 1,
          refusalsCount: 1,
          noAnswerCount: 0,
        })
        .mockResolvedValueOnce({});
      prisma.blacklistSettings.upsert.mockResolvedValue({
        ...DEFAULT_SETTINGS,
        returnsLimit: 100, // would not fire alone
        useCombinedLimit: true,
        combinedLimit: 3,
      });

      const result = await service.incrementRiskCounter(
        'store-1',
        'customer-1',
        'REFUSALS',
      );

      expect(result).toEqual({ isBlacklisted: true });
    });
  });

  describe('addToBlacklist / removeFromBlacklist', () => {
    it('throws NotFoundException for a customer outside the store', async () => {
      const { service, prisma } = build();
      prisma.customer.findFirst.mockResolvedValue(null);

      await expect(
        service.addToBlacklist('store-1', 'customer-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('uses the supplied reason when given', async () => {
      const { service, prisma } = build();
      prisma.customer.findFirst.mockResolvedValue({
        id: 'customer-1',
        returnsCount: 0,
        cancellationsCount: 0,
        refusalsCount: 0,
        noAnswerCount: 0,
      });
      prisma.customer.update.mockResolvedValue({});

      await service.addToBlacklist('store-1', 'customer-1', 'Manual flag');

      expect(prisma.customer.update).toHaveBeenCalledWith({
        where: { id: 'customer-1' },
        data: {
          isBlacklisted: true,
          blacklistReason: 'Manual flag',
          blacklistedAt: expect.any(Date),
        },
      });
    });

    it('auto-fills the reason from the risk breakdown when none is supplied', async () => {
      const { service, prisma } = build();
      prisma.customer.findFirst.mockResolvedValue({
        id: 'customer-1',
        returnsCount: 3,
        cancellationsCount: 1,
        refusalsCount: 0,
        noAnswerCount: 0,
      });
      prisma.customer.update.mockResolvedValue({});

      await service.addToBlacklist('store-1', 'customer-1');

      expect(prisma.customer.update).toHaveBeenCalledWith({
        where: { id: 'customer-1' },
        data: {
          isBlacklisted: true,
          blacklistReason: '3 returns, 1 cancellation',
          blacklistedAt: expect.any(Date),
        },
      });
    });

    it('resets every counter to zero — "monitored again from zero"', async () => {
      const { service, prisma } = build();
      prisma.customer.findFirst.mockResolvedValue({ id: 'customer-1' });
      prisma.customer.update.mockResolvedValue({});

      await service.removeFromBlacklist('store-1', 'customer-1');

      expect(prisma.customer.update).toHaveBeenCalledWith({
        where: { id: 'customer-1' },
        data: {
          isBlacklisted: false,
          blacklistReason: null,
          blacklistedAt: null,
          returnsCount: 0,
          cancellationsCount: 0,
          refusalsCount: 0,
          noAnswerCount: 0,
        },
      });
    });
  });

  describe('recordNewOrder', () => {
    it('increments totalOrders and skips the warning for a non-blacklisted customer', async () => {
      const { service, prisma } = build();

      await service.recordNewOrder({
        storeId: 'store-1',
        customerId: 'customer-1',
        isBlacklisted: false,
        orderId: 'order-1',
        occurredAt: new Date('2026-04-16T00:00:00.000Z'),
      });

      expect(prisma.customer.updateMany).toHaveBeenCalledWith({
        where: { id: 'customer-1' },
        data: { totalOrders: { increment: 1 } },
      });
      expect(prisma.ecommerceOrderEvent.upsert).not.toHaveBeenCalled();
    });

    it('writes the SYSTEM warning event for a blacklisted customer when warnOnNewOrder is on', async () => {
      const { service, prisma } = build();
      prisma.blacklistSettings.upsert.mockResolvedValue({
        ...DEFAULT_SETTINGS,
        warnOnNewOrder: true,
      });

      await service.recordNewOrder({
        storeId: 'store-1',
        customerId: 'customer-1',
        isBlacklisted: true,
        orderId: 'order-1',
        occurredAt: new Date('2026-04-16T00:00:00.000Z'),
      });

      expect(prisma.ecommerceOrderEvent.upsert).toHaveBeenCalledWith({
        where: {
          orderId_providerEventId: {
            orderId: 'order-1',
            providerEventId: 'system-blacklist-warning-order-1',
          },
        },
        create: expect.objectContaining({
          orderId: 'order-1',
          source: 'SYSTEM',
          type: 'CUSTOMER_BLACKLISTED_WARNING',
          synthetic: false,
        }),
        update: {},
      });
    });

    it('skips the warning for a blacklisted customer when warnOnNewOrder is off', async () => {
      const { service, prisma } = build();
      prisma.blacklistSettings.upsert.mockResolvedValue({
        ...DEFAULT_SETTINGS,
        warnOnNewOrder: false,
      });

      await service.recordNewOrder({
        storeId: 'store-1',
        customerId: 'customer-1',
        isBlacklisted: true,
        orderId: 'order-1',
        occurredAt: new Date('2026-04-16T00:00:00.000Z'),
      });

      expect(prisma.ecommerceOrderEvent.upsert).not.toHaveBeenCalled();
    });

    it('raises a deduplicated critical notification for a blacklisted customer order', async () => {
      const { service, notifications } = build();

      await service.recordNewOrder({
        storeId: 'store-1',
        customerId: 'customer-1',
        isBlacklisted: true,
        orderId: 'order-1',
        occurredAt: new Date('2026-04-16T00:00:00.000Z'),
      });

      expect(notifications.raise).toHaveBeenCalledWith(
        expect.objectContaining({
          storeId: 'store-1',
          type: 'BLACKLISTED_CUSTOMER_ORDER',
          entityType: 'ECOMMERCE_ORDER',
          entityId: 'order-1',
          dedupeKey: 'BLACKLISTED_CUSTOMER_ORDER:order-1',
        }),
      );
    });

    it('does not fail order ingestion when the notification cannot be written', async () => {
      const { service, notifications } = build();
      notifications.raise.mockRejectedValue(new Error('db down'));

      await expect(
        service.recordNewOrder({
          storeId: 'store-1',
          customerId: 'customer-1',
          isBlacklisted: true,
          orderId: 'order-1',
          occurredAt: new Date('2026-04-16T00:00:00.000Z'),
        }),
      ).resolves.toBeUndefined();
    });

    it('runs duplicate detection for the new order', async () => {
      const { service, duplicates } = build();

      await service.recordNewOrder({
        storeId: 'store-1',
        customerId: 'customer-1',
        isBlacklisted: false,
        orderId: 'order-1',
        occurredAt: new Date('2026-04-16T00:00:00.000Z'),
      });

      expect(duplicates.checkNewOrder).toHaveBeenCalledWith({
        storeId: 'store-1',
        customerId: 'customer-1',
        orderId: 'order-1',
      });
    });

    it('does not fail order ingestion when duplicate detection fails', async () => {
      const { service, duplicates } = build();
      duplicates.checkNewOrder.mockRejectedValue(new Error('db down'));

      await expect(
        service.recordNewOrder({
          storeId: 'store-1',
          customerId: 'customer-1',
          isBlacklisted: false,
          orderId: 'order-1',
          occurredAt: new Date('2026-04-16T00:00:00.000Z'),
        }),
      ).resolves.toBeUndefined();
    });

    it('raises no notification for a non-blacklisted customer', async () => {
      const { service, notifications } = build();

      await service.recordNewOrder({
        storeId: 'store-1',
        customerId: 'customer-1',
        isBlacklisted: false,
        orderId: 'order-1',
        occurredAt: new Date('2026-04-16T00:00:00.000Z'),
      });

      expect(notifications.raise).not.toHaveBeenCalled();
    });
  });

  describe('getSettings / updateSettings', () => {
    it('creates the default (auto-blacklist off) row on first read', async () => {
      const { service, prisma } = build();

      await service.getSettings('store-1');

      expect(prisma.blacklistSettings.upsert).toHaveBeenCalledWith({
        where: { storeId: 'store-1' },
        create: { storeId: 'store-1' },
        update: {},
      });
    });

    it('applies a partial update', async () => {
      const { service, prisma } = build();
      prisma.blacklistSettings.update.mockResolvedValue({});

      await service.updateSettings('store-1', { returnsLimit: 5 });

      expect(prisma.blacklistSettings.update).toHaveBeenCalledWith({
        where: { storeId: 'store-1' },
        data: { returnsLimit: 5 },
      });
    });
  });

  describe('recordCancellation', () => {
    it('counts a platform cancellation against the customer', async () => {
      const { service, prisma } = build();
      prisma.customer.update.mockResolvedValue({
        id: 'customer-1',
        isBlacklisted: false,
        returnsCount: 0,
        cancellationsCount: 1,
        refusalsCount: 0,
        noAnswerCount: 0,
      });

      await service.recordCancellation('store-1', 'customer-1', 'order-1');

      expect(prisma.customer.update).toHaveBeenCalledWith({
        where: { id: 'customer-1' },
        data: { cancellationsCount: { increment: 1 } },
      });
    });

    it('skips orders the merchant cancelled as duplicates', async () => {
      const { service, prisma, duplicates } = build();
      duplicates.isCancelledDuplicate.mockResolvedValue(true);

      await expect(
        service.recordCancellation('store-1', 'customer-1', 'order-1'),
      ).resolves.toBeNull();
      expect(prisma.customer.update).not.toHaveBeenCalled();
    });
  });

  describe('recordShipmentOutcome', () => {
    it('no-ops when the user has no store', async () => {
      const { prisma } = build();
      const serviceWithStore = new CustomerRiskService(
        prisma as never,
        {
          require: jest.fn(),
          requireOwner: jest.fn(),
          requireStore: jest
            .fn()
            .mockRejectedValue(new NotFoundException('Store not found')),
          touchLastActive: jest.fn(),
        } as never,
        { raise: jest.fn() } as never,
        { checkNewOrder: jest.fn() } as never,
        { flagOpenOrders: jest.fn().mockResolvedValue(0) } as never,
      );

      await serviceWithStore.recordShipmentOutcome({
        userId: 'user-1',
        phone: '+212600000001',
        outcome: 'REFUSALS',
      });

      expect(prisma.customer.upsert).not.toHaveBeenCalled();
    });

    it('resolves the store from userId, then upserts the customer and increments the counter', async () => {
      const { prisma } = build();
      const requireStore = jest.fn().mockResolvedValue({ id: 'store-1' });
      const serviceWithStore = new CustomerRiskService(
        prisma as never,
        {
          require: jest.fn(),
          requireOwner: jest.fn(),
          requireStore,
          touchLastActive: jest.fn(),
        } as never,
        { raise: jest.fn() } as never,
        { checkNewOrder: jest.fn() } as never,
        { flagOpenOrders: jest.fn().mockResolvedValue(0) } as never,
      );
      prisma.customer.upsert.mockResolvedValue({
        id: 'customer-1',
        isBlacklisted: false,
      });
      prisma.customer.update.mockResolvedValue({
        id: 'customer-1',
        isBlacklisted: false,
        returnsCount: 0,
        cancellationsCount: 0,
        refusalsCount: 0,
        noAnswerCount: 1,
      });

      await serviceWithStore.recordShipmentOutcome({
        userId: 'user-1',
        phone: '+212600000001',
        name: 'Sara',
        outcome: 'NO_ANSWER',
      });

      expect(requireStore).toHaveBeenCalledWith('user-1');
      expect(prisma.customer.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            storeId_phone: { storeId: 'store-1', phone: '+212600000001' },
          },
        }),
      );
      expect(prisma.customer.update).toHaveBeenCalledWith({
        where: { id: 'customer-1' },
        data: { noAnswerCount: { increment: 1 } },
      });
    });
  });

  describe('Blacklist Protection hooks', () => {
    const newOrder = {
      storeId: 'store-1',
      customerId: 'customer-1',
      isBlacklisted: true,
      orderId: 'order-1',
      occurredAt: new Date('2026-12-01T00:00:00Z'),
    };

    it.each(['PENDING', 'CANCELLED'])(
      'a %s order gets the protection alert instead of the warning',
      async (status) => {
        const { service, prisma, notifications, protection } = build();
        protection.flagNewOrder.mockResolvedValueOnce(status);
        await service.recordNewOrder(newOrder);
        expect(protection.flagNewOrder).toHaveBeenCalledWith({
          storeId: 'store-1',
          customerId: 'customer-1',
          orderId: 'order-1',
        });
        expect(prisma.ecommerceOrderEvent.upsert).not.toHaveBeenCalled();
        expect(notifications.raise).not.toHaveBeenCalled();
      },
    );

    it('a WARNED order keeps the existing warning event', async () => {
      const { service, prisma } = build();
      await service.recordNewOrder(newOrder);
      expect(prisma.ecommerceOrderEvent.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            type: 'CUSTOMER_BLACKLISTED_WARNING',
          }),
        }),
      );
    });

    it('a failed flag never fails intake and falls back to the warning', async () => {
      const { service, prisma, protection } = build();
      protection.flagNewOrder.mockRejectedValueOnce(new Error('db down'));
      await expect(service.recordNewOrder(newOrder)).resolves.toBeUndefined();
      expect(prisma.ecommerceOrderEvent.upsert).toHaveBeenCalled();
    });

    it('a customer who is not blacklisted is never flagged', async () => {
      const { service, protection } = build();
      await service.recordNewOrder({ ...newOrder, isBlacklisted: false });
      expect(protection.flagNewOrder).not.toHaveBeenCalled();
    });

    it('blacklisting a customer flags their open orders once', async () => {
      const { service, prisma, protection } = build();
      prisma.customer.findFirst.mockResolvedValueOnce({
        id: 'customer-1',
        isBlacklisted: false,
        returnsCount: 0,
        cancellationsCount: 0,
        refusalsCount: 0,
        noAnswerCount: 0,
      });
      await service.addToBlacklist('store-1', 'customer-1');
      expect(protection.flagOpenOrders).toHaveBeenCalledWith(
        'store-1',
        'customer-1',
      );

      prisma.customer.findFirst.mockResolvedValueOnce({
        id: 'customer-1',
        isBlacklisted: true,
        returnsCount: 0,
        cancellationsCount: 0,
        refusalsCount: 0,
        noAnswerCount: 0,
      });
      protection.flagOpenOrders.mockClear();
      await service.addToBlacklist('store-1', 'customer-1');
      expect(protection.flagOpenOrders).not.toHaveBeenCalled();
    });

    it('a blacklist-cancelled order never counts as a customer cancellation', async () => {
      const { service, prisma, protection } = build();
      protection.isCancelledBlacklistedOrder.mockResolvedValueOnce(true);
      await expect(
        service.recordCancellation('store-1', 'customer-1', 'order-1'),
      ).resolves.toBeNull();
      expect(prisma.customer.update).not.toHaveBeenCalled();
    });

    it.each(['abc', '12', '+0000'])(
      'add by phone rejects %j',
      async (phone) => {
        const { service } = build();
        await expect(
          service.addPhoneToBlacklist('store-1', { phone }),
        ).rejects.toBeInstanceOf(BadRequestException);
      },
    );
  });
});
