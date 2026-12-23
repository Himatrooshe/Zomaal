import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, ShopOrderStatus, ShopProductStatus } from '@prisma/client';
import { CartService, MAX_LINE_QUANTITY, type CartRow } from './cart.service';

const SETTINGS = {
  currency: 'MAD',
  deliveryFee: new Prisma.Decimal(20),
  freeDeliveryMinSubtotal: null,
};

function build() {
  const prisma = {
    shopCartItem: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
      deleteMany: jest.fn(),
    },
    shopProduct: { findUnique: jest.fn(), findMany: jest.fn() },
    shopOrder: { findFirst: jest.fn() },
    packagingMaterial: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const settings = { get: jest.fn().mockResolvedValue(SETTINGS) };
  const service = new CartService(
    {
      ...prisma,
      $transaction: (fn: (tx: typeof prisma) => unknown) => fn(prisma),
    } as never,
    settings as never,
  );
  return { service, prisma, settings };
}

function row(overrides: Record<string, unknown> = {}): CartRow {
  return {
    id: 'row-1',
    storeId: 'store-1',
    productId: 'p1',
    variantId: null,
    quantity: 2,
    createdAt: new Date(),
    updatedAt: new Date(),
    variant: null,
    product: {
      id: 'p1',
      name: 'Box',
      unitLabel: 'piece',
      status: ShopProductStatus.ACTIVE,
      stock: 10,
      price: new Prisma.Decimal(10),
      compareAtPrice: null,
      category: { isActive: true },
      images: [],
      variants: [],
    },
    ...overrides,
  } as unknown as CartRow;
}

describe('CartService.evaluate', () => {
  it('flags UNAVAILABLE when the product is not active', () => {
    const { service } = build();
    const [line] = service.evaluate([
      row({ product: { ...row().product, status: ShopProductStatus.DRAFT } }),
    ]);
    expect(line.problem).toBe('UNAVAILABLE');
  });

  it('flags UNAVAILABLE when the category is inactive', () => {
    const { service } = build();
    const [line] = service.evaluate([
      row({ product: { ...row().product, category: { isActive: false } } }),
    ]);
    expect(line.problem).toBe('UNAVAILABLE');
  });

  it('flags UNAVAILABLE when the chosen variant was disabled', () => {
    const { service } = build();
    const [line] = service.evaluate([
      row({ variant: { id: 'v1', isActive: false, stock: 5 } }),
    ]);
    expect(line.problem).toBe('UNAVAILABLE');
  });

  it('flags VARIANT_REQUIRED when the product gained options after it was added', () => {
    const { service } = build();
    const [line] = service.evaluate([
      row({
        variant: null,
        product: {
          ...row().product,
          variants: [{ id: 'v1' }],
        },
      }),
    ]);
    expect(line.problem).toBe('VARIANT_REQUIRED');
  });

  it('flags OUT_OF_STOCK at zero stock', () => {
    const { service } = build();
    const [line] = service.evaluate([
      row({ product: { ...row().product, stock: 0 } }),
    ]);
    expect(line.problem).toBe('OUT_OF_STOCK');
  });

  it('flags INSUFFICIENT_STOCK when quantity exceeds stock', () => {
    const { service } = build();
    const [line] = service.evaluate([
      row({ quantity: 5, product: { ...row().product, stock: 3 } }),
    ]);
    expect(line.problem).toBe('INSUFFICIENT_STOCK');
  });

  it('is problem-free for a normal in-stock line', () => {
    const { service } = build();
    const [line] = service.evaluate([row()]);
    expect(line.problem).toBeNull();
    expect(line.unitPrice.toString()).toBe('10');
  });
});

describe('CartService.addItem', () => {
  it('requires a variant when the product has options', async () => {
    const { service, prisma } = build();
    prisma.shopProduct.findUnique.mockResolvedValue({
      id: 'p1',
      name: 'Shirt',
      status: ShopProductStatus.ACTIVE,
      stock: 10,
      category: { isActive: true },
      variants: [{ id: 'v1', isActive: true, stock: 5 }],
    });

    await expect(
      service.addItem('store-1', { productId: 'p1', quantity: 1 }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.shopCartItem.create).not.toHaveBeenCalled();
  });

  it('rejects a variantId on a product with no options', async () => {
    const { service, prisma } = build();
    prisma.shopProduct.findUnique.mockResolvedValue({
      id: 'p1',
      name: 'Box',
      status: ShopProductStatus.ACTIVE,
      stock: 10,
      category: { isActive: true },
      variants: [],
    });

    await expect(
      service.addItem('store-1', {
        productId: 'p1',
        variantId: 'v1',
        quantity: 1,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('merges into an existing line and checks the combined quantity against stock', async () => {
    const { service, prisma } = build();
    prisma.shopProduct.findUnique.mockResolvedValue({
      id: 'p1',
      name: 'Box',
      status: ShopProductStatus.ACTIVE,
      stock: 5,
      category: { isActive: true },
      variants: [],
    });
    prisma.shopCartItem.findMany.mockResolvedValueOnce([
      {
        id: 'row-1',
        quantity: 3,
      },
    ]);
    prisma.shopCartItem.findMany.mockResolvedValue([]);

    await expect(
      service.addItem('store-1', { productId: 'p1', quantity: 3 }),
    ).rejects.toThrow(ConflictException); // 3 + 3 = 6 > stock 5

    prisma.shopCartItem.findMany.mockResolvedValueOnce([
      {
        id: 'row-1',
        quantity: 2,
      },
    ]);
    await service.addItem('store-1', { productId: 'p1', quantity: 2 });
    expect(prisma.shopCartItem.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: { quantity: 4 },
    });
    expect(prisma.shopCartItem.create).not.toHaveBeenCalled();
  });

  it('rejects a line quantity above MAX_LINE_QUANTITY even with plenty of stock', async () => {
    const { service, prisma } = build();
    prisma.shopProduct.findUnique.mockResolvedValue({
      id: 'p1',
      name: 'Box',
      status: ShopProductStatus.ACTIVE,
      stock: 1_000_000,
      category: { isActive: true },
      variants: [],
    });
    prisma.shopCartItem.findFirst.mockResolvedValue(null);

    await expect(
      service.addItem('store-1', {
        productId: 'p1',
        quantity: MAX_LINE_QUANTITY + 1,
      }),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('CartService.updateItem', () => {
  it('always allows lowering the quantity, even below current stock', async () => {
    const { service, prisma } = build();
    prisma.shopCartItem.findFirst.mockResolvedValue({
      id: 'row-1',
      quantity: 10,
      variant: null,
      product: { name: 'Box', stock: 2 },
    });
    prisma.shopCartItem.findMany.mockResolvedValue([]);

    await service.updateItem('store-1', 'row-1', 3);
    expect(prisma.shopCartItem.update).toHaveBeenCalledWith({
      where: { id: 'row-1' },
      data: { quantity: 3 },
    });
  });

  it('re-checks stock when raising the quantity', async () => {
    const { service, prisma } = build();
    prisma.shopCartItem.findFirst.mockResolvedValue({
      id: 'row-1',
      quantity: 2,
      variant: null,
      product: { name: 'Box', stock: 3 },
    });

    await expect(service.updateItem('store-1', 'row-1', 5)).rejects.toThrow(
      ConflictException,
    );
  });
});

describe('CartService.get Auto Order card', () => {
  it('reports the packaging Auto Order state of the cart items', async () => {
    const { service, prisma } = build();
    prisma.shopCartItem.findMany.mockResolvedValue([
      row({ id: 'c1', productId: 'p1', variantId: null }),
      row({ id: 'c2', productId: 'p2', variantId: 'v2' }),
    ]);
    prisma.packagingMaterial.findMany.mockResolvedValue([
      {
        id: 'm1',
        zomaalShopVariantId: 'p1',
        minimumLevel: 5,
        autoOrderEnabled: true,
        autoOrderQuantity: 20,
      },
      {
        id: 'm2',
        zomaalShopVariantId: 'v2',
        minimumLevel: 5,
        autoOrderEnabled: true,
        autoOrderQuantity: 3,
      },
    ]);

    const cart = await service.get('store-1');

    expect(firstCall(prisma.packagingMaterial.findMany)).toMatchObject({
      where: {
        storeId: 'store-1',
        isActive: true,
        zomaalShopVariantId: { in: ['p1', 'v2'] },
      },
    });
    expect(cart.autoOrder).toEqual({
      enabled: true,
      minStockLevel: 5,
      items: [
        {
          cartItemId: 'c1',
          packagingMaterialId: 'm1',
          enabled: true,
          minimumLevel: 5,
          quantity: 20,
        },
        {
          cartItemId: 'c2',
          packagingMaterialId: 'm2',
          enabled: true,
          minimumLevel: 5,
          quantity: 3,
        },
      ],
    });
  });

  it('is off for items not in Packaging yet, and empty for an empty cart', async () => {
    const { service, prisma } = build();
    prisma.shopCartItem.findMany.mockResolvedValue([row({ id: 'c1' })]);
    const cart = await service.get('store-1');
    expect(cart.autoOrder).toEqual({
      enabled: false,
      minStockLevel: null,
      items: [
        {
          cartItemId: 'c1',
          packagingMaterialId: null,
          enabled: false,
          minimumLevel: null,
          quantity: null,
        },
      ],
    });

    prisma.shopCartItem.findMany.mockResolvedValue([]);
    prisma.packagingMaterial.findMany.mockClear();
    const empty = await service.get('store-1');
    expect(empty.autoOrder).toEqual({
      enabled: false,
      minStockLevel: null,
      items: [],
    });
    expect(prisma.packagingMaterial.findMany).not.toHaveBeenCalled();
  });
});

describe('CartService.addFromOrder (Order again)', () => {
  const product = (overrides: Record<string, unknown> = {}) => ({
    id: 'p1',
    name: 'Box',
    status: ShopProductStatus.ACTIVE,
    stock: 50,
    price: new Prisma.Decimal(12),
    compareAtPrice: null,
    category: { isActive: true },
    variants: [],
    ...overrides,
  });
  const item = (overrides: Record<string, unknown> = {}) => ({
    id: 'oi1',
    productId: 'p1',
    variantId: null,
    productName: 'Box',
    variantLabel: null,
    quantity: 10,
    unitPrice: new Prisma.Decimal(10),
    ...overrides,
  });

  it('adds lines at today’s price, merges with the cart and reports skipped lines', async () => {
    const { service, prisma } = build();
    prisma.shopOrder.findFirst.mockResolvedValue({
      id: 'o1',
      status: ShopOrderStatus.DELIVERED,
      items: [
        item(),
        item({ id: 'oi2', productId: 'p2', productName: 'Tape' }),
        item({ id: 'oi3', productId: null, productName: 'Gone' }),
        item({
          id: 'oi4',
          productId: 'p4',
          variantId: 'v4',
          productName: 'Shirt',
          quantity: 5,
        }),
        item({ id: 'oi5', productId: 'p5', productName: 'Bag' }),
      ],
    });
    prisma.shopProduct.findMany.mockResolvedValue([
      product(),
      product({ id: 'p2', name: 'Tape', stock: 0 }),
      product({
        id: 'p4',
        name: 'Shirt',
        variants: [
          {
            id: 'v4',
            isActive: true,
            stock: 3,
            price: null,
            compareAtPrice: null,
          },
        ],
      }),
      product({
        id: 'p5',
        name: 'Bag',
        variants: [
          {
            id: 'v5',
            isActive: true,
            stock: 9,
            price: null,
            compareAtPrice: null,
          },
        ],
      }),
    ]);
    // p1 is already in the cart with 45 of 50 in stock.
    prisma.shopCartItem.findMany
      .mockResolvedValueOnce([
        { id: 'c1', productId: 'p1', variantId: null, quantity: 45 },
      ])
      .mockResolvedValue([]);
    prisma.shopCartItem.create.mockResolvedValue({
      id: 'c2',
      productId: 'p4',
      variantId: 'v4',
      quantity: 3,
    });

    const result = await service.addFromOrder('store-1', 'o1');

    expect(firstCall(prisma.shopOrder.findFirst)).toMatchObject({
      where: { id: 'o1', storeId: 'store-1' },
    });
    expect(prisma.shopCartItem.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { quantity: { increment: 5 } },
    });
    expect(prisma.shopCartItem.create).toHaveBeenCalledWith({
      data: {
        storeId: 'store-1',
        productId: 'p4',
        variantId: 'v4',
        quantity: 3,
      },
    });
    expect(
      result.items.map((i) => [
        i.orderItemId,
        i.status,
        i.addedQuantity,
        i.priceChanged,
      ]),
    ).toEqual([
      ['oi1', 'REDUCED', 5, true],
      ['oi2', 'OUT_OF_STOCK', 0, false],
      ['oi3', 'UNAVAILABLE', 0, false],
      ['oi4', 'REDUCED', 3, true],
      ['oi5', 'OPTIONS_CHANGED', 0, false],
    ]);
    expect(result.items[0]).toMatchObject({
      previousUnitPrice: '10.00',
      currentUnitPrice: '12.00',
    });
    expect(result).toMatchObject({
      addedLineCount: 2,
      unavailableLineCount: 3,
      allAdded: false,
    });
  });

  it('rejects a pending order and an order from another store', async () => {
    const { service, prisma } = build();
    prisma.shopOrder.findFirst.mockResolvedValueOnce({
      id: 'o1',
      status: ShopOrderStatus.PENDING,
      items: [],
    });
    await expect(service.addFromOrder('store-1', 'o1')).rejects.toThrow(
      ConflictException,
    );

    prisma.shopOrder.findFirst.mockResolvedValueOnce(null);
    await expect(service.addFromOrder('store-1', 'o2')).rejects.toThrow(
      NotFoundException,
    );
    expect(prisma.shopCartItem.create).not.toHaveBeenCalled();
  });
});

function firstCall(mock: jest.Mock): unknown {
  return (mock.mock.calls as unknown[][])[0]?.[0];
}
