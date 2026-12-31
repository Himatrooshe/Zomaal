import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Storage } from '@google-cloud/storage';
import {
  EcommercePlatform,
  MediaAssetPurpose,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import request from 'supertest';
import { StoreAccessService } from '../src/access/store-access.service';
import { PermissionGuard } from '../src/access/permission.guard';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../src/common/validation-pipe.options';
import type { PrismaService } from '../src/prisma/prisma.service';
import { withOrderTransaction } from '../src/prisma/order-transaction';
import { ProductController } from '../src/warehouse/product.controller';
import { ProductService } from '../src/warehouse/product.service';
import { ProductStockService } from '../src/warehouse/product-stock.service';
import { ProductComparisonPdfService } from '../src/warehouse/product-comparison-pdf.service';
import { WarehouseStoreService } from '../src/warehouse/warehouse-store.service';
import { BarcodeService } from '../src/warehouse/barcode.service';
import { MediaService } from '../src/warehouse/media.service';
import { isWriteConflict } from '../src/warehouse/inventory-balance.util';
import { InventoryService } from '../src/warehouse/inventory.service';
import { PackagingService } from '../src/warehouse/packaging.service';
import type {
  ProductFilterCountsResponseDto,
  ProductStockDetailResponseDto,
  ProductStockListResponseDto,
  ProductStockSummaryResponseDto,
} from '../src/warehouse/dto/product-stock-response.dto';
import type {
  ProductComparisonResponseDto,
  ProductPerformanceResponseDto,
} from '../src/warehouse/dto/product-response.dto';

// Explicit opt-in to a disposable local database. Never use DATABASE_URL.
const url = process.env.PRODUCTS_TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;

type ProductBody = Awaited<ReturnType<ProductService['get']>>;

postgres('Products, stock views, delete and compare with PostgreSQL', () => {
  let db: PrismaClient;
  let pool: Pool;
  let app: INestApplication;
  let server: Server;
  let service: ProductService;
  let inventory: InventoryService;
  let owner: string;
  let storeId: string;
  let categoryId: string;
  let otherCategoryId: string;
  let connectionId: string;
  let bucketSpy: jest.SpyInstance;

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) ||
      !/(?:test|_ci$)/.test(parsed.pathname)
    ) {
      throw new Error(
        'PRODUCTS_TEST_DATABASE_URL must identify a dedicated local test database',
      );
    }
    pool = new Pool({ connectionString: url, max: 5 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    owner = (
      await db.user.create({
        data: { phone: `products-updates-${randomUUID()}` },
      })
    ).id;
    storeId = (
      await db.store.create({
        data: {
          userId: owner,
          ownerName: 'QA',
          businessName: 'Products updates',
          address: 'Test',
          city: 'Test',
          country: 'MA',
          baseCurrency: 'MAD',
        },
      })
    ).id;
    await db.user.update({
      where: { id: owner },
      data: { activeStoreId: storeId },
    });
    categoryId = (
      await db.productCategory.create({
        data: { storeId, name: 'Category one', slug: 'category-one' },
      })
    ).id;
    otherCategoryId = (
      await db.productCategory.create({
        data: { storeId, name: 'Category two', slug: 'category-two' },
      })
    ).id;
    connectionId = (
      await db.ecommerceConnection.create({
        data: {
          storeId,
          platform: EcommercePlatform.MANUAL,
          externalAccountId: `products-updates-${randomUUID()}`,
        },
      })
    ).id;

    const prisma = db as PrismaService;
    const access = new StoreAccessService(prisma);
    const stores = new WarehouseStoreService(access);
    bucketSpy = jest.spyOn(Storage.prototype, 'bucket').mockReturnValue({
      file: () => ({ delete: jest.fn().mockResolvedValue(undefined) }),
    } as never);
    const media = new MediaService(
      prisma,
      new ConfigService({ PRODUCT_IMAGE_BUCKET: 'test-only' }),
      stores,
    );
    service = new ProductService(
      prisma,
      stores,
      new BarcodeService(prisma, stores),
      {} as never,
      {} as never,
      {} as never,
      media,
    );
    inventory = new InventoryService(prisma, stores);
    const moduleRef = await Test.createTestingModule({
      controllers: [ProductController],
      providers: [
        { provide: ProductService, useValue: service },
        {
          provide: ProductStockService,
          useValue: new ProductStockService(prisma, stores),
        },
        { provide: ProductComparisonPdfService, useValue: {} },
        { provide: StoreAccessService, useValue: access },
        PermissionGuard,
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          context
            .switchToHttp()
            .getRequest<{ user: { userId: string } }>().user = {
            userId: owner,
          };
          return true;
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
  }, 30000);

  afterAll(async () => {
    if (app) await app.close();
    bucketSpy?.mockRestore();
    if (db) {
      await db.inventoryMovement.deleteMany({
        where: { inventoryItem: { storeId } },
      });
      await db.productBundleComponent.deleteMany({
        where: { bundleProduct: { storeId } },
      });
      await db.user.deleteMany({ where: { id: owner } });
      await db.$disconnect();
    }
    if (pool) await pool.end();
  });

  async function upload() {
    return db.mediaAsset.create({
      data: {
        storeId,
        purpose: MediaAssetPurpose.PRODUCT_MAIN,
        objectName: `test-${randomUUID()}`,
        originalName: 'fixture.png',
        checksum: 'test-fixture-checksum',
        contentType: 'image/png',
        sizeBytes: 1,
        expiresAt: new Date(Date.now() + 3600000),
      },
    });
  }

  /** Two-variant product: S (cost 30) and M (cost 40). */
  async function product(
    stock: [number, number] = [0, 0],
    name = `Product ${randomUUID()}`,
    category = categoryId,
  ) {
    const image = await upload();
    return service.create(owner, {
      idempotencyKey: randomUUID(),
      name,
      categoryId: category,
      mainImageUploadId: image.id,
      basePrice: 100,
      costPrice: 30,
      stockQuantity: 0,
      options: [{ name: 'Size', values: ['S', 'M'] }],
      variants: [
        {
          optionValues: ['S'],
          price: 100,
          costPrice: 30,
          stockQuantity: stock[0],
          sku: `S-${randomUUID()}`,
        },
        {
          optionValues: ['M'],
          price: 120,
          costPrice: 40,
          stockQuantity: stock[1],
          sku: `M-${randomUUID()}`,
        },
      ],
    });
  }

  async function adjust(
    itemId: string,
    bucket: 'ON_HAND' | 'DAMAGED' | 'INCOMING' | 'RESERVED',
    quantityDelta: number,
  ) {
    await inventory.adjust(owner, itemId, {
      bucket,
      quantityDelta,
      reason: 'Test fixture',
      idempotencyKey: randomUUID(),
    });
  }

  async function order(
    lines: Array<{
      variantId: string | null;
      quantity: number;
      total: number;
      condition?: string;
      allocations?: Prisma.InputJsonValue;
    }>,
    processedAt = new Date(),
  ) {
    return db.ecommerceOrder.create({
      data: {
        connectionId,
        externalOrderId: `order-${randomUUID()}`,
        orderName: `T-${randomUUID()}`,
        status: 'CLOSED',
        financialStatus: 'PAID',
        fulfillmentStatus: 'fulfilled',
        currency: 'MAD',
        grossSales: 0,
        discounts: 0,
        refunds: 0,
        netSales: 0,
        shipping: 0,
        tax: 0,
        totalCollected: 0,
        providerCreatedAt: processedAt,
        providerUpdatedAt: processedAt,
        processedAt,
        lines: {
          create: lines.map((line, index) => ({
            externalLineId: `line-${index}`,
            name: 'Test line',
            quantity: line.quantity,
            unitPrice: line.total / line.quantity,
            totalPrice: line.total,
            currency: 'MAD',
            warehouseVariantId: line.variantId,
            condition: line.condition ?? null,
            conditionAllocations: line.allocations ?? Prisma.DbNull,
          })),
        },
      },
    });
  }

  function snapshot(
    entries: Array<{
      condition: string;
      quantity: number;
      units: { inventoryItemId: string; quantity: number }[];
    }>,
  ): Prisma.InputJsonValue {
    return {
      version: 1,
      completed: true,
      expectedQuantity: entries.reduce((sum, entry) => sum + entry.quantity, 0),
      loss: '0',
      entries: entries.map((entry) => ({
        componentVariantId: null,
        quantity: entry.quantity,
        condition: entry.condition,
        damageCost: null,
        unitCost: '0',
        saleValue: '0',
        physicalQuantity: entry.quantity,
        units: entry.units,
      })),
    };
  }

  it('returns zeros and empty lists before anything exists', async () => {
    const summary = await request(server)
      .get('/warehouse/products/stock-summary')
      .expect(200);
    expect(summary.body as ProductStockSummaryResponseDto).toMatchObject({
      currency: 'MAD',
      productCount: 0,
      totalStock: { units: 0, value: '0.00', unvaluedUnits: 0 },
      wastedStock: { units: 0, value: '0.00' },
      incomingStock: { units: 0 },
      returnedStock: { units: 0 },
    });
    for (const view of ['wasted', 'incoming', 'returned']) {
      const list = await request(server)
        .get(`/warehouse/products/stock/${view}`)
        .expect(200);
      const listBody = list.body as ProductStockListResponseDto;
      expect(listBody.data).toEqual([]);
      expect(listBody.pagination.total).toBe(0);
    }
    await request(server).get('/warehouse/products/stock/unknown').expect(400);
  });

  it('builds the four cards, lists and details from buckets and verified returns', async () => {
    const p = await product([10, 4]);
    const [s, m] = p.variants;
    await adjust(s.inventoryItemId!, 'DAMAGED', 2);
    await adjust(m.inventoryItemId!, 'INCOMING', 6);
    // Verified return with allocations: 3 S came back (1 damaged), 1 M lost.
    await order([
      {
        variantId: s.id,
        quantity: 3,
        total: 300,
        condition: 'MIXED',
        allocations: snapshot([
          {
            condition: 'GOOD',
            quantity: 2,
            units: [{ inventoryItemId: s.inventoryItemId!, quantity: 2 }],
          },
          {
            condition: 'DAMAGED',
            quantity: 1,
            units: [{ inventoryItemId: s.inventoryItemId!, quantity: 1 }],
          },
        ]),
      },
      {
        variantId: m.id,
        quantity: 1,
        total: 120,
        condition: 'LOST',
        allocations: snapshot([
          {
            condition: 'LOST',
            quantity: 1,
            units: [{ inventoryItemId: m.inventoryItemId!, quantity: 1 }],
          },
        ]),
      },
    ]);
    // Older line with only a whole-line condition, no allocation snapshot.
    await order([
      { variantId: m.id, quantity: 2, total: 240, condition: 'RETURNED' },
    ]);
    // Sold and unverified lines never count.
    await order([
      { variantId: s.id, quantity: 5, total: 500, condition: 'SOLD' },
      { variantId: s.id, quantity: 5, total: 500 },
    ]);

    const summary = (
      await request(server).get('/warehouse/products/stock-summary').expect(200)
    ).body as ProductStockSummaryResponseDto;
    expect(summary.productCount).toBe(1);
    expect(summary.totalStock).toEqual({
      units: 14,
      value: '460.00',
      unvaluedUnits: 0,
    });
    expect(summary.wastedStock).toMatchObject({
      units: 3,
      value: '100.00',
      damaged: { units: 2, value: '60.00' },
      missing: { units: 1, value: '40.00' },
    });
    expect(summary.incomingStock).toMatchObject({ units: 6, value: '240.00' });
    expect(summary.returnedStock).toMatchObject({ units: 5, value: '170.00' });

    const wasted = (
      await request(server).get('/warehouse/products/stock/wasted').expect(200)
    ).body as ProductStockListResponseDto;
    expect(wasted.data).toEqual([
      expect.objectContaining({
        productId: p.id,
        units: 3,
        value: '100.00',
        price: '100.00',
      }),
    ]);

    const detail = (
      await request(server)
        .get(`/warehouse/products/${p.id}/stock/wasted`)
        .expect(200)
    ).body as ProductStockDetailResponseDto;
    expect(detail.variants).toEqual([
      expect.objectContaining({
        variantId: s.id,
        units: 2,
        damagedUnits: 2,
        missingUnits: 0,
        value: '60.00',
      }),
      expect.objectContaining({
        variantId: m.id,
        units: 1,
        damagedUnits: 0,
        missingUnits: 1,
        value: '40.00',
      }),
    ]);
    expect(detail.damaged).toMatchObject({ units: 2, value: '60.00' });
    expect(detail.missing).toMatchObject({ units: 1, value: '40.00' });

    const returned = (
      await request(server)
        .get(`/warehouse/products/${p.id}/stock/returned`)
        .expect(200)
    ).body as ProductStockDetailResponseDto;
    expect(returned.variants.map((v: { units: number }) => v.units)).toEqual([
      3, 2,
    ]);
    expect(returned.damaged).toBeNull();

    const incoming = (
      await request(server)
        .get(`/warehouse/products/${p.id}/stock/incoming`)
        .expect(200)
    ).body as ProductStockDetailResponseDto;
    expect(incoming.total).toMatchObject({ units: 6, value: '240.00' });

    const body = (await request(server).get(`/warehouse/products/${p.id}`))
      .body as ProductBody;
    expect(body.variants[1].inventory).toMatchObject({
      incoming: 6,
      value: '160.00',
    });
    expect(body.hasVariants).toBe(true);
    expect(body.trackingCode).toBeNull();
    expect(body.variants[0].productCode).toMatch(/^[A-Z0-9]{8}$/);
    expect(body.source).toBe('MANUAL');
    expect(body.editLocked).toBe(false);
  });

  it('expands an older pack return line to its component units', async () => {
    const component = await product([0, 0]);
    const image = await upload();
    const pack = await service.createBundle(owner, {
      idempotencyKey: randomUUID(),
      name: `Pack ${randomUUID()}`,
      categoryId,
      mainImageUploadId: image.id,
      price: 150,
      components: [{ variantId: component.variants[0].id, quantity: 2 }],
    });
    await order([
      {
        variantId: pack.variants[0].id,
        quantity: 3,
        total: 450,
        condition: 'GOOD',
      },
    ]);
    const detail = (
      await request(server)
        .get(`/warehouse/products/${component.id}/stock/returned`)
        .expect(200)
    ).body as ProductStockDetailResponseDto;
    expect(detail.variants[0].units).toBe(6);
    expect(pack.trackingCode).toBe(pack.variants[0].productCode);
  });

  it('counts filter options with the usual facet rule', async () => {
    const a = await product([20, 20], `Facet ${randomUUID()}`);
    await product([0, 0], `Facet ${randomUUID()}`);
    const c = await product([20, 20], `Facet ${randomUUID()}`, otherCategoryId);
    await service.archive(owner, c.id);
    const counts = (
      await request(server)
        .get('/warehouse/products/filter-counts')
        .query({ search: 'Facet' })
        .expect(200)
    ).body as ProductFilterCountsResponseDto;
    expect(counts.allProducts).toBe(2);
    expect(counts.stockStatus).toEqual({
      IN_STOCK: 1,
      LOW_STOCK: 0,
      OUT_OF_STOCK: 1,
    });
    expect(counts.archived).toBe(1);
    expect(counts.categories).toEqual(
      expect.arrayContaining([
        { id: categoryId, name: 'Category one', count: 2 },
        { id: otherCategoryId, name: 'Category two', count: 0 },
      ]),
    );
    const inStock = (
      await request(server)
        .get('/warehouse/products/filter-counts')
        .query({ search: 'Facet', stockStatus: 'IN_STOCK' })
        .expect(200)
    ).body as ProductFilterCountsResponseDto;
    expect(inStock.allProducts).toBe(1);
    expect(inStock.stockStatus.OUT_OF_STOCK).toBe(1);
    const list = await service.list(owner, {
      search: 'Facet',
      stockStatus: 'IN_STOCK' as never,
    });
    expect(list.data.map((row) => row.id)).toEqual([a.id]);
  });

  it('updates stock per variant in one journaled, retry-safe save', async () => {
    const p = await product([5, 5]);
    const body = {
      variants: [
        { variantId: p.variants[0].id, quantity: 12 },
        { variantId: p.variants[1].id, quantity: 5 },
      ],
      reason: 'Stock count',
      idempotencyKey: `count-${randomUUID()}`,
    };
    const first = await request(server)
      .put(`/warehouse/products/${p.id}/stock`)
      .send(body)
      .expect(200);
    expect(
      (first.body as ProductBody).variants.map(
        (v: { inventory: { onHand: number } }) => v.inventory.onHand,
      ),
    ).toEqual([12, 5]);
    await request(server)
      .put(`/warehouse/products/${p.id}/stock`)
      .send(body)
      .expect(200);
    const movements = await db.inventoryMovement.findMany({
      where: {
        inventoryItemId: p.variants[0].inventoryItemId!,
        referenceType: 'ABSOLUTE_STOCK_UPDATE',
      },
    });
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({
      type: 'MANUAL_ADJUSTMENT',
      quantityDelta: 7,
      resultingQuantity: 12,
    });
    // Unchanged variant writes no journal row.
    expect(
      await db.inventoryMovement.count({
        where: {
          inventoryItemId: p.variants[1].inventoryItemId!,
          referenceType: 'ABSOLUTE_STOCK_UPDATE',
        },
      }),
    ).toBe(0);
    const other = await product();
    await request(server)
      .put(`/warehouse/products/${p.id}/stock`)
      .send({
        ...body,
        variants: [{ variantId: other.variants[0].id, quantity: 1 }],
      })
      .expect(400);
  });

  /** Runs `change` around the next transaction (or around every one). */
  function interfere(
    step: 'before it starts' | 'after its snapshot',
    change: () => Promise<unknown>,
    always = false,
  ) {
    type Work = (tx: Prisma.TransactionClient) => Promise<unknown>;
    const real = db.$transaction.bind(db) as unknown as (
      work: Work,
      options: object,
    ) => Promise<unknown>;
    const spy = jest.spyOn(db, '$transaction');
    const run = async (work: Work, options: object) => {
      if (step === 'before it starts') {
        await change();
        return real(work, options);
      }
      return real(async (tx) => {
        // The first statement fixes what this transaction can see.
        await tx.$queryRaw`SELECT 1 FROM "InventoryBalance" LIMIT 1`;
        await change();
        return work(tx);
      }, options);
    };
    if (always) spy.mockImplementation(run);
    else spy.mockImplementationOnce(run);
    return spy;
  }

  describe('deleting a product while something else changes', () => {
    const remove = (id: string) =>
      request(server).delete(`/warehouse/products/${id}`);
    const writeOffs = (productId: string) =>
      db.inventoryMovement.findMany({
        where: { referenceType: 'PRODUCT_DELETED', referenceId: productId },
        select: { bucket: true, quantityDelta: true },
      });

    it('reads the stock again when it changed in between', async () => {
      const p = await product([8, 0]);
      const itemId = p.variants[0].inventoryItemId!;
      const spy = interfere('after its snapshot', () =>
        adjust(itemId, 'ON_HAND', 2),
      );
      try {
        await remove(p.id).expect(200);
      } finally {
        spy.mockRestore();
      }
      expect(await writeOffs(p.id)).toEqual([
        { bucket: 'ON_HAND', quantityDelta: -10 },
      ]);
    });

    it('refuses when the stock was reserved in between', async () => {
      const p = await product([8, 0]);
      const itemId = p.variants[0].inventoryItemId!;
      const spy = interfere('after its snapshot', () =>
        adjust(itemId, 'RESERVED', 1),
      );
      try {
        const refused = await remove(p.id).expect(409);
        expect(refused.body).toMatchObject({
          reason: 'PRODUCT_STOCK_RESERVED',
        });
      } finally {
        spy.mockRestore();
      }
      expect(await writeOffs(p.id)).toEqual([]);
      await request(server).get(`/warehouse/products/${p.id}`).expect(200);
    });

    it('refuses when the product was put in a pack in between', async () => {
      const p = await product([1, 0]);
      const spy = interfere('before it starts', async () => {
        const pack = await db.warehouseProduct.create({
          data: { storeId, name: 'Test pack', kind: 'BUNDLE' },
        });
        await db.productBundleComponent.create({
          data: {
            bundleProductId: pack.id,
            componentVariantId: p.variants[0].id,
            quantity: 1,
            position: 0,
          },
        });
      });
      try {
        const refused = await remove(p.id).expect(409);
        expect(refused.body).toMatchObject({ reason: 'PRODUCT_IN_PACK' });
      } finally {
        spy.mockRestore();
        // Its variant could not be cleaned up while a pack uses it.
        await db.productBundleComponent.deleteMany({
          where: { componentVariantId: p.variants[0].id },
        });
      }
      expect(await writeOffs(p.id)).toEqual([]);
    });

    it('answers 200 or a clear 409, never 500, and keeps stock and journal equal', async () => {
      const answers: Record<string, number> = {};
      for (let round = 0; round < 25; round += 1) {
        const p = await product([8, 6]);
        const itemIds = p.variants.map((v) => v.inventoryItemId!);
        await adjust(itemIds[0], 'DAMAGED', 2);
        await adjust(itemIds[1], 'INCOMING', 3);
        const change = async (itemId: string, reserve: boolean) => {
          for (let i = 0; i < 4; i += 1) {
            // These may lose against each other; only the delete is judged.
            await adjust(itemId, 'ON_HAND', 1).catch(() => undefined);
            if (reserve && i === 1)
              await adjust(itemId, 'RESERVED', 1).catch(() => undefined);
          }
        };
        const [response] = await Promise.all([
          remove(p.id),
          change(itemIds[0], false),
          change(itemIds[1], round % 2 === 1),
        ]);
        expect([200, 409]).toContain(response.status);
        const body = response.body as { reason?: string; message?: string };
        const answer =
          response.status === 200 ? '200' : (body.reason ?? body.message ?? '');
        answers[answer] = (answers[answer] ?? 0) + 1;
        expect([
          '200',
          'PRODUCT_STOCK_RESERVED',
          'Inventory changed concurrently; retry the request',
        ]).toContain(answer);

        const row = await db.warehouseProduct.findUniqueOrThrow({
          where: { id: p.id },
        });
        expect(row.deletedAt !== null).toBe(response.status === 200);
        const written = await writeOffs(p.id);
        if (response.status === 409) expect(written).toEqual([]);
        for (const inventoryItemId of itemIds) {
          const balance = await db.inventoryBalance.findFirstOrThrow({
            where: { inventoryItemId },
          });
          const journal = await db.inventoryMovement.groupBy({
            by: ['bucket'],
            where: { inventoryItemId },
            _sum: { quantityDelta: true },
          });
          const total = (bucket: string) =>
            journal.find((entry) => entry.bucket === bucket)?._sum
              .quantityDelta ?? 0;
          expect({
            onHand: total('ON_HAND'),
            reserved: total('RESERVED'),
            damaged: total('DAMAGED'),
            incoming: total('INCOMING'),
          }).toEqual({
            onHand: balance.onHand,
            reserved: balance.reserved,
            damaged: balance.damaged,
            incoming: balance.incoming,
          });
        }
      }
      console.log('Deletion against stock changes:', answers);
      expect(answers['200']).toBeGreaterThan(0);
    }, 60_000);
  });

  describe('a pack and the deletion of its component', () => {
    const remove = (id: string) =>
      request(server).delete(`/warehouse/products/${id}`);
    // A pack needs two components; this one is never deleted.
    let otherVariantId: string;
    beforeAll(async () => {
      otherVariantId = (await product([1, 0])).variants[0].id;
    });
    const packBody = async (variantId: string) => ({
      idempotencyKey: randomUUID(),
      name: `Pack ${randomUUID()}`,
      categoryId,
      mainImageUploadId: (await upload()).id,
      price: 150,
      components: [
        { variantId, quantity: 2 },
        { variantId: otherVariantId, quantity: 1 },
      ],
    });
    const createPack = async (variantId: string) =>
      request(server)
        .post('/warehouse/products/bundles')
        .send(await packBody(variantId));
    const editPack = async (id: string, variantId: string) => {
      const pack = await db.warehouseProduct.findUniqueOrThrow({
        where: { id },
      });
      return request(server)
        .patch(`/warehouse/products/${id}`)
        .send({
          version: pack.version,
          bundleComponents: [
            { variantId, quantity: 1 },
            { variantId: otherVariantId, quantity: 1 },
          ],
        });
    };
    const brokenPacks = () =>
      db.productBundleComponent.count({
        where: {
          bundleProduct: { storeId, deletedAt: null },
          componentVariant: { product: { deletedAt: { not: null } } },
        },
      });
    const save = {
      created: (variantId: string) => createPack(variantId),
      edited: async (variantId: string) => {
        const other = await product([1, 0]);
        const pack = await createPack(other.variants[0].id);
        return editPack((pack.body as ProductBody).id, variantId);
      },
    };

    it.each(['created', 'edited'] as const)(
      'pack %s first: the deletion gets 409 PRODUCT_IN_PACK',
      async (how) => {
        const p = await product([3, 0]);
        let saved: request.Response | undefined;
        const spy = interfere('after its snapshot', async () => {
          saved = await save[how](p.variants[0].id);
        });
        let refused: request.Response;
        try {
          refused = await remove(p.id);
        } finally {
          spy.mockRestore();
        }
        expect([200, 201]).toContain(saved?.status);
        expect(refused.status).toBe(409);
        expect(refused.body).toMatchObject({ reason: 'PRODUCT_IN_PACK' });
        expect(await brokenPacks()).toBe(0);
      },
    );

    it.each(['created', 'edited'] as const)(
      'deletion first: the pack being %s gets a clear 400',
      async (how) => {
        const p = await product([3, 0]);
        const variantId = p.variants[0].id;
        let removed: request.Response | undefined;
        let refused: request.Response;
        const change = async () => {
          removed = await remove(p.id);
        };
        // The pack to edit must exist before the interference starts.
        const pack =
          how === 'edited'
            ? await createPack((await product([1, 0])).variants[0].id)
            : null;
        const spy = interfere('after its snapshot', change);
        try {
          refused = pack
            ? await editPack((pack.body as ProductBody).id, variantId)
            : await createPack(variantId);
        } finally {
          spy.mockRestore();
        }
        expect(removed?.status).toBe(200);
        expect(refused.status).toBe(400);
        expect(JSON.stringify(refused.body)).toContain(
          'Every bundle component must be an active standard product',
        );
        expect(await brokenPacks()).toBe(0);
      },
    );

    it('never lets both succeed when they run in parallel', async () => {
      const outcomes: Record<string, number> = {};
      for (let round = 0; round < 20; round += 1) {
        const p = await product([2, 0]);
        const [removed, saved] = await Promise.all([
          remove(p.id),
          createPack(p.variants[0].id),
        ]);
        const reason = (response: request.Response) => {
          const body = response.body as { reason?: string; message?: string };
          return response.status < 300
            ? response.status
            : `${response.status} ${body.reason ?? body.message}`;
        };
        const outcome = `delete ${reason(removed)}, pack ${reason(saved)}`;
        outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
      }
      console.log('Parallel pack and deletion:', outcomes);
      for (const outcome of Object.keys(outcomes))
        expect([
          'delete 200, pack 400 Every bundle component must be an active standard product variant from this store',
          'delete 409 PRODUCT_IN_PACK, pack 201',
        ]).toContain(outcome);
      expect(await brokenPacks()).toBe(0);
    }, 60_000);
  });

  describe('real PostgreSQL conflicts', () => {
    const serializable = {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    };
    const balance = async () => {
      const p = await product([5, 5]);
      return p.variants.map((v) => v.inventoryItemId!);
    };
    const touch = (tx: Prisma.TransactionClient, inventoryItemId: string) =>
      tx.inventoryBalance.updateMany({
        where: { inventoryItemId },
        data: { version: { increment: 1 } },
      });
    const failure = (work: Promise<unknown>) =>
      work.then(
        () => null,
        (error: unknown) => error,
      );

    const conflicts: Record<string, () => Promise<unknown>> = {
      'a model query': async () => {
        const [itemId] = await balance();
        return failure(
          db.$transaction(async (tx) => {
            await tx.inventoryBalance.findMany();
            await touch(db, itemId);
            await touch(tx, itemId);
          }, serializable),
        );
      },
      'a raw query': async () => {
        const [itemId] = await balance();
        return failure(
          db.$transaction(async (tx) => {
            await tx.inventoryBalance.findMany();
            await touch(db, itemId);
            await tx.$queryRaw`SELECT "id" FROM "InventoryBalance" WHERE "inventoryItemId" = ${itemId} FOR UPDATE`;
          }, serializable),
        );
      },
      COMMIT: async () => {
        // Each reads both balances and writes the other one's half.
        const both = await balance();
        const step = async (tx: Prisma.TransactionClient, itemId: string) => {
          await tx.inventoryBalance.findMany({
            where: { inventoryItemId: { in: both } },
          });
          await touch(tx, itemId);
        };
        let reachedCommit = false;
        const error = await failure(
          db.$transaction(async (tx) => {
            await step(tx, both[0]);
            await db.$transaction(
              (other) => step(other, both[1]),
              serializable,
            );
            reachedCommit = true;
          }, serializable),
        );
        expect(reachedCommit).toBe(true);
        return error;
      },
      'a deadlock': async () => {
        const [first, second] = await balance();
        let arrived = 0;
        let open = () => {};
        const bothHoldOne = new Promise<void>((resolve) => (open = resolve));
        const cross = (mine: string, theirs: string) =>
          failure(
            db.$transaction(async (tx) => {
              await touch(tx, mine);
              if (++arrived === 2) open();
              await bothHoldOne;
              await touch(tx, theirs);
            }),
          );
        const errors = await Promise.all([
          cross(first, second),
          cross(second, first),
        ]);
        expect(errors.filter((error) => error === null)).toHaveLength(1);
        return errors.find((error) => error !== null);
      },
    };

    it.each(Object.keys(conflicts))(
      'recognizes a conflict reported by %s',
      async (where) => {
        const error = (await conflicts[where]()) as Error & {
          code?: string;
          meta?: unknown;
        };
        console.log(
          `Raw error from ${where}:`,
          JSON.stringify({
            name: error.name,
            code: error.code,
            message: error.message.trim().split('\n').pop(),
            meta: error.meta,
            cause: error.cause,
          }),
        );
        expect(isWriteConflict(error)).toBe(true);
      },
    );

    const order1 = () =>
      order([{ variantId: null, quantity: 1, total: 10 }]).then((o) => o.id);
    const changeOrder = (id: string) =>
      db.ecommerceOrder.update({
        where: { id },
        data: { fulfillmentStatus: `test-${randomUUID()}` },
      });

    it('runs an order transaction again when its row lock conflicts', async () => {
      const id = await order1();
      const work = jest.fn().mockResolvedValue('done');
      const spy = interfere('after its snapshot', () => changeOrder(id));
      try {
        await expect(
          withOrderTransaction(db as PrismaService, id, work),
        ).resolves.toBe('done');
      } finally {
        spy.mockRestore();
      }
      expect(work).toHaveBeenCalledTimes(1);
    });

    it('answers 409 when an order transaction loses every attempt', async () => {
      const id = await order1();
      const spy = interfere('after its snapshot', () => changeOrder(id), true);
      try {
        await expect(
          withOrderTransaction(db as PrismaService, id, jest.fn()),
        ).rejects.toMatchObject({ status: 409 });
        expect(spy).toHaveBeenCalledTimes(5);
      } finally {
        spy.mockRestore();
      }
    });
  });

  it('soft-deletes a product, keeps its history and frees it from lists', async () => {
    const p = await product([8, 0]);
    const s = p.variants[0];
    await adjust(s.inventoryItemId!, 'DAMAGED', 3);
    await adjust(s.inventoryItemId!, 'INCOMING', 4);
    await order([{ variantId: s.id, quantity: 1, total: 100 }]);
    const packaging = new PackagingService(
      db as PrismaService,
      new WarehouseStoreService(new StoreAccessService(db as PrismaService)),
      {} as never,
    );
    const material = await packaging.create(owner, {
      name: `Box ${randomUUID()}`,
    });
    await db.productPackagingRequirement.create({
      data: {
        productId: p.id,
        packagingMaterialId: material.id,
        quantityPerUnit: 1,
      },
    });

    const response = await request(server)
      .delete(`/warehouse/products/${p.id}`)
      .expect(200);
    expect(response.body as Record<string, unknown>).toMatchObject({
      id: p.id,
      deleted: true,
    });

    await request(server).get(`/warehouse/products/${p.id}`).expect(404);
    await request(server).delete(`/warehouse/products/${p.id}`).expect(404);
    const listed = await service.list(owner, { search: p.name });
    expect(listed.data).toEqual([]);
    const archived = await service.list(owner, {
      search: p.name,
      status: 'ARCHIVED',
    });
    expect(archived.data).toEqual([]);

    const row = await db.warehouseProduct.findUniqueOrThrow({
      where: { id: p.id },
      include: { variants: { orderBy: { position: 'asc' } } },
    });
    expect(row.deletedAt).not.toBeNull();
    expect(row.idempotencyKey).toBeNull();
    expect(row.variants.every((v) => v.sku === null)).toBe(true);
    // Tracking codes stay reserved; order history stays linked.
    expect(row.variants[0].productCode).toBe(s.productCode);
    expect(
      await db.ecommerceOrderLine.count({
        where: { warehouseVariantId: s.id },
      }),
    ).toBe(1);
    const balance = await db.inventoryBalance.findFirstOrThrow({
      where: { inventoryItemId: s.inventoryItemId! },
    });
    expect(balance).toMatchObject({ onHand: 0, damaged: 0, incoming: 0 });
    const writeOffs = await db.inventoryMovement.findMany({
      where: {
        inventoryItemId: s.inventoryItemId!,
        referenceType: 'PRODUCT_DELETED',
      },
      orderBy: { createdAt: 'asc' },
    });
    expect(
      writeOffs.map((m) => [m.bucket, m.quantityDelta, m.resultingQuantity]),
    ).toEqual([
      ['DAMAGED', -3, 0],
      ['INCOMING', -4, 0],
      ['ON_HAND', -8, 0],
    ]);
    // A deleted product no longer blocks archiving its packaging.
    await expect(packaging.archive(owner, material.id)).resolves.toEqual({
      archived: true,
    });
  });

  it('refuses to delete a pack component or a product with reserved stock', async () => {
    const component = await product([5, 0]);
    const image = await upload();
    const pack = await service.createBundle(owner, {
      idempotencyKey: randomUUID(),
      name: `Pack ${randomUUID()}`,
      categoryId,
      mainImageUploadId: image.id,
      price: 150,
      components: [{ variantId: component.variants[0].id, quantity: 1 }],
    });
    const inPack = await request(server)
      .delete(`/warehouse/products/${component.id}`)
      .expect(409);
    expect((inPack.body as { reason: string }).reason).toBe('PRODUCT_IN_PACK');
    await request(server).delete(`/warehouse/products/${pack.id}`).expect(200);
    // Once the pack is deleted the component can go too.
    await request(server)
      .delete(`/warehouse/products/${component.id}`)
      .expect(200);

    const reserved = await product([5, 0]);
    await adjust(reserved.variants[0].inventoryItemId!, 'RESERVED', 2);
    const blocked = await request(server)
      .delete(`/warehouse/products/${reserved.id}`)
      .expect(409);
    expect((blocked.body as { reason: string }).reason).toBe(
      'PRODUCT_STOCK_RESERVED',
    );
    expect(
      (
        await db.warehouseProduct.findUniqueOrThrow({
          where: { id: reserved.id },
        })
      ).deletedAt,
    ).toBeNull();
  });

  it('locks store-managed fields of an imported product', async () => {
    const p = await product([1, 1]);
    await db.warehouseProduct.update({
      where: { id: p.id },
      data: { source: 'SHOPIFY' },
    });
    const current = (await request(server).get(`/warehouse/products/${p.id}`))
      .body as ProductBody;
    expect(current.editLocked).toBe(true);
    const locked = await request(server)
      .patch(`/warehouse/products/${p.id}`)
      .send({ version: current.version, name: 'Changed' })
      .expect(409);
    expect(locked.body as Record<string, unknown>).toMatchObject({
      reason: 'PRODUCT_EDIT_LOCKED',
      lockedFields: ['name'],
    });
    const allowed = await request(server)
      .patch(`/warehouse/products/${p.id}`)
      .send({
        version: current.version,
        categoryId: otherCategoryId,
        variants: [{ id: p.variants[0].id, costPrice: 25 }],
      })
      .expect(200);
    expect((allowed.body as ProductBody).variants[0].costPrice).toBe(25);
    await request(server)
      .put(`/warehouse/products/${p.id}/stock`)
      .send({
        variants: [{ variantId: p.variants[0].id, quantity: 9 }],
        reason: 'Stock count',
        idempotencyKey: `count-${randomUUID()}`,
      })
      .expect(200);
  });

  it('serves All time performance and the 19-row compare with Head to Head', async () => {
    const a = await product();
    const b = await product();
    const old = new Date(Date.UTC(2025, 0, 15, 12));
    const orderA = await order(
      [
        { variantId: a.variants[0].id, quantity: 1, total: 200 },
        { variantId: null, quantity: 1, total: 100 },
      ],
      old,
    );
    await db.ecommerceOrderFinancialEvent.create({
      data: {
        orderId: orderA.id,
        type: 'REVENUE_RECOGNIZED',
        revenue: 300,
        productCost: 30,
        shippingCost: 30,
        damageCost: 0,
        netProfitImpact: 240,
        currency: 'MAD',
        reason: 'Test fixture',
        idempotencyKey: `fixture-${randomUUID()}`,
      },
    });
    await order([{ variantId: b.variants[0].id, quantity: 1, total: 100 }]);
    // Product A advertises through a linked campaign (Ads module link).
    const adsConnection = await db.adsConnection.create({
      data: {
        storeId,
        platform: 'META',
        externalAdvertiserId: `ads-${randomUUID()}`,
        currency: 'MAD',
      },
    });
    const campaign = await db.adsCampaign.create({
      data: {
        connectionId: adsConnection.id,
        externalCampaignId: `campaign-${randomUUID()}`,
        name: 'Test campaign',
        status: 'ACTIVE',
        tracked: true,
        productId: a.id,
        productLinkedAt: new Date(),
      },
    });
    await db.adsMetricSnapshot.create({
      data: {
        campaignId: campaign.id,
        date: old,
        spend: 50,
        clicks: 100,
        impressions: 10000,
        results: 5,
        currency: 'MAD',
      },
    });

    const max = (
      await request(server)
        .get(`/warehouse/products/${a.id}/performance`)
        .query({ period: 'MAX' })
        .expect(200)
    ).body as ProductPerformanceResponseDto;
    expect(max.period).toMatchObject({
      period: 'MAX',
      from: '2025-01-15T00:00:00.000Z',
    });
    expect(max.metrics.totalOrders).toBe(1);
    const week = (
      await request(server)
        .get(`/warehouse/products/${a.id}/performance`)
        .query({ period: '7D' })
        .expect(200)
    ).body as ProductPerformanceResponseDto;
    expect(week.metrics.totalOrders).toBe(0);

    const compare = (
      await request(server)
        .get('/warehouse/products/compare')
        .query({ productAId: a.id, productBId: b.id, period: 'MAX' })
        .expect(200)
    ).body as ProductComparisonResponseDto;
    expect(compare.period.from).toBe('2025-01-15T00:00:00.000Z');
    expect(compare.rows).toHaveLength(19);
    const row = (key: string) =>
      compare.rows.find((entry: { key: string }) => entry.key === key);
    expect(row('shippingCost').productA.value).toBe('20.00');
    expect(row('revenue')).toMatchObject({
      productA: { value: '200.00', score: 66.67 },
      productB: { value: '100.00', score: 33.33 },
    });
    // Linked campaign: spend 50, 100 clicks, 10000 impressions, 5 results.
    expect(row('adSpend').productA.value).toBe('50.00');
    expect(row('linkClicks').productA.value).toBe(100);
    expect(row('cpr').productA.value).toBe('10.00');
    expect(row('cpm').productA.value).toBe('5.00');
    expect(row('ctr').productA.value).toBe(1);
    expect(row('conversionRate').productA.value).toBe(5);
    // Net profit = 200 revenue - 20 shipping - 30 cost - 50 ad spend.
    expect(row('netProfit').productA.value).toBe('100.00');
    // Product B has no linked campaign, so ad rows have no score.
    expect(row('adSpend').productB).toEqual({ value: null, score: null });
    expect(row('adSpend').productA.score).toBeNull();
    expect(compare.headToHead.productA + compare.headToHead.productB).toBe(100);

    // Deleting a product clears its campaign link.
    await service.remove(owner, a.id);
    expect(
      (await db.adsCampaign.findUniqueOrThrow({ where: { id: campaign.id } }))
        .productId,
    ).toBeNull();
    // Deleted products drop out of compare.
    await request(server)
      .get('/warehouse/products/compare')
      .query({ productAId: a.id, productBId: b.id })
      .expect(404);
  });
});
