import { BadRequestException } from '@nestjs/common';
import {
  EcommerceOrderStatus,
  EcommercePaymentStatus,
  MediaAssetPurpose,
  Prisma,
  WarehouseProductKind,
  WarehouseProductStatus,
} from '@prisma/client';
import {
  CreateWarehouseProductDto,
  ProductPerformancePeriod,
  ProductStockStatus,
} from './dto/product.dto';
import {
  createFingerprint,
  prepareProduct,
  ProductService,
} from './product.service';
import { PrismaService } from '../prisma/prisma.service';
import { WarehouseStoreService } from './warehouse-store.service';
import { BarcodeService } from './barcode.service';
import { ShopifyDataService } from '../shopify/shopify-data.service';
import { YouCanDataService } from '../youcan/youcan-data.service';
import { LightfunnelsDataService } from '../lightfunnels/lightfunnels-data.service';
import { MediaService } from './media.service';

function makeProductService(
  prisma: PrismaService,
  stores: WarehouseStoreService,
  barcodes: BarcodeService = {} as BarcodeService,
  media: MediaService = {
    deleteAttachedAsset: jest.fn(),
  } as unknown as MediaService,
) {
  return new ProductService(
    prisma,
    stores,
    barcodes,
    {
      listProducts: jest.fn(),
      getProductDetails: jest.fn(),
    } as unknown as ShopifyDataService,
    {
      listProducts: jest.fn(),
      getProductDetails: jest.fn(),
    } as unknown as YouCanDataService,
    {
      listProducts: jest.fn(),
      getProductDetails: jest.fn(),
    } as unknown as LightfunnelsDataService,
    media,
  );
}

describe('warehouse product preparation', () => {
  it('creates one default inventory variant for a product without options', () => {
    const result = prepareProduct(baseProduct());

    expect(result.options).toEqual([]);
    expect(result.variants).toEqual([
      expect.objectContaining({
        optionValues: [],
        price: 50,
        costPrice: 25,
        stockQuantity: 10,
        lowStockAlertThreshold: 5,
      }),
    ]);
  });

  it('requires every generated option combination exactly once', () => {
    const input = baseProduct({
      options: [
        { name: 'Size', values: ['M', 'L'] },
        { name: 'Color', values: ['Black', 'White'] },
      ],
      variants: [
        variant(['M', 'Black']),
        variant(['M', 'White']),
        variant(['L', 'Black']),
        variant(['L', 'White']),
      ],
    });

    const result = prepareProduct(input);
    expect(result.variants.map((item) => item.optionValues)).toEqual([
      ['M', 'Black'],
      ['M', 'White'],
      ['L', 'Black'],
      ['L', 'White'],
    ]);
  });

  it('rejects missing and duplicate combinations', () => {
    expect(() =>
      prepareProduct(
        baseProduct({
          options: [{ name: 'Size', values: ['M', 'L'] }],
          variants: [variant(['M'])],
        }),
      ),
    ).toThrow('Exactly 2 variant configurations are required');

    expect(() =>
      prepareProduct(
        baseProduct({
          options: [{ name: 'Size', values: ['M', 'L'] }],
          variants: [variant(['M']), variant(['M'])],
        }),
      ),
    ).toThrow('Duplicate variant combination');
  });

  it('rejects more than 100 generated variants', () => {
    expect(() =>
      prepareProduct(
        baseProduct({
          options: [
            {
              name: 'A',
              values: Array.from({ length: 11 }, (_, index) => `A${index}`),
            },
            {
              name: 'B',
              values: Array.from({ length: 10 }, (_, index) => `B${index}`),
            },
          ],
          variants: [],
        }),
      ),
    ).toThrow(BadRequestException);
  });

  it('creates stable fingerprints and detects changed idempotent requests', () => {
    expect(createFingerprint({ name: 'Box', stock: 10 })).toBe(
      createFingerprint({ stock: 10, name: 'Box' }),
    );
    expect(createFingerprint({ name: 'Box', stock: 10 })).not.toBe(
      createFingerprint({ name: 'Box', stock: 11 }),
    );
  });
});

describe('warehouse product list stock filter', () => {
  function makeService(
    ids: string[] = ['11111111-1111-4111-8111-111111111111'],
  ) {
    const queryRaw = jest.fn().mockResolvedValue(ids.map((id) => ({ id })));
    let capturedFindManyArgs: { where: Record<string, unknown> } | undefined;
    const findMany = jest.fn((args: { where: Record<string, unknown> }) => {
      capturedFindManyArgs = args;
      return Promise.resolve([]);
    });
    const prisma = {
      $queryRaw: queryRaw,
      warehouseProduct: {
        count: jest.fn().mockResolvedValue(1),
        findMany,
      },
    } as unknown as PrismaService;
    const stores = {
      requireStore: jest.fn().mockResolvedValue({ id: 'store-1' }),
    } as unknown as WarehouseStoreService;
    const service = makeProductService(prisma, stores, {} as BarcodeService);
    return {
      service,
      queryRaw,
      getFindManyArgs: () => capturedFindManyArgs,
    };
  }

  it('constrains the paginated query with stock-matching product ids', async () => {
    const { service, queryRaw, getFindManyArgs } = makeService(['p-1', 'p-2']);

    await service.list('user-1', {
      stockStatus: ProductStockStatus.LOW_STOCK,
    });

    expect(queryRaw).toHaveBeenCalledTimes(1);
    const call = getFindManyArgs();
    expect(call).toBeDefined();
    expect(call!.where).toEqual(
      expect.objectContaining({ id: { in: ['p-1', 'p-2'] } }),
    );
  });

  it('skips the stock lookup when stockStatus is omitted', async () => {
    const { service, queryRaw, getFindManyArgs } = makeService();

    await service.list('user-1', {});

    expect(queryRaw).not.toHaveBeenCalled();
    const call = getFindManyArgs();
    expect(call).toBeDefined();
    expect(call!.where.id).toBeUndefined();
  });
});

function costedVariant(
  costPrice: number,
  extras: {
    gift?: { quantity: number; costPrice: number };
    packaging?: { materialId: string; perUnit: number };
  } = {},
) {
  return {
    id: 'variant-1',
    costPrice: new Prisma.Decimal(costPrice),
    inventoryItem: null,
    product: {
      kind: 'STANDARD',
      bundleComponents: [],
      gift: extras.gift
        ? {
            quantity: extras.gift.quantity,
            giftVariant: {
              costPrice: new Prisma.Decimal(extras.gift.costPrice),
              inventoryItem: null,
              product: { kind: 'STANDARD', bundleComponents: [] },
            },
          }
        : null,
      packagingRequirements: extras.packaging
        ? [
            {
              variantId: null,
              quantityPerUnit: extras.packaging.perUnit,
              packagingMaterialId: extras.packaging.materialId,
              packagingMaterial: { inventoryItem: null },
            },
          ]
        : [],
    },
  };
}

describe('warehouse product performance', () => {
  it('returns product-level financial and delivery metrics from matched order lines', async () => {
    const prisma = {
      warehouseProduct: {
        findFirst: jest.fn().mockResolvedValue({ id: 'product-1' }),
      },
      packagingMaterial: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: 'box', storeId: 'store-1', zomaalShopVariantId: 'shop-box' },
          ]),
      },
      merchantPurchase: {
        findFirst: jest
          .fn()
          .mockResolvedValue({ unitPrice: new Prisma.Decimal(5) }),
      },
      ecommerceOrderLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            quantity: 2,
            totalPrice: new Prisma.Decimal(200),
            warehouseVariant: costedVariant(60, {
              gift: { quantity: 1, costPrice: 10 },
              packaging: { materialId: 'box', perUnit: 1 },
            }),
            order: {
              id: 'order-1',
              status: EcommerceOrderStatus.CLOSED,
              financialStatus: EcommercePaymentStatus.PAID,
              fulfillmentStatus: 'FULFILLED',
              shippingCity: 'Casablanca',
              processedAt: new Date('2026-08-10T12:00:00.000Z'),
              providerUpdatedAt: new Date('2026-08-11T12:00:00.000Z'),
              dispatch: null,
            },
          },
        ]),
      },
    } as unknown as PrismaService;
    const stores = {
      requireStore: jest.fn().mockResolvedValue({
        id: 'store-1',
        baseCurrency: 'MAD',
      }),
    } as unknown as WarehouseStoreService;
    const service = makeProductService(prisma, stores, {} as BarcodeService);

    const result = await service.performance('user-1', 'product-1', {
      period: ProductPerformancePeriod.CUSTOM,
      from: '2026-08-10',
      to: '2026-08-10',
    });

    expect(result.metrics).toMatchObject({
      totalOrders: 1,
      deliveredOrders: 1,
      totalUnits: 2,
      totalRevenue: '200.0000',
      totalCost: '120.0000',
      giftCost: '20.0000',
      packagingCost: '10.0000',
      grossProfit: '80.0000',
      netProfit: '50.0000',
      roi: 33.33,
      deliveryRate: 100,
    });
    expect(result.performance).toEqual([
      expect.objectContaining({
        date: '2026-08-10',
        orders: 1,
        revenue: '200.0000',
        profit: '50.0000',
      }),
    ]);
    expect(result.topCities).toEqual([
      { city: 'Casablanca', orders: 1, revenue: '200.0000' },
    ]);
  });
});

describe('warehouse product compare', () => {
  function makeCompareService() {
    const products: Record<
      string,
      { id: string; name: string; media: unknown[] }
    > = {
      'product-a': { id: 'product-a', name: 'Product A', media: [] },
      'product-b': { id: 'product-b', name: 'Product B', media: [] },
    };
    const orderLines: Record<string, unknown[]> = {
      'product-a': [
        {
          quantity: 1,
          totalPrice: new Prisma.Decimal(200),
          warehouseVariant: costedVariant(50),
          order: {
            id: 'order-a1',
            status: EcommerceOrderStatus.CLOSED,
            financialStatus: EcommercePaymentStatus.PAID,
            fulfillmentStatus: 'FULFILLED',
            providerUpdatedAt: new Date('2026-08-11T12:00:00.000Z'),
            dispatch: null,
            lines: [
              { totalPrice: new Prisma.Decimal(200), quantity: 1 },
              { totalPrice: new Prisma.Decimal(100), quantity: 1 },
            ],
            financialEvents: [
              {
                type: 'REVENUE_RECOGNIZED',
                shippingCost: new Prisma.Decimal(30),
              },
            ],
          },
        },
      ],
      'product-b': [
        {
          quantity: 1,
          totalPrice: new Prisma.Decimal(100),
          warehouseVariant: costedVariant(50),
          order: {
            id: 'order-b1',
            status: EcommerceOrderStatus.CLOSED,
            financialStatus: EcommercePaymentStatus.PAID,
            fulfillmentStatus: 'FULFILLED',
            providerUpdatedAt: new Date('2026-08-10T12:00:00.000Z'),
            dispatch: null,
            lines: [],
            financialEvents: [],
          },
        },
      ],
    };
    const prisma = {
      warehouseProduct: {
        findFirst: jest.fn((args: { where: { id: string } }) =>
          Promise.resolve(products[args.where.id] ?? null),
        ),
      },
      adsCampaign: { findMany: jest.fn().mockResolvedValue([]) },
      ecommerceOrderLine: {
        findMany: jest.fn(
          (args: { where: { warehouseVariant: { productId: string } } }) =>
            Promise.resolve(
              orderLines[args.where.warehouseVariant.productId] ?? [],
            ),
        ),
      },
    } as unknown as PrismaService;
    const stores = {
      requireStore: jest.fn().mockResolvedValue({
        id: 'store-1',
        baseCurrency: 'MAD',
      }),
    } as unknown as WarehouseStoreService;
    const service = makeProductService(prisma, stores, {} as BarcodeService);
    return { service, prisma };
  }

  it('returns matched metrics for both products plus the biggest-gap insight', async () => {
    const { service } = makeCompareService();

    const result = await service.compare('user-1', {
      productAId: 'product-a',
      productBId: 'product-b',
      period: ProductPerformancePeriod.CUSTOM,
      from: '2026-08-10',
      to: '2026-08-11',
    });

    expect(result.productA.platform).toBe('WAREHOUSE');
    expect(result.productA.metrics).toMatchObject({
      totalOrders: 1,
      revenue: '200.0000',
      profit: '150.0000',
      avgOrderValue: '200.0000',
      cpo: '50.0000',
    });
    expect(result.productB.platform).toBe('WAREHOUSE');
    expect(result.productB.metrics).toMatchObject({
      totalOrders: 1,
      revenue: '100.0000',
      profit: '50.0000',
    });
    expect(result.insight).toEqual({
      metric: 'profit',
      winner: 'A',
      message: 'Product A has 200% better profit than Product B',
    });
    expect(result.dataUpdatedAt).toBe('2026-08-11T12:00:00.000Z');

    const row = (key: string) => result.rows.find((r) => r.key === key)!;
    expect(result.rows).toHaveLength(19);
    // Order A's 30 courier cost is split by line value: 200 of 300 → 20.
    expect(row('shippingCost')).toMatchObject({
      productA: { value: '20.00', score: 0 },
      productB: { value: '0.00', score: 100 },
    });
    expect(row('income').productA.value).toBe('180.00');
    expect(row('netProfit')).toMatchObject({
      productA: { value: '130.00', score: 72.22 },
      productB: { value: '50.00', score: 27.78 },
    });
    expect(row('profitMargin').productA.value).toBe(65);
    expect(row('totalOrders')).toMatchObject({
      productA: { value: 1, score: 50 },
      productB: { value: 1, score: 50 },
    });
    expect(row('adSpend')).toMatchObject({
      productA: { value: null, score: null },
      productB: { value: null, score: null },
    });
    expect(result.headToHead).not.toBeNull();
    expect(result.headToHead!.scoredRows).toBe(12);
    expect(result.headToHead!.productA + result.headToHead!.productB).toBe(100);
  });

  it('rejects comparing a product against itself without touching the database', async () => {
    const { service, prisma } = makeCompareService();

    await expect(
      service.compare('user-1', {
        productAId: 'product-a',
        productBId: 'product-a',
      }),
    ).rejects.toThrow('Select two different products to compare');
    expect(
      (prisma.warehouseProduct.findFirst as jest.Mock).mock.calls.length,
    ).toBe(0);
  });

  it('404s when either product is not found in the store', async () => {
    const { service } = makeCompareService();

    await expect(
      service.compare('user-1', {
        productAId: 'product-a',
        productBId: 'missing-product',
      }),
    ).rejects.toThrow('Warehouse product missing-product not found');
  });

  it('lists warehouse as always available and e-com only when connected', async () => {
    const { service, prisma } = makeCompareService();
    (prisma as any).ecommerceConnection = {
      findMany: jest.fn().mockResolvedValue([{ platform: 'SHOPIFY' }]),
    };

    const result = await service.listComparePlatforms('user-1');
    expect(result.platforms).toEqual([
      { id: 'WAREHOUSE', label: 'Warehouse', available: true },
      { id: 'SHOPIFY', label: 'Shopify', available: true },
      { id: 'YOUCAN', label: 'YouCan', available: false },
      { id: 'LIGHTFUNNELS', label: 'Lightfunnels', available: false },
    ]);
  });

  it('compares a shopify product by externalProductId with null profit when unlinked', async () => {
    const { service, prisma } = makeCompareService();
    (prisma as any).ecommerceConnection = {
      findFirst: jest.fn().mockResolvedValue({ id: 'conn-1' }),
    };
    (prisma.ecommerceOrderLine.findMany as jest.Mock).mockImplementation(
      (args: {
        where: {
          warehouseVariant?: { productId: string };
          externalProductId?: { in: string[] };
        };
      }) => {
        if (args.where.externalProductId) {
          return Promise.resolve([
            {
              quantity: 1,
              totalPrice: new Prisma.Decimal(80),
              warehouseVariant: null,
              order: {
                id: 'order-s1',
                status: EcommerceOrderStatus.CLOSED,
                financialStatus: EcommercePaymentStatus.PAID,
                fulfillmentStatus: 'FULFILLED',
                providerUpdatedAt: new Date('2026-08-11T12:00:00.000Z'),
                dispatch: null,
                lines: [],
                financialEvents: [],
              },
            },
          ]);
        }
        return Promise.resolve(
          (args.where.warehouseVariant &&
            (
              {
                'product-a': [
                  {
                    quantity: 1,
                    totalPrice: new Prisma.Decimal(200),
                    warehouseVariant: costedVariant(50),
                    order: {
                      id: 'order-a1',
                      status: EcommerceOrderStatus.CLOSED,
                      financialStatus: EcommercePaymentStatus.PAID,
                      fulfillmentStatus: 'FULFILLED',
                      providerUpdatedAt: new Date('2026-08-11T12:00:00.000Z'),
                      dispatch: null,
                      lines: [
                        { totalPrice: new Prisma.Decimal(200), quantity: 1 },
                        { totalPrice: new Prisma.Decimal(100), quantity: 1 },
                      ],
                      financialEvents: [
                        {
                          type: 'REVENUE_RECOGNIZED',
                          shippingCost: new Prisma.Decimal(30),
                        },
                      ],
                    },
                  },
                ],
              } as Record<string, unknown[]>
            )[args.where.warehouseVariant.productId]) ??
            [],
        );
      },
    );

    const result = await service.compare('user-1', {
      platformA: 'WAREHOUSE' as any,
      productAId: 'product-a',
      platformB: 'SHOPIFY' as any,
      productBId: '9172411547890',
      period: ProductPerformancePeriod.CUSTOM,
      from: '2026-08-10',
      to: '2026-08-11',
    });

    expect(result.productB.platform).toBe('SHOPIFY');
    expect(result.productB.metrics.revenue).toBe('80.0000');
    expect(result.productB.metrics.profit).toBeNull();
    expect(result.productB.metrics.cpo).toBeNull();
    expect(result.productA.metrics.profit).toBe('150.0000');
  });
});

describe('warehouse product bundles', () => {
  it('derives bundle cost and available stock from component variants', async () => {
    let capturedVariantData:
      | { costPrice: Prisma.Decimal; productId: string; price: number }
      | undefined;
    const variantCreate = jest.fn(
      (args: {
        data: { costPrice: Prisma.Decimal; productId: string; price: number };
      }) => {
        capturedVariantData = args.data;
        return Promise.resolve({ id: 'bundle-variant' });
      },
    );
    const now = new Date('2026-08-16T00:00:00.000Z');
    const component = (
      id: string,
      productName: string,
      cost: number,
      available: number,
      quantity: number,
    ) => ({
      id: `component-${id}`,
      bundleProductId: 'bundle-1',
      componentVariantId: id,
      quantity,
      position: 0,
      createdAt: now,
      updatedAt: now,
      componentVariant: {
        id,
        title: 'Default',
        sku: id.toUpperCase(),
        costPrice: new Prisma.Decimal(cost),
        product: {
          id: `product-${id}`,
          name: productName,
          status: WarehouseProductStatus.ACTIVE,
        },
        inventoryItem: {
          balances: [
            { onHand: available, reserved: 0, damaged: 0, incoming: 0 },
          ],
        },
      },
    });
    const savedProduct = {
      id: 'bundle-1',
      name: 'Desk Bundle',
      description: null,
      status: WarehouseProductStatus.ACTIVE,
      kind: WarehouseProductKind.BUNDLE,
      version: 1,
      category: null,
      options: [],
      media: [
        {
          id: 'image-1',
          purpose: MediaAssetPurpose.PRODUCT_MAIN,
          position: 0,
          contentType: 'image/png',
        },
      ],
      variants: [
        {
          id: 'bundle-variant',
          title: 'Bundle',
          sku: 'DESK-BUNDLE',
          price: new Prisma.Decimal(199),
          costPrice: new Prisma.Decimal(120),
          lowStockThreshold: 2,
          isDefault: true,
          optionValues: [],
          inventoryItem: null,
          media: [],
        },
      ],
      gift: null,
      packagingRequirements: [],
      bundleComponents: [
        component('variant-a', 'Keyboard', 50, 10, 2),
        component('variant-b', 'Mouse', 20, 3, 1),
      ],
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    };
    const componentFindMany = jest
      .fn()
      .mockResolvedValueOnce([
        { id: 'variant-a', costPrice: new Prisma.Decimal(50) },
        { id: 'variant-b', costPrice: new Prisma.Decimal(20) },
      ])
      .mockResolvedValueOnce([{ id: 'bundle-variant', sku: 'DESK-BUNDLE' }]);
    const tx = {
      warehouseProduct: {
        create: jest.fn().mockResolvedValue({ id: 'bundle-1' }),
        findUniqueOrThrow: jest.fn().mockResolvedValue(savedProduct),
      },
      warehouseVariant: { create: variantCreate, findMany: componentFindMany },
      productBundleComponent: { createMany: jest.fn() },
      mediaAsset: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const prisma = {
      warehouseProduct: { findUnique: jest.fn().mockResolvedValue(null) },
      productCategory: {
        findFirst: jest.fn().mockResolvedValue({ id: 'category-1' }),
      },
      warehouseVariant: { findMany: componentFindMany },
      mediaAsset: { findFirst: jest.fn().mockResolvedValue({ id: 'image-1' }) },
      ecommerceOrderLine: { updateMany: jest.fn() },
      $transaction: jest.fn(
        (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
      ),
    } as unknown as PrismaService;
    const stores = {
      requireStore: jest.fn().mockResolvedValue({ id: 'store-1' }),
    } as unknown as WarehouseStoreService;
    const barcodes = {
      generateProductCodeForStore: jest.fn().mockResolvedValue('PACKCODE1'),
    } as unknown as BarcodeService;
    const service = makeProductService(prisma, stores, barcodes);

    const result = await service.createBundle('user-1', {
      idempotencyKey: 'bundle-create-001',
      name: 'Desk Bundle',
      categoryId: '00000000-0000-4000-8000-000000000001',
      mainImageUploadId: '00000000-0000-4000-8000-000000000002',
      price: 199,
      sku: 'DESK-BUNDLE',
      lowStockAlertThreshold: 2,
      components: [
        { variantId: 'variant-a', quantity: 2 },
        { variantId: 'variant-b', quantity: 1 },
      ],
    });

    expect(capturedVariantData?.productId).toBe('bundle-1');
    expect(capturedVariantData?.price).toBe(199);
    expect(capturedVariantData?.costPrice.toFixed(4)).toBe('120.0000');
    expect(result).toMatchObject({
      kind: WarehouseProductKind.BUNDLE,
      inventory: { onHand: 3, available: 3 },
    });
    expect(result.bundleComponents).toHaveLength(2);
  });
});

describe('warehouse product code backfill', () => {
  it('assigns a code to every variant missing one and counts failures separately', async () => {
    const update = jest.fn().mockResolvedValue({});
    const findMany = jest
      .fn()
      .mockResolvedValue([
        { id: 'variant-1' },
        { id: 'variant-2' },
        { id: 'variant-3' },
      ]);
    const prisma = {
      warehouseVariant: {
        findMany,
        update,
      },
    } as unknown as PrismaService;
    const stores = {} as unknown as WarehouseStoreService;
    const barcodes = {
      generateProductCodeForStore: jest
        .fn()
        .mockResolvedValueOnce('CODE0001')
        .mockResolvedValueOnce('CODE0002')
        .mockRejectedValueOnce(new Error('no unique code available')),
    } as unknown as BarcodeService;
    const service = makeProductService(prisma, stores, barcodes);

    const result = await service.backfillProductCodes('store-1');

    expect(result).toEqual({ processed: 2, skipped: 1 });
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { gt: '' }, storeId: 'store-1', productCode: null },
      }),
    );
    expect(update).toHaveBeenCalledWith({
      where: { id: 'variant-1' },
      data: { productCode: 'CODE0001' },
    });
    expect(update).toHaveBeenCalledWith({
      where: { id: 'variant-2' },
      data: { productCode: 'CODE0002' },
    });
    expect(update).toHaveBeenCalledTimes(2);
  });

  it('is a no-op when every variant already has a product code', async () => {
    const prisma = {
      warehouseVariant: {
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
      },
    } as unknown as PrismaService;
    const stores = {} as unknown as WarehouseStoreService;
    const generateProductCodeForStore = jest.fn();
    const barcodes = {
      generateProductCodeForStore,
    } as unknown as BarcodeService;
    const service = makeProductService(prisma, stores, barcodes);

    const result = await service.backfillProductCodes('store-1');

    expect(result).toEqual({ processed: 0, skipped: 0 });
    expect(generateProductCodeForStore).not.toHaveBeenCalled();
  });
});

function baseProduct(
  overrides: Partial<CreateWarehouseProductDto> = {},
): CreateWarehouseProductDto {
  return {
    idempotencyKey: 'create-product-123',
    name: 'Headphones',
    categoryId: '00000000-0000-4000-8000-000000000001',
    mainImageUploadId: '00000000-0000-4000-8000-000000000002',
    basePrice: 50,
    costPrice: 25,
    stockQuantity: 10,
    ...overrides,
  };
}

function variant(optionValues: string[]) {
  return { optionValues, price: 50, stockQuantity: 10 };
}
