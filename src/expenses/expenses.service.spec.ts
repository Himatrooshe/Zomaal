import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ExpenseGroup, ExpensePaymentMethod, Prisma } from '@prisma/client';
import { ExpensesService } from './expenses.service';

function foreignKeyConstraintError() {
  return new Prisma.PrismaClientKnownRequestError(
    'Foreign key constraint failed',
    {
      code: 'P2003',
      clientVersion: 'test',
    },
  );
}

function uniqueConstraintError() {
  return new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'test',
  });
}

function decimal(value: string) {
  return {
    toString: () => value,
    toFixed: (n: number) => Number(value).toFixed(n),
    plus: (other: unknown) =>
      decimal(
        (
          Number(value) + Number((other as { toString(): string }).toString())
        ).toString(),
      ),
  };
}

function build() {
  const models = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    expenseCategory: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    expense: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      count: jest.fn(),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    store: {
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ id: 'store-1', baseCurrency: 'MAD' }),
    },
    mediaAsset: {
      findUnique: jest.fn().mockResolvedValue(null),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
    },
  };
  // create()/update() run through $transaction(tx => ...) — reuse the same
  // mocked model methods as the "tx" client, the standard trick for testing
  // Prisma interactive transactions without a real DB.
  const prisma = {
    ...models,
    $transaction: jest.fn((cb: (tx: typeof models) => unknown) => cb(models)),
  };

  const media = {
    uploadForStore: jest.fn(),
    streamForStore: jest.fn(),
    deleteAttachedAsset: jest.fn().mockResolvedValue(undefined),
  };

  const adsSpend = {
    getTotals: jest.fn().mockResolvedValue({
      currency: 'MAD',
      spend: new Prisma.Decimal(0),
      results: 0,
      costPerResult: null,
      byPlatform: [],
      accounts: [],
      unconverted: [],
      dataUpdatedAt: null,
    }),
    getMonthly: jest
      .fn()
      .mockResolvedValue({ byMonth: new Map(), unconverted: [] }),
  };

  const service = new ExpensesService(
    prisma as never,
    media as never,
    adsSpend as never,
    {
      getTotals: jest
        .fn()
        .mockResolvedValue({ total: new Prisma.Decimal(0), unconverted: [] }),
      getMonthly: jest
        .fn()
        .mockResolvedValue({ byMonth: new Map(), unconverted: [] }),
    } as never,
  );
  return { service, prisma, media, adsSpend };
}

const ACCESS = {
  storeId: 'store-1',
  userId: 'owner-user',
  isOwner: true,
} as never;

const CATEGORY = {
  id: 'cat-1',
  name: 'Packaging',
  group: ExpenseGroup.OTHER,
  icon: null,
  color: null,
  isSystem: false,
};

const SALARY_CATEGORY = {
  ...CATEGORY,
  id: 'cat-salary',
  group: ExpenseGroup.SALARY,
  isSystem: true,
};

describe('ExpensesService', () => {
  it('rejects creating a category with a duplicate name in the store', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findUnique.mockResolvedValue(CATEGORY);

    await expect(
      service.createCategory('store-1', { name: 'Packaging' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.expenseCategory.create).not.toHaveBeenCalled();
  });

  it('blocks deleting a system category', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findFirst.mockResolvedValue({
      ...CATEGORY,
      isSystem: true,
    });

    await expect(
      service.removeCategory('store-1', 'cat-1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.expenseCategory.delete).not.toHaveBeenCalled();
  });

  it('blocks deleting a category that still has expenses recorded against it', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findFirst.mockResolvedValue(CATEGORY);
    prisma.expense.count.mockResolvedValue(3);

    await expect(
      service.removeCategory('store-1', 'cat-1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.expenseCategory.delete).not.toHaveBeenCalled();
  });

  it('404s creating an expense against a category from another store', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findFirst.mockResolvedValue(null);

    await expect(
      service.create(ACCESS, {
        title: 'x',
        amount: '10.00',
        paymentMethod: ExpensePaymentMethod.CASH,
        spentAt: '2026-09-01',
        categoryId: 'cat-elsewhere',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects creating an expense directly under a SALARY-group category', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findFirst.mockResolvedValue(SALARY_CATEGORY);

    await expect(
      service.create(ACCESS, {
        title: 'Manual salary attempt',
        amount: '10.00',
        paymentMethod: ExpensePaymentMethod.CASH,
        spentAt: '2026-09-01',
        categoryId: 'cat-salary',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.expense.create).not.toHaveBeenCalled();
  });

  it('creates a normal expense and stamps createdByUserId', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findFirst.mockResolvedValue(CATEGORY);
    const created = {
      id: 'exp-1',
      title: 'Bubble wrap',
      amount: decimal('99.50'),
      paymentMethod: ExpensePaymentMethod.CASH,
      spentAt: new Date('2026-09-01'),
      notes: null,
      receiptUrl: null,
      category: CATEGORY,
      staffMemberId: null,
      createdAt: new Date('2026-09-01'),
    };
    prisma.expense.create.mockResolvedValue(created);
    prisma.expense.findUniqueOrThrow.mockResolvedValue(created);

    const result = await service.create(ACCESS, {
      title: 'Bubble wrap',
      amount: '99.50',
      paymentMethod: ExpensePaymentMethod.CASH,
      spentAt: '2026-09-01',
      categoryId: 'cat-1',
    });

    expect(result.isSalaryGenerated).toBe(false);
    expect(prisma.expense.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          createdByUserId: 'owner-user',
          storeId: 'store-1',
        }),
      }),
    );
  });

  it('blocks editing an expense that was generated from a salary payment', async () => {
    const { service, prisma } = build();
    prisma.expense.findFirst.mockResolvedValue({
      id: 'exp-1',
      staffMemberId: 'staff-1',
      categoryId: 'cat-salary',
      category: SALARY_CATEGORY,
    });

    await expect(
      service.update(ACCESS, 'exp-1', { title: 'renamed' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.expense.update).not.toHaveBeenCalled();
  });

  it('blocks deleting an expense that was generated from a salary payment', async () => {
    const { service, prisma } = build();
    prisma.expense.findFirst.mockResolvedValue({
      id: 'exp-1',
      staffMemberId: 'staff-1',
      category: SALARY_CATEGORY,
    });

    await expect(service.remove(ACCESS, 'exp-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.expense.delete).not.toHaveBeenCalled();
  });

  it('rejects creating or moving an expense into the PURCHASES group', async () => {
    const { service, prisma } = build();
    const purchases = {
      ...CATEGORY,
      id: 'cat-purchases',
      group: ExpenseGroup.PURCHASES,
    };
    prisma.expenseCategory.findFirst.mockResolvedValue(purchases);

    await expect(
      service.create(ACCESS, {
        title: 'Boxes',
        amount: '10.00',
        paymentMethod: ExpensePaymentMethod.CASH,
        spentAt: '2026-09-01',
        categoryId: 'cat-purchases',
      }),
    ).rejects.toThrow(/recorded from Purchases/);

    prisma.expense.findFirst.mockResolvedValue({
      id: 'exp-1',
      staffMemberId: null,
      merchantPurchase: null,
      categoryId: 'cat-1',
      category: CATEGORY,
    });
    await expect(
      service.update(ACCESS, 'exp-1', { categoryId: 'cat-purchases' }),
    ).rejects.toThrow(/recorded from Purchases/);
    expect(prisma.expense.create).not.toHaveBeenCalled();
    expect(prisma.expense.update).not.toHaveBeenCalled();
  });

  it('blocks editing or deleting an expense owned by a purchase', async () => {
    const { service, prisma } = build();
    prisma.expense.findFirst.mockResolvedValue({
      id: 'exp-1',
      staffMemberId: null,
      merchantPurchase: { id: 'mp-1' },
      categoryId: 'cat-purchases',
      category: CATEGORY,
    });

    await expect(
      service.update(ACCESS, 'exp-1', { title: 'renamed' }),
    ).rejects.toThrow(/edit or delete the purchase/);
    await expect(service.remove(ACCESS, 'exp-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.expense.update).not.toHaveBeenCalled();
    expect(prisma.expense.delete).not.toHaveBeenCalled();
  });

  it('summary sums totals per group and a grand total across all five groups', async () => {
    const { service, prisma } = build();
    prisma.expense.findMany.mockResolvedValue([
      {
        amount: new Prisma.Decimal('100'),
        category: {
          id: 'shipping',
          name: 'Shipping',
          group: ExpenseGroup.SHIPPING,
        },
      },
      {
        amount: new Prisma.Decimal('50'),
        category: {
          id: 'shipping',
          name: 'Shipping',
          group: ExpenseGroup.SHIPPING,
        },
      },
      {
        amount: new Prisma.Decimal('25'),
        category: CATEGORY,
      },
    ]);

    const result = await service.summary('store-1', {});

    expect(result.totalAmount).toBe('175.00');
    expect(result.byGroup).toEqual(
      expect.arrayContaining([
        { group: ExpenseGroup.SHIPPING, total: '150.00' },
        { group: ExpenseGroup.OTHER, total: '25.00' },
        { group: ExpenseGroup.ADS, total: '0.00' },
        { group: ExpenseGroup.SALARY, total: '0.00' },
        { group: ExpenseGroup.PURCHASES, total: '0.00' },
      ]),
    );
  });

  it('separates packaging by category ID using exact decimal sums', async () => {
    const { service, prisma } = build();
    prisma.expense.findMany.mockResolvedValue([
      { amount: new Prisma.Decimal('0.10'), category: CATEGORY },
      { amount: new Prisma.Decimal('0.20'), category: CATEGORY },
      {
        amount: new Prisma.Decimal('7.66'),
        category: { ...CATEGORY, id: 'rent', name: 'Rent' },
      },
    ]);
    const result = await service.summary('store-1', {
      dateFrom: '2026-11-03',
      dateTo: '2026-11-03',
      timezone: 'Asia/Dhaka',
    });
    expect(result.currency).toBe('MAD');
    expect(result.byCategory).toEqual([
      { categoryId: 'cat-1', name: 'Packaging', group: 'OTHER', total: '0.30' },
      { categoryId: 'rent', name: 'Rent', group: 'OTHER', total: '7.66' },
    ]);
    expect(result.byGroup.find((group) => group.group === 'OTHER')?.total).toBe(
      '7.96',
    );
    expect(result.totalAmount).toBe('7.96');
    expect(prisma.expense.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          storeId: 'store-1',
          spentAt: {
            gte: new Date('2026-11-02T18:00:00.000Z'),
            lt: new Date('2026-11-03T18:00:00.000Z'),
          },
        },
      }),
    );
  });

  it('compares the total with the same number of days before dateFrom', async () => {
    const { service, prisma, adsSpend } = build();
    prisma.expense.findMany.mockResolvedValue([
      { amount: new Prisma.Decimal('120.00'), category: CATEGORY },
    ]);
    prisma.expense.aggregate.mockResolvedValue({
      _sum: { amount: new Prisma.Decimal('80.00') },
    });
    adsSpend.getTotals
      .mockResolvedValueOnce({
        currency: 'MAD',
        spend: new Prisma.Decimal('0'),
        unconverted: [],
      })
      .mockResolvedValueOnce({
        currency: 'MAD',
        spend: new Prisma.Decimal('20.00'),
        unconverted: [],
      });
    const result = await service.summary('store-1', {
      dateFrom: '2026-12-01',
      dateTo: '2026-12-07',
      timezone: 'Asia/Dubai',
    });
    expect(result.previousPeriod).toEqual({
      dateFrom: '2026-11-24',
      dateTo: '2026-11-30',
      totalAmount: '100.00',
    });
    expect(result.change).toEqual({
      percent: 20,
      trend: 'UP',
      positive: false,
    });
    // Previous window: Nov 24 00:00 to Dec 1 00:00 in Dubai (UTC+4).
    expect(prisma.expense.aggregate).toHaveBeenCalledWith({
      where: {
        storeId: 'store-1',
        spentAt: {
          gte: new Date('2026-11-23T20:00:00.000Z'),
          lt: new Date('2026-11-30T20:00:00.000Z'),
        },
      },
      _sum: { amount: true },
    });
    expect(adsSpend.getTotals).toHaveBeenLastCalledWith(expect.anything(), {
      from: '2026-11-24',
      to: '2026-11-30',
    });
  });

  it('has no comparison for All time or date-time bounds', async () => {
    const { service, prisma } = build();
    prisma.expense.findMany.mockResolvedValue([]);
    const allTime = await service.summary('store-1', {});
    expect(allTime.previousPeriod).toBeNull();
    expect(allTime.change).toBeNull();
    const withTime = await service.summary('store-1', {
      dateFrom: '2026-12-01T00:00:00Z',
      dateTo: '2026-12-07T23:59:59Z',
    });
    expect(withTime.previousPeriod).toBeNull();
    expect(prisma.expense.aggregate).not.toHaveBeenCalled();
  });

  it('returns store currency and empty categories when there are no expenses', async () => {
    const { service, prisma } = build();
    prisma.expense.findMany.mockResolvedValue([]);
    prisma.store.findUniqueOrThrow.mockResolvedValue({
      id: 'store-1',
      baseCurrency: 'USD',
    });
    const result = await service.summary('store-1', {});
    expect(result.currency).toBe('USD');
    expect(result.byCategory).toEqual([]);
    expect(result.totalAmount).toBe('0.00');
    expect(prisma.expense.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { storeId: 'store-1' } }),
    );
  });

  it('rejects creating a custom category directly in the SALARY group', async () => {
    const { service, prisma } = build();

    await expect(
      service.createCategory('store-1', {
        name: 'My Bonuses',
        group: ExpenseGroup.SALARY,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.expenseCategory.create).not.toHaveBeenCalled();
    // Must reject before even checking name uniqueness against the DB.
    expect(prisma.expenseCategory.findUnique).not.toHaveBeenCalled();
  });

  it.each([ExpenseGroup.SHIPPING, ExpenseGroup.ADS, ExpenseGroup.PURCHASES])(
    'rejects creating a custom %s source category',
    async (group) => {
      const { service, prisma } = build();
      await expect(
        service.createCategory('store-1', { name: 'Custom source', group }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.expenseCategory.create).not.toHaveBeenCalled();
    },
  );

  it('rejects reassigning an existing category into the SALARY group', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findFirst.mockResolvedValue(CATEGORY); // group: OTHER

    await expect(
      service.updateCategory('store-1', 'cat-1', {
        group: ExpenseGroup.SALARY,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.expenseCategory.update).not.toHaveBeenCalled();
  });

  it('allows a no-op update to the seeded SALARY category itself', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findFirst.mockResolvedValue(SALARY_CATEGORY);
    prisma.expenseCategory.update.mockResolvedValue(SALARY_CATEGORY);

    await expect(
      service.updateCategory('store-1', 'cat-salary', {
        group: ExpenseGroup.SALARY,
        color: '#000',
      }),
    ).resolves.toBeDefined();
    expect(prisma.expenseCategory.update).toHaveBeenCalled();
  });

  it('does not allow a system category to be moved out of its source group', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findFirst.mockResolvedValue(SALARY_CATEGORY);
    await expect(
      service.updateCategory('store-1', 'cat-salary', {
        group: ExpenseGroup.OTHER,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.expenseCategory.update).not.toHaveBeenCalled();
  });

  it('converts a racing category-name INSERT into a clean 409, not a raw 500', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findUnique.mockResolvedValue(null);
    prisma.expenseCategory.create.mockRejectedValue(uniqueConstraintError());

    await expect(
      service.createCategory('store-1', { name: 'Packaging' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('converts a racing concurrent-expense-insert-during-delete into a clean 409, not a raw 500', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findFirst.mockResolvedValue(CATEGORY);
    prisma.expense.count.mockResolvedValue(0); // pre-check saw nothing in use
    prisma.expenseCategory.delete.mockRejectedValue(
      foreignKeyConstraintError(),
    ); // but lost the race

    await expect(
      service.removeCategory('store-1', 'cat-1'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('attaches a receiptAssetId to the new expense and points receiptUrl at the receipts route', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findFirst.mockResolvedValue(CATEGORY);
    const created = { id: 'exp-1' };
    prisma.expense.create.mockResolvedValue(created);
    prisma.expense.findUniqueOrThrow.mockResolvedValue({
      ...created,
      title: 'x',
      amount: decimal('10'),
      paymentMethod: ExpensePaymentMethod.CASH,
      spentAt: new Date(),
      notes: null,
      receiptUrl: '/expenses/receipts/asset-1',
      category: CATEGORY,
      staffMemberId: null,
      createdAt: new Date(),
    });

    const result = await service.create(ACCESS, {
      title: 'x',
      amount: '10.00',
      paymentMethod: ExpensePaymentMethod.CASH,
      spentAt: new Date().toISOString(),
      categoryId: 'cat-1',
      receiptAssetId: 'asset-1',
    });

    expect(result.receiptUrl).toBe('/expenses/receipts/asset-1');
    expect(prisma.mediaAsset.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'asset-1',
          storeId: 'store-1',
          purpose: 'RECEIPT',
        }),
        data: expect.objectContaining({
          status: 'ATTACHED',
          expenseId: 'exp-1',
        }),
      }),
    );
  });

  it('rejects create when the receiptAssetId does not resolve to an available upload', async () => {
    const { service, prisma } = build();
    prisma.expenseCategory.findFirst.mockResolvedValue(CATEGORY);
    prisma.expense.create.mockResolvedValue({ id: 'exp-1' });
    prisma.mediaAsset.updateMany.mockResolvedValue({ count: 0 }); // already used / expired / wrong store

    await expect(
      service.create(ACCESS, {
        title: 'x',
        amount: '10.00',
        paymentMethod: ExpensePaymentMethod.CASH,
        spentAt: new Date().toISOString(),
        categoryId: 'cat-1',
        receiptAssetId: 'stale-asset',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('replacing a receipt detaches the old row inside the transaction and cleans its object after success', async () => {
    const { service, prisma, media } = build();
    prisma.expense.findFirst.mockResolvedValue({
      id: 'exp-1',
      staffMemberId: null,
      categoryId: 'cat-1',
      category: CATEGORY,
    });
    prisma.mediaAsset.findUnique.mockResolvedValue({ id: 'old-asset' });
    prisma.expense.update.mockResolvedValue({
      id: 'exp-1',
      title: 'x',
      amount: decimal('10'),
      paymentMethod: ExpensePaymentMethod.CASH,
      spentAt: new Date(),
      notes: null,
      receiptUrl: '/expenses/receipts/new-asset',
      category: CATEGORY,
      staffMemberId: null,
      createdAt: new Date(),
    });

    await service.update(ACCESS, 'exp-1', { receiptAssetId: 'new-asset' });

    expect(media.deleteAttachedAsset).toHaveBeenCalledWith('old-asset');
    expect(prisma.mediaAsset.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ expenseId: 'exp-1' }),
      }),
    );
  });

  it('keeps the old receipt when replacement attachment fails', async () => {
    const { service, prisma, media } = build();
    prisma.expense.findFirst.mockResolvedValue({
      id: 'exp-1',
      staffMemberId: null,
      categoryId: 'cat-1',
      category: CATEGORY,
    });
    prisma.mediaAsset.findUnique.mockResolvedValue({ id: 'old-asset' });
    prisma.mediaAsset.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.update(ACCESS, 'exp-1', { receiptAssetId: 'expired-asset' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(media.deleteAttachedAsset).not.toHaveBeenCalled();
  });

  it('deleting an expense with a linked receipt cleans it up (best-effort)', async () => {
    const { service, prisma, media } = build();
    prisma.expense.findFirst.mockResolvedValue({
      id: 'exp-1',
      staffMemberId: null,
      category: CATEGORY,
    });
    prisma.mediaAsset.findUnique.mockResolvedValue({ id: 'receipt-1' });

    await service.remove(ACCESS, 'exp-1');

    expect(media.deleteAttachedAsset).toHaveBeenCalledWith('receipt-1');
    expect(prisma.expense.delete).toHaveBeenCalledWith({
      where: { id: 'exp-1' },
    });
  });

  it('summary adds live ad spend to the ADS group and the total', async () => {
    const { service, prisma, adsSpend } = build();
    prisma.expense.findMany.mockResolvedValue([
      {
        amount: new Prisma.Decimal('25'),
        category: CATEGORY,
      },
    ]);
    adsSpend.getTotals.mockResolvedValue({
      currency: 'MAD',
      spend: new Prisma.Decimal('120.5'),
      results: 3,
      costPerResult: new Prisma.Decimal('40.1667'),
      byPlatform: [],
      accounts: [],
      unconverted: [{ currency: 'XYZ', amount: new Prisma.Decimal('7') }],
      dataUpdatedAt: null,
    });

    const result = await service.summary('store-1', {
      dateFrom: '2026-10-01',
      dateTo: '2026-10-18T23:00:00.000Z',
    });

    expect(adsSpend.getTotals).toHaveBeenCalledWith(
      { id: 'store-1', baseCurrency: 'MAD' },
      { from: '2026-10-01', to: '2026-10-18' },
    );
    expect(result.totalAmount).toBe('145.50');
    expect(result.byCategory).toEqual([
      {
        categoryId: 'cat-1',
        name: 'Packaging',
        group: 'OTHER',
        total: '25.00',
      },
    ]);
    expect(result.byGroup).toEqual(
      expect.arrayContaining([
        { group: ExpenseGroup.ADS, total: '120.50' },
        { group: ExpenseGroup.OTHER, total: '25.00' },
      ]),
    );
    expect(result.unconvertedAdSpend).toEqual([
      { currency: 'XYZ', amount: '7.00' },
    ]);
  });

  it('trend adds ad spend to its month', async () => {
    const { service, prisma, adsSpend } = build();
    jest.useFakeTimers().setSystemTime(new Date('2026-09-15T00:00:00.000Z'));
    prisma.expense.findMany.mockResolvedValue([
      {
        amount: new Prisma.Decimal('100'),
        spentAt: new Date('2026-08-05T00:00:00.000Z'),
      },
    ]);
    adsSpend.getMonthly.mockResolvedValue({
      byMonth: new Map([
        ['2026-08', new Prisma.Decimal('40')],
        ['2026-09', new Prisma.Decimal('10')],
      ]),
      unconverted: [],
    });

    const result = await service.trend('store-1', { months: 2 });

    expect(result.points).toEqual([
      { month: '2026-08', total: '140.00' },
      { month: '2026-09', total: '10.00' },
    ]);
    jest.useRealTimers();
  });

  it('adSpend returns the platform and account breakdown', async () => {
    const { service, adsSpend } = build();
    adsSpend.getTotals.mockResolvedValue({
      currency: 'MAD',
      spend: new Prisma.Decimal('100'),
      results: 4,
      costPerResult: new Prisma.Decimal('25'),
      byPlatform: [
        { platform: 'META', spend: new Prisma.Decimal('100'), results: 4 },
      ],
      accounts: [
        {
          connectionId: 'conn-1',
          platform: 'META',
          accountName: 'Account A',
          accountCurrency: 'USD',
          spendInAccountCurrency: new Prisma.Decimal('10'),
          spend: new Prisma.Decimal('100'),
          results: 4,
        },
      ],
      unconverted: [],
      dataUpdatedAt: new Date('2026-10-18T06:20:00.000Z'),
    });

    const result = await service.adSpend('store-1', {});

    expect(result).toEqual({
      currency: 'MAD',
      spend: '100.00',
      results: 4,
      costPerResult: '25.00',
      byPlatform: [{ platform: 'META', spend: '100.00', results: 4 }],
      accounts: [
        {
          connectionId: 'conn-1',
          platform: 'META',
          accountName: 'Account A',
          accountCurrency: 'USD',
          spendInAccountCurrency: '10.00',
          spend: '100.00',
          results: 4,
        },
      ],
      unconverted: [],
      dataUpdatedAt: '2026-10-18T06:20:00.000Z',
    });
  });

  it('adSpend rejects dateFrom after dateTo', async () => {
    const { service } = build();
    await expect(
      service.adSpend('store-1', {
        dateFrom: '2026-10-10',
        dateTo: '2026-10-01',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('trend: fills every month in range, including ones with zero activity', async () => {
    const { service, prisma } = build();
    const now = new Date('2026-09-15T00:00:00.000Z');
    prisma.expense.findMany.mockResolvedValue([
      {
        amount: new Prisma.Decimal('100'),
        spentAt: new Date('2026-08-05T00:00:00.000Z'),
      },
      {
        amount: new Prisma.Decimal('50'),
        spentAt: new Date('2026-08-20T00:00:00.000Z'),
      },
      // September deliberately has nothing.
    ]);
    jest.useFakeTimers().setSystemTime(now);

    const result = await service.trend('store-1', { months: 3 });

    expect(result.points).toEqual([
      { month: '2026-07', total: '0.00' },
      { month: '2026-08', total: '150.00' },
      { month: '2026-09', total: '0.00' },
    ]);
    // Last month (Sep, 0) vs prior (Aug, 150) -> down, not null (150 wasn't zero).
    expect(result.trend).toEqual({ changePercent: -100, direction: 'down' });
    jest.useRealTimers();
  });

  it('treats a date-only dateTo as the full UTC calendar day', async () => {
    const { service, prisma } = build();
    prisma.expense.findMany.mockResolvedValue([]);
    prisma.expense.count.mockResolvedValue(0);
    prisma.expense.aggregate.mockResolvedValue({ _sum: { amount: null } });
    await service.list('store-1', { dateTo: '2026-08-31' });
    expect(prisma.expense.findMany.mock.calls[0][0].where.spentAt).toEqual({
      lt: new Date('2026-09-01T00:00:00.000Z'),
    });
  });

  it('returns one store-scoped expense for the details screen', async () => {
    const { service, prisma } = build();
    const row = {
      id: 'exp-1',
      title: 'Packaging',
      amount: decimal('10'),
      paymentMethod: ExpensePaymentMethod.CASH,
      spentAt: new Date('2026-08-31'),
      notes: null,
      receiptUrl: null,
      category: CATEGORY,
      staffMemberId: null,
      salaryPayment: null,
      createdAt: new Date(),
    };
    prisma.expense.findFirst.mockResolvedValue(row);
    expect((await service.details('store-1', 'exp-1')).id).toBe('exp-1');
    expect(prisma.expense.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'exp-1', storeId: 'store-1' } }),
    );
  });
});
