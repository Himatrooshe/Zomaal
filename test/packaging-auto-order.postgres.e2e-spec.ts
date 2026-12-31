import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaClient, Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import request from 'supertest';
import { StoreAccessService } from '../src/access/store-access.service';
import { PermissionGuard } from '../src/access/permission.guard';
import { JwtAuthGuard } from '../src/auth/guards/jwt-auth.guard';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from '../src/common/validation-pipe.options';
import { signalPackagingStockChanged } from '../src/common/packaging-stock-signal';
import type { CurrencyService } from '../src/currency/currency.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { PackagingController } from '../src/warehouse/packaging.controller';
import { PackagingService } from '../src/warehouse/packaging.service';
import { MediaService } from '../src/warehouse/media.service';
import { WarehouseStoreService } from '../src/warehouse/warehouse-store.service';
import { AddressService } from '../src/zomaal-shop/address.service';
import { CartService } from '../src/zomaal-shop/cart.service';
import { CheckoutService } from '../src/zomaal-shop/checkout.service';
import { PackagingAutoOrderController } from '../src/zomaal-shop/packaging-auto-order.controller';
import {
  PACKAGING_AUTO_ORDER_NOTIFICATION,
  PackagingAutoOrderService,
} from '../src/zomaal-shop/packaging-auto-order.service';
import { ShopOrdersService } from '../src/zomaal-shop/shop-orders.service';
import { ShopSettingsService } from '../src/zomaal-shop/shop-settings.service';

// Explicit opt-in; never fall back to a shared DATABASE_URL.
const url = process.env.PACKAGING_TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;

interface Detail {
  id: string;
  source: string;
  onHand: number;
  available: number;
  shop: {
    shopProductId: string | null;
    shopVariantId: string | null;
    size: string | null;
    colorHex: string | null;
    unitPrice: string | null;
    available: boolean;
    unavailableReason: string | null;
  } | null;
  autoOrder: { enabled: boolean; quantity: number | null };
  autoOrderState: {
    supported: boolean;
    enabled: boolean;
    openOrder: { id: string; orderNumber: string; quantity: number } | null;
    lastAttempt: { status: string; failureCode: string | null } | null;
  };
  created?: boolean;
}

postgres('Packaging Shop links and Auto Order with PostgreSQL', () => {
  let db: PrismaClient, pool: Pool, app: INestApplication, server: Server;
  let owner: string, store: string, category: string;
  let product: string, variant: string, plainProduct: string;
  let packaging: PackagingService,
    addresses: AddressService,
    cart: CartService,
    orders: ShopOrdersService,
    settings: ShopSettingsService,
    autoOrders: PackagingAutoOrderService;
  const users: string[] = [];
  const categories: string[] = [];
  const entitlement = {
    stateForOwner: jest.fn(),
  };

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) ||
      !/(?:test|_ci$)/.test(parsed.pathname)
    )
      throw new Error(
        'PACKAGING_TEST_DATABASE_URL must identify a dedicated local test database',
      );
    pool = new Pool({ connectionString: url, max: 20 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    const prisma = db as PrismaService;
    const access = new StoreAccessService(prisma);
    settings = new ShopSettingsService(prisma);
    cart = new CartService(prisma, settings);
    addresses = new AddressService(prisma);
    packaging = new PackagingService(
      prisma,
      new WarehouseStoreService(access),
      {} as never,
    );
    orders = new ShopOrdersService(prisma, packaging, {
      convertAmount: (amount: Prisma.Decimal.Value) =>
        Promise.resolve(new Prisma.Decimal(amount)),
    } as unknown as CurrencyService);
    const checkout = new CheckoutService(
      prisma,
      settings,
      cart,
      addresses,
      orders,
    );
    autoOrders = new PackagingAutoOrderService(
      prisma,
      checkout,
      entitlement as never,
      packaging,
    );
    const module = await Test.createTestingModule({
      controllers: [PackagingController, PackagingAutoOrderController],
      providers: [
        PermissionGuard,
        { provide: StoreAccessService, useValue: access },
        { provide: PackagingService, useValue: packaging },
        { provide: PackagingAutoOrderService, useValue: autoOrders },
        { provide: MediaService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate(ctx: ExecutionContext) {
          ctx.switchToHttp().getRequest<{ user: { userId: string } }>().user = {
            userId: owner,
          };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.listen(0, '127.0.0.1');
    server = app.getHttpServer() as Server;
  }, 30000);

  beforeEach(async () => {
    entitlement.stateForOwner
      .mockReset()
      .mockResolvedValue({ isReadOnly: false, features: ['shop'] });
    owner = (
      await db.user.create({ data: { phone: `auto-order-${randomUUID()}` } })
    ).id;
    users.push(owner);
    store = (
      await db.store.create({
        data: {
          userId: owner,
          ownerName: 'QA',
          businessName: 'Auto Order tests',
          address: 'Test',
          city: 'Test',
          country: 'Morocco',
          baseCurrency: 'MAD',
        },
      })
    ).id;
    await db.user.update({
      where: { id: owner },
      data: { activeStoreId: store },
    });
    category = (
      await db.shopCategory.create({ data: { name: 'QA', slug: randomUUID() } })
    ).id;
    categories.push(category);
    product = (
      await db.shopProduct.create({
        data: {
          categoryId: category,
          name: 'QA box',
          slug: randomUUID(),
          price: '10.00',
          stock: 500,
          status: 'ACTIVE',
        },
      })
    ).id;
    variant = (
      await db.shopProductVariant.create({
        data: {
          productId: product,
          size: 'M',
          color: 'Brown',
          colorHex: '#000000',
          price: '12.50',
          stock: 500,
        },
      })
    ).id;
    plainProduct = (
      await db.shopProduct.create({
        data: {
          categoryId: category,
          name: 'QA tape',
          slug: randomUUID(),
          price: '3.00',
          stock: 50,
          status: 'ACTIVE',
        },
      })
    ).id;
    await settings.update({
      currency: 'MAD',
      deliveryFee: 0,
      freeDeliveryMinSubtotal: null,
      codEnabled: true,
      codCancellationLimit: 3,
      codCancellationWindowDays: 90,
    });
  });

  afterAll(async () => {
    await app?.close();
    if (db) {
      await db.inventoryMovement.deleteMany({
        where: { inventoryItem: { store: { userId: { in: users } } } },
      });
      await db.user.deleteMany({ where: { id: { in: users } } });
      await db.shopProduct.deleteMany({
        where: { categoryId: { in: categories } },
      });
      await db.shopCategory.deleteMany({ where: { id: { in: categories } } });
      await db.$disconnect();
    }
    await pool?.end();
  });

  async function addAddress() {
    await addresses.create(store, {
      label: 'Home',
      fullName: 'QA Tester',
      phone: '+212600000001',
      country: 'Morocco',
      city: 'Casablanca',
      address: 'Synthetic address',
    });
  }
  async function addShopPackaging(): Promise<Detail> {
    const res = await request(server)
      .post('/warehouse/packaging/shop-items')
      .send({ shopProductId: product, shopVariantId: variant })
      .expect(201);
    return res.body as Detail;
  }
  async function setStock(materialId: string, onHand: number) {
    const item = await db.inventoryItem.findUniqueOrThrow({
      where: { packagingMaterialId: materialId },
      include: { balances: true },
    });
    await db.inventoryBalance.update({
      where: { id: item.balances[0].id },
      data: { onHand },
    });
  }
  async function placed(materialId: string) {
    return db.packagingAutoOrder.findMany({
      where: { packagingMaterialId: materialId, status: 'PLACED' },
      include: { shopOrder: { include: { items: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }
  async function notifications() {
    return db.notification.findMany({
      where: { storeId: store, type: PACKAGING_AUTO_ORDER_NOTIFICATION },
      orderBy: { createdAt: 'asc' },
    });
  }

  it('AO-01 adds a Shop item to packaging before buying, idempotently', async () => {
    const first = await addShopPackaging();
    expect(first).toMatchObject({
      created: true,
      source: 'SHOP',
      onHand: 0,
      available: 0,
      shop: {
        shopProductId: product,
        shopVariantId: variant,
        size: 'M',
        colorHex: '#000000',
        unitPrice: '12.50',
        available: true,
        unavailableReason: null,
      },
      autoOrder: { enabled: false, quantity: null },
      autoOrderState: { supported: true, openOrder: null, lastAttempt: null },
    });
    const again = await addShopPackaging();
    expect(again).toMatchObject({ id: first.id, created: false });

    // A product with variants needs one; unknown products are 404.
    await request(server)
      .post('/warehouse/packaging/shop-items')
      .send({ shopProductId: product })
      .expect(400);
    await request(server)
      .post('/warehouse/packaging/shop-items')
      .send({ shopProductId: randomUUID() })
      .expect(404);
    const plain = await request(server)
      .post('/warehouse/packaging/shop-items')
      .send({ shopProductId: plainProduct })
      .expect(201);
    expect((plain.body as Detail).shop).toMatchObject({
      shopProductId: plainProduct,
      shopVariantId: null,
      unitPrice: '3.00',
    });

    // A later delivery credits the same item (same catalog key).
    await packaging.creditDeliveredPurchase(store, {
      zomaalShopVariantId: variant,
      name: 'QA box',
      quantity: 40,
      deliveryReference: randomUUID(),
    });
    const after = await request(server)
      .get(`/warehouse/packaging/${first.id}`)
      .expect(200);
    expect((after.body as Detail).onHand).toBe(40);
    expect(
      await db.packagingMaterial.count({
        where: { storeId: store, zomaalShopVariantId: variant },
      }),
    ).toBe(1);
  });

  it('AO-02 summary counts chips and the reorder banner; empty list is 200', async () => {
    expect(
      (await request(server).get('/warehouse/packaging').expect(200)).body,
    ).toEqual([]);
    const a = await addShopPackaging(); // 0 stock: out of stock
    const manual = await db.packagingMaterial.create({
      data: { storeId: store, name: 'QA manual', minimumLevel: 5 },
    });
    await db.inventoryItem.create({
      data: {
        storeId: store,
        kind: 'PACKAGING_MATERIAL',
        packagingMaterialId: manual.id,
        balances: {
          create: {
            location: {
              connect: {
                storeId_code: { storeId: store, code: 'MAIN' },
              },
            },
            onHand: 3,
          },
        },
      },
    });
    const summary = await request(server)
      .get('/warehouse/packaging/summary')
      .expect(200);
    expect(summary.body).toEqual({
      total: 2,
      inStock: 0,
      lowStock: 1,
      outOfStock: 1,
      needsReorder: 2,
      autoOrderEnabled: 0,
    });
    const list = (await request(server).get('/warehouse/packaging').expect(200))
      .body as Detail[];
    expect(list.find((m) => m.id === a.id)?.shop?.size).toBe('M');
    expect(list.find((m) => m.id === manual.id)?.shop).toBeNull();
  });

  it('AO-03 only Shop packaging can auto order, and it needs a quantity', async () => {
    const manual = await db.packagingMaterial.create({
      data: { storeId: store, name: 'QA manual' },
    });
    await request(server)
      .put(`/warehouse/packaging/${manual.id}/auto-order`)
      .send({ enabled: true, quantity: 10 })
      .expect(400);
    const shop = await addShopPackaging();
    await request(server)
      .put(`/warehouse/packaging/${shop.id}/auto-order`)
      .send({ enabled: true })
      .expect(400);
    await request(server)
      .put(`/warehouse/packaging/${shop.id}/auto-order`)
      .send({ enabled: true, quantity: 0 })
      .expect(400);
    await request(server)
      .put(`/warehouse/packaging/${randomUUID()}/auto-order`)
      .send({ enabled: false })
      .expect(404);
  });

  it('AO-04 turning it on at low stock places one COD order to the default address, leaving the cart alone', async () => {
    await addAddress();
    await cart.addItem(store, { productId: plainProduct, quantity: 2 });
    const shop = await addShopPackaging();

    const res = await request(server)
      .put(`/warehouse/packaging/${shop.id}/auto-order`)
      .send({ enabled: true, quantity: 100 })
      .expect(200);
    const body = res.body as Detail;
    expect(body.autoOrder).toEqual({ enabled: true, quantity: 100 });
    expect(body.autoOrderState.openOrder).toMatchObject({ quantity: 100 });
    expect(body.autoOrderState.lastAttempt).toMatchObject({ status: 'PLACED' });

    const attempts = await placed(shop.id);
    expect(attempts).toHaveLength(1);
    const order = attempts[0].shopOrder!;
    expect(order).toMatchObject({
      status: 'PENDING',
      paymentMethod: 'COD',
      placedByUserId: null,
      shipCity: 'Casablanca',
      currency: 'MAD',
    });
    expect(order.total.toString()).toBe('1250');
    expect(order.items).toHaveLength(1);
    expect(order.items[0]).toMatchObject({
      productId: product,
      variantId: variant,
      quantity: 100,
    });
    expect(
      (
        await db.shopProductVariant.findUniqueOrThrow({
          where: { id: variant },
        })
      ).stock,
    ).toBe(400);
    // The merchant's own cart is untouched.
    expect(await db.shopCartItem.count({ where: { storeId: store } })).toBe(1);
    const notes = await notifications();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      severity: 'INFO',
      category: 'INVENTORY',
      entityType: 'PACKAGING_MATERIAL',
      entityId: shop.id,
    });
  });

  it('AO-05 concurrent checks never place a second order while one is open', async () => {
    await addAddress();
    const shop = await addShopPackaging();
    await db.packagingMaterial.update({
      where: { id: shop.id },
      data: { autoOrderEnabled: true, autoOrderQuantity: 20 },
    });
    const outcomes = await Promise.all(
      Array.from({ length: 5 }, () =>
        autoOrders.evaluateMaterial(store, shop.id),
      ),
    );
    expect(outcomes.filter((o) => o === 'PLACED')).toHaveLength(1);
    expect(outcomes.filter((o) => o === 'OPEN_ORDER')).toHaveLength(4);
    expect(await placed(shop.id)).toHaveLength(1);
  });

  it('AO-06 a cancelled auto-order pauses until stock recovers, then orders again', async () => {
    await addAddress();
    const shop = await addShopPackaging();
    await request(server)
      .put(`/warehouse/packaging/${shop.id}/auto-order`)
      .send({ enabled: true, quantity: 10 })
      .expect(200);
    const [first] = await placed(shop.id);
    await orders.cancelByMerchant(store, first.shopOrderId!);

    expect(await autoOrders.evaluateMaterial(store, shop.id)).toBe(
      'PAUSED_AFTER_CANCEL',
    );
    expect(await placed(shop.id)).toHaveLength(1);

    await setStock(shop.id, 50);
    expect(await autoOrders.evaluateMaterial(store, shop.id)).toBe('HEALTHY');
    await setStock(shop.id, 0);
    expect(await autoOrders.evaluateMaterial(store, shop.id)).toBe('PLACED');
    expect(await placed(shop.id)).toHaveLength(2);
  });

  it('AO-07 delivery credits packaging stock and an In App purchase; enough stock stops ordering', async () => {
    await addAddress();
    const shop = await addShopPackaging();
    await db.packagingMaterial.update({
      where: { id: shop.id },
      data: { minimumLevel: 5 },
    });
    await request(server)
      .put(`/warehouse/packaging/${shop.id}/auto-order`)
      .send({ enabled: true, quantity: 30 })
      .expect(200);
    const [attempt] = await placed(shop.id);
    for (const to of ['CONFIRMED', 'SHIPPED', 'DELIVERED'] as const) {
      await orders.advance(attempt.shopOrderId!, to);
    }
    const detail = (
      await request(server).get(`/warehouse/packaging/${shop.id}`).expect(200)
    ).body as Detail;
    expect(detail.onHand).toBe(30);
    expect(detail.autoOrderState.openOrder).toBeNull();
    expect(
      await db.merchantPurchase.count({
        where: { storeId: store, source: 'SHOP' },
      }),
    ).toBe(1);
    expect(await autoOrders.evaluateMaterial(store, shop.id)).toBe('HEALTHY');
    expect(await placed(shop.id)).toHaveLength(1);
  });

  it('AO-08 explains a missing address once, then orders when it is fixed', async () => {
    const shop = await addShopPackaging();
    await request(server)
      .put(`/warehouse/packaging/${shop.id}/auto-order`)
      .send({ enabled: true, quantity: 10 })
      .expect(200);
    expect(await autoOrders.evaluateMaterial(store, shop.id)).toBe(
      'FAILED_ALREADY_REPORTED',
    );
    const failed = await db.packagingAutoOrder.findMany({
      where: { packagingMaterialId: shop.id, status: 'FAILED' },
    });
    expect(failed).toHaveLength(1);
    expect(failed[0].failureCode).toBe('ADDRESS_REQUIRED');
    const notes = await notifications();
    expect(notes).toHaveLength(1);
    expect(notes[0].severity).toBe('WARNING');

    await addAddress();
    expect(await autoOrders.evaluateMaterial(store, shop.id)).toBe('PLACED');
  });

  it('AO-09 reports Shop stock shortage and an inactive subscription without ordering', async () => {
    await addAddress();
    const shop = await addShopPackaging();
    await db.shopProductVariant.update({
      where: { id: variant },
      data: { stock: 3 },
    });
    await db.packagingMaterial.update({
      where: { id: shop.id },
      data: { autoOrderEnabled: true, autoOrderQuantity: 10 },
    });
    expect(await autoOrders.evaluateMaterial(store, shop.id)).toBe('FAILED');
    entitlement.stateForOwner.mockResolvedValue({
      isReadOnly: true,
      features: ['shop'],
    });
    expect(await autoOrders.evaluateMaterial(store, shop.id)).toBe('FAILED');
    const codes = (
      await db.packagingAutoOrder.findMany({
        where: { packagingMaterialId: shop.id },
        orderBy: { createdAt: 'asc' },
      })
    ).map((a) => a.failureCode);
    expect(codes).toEqual(['OUT_OF_STOCK', 'SUBSCRIPTION_INACTIVE']);
    expect(await placed(shop.id)).toHaveLength(0);
    expect(
      (
        await db.shopProductVariant.findUniqueOrThrow({
          where: { id: variant },
        })
      ).stock,
    ).toBe(3);
  });

  it('AO-10 a stock-change signal triggers the check in the background', async () => {
    await addAddress();
    const shop = await addShopPackaging();
    await setStock(shop.id, 50);
    await db.packagingMaterial.update({
      where: { id: shop.id },
      data: {
        autoOrderEnabled: true,
        autoOrderQuantity: 5,
        minimumLevel: 10,
      },
    });
    autoOrders.onModuleInit();
    try {
      await setStock(shop.id, 2);
      signalPackagingStockChanged(store);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect(await placed(shop.id)).toHaveLength(1);
    } finally {
      autoOrders.onModuleDestroy();
    }
  }, 15_000);

  describe('repairing a missed packaging credit', () => {
    const HOUR = 60 * 60 * 1000;
    /** A delivered order: 4 boxes (a variant) and 2 tapes (no variant). */
    async function delivered(
      fail: 'box' | 'all' | 'none' = 'box',
      autoOrderMinStockLevel: number | null = null,
    ) {
      const line = (
        productId: string,
        variantId: string | null,
        quantity: number,
      ) => ({
        productId,
        variantId,
        productName: variantId ? 'QA box' : 'QA tape',
        unitLabel: 'piece',
        unitPrice: 10,
        quantity,
        lineTotal: 10 * quantity,
      });
      const order = await db.shopOrder.create({
        data: {
          storeId: store,
          status: 'SHIPPED',
          paymentMethod: 'COD',
          currency: 'MAD',
          subtotal: 60,
          total: 60,
          shipLabel: 'Home',
          shipName: 'QA Tester',
          shipPhone: '+212600000001',
          shipCountry: 'Morocco',
          shipCity: 'Casablanca',
          shipAddress: 'Synthetic address',
          autoOrderMinStockLevel,
          items: {
            create: [line(product, variant, 4), line(plainProduct, null, 2)],
          },
        },
      });
      const broken = breakCredit(
        (name) => fail === 'all' || (fail === 'box' && name === 'QA box'),
      );
      try {
        await orders.advance(order.id, 'DELIVERED');
      } finally {
        broken.mockRestore();
      }
      return order.id;
    }
    function breakCredit(fails: (name: string) => boolean) {
      const real = packaging.creditDeliveredPurchase.bind(
        packaging,
      ) as PackagingService['creditDeliveredPurchase'];
      return jest
        .spyOn(packaging, 'creditDeliveredPurchase')
        .mockImplementation((storeId, item) =>
          fails(item.name)
            ? Promise.reject(new Error('Synthetic credit failure'))
            : real(storeId, item),
        );
    }
    const material = (catalogId: string) =>
      db.packagingMaterial.findUnique({
        where: {
          storeId_zomaalShopVariantId: {
            storeId: store,
            zomaalShopVariantId: catalogId,
          },
        },
        include: {
          inventoryItem: { include: { balances: true, movements: true } },
        },
      });
    const onHand = async (catalogId: string) =>
      (await material(catalogId))?.inventoryItem?.balances[0]?.onHand ?? null;
    const credits = () =>
      db.inventoryMovement.count({
        where: {
          referenceType: 'ZOMAAL_SHOP_DELIVERY',
          inventoryItem: { storeId: store },
        },
      });
    const deliveredAt = (orderId: string, hoursAgo: number) =>
      db.shopOrder.update({
        where: { id: orderId },
        data: { deliveredAt: new Date(Date.now() - hoursAgo * HOUR) },
      });

    it('adds a missed item once and leaves the credited one alone', async () => {
      await delivered();
      expect(await onHand(variant)).toBeNull();
      expect(await onHand(plainProduct)).toBe(2);

      expect(await orders.repairPackagingCredits()).toEqual({
        repaired: 1,
        failed: 0,
      });
      expect(await onHand(variant)).toBe(4);
      expect(await onHand(plainProduct)).toBe(2);
      expect(await orders.repairPackagingCredits()).toEqual({
        repaired: 0,
        failed: 0,
      });
      expect(await credits()).toBe(2);
    });

    it('adds it once when two repairs run at the same time', async () => {
      await delivered('all');
      const real = packaging.creditDeliveredPurchase.bind(
        packaging,
      ) as PackagingService['creditDeliveredPurchase'];
      // Both repairs have chosen the same items before either adds one.
      let waiting = 0;
      let open = () => {};
      const both = new Promise<void>((resolve) => (open = resolve));
      const spy = jest
        .spyOn(packaging, 'creditDeliveredPurchase')
        .mockImplementation(async (storeId, item) => {
          if (++waiting === 2) open();
          await both;
          return real(storeId, item);
        });
      try {
        await Promise.all([
          orders.repairPackagingCredits(),
          orders.repairPackagingCredits(),
        ]);
      } finally {
        spy.mockRestore();
      }
      expect(await onHand(variant)).toBe(4);
      expect(await onHand(plainProduct)).toBe(2);
      expect(await credits()).toBe(2);
    });

    it('adds nothing after the merchant used or adjusted the stock', async () => {
      await delivered('none');
      const item = (await material(variant))!.inventoryItem!;
      await setStock((await material(variant))!.id, 0);
      await db.inventoryMovement.create({
        data: {
          inventoryItemId: item.id,
          locationId: item.balances[0].locationId,
          type: 'MANUAL_ADJUSTMENT',
          bucket: 'ON_HAND',
          quantityDelta: -4,
          resultingQuantity: 0,
        },
      });
      expect(await orders.repairPackagingCredits()).toEqual({
        repaired: 0,
        failed: 0,
      });
      expect(await onHand(variant)).toBe(0);
    });

    it('adds nothing again after the Shop variant is deleted', async () => {
      await delivered('none');
      await db.shopProductVariant.delete({ where: { id: variant } });
      expect(await orders.repairPackagingCredits()).toEqual({
        repaired: 0,
        failed: 0,
      });
      expect(await material(product)).toBeNull();
      expect(await credits()).toBe(2);
    });

    it('skips items without a Shop product, like the delivery does', async () => {
      const orderId = await delivered('all');
      await db.shopOrderItem.updateMany({
        where: { orderId },
        data: { productId: null, variantId: null },
      });
      expect(await orders.repairPackagingCredits()).toEqual({
        repaired: 0,
        failed: 0,
      });
      expect(await credits()).toBe(0);
    });

    it.each(['CANCELLED', 'SHIPPED'] as const)(
      'gives a %s order nothing',
      async (status) => {
        const orderId = await delivered('all');
        await db.shopOrder.update({ where: { id: orderId }, data: { status } });
        expect(await orders.repairPackagingCredits()).toEqual({
          repaired: 0,
          failed: 0,
        });
        expect(await credits()).toBe(0);
      },
    );

    it('repairs deliveries of the last 3 days only', async () => {
      const orderId = await delivered('all');
      await deliveredAt(orderId, 73);
      expect((await orders.repairPackagingCredits()).repaired).toBe(0);
      await deliveredAt(orderId, 71);
      expect((await orders.repairPackagingCredits()).repaired).toBe(2);
    });

    it('goes on after an item that keeps failing', async () => {
      await delivered('all');
      const broken = breakCredit((name) => name === 'QA box');
      try {
        expect(await orders.repairPackagingCredits()).toEqual({
          repaired: 1,
          failed: 1,
        });
      } finally {
        broken.mockRestore();
      }
      expect(await onHand(plainProduct)).toBe(2);
      expect((await orders.repairPackagingCredits()).repaired).toBe(1);
    });

    it('switches Auto Order on only once the stock is there', async () => {
      await addShopPackaging();
      await delivered('box', 3);
      expect(await material(variant)).toMatchObject({
        autoOrderEnabled: false,
      });
      expect(await material(plainProduct)).toMatchObject({
        autoOrderEnabled: true,
        autoOrderQuantity: 2,
      });
      await orders.repairPackagingCredits();
      expect(await material(variant)).toMatchObject({
        autoOrderEnabled: true,
        autoOrderQuantity: 4,
        minimumLevel: 3,
      });
      expect(await onHand(variant)).toBe(4);
    });
  });

  it('AO-11 the sweep covers every store with Auto Order on', async () => {
    await addAddress();
    const shop = await addShopPackaging();
    await db.packagingMaterial.update({
      where: { id: shop.id },
      data: { autoOrderEnabled: true, autoOrderQuantity: 5 },
    });
    const summary = await autoOrders.runAll();
    expect(summary.placed).toBeGreaterThanOrEqual(1);
    expect(await placed(shop.id)).toHaveLength(1);
  });
});
