import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { MerchantPurchaseSource, Prisma } from '@prisma/client';
import { PurchasesService } from './purchases.service';

const ACCESS = {
  storeId: 'store-1',
  userId: 'user-1',
  baseCurrency: 'MAD',
} as never;

type Data = Record<string, unknown>;

function purchaseRow(data: Data) {
  return {
    id: 'mp-new',
    source: MerchantPurchaseSource.MANUAL,
    warehouseProductId: null,
    warehouseVariantId: null,
    packagingMaterialId: null,
    shopProductId: null,
    imageUrl: null,
    notes: null,
    stockAdded: false,
    expenseId: null,
    createdAt: new Date('2026-01-02'),
    purchaseDate: new Date('2026-01-01'),
    ...data,
    expense: data.expenseId
      ? { id: data.expenseId, paymentMethod: 'CASH', receiptUrl: null }
      : null,
    image: (data.image as { id: string } | undefined) ?? null,
  };
}

function firstArg(mock: jest.Mock): Data {
  return (mock.mock.calls as Data[][])[0]?.[0];
}

function build() {
  const balance = {
    id: 'bal-1',
    locationId: 'loc-1',
    onHand: 10,
    reserved: 0,
    damaged: 0,
    incoming: 0,
  };
  const findPurchase = jest.fn<Promise<Data | null>, []>();
  let created: Data = {};
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    merchantPurchase: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: findPurchase,
      groupBy: jest.fn().mockResolvedValue([]),
      create: jest.fn(({ data }: { data: Data }) => {
        created = data;
        return Promise.resolve(purchaseRow(data));
      }),
      findUniqueOrThrow: jest.fn(() => Promise.resolve(purchaseRow(created))),
      update: jest.fn(async ({ data }: { data: Data }) =>
        purchaseRow({ ...(await findPurchase()), ...data }),
      ),
      delete: jest.fn(),
    },
    warehouseProduct: { findFirst: jest.fn(), findMany: jest.fn() },
    packagingMaterial: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
    },
    store: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({ baseCurrency: 'MAD' }),
    },
    expenseCategory: {
      findFirst: jest.fn().mockResolvedValue({ id: 'cat-purchases' }),
      create: jest.fn(),
    },
    expense: {
      create: jest.fn().mockResolvedValue({ id: 'expense-1' }),
      update: jest.fn(),
      delete: jest.fn(),
    },
    mediaAsset: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    inventoryItem: {
      findFirst: jest.fn().mockResolvedValue({ id: 'inv-1' }),
      upsert: jest.fn().mockResolvedValue({ id: 'inv-new' }),
    },
    inventoryBalance: {
      findFirst: jest.fn().mockResolvedValue(balance),
      update: jest.fn(),
    },
    inventoryMovement: {
      create: jest.fn(({ data }: { data: Data }) => Promise.resolve(data)),
    },
    warehouseLocation: { upsert: jest.fn() },
  };
  const $transaction = jest.fn((fn: (tx: typeof prisma) => unknown) =>
    fn(prisma),
  );
  const media = { deleteAttachedAsset: jest.fn().mockResolvedValue(undefined) };
  const service = new PurchasesService(
    { ...prisma, $transaction } as never,
    media as never,
  );
  return { service, prisma, balance, media };
}

const cable = {
  id: 'wp1',
  name: 'Cable',
  kind: 'STANDARD',
  media: [],
  variants: [{ id: 'var-1', inventoryItem: { id: 'inv-1' } }],
};

function listRow(data: Data) {
  return purchaseRow({
    unitLabel: 'piece',
    quantity: 1,
    unitPrice: new Prisma.Decimal(10),
    totalCost: new Prisma.Decimal(10),
    currency: 'MAD',
    productName: 'Box',
    ...data,
  });
}

describe('PurchasesService.list', () => {
  const totals = [
    {
      source: MerchantPurchaseSource.SHOP,
      count: 3,
      quantity: BigInt(4),
      // A Shop order priced in USD counts its store-currency expense amount.
      total: new Prisma.Decimal('350.5'),
      unconverted: 0,
    },
    {
      source: MerchantPurchaseSource.MANUAL,
      count: 2,
      quantity: BigInt(8),
      total: new Prisma.Decimal(56),
      unconverted: 0,
    },
  ];

  it('returns one card per purchase with Total Purchase Cost and tab counts', async () => {
    const { service, prisma } = build();
    prisma.$queryRaw.mockResolvedValue(totals);
    prisma.merchantPurchase.findMany.mockResolvedValue([
      listRow({
        id: 'a',
        source: MerchantPurchaseSource.SHOP,
        shopProductId: 'p1',
      }),
      listRow({ id: 'b', productName: 'Tape', image: { id: 'img-1' } }),
    ]);
    prisma.merchantPurchase.groupBy.mockResolvedValue([
      { currency: 'MAD', _sum: { totalCost: new Prisma.Decimal(100) } },
      { currency: 'USD', _sum: { totalCost: new Prisma.Decimal(20) } },
    ]);

    const result = await service.list(ACCESS, {});

    expect(result.summary).toMatchObject({
      totalPurchaseCost: '406.50',
      currency: 'MAD',
      itemCount: 12,
      purchaseCount: 5,
      unconvertedCount: 0,
      counts: { all: 5, external: 2, inApp: 3 },
      // Previous fields stay for older builds.
      totalSpent: null,
      totalItems: 12,
    });
    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({
      id: 'a',
      tab: 'IN_APP',
      sourceLabel: 'In App',
      itemType: 'PACKAGING',
      editable: false,
    });
    expect(result.items[1]).toMatchObject({
      id: 'b',
      tab: 'EXTERNAL',
      sourceLabel: 'External',
      itemType: 'OTHER',
      imageUrl: '/purchases/b/image',
    });
    expect(result.pagination).toEqual({
      total: 5,
      page: 1,
      limit: 50,
      totalPages: 1,
    });
  });

  it('EXTERNAL limits rows and the total but keeps every tab count', async () => {
    const { service, prisma } = build();
    prisma.$queryRaw.mockResolvedValue(totals);
    const result = await service.list(ACCESS, { tab: 'EXTERNAL' });
    expect(firstArg(prisma.merchantPurchase.findMany)).toMatchObject({
      where: { storeId: 'store-1', source: MerchantPurchaseSource.MANUAL },
    });
    expect(result.summary).toMatchObject({
      totalPurchaseCost: '56.00',
      itemCount: 8,
      purchaseCount: 2,
      counts: { all: 5, external: 2, inApp: 3 },
    });
  });

  it('keeps the old tab names as aliases', async () => {
    const { service, prisma } = build();
    await service.list(ACCESS, { tab: 'FROM_SHOP' });
    await service.list(ACCESS, { tab: 'IN_APP' });
    await service.list(ACCESS, { tab: 'MANUAL' });
    const sources = (
      prisma.merchantPurchase.findMany.mock.calls as Data[][]
    ).map((c) => (c[0].where as Data).source);
    expect(sources).toEqual([
      MerchantPurchaseSource.SHOP,
      MerchantPurchaseSource.SHOP,
      MerchantPurchaseSource.MANUAL,
    ]);
  });

  it('filters calendar days in the phone timezone (Asia/Dubai, UTC+4)', async () => {
    const { service, prisma } = build();
    await service.list(ACCESS, {
      from: '2026-03-10',
      to: '2026-03-10',
      timezone: 'Asia/Dubai',
    });
    expect(firstArg(prisma.merchantPurchase.findMany)).toMatchObject({
      where: {
        purchaseDate: {
          gte: new Date('2026-03-09T20:00:00.000Z'),
          lt: new Date('2026-03-10T20:00:00.000Z'),
        },
      },
    });
  });

  it('rejects from after to', async () => {
    const { service } = build();
    await expect(
      service.list(ACCESS, { from: '2026-03-11', to: '2026-03-10' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('is an empty 200 for a store without purchases', async () => {
    const { service } = build();
    const result = await service.list(ACCESS, {});
    expect(result.items).toEqual([]);
    expect(result.summary).toMatchObject({
      totalPurchaseCost: '0.00',
      itemCount: 0,
      counts: { all: 0, external: 0, inApp: 0 },
      totalSpent: '0.00',
    });
  });
});

describe('PurchasesService.create (Add Purchase by name)', () => {
  it('records name, photo and receipt as a cost only, without touching stock', async () => {
    const { service, prisma } = build();
    const result = await service.create(ACCESS, {
      productName: '  Tape rolls  ',
      quantity: 3,
      unitPrice: 2.5,
      purchaseDate: '2026-01-01',
      timezone: 'Asia/Dubai',
      imageAssetId: 'img-1',
      receiptAssetId: 'receipt-1',
      supplierName: 'Market stall',
    });

    expect(firstArg(prisma.merchantPurchase.create)).toMatchObject({
      data: {
        productName: 'Tape rolls',
        warehouseProductId: null,
        warehouseVariantId: null,
        packagingMaterialId: null,
        stockAdded: false,
        supplierName: 'Market stall',
        unitLabel: 'piece',
        // 1 January in Dubai starts at 20:00 UTC the day before.
        purchaseDate: new Date('2025-12-31T20:00:00.000Z'),
      },
    });
    expect(firstArg(prisma.expense.create)).toMatchObject({
      data: {
        title: 'Purchase — Tape rolls',
        amount: new Prisma.Decimal('7.5'),
      },
    });
    const attaches = (prisma.mediaAsset.updateMany.mock.calls as Data[][]).map(
      (c) => c[0],
    );
    const attachOf = (id: string) =>
      attaches.find((a) => (a.where as Data | undefined)?.id === id);
    expect(attachOf('receipt-1')).toMatchObject({
      where: { purpose: 'RECEIPT' },
    });
    expect(attachOf('img-1')).toMatchObject({
      where: { purpose: 'PURCHASE_IMAGE' },
      data: { merchantPurchaseId: 'mp-new' },
    });
    expect(prisma.inventoryMovement.create).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      itemType: 'OTHER',
      tab: 'EXTERNAL',
      stockAdded: false,
      totalCost: '7.50',
    });
  });

  it('refuses to add stock for a purchase recorded by name', async () => {
    const { service } = build();
    await expect(
      service.create(ACCESS, {
        productName: 'Tape',
        quantity: 1,
        unitPrice: 1,
        purchaseDate: '2026-01-01',
        addToStock: true,
      }),
    ).rejects.toThrow(/can’t add stock/);
  });

  it('needs a name when no item is linked', async () => {
    const { service } = build();
    await expect(
      service.create(ACCESS, {
        quantity: 1,
        unitPrice: 1,
        purchaseDate: '2026-01-01',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects an expired or foreign photo upload', async () => {
    const { service, prisma } = build();
    prisma.mediaAsset.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.create(ACCESS, {
        productName: 'Tape',
        quantity: 1,
        unitPrice: 1,
        purchaseDate: '2026-01-01',
        imageAssetId: 'img-x',
      }),
    ).rejects.toThrow(/Upload it again/);
  });
});

describe('PurchasesService.create (legacy item link)', () => {
  it('rejects bundles — purchases are recorded for the products inside them', async () => {
    const { service, prisma } = build();
    prisma.warehouseProduct.findFirst.mockResolvedValue({
      ...cable,
      kind: 'BUNDLE',
    });
    await expect(
      service.create(ACCESS, {
        warehouseProductId: 'wp1',
        quantity: 1,
        unitPrice: 10,
        purchaseDate: '2026-01-01',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects a purchase date in the future', async () => {
    const { service, prisma } = build();
    prisma.warehouseProduct.findFirst.mockResolvedValue(cable);
    const farFuture = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    await expect(
      service.create(ACCESS, {
        warehouseProductId: 'wp1',
        quantity: 1,
        unitPrice: 10,
        purchaseDate: farFuture,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects a product and a packaging item together', async () => {
    const { service } = build();
    await expect(
      service.create(ACCESS, {
        warehouseProductId: 'wp1',
        packagingMaterialId: 'pm1',
        quantity: 1,
        unitPrice: 1,
        purchaseDate: '2026-01-01',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('asks for the variant when the product has several', async () => {
    const { service, prisma } = build();
    prisma.warehouseProduct.findFirst.mockResolvedValue({
      ...cable,
      variants: [
        { id: 'var-1', inventoryItem: { id: 'inv-1' } },
        { id: 'var-2', inventoryItem: { id: 'inv-2' } },
      ],
    });
    await expect(
      service.create(ACCESS, {
        warehouseProductId: 'wp1',
        quantity: 1,
        unitPrice: 1,
        purchaseDate: '2026-01-01',
      }),
    ).rejects.toThrow(/choose which one/);
  });

  it('records the expense, adds the units to stock and returns the group key', async () => {
    const { service, prisma } = build();
    prisma.warehouseProduct.findFirst.mockResolvedValue(cable);

    const result = await service.create(ACCESS, {
      warehouseProductId: 'wp1',
      quantity: 3,
      unitPrice: 12.5,
      purchaseDate: '2026-01-01',
      paymentMethod: 'BANK',
    });

    expect(firstArg(prisma.expense.create)).toMatchObject({
      data: {
        storeId: 'store-1',
        categoryId: 'cat-purchases',
        title: 'Purchase — Cable',
        amount: new Prisma.Decimal('37.5'),
        paymentMethod: 'BANK',
      },
    });
    expect(firstArg(prisma.merchantPurchase.create)).toMatchObject({
      data: {
        warehouseProductId: 'wp1',
        warehouseVariantId: 'var-1',
        stockAdded: true,
        expenseId: 'expense-1',
        currency: 'MAD',
      },
    });
    expect(firstArg(prisma.inventoryMovement.create)).toMatchObject({
      data: {
        inventoryItemId: 'inv-1',
        type: 'PURCHASE_RECEIVED',
        quantityDelta: 3,
        resultingQuantity: 13,
        referenceType: 'MERCHANT_PURCHASE',
        referenceId: 'mp-new',
      },
    });
    expect(result).toMatchObject({
      groupKey: 'm_wp1~MAD',
      itemType: 'PRODUCT',
      totalCost: '37.50',
      stockAdded: true,
      expenseId: 'expense-1',
    });
  });

  it('leaves stock alone when addToStock is off', async () => {
    const { service, prisma } = build();
    prisma.warehouseProduct.findFirst.mockResolvedValue(cable);
    await service.create(ACCESS, {
      warehouseProductId: 'wp1',
      quantity: 3,
      unitPrice: 1,
      purchaseDate: '2026-01-01',
      addToStock: false,
    });
    expect(firstArg(prisma.merchantPurchase.create)).toMatchObject({
      data: { stockAdded: false },
    });
    expect(prisma.inventoryMovement.create).not.toHaveBeenCalled();
    expect(prisma.expense.create).toHaveBeenCalled();
  });

  it('buys packaging into its own stock, with its unit and the receipt on the expense', async () => {
    const { service, prisma } = build();
    prisma.packagingMaterial.findFirst.mockResolvedValue({
      id: 'pm1',
      name: 'Tape',
      unit: 'ROLLS',
      imageObjectName: null,
      inventoryItem: null,
    });

    const result = await service.create(ACCESS, {
      packagingMaterialId: 'pm1',
      quantity: 4,
      unitPrice: 2,
      purchaseDate: '2026-01-01',
      receiptAssetId: 'receipt-1',
    });

    expect(firstArg(prisma.mediaAsset.updateMany)).toMatchObject({
      where: { id: 'receipt-1', storeId: 'store-1', purpose: 'RECEIPT' },
      data: { expenseId: 'expense-1' },
    });
    expect(firstArg(prisma.inventoryItem.upsert)).toMatchObject({
      where: { packagingMaterialId: 'pm1' },
    });
    expect(firstArg(prisma.inventoryMovement.create)).toMatchObject({
      data: { inventoryItemId: 'inv-new', quantityDelta: 4 },
    });
    expect(result).toMatchObject({
      groupKey: 'p_pm1~MAD',
      itemType: 'PACKAGING',
      unitLabel: 'roll',
      quantityLabel: '4 roll',
    });
  });
});

describe('PurchasesService editing rules', () => {
  const manual = {
    id: 'mp1',
    storeId: 'store-1',
    source: MerchantPurchaseSource.MANUAL,
    warehouseProductId: 'wp1',
    warehouseVariantId: 'var-1',
    packagingMaterialId: null,
    productName: 'Cable',
    unitLabel: 'piece',
    quantity: 2,
    unitPrice: new Prisma.Decimal(10),
    purchaseDate: new Date('2026-01-01'),
    notes: null,
    stockAdded: true,
    expenseId: 'expense-1',
    createdByUserId: 'user-1',
    currency: 'MAD',
  };

  it('refuses to edit or delete a Zomaal Shop purchase', async () => {
    const { service, prisma } = build();
    prisma.merchantPurchase.findFirst.mockResolvedValue({
      id: 'mp1',
      source: MerchantPurchaseSource.SHOP,
    });
    await expect(
      service.update('store-1', 'mp1', { quantity: 5 }),
    ).rejects.toThrow(ForbiddenException);
    await expect(service.remove('store-1', 'mp1')).rejects.toThrow(
      ForbiddenException,
    );
    expect(prisma.merchantPurchase.update).not.toHaveBeenCalled();
    expect(prisma.merchantPurchase.delete).not.toHaveBeenCalled();
  });

  it('moves stock by the difference and keeps the expense in step', async () => {
    const { service, prisma } = build();
    prisma.merchantPurchase.findFirst.mockResolvedValue(manual);

    const result = await service.update('store-1', 'mp1', { quantity: 4 });

    expect(firstArg(prisma.inventoryMovement.create)).toMatchObject({
      data: { inventoryItemId: 'inv-1', quantityDelta: 2 },
    });
    expect(firstArg(prisma.expense.update)).toMatchObject({
      where: { id: 'expense-1' },
      data: { amount: new Prisma.Decimal(40) },
    });
    expect(result.totalCost).toBe('40.00');
  });

  it('refuses to reduce a purchase whose stock is already reserved', async () => {
    const { service, prisma, balance } = build();
    prisma.merchantPurchase.findFirst.mockResolvedValue(manual);
    balance.onHand = 2;
    balance.reserved = 2;
    await expect(
      service.update('store-1', 'mp1', { quantity: 1 }),
    ).rejects.toThrow(ConflictException);
    await expect(service.remove('store-1', 'mp1')).rejects.toThrow(
      ConflictException,
    );
  });

  it('deleting removes the stock it added, its expense and receipt', async () => {
    const { service, prisma, media } = build();
    prisma.merchantPurchase.findFirst.mockResolvedValue(manual);
    prisma.mediaAsset.findUnique.mockResolvedValue({ id: 'receipt-1' });

    await service.remove('store-1', 'mp1');

    expect(firstArg(prisma.inventoryMovement.create)).toMatchObject({
      data: { quantityDelta: -2, resultingQuantity: 8 },
    });
    expect(prisma.merchantPurchase.delete).toHaveBeenCalledWith({
      where: { id: 'mp1' },
    });
    expect(prisma.expense.delete).toHaveBeenCalledWith({
      where: { id: 'expense-1' },
    });
    expect(media.deleteAttachedAsset).toHaveBeenCalledWith('receipt-1');
  });

  it('does not touch stock for purchases recorded without it', async () => {
    const { service, prisma } = build();
    prisma.merchantPurchase.findFirst.mockResolvedValue({
      ...manual,
      stockAdded: false,
    });
    await service.update('store-1', 'mp1', { quantity: 9 });
    await service.remove('store-1', 'mp1');
    expect(prisma.inventoryMovement.create).not.toHaveBeenCalled();
  });
});

describe('PurchasesService editing a purchase recorded by name', () => {
  const named = {
    id: 'mp2',
    storeId: 'store-1',
    source: MerchantPurchaseSource.MANUAL,
    warehouseProductId: null,
    warehouseVariantId: null,
    packagingMaterialId: null,
    productName: 'Tape',
    unitLabel: 'piece',
    quantity: 2,
    unitPrice: new Prisma.Decimal(10),
    purchaseDate: new Date('2026-01-01'),
    notes: null,
    stockAdded: false,
    expenseId: 'expense-2',
    createdByUserId: 'user-1',
    currency: 'MAD',
    supplierName: null,
    invoiceNumber: null,
  };

  it('renames it and keeps the expense title in step', async () => {
    const { service, prisma } = build();
    prisma.merchantPurchase.findFirst.mockResolvedValue(named);
    const result = await service.update('store-1', 'mp2', {
      productName: 'Bubble wrap',
      supplierName: 'Any supplier',
    });
    expect(firstArg(prisma.expense.update)).toMatchObject({
      data: { title: 'Purchase — Bubble wrap' },
    });
    expect(result).toMatchObject({
      productName: 'Bubble wrap',
      supplierName: 'Any supplier',
    });
    expect(prisma.inventoryMovement.create).not.toHaveBeenCalled();
  });

  it('replaces the photo and deletes the old one after saving', async () => {
    const { service, prisma, media } = build();
    prisma.merchantPurchase.findFirst.mockResolvedValue(named);
    prisma.mediaAsset.findUnique.mockImplementation(
      ({ where }: { where: Data }) =>
        Promise.resolve(where.merchantPurchaseId ? { id: 'img-old' } : null),
    );
    await service.update('store-1', 'mp2', { imageAssetId: 'img-new' });
    expect(prisma.mediaAsset.update).toHaveBeenCalledWith({
      where: { id: 'img-old' },
      data: { merchantPurchaseId: null },
    });
    expect(firstArg(prisma.mediaAsset.updateMany)).toMatchObject({
      where: { id: 'img-new', purpose: 'PURCHASE_IMAGE' },
      data: { merchantPurchaseId: 'mp2' },
    });
    expect(media.deleteAttachedAsset).toHaveBeenCalledWith('img-old');
  });

  it('does not rename a purchase linked to a product', async () => {
    const { service, prisma } = build();
    prisma.merchantPurchase.findFirst.mockResolvedValue({
      ...named,
      warehouseProductId: 'wp1',
      warehouseVariantId: 'var-1',
    });
    await expect(
      service.update('store-1', 'mp2', { productName: 'Other' }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('PurchasesService.productOptions', () => {
  it('lists products with variants and packaging with its unit', async () => {
    const { service, prisma } = build();
    prisma.warehouseProduct.findMany.mockResolvedValue([
      {
        id: 'wp1',
        name: 'Cable',
        media: [],
        variants: [
          {
            id: 'var-1',
            title: 'Default',
            price: new Prisma.Decimal(20),
            costPrice: new Prisma.Decimal(8),
            inventoryItem: {
              balances: [{ onHand: 5, reserved: 1, damaged: 0 }],
            },
          },
        ],
      },
    ]);
    prisma.packagingMaterial.findMany.mockResolvedValue([
      {
        id: 'pm1',
        name: 'Box',
        unit: 'PIECES',
        imageObjectName: null,
        inventoryItem: null,
      },
    ]);

    const options = await service.productOptions('store-1');

    expect(options.map((o) => [o.itemType, o.name])).toEqual([
      ['PACKAGING', 'Box'],
      ['PRODUCT', 'Cable'],
    ]);
    expect(options[1]).toMatchObject({
      stock: 4,
      costPrice: '8.00',
      variants: [{ id: 'var-1', stock: 4 }],
    });
    expect(options[0]).toMatchObject({ unit: 'PIECES', stock: 0 });
  });

  it('filters by type', async () => {
    const { service, prisma } = build();
    await service.productOptions('store-1', undefined, 'PACKAGING');
    expect(prisma.warehouseProduct.findMany).not.toHaveBeenCalled();
  });
});
