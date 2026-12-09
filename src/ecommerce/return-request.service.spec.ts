import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ReturnRequestStatus } from '@prisma/client';
import {
  productLabel,
  productNameOf,
  ReturnRequestService,
  variantNameOf,
} from './return-request.service';
import type { StoreAccess } from '../access/store-access.service';
import { ProductCondition } from './constants/product-condition';

function build() {
  const prisma = {
    store: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'store-1',
        baseCurrency: 'MAD',
      }),
    },
    returnRequest: {
      findUniqueOrThrow: jest.fn(),
      findFirst: jest.fn(),
      findFirstOrThrow: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    ecommerceOrder: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    ecommerceOrderDispatch: {
      findFirst: jest.fn(),
    },
    ecommerceOrderEvent: {
      findFirst: jest.fn(),
    },
    ecommerceOrderLine: {
      findMany: jest.fn().mockResolvedValue([]),
    },
    returnRequestLine: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );

  const ecommerceService = {
    resolveScannedCode: jest.fn().mockRejectedValue(new NotFoundException()),
    getFulfillmentPreview: jest.fn(),
    recordProductConditionByLineId: jest.fn(),
    verifyProductConditions: jest.fn().mockResolvedValue(undefined),
  };

  const financialService = {
    resolveEffectiveShippingCost: jest
      .fn()
      .mockResolvedValue(new Prisma.Decimal('15.00')),
    recognizePartialSale: jest.fn().mockResolvedValue({}),
    consumeSoldStock: jest.fn().mockResolvedValue(undefined),
  };

  const customerRisk = {
    upsertCustomer: jest.fn().mockResolvedValue({ id: 'customer-1' }),
    incrementRiskCounter: jest.fn().mockResolvedValue(undefined),
    decrementRiskCounter: jest.fn().mockResolvedValue(undefined),
  };

  const storeAccess = {
    require: jest.fn(),
    requireOwner: jest.fn(),
    requireStore: jest
      .fn()
      .mockResolvedValue({ id: 'store-1', baseCurrency: 'MAD' }),
    touchLastActive: jest.fn(),
  };

  const currency = { convertOrNull: jest.fn().mockResolvedValue(null) };
  const service = new ReturnRequestService(
    prisma as never,
    ecommerceService as never,
    financialService as never,
    customerRisk as never,
    storeAccess as never,
    currency as never,
  );

  return {
    service,
    prisma,
    ecommerceService,
    financialService,
    customerRisk,
    storeAccess,
    currency,
  };
}

const ORDER_LINE = {
  id: 'line-1',
  sku: 'PLATFORM-SKU-1',
  name: 'Product line-1',
  quantity: 1,
  unitPrice: new Prisma.Decimal('300.00'),
  totalPrice: new Prisma.Decimal('300.00'),
  condition: null,
  damageCost: null,
  warehouseVariant: {
    costPrice: new Prisma.Decimal('90.00'),
    productCode: 'DH564BJ0',
    media: [{ id: 'media-variant-1' }],
    product: { media: [] },
  },
};

const ORDER = {
  id: 'order-1',
  currency: 'MAD',
  orderName: 'ORD-1001',
  customerId: null,
  manualCustomerName: 'Customer One',
  manualCustomerPhone: '+212600000001',
  manualShippingAddress: 'Casablanca',
  lines: [ORDER_LINE],
};

describe('ReturnRequestService', () => {
  describe('search', () => {
    it.each([undefined, null, '', '   ', '\t\n', [], {}, 123])(
      'rejects invalid search input %j before querying orders',
      async (query) => {
        const { service, prisma } = build();

        await expect(
          service.search('user-1', query as never),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(prisma.ecommerceOrder.findMany).not.toHaveBeenCalled();
      },
    );

    it('trims valid searches and keeps them scoped to the current store', async () => {
      const { service, prisma } = build();

      await expect(service.search('user-1', '  ORD-1001  ')).resolves.toEqual({
        data: [],
      });
      expect(prisma.ecommerceOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            connection: { storeId: 'store-1' },
            OR: expect.arrayContaining([
              { id: 'ORD-1001' },
              {
                externalOrderId: { contains: 'ORD-1001', mode: 'insensitive' },
              },
              { orderName: { contains: 'ORD-1001', mode: 'insensitive' } },
              {
                manualCustomerName: {
                  contains: 'ORD-1001',
                  mode: 'insensitive',
                },
              },
              { manualCustomerPhone: { contains: 'ORD-1001' } },
            ]) as Prisma.EcommerceOrderWhereInput[],
          },
          take: 20,
        }),
      );
    });
  });

  describe('list', () => {
    const sqlText = (call: unknown[]) => {
      const sql = call[0] as Prisma.Sql;
      return { text: sql.sql, values: sql.values };
    };
    /** Routes each raw query of list() to its own synthetic rows. */
    function routeQueries(
      prisma: ReturnType<typeof build>['prisma'],
      rows: { summary?: unknown[]; page?: unknown[]; courier?: unknown[] },
    ) {
      prisma.$queryRaw.mockImplementation((sql: Prisma.Sql) => {
        if (sql.sql.includes('FROM courier_parcel'))
          return Promise.resolve(rows.courier ?? []);
        if (sql.sql.includes('LIMIT')) return Promise.resolve(rows.page ?? []);
        return Promise.resolve(rows.summary ?? []);
      });
    }

    it('includes store baseCurrency and empty cards and counts', async () => {
      const { service, storeAccess } = build();

      const result = await service.list('user-1', {} as never);

      expect(result.currency).toBe('MAD');
      expect(result.summary).toMatchObject({
        totalReturns: { value: '0.00', orders: 0 },
        incomingReturns: { value: '0.00', orders: 0 },
        verifiedOrders: { value: '0.00', orders: 0 },
        pendingVerification: { value: '0.00', orders: 0 },
      });
      expect(result.counts).toEqual({
        all: 0,
        incoming: 0,
        needVerification: 0,
        delayed: 0,
        processed: 0,
      });
      expect(result.data).toEqual([]);
      expect(storeAccess.requireStore).toHaveBeenCalledWith('user-1');
    });

    it('searches returns by internal order ID within the active store', async () => {
      const { service, prisma } = build();
      prisma.ecommerceOrder.findMany.mockResolvedValue([{ id: 'order-9' }]);

      await service.list('user-1', { search: 'internal-order-id' } as never);

      expect(prisma.ecommerceOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            connection: { storeId: 'store-1' },
            OR: expect.arrayContaining([
              { id: 'internal-order-id' },
              {
                externalOrderId: {
                  contains: 'internal-order-id',
                  mode: 'insensitive',
                },
              },
            ]) as Prisma.EcommerceOrderWhereInput[],
          },
        }),
      );
      // Cards ignore the search; counts and the list follow it.
      const cards = sqlText(prisma.$queryRaw.mock.calls[0] as unknown[]);
      expect(cards.values).not.toContain('order-9');
      const { values } = sqlText(prisma.$queryRaw.mock.calls[1] as unknown[]);
      expect(values).toContain('order-9');
      expect(values).toContain('store-1');
    });

    it('returns nothing when the search matches no order', async () => {
      const { service, prisma } = build();
      prisma.ecommerceOrder.findMany.mockResolvedValue([]);

      await service.list('user-1', { search: 'nobody' } as never);

      const { text } = sqlText(prisma.$queryRaw.mock.calls[1] as unknown[]);
      expect(text).toContain('AND FALSE');
    });

    it('reuses request access without another store lookup', async () => {
      const { service, storeAccess } = build();
      const access: StoreAccess = {
        userId: 'user-1',
        storeId: 'store-2',
        baseCurrency: 'BDT',
        isOwner: true,
        staffMemberId: null,
        permissions: [],
      };
      const result = await service.list('user-1', {} as never, access);
      expect(result.currency).toBe('BDT');
      expect(storeAccess.requireStore).not.toHaveBeenCalled();
    });

    it('does not reuse access belonging to another user', async () => {
      const { service, storeAccess } = build();
      await service.list('user-1', {} as never, {
        userId: 'other-user',
        storeId: 'other-store',
        baseCurrency: 'USD',
        isOwner: true,
        staffMemberId: null,
        permissions: [],
      });
      expect(storeAccess.requireStore).toHaveBeenCalledWith('user-1');
    });

    it('builds the four cards and filter counts, converting currencies', async () => {
      const { service, prisma, currency } = build();
      // Synthetic rate: 1 USD = 10 MAD.
      currency.convertOrNull.mockImplementation((amount: Prisma.Decimal) =>
        Promise.resolve(new Prisma.Decimal(amount).times(10)),
      );
      routeQueries(prisma, {
        summary: [
          {
            bucket: 'INCOMING',
            currency: 'MAD',
            orders: 2,
            value: new Prisma.Decimal(200),
          },
          {
            bucket: 'NEED_VERIFICATION',
            currency: 'MAD',
            orders: 1,
            value: new Prisma.Decimal(50),
          },
          {
            bucket: 'DELAYED',
            currency: 'USD',
            orders: 1,
            value: new Prisma.Decimal(3),
          },
          {
            bucket: 'PROCESSED',
            currency: 'MAD',
            orders: 4,
            value: new Prisma.Decimal(400),
          },
        ],
      });
      prisma.ecommerceOrder.groupBy.mockResolvedValue([
        {
          currency: 'MAD',
          _sum: { totalCollected: new Prisma.Decimal(20) },
          _count: 1,
        },
      ]);

      const result = await service.list('user-1', {} as never);

      expect(result.summary).toEqual({
        totalReturns: { value: '680.00', orders: 8 },
        incomingReturns: { value: '200.00', orders: 2 },
        verifiedOrders: { value: '400.00', orders: 4 },
        pendingVerification: { value: '80.00', orders: 2 },
        totalOrderConfirm: { value: '20.00', orders: 1 },
      });
      expect(result.counts).toEqual({
        all: 8,
        incoming: 2,
        needVerification: 1,
        delayed: 1,
        processed: 4,
      });
      expect(result.total).toBe(8);
    });

    it('lists incoming parcels with product – variant and courier status', async () => {
      const { service, prisma } = build();
      const at = new Date('2026-12-05T10:00:00.000Z');
      routeQueries(prisma, {
        summary: [
          {
            bucket: 'INCOMING',
            currency: 'MAD',
            orders: 1,
            value: new Prisma.Decimal(249),
          },
        ],
        page: [
          {
            returnRequestId: null,
            orderId: 'order-1',
            at,
            bucket: 'INCOMING',
            currency: 'MAD',
            value: new Prisma.Decimal(249),
          },
        ],
        courier: [
          {
            orderId: 'order-1',
            courier: 'SENDIT',
            status: 'REFUSED',
            statusAt: at,
            trackingNumber: null,
          },
        ],
      });
      prisma.ecommerceOrder.findMany.mockResolvedValue([
        {
          id: 'order-1',
          orderName: 'ORD-1',
          manualCustomerName: 'Customer One',
          manualCustomerPhone: '+212600000001',
          customer: null,
          lines: [
            {
              id: 'line-1',
              name: 'Platform line name',
              warehouseVariant: {
                title: 'Black / M',
                product: { name: 'Running Shoes', kind: 'STANDARD' },
              },
            },
          ],
        },
      ]);

      const result = await service.list('user-1', {
        status: 'INCOMING',
      } as never);

      expect(result.total).toBe(1);
      expect(result.data).toEqual([
        {
          returnRequestId: null,
          orderId: 'order-1',
          orderName: 'ORD-1',
          customerName: 'Customer One',
          customerPhone: '+212600000001',
          productSummary: 'Running Shoes – Black / M',
          status: 'INCOMING',
          value: '249.00',
          courierStatus: {
            courier: 'SENDIT',
            status: 'REFUSED',
            statusAt: at.toISOString(),
            trackingNumber: null,
          },
          createdAt: at.toISOString(),
        },
      ]);
      const page = (prisma.$queryRaw.mock.calls as unknown[][]).find((call) =>
        (call[0] as Prisma.Sql).sql.includes('LIMIT'),
      )!;
      expect((page[0] as Prisma.Sql).values).toContain('INCOMING');
    });

    it('filters by calendar days in the requested timezone', async () => {
      const { service, prisma } = build();

      await service.list('user-1', {
        from: '2026-12-01',
        to: '2026-12-07',
        timezone: 'Asia/Dubai',
      });

      const { values } = sqlText(prisma.$queryRaw.mock.calls[0] as unknown[]);
      const dates = values
        .filter((v): v is Date => v instanceof Date)
        .map((d) => d.toISOString());
      // Dubai is a fixed UTC+4 (no DST, independent of the runner's timezone
      // data): Dec 1 00:00 local → Nov 30 20:00 UTC; to is exclusive (Dec 8).
      expect(dates).toEqual(
        expect.arrayContaining([
          '2026-11-30T20:00:00.000Z',
          '2026-12-07T20:00:00.000Z',
        ]),
      );
    });

    it('rejects a reversed date range', async () => {
      const { service } = build();
      await expect(
        service.list('user-1', {
          from: '2026-12-07',
          to: '2026-12-01',
        } as never),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('fails rather than showing incomplete totals when a rate is unavailable', async () => {
      const { service, prisma } = build();
      routeQueries(prisma, {
        summary: [
          {
            bucket: 'PROCESSED',
            currency: 'USD',
            orders: 1,
            value: new Prisma.Decimal(10),
          },
        ],
      });
      await expect(service.list('user-1', {} as never)).rejects.toThrow(
        'Exchange rate USD → MAD is unavailable',
      );
    });

    it('throws when the user has no store', async () => {
      const { service, storeAccess } = build();
      storeAccess.requireStore.mockRejectedValue(
        new NotFoundException('Store not found'),
      );

      await expect(service.list('user-1', {} as never)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('detect', () => {
    it('rejects an unknown code without creating a return', async () => {
      const { service, prisma } = build();
      await expect(
        service.detect('user-1', { value: 'ORD-NOT-EXIST' }),
      ).rejects.toThrow('No order matches this code');
      expect(prisma.ecommerceOrder.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            connection: { storeId: 'store-1' },
            OR: [
              { id: 'ORD-NOT-EXIST' },
              { externalOrderId: 'ORD-NOT-EXIST' },
              { orderName: 'ORD-NOT-EXIST' },
            ],
          },
        }),
      );
      expect(prisma.returnRequest.create).not.toHaveBeenCalled();
    });

    it('rejects ambiguous order references without creating a return', async () => {
      const { service, prisma } = build();
      prisma.ecommerceOrder.findMany.mockResolvedValue([
        ORDER,
        { ...ORDER, id: 'order-2' },
      ]);
      await expect(
        service.detect('user-1', { value: 'ORD-1001' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.returnRequest.create).not.toHaveBeenCalled();
    });

    it('preserves ambiguous tracking errors instead of falling back to an order reference', async () => {
      const { service, prisma, ecommerceService } = build();
      ecommerceService.resolveScannedCode.mockRejectedValue(
        new ConflictException('Ambiguous tracking'),
      );
      await expect(
        service.detect('user-1', { value: 'TRACK-1' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.ecommerceOrder.findMany).not.toHaveBeenCalled();
      expect(prisma.returnRequest.create).not.toHaveBeenCalled();
    });

    it('does not reinterpret an unknown QR payload as an order reference', async () => {
      const { service, prisma } = build();
      await expect(
        service.detect('user-1', { value: '{"trackingNumber":"UNKNOWN"}' }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.ecommerceOrder.findMany).not.toHaveBeenCalled();
      expect(prisma.returnRequest.create).not.toHaveBeenCalled();
    });

    it("rejects another store's explicit order without creating a return", async () => {
      const { service, prisma } = build();
      prisma.ecommerceOrder.findFirst.mockResolvedValue(null);
      await expect(
        service.detect('user-1', {
          value: 'ORD-OTHER',
          orderId: 'other-order',
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.ecommerceOrder.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'other-order', connection: { storeId: 'store-1' } },
        }),
      );
      expect(prisma.returnRequest.create).not.toHaveBeenCalled();
    });

    it.each([
      {
        condition: ProductCondition.LOST,
        damageCost: null,
        conditionAllocations: undefined,
        expected: '24.00',
        calls: 1,
      },
      {
        condition: ProductCondition.DAMAGED,
        damageCost: new Prisma.Decimal(2),
        conditionAllocations: undefined,
        expected: '17.00',
        calls: 0,
      },
      {
        condition: ProductCondition.LOST,
        damageCost: null,
        conditionAllocations: {
          version: 1,
          entries: [],
          loss: '4.00',
          completed: true,
        },
        expected: '19.00',
        calls: 0,
      },
    ])(
      'keeps the loss preview in order currency without double-converting saved loss ($expected)',
      async ({
        condition,
        damageCost,
        conditionAllocations,
        expected,
        calls,
      }) => {
        const { service, prisma, currency } = build();
        currency.convertOrNull.mockResolvedValue(new Prisma.Decimal('0.1'));
        const line = {
          ...ORDER_LINE,
          condition,
          damageCost,
          conditionAllocations,
        };
        prisma.ecommerceOrder.findFirst.mockResolvedValue({
          ...ORDER,
          currency: 'USD',
          lines: [line],
        });
        prisma.returnRequest.findFirst.mockResolvedValue({
          id: 'rr-usd',
          status: 'NEED_VERIFICATION',
          createdAt: new Date(),
          lines: [{ orderLine: line }],
        });
        const result = await service.detect('user-1', {
          value: 'ORD-1001',
          orderId: ORDER.id,
        });
        expect(result.currency).toBe('USD');
        expect(result.lossSummary.netLoss).toBe(expected);
        expect(currency.convertOrNull).toHaveBeenCalledTimes(calls);
      },
    );

    it('checks required conversion before creating a return', async () => {
      const { service, prisma } = build();
      prisma.ecommerceOrder.findFirst.mockResolvedValue({
        ...ORDER,
        currency: 'USD',
        lines: [{ ...ORDER_LINE, condition: ProductCondition.LOST }],
      });
      await expect(
        service.detect('user-1', { value: 'ORD-1001', orderId: ORDER.id }),
      ).rejects.toThrow('Exchange rate MAD → USD is unavailable');
      expect(prisma.returnRequest.create).not.toHaveBeenCalled();
    });

    it('returns reason and warehouse imageUrl for an existing open return', async () => {
      const { service, prisma, financialService } = build();
      prisma.ecommerceOrder.findFirst.mockResolvedValue(ORDER);
      prisma.returnRequest.findFirst.mockResolvedValue({
        id: 'rr-1',
        orderId: ORDER.id,
        status: ReturnRequestStatus.NEED_VERIFICATION,
        reason: 'Damaged in transit',
        createdAt: new Date(),
        lines: [{ orderLine: ORDER_LINE }],
      });

      const result = await service.detect('user-1', {
        value: 'ORD-1001',
        orderId: ORDER.id,
      });

      expect(result.reason).toBe('Damaged in transit');
      expect(result.products[0]).toMatchObject({
        orderLineId: 'line-1',
        productCode: 'DH564BJ0',
        imageUrl: '/warehouse/media/media-variant-1/content',
      });
      expect(result.lossSummary.deliveryCost).toBe('15.00');
      expect(
        financialService.resolveEffectiveShippingCost,
      ).toHaveBeenCalledWith(ORDER.id);
    });

    it('leaves imageUrl null when the line has no warehouse media', async () => {
      const { service, prisma } = build();
      const bareLine = {
        ...ORDER_LINE,
        warehouseVariant: null,
      };
      prisma.ecommerceOrder.findFirst.mockResolvedValue({
        ...ORDER,
        lines: [bareLine],
      });
      prisma.returnRequest.findFirst.mockResolvedValue({
        id: 'rr-2',
        orderId: ORDER.id,
        status: ReturnRequestStatus.NEED_VERIFICATION,
        reason: null,
        createdAt: new Date(),
        lines: [{ orderLine: bareLine }],
      });

      const result = await service.detect('user-1', {
        value: 'ORD-1001',
        orderId: ORDER.id,
      });

      expect(result.reason).toBeNull();
      expect(result.products[0].imageUrl).toBeNull();
    });
  });

  describe('verify', () => {
    it('validates every line before writing any conditions', async () => {
      const { service, prisma, ecommerceService } = build();
      prisma.returnRequest.findFirst.mockResolvedValue({
        id: 'rr-1',
        orderId: ORDER.id,
        lines: [{ orderLineId: 'line-1' }],
      });

      await expect(
        service.verify('user-1', 'rr-1', {
          lines: [
            { orderLineId: 'line-1', condition: ProductCondition.LOST },
            { orderLineId: 'foreign-line', condition: ProductCondition.GOOD },
          ],
        }),
      ).rejects.toThrow('is not part of this return request');
      expect(ecommerceService.verifyProductConditions).not.toHaveBeenCalled();
      expect(prisma.returnRequest.update).not.toHaveBeenCalled();
    });

    it('checks conversion before committing any conditions', async () => {
      const { service, prisma, ecommerceService } = build();
      prisma.returnRequest.findFirst.mockResolvedValue({
        id: 'rr-usd',
        orderId: ORDER.id,
        order: { id: ORDER.id, currency: 'USD' },
        lines: [{ orderLineId: 'line-1' }],
      });
      await expect(
        service.verify('user-1', 'rr-usd', {
          lines: [{ orderLineId: 'line-1', condition: ProductCondition.LOST }],
        }),
      ).rejects.toThrow('Exchange rate MAD → USD is unavailable');
      expect(ecommerceService.verifyProductConditions).not.toHaveBeenCalled();
    });

    it('records conditions and returns updated loss summary', async () => {
      const { service, prisma, ecommerceService } = build();
      prisma.returnRequest.findFirst.mockResolvedValue({
        id: 'rr-1',
        orderId: ORDER.id,
        status: ReturnRequestStatus.NEED_VERIFICATION,
        reason: null,
        lines: [{ orderLineId: 'line-1' }],
        order: { id: ORDER.id, currency: ORDER.currency },
      });
      prisma.returnRequest.findUniqueOrThrow.mockResolvedValue({
        id: 'rr-1',
        status: ReturnRequestStatus.NEED_VERIFICATION,
        reason: 'Box crushed',
        lines: [
          {
            orderLine: {
              ...ORDER_LINE,
              condition: ProductCondition.DAMAGED,
              damageCost: new Prisma.Decimal('120.00'),
            },
          },
        ],
      });

      const result = await service.verify('user-1', 'rr-1', {
        reason: 'Box crushed',
        lines: [
          {
            orderLineId: 'line-1',
            condition: ProductCondition.DAMAGED,
            damageCost: 120,
          },
        ],
      });

      expect(ecommerceService.verifyProductConditions).toHaveBeenCalled();
      expect(result.status).toBe('PROCESSED');
      expect(result.lossSummary.netLoss).toBe('135.00'); // 15 delivery + 120 damage
    });

    it('counts a lost product at cost price, not selling price', async () => {
      const { service, prisma } = build();
      prisma.returnRequest.findFirst.mockResolvedValue({
        id: 'rr-1',
        orderId: ORDER.id,
        status: ReturnRequestStatus.NEED_VERIFICATION,
        reason: null,
        lines: [{ orderLineId: 'line-1' }],
        order: { id: ORDER.id, currency: ORDER.currency },
      });
      prisma.returnRequest.findUniqueOrThrow.mockResolvedValue({
        id: 'rr-1',
        status: ReturnRequestStatus.NEED_VERIFICATION,
        reason: null,
        lines: [
          {
            orderLine: { ...ORDER_LINE, condition: ProductCondition.LOST },
          },
        ],
      });

      const result = await service.verify('user-1', 'rr-1', {
        lines: [{ orderLineId: 'line-1', condition: ProductCondition.LOST }],
      });

      expect(result.lossSummary.netLoss).toBe('105.00'); // 15 delivery + 90 cost
    });
  });

  describe('detect details for the Return Detected screen', () => {
    it('shows product, variant, unit price and the courier status', async () => {
      const { service, prisma } = build();
      const at = new Date('2026-11-13T20:43:00.000Z');
      const line = {
        ...ORDER_LINE,
        quantity: 2,
        unitPrice: new Prisma.Decimal('249.00'),
        totalPrice: new Prisma.Decimal('498.00'),
        warehouseVariant: {
          ...ORDER_LINE.warehouseVariant,
          title: 'Black',
          product: { name: 'Headphones', kind: 'STANDARD', media: [] },
        },
      };
      prisma.ecommerceOrder.findFirst.mockResolvedValue({
        ...ORDER,
        lines: [line],
      });
      prisma.returnRequest.findFirst.mockResolvedValue({
        id: 'rr-1',
        orderId: ORDER.id,
        status: ReturnRequestStatus.NEED_VERIFICATION,
        reason: null,
        createdAt: at,
        lines: [{ orderLineId: line.id, markedSoldAt: null, orderLine: line }],
      });
      prisma.$queryRaw.mockResolvedValue([
        {
          orderId: ORDER.id,
          courier: 'SENDIT',
          status: 'REFUSED',
          statusAt: at,
          trackingNumber: ' TRACK-1 ',
        },
      ]);

      const result = await service.detect('user-1', {
        value: 'ORD-1001',
        orderId: ORDER.id,
      });

      expect(result.courierStatus).toEqual({
        courier: 'SENDIT',
        status: 'REFUSED',
        statusAt: at.toISOString(),
        trackingNumber: 'TRACK-1',
      });
      expect(result.detectedAt).toBe(at.toISOString());
      expect(result.products[0]).toMatchObject({
        name: 'Product line-1',
        productName: 'Headphones',
        variantName: 'Black',
        unitPrice: '249.00',
        totalPrice: '498.00',
        quantity: 2,
        markedSoldAt: null,
      });
    });

    it('has no variant name for a single-variant product or a pack', () => {
      const single = {
        name: 'Line',
        warehouseVariant: {
          title: 'Default',
          product: { name: 'Mug', kind: 'STANDARD' as const },
        },
      };
      const pack = {
        name: 'Line',
        warehouseVariant: {
          title: 'Bundle',
          product: { name: 'Gift pack', kind: 'BUNDLE' as const },
        },
      };
      expect(variantNameOf(single)).toBeNull();
      expect(variantNameOf(pack)).toBeNull();
      expect(productLabel(single)).toBe('Mug');
      expect(
        productNameOf({ name: 'Unlinked line', warehouseVariant: null }),
      ).toBe('Unlinked line');
    });
  });

  describe('markSold', () => {
    const LINE_ID = 'line-1';
    const entry = (
      condition: string,
      quantity: number,
      componentVariantId: string | null = null,
    ) => ({
      componentVariantId,
      quantity,
      condition,
      damageCost: null as string | null,
      unitCost: '90.0000',
      saleValue: (150 * quantity).toFixed(4),
      physicalQuantity: quantity,
      units: [{ inventoryItemId: 'item-1', quantity }],
    });
    const snapshot = (entries: ReturnType<typeof entry>[], quantity = 2) => ({
      version: 1,
      completed: entries.reduce((sum, e) => sum + e.quantity, 0) === quantity,
      expectedQuantity: quantity,
      loss: '0.0000',
      entries,
    });
    function setup(
      orderLine: Record<string, unknown>,
      markedSoldAt: Date | null = null,
    ) {
      const ctx = build();
      const member = {
        id: 'rrl-1',
        orderLineId: LINE_ID,
        markedSoldAt,
        orderLine: {
          ...ORDER_LINE,
          quantity: 2,
          totalPrice: new Prisma.Decimal('300.00'),
          unitPrice: new Prisma.Decimal('150.00'),
          conditionAllocations: null,
          ...orderLine,
        },
      };
      ctx.prisma.returnRequest.findFirst.mockResolvedValue({
        id: 'rr-1',
        orderId: ORDER.id,
        status: ReturnRequestStatus.NEED_VERIFICATION,
        reason: null,
        createdAt: new Date(),
        order: ORDER,
        lines: [member],
      });
      (ctx.prisma.ecommerceOrderEvent as Record<string, jest.Mock>).upsert =
        jest.fn().mockResolvedValue({});
      return ctx;
    }
    const upsertOf = (prisma: ReturnType<typeof build>['prisma']) =>
      (prisma.ecommerceOrderEvent as Record<string, jest.Mock>).upsert;

    it('books the kept units as a partial sale, records SOLD, takes them out of stock and logs Partially delivered', async () => {
      const { service, prisma, ecommerceService, financialService } = setup({});

      await service.markSold('user-1', 'rr-1', LINE_ID, 1);

      expect(financialService.recognizePartialSale).toHaveBeenCalledWith(
        ORDER.id,
        LINE_ID,
        1,
      );
      expect(ecommerceService.verifyProductConditions).toHaveBeenCalledWith(
        'store-1',
        ORDER.id,
        [
          {
            orderLineId: LINE_ID,
            condition: ProductCondition.SOLD,
            quantity: 1,
          },
        ],
        { returnRequestId: 'rr-1' },
      );
      expect(financialService.consumeSoldStock).toHaveBeenCalledWith(
        'store-1',
        LINE_ID,
      );
      const stamp = (
        prisma.returnRequestLine.updateMany.mock.calls as unknown[][]
      )[0][0] as {
        where: unknown;
        data: { markedSoldAt: unknown; markedSoldByUserId: string };
      };
      expect(stamp.where).toEqual({ id: 'rrl-1', markedSoldAt: null });
      expect(stamp.data.markedSoldAt).toBeInstanceOf(Date);
      expect(stamp.data.markedSoldByUserId).toBe('user-1');
      const event = (upsertOf(prisma).mock.calls as unknown[][])[0][0] as {
        create: Record<string, unknown>;
      };
      expect(event.create).toMatchObject({
        orderId: ORDER.id,
        type: 'PARTIALLY_DELIVERED',
        source: 'SYSTEM',
        metadata: {
          returnRequestId: 'rr-1',
          orderLineId: LINE_ID,
          quantity: 1,
        },
      });
    });

    it('defaults to every unit of the product', async () => {
      const { service, financialService } = setup({});

      await service.markSold('user-1', 'rr-1', LINE_ID);

      expect(financialService.recognizePartialSale).toHaveBeenCalledWith(
        ORDER.id,
        LINE_ID,
        2,
      );
    });

    it('takes kept units from units already checked as Good, keeping the rest', async () => {
      const { service, ecommerceService } = setup({
        conditionAllocations: snapshot([entry(ProductCondition.GOOD, 2)]),
      });

      await service.markSold('user-1', 'rr-1', LINE_ID, 1);

      expect(ecommerceService.verifyProductConditions).toHaveBeenCalledWith(
        'store-1',
        ORDER.id,
        [
          {
            orderLineId: LINE_ID,
            condition: ProductCondition.SOLD,
            quantity: 1,
          },
          {
            orderLineId: LINE_ID,
            condition: ProductCondition.GOOD,
            quantity: 1,
          },
        ],
        { returnRequestId: 'rr-1' },
      );
    });

    it('keeps a damaged unit and its damage cost when the other unit is kept', async () => {
      const damaged = {
        ...entry(ProductCondition.DAMAGED, 1),
        damageCost: '40.0000',
      };
      const { service, ecommerceService } = setup({
        conditionAllocations: snapshot([damaged]),
      });

      await service.markSold('user-1', 'rr-1', LINE_ID, 1);

      expect(ecommerceService.verifyProductConditions).toHaveBeenCalledWith(
        'store-1',
        ORDER.id,
        [
          {
            orderLineId: LINE_ID,
            condition: ProductCondition.SOLD,
            quantity: 1,
          },
          {
            orderLineId: LINE_ID,
            condition: ProductCondition.DAMAGED,
            quantity: 1,
            damageCost: 40,
          },
        ],
        { returnRequestId: 'rr-1' },
      );
    });

    it.each([ProductCondition.DAMAGED, ProductCondition.MISSING])(
      'refuses when the units are all recorded %s',
      async (condition) => {
        const { service, financialService } = setup({
          conditionAllocations: snapshot([entry(condition, 2)]),
        });

        await expect(
          service.markSold('user-1', 'rr-1', LINE_ID, 1),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(financialService.recognizePartialSale).not.toHaveBeenCalled();
      },
    );

    it.each([0, 3])('rejects a kept quantity of %s', async (quantity) => {
      const { service, financialService } = setup({});

      await expect(
        service.markSold('user-1', 'rr-1', LINE_ID, quantity),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(financialService.recognizePartialSale).not.toHaveBeenCalled();
    });

    it('completes a retry without recording conditions again', async () => {
      const { service, prisma, ecommerceService, financialService } = setup(
        {
          conditionAllocations: snapshot([
            entry(ProductCondition.SOLD, 1),
            entry(ProductCondition.GOOD, 1),
          ]),
        },
        new Date(),
      );
      prisma.returnRequestLine.updateMany.mockResolvedValue({ count: 0 });

      await service.markSold('user-1', 'rr-1', LINE_ID, 1);

      expect(ecommerceService.verifyProductConditions).not.toHaveBeenCalled();
      expect(financialService.recognizePartialSale).toHaveBeenCalledWith(
        ORDER.id,
        LINE_ID,
        1,
      );
      expect(financialService.consumeSoldStock).toHaveBeenCalled();
      expect(upsertOf(prisma)).not.toHaveBeenCalled();
    });

    it('refuses to change the kept quantity once marked (no undo)', async () => {
      const { service, financialService } = setup({
        conditionAllocations: snapshot([entry(ProductCondition.SOLD, 1)]),
      });

      await expect(
        service.markSold('user-1', 'rr-1', LINE_ID, 2),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(financialService.recognizePartialSale).not.toHaveBeenCalled();
    });

    describe('when the customer kept everything', () => {
      function keptAll(inserted: number) {
        const ctx = setup({});
        ctx.prisma.ecommerceOrderLine.findMany.mockResolvedValue([
          {
            quantity: 2,
            conditionAllocations: snapshot([entry(ProductCondition.SOLD, 2)]),
          },
        ]);
        const events = ctx.prisma.ecommerceOrderEvent as Record<
          string,
          jest.Mock
        >;
        events.createMany = jest.fn().mockResolvedValue({ count: inserted });
        (ctx.prisma.ecommerceOrder as Record<string, jest.Mock>)[
          'findUniqueOrThrow'
        ] = jest.fn().mockResolvedValue({ ...ORDER, customerId: 'customer-1' });
        return { ...ctx, events };
      }

      it('adds a Delivered entry and takes the return off the customer risk count', async () => {
        const { service, events, customerRisk } = keptAll(1);

        await service.markSold('user-1', 'rr-1', LINE_ID);

        const call = (events.createMany.mock.calls as unknown[][])[0][0] as {
          data: Record<string, unknown>[];
          skipDuplicates: boolean;
        };
        expect(call.skipDuplicates).toBe(true);
        expect(call.data[0]).toMatchObject({
          orderId: ORDER.id,
          type: 'DELIVERED',
          providerEventId: `system-kept-everything-${ORDER.id}`,
        });
        expect(customerRisk.decrementRiskCounter).toHaveBeenCalledWith(
          'store-1',
          'customer-1',
          'RETURNS',
        );
      });

      it('takes the return off the risk count only once', async () => {
        const { service, customerRisk } = keptAll(0);

        await service.markSold('user-1', 'rr-1', LINE_ID);

        expect(customerRisk.decrementRiskCounter).not.toHaveBeenCalled();
      });

      it('does nothing extra while some products came back', async () => {
        const { service, prisma, customerRisk } = setup({});
        prisma.ecommerceOrderLine.findMany.mockResolvedValue([
          {
            quantity: 2,
            conditionAllocations: snapshot([entry(ProductCondition.SOLD, 1)]),
          },
        ]);
        const createMany = jest.fn();
        (prisma.ecommerceOrderEvent as Record<string, jest.Mock>).createMany =
          createMany;

        await service.markSold('user-1', 'rr-1', LINE_ID, 1);

        expect(createMany).not.toHaveBeenCalled();
        expect(customerRisk.decrementRiskCounter).not.toHaveBeenCalled();
      });
    });

    it('refuses a pack checked per component', async () => {
      const { service } = setup({
        conditionAllocations: snapshot([
          entry(ProductCondition.GOOD, 1, 'component-1'),
        ]),
      });

      await expect(
        service.markSold('user-1', 'rr-1', LINE_ID),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('is 404 for a product that is not part of the return', async () => {
      const { service } = setup({});
      await expect(
        service.markSold('user-1', 'rr-1', 'other-line'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('is 404 for a return outside the current store', async () => {
      const { service, prisma } = build();
      prisma.returnRequest.findFirst.mockResolvedValue(null);
      await expect(
        service.markSold('user-1', 'rr-x', LINE_ID),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.returnRequest.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'rr-x', order: { connection: { storeId: 'store-1' } } },
        }),
      );
    });
  });
});
