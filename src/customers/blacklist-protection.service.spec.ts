import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  BlacklistProtectionService,
  heldStatus,
  intakeStatus,
} from './blacklist-protection.service';

const SETTINGS = {
  id: 's-1',
  storeId: 'store-1',
  returnsLimit: 0,
  cancellationsLimit: 0,
  refusalsLimit: 0,
  noAnswerLimit: 0,
  useCombinedLimit: false,
  combinedLimit: 0,
  warnOnNewOrder: true,
  protectionEnabled: false,
  protectionMode: 'ASK_FIRST',
  createdAt: new Date(),
  updatedAt: new Date(),
} as const;

function order(extra: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    orderName: '#1001',
    status: 'OPEN',
    connection: { platform: 'MANUAL' },
    dispatch: null,
    blacklistFlag: null,
    ...extra,
  };
}

function build(settings: Record<string, unknown> = {}) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    ecommerceOrder: {
      findFirst: jest.fn().mockResolvedValue(order()),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    blacklistedOrder: {
      create: jest.fn().mockResolvedValue({}),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      count: jest.fn().mockResolvedValue(0),
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([]),
    },
    ecommerceOrderEvent: { upsert: jest.fn().mockResolvedValue({}) },
    blacklistSettings: {
      upsert: jest.fn().mockResolvedValue({ ...SETTINGS, ...settings }),
    },
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((fn: (db: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const notifications = {
    raise: jest.fn().mockResolvedValue({ id: 'n-1' }),
    resolve: jest.fn().mockResolvedValue(1),
  };
  const service = new BlacklistProtectionService(
    prisma as never,
    notifications as never,
  );
  return { service, prisma, tx, notifications };
}

const params = { storeId: 'store-1', customerId: 'c-1', orderId: 'order-1' };

describe('protection mode mapping', () => {
  it.each([
    [false, 'AUTO_CANCEL', 'WARNED', false],
    [true, 'AUTO_CANCEL', 'CANCELLED', true],
    [true, 'ASK_FIRST', 'PENDING', false],
    [true, 'WARN_ONLY', 'WARNED', false],
  ])(
    'intake: enabled=%s mode=%s -> %s',
    (protectionEnabled, protectionMode, status, automatic) => {
      expect(
        intakeStatus({
          ...SETTINGS,
          protectionEnabled,
          protectionMode,
        } as never),
      ).toEqual({ status, automatic });
    },
  );

  it.each([
    [false, 'ASK_FIRST', 'WARNED'],
    [true, 'AUTO_CANCEL', 'PENDING'],
    [true, 'ASK_FIRST', 'PENDING'],
    [true, 'WARN_ONLY', 'WARNED'],
  ])(
    'existing orders are held, never auto-cancelled: enabled=%s mode=%s -> %s',
    (protectionEnabled, protectionMode, status) => {
      expect(
        heldStatus({ ...SETTINGS, protectionEnabled, protectionMode } as never),
      ).toEqual({ status, automatic: false });
    },
  );
});

describe('BlacklistProtectionService.flagNewOrder', () => {
  it('protection off: flags WARNED, no hold event, no alert of its own', async () => {
    const { service, tx, notifications } = build();
    await expect(service.flagNewOrder(params)).resolves.toBe('WARNED');
    expect(tx.blacklistedOrder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: 'WARNED', automatic: false }),
    });
    expect(tx.ecommerceOrderEvent.upsert).not.toHaveBeenCalled();
    expect(notifications.raise).not.toHaveBeenCalled();
  });

  it('ask first: holds the order, writes an immutable event and an alert', async () => {
    const { service, tx, notifications } = build({ protectionEnabled: true });
    await expect(service.flagNewOrder(params)).resolves.toBe('PENDING');
    expect(tx.ecommerceOrderEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          orderId_providerEventId: {
            orderId: 'order-1',
            providerEventId: 'system-blacklist-held-order-1',
          },
        },
        create: expect.objectContaining({ type: 'BLACKLIST_ORDER_HELD' }),
        update: {},
      }),
    );
    expect(notifications.raise).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: 'BLACKLISTED_CUSTOMER_ORDER:order-1',
      }),
    );
  });

  it('auto-cancel: cancels a manual order in Zomaal', async () => {
    const { service, tx } = build({
      protectionEnabled: true,
      protectionMode: 'AUTO_CANCEL',
    });
    await expect(service.flagNewOrder(params)).resolves.toBe('CANCELLED');
    expect(tx.blacklistedOrder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: 'CANCELLED', automatic: true }),
    });
    expect(tx.ecommerceOrder.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'CANCELLED' }),
      }),
    );
    expect(tx.ecommerceOrderEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          type: 'BLACKLIST_ORDER_CANCELLED',
          providerEventId: 'system-blacklist-decision-order-1',
          message: null,
        }),
      }),
    );
  });

  it('auto-cancel: leaves a platform order open and says to cancel it there', async () => {
    const { service, tx } = build({
      protectionEnabled: true,
      protectionMode: 'AUTO_CANCEL',
    });
    tx.ecommerceOrder.findFirst.mockResolvedValue(
      order({ connection: { platform: 'SHOPIFY' } }),
    );
    await service.flagNewOrder(params);
    expect(tx.ecommerceOrder.updateMany).not.toHaveBeenCalled();
    expect(tx.ecommerceOrderEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          message: 'Cancelled in Zomaal only — cancel it on Shopify too.',
        }),
      }),
    );
  });

  it('the same order arriving twice is flagged and acted on once', async () => {
    const { service, tx, notifications } = build({ protectionEnabled: true });
    tx.ecommerceOrder.findFirst.mockResolvedValue(
      order({ blacklistFlag: { status: 'PENDING' } }),
    );
    await expect(service.flagNewOrder(params)).resolves.toBe('PENDING');
    expect(tx.blacklistedOrder.create).not.toHaveBeenCalled();
    expect(tx.ecommerceOrderEvent.upsert).not.toHaveBeenCalled();
    expect(notifications.raise).not.toHaveBeenCalled();
  });

  it('an order already with a courier is only flagged, never held', async () => {
    const { service, tx } = build({ protectionEnabled: true });
    tx.ecommerceOrder.findFirst.mockResolvedValue(
      order({ dispatch: { status: 'DISPATCHED' } }),
    );
    await expect(service.flagNewOrder(params)).resolves.toBe('WARNED');
  });
});

describe('BlacklistProtectionService.decide', () => {
  function flag(status: string, extra: Record<string, unknown> = {}) {
    return { id: 'f-1', status, order: order(), ...extra };
  }

  it('send anyway releases the order and records the decision', async () => {
    const { service, tx, notifications } = build();
    tx.blacklistedOrder.findFirst
      .mockResolvedValueOnce(flag('PENDING'))
      .mockResolvedValueOnce(null);
    await service.decide('store-1', 'user-1', 'order-1', 'SEND_ANYWAY').catch(
      () => undefined, // getOrder after the transaction is not mocked here
    );
    expect(tx.blacklistedOrder.updateMany).toHaveBeenCalledWith({
      where: { id: 'f-1', status: 'PENDING' },
      data: expect.objectContaining({
        status: 'SENT_ANYWAY',
        decidedByUserId: 'user-1',
      }),
    });
    expect(tx.ecommerceOrderEvent.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          type: 'BLACKLIST_ORDER_SENT_ANYWAY',
        }),
        update: {},
      }),
    );
    expect(notifications.resolve).toHaveBeenCalledWith('store-1', [
      'BLACKLISTED_CUSTOMER_ORDER:order-1',
    ]);
  });

  it('repeating the same action changes nothing', async () => {
    const { service, tx } = build();
    tx.blacklistedOrder.findFirst.mockResolvedValueOnce(flag('CANCELLED'));
    await service
      .decide('store-1', 'user-1', 'order-1', 'CANCEL')
      .catch(() => undefined);
    expect(tx.blacklistedOrder.updateMany).not.toHaveBeenCalled();
    expect(tx.ecommerceOrderEvent.upsert).not.toHaveBeenCalled();
  });

  it('the other action after a decision is a 409', async () => {
    const { service, tx } = build();
    tx.blacklistedOrder.findFirst.mockResolvedValueOnce(flag('CANCELLED'));
    await expect(
      service.decide('store-1', 'user-1', 'order-1', 'SEND_ANYWAY'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('a lost conditional update is a 409, not a double decision', async () => {
    const { service, tx } = build();
    tx.blacklistedOrder.findFirst.mockResolvedValueOnce(flag('PENDING'));
    tx.blacklistedOrder.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.decide('store-1', 'user-1', 'order-1', 'CANCEL'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(tx.ecommerceOrderEvent.upsert).not.toHaveBeenCalled();
  });

  it('an order already with a courier cannot be decided', async () => {
    const { service, tx } = build();
    tx.blacklistedOrder.findFirst.mockResolvedValueOnce(
      flag('WARNED', { order: order({ dispatch: { status: 'DISPATCHED' } }) }),
    );
    await expect(
      service.decide('store-1', 'user-1', 'order-1', 'CANCEL'),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('BlacklistProtectionService.listOrders', () => {
  it('returns per-tab counts and money as 2-decimal strings', async () => {
    const { service, tx } = build();
    tx.blacklistedOrder.groupBy.mockResolvedValue([
      { status: 'PENDING', _count: { _all: 2 } },
      { status: 'CANCELLED', _count: { _all: 1 } },
    ]);
    tx.blacklistedOrder.count.mockResolvedValue(2);
    tx.blacklistedOrder.findMany.mockResolvedValue([
      {
        status: 'PENDING',
        automatic: false,
        createdAt: new Date('2026-12-01T10:00:00Z'),
        decidedAt: null,
        customer: {
          id: 'c-1',
          phone: '+212600000000',
          name: null,
          address: null,
          city: null,
          isBlacklisted: true,
        },
        order: {
          id: 'order-1',
          orderName: '#1001',
          externalOrderId: 'manual-1',
          status: 'OPEN',
          fulfillmentStatus: null,
          processedAt: new Date('2026-12-01T09:00:00Z'),
          currency: 'MAD',
          totalCollected: new Prisma.Decimal('199.5'),
          codAmount: null,
          itemCount: 1,
          shippingCity: null,
          manualShippingAddress: null,
          connection: { platform: 'MANUAL' },
          dispatch: null,
          lines: [
            {
              name: 'Product',
              sku: null,
              quantity: 1,
              unitPrice: new Prisma.Decimal('199.5'),
              totalPrice: new Prisma.Decimal('199.5'),
            },
          ],
        },
      },
    ]);
    const result = await service.listOrders('store-1', {
      status: 'PENDING',
      timezone: 'Asia/Dubai',
      from: '2026-12-01',
      to: '2026-12-01',
    });
    expect(result.counts).toEqual({
      all: 3,
      pending: 2,
      sentAnyway: 0,
      cancelled: 1,
      warned: 0,
    });
    expect(result.orders[0]).toMatchObject({
      totalCollected: '199.50',
      canDecide: true,
      platformCancelRequired: false,
      lines: [{ unitPrice: '199.50' }],
    });
    // Asia/Dubai is UTC+4: the local day starts at 20:00 UTC the day before.
    expect(tx.blacklistedOrder.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          order: {
            processedAt: {
              gte: new Date('2026-11-30T20:00:00.000Z'),
              lt: new Date('2026-12-01T20:00:00.000Z'),
            },
          },
        }),
      }),
    );
  });

  it.each([
    [{ from: '2026-02-30', timezone: 'UTC' }],
    [{ from: '2026-12-02', to: '2026-12-01', timezone: 'UTC' }],
    [{ timezone: 'Not/AZone' }],
  ])('rejects invalid ranges %j', async (query) => {
    const { service } = build();
    await expect(service.listOrders('store-1', query)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
